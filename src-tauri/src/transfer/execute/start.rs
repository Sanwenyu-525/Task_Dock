//! 发送执行：start 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

use std::collections::BTreeSet;
use std::sync::Mutex;

// 批次先于作业提交落库。只有本进程正在提交的 pending 批次需要等回填，
// 重启遗留记录在下次查询时按结果未知处理，不会重新提交文件操作。
static PREPARING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

pub(super) struct PendingBatch(pub String);

impl Drop for PendingBatch {
    fn drop(&mut self) {
        PREPARING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.0);
    }
}

pub(super) fn preparing(id: &str) -> bool {
    PREPARING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(id)
}

pub(super) fn prepare_batch(
    db: &Db,
    plan: &Plan,
    dir: &Path,
    target: &TransferTarget,
    options: &TransferOptions,
    retry_only: bool,
) -> AppResult<(PendingBatch, serde_json::Value)> {
    if plan.copies.len() > fw::MAX_OP_PATHS || plan.moves.len() > fw::MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单个文件任务最多 {} 项",
            fw::MAX_OP_PATHS
        )));
    }
    // 只记录逐项回执的匹配键和工作篮 ID，不保存任务中的文本 / 图片正文。
    let mut jobs = Vec::new();
    let mut ids = Vec::new();
    if !plan.written.is_empty() {
        jobs.push(json!({
            "kind": "write",
            "items": plan.written.iter().map(|entry| {
                ids.extend(entry.item_ids.iter().cloned());
                json!({
                    "itemIds": entry.item_ids,
                    "target": dir.join(&entry.name).to_string_lossy(),
                    "label": entry.label,
                })
            }).collect::<Vec<_>>(),
        }));
    }
    for (kind, paths) in [("copy", &plan.copies), ("move", &plan.moves)] {
        if !paths.is_empty() {
            jobs.push(json!({
                "kind": kind,
                "items": paths.iter().map(|entry| {
                    ids.push(entry.item_id.clone());
                    json!({
                        "itemIds": [&entry.item_id],
                        "source": entry.path,
                        "label": entry.label,
                    })
                }).collect::<Vec<_>>(),
            }));
        }
    }
    // 规划阶段已决定跳过的条目也要进入批次结果，用户才能看到「为什么没发」。
    if !plan.skipped.is_empty() {
        jobs.push(json!({
            "jobId": "",
            "kind": "skip",
            "items": plan.skipped.iter().map(|entry| json!({
                "itemIds": entry.item_ids.clone(),
                "target": dir.join(&entry.name).to_string_lossy(),
                "label": entry.label.clone(),
                "reason": entry.reason.clone(),
            })).collect::<Vec<_>>(),
        }));
    }

    ids.sort_unstable();
    ids.dedup();
    let recorded = json!({
        "jobs": jobs,
        "missingSources": plan.unsupported.iter().filter(|e| ids.contains(&e.item_id))
            .map(|e| &e.item_id).collect::<Vec<_>>(),
        "targetDir": dir.to_string_lossy(),
        "options": options,
    });
    let pending = PendingBatch(uuid::Uuid::new_v4().to_string());
    PREPARING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(pending.0.clone());
    batches::create(
        db,
        NewBatch {
            id: &pending.0,
            target,
            operation: if plan.moves.is_empty() {
                "copy"
            } else {
                "move"
            },
            total: plan.units(),
            plan: &recorded,
            item_ids: &ids,
            revisions: &plan.revisions,
            retry_only,
        },
    )?;
    Ok((pending, recorded))
}

pub(super) fn attach_submitted(
    db: &Db,
    id: &str,
    recorded: &mut serde_json::Value,
    job_ids: &[String],
    submit_error: Option<&str>,
) -> AppResult<()> {
    let jobs = recorded["jobs"]
        .as_array_mut()
        .ok_or_else(|| AppError::Validation("批次缺少文件计划".into()))?;
    let mut submitted = job_ids.iter();
    for job in jobs.iter_mut().filter(|job| job["kind"] != "skip") {
        if let Some(job_id) = submitted.next() {
            job["jobId"] = json!(job_id);
        } else if let Some(error) = submit_error {
            job["submitError"] = json!(error);
        } else {
            return Err(AppError::Validation("批次缺少文件任务".into()));
        }
    }
    batches::attach_jobs(db, id, job_ids, recorded)
}

pub(super) fn cancel_submitted(
    registry: &fsops::JobRegistry,
    batch_id: &str,
    job_ids: &[String],
    unattached: bool,
) {
    for id in job_ids {
        if let Some(handle) = registry.get(id) {
            if unattached {
                handle
                    .inner
                    .unattached_batch
                    .get_or_init(|| batch_id.to_string());
            }
            handle.cancel();
        }
    }
}

pub fn start(
    app: &AppHandle,
    ids: &[String],
    target: &TransferTarget,
    options: &TransferOptions,
    operation_id: Option<String>,
    preview_key: Option<&str>,
) -> AppResult<TransferBatch> {
    start_selected(app, ids, target, options, operation_id, false, preview_key)
}

pub(super) fn start_selected(
    app: &AppHandle,
    ids: &[String],
    target: &TransferTarget,
    options: &TransferOptions,
    operation_id: Option<String>,
    retry_only: bool,
    preview_key: Option<&str>,
) -> AppResult<TransferBatch> {
    if ids.is_empty() {
        return Err(AppError::Validation("请先选择要发送的内容".into()));
    }
    if ids.len() > MAX_ADD_BATCH {
        return Err(AppError::Validation(format!("单批最多 {MAX_ADD_BATCH} 条")));
    }
    options.validate()?;
    let validation = validate_target(target);
    if !validation.valid {
        return Err(AppError::Validation(validation.message));
    }
    let dir = fw::validate_dir(&target_dir_of(target)?)?;
    let protected = fsops::protected_dirs_pub(app);
    fw::ensure_not_protected(&dir, &protected)?;

    let db = app.state::<Arc<Db>>().inner().clone();
    let root = clipboard_root(app);
    let plan = db.with_conn(|conn| {
        let mut items = store::load_items_in_conn(conn, ids)?;
        if retry_only {
            items.retain(|item| item.status == "failed");
            if items.is_empty() {
                return Err(AppError::Validation("没有仍可重试的失败条目".into()));
            }
        } else if items.len() != ids.len() {
            return Err(AppError::Validation(
                "部分条目已不存在，请刷新工作篮后重试".into(),
            ));
        }
        build_plan(conn, &root, &items, &dir, options)
    })?;
    crate::transfer::review::check(&plan.revisions, target, options, preview_key)?;
    if plan.written.is_empty() && plan.copies.is_empty() && plan.moves.is_empty() {
        let reason = plan
            .skipped
            .first()
            .map(|s| s.reason.clone())
            .or_else(|| plan.unsupported.first().map(|u| u.reason.clone()))
            .unwrap_or_else(|| "没有可发送的内容".into());
        return Err(AppError::Validation(format!("没有可发送的内容：{reason}")));
    }

    let (pending, mut recorded) = prepare_batch(&db, &plan, &dir, target, options, retry_only)?;
    let batch_id = pending.0.clone();
    let mut job_ids: Vec<String> = Vec::new();
    let mut submit_error: Option<String> = None;

    if !plan.written.is_empty() {
        let overwrite = options.conflict == "overwrite";
        let writes: Vec<WriteEntry> = plan
            .written
            .iter()
            .map(|entry| WriteEntry {
                item_id: entry.item_ids.first().cloned().unwrap_or_default(),
                label: entry.label.clone(),
                target: dir.join(&entry.name).to_string_lossy().to_string(),
                text: match &entry.source {
                    PlannedSource::Text(body) => Some(body.clone()),
                    _ => None,
                },
                copy_from: match &entry.source {
                    PlannedSource::CopyFrom(path) => Some(path.clone()),
                    _ => None,
                },
                overwrite,
                merged: entry.item_ids.len() > 1,
            })
            .collect();
        match fsops::start_write(app, writes, operation_id.clone()) {
            Ok(snapshot) => {
                job_ids.push(snapshot.id.clone());
            }
            Err(e) => submit_error = Some(format!("提交文本写入任务失败：{e}")),
        }
    }

    if submit_error.is_none() {
        for (kind, list) in [("copy", &plan.copies), ("move", &plan.moves)] {
            if list.is_empty() {
                continue;
            }
            let paths: Vec<String> = list.iter().map(|p| p.path.clone()).collect();
            let started = if kind == "copy" {
                fsops::start_transfer_copy(
                    app,
                    paths,
                    dir.to_string_lossy().to_string(),
                    options.conflict.clone(),
                    operation_id.clone(),
                )
            } else {
                fsops::start_transfer_move(
                    app,
                    paths,
                    dir.to_string_lossy().to_string(),
                    options.conflict.clone(),
                    operation_id.clone(),
                )
            };
            match started {
                Ok(snapshot) => {
                    job_ids.push(snapshot.id.clone());
                }
                Err(e) => {
                    submit_error = Some(format!("提交文件{kind}任务失败：{e}"));
                    break;
                }
            }
        }
    }

    let attached = attach_submitted(
        &db,
        &batch_id,
        &mut recorded,
        &job_ids,
        submit_error.as_deref(),
    );
    if submit_error.is_some() || attached.is_err() {
        // 取消只是请求，已经完成的操作仍按真实逐项回执结算。
        let registry = app.state::<Arc<fsops::JobRegistry>>();
        cancel_submitted(&registry, &batch_id, &job_ids, attached.is_err());
    }
    drop(pending);
    attached?;
    let batch = if submit_error.is_some() {
        refresh(app, &batch_id)?
    } else {
        batches::get(&db, &batch_id)?
    };
    if !fsops::is_terminal(&batch.status) {
        let app = app.clone();
        if std::thread::Builder::new()
            .spawn(move || monitor(&app, &batch_id))
            .is_err()
        {
            tracing::warn!("工作篮后台监控未能启动，仍可查询批次结果");
        }
    }
    if let Some(error) = submit_error {
        return Err(AppError::Unavailable(format!(
            "{error}，请核对已提交任务的实际结果"
        )));
    }
    Ok(batch)
}
