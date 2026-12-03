//! 创建、重命名、诊断事件与批量/预览 DTO。

use super::*;

pub fn op_diagnostic_events(
    report: &FsOpReport,
    action: &str,
    mode: &str,
    duration_ms: u64,
) -> Vec<crate::diagnostics::DiagnosticEvent> {
    use crate::diagnostics::batch::{self, BatchCounts, BatchSpec};
    use serde_json::Value as Json;

    let failures = batch::aggregate_failures(
        report
            .entries
            .iter()
            .map(|entry| (entry.status, entry.code.as_deref(), entry.stage.as_deref())),
        FS_OP_UNKNOWN,
    );

    batch::events(&BatchSpec {
        module: "file",
        action,
        operation_id: &report.operation_id,
        counts: BatchCounts {
            total: report.attempted as i64,
            success: report.ok as i64,
            skipped: report.skipped as i64,
            failed: report.failed as i64,
            partial: report.partial as i64,
        },
        failures,
        duration_ms,
        noun: "文件操作",
        success_event: "op_completed",
        failed_event: "op_failed",
        partial_event: "op_partial",
        detail_event: "op_item_failed",
        extra_metadata: vec![("mode", Json::from(mode.to_string()))],
        // 文件工作区没有「结构不兼容」这类需要强制 ERROR 的码。
        critical_codes: &[],
        // 校验拒绝、同名冲突、用户取消都属于预期结果：全量出现时仍是 WARN。
        expected_rejection_codes: &[
            FS_OP_VALIDATION,
            FS_OP_CONFLICT,
            FS_OP_UNSUPPORTED,
            FS_OP_CANCELLED,
        ],
        multi_failure_code: FS_OP_MULTI_FAILURE,
        category_of: fs_op_category,
    })
}

// ── 创建 / 重命名 / 属性 ────────────────────────────────────────────────
/// 新建目录：父目录必须存在；重名失败（不静默改名）。
pub fn create_dir(parent: &Path, name: &str) -> AppResult<PathBuf> {
    let dir = validate_dir(parent)?;
    let name = sanitize_name(name)?;
    let target = dir.join(&name);
    if target.exists() {
        return Err(AppError::Conflict(format!("已存在同名条目: {name}")));
    }
    fs::create_dir(&target).map_err(|e| AppError::Io(e))?;
    Ok(target)
}

/// 新建空文件：父目录必须存在；重名失败。
pub fn create_file(parent: &Path, name: &str) -> AppResult<PathBuf> {
    let dir = validate_dir(parent)?;
    let name = sanitize_name(name)?;
    let target = dir.join(&name);
    if target.exists() {
        return Err(AppError::Conflict(format!("已存在同名条目: {name}")));
    }
    fs::File::create(&target).map_err(|e| AppError::Io(e))?;
    Ok(target)
}

/// 重命名：只改名称分量（不允许跨目录移动）；重名失败。
pub fn rename(path: &Path, new_name: &str) -> AppResult<PathBuf> {
    if !path.exists() {
        return Err(AppError::NotFound("路径不存在或已被移动".into()));
    }
    let name = sanitize_name(new_name)?;
    let parent = path
        .parent()
        .ok_or_else(|| AppError::Validation("路径没有父目录".into()))?;
    let target = parent.join(&name);
    // 大小写-only 改名：Windows 的 exists() 大小写不敏感，若目标是与源同一路径键
    // 则不是外部冲突，交给 fs::rename 真正改大小写。
    if target.exists() && path_key(&target) != path_key(path) {
        return Err(AppError::Conflict(format!("已存在同名条目: {name}")));
    }
    fs::rename(path, &target).map_err(|e| AppError::Io(e))?;
    Ok(target)
}

/// 批量重命名条目（前端预览后提交；后端逐项校验并返回真实逐项结果）。
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameItem {
    pub path: String,
    pub new_name: String,
}

// ── 只读内容哈希（文件夹对比的显式用户操作；不在打开目录时后台扫描）────────
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsHashEntry {
    pub path: String,
    pub size: Option<u64>,
    pub hash: Option<String>,
    pub error: Option<String>,
}

/// 一次哈希的进度：按文件（index/total）与按字节（少读大文件时用户能看到动静）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HashProgress {
    /// 已完成（含失败/跳过）的文件数。
    pub index: usize,
    pub total: usize,
    pub bytes_done: u64,
    pub bytes_total: u64,
}

/// 单个文件的哈希结果 + 身份快照。
///
/// 两者必须来自**同一个已打开的句柄**：`entry.size` 取句柄属性而不是二次
/// `fs::metadata(path)`，否则「stat 与 open 之间被替换」会让身份与内容错位。
pub struct HashedFile {
    pub entry: FsHashEntry,
    pub identity: Option<identity::FileIdentity>,
}

/// 文本预览（只读、按需读取前 N 字节；不把大文件整读进内存）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsTextPreview {
    pub path: String,
    pub size: u64,
    pub truncated: bool,
    /// 实际解码口径：`UTF-8` / `UTF-8 BOM` / `UTF-16 LE` / `UTF-16 BE` / `UTF-8 (lossy)`。
    /// 前端据此显示编码信息与乱码提示；旧前端忽略该字段仍可工作（兼容新增）。
    pub encoding: String,
    pub content: String,
}

/// 原始字节只读预览（图片原图 / PDF）。上限由调用方给定并在核心层再次钳制；
/// 超限时只返回前缀字节并置 `truncated=true`，绝不整文件读入内存。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsBinaryPreview {
    pub path: String,
    pub size: u64,
    pub truncated: bool,
    pub mime: String,
    /// 前缀字节的 base64；仅用于 WebView 侧构造 Blob（图片/SVG）或交给 pdf.js。
    pub base64: String,
}
