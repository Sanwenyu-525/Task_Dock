//! 落架条目、诊断与入口。

use super::*;

// ── 收集箱直接投递（任意外部路径 → 目标目录） ────────────────
//
// 与 `copy_items` / `move_items` 的区别只有两点：
// 1. 源是**用户拖入的任意绝对路径**，不是暂存条目；因此没有 `original_path` 可改写，
//    也没有「条目已删除/已失效」这类判定；
// 2. 目标由**目标 id** 解析（后端按 id 取权威路径），前端不传目录字符串。
// 磁盘语义（冲突策略、流式复制、校验、原子提交、跨卷删源顺序）全部复用同一套 core。

/// 投递日志的归属前缀：`shelf_file_ops.item_id` 没有外键，用前缀区分「条目操作」
/// 与「投递批次」，启动恢复据此走各自的收敛分支。
pub const DROP_JOURNAL_PREFIX: &str = "drop:";

#[derive(Debug, Serialize)]
pub struct DropEntry {
    pub source: String,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// ok / skipped / failed / partial
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub residual_source: Option<String>,
    /// 稳定失败分类（诊断聚合用；UI 仍展示 `reason`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// 失败阶段：prepare/resolve/journal/commit/copy/cleanup/rewrite。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DropReport {
    pub batch_id: String,
    pub target_id: String,
    pub target_path: String,
    /// 实际使用的模式：copy | move
    pub op: String,
    /// 去重后的待处理条数
    pub total: i64,
    pub success: i64,
    pub skipped: i64,
    pub failed: i64,
    pub partial: i64,
    pub entries: Vec<DropEntry>,
}

/// 稳定错误码对应的诊断分类（与 `error::ErrorCategory` 的字符串取值保持一致）。
pub fn drop_code_category(code: &str) -> &'static str {
    match code {
        DROP_CODE_DB_SCHEMA | DROP_CODE_DB => "database",
        DROP_CODE_SOURCE_MISSING | DROP_CODE_TARGET_UNAVAILABLE => "not_found",
        DROP_CODE_ACCESS_DENIED => "permission",
        DROP_CODE_FILE_BUSY | DROP_CODE_IO => "io",
        DROP_CODE_CONFLICT => "conflict",
        DROP_CODE_VALIDATION => "validation",
        DROP_CODE_UNSUPPORTED => "unsupported",
        DROP_CODE_PARTIAL => "integrity",
        _ => "unknown",
    }
}

/// 单次投递最多写几条失败明细（按错误码/阶段聚合）；其余只计入汇总。
pub const MAX_DROP_FAILURE_EVENTS: usize = crate::diagnostics::batch::MAX_FAILURE_DETAIL_EVENTS;

/// 把一次投递的业务结果映射为**有界**诊断事件。
///
/// 级别判定、字段集合、明细截断策略由 [`crate::diagnostics::batch`] 统一实现
/// （与文件工作区共用），这里只做 DropReport → BatchSpec 的映射：
/// - 汇总事件始终一条：全部成功 = INFO/success；部分失败 = WARN/failed；
///   全部失败 = ERROR/failed（命中数据库结构不兼容时即使部分失败也升级为 ERROR）；
/// - 明细事件按（错误码, 阶段）聚合，最多 [`MAX_DROP_FAILURE_EVENTS`] 条；
/// - 只写计数、模式、目标 id、阶段与稳定错误码，**绝不写路径、文件名或原始错误文本**；
/// - 正常跳过（同名策略/已在目标内）不算失败，只进入汇总计数。
///
/// 事件级判定放在 Rust 业务边界：即使前端面板已卸载、胶囊窗口已关闭，
/// 结果仍然可在诊断中心按 `operation_id = batch_id` 追踪。
pub fn drop_diagnostic_events(
    report: &DropReport,
    duration_ms: u64,
) -> Vec<diagnostics::DiagnosticEvent> {
    drop_diagnostic_events_for_action(report, duration_ms, "shelf_drop_to_directory")
}

/// 同上，但允许调用方登记自己的 IPC 动作名（例如文件夹条目落点）。
///
/// 只影响诊断的 `action` 字段，事件级别/计数/错误码判定完全同一套。
pub fn drop_diagnostic_events_for_action(
    report: &DropReport,
    duration_ms: u64,
    action: &str,
) -> Vec<diagnostics::DiagnosticEvent> {
    use crate::diagnostics::batch::{self, BatchCounts, BatchSpec};
    use serde_json::Value as Json;

    let failures = batch::aggregate_failures(
        report.entries.iter().map(|entry| {
            (
                entry.status.as_str(),
                entry.code.as_deref(),
                entry.stage.as_deref(),
            )
        }),
        DROP_CODE_UNKNOWN,
    );

    batch::events(&BatchSpec {
        module: "file",
        action,
        operation_id: &report.batch_id,
        counts: BatchCounts {
            total: report.total,
            success: report.success,
            skipped: report.skipped,
            failed: report.failed,
            partial: report.partial,
        },
        failures,
        duration_ms,
        noun: "文件投递",
        success_event: "drop_completed",
        failed_event: "drop_failed",
        partial_event: "drop_partial",
        detail_event: "drop_item_failed",
        extra_metadata: vec![
            ("mode", Json::from(report.op.clone())),
            ("target_id", Json::from(report.target_id.clone())),
        ],
        critical_codes: &[DROP_CODE_DB_SCHEMA],
        expected_rejection_codes: &[
            DROP_CODE_VALIDATION,
            DROP_CODE_UNSUPPORTED,
            DROP_CODE_CONFLICT,
            DROP_CODE_TARGET_UNAVAILABLE,
        ],
        multi_failure_code: DROP_CODE_MULTI_FAILURE,
        category_of: drop_code_category,
    })
}

/// 校验并去重拖入路径：只接受绝对路径，重复项按大小写不敏感去重。
pub(crate) fn dedup_drop_paths(paths: &[String]) -> AppResult<Vec<(PathBuf, String)>> {
    let mut out: Vec<(PathBuf, String)> = Vec::new();
    let mut seen = HashSet::new();
    for raw in paths {
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }
        let p = normalize_original_path(raw)?;
        let key = p.to_string_lossy().to_lowercase();
        if seen.insert(key) {
            out.push((p, raw.to_string()));
        }
    }
    if out.is_empty() {
        return Err(AppError::Validation("没有可投递的文件".into()));
    }
    if out.len() > MAX_BATCH {
        return Err(AppError::Validation(format!(
            "单次最多投递 {MAX_BATCH} 项，请分批拖入"
        )));
    }
    Ok(out)
}

/// 把拖入的路径投递到某个已配置的目标目录。
///
/// 失败一律落到**单条结果**而不是整批报错：单个文件被占用/无权限不能阻断其他独立文件。
/// 只有「目标不可用」「参数非法」这类前置条件才返回 Err（此时没有执行任何文件操作）。
pub fn drop_paths(
    db: &Db,
    root: &Path,
    target: &DropTarget,
    paths: &[String],
    batch_id: &str,
) -> AppResult<DropReport> {
    let dir = normalize_target_dir(&target.path, root).map_err(|e| {
        AppError::NotFound(format!(
            "目标目录不可用: {}（{e}）。请检查磁盘是否连接，或重新选择目录",
            target.path
        ))
    })?;
    let strategy = parse_conflict_strategy(&target.conflict)?;
    let move_mode = target.op_mode == OP_MOVE;
    let mut sources = dedup_drop_paths(paths)?;

    // 父目录先处理：拖入「文件夹 + 其中的文件」时，子项随父目录走，不重复操作。
    sources.sort_by_key(|(p, _)| path_depth(p));

    let claim_targets: Vec<PathBuf> = sources.iter().map(|(p, _)| p.clone()).collect();
    // 投递同时占用源与目标：复制只读源（共享），移动独占源；目标目录只要求保持原位。
    let source_mode = if move_mode {
        ClaimMode::Exclusive
    } else {
        ClaimMode::Shared
    };
    let _path_claim = claim_batch(&claim_targets, source_mode, &dir)?;

    let journal_item = format!("{DROP_JOURNAL_PREFIX}{batch_id}");
    // 本批次已处理的父目录及其结果。**必须在操作前记录类型**：移动成功后源目录
    // 已不存在，用 `src.is_dir()` 反查会得到 false，子项就会绕过「随父目录处理」
    // 的判断被重复执行并误报失败。
    let mut processed_dirs: Vec<(PathBuf, PathOutcome)> = Vec::new();
    let mut entries: Vec<DropEntry> = Vec::with_capacity(sources.len());

    for (src, raw) in sources {
        let display_name = src
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| raw.clone());

        // 源类型在任何磁盘操作之前确定（移动/删除会改变源路径的存在性）。
        let src_is_dir = src.is_dir();

        // 父目录已处理时，子项的最终去向由父目录决定：即使子项的源路径已被父目录
        // 的移动带走（`src.exists()` 为 false），也不能据此断言它失败。
        let outcome = if let Some((parent, parent_outcome)) = processed_dirs
            .iter()
            .find(|(d, _)| is_strict_descendant(&src, d))
        {
            match parent_outcome.status {
                "ok" => PathOutcome::skipped(
                    format!(
                        "父目录「{}」已在本批次中处理，子项随其一起完成",
                        parent.display()
                    ),
                    None,
                ),
                _ if parent_outcome.status == "skipped" => PathOutcome::skipped(
                    format!(
                        "父目录「{}」已在本批次中跳过，子项未单独处理",
                        parent.display()
                    ),
                    None,
                ),
                _ => {
                    // 父目录只完成了一部分：子项可能已随父目录到达目标，也可能残留在
                    // 源目录里。不冒充成功，也不重复执行文件操作。
                    let residual = parent_outcome
                        .residual_source
                        .clone()
                        .unwrap_or_else(|| parent.clone());
                    PathOutcome {
                        status: "partial",
                        target: None,
                        reason: Some(format!(
                            "父目录「{}」本批次仅部分完成，子项可能残留在源目录，需要人工确认",
                            parent.display()
                        )),
                        recovery: Some("检查源目录残留副本与目标目录，删除多余的一份".into()),
                        residual_source: Some(residual),
                        code: Some(DROP_CODE_PARTIAL),
                        stage: Some("prepare"),
                    }
                }
            }
        } else if !src.exists() {
            PathOutcome::failed_at(
                DROP_CODE_SOURCE_MISSING,
                "prepare",
                "源文件已不存在（可能已被移动或删除）",
            )
        } else if parent_eq_ci(&src, &dir) {
            PathOutcome::skipped("已经在目标目录内，未重复处理", None)
        } else if let Ok(canon_src) = std::fs::canonicalize(&src) {
            match std::fs::canonicalize(root) {
                Ok(canon_root) if canon_src.starts_with(&canon_root) => {
                    // 暂存架托管目录只能「导出副本」：复制是只读操作，不改变暂存记录；
                    // 移动会把内部副本搬出托管目录，直接让条目失效，与拖出通道
                    // `allow_move_for` 的「托管项只复制」约束保持一致。
                    if move_mode {
                        PathOutcome::failed_at(
                            DROP_CODE_UNSUPPORTED,
                            "prepare",
                            "暂存架托管副本不能在移动模式目标上移动；请改用复制模式或先导出副本",
                        )
                    } else {
                        run_drop_one(db, &journal_item, &src, &dir, strategy, move_mode)
                    }
                }
                _ => run_drop_one(db, &journal_item, &src, &dir, strategy, move_mode),
            }
        } else {
            PathOutcome::failed_at(
                DROP_CODE_IO,
                "prepare",
                "无法读取源路径（权限不足或路径不可访问）",
            )
        };

        // 只要父目录有明确结果（成功/按策略跳过/部分完成），子项就不再单独操作；
        // 只有失败的父目录才允许子项按独立条目继续尝试。
        if src_is_dir && outcome.status != "failed" {
            processed_dirs.push((src.clone(), outcome.clone()));
        }
        entries.push(DropEntry {
            source: raw,
            display_name,
            target: outcome.target.map(|p| p.to_string_lossy().into_owned()),
            status: outcome.status.to_string(),
            reason: outcome.reason,
            recovery: outcome.recovery,
            residual_source: outcome
                .residual_source
                .map(|p| p.to_string_lossy().into_owned()),
            code: outcome.code.map(str::to_string),
            stage: outcome.stage.map(str::to_string),
        });
    }

    if entries.iter().any(|e| e.status == "ok") {
        // 与文件操作面板共用「最近目录」：投递成功过的目录也会出现在移动/复制面板里。
        if let Err(e) = touch_recent_dir(db, &dir.to_string_lossy()) {
            tracing::warn!("记录最近使用目录失败（不影响投递结果）: {e}");
        }
    }

    let count = |s: &str| entries.iter().filter(|e| e.status == s).count() as i64;
    Ok(DropReport {
        batch_id: batch_id.to_string(),
        target_id: target.id.clone(),
        target_path: dir.to_string_lossy().into_owned(),
        op: if move_mode { OP_MOVE } else { OP_COPY }.to_string(),
        total: entries.len() as i64,
        success: count("ok"),
        skipped: count("skipped"),
        failed: count("failed"),
        partial: count("partial"),
        entries,
    })
}

/// 单个路径的投递；`rewrite` 恒成功——投递不产生任何数据库引用需要改写。
pub(crate) fn run_drop_one(
    db: &Db,
    journal_item: &str,
    src: &Path,
    dir: &Path,
    strategy: ConflictStrategy,
    move_mode: bool,
) -> PathOutcome {
    let name = match source_name(src) {
        Ok(n) => n,
        Err(e) => return PathOutcome::failed_at(app_error_code(&e), "prepare", e.to_string()),
    };
    if move_mode {
        move_path_core(db, journal_item, src, &name, dir, strategy, &|_, _| Ok(()))
    } else {
        copy_path_core(db, journal_item, src, &name, dir, strategy)
    }
}
