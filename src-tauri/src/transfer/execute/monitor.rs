//! 发送执行：monitor 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 终态监控：轮询 `JobRegistry`（单一事实来源），完成即回写；最长 30 分钟。
pub(crate) fn monitor(app: &AppHandle, batch_id: &str) {
    for _ in 0..(30 * 60 * 2) {
        std::thread::sleep(std::time::Duration::from_millis(500));
        match refresh(app, batch_id) {
            Ok(batch) => {
                let _ = app.emit(BATCH_EVENT, &batch);
                if matches!(
                    batch.status.as_str(),
                    "completed" | "partial" | "failed" | "cancelled"
                ) {
                    return;
                }
            }
            Err(_) => return,
        }
    }
    if let Some(db) = app.try_state::<Arc<Db>>().map(|s| s.inner().clone()) {
        let _ = batches::update(
            &db,
            batch_id,
            BatchUpdate {
                status: "failed",
                ok: 0,
                failed: 1,
                skipped: 0,
                entries: &[],
                undo_state: None,
                message: "发送超时：文件任务未在 30 分钟内结束",
            },
        );
    }
}

/// 失败重试：只重发该批次中真实失败的条目。
///
/// 目标与选项以**批次记录**为准（原始冲突策略 / 文本格式 / 文件操作模式），
/// 调用方传入的 `options` 只在旧批次没有记录选项时兜底。
pub fn retry(
    app: &AppHandle,
    batch_id: &str,
    options: &TransferOptions,
) -> AppResult<TransferBatch> {
    let db = app.state::<Arc<Db>>().inner().clone();
    let row = batches::load_row(&db, batch_id)?;
    let entries: Vec<BatchEntry> = serde_json::from_str(&row.entries_json).unwrap_or_default();
    let mut ids: Vec<String> = Vec::new();
    for entry in entries.iter().filter(|e| e.status == "failed") {
        if !ids.contains(&entry.item_id) {
            ids.push(entry.item_id.clone());
        }
    }
    if ids.is_empty() {
        return Err(AppError::Validation("该批次没有失败条目".into()));
    }
    let plan: serde_json::Value =
        serde_json::from_str(&row.plan_json).unwrap_or_else(|_| json!({}));
    let stored: Option<TransferOptions> = plan
        .get("options")
        .and_then(|value| serde_json::from_value(value.clone()).ok());
    let effective = stored.unwrap_or_else(|| options.clone());
    let target = TransferTarget {
        module: row.target_module.clone(),
        target_ref: row.target_ref.clone(),
    };
    start(app, &ids, &target, &effective, None)
}
