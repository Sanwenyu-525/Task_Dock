//! 发送执行：monitor 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 监控和前台查询共用收尾路径。等待上限只约束本线程，绝不代替文件任务裁决结果。
pub(super) fn monitor(app: &AppHandle, batch_id: &str) {
    if let Err(error) = refresh_with_budget(app, batch_id, std::time::Duration::from_secs(30 * 60))
    {
        tracing::warn!(code = error.code(), "工作篮批次对账未完成，可重新查询");
    }
}

pub(super) fn retry_ids(entries: &[BatchEntry]) -> Vec<String> {
    let mut ids = Vec::new();
    for entry in entries {
        if entry.status == "failed"
            && entry.code != "FS_OP_CANCELLED"
            && !crate::transfer::review::uncertain(&entry.code)
            && !entries
                .iter()
                .any(|other| other.item_id == entry.item_id && other.status == "sent")
            && !ids.contains(&entry.item_id)
        {
            ids.push(entry.item_id.clone());
        }
    }
    ids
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
    if !fsops::is_terminal(&row.status) {
        return Err(AppError::Conflict("批次尚未结束，请稍后再试".into()));
    }
    let entries: Vec<BatchEntry> = serde_json::from_str(&row.entries_json)?;
    let ids = retry_ids(&entries);
    if ids.is_empty() {
        return Err(AppError::Validation("该批次没有失败条目".into()));
    }
    let plan: serde_json::Value = serde_json::from_str(&row.plan_json)?;
    let stored = plan
        .get("options")
        .cloned()
        .map(serde_json::from_value)
        .transpose()?;
    let effective = stored.unwrap_or_else(|| options.clone());
    let target = TransferTarget {
        module: row.target_module.clone(),
        target_ref: row.target_ref.clone(),
    };
    start_selected(app, &ids, &target, &effective, None, true, None)
}
