//! 条目与分组管理（自 commands/clipboard.rs 742–947 行拆分）。

use super::*;

#[tauri::command]
pub fn clipboard_toggle_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
    flag: String,
) -> AppResult<ClipboardItem> {
    let rt = runtime(&state);
    let item = store::toggle_item_flag(&rt.db, &item_id, &flag)?;
    rt.emit_changed("toggle-item");
    Ok(item)
}

/// 编辑条目标题：非空设为手动标题（自动规则不再覆盖）；空串恢复自动生成。
#[tauri::command]
pub fn clipboard_rename_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
    title: String,
) -> AppResult<ClipboardItem> {
    let rt = runtime(&state);
    let item = store::rename_item(&rt.db, &item_id, &title)?;
    // 标题影响列表与分组搜索结果，广播让已打开的列表静默刷新
    rt.emit_changed("rename-item");
    Ok(item)
}

#[tauri::command]
pub fn clipboard_toggle_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    flag: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::toggle_group_flag(&rt.db, &group_id, &flag)?;
    rt.emit_changed("toggle-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_close_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::close_group(&rt.db, &group_id)?;
    rt.emit_changed("close-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_delete_items(
    state: State<'_, Arc<ClipboardRuntime>>,
    ids: Vec<String>,
) -> AppResult<DeleteReport> {
    let rt = runtime(&state);
    if rt.paste.is_active() {
        // 删除会连带删掉图片资产；粘贴队列按 id 逐项读取，
        // 资产先没了，后面的项只能以「图片文件缺失」跳过。
        return Err(AppError::Validation(
            "粘贴进行中，暂不删除剪贴板条目".into(),
        ));
    }
    let report = store::delete_items(&rt.db, &rt.root, &ids)?;
    // 只失效被删条目的 OCR 结果缓存，其余条目不受影响；确实删除了才推进代数。
    if report.deleted > 0 {
        rt.ocr.invalidate_items(&ids);
    }
    rt.emit_changed("delete-items");
    Ok(report)
}

#[tauri::command]
pub fn clipboard_delete_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    also_delete_items: bool,
) -> AppResult<DeleteReport> {
    let rt = runtime(&state);
    if rt.paste.is_active() && also_delete_items {
        return Err(AppError::Validation(
            "粘贴进行中，暂不删除剪贴板条目".into(),
        ));
    }
    let report = store::delete_group(&rt.db, &rt.root, &group_id, also_delete_items)?;
    // 按「条目仍存在且内容哈希未变」校正缓存：删掉的随组失效，未删的保留；
    // 实际删除了条目时即使缓存为空也推进代数，避免在跑的旧任务回写已删条目。
    rt.ocr.retain_existing(&rt.db, report.deleted > 0);
    rt.emit_changed("delete-group");
    Ok(report)
}

/// 一键清空：删除全部普通历史条目（收藏/置顶豁免，报告含 `items_retained` 保留数），
/// 清空后变空的分组一并删除；解除被删条目的任务/现场关联，并在提交后清理失去
/// 引用的内部缓存。系统剪贴板与外部原始文件不受影响。
#[tauri::command]
pub fn clipboard_clear_history(state: State<'_, Arc<ClipboardRuntime>>) -> AppResult<ClearReport> {
    let rt = runtime(&state);
    if rt.paste.is_active() {
        return Err(AppError::Validation(
            "粘贴进行中，暂不清空剪贴板历史".into(),
        ));
    }
    // 与入库线程互斥：先推进采集代数再删库，清空前产生的事件/排队内容
    // 不会在清空完成后把旧内容重新写回历史；清空期间新的外部复制仍会被记录。
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    // 记录清空时刻的剪贴板序列号：清空前入队、清空后才派发的旧事件
    // 即使拿到新代数，采集侧也会因「不晚于清空水位」把它丢弃。
    rt.clear_seq.store(
        crate::clipboard::platform::current_sequence(),
        Ordering::SeqCst,
    );
    rt.capture_epoch.fetch_add(1, Ordering::SeqCst);
    let report = store::clear_history(&rt.db, &rt.root)?;
    // 按保留条目校正缓存（收藏/置顶条目保留时其识别结果可复用）；实际删除了
    // 条目就推进代数，在跑的旧任务不会把已删条目的结果写回缓存。
    rt.ocr.retain_existing(&rt.db, report.items > 0);
    rt.emit_changed("clear-history");
    Ok(report)
}

#[tauri::command]
pub fn clipboard_create_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    name: String,
    item_ids: Vec<String>,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::create_manual_group(&rt.db, &name, &item_ids)?;
    rt.emit_changed("create-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_rename_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    name: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::rename_group(&rt.db, &group_id, &name)?;
    rt.emit_changed("rename-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_add_to_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    item_ids: Vec<String>,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::add_to_group(&rt.db, &group_id, &item_ids)?;
    rt.emit_changed("add-to-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_remove_group_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    item_id: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::remove_group_item(&rt.db, &group_id, &item_id)?;
    rt.emit_changed("remove-group-item");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_move_group_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    item_id: String,
    new_index: i64,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::move_group_item(&rt.db, &group_id, &item_id, new_index)?;
    rt.emit_changed("move-group-item");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_split_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    item_ids: Vec<String>,
    name: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::split_group(&rt.db, &group_id, &item_ids, &name)?;
    rt.emit_changed("split-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_merge_groups(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_ids: Vec<String>,
    name: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::merge_groups(&rt.db, &group_ids, &name)?;
    rt.emit_changed("merge-groups");
    Ok(group)
}

