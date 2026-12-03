//! 错误码、路径结果与日志失败分类。

use super::*;

/// 禁止复制到自身或自身子目录（规范化后比较祖先关系）。
pub(crate) fn ensure_copy_dest_safe(src: &Path, target_dir: &Path) -> AppResult<()> {
    let src_canon = std::fs::canonicalize(src)?;
    let target_canon = std::fs::canonicalize(target_dir)?;
    if target_canon == src_canon || target_canon.starts_with(&src_canon) {
        return Err(AppError::Validation(
            "不能把文件/文件夹复制到自身或自身子目录".into(),
        ));
    }
    Ok(())
}

/// 单条**物理路径**操作的结果（不含暂存条目字段）。
///
/// 暂存条目操作（copy_one / move_one）与收集箱投递（drop_paths）共用同一套磁盘语义，
/// 只在「记录/引用更新」这一步分叉：前者改写 `original_path`，后者没有记录可改。
#[derive(Clone)]
pub(crate) struct PathOutcome {
    /// ok / skipped / failed / partial
    pub(crate) status: &'static str,
    pub(crate) target: Option<PathBuf>,
    pub(crate) reason: Option<String>,
    pub(crate) recovery: Option<String>,
    pub(crate) residual_source: Option<PathBuf>,
    /// 稳定失败分类：只进入诊断事件与结构化结果，不替代 `reason` 的用户文案。
    pub(crate) code: Option<&'static str>,
    /// 失败阶段：prepare / resolve / journal / commit / copy / cleanup / rewrite。
    pub(crate) stage: Option<&'static str>,
}

/// 投递失败分类（稳定错误码，<=40 字符，仅大写/数字/下划线）。
///
/// 约束：SQLite 结构不兼容必须归入 `SHELF_DROP_DB_SCHEMA_INCOMPATIBLE`，
/// 不能被误写成文件格式错误；诊断中心据此聚合，不依赖 `reason` 文案匹配。
pub const DROP_CODE_DB_SCHEMA: &str = "SHELF_DROP_DB_SCHEMA_INCOMPATIBLE";
pub const DROP_CODE_DB: &str = "SHELF_DROP_DB";
pub const DROP_CODE_SOURCE_MISSING: &str = "SHELF_DROP_SOURCE_MISSING";
pub const DROP_CODE_ACCESS_DENIED: &str = "SHELF_DROP_ACCESS_DENIED";
pub const DROP_CODE_FILE_BUSY: &str = "SHELF_DROP_FILE_BUSY";
pub const DROP_CODE_CONFLICT: &str = "SHELF_DROP_CONFLICT";
pub const DROP_CODE_IO: &str = "SHELF_DROP_IO";
pub const DROP_CODE_VALIDATION: &str = "SHELF_DROP_VALIDATION";
pub const DROP_CODE_UNSUPPORTED: &str = "SHELF_DROP_UNSUPPORTED";
pub const DROP_CODE_TARGET_UNAVAILABLE: &str = "SHELF_DROP_TARGET_UNAVAILABLE";
pub const DROP_CODE_PARTIAL: &str = "SHELF_DROP_PARTIAL";
pub const DROP_CODE_UNKNOWN: &str = "SHELF_DROP_UNKNOWN";
/// 一次投递出现多种失败分类时的汇总码；明细事件仍带各自的稳定码。
pub const DROP_CODE_MULTI_FAILURE: &str = "SHELF_DROP_MULTI_FAILURE";

impl PathOutcome {
    pub(crate) fn failed_at(
        code: &'static str,
        stage: &'static str,
        reason: impl Into<String>,
    ) -> Self {
        Self {
            status: "failed",
            target: None,
            reason: Some(reason.into()),
            recovery: None,
            residual_source: None,
            code: Some(code),
            stage: Some(stage),
        }
    }

    pub(crate) fn skipped(reason: impl Into<String>, target: Option<PathBuf>) -> Self {
        Self {
            status: "skipped",
            target,
            reason: Some(reason.into()),
            recovery: None,
            residual_source: None,
            code: None,
            stage: None,
        }
    }

    pub(crate) fn ok(target: PathBuf) -> Self {
        Self {
            status: "ok",
            target: Some(target),
            reason: None,
            recovery: None,
            residual_source: None,
            code: None,
            stage: None,
        }
    }
}

/// 把 `AppError` 映射成稳定投递错误码（不泄漏底层 SQL/路径）。
pub(crate) fn app_error_code(e: &AppError) -> &'static str {
    match e {
        AppError::Db(rusqlite::Error::SqliteFailure(_, Some(msg)))
            if msg.contains("CHECK constraint failed")
                || msg.contains("no such table")
                || msg.contains("no such column") =>
        {
            DROP_CODE_DB_SCHEMA
        }
        AppError::Db(_) => DROP_CODE_DB,
        AppError::Io(io) => io_error_code(io),
        AppError::Validation(_) => DROP_CODE_VALIDATION,
        AppError::NotFound(_) => DROP_CODE_SOURCE_MISSING,
        AppError::PermissionRequired(_) => DROP_CODE_ACCESS_DENIED,
        AppError::Conflict(_) => DROP_CODE_CONFLICT,
        _ => DROP_CODE_UNKNOWN,
    }
}

/// Windows 常见 IO 错误到稳定分类：共享冲突/占用与权限拒绝必须可区分。
pub(crate) fn io_error_code(e: &std::io::Error) -> &'static str {
    use std::io::ErrorKind;
    match e.kind() {
        ErrorKind::NotFound => DROP_CODE_SOURCE_MISSING,
        ErrorKind::PermissionDenied => DROP_CODE_ACCESS_DENIED,
        ErrorKind::AlreadyExists => DROP_CODE_CONFLICT,
        _ => match e.raw_os_error() {
            Some(2) | Some(3) => DROP_CODE_SOURCE_MISSING,
            Some(5) => DROP_CODE_ACCESS_DENIED,
            // ERROR_SHARING_VIOLATION / ERROR_LOCK_VIOLATION
            Some(32) | Some(33) => DROP_CODE_FILE_BUSY,
            Some(80) | Some(183) => DROP_CODE_CONFLICT,
            _ => DROP_CODE_IO,
        },
    }
}

/// 操作日志写入失败：数据库/约束问题必须与文件 IO 分开，供诊断中心正确归类。
pub(crate) fn journal_failed(e: &AppError, prefix: &str) -> PathOutcome {
    let code = match e {
        AppError::Db(_) => app_error_code(e),
        _ => DROP_CODE_DB,
    };
    PathOutcome::failed_at(code, "journal", format!("{prefix}: {e}"))
}
