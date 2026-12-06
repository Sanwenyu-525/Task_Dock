use super::*;
use std::io::Write;

use crate::db::Db;
use crate::diagnostics::WriterConfig;
use crate::security_audit::{
    insert_event, AuditEvent, CATEGORY_PAIRING, EVENT_PAIRING_SUCCEEDED, RESULT_OK,
};

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "taskdock-diag-query-{tag}-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_events(dir: &Path, events: &[DiagnosticEvent]) {
    let path = dir.join(ACTIVE_FILE);
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .unwrap();
    for event in events {
        writeln!(file, "{}", serde_json::to_string(event).unwrap()).unwrap();
    }
    file.flush().unwrap();
}

fn sample(level: DiagLevel, module: &str, action: &str, code: Option<&str>) -> DiagnosticEvent {
    let mut event = DiagnosticEvent::new(level, module, action, "failed");
    event.timestamp = now_iso();
    event.error_code = code.map(str::to_string);
    event.count = 1;
    event
}

#[test]
fn query_filters_and_paginates() {
    let dir = temp_dir("page");
    let events: Vec<DiagnosticEvent> = (0..7)
        .map(|i| {
            let mut e = sample(
                if i % 2 == 0 {
                    DiagLevel::Error
                } else {
                    DiagLevel::Info
                },
                "task",
                "create",
                Some("IO_ERROR"),
            );
            e.message = Some(format!("第 {i} 条"));
            e
        })
        .collect();
    write_events(&dir, &events);

    let filter = DiagnosticQuery {
        limit: Some(3),
        offset: Some(2),
        ..Default::default()
    };
    let page = query(&dir, &filter, &Counters::default());
    assert_eq!(page.matched, 7);
    assert_eq!(page.items.len(), 3);
    assert!(!page.truncated);

    let errors = query(
        &dir,
        &DiagnosticQuery {
            levels: vec!["ERROR".into()],
            ..Default::default()
        },
        &Counters::default(),
    );
    assert_eq!(errors.matched, 4);

    let by_code = query(
        &dir,
        &DiagnosticQuery {
            error_codes: vec!["IO_ERROR".into()],
            ..Default::default()
        },
        &Counters::default(),
    );
    assert_eq!(by_code.matched, 7);

    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn query_tolerates_corrupt_lines() {
    let dir = temp_dir("corrupt");
    write_events(
        &dir,
        &[sample(
            DiagLevel::Warn,
            "clipboard",
            "paste",
            Some("IO_ERROR"),
        )],
    );
    let path = dir.join(ACTIVE_FILE);
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap();
    writeln!(file, "{{ this is not json").unwrap();
    writeln!(file).unwrap();
    file.flush().unwrap();

    let page = query(&dir, &DiagnosticQuery::default(), &Counters::default());
    assert_eq!(page.matched, 1);
    assert_eq!(page.skipped, 1);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn summary_weights_aggregated_counts() {
    let dir = temp_dir("summary");
    let mut first = sample(DiagLevel::Error, "agent", "connect", Some("AGENT_ERROR"));
    first.message = Some("连接失败".into());
    let mut aggregated = sample(DiagLevel::Error, "agent", "connect", Some("AGENT_ERROR"));
    aggregated.event = "aggregated".into();
    aggregated.count = 9;
    aggregated.message = Some("连接失败".into());
    let mut recovered = sample(DiagLevel::Warn, "agent", "connect", Some("AGENT_ERROR"));
    recovered.status = Some(DiagStatus::Recovered);
    recovered.level = DiagLevel::Info;
    write_events(&dir, &[first, aggregated, recovered]);

    let result = summary(&dir, &DiagnosticQuery::default(), &Counters::default());
    assert_eq!(result.errors, 10, "1 条原始 + 9 条被抑制的次数");
    let group = result
        .groups
        .iter()
        .find(|g| g.module == "agent" && g.action == "connect")
        .expect("应有 agent/connect 分组");
    assert_eq!(group.count, 10);
    assert!(group.sample_message.is_some());
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn since_until_filter_by_time() {
    let dir = temp_dir("time");
    let mut old = sample(DiagLevel::Error, "task", "create", Some("IO_ERROR"));
    old.timestamp = "2026-01-01T00:00:00.000+08:00".into();
    let mut new = sample(DiagLevel::Error, "task", "create", Some("IO_ERROR"));
    new.timestamp = "2026-06-01T00:00:00.000+08:00".into();
    write_events(&dir, &[old, new]);

    let page = query(
        &dir,
        &DiagnosticQuery {
            since: Some("2026-05-01T00:00:00+08:00".into()),
            ..Default::default()
        },
        &Counters::default(),
    );
    assert_eq!(page.matched, 1);
    assert_eq!(page.items[0].timestamp, "2026-06-01T00:00:00.000+08:00");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn list_files_only_reports_own_files() {
    let dir = temp_dir("files");
    write_events(&dir, &[sample(DiagLevel::Info, "task", "create", None)]);
    std::fs::write(dir.join("unrelated.txt"), "x").unwrap();
    let files = list_files(&dir);
    assert_eq!(files.len(), 1);
    assert!(files[0].active);
    assert!(files[0].bytes > 0);
    std::fs::remove_dir_all(&dir).ok();
}

// ── 导出预览（契约 §3.3）─────────────────────────────────────────────

fn fixed_event(level: DiagLevel, module: &str, ts: &str) -> DiagnosticEvent {
    let mut event = sample(level, module, "act", None);
    event.timestamp = ts.to_string();
    event
}

fn read_report(path: &str) -> serde_json::Value {
    let text = std::fs::read(path).expect("报告文件应存在");
    serde_json::from_slice(&text).expect("报告应为合法 JSON")
}

fn seed_audit_db() -> Db {
    let db = Db::open_in_memory().unwrap();
    for idx in 0..2 {
        let event = AuditEvent {
            subject: Some(format!("device-{idx}-uuid")),
            ..AuditEvent::new(
                CATEGORY_PAIRING,
                EVENT_PAIRING_SUCCEEDED,
                "complete_pairing",
                RESULT_OK,
            )
        };
        db.with_conn(|conn| insert_event(conn, &event)).unwrap();
    }
    db
}

#[test]
fn preview_empty_dir_returns_zero_without_panic() {
    let dir = temp_dir("preview-empty");
    let preview = export_preview(&dir, &DiagnosticQuery::default(), false);
    assert_eq!(preview.records, 0);
    assert_eq!(preview.errors, 0);
    assert_eq!(preview.warnings, 0);
    assert!(preview.modules.is_empty());
    assert!(!preview.truncated);
    assert_eq!(preview.redaction, "applied");
    assert!(!preview.includes_security_audit);
    assert!(preview.includes_device_diagnostics);
    assert_eq!(preview.estimated_bytes, REPORT_ENVELOPE_BYTES);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn preview_level_and_time_filters_count() {
    let dir = temp_dir("preview-filter");
    let old_err = fixed_event(DiagLevel::Error, "task", "2026-01-01T00:00:00.000+08:00");
    let new_err = fixed_event(
        DiagLevel::Error,
        "clipboard",
        "2026-06-01T00:00:00.000+08:00",
    );
    let new_info = fixed_event(
        DiagLevel::Info,
        "clipboard",
        "2026-06-01T00:01:00.000+08:00",
    );
    write_events(&dir, &[old_err, new_err, new_info]);

    let all = export_preview(&dir, &DiagnosticQuery::default(), false);
    assert_eq!(all.records, 3);
    assert_eq!(all.errors, 2);
    assert_eq!(all.warnings, 0);
    assert_eq!(
        all.modules,
        vec!["clipboard".to_string(), "task".to_string()]
    );

    let errors_only = export_preview(
        &dir,
        &DiagnosticQuery {
            levels: vec!["ERROR".into()],
            ..Default::default()
        },
        false,
    );
    assert_eq!(errors_only.records, 2);
    assert_eq!(errors_only.errors, 2);

    let since = export_preview(
        &dir,
        &DiagnosticQuery {
            since: Some("2026-05-01T00:00:00+08:00".into()),
            ..Default::default()
        },
        false,
    );
    assert_eq!(since.records, 2);
    assert_eq!(since.errors, 1);

    let since_error = export_preview(
        &dir,
        &DiagnosticQuery {
            levels: vec!["ERROR".into()],
            since: Some("2026-05-01T00:00:00+08:00".into()),
            ..Default::default()
        },
        false,
    );
    assert_eq!(since_error.records, 1);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn preview_writes_no_files() {
    let dir = temp_dir("preview-nofile");
    write_events(&dir, &[sample(DiagLevel::Info, "task", "create", None)]);
    let before: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok().map(|x| x.file_name().to_string_lossy().to_string()))
        .collect();
    // include_security_audit=true 也只置标记，预览阶段不打开数据库、不产生文件。
    let _ = export_preview(&dir, &DiagnosticQuery::default(), true);
    let after: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok().map(|x| x.file_name().to_string_lossy().to_string()))
        .collect();
    assert_eq!(before, after);
    assert!(!dir.join("exports").exists());
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn estimated_bytes_grows_with_records() {
    let one = temp_dir("preview-bytes-1");
    write_events(&one, &[sample(DiagLevel::Info, "task", "create", None)]);
    let p1 = export_preview(&one, &DiagnosticQuery::default(), false);

    let three = temp_dir("preview-bytes-3");
    let events: Vec<DiagnosticEvent> = (0..3)
        .map(|_| sample(DiagLevel::Info, "task", "create", None))
        .collect();
    write_events(&three, &events);
    let p3 = export_preview(&three, &DiagnosticQuery::default(), false);

    assert!(p1.estimated_bytes >= REPORT_ENVELOPE_BYTES);
    assert!(
        p3.estimated_bytes > p1.estimated_bytes,
        "{} > {}",
        p3.estimated_bytes,
        p1.estimated_bytes
    );
    std::fs::remove_dir_all(&one).ok();
    std::fs::remove_dir_all(&three).ok();
}

#[test]
fn export_audit_disabled_never_reads_table() {
    let dir = temp_dir("export-noaudit");
    let handle = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    write_events(
        &dir,
        &[sample(DiagLevel::Error, "task", "create", Some("IO_ERROR"))],
    );
    let db = seed_audit_db();

    let result = export_with_db(
        &dir,
        &handle,
        &DiagnosticQuery::default(),
        crate::diagnostics::FlushOutcome::ok(),
        false,
        Some(&db),
    )
    .expect("导出应成功");
    assert!(!result.includes_security_audit);
    let report = read_report(&result.path);
    assert!(
        report.get("securityAudit").is_none(),
        "未授权时不得并入审计段"
    );
    // 未授权路径不得读写审计表：导出后行数保持不变（只读 COUNT 复核）。
    let remaining: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM security_audit_log", [], |r| r.get(0))
                .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(remaining, 2);
    handle.shutdown();
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn export_audit_enabled_includes_redacted_section() {
    let dir = temp_dir("export-audit");
    let handle = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    write_events(
        &dir,
        &[sample(
            DiagLevel::Warn,
            "clipboard",
            "paste",
            Some("IO_ERROR"),
        )],
    );
    let db = seed_audit_db();

    let result = export_with_db(
        &dir,
        &handle,
        &DiagnosticQuery::default(),
        crate::diagnostics::FlushOutcome::ok(),
        true,
        Some(&db),
    )
    .expect("导出应成功");
    assert!(result.includes_security_audit);
    let report = read_report(&result.path);
    let section = report.get("securityAudit").expect("授权后应包含审计段");
    assert_eq!(section["source"], "securityAuditLog");
    assert_eq!(section["status"], "available");
    assert_eq!(section["total"], 2);
    let items = section["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["source"], "securityAuditLog");
    // subject 经规范化保留设备标识形态；不含原始敏感正文。
    assert!(items[0]["subject"].as_str().unwrap().starts_with("device-"));
    let redacted = report["privacy"]["redactedFields"].as_array().unwrap();
    assert!(!redacted.is_empty());
    handle.shutdown();
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn export_with_options_delegates_without_db() {
    let dir = temp_dir("export-opts");
    let handle = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    write_events(&dir, &[sample(DiagLevel::Info, "task", "create", None)]);
    let result = export_with_options(&dir, &handle, &DiagnosticQuery::default(), true, false)
        .expect("导出应成功");
    assert!(!result.includes_security_audit);
    let report = read_report(&result.path);
    assert!(report.get("securityAudit").is_none());
    handle.shutdown();
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn export_completeness_matches_record_limit_in_file_and_response() {
    let dir = temp_dir("export-record-limit");
    let handle = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    let path = dir.join(ACTIVE_FILE);
    let filter = DiagnosticQuery::default();
    for extra in [0, 1] {
        std::fs::write(&path, b"{}\n".repeat(MAX_EXPORT_RECORDS + extra)).unwrap();
        let preview = export_preview(&dir, &filter, false);
        assert_eq!(preview.records, (MAX_EXPORT_RECORDS + extra) as u64);
        assert_eq!(preview.truncated, extra > 0);
        let result = export(
            &dir,
            &handle,
            &filter,
            crate::diagnostics::FlushOutcome::ok(),
        )
        .unwrap();
        let file = std::fs::File::open(&result.path).unwrap();
        let report: serde_json::Value =
            serde_json::from_reader(std::io::BufReader::new(file)).unwrap();
        assert_eq!(
            report["records"].as_array().unwrap().len(),
            MAX_EXPORT_RECORDS
        );
        assert_eq!(result.truncated, preview.truncated);
        assert_eq!(result.complete, extra == 0);
        assert_eq!(report["truncated"], result.truncated);
        assert_eq!(report["complete"], result.complete);
    }
    handle.shutdown();
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn large_log_export_is_bounded() {
    let dir = temp_dir("export-large");
    let handle = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    let events: Vec<DiagnosticEvent> = (0..50_000)
        .map(|i| {
            let mut event = sample(DiagLevel::Info, "task", &format!("create-{}", i % 16), None);
            event.message = Some(format!("批量事件 {i}"));
            event
        })
        .collect();
    write_events(&dir, &events);

    let started = Instant::now();
    let result = export_with_db(
        &dir,
        &handle,
        &DiagnosticQuery::default(),
        crate::diagnostics::FlushOutcome::ok(),
        false,
        None,
    )
    .expect("大日志导出应成功");
    let elapsed = started.elapsed();

    assert_eq!(
        result.records, MAX_EXPORT_RECORDS as u64,
        "命中事件必须被导出上限截断"
    );
    assert!(result.bytes > 0);
    eprintln!(
        "[large-log] 50000 行导出: records={} bytes={} elapsed={:?}",
        result.records, result.bytes, elapsed
    );
    assert!(
        elapsed < Duration::from_secs(15),
        "导出超时边界: {elapsed:?}"
    );
    handle.shutdown();
    std::fs::remove_dir_all(&dir).ok();
}
