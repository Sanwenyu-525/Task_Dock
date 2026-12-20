//! 逐项粘贴与清理（自 commands/clipboard.rs 1135–1287 行拆分）。

use super::*;

#[tauri::command]
pub fn clipboard_paste_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    target_hwnd: isize,
    expected_pid: Option<u32>,
    item_ids: Option<Vec<String>>,
) -> AppResult<PasteStartReport> {
    let rt = runtime(&state);
    let ids = match item_ids.filter(|v| !v.is_empty()) {
        Some(v) => v,
        None => store::get_group(&rt.db, &group_id)?
            .items
            .into_iter()
            .map(|i| i.id)
            .collect(),
    };
    if ids.is_empty() {
        return Err(AppError::Validation("分组为空，无法逐项粘贴".into()));
    }
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    rt.paste.start(&group_id, target_hwnd, expected_pid, &ids)
}

/// 任意多选逐项粘贴：不依赖永久分组，按传入顺序逐条写入并发送按键。
/// 复用整组粘贴的 PasteManager（互斥、取消、恢复、Unverified 语义全部一致），
/// 审计记录的 group_id 为空串。
#[tauri::command]
pub fn clipboard_paste_items(
    state: State<'_, Arc<ClipboardRuntime>>,
    target_hwnd: isize,
    expected_pid: Option<u32>,
    item_ids: Vec<String>,
) -> AppResult<PasteStartReport> {
    let rt = runtime(&state);
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    let ids = store::prepare_paste_selection(&rt.db, &item_ids)?;
    rt.paste.start("", target_hwnd, expected_pid, &ids)
}

#[tauri::command]
pub fn clipboard_paste_cancel(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
) -> AppResult<()> {
    runtime(&state).paste.cancel(&job_id)
}

#[tauri::command]
pub fn clipboard_paste_resume(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
    target_hwnd: isize,
    expected_pid: Option<u32>,
) -> AppResult<PasteStartReport> {
    let rt = runtime(&state);
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    rt.paste.resume(&job_id, target_hwnd, expected_pid)
}

/// 用户显式处置「结果不确定」条目：`received` 确认已接收，`resend` 明确要求重发。
/// 不接受自动处置——不确定项自动变待处理就会造成重复粘贴。
#[tauri::command]
pub fn clipboard_paste_resolve_uncertain(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
    item_id: String,
    action: String,
) -> AppResult<()> {
    let rt = runtime(&state);
    store::resolve_uncertain_item(&rt.db, &job_id, &item_id, &action)
}

#[tauri::command]
pub fn clipboard_paste_job(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
) -> AppResult<PasteJob> {
    store::get_paste_job(&runtime(&state).db, &job_id)
}

/// 逐项状态：任务中断/暂停后，前端与验收脚本据此定位「第几项卡在哪一步」。
#[tauri::command]
pub fn clipboard_paste_item_states(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
) -> AppResult<Vec<PasteItemRow>> {
    store::list_paste_items(&runtime(&state).db, &job_id)
}

#[tauri::command]
pub fn clipboard_paste_active(state: State<'_, Arc<ClipboardRuntime>>) -> Option<String> {
    runtime(&state).paste.active_job()
}

/// 最近一个可继续的任务：页面切走、应用重启后仍能找回暂停/中断的任务。
/// 顺带把「发送阶段崩溃」的条目收敛成 uncertain，避免续跑时被当成待处理项重发。
#[tauri::command]
pub fn clipboard_paste_resumable_job(
    state: State<'_, Arc<ClipboardRuntime>>,
) -> AppResult<Option<PasteJob>> {
    let rt = runtime(&state);
    let job = store::latest_resumable_paste_job(&rt.db)?;
    if let Some(job) = &job {
        store::reconcile_dispatching_items(&rt.db, &job.id)?;
    }
    store::latest_resumable_paste_job(&rt.db)
}

/// 全部可继续的粘贴任务（按 `started_at DESC`），可按分组过滤。
///
/// 先对候选任务收敛崩溃锚点（`dispatching` → `uncertain`），再按新谓词返回列表；
/// 旧任务不会被更新的新任务静默覆盖。业务逻辑在 [`store::resumable_paste_jobs`]，
/// 本命令只取运行时、收敛、转发。
#[tauri::command]
pub fn clipboard_paste_resumable_jobs(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: Option<String>,
) -> AppResult<Vec<PasteJob>> {
    let rt = runtime(&state);
    let candidates = store::resumable_paste_jobs(&rt.db, group_id.as_deref())?;
    for job in &candidates {
        store::reconcile_dispatching_items(&rt.db, &job.id)?;
    }
    store::resumable_paste_jobs(&rt.db, group_id.as_deref())
}

#[tauri::command]
pub fn clipboard_cleanup(state: State<'_, Arc<ClipboardRuntime>>) -> AppResult<CleanupReport> {
    let rt = runtime(&state);
    if rt.paste.is_active() {
        // 清理会删除条目与资产；粘贴队列按 id 逐项读取，删除会让后续项直接丢失。
        return Err(AppError::Validation(
            "粘贴进行中，暂不清理剪贴板历史".into(),
        ));
    }
    let config = Settings::load_clipboard(&rt.db);
    if let Some(error) = config.error.as_ref() {
        // 容量/保留参数不可靠时不得按错误上限清理历史数据。
        return Err(AppError::Validation(format!(
            "剪贴板配置异常，已停止清理：{}",
            error.message()
        )));
    }
    // 与采集入库/清空互斥：避免在“资产文件已写、条目未插库”之间删除新采集的图片。
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    let report = store::cleanup(&rt.db, &rt.root, &config.settings)?;
    // 自动过期/超额清理后校正 OCR 缓存：已删除或内容变化的条目不再命中。
    rt.ocr.retain_existing(&rt.db, report.items_deleted > 0);
    rt.emit_changed("cleanup");
    Ok(report)
}

