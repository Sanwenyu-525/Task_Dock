//! 富文本与文件批量复制（自 commands/clipboard.rs 560–741 行拆分）。

use super::*;

fn load_group_items(rt: &ClipboardRuntime, group_id: &str) -> AppResult<ClipboardGroup> {
    store::get_group(&rt.db, group_id)
}

/// 富文本批量复制共享实现（整组与任意多选共用）：
/// 统一 resolver 读取/校验/预算，manual_copy 负责 HTML/CF_HTML 输出与报告。
fn copy_rich_impl(
    rt: &ClipboardRuntime,
    group_id: &str,
    items: &[ClipboardItem],
) -> AppResult<CopyReport> {
    crate::clipboard::manual_copy::copy_rich(&rt.db, &rt.root, group_id, items, &rt.self_write)
}

/// 文件/图片扫描的纯逻辑结果：不触碰系统剪贴板，便于在临时文件/注入闭包下单测。
pub(super) struct FilesScan {
    pub(super) paths: Vec<String>,
    pub(super) warnings: Vec<String>,
    pub(super) skipped: bool,
    pub(super) image_total: i64,
    pub(super) image_copied: i64,
    pub(super) kind_counts: crate::clipboard::GroupKindCounts,
}

/// 扫描待复制条目：文件条目取原始路径，图片条目经注入闭包解析本地缓存原图；
/// 其余类型（文字/链接/HTML 等）与缺失资产一律排除并记录 warning + `skipped`。
///
/// `resolve_image` 把图片条目解析为可写入 `CF_HDROP` 的绝对路径；生产闭包走
/// `store::image_abs_path`，测试闭包返回预置路径，避免依赖真实资产库与系统剪贴板。
pub(super) fn scan_files_items<F>(items: &[ClipboardItem], resolve_image: F) -> FilesScan
where
    F: Fn(&ClipboardItem) -> Option<std::path::PathBuf>,
{
    let mut paths: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut kind_counts = crate::clipboard::GroupKindCounts::default();
    let mut image_total = 0i64;
    let mut image_copied = 0i64;
    let mut skipped = false;
    for (idx, item) in items.iter().enumerate() {
        kind_counts.add(&item.kind);
        match item.kind.as_str() {
            KIND_FILES => {
                if item.file_paths.is_empty() {
                    // 文件条目没有任何路径：必须记录跳过原因，不能静默排除。
                    skipped = true;
                    warnings.push(format!("第 {} 项文件条目没有有效文件路径", idx + 1));
                    continue;
                }
                for p in &item.file_paths {
                    if std::path::Path::new(p).is_file() {
                        paths.push(p.clone());
                    } else {
                        skipped = true;
                        warnings.push(format!("第 {} 项的文件已不存在：{}", idx + 1, p));
                    }
                }
            }
            KIND_IMAGE => {
                image_total += 1;
                match resolve_image(item) {
                    Some(p) => {
                        paths.push(p.to_string_lossy().into_owned());
                        image_copied += 1;
                    }
                    None => {
                        skipped = true;
                        warnings.push(format!("第 {} 项图片文件缺失，已跳过", idx + 1));
                    }
                }
            }
            other => {
                // 非文件/图片条目被排除：必须标记跳过，不能在 warnings 非空时仍报完全成功。
                skipped = true;
                warnings.push(format!(
                    "第 {} 项不是文件/图片（{}），未包含在文件复制中",
                    idx + 1,
                    other
                ));
            }
        }
    }
    FilesScan {
        paths,
        warnings,
        skipped,
        image_total,
        image_copied,
        kind_counts,
    }
}

/// 文件列表批量复制共享实现：文件条目取原始路径、图片条目取本地缓存原图。
pub(super) fn copy_files_impl(rt: &ClipboardRuntime, items: &[ClipboardItem]) -> AppResult<CopyReport> {
    let scan = scan_files_items(items, |item| {
        store::image_abs_path(&rt.db, &rt.root, &item.id)
    });
    if scan.paths.is_empty() {
        return Err(AppError::Validation("没有可复制的文件或图片".into()));
    }
    let mut notices = Vec::new();
    if scan.image_copied > 0 {
        notices.push("图片使用 Task Dock 本地缓存路径，清理历史后该路径会失效".into());
    }
    let payload = ClipboardPayload::Files {
        paths: scan.paths.clone(),
    };
    let seq = platform::write_payload_notifying(&payload, &rt.self_write)?;
    // 兜底：只要发生过跳过或存在 warning（真实失败/缺失/降级），就不得报完全成功。
    let partial = scan.skipped || !scan.warnings.is_empty();
    Ok(CopyReport {
        mode: "files".into(),
        bytes: scan.paths.iter().map(|p| p.len()).sum::<usize>() as i64,
        warnings: scan.warnings,
        notices,
        sequence: seq,
        item_count: scan.paths.len() as i64,
        // 批量复制不累加单条使用次数，不存在统计失败。
        stats_recorded: true,
        outcome: if partial { "partial" } else { "complete" }.into(),
        kind_counts: scan.kind_counts,
        image_total: scan.image_total,
        image_copied: scan.image_copied,
        image_failed: scan.image_total - scan.image_copied,
        degraded_formats: Vec::new(),
        order_preserved: true,
    })
}

/// 整组富文本复制。
#[tauri::command]
pub fn clipboard_copy_group_rich(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
) -> AppResult<CopyReport> {
    let rt = runtime(&state);
    let group = load_group_items(rt, &group_id)?;
    if group.items.is_empty() {
        return Err(AppError::Validation("分组为空，无可复制内容".into()));
    }
    copy_rich_impl(rt, &group.id, &group.items)
}

/// 任意多选批量富文本复制：按选择顺序整合，不创建永久分组。
#[tauri::command]
pub fn clipboard_copy_items_rich(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_ids: Vec<String>,
) -> AppResult<CopyReport> {
    let rt = runtime(&state);
    let items = store::get_items_by_ids(&rt.db, &item_ids)?;
    if items.is_empty() {
        return Err(AppError::Validation("所选条目不存在或已删除".into()));
    }
    copy_rich_impl(rt, "", &items)
}

/// 整组文件复制：把分组内的文件与图片原图作为文件列表写入剪贴板。
#[tauri::command]
pub fn clipboard_copy_group_files(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
) -> AppResult<CopyReport> {
    let rt = runtime(&state);
    let group = load_group_items(rt, &group_id)?;
    copy_files_impl(rt, &group.items)
}

/// 任意多选批量文件复制：不把普通文字变成文件；缺失文件跳过并在警告中说明。
#[tauri::command]
pub fn clipboard_copy_items_files(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_ids: Vec<String>,
) -> AppResult<CopyReport> {
    let rt = runtime(&state);
    let items = store::get_items_by_ids(&rt.db, &item_ids)?;
    if items.is_empty() {
        return Err(AppError::Validation("所选条目不存在或已删除".into()));
    }
    copy_files_impl(rt, &items)
}

