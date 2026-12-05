//! 发送执行：finalize 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) fn tiers_emit(app: &AppHandle, db: &Db, batch_id: &str) -> AppResult<()> {
    if let Ok(batch) = batches::get(db, batch_id) {
        let _ = app.emit(BATCH_EVENT, &batch);
    }
    Ok(())
}

/// 刷新批次：读取 `JobRegistry` 真实快照；全部终态后一次性回写条目与批次。
pub fn refresh(app: &AppHandle, batch_id: &str) -> AppResult<TransferBatch> {
    let db = app.state::<Arc<Db>>().inner().clone();
    let row = batches::load_row(&db, batch_id)?;
    if matches!(
        row.status.as_str(),
        "completed" | "partial" | "failed" | "cancelled"
    ) {
        // 终态批次仍可能处于「撤销进行中」：撤销状态由 undo 自己回写。
        return batches::get(&db, batch_id);
    }
    let registry = app.state::<Arc<fsops::JobRegistry>>().inner().clone();
    let mut all_terminal = true;
    for job_id in batches::job_ids(&row) {
        match registry.get(&job_id) {
            // 注册表已淘汰（进程重启/历史超限）= 无法再拿到结果：按未知处理并收尾为失败，
            // 不能让批次永远停在 running。
            Some(handle) if !handle.is_terminal() => all_terminal = false,
            _ => {}
        }
    }
    if !all_terminal {
        return batches::get(&db, batch_id);
    }
    finalize(&db, &row, &registry)
}

pub(crate) fn finalize(
    db: &Db,
    row: &batches::BatchRow,
    registry: &fsops::JobRegistry,
) -> AppResult<TransferBatch> {
    let plan: serde_json::Value =
        serde_json::from_str(&row.plan_json).unwrap_or_else(|_| json!({}));
    let jobs = plan
        .get("jobs")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut entries: Vec<BatchEntry> = Vec::new();
    let mut outcomes: Vec<(String, bool, String, String)> = Vec::new();
    let mut any_ok = false;
    let mut any_failed = false;
    let mut any_skipped = false;
    let mut cancelled = false;

    for job in &jobs {
        let kind = job.get("kind").and_then(|v| v.as_str()).unwrap_or("write");
        let job_id = job
            .get("jobId")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let items = job
            .get("items")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if kind == "skip" {
            any_skipped = true;
            for item in &items {
                let reason = item
                    .get("reason")
                    .and_then(|v| v.as_str())
                    .unwrap_or("按跳过策略未执行")
                    .to_string();
                let label = item
                    .get("label")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                for value in item
                    .get("itemIds")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default()
                {
                    let item_id = value.as_str().unwrap_or_default().to_string();
                    if item_id.is_empty() {
                        continue;
                    }
                    entries.push(BatchEntry {
                        item_id: item_id.clone(),
                        label: label.clone(),
                        status: "skipped".into(),
                        code: "FS_OP_CONFLICT".into(),
                        message: reason.clone(),
                        target: item
                            .get("target")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                    });
                    outcomes.push((item_id, false, "FS_OP_CONFLICT".into(), reason.clone()));
                }
            }
            continue;
        }
        let handle = registry.get(job_id);
        let snapshot = handle.as_ref().map(|h| h.snapshot());
        let report = handle.and_then(|h| h.report());
        if snapshot.as_ref().map(|s| s.status.as_str()) == Some("cancelled") {
            cancelled = true;
        }
        let mut matched = 0usize;
        if let Some(report) = &report {
            for fs_entry in &report.entries {
                let index = if kind == "write" {
                    items.iter().position(|it| {
                        it.get("target").and_then(|v| v.as_str()) == fs_entry.target.as_deref()
                    })
                } else {
                    items.iter().position(|it| {
                        it.get("source").and_then(|v| v.as_str()) == Some(fs_entry.source.as_str())
                    })
                };
                let Some(index) = index else { continue };
                matched += 1;
                let row_items = items[index]
                    .get("itemIds")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let label = items[index]
                    .get("label")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let status = match fs_entry.status {
                    "ok" => "sent",
                    "skipped" => "skipped",
                    _ => "failed",
                };
                match status {
                    "sent" => any_ok = true,
                    "skipped" => any_skipped = true,
                    _ => any_failed = true,
                }
                for value in &row_items {
                    let item_id = value.as_str().unwrap_or_default().to_string();
                    if item_id.is_empty() {
                        continue;
                    }
                    let code = fs_entry.code.clone().unwrap_or_else(|| "OK".to_string());
                    let message = fs_entry.reason.clone().unwrap_or_default();
                    entries.push(BatchEntry {
                        item_id: item_id.clone(),
                        label: label.clone(),
                        status: status.to_string(),
                        code: code.clone(),
                        message: message.clone(),
                        target: fs_entry.target.clone(),
                    });
                    outcomes.push((item_id, status == "sent", code, message));
                }
            }
        }
        if matched == 0 {
            any_failed = true;
            let message = snapshot
                .as_ref()
                .and_then(|s| s.message.clone())
                .unwrap_or_else(|| "文件任务未返回结果".into());
            for item in &items {
                let row_items = item
                    .get("itemIds")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                for value in row_items {
                    let item_id = value.as_str().unwrap_or_default().to_string();
                    if item_id.is_empty() {
                        continue;
                    }
                    entries.push(BatchEntry {
                        item_id: item_id.clone(),
                        label: item
                            .get("label")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        status: "failed".into(),
                        code: "FS_OP_UNKNOWN".into(),
                        message: message.clone(),
                        target: None,
                    });
                    outcomes.push((item_id, false, "FS_OP_UNKNOWN".into(), message.clone()));
                }
            }
        }
    }

    let status = if entries.is_empty() {
        "failed"
    } else if cancelled && !any_ok {
        "cancelled"
    } else if any_failed || any_skipped {
        if any_ok {
            "partial"
        } else {
            "failed"
        }
    } else if any_ok {
        "completed"
    } else {
        "failed"
    };
    // 统计单位 = 条目（合并文本也按条目计数），保证 ok+failed+skipped == total。
    let ok = entries.iter().filter(|e| e.status == "sent").count();
    let failed = entries.iter().filter(|e| e.status == "failed").count();
    let skipped = entries.iter().filter(|e| e.status == "skipped").count();
    let message = match status {
        "completed" => format!("已发送 {ok} 项"),
        "partial" => format!("成功 {ok} 项，失败 {failed} 项，跳过 {skipped} 项"),
        "cancelled" => format!("已取消（成功 {ok} 项）"),
        _ => {
            if ok > 0 {
                format!("部分完成：成功 {ok} 项，失败 {failed} 项")
            } else {
                format!("发送失败：{failed} 项未完成")
            }
        }
    };
    let target_ref = format!("{}|{}", row.target_module, row.target_ref);
    let _ = store::mark_outcome(db, &outcomes, &target_ref, DEFAULT_SENT_RETENTION_DAYS);
    let undo_update = if row.undo_kind == "none" {
        Some("unavailable")
    } else if row.undo_state == "available" || row.undo_state == "partial" {
        // 实际成功数为 0 时没有可撤销文件。
        if ok == 0 {
            Some("unavailable")
        } else {
            None
        }
    } else {
        None
    };
    batches::update(
        db,
        &row.id,
        BatchUpdate {
            status,
            ok,
            failed,
            skipped,
            entries: &entries,
            undo_state: undo_update,
            message: &message,
        },
    )?;
    batches::get(db, &row.id)
}
