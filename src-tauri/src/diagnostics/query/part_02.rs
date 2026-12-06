use super::*;

/// 带选项导出（契约 §3.3）：`include_security_audit=true` 时把安全审计事件作为
/// 独立顶层段落并入报告；`false` 时绝不读取审计表。
///
/// `flush_ok` 为调用方已确认的刷盘结果；超时/队列满等细分降级分类由命令层保留。
pub fn export_with_options(
    dir: &Path,
    diag: &Diagnostics,
    filter: &DiagnosticQuery,
    flush_ok: bool,
    include_security_audit: bool,
) -> AppResult<ExportResult> {
    let flush = crate::diagnostics::FlushOutcome {
        flushed: flush_ok,
        timed_out: false,
        queue_full: false,
    };
    export_with_db(dir, diag, filter, flush, include_security_audit, None)
}

/// 内部版本：命令层注入已打开的数据库句柄做只读审计查询。
///
/// - `include_security_audit=false`：完全不触碰 `db`，不打开审计表连接；
/// - `include_security_audit=true` 且 `db=None`：审计段标记 `not_wired`，不报错；
/// - 审计查询只走只读连接池，本模块不提供任何写库路径。
pub(crate) fn export_with_db(
    dir: &Path,
    diag: &Diagnostics,
    filter: &DiagnosticQuery,
    flush: crate::diagnostics::FlushOutcome,
    include_security_audit: bool,
    db: Option<&Db>,
) -> AppResult<ExportResult> {
    let export_dir = dir.join("exports");
    std::fs::create_dir_all(&export_dir)?;
    let mut page_filter = filter.clone();
    page_filter.limit = Some(MAX_EXPORT_RECORDS);
    page_filter.offset = Some(0);
    let page = query_with_limit(
        dir,
        &page_filter,
        diag.counters(),
        page_filter.export_limit(),
    );
    let summary = summary(dir, filter, diag.counters());
    let truncated = page.truncated || summary.truncated || page.matched > page.items.len() as u64;
    let complete = flush.flushed && !truncated;
    // 刷盘结果由调用方传入前已获取；这里只负责把它写进报告。

    let observed_last = page.items.first().map(|e| e.timestamp.clone());
    let observed_first = page.items.last().map(|e| e.timestamp.clone());
    let files = list_files(dir);
    let total_bytes = files.iter().map(|f| f.bytes).sum();
    let counters = diag.counters().snapshot();

    // 只有显式授权时才读审计表；false 路径下面 db 保持未使用。
    let security_audit = match include_security_audit {
        true => Some(read_audit_section(db, filter)?),
        false => None,
    };

    let report = DiagnosticReport {
        schema: "taskdock.diagnostic-report/1",
        truncated,
        complete,
        generated_at: now_iso(),
        app: ReportApp {
            name: "Task Dock",
            version: env!("CARGO_PKG_VERSION"),
            profile: if cfg!(debug_assertions) { "debug" } else { "release" },
            os: std::env::consts::OS,
            arch: std::env::consts::ARCH,
            session_id: diag.session_id().to_string(),
            session_started_at: diag.started_at().to_string(),
        },
        range: ReportRange {
            since: filter.since.clone(),
            until: filter.until.clone(),
            observed_first,
            observed_last,
        },
        summary,
        records: page.items,
        log_system: ReportLogSystem {
            // 路径可能包含用户名：导出前脱敏。
            log_dir: crate::diagnostics::privacy::sanitize_message(&dir.display().to_string()),
            files,
            total_bytes,
            max_file_bytes: crate::diagnostics::MAX_FILE_BYTES,
            max_total_bytes: crate::diagnostics::MAX_TOTAL_BYTES,
            written: counters[0],
            dropped: counters[1],
            queue_full: counters[2],
            aggregated: counters[3],
            rotations: counters[4],
            failures: counters[5],
            skipped_lines: counters[6],
            degraded: diag.is_disabled(),
            last_writer_error: diag
                .last_writer_error()
                .map(|text| crate::diagnostics::privacy::sanitize_message(&text)),
            verbose_mode: diag.is_verbose(),
            verbose_remaining_ms: diag.verbose_remaining_ms(),
        },
        privacy: ReportPrivacy {
            local_only: true,
            redacted_fields: vec![
                "message",
                "component",
                "metadata",
                "logDir",
                "lastWriterError",
            ],
            note: "本报告仅在本机生成，不包含剪贴板正文/图片、凭证明文、用户目录、Agent 对话正文或 HTTP 请求体。",
        },
        security_audit,
    };

    // 流式写：BufWriter 分块落盘，`serde_json` 直接序列化到写入器，
    // 不先把整份报告拼成一个中间 String。命中事件受 MAX_EXPORT_RECORDS 上限约束；
    // 扫描器逐行读取（单文件缓冲为既有设计，受 MAX_FILE_BYTES 约束）。
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let target = export_dir.join(format!("diagnostic-report-{stamp}-{}.json", short_id()));
    let tmp = export_dir.join(format!(".{}.tmp", short_id()));
    {
        let file = std::fs::File::create(&tmp)?;
        let mut writer = std::io::BufWriter::new(file);
        serde_json::to_writer_pretty(&mut writer, &report)
            .map_err(|e| AppError::Validation(format!("诊断报告序列化失败: {e}")))?;
        writer.flush()?;
    }
    let bytes = std::fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
    if let Err(e) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(ExportResult {
        path: target.display().to_string(),
        bytes,
        records: report.records.len() as u64,
        truncated,
        flushed: flush.flushed,
        flush_issue: if flush.degraded() {
            Some(if flush.queue_full {
                "queue_full".to_string()
            } else if flush.timed_out {
                "timeout".to_string()
            } else {
                "not_flushed".to_string()
            })
        } else {
            None
        },
        complete,
        includes_security_audit: include_security_audit,
    })
}

pub(crate) fn short_id() -> String {
    uuid::Uuid::new_v4().to_string()[..8].to_string()
}
