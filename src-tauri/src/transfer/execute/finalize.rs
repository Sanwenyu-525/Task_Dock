//! 工作篮批次对账。文件结果来自 fsops，批次与条目共用一次 SQLite 提交。

use super::*;
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordedJob {
    kind: String,
    job_id: Option<String>,
    submit_error: Option<String>,
    items: Vec<RecordedItem>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordedItem {
    item_ids: Vec<String>,
    label: String,
    source: Option<String>,
    target: Option<String>,
    reason: Option<String>,
}

pub fn refresh(app: &AppHandle, batch_id: &str) -> AppResult<TransferBatch> {
    refresh_with_budget(app, batch_id, Duration::ZERO)
}

/// 重启及作业关联中断后，前端不一定还有 activeBatch。打开工作篮也能触发核对。
pub(crate) fn refresh_active(app: &AppHandle, db: &Db) -> AppResult<()> {
    for id in batches::active_ids(db)? {
        refresh(app, &id)?;
    }
    Ok(())
}

pub(super) fn refresh_with_budget(
    app: &AppHandle,
    batch_id: &str,
    budget: Duration,
) -> AppResult<TransferBatch> {
    let db = app.state::<Arc<Db>>();
    let row = batches::load_row(&db, batch_id)?;
    if fsops::is_terminal(&row.status) {
        return Ok(batches::row_to_batch(row));
    }
    let registry = app.state::<Arc<fsops::JobRegistry>>();
    let (batch, committed) = reconcile(&db, &row, &registry, budget)?;
    if committed && app.emit(BATCH_EVENT, &batch).is_err() {
        tracing::warn!("工作篮批次已提交，状态通知发送失败");
    }
    Ok(batch)
}

pub(super) fn reconcile(
    db: &Db,
    row: &batches::BatchRow,
    registry: &fsops::JobRegistry,
    budget: Duration,
) -> AppResult<(TransferBatch, bool)> {
    if fsops::is_terminal(&row.status) || (row.status == "pending" && preparing(&row.id)) {
        return Ok((batches::get(db, &row.id)?, false));
    }
    // 一次取齐句柄。等待慢作业期间，先完成的作业可能被注册表淘汰。
    let handles: BTreeMap<_, _> = if row.status == "pending" {
        // 每批每种作业至多一个。即使没能写入 jobIds，也须等实际取消或完成。
        registry
            .unattached_jobs(&row.id)
            .into_iter()
            .map(|handle| (handle.snapshot().kind, handle))
            .collect()
    } else {
        let ids: Vec<String> = serde_json::from_str(&row.job_ids_json)?;
        ids.into_iter()
            .filter_map(|id| registry.get(&id).map(|handle| (id, handle)))
            .collect()
    };
    let start = Instant::now();
    for handle in handles.values() {
        if !handle.wait_terminal(budget.saturating_sub(start.elapsed())) {
            return Ok((batches::get(db, &row.id)?, false));
        }
    }
    finalize(db, row, &handles)
}

fn report_for<'a>(
    kind: &str,
    item: &RecordedItem,
    report: &'a fw::FsOpReport,
) -> Option<&'a fw::FsEntryReport> {
    let expected = if kind == "write" {
        item.target.as_deref()?
    } else {
        item.source.as_deref()?
    };
    let key = fw::path_key(Path::new(expected));
    report.entries.iter().find(|entry| {
        let path = if kind == "write" {
            if item.item_ids.first() != Some(&entry.source) {
                return false;
            }
            entry.target.as_deref()
        } else {
            Some(entry.source.as_str())
        };
        path.is_some_and(|path| fw::path_key(Path::new(path)) == key)
    })
}

fn item_result(
    job: &RecordedJob,
    item: &RecordedItem,
    result: Option<&fw::FsEntryReport>,
    cancelled: bool,
) -> BatchEntry {
    let mut entry = BatchEntry {
        item_id: String::new(),
        label: item.label.clone(),
        status: "skipped".into(),
        code: "FS_OP_UNKNOWN".into(),
        message: "文件任务回执不可用，请核对目标目录后再决定是否重发".into(),
        target: None,
    };
    if job.kind == "skip" {
        entry.code = "FS_OP_CONFLICT".into();
        entry.message = item
            .reason
            .clone()
            .unwrap_or_else(|| "按跳过策略未执行".into());
        entry.target = item.target.clone();
    } else if let Some(result) = result {
        entry.target = result.target.clone();
        entry.message = result.reason.clone().unwrap_or_default();
        entry.code = result.code.clone().unwrap_or_default();
        match result.status {
            "ok" => {
                entry.status = "sent".into();
                entry.code = "OK".into();
            }
            "failed"
                if !matches!(
                    entry.code.as_str(),
                    "FS_OP_CANCELLED" | "FS_OP_UNVERIFIED" | "FS_OP_UNKNOWN"
                ) =>
            {
                entry.status = "failed".into();
            }
            "partial" => {
                // 例如移动已落地但删源失败。重放整项可能再复制一份。
                entry.code = "FS_OP_PARTIAL".into();
                entry.message = format!("部分完成，请核对源和目标。{}", entry.message);
            }
            _ => {}
        }
    } else if let Some(error) = &job.submit_error {
        entry.status = "failed".into();
        entry.code = "TRANSFER_SUBMIT_FAILED".into();
        entry.message = error.clone();
    } else if cancelled {
        entry.code = "FS_OP_CANCELLED".into();
        entry.message = "文件任务已取消，本项未完成".into();
    }
    entry
}

/// 一条剪贴板记录可含多个文件。进度与重试的单位仍是工作篮条目。
fn group_by_item(entries: Vec<BatchEntry>) -> Vec<BatchEntry> {
    let mut groups: Vec<Vec<BatchEntry>> = Vec::new();
    let mut indexes = BTreeMap::new();
    for entry in entries {
        let index = indexes.entry(entry.item_id.clone()).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[*index].push(entry);
    }
    groups
        .into_iter()
        .map(|mut group| {
            let count = group.len();
            let ok = group.iter().filter(|e| e.status == "sent").count();
            let failed = group.iter().filter(|e| e.status == "failed").count();
            let mut first = group.swap_remove(0);
            if count == 1 {
                return first;
            }
            let skipped = count - ok - failed;
            first.target = None;
            first.message = format!(
                "共 {count} 个文件，成功 {ok}、失败 {failed}、跳过 {skipped}，请核对目标目录"
            );
            if ok != count
                && failed != count
                && !(skipped == count && group.iter().all(|e| e.code == first.code))
            {
                first.status = "skipped".into();
                first.code = "FS_OP_PARTIAL".into();
            }
            first
        })
        .collect()
}

fn finalize(
    db: &Db,
    row: &batches::BatchRow,
    handles: &BTreeMap<String, fsops::JobHandle>,
) -> AppResult<(TransferBatch, bool)> {
    let plan: serde_json::Value = serde_json::from_str(&row.plan_json)?;
    let jobs: Vec<RecordedJob> = plan
        .get("jobs")
        .cloned()
        .map(serde_json::from_value)
        .transpose()?
        .unwrap_or_default();
    let allow_undo = row.status == "running"
        && matches!(
            plan["options"]["conflict"].as_str(),
            Some("rename" | "skip")
        );
    let mut identities = BTreeMap::new();
    let mut successes = 0;
    let mut entries = Vec::new();
    let mut planned_skips = Vec::new();
    let mut cancelled = false;
    for job in jobs {
        let handle = if row.status == "pending" {
            handles.get(&job.kind)
        } else {
            job.job_id.as_deref().and_then(|id| handles.get(id))
        };
        let report = handle.and_then(|h| h.report());
        let job_cancelled = handle.is_some_and(|h| h.snapshot().status == "cancelled");
        cancelled |= job_cancelled;
        for item in &job.items {
            let result = report.as_ref().and_then(|r| report_for(&job.kind, item, r));
            let entry = item_result(&job, item, result, job_cancelled);
            if entry.status == "sent" {
                successes += 1;
            }
            if allow_undo && entry.status == "sent" && matches!(job.kind.as_str(), "write" | "copy")
            {
                if let Some(path) = &entry.target {
                    let target = Path::new(path);
                    if target.parent().is_some_and(|p| {
                        fw::path_key(p) == fw::path_key(Path::new(&row.target_ref))
                    }) {
                        if let (Some(id), Some(identity)) = (
                            item.item_ids.first(),
                            handle.and_then(|h| h.created_file_identity(path)),
                        ) {
                            identities.insert(
                                path.clone(),
                                batches::CreatedFile {
                                    item_id: id.clone(),
                                    identity,
                                },
                            );
                        }
                    }
                }
            }
            for id in &item.item_ids {
                let entry = BatchEntry {
                    item_id: id.clone(),
                    ..entry.clone()
                };
                if job.kind == "skip" {
                    planned_skips.push(entry);
                } else {
                    entries.push(entry);
                }
            }
        }
    }
    if let Some(missing) = plan
        .get("missingSources")
        .and_then(|value| value.as_array())
    {
        for id in missing.iter().filter_map(|id| id.as_str()) {
            entries.push(BatchEntry {
                item_id: id.to_string(),
                label: String::new(),
                status: "skipped".into(),
                code: "TRANSFER_SOURCE_MISSING".into(),
                message: "来源缺失".into(),
                target: None,
            });
        }
    }
    let mut entries = group_by_item(entries);
    let submitted = entries.len();
    entries.extend(planned_skips);
    let ok = entries.iter().filter(|e| e.status == "sent").count();
    let failed = entries.iter().filter(|e| e.status == "failed").count();
    // 旧版本没有为实际作业保存映射。保留已知明细，不猜测工作篮 ID。
    let missing = (row.total.max(0) as usize).saturating_sub(entries.len());
    let skipped = entries.len() - ok - failed + missing;
    let uncertain = missing
        + entries
            .iter()
            .filter(|e| crate::transfer::review::uncertain(&e.code))
            .count();
    let status = if uncertain > 0 || (ok > 0 && failed + skipped > 0) {
        "partial"
    } else if ok > 0 {
        "completed"
    } else if cancelled && failed == 0 {
        "cancelled"
    } else if skipped > 0 && failed == 0 {
        "partial"
    } else {
        "failed"
    };
    let mut message = match status {
        "completed" => format!("已发送 {ok} 项"),
        "cancelled" => format!("已取消，跳过 {skipped} 项"),
        _ => format!("成功 {ok} 项，失败 {failed} 项，跳过 {skipped} 项"),
    };
    if uncertain > 0 {
        message.push_str(&format!("，其中 {uncertain} 项结果需手动核对，未列入重试"));
    }
    let undo_state = if identities.is_empty() {
        "unavailable"
    } else if identities.len() == successes && uncertain == 0 {
        "available"
    } else {
        "partial"
    };
    let update = BatchUpdate {
        status,
        ok,
        failed,
        skipped,
        entries: &entries,
        undo_state,
        undo_payload: batches::undo_payload(&identities),
        message: &message,
    };
    db.with_transaction(|conn| {
        let committed = batches::update_in_conn(conn, row, update)?;
        if committed {
            let target = format!("{}|{}", row.target_module, row.target_ref);
            store::mark_outcome(
                conn,
                &entries[..submitted],
                &target,
                DEFAULT_SENT_RETENTION_DAYS,
            )?;
        }
        let current = batches::load_row_in_conn(conn, &row.id)?;
        if !committed && !fsops::is_terminal(&current.status) && current.status == row.status {
            return Err(AppError::Conflict("批次状态未能保存，请重新检查".into()));
        }
        Ok((batches::row_to_batch(current), committed))
    })
}
