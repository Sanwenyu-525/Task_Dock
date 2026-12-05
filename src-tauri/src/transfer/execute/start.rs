//! 发送执行：start 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 提交真实任务：文本/图片写入 + 文件复制/移动，落库批次并启动终态监控。
///
/// 顺序保证：**先建批次 → 再提交任务 → 回填 jobIds**。任一任务提交失败都会取消
/// 已提交的任务并把批次收尾为 failed，不留下用户看不见的后台文件操作。
pub fn start(
    app: &AppHandle,
    ids: &[String],
    target: &TransferTarget,
    options: &TransferOptions,
    operation_id: Option<String>,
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
    let (plan, _items) = db.with_conn(|conn| {
        let items = store::load_items_in_conn(conn, ids)?;
        if items.len() != ids.len() {
            return Err(AppError::Validation(
                "部分条目已不存在，请刷新工作篮后重试".into(),
            ));
        }
        let plan = build_plan(conn, &root, &items, &dir, options)?;
        Ok((plan, items))
    })?;
    if plan.written.is_empty() && plan.copies.is_empty() && plan.moves.is_empty() {
        let reason = plan
            .skipped
            .first()
            .map(|s| s.reason.clone())
            .or_else(|| plan.unsupported.first().map(|u| u.reason.clone()))
            .unwrap_or_else(|| "没有可发送的内容".into());
        return Err(AppError::Validation(format!("没有可发送的内容：{reason}")));
    }

    let mut job_map: Vec<serde_json::Value> = Vec::new();
    // 真正会执行的条目（被跳过的条目保持 ready，用户可改策略后重发）。
    let mut all_item_ids: Vec<String> = Vec::new();
    for entry in &plan.written {
        all_item_ids.extend(entry.item_ids.clone());
    }
    for entry in plan.copies.iter().chain(plan.moves.iter()) {
        all_item_ids.push(entry.item_id.clone());
    }

    // 撤销路径在规划阶段就能确定（新建/复制的目标文件名），不依赖任务提交结果：
    // 先算清楚再建批次，避免「批次已建但 undo_payload 为空」。
    let mut undo_paths: Vec<String> = Vec::new();
    for entry in &plan.written {
        undo_paths.push(dir.join(&entry.name).to_string_lossy().to_string());
    }
    if options.file_operation != "move" {
        for entry in &plan.copies {
            undo_paths.push(
                dir.join(file_name_of(Path::new(&entry.path)))
                    .to_string_lossy()
                    .to_string(),
            );
        }
    }

    // 规划阶段已决定跳过的条目也要进入批次结果，用户才能看到「为什么没发」。
    if !plan.skipped.is_empty() {
        job_map.push(json!({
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

    let total_units = plan.units();
    let undo_state = if undo_paths.is_empty() {
        "unavailable"
    } else if plan.moves.is_empty() {
        "available"
    } else {
        "partial"
    };
    // 先建批次（preparing）：后续任何提交失败都能被用户看到，而不是只有后台任务。
    let batch_id = batches::create(
        &db,
        NewBatch {
            target,
            operation: if plan.moves.is_empty() {
                "copy"
            } else {
                "move"
            },
            // 迁移 79 的状态白名单里没有 preparing：pending 表示「批次已建、任务未提交完」。
            status: "pending",
            total: total_units,
            plan: json!({
                "jobs": job_map,
                "targetDir": dir.to_string_lossy(),
                "options": options,
            }),
            job_ids: Vec::new(),
            undo_kind: if undo_paths.is_empty() {
                "none"
            } else {
                "recycle"
            },
            undo_payload: json!({ "paths": undo_paths }),
            undo_state,
            message: "正在准备文件任务",
        },
    )?;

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
                fsops::start_copy(
                    app,
                    paths,
                    dir.to_string_lossy().to_string(),
                    options.conflict.clone(),
                    operation_id.clone(),
                )
            } else {
                fsops::start_move(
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

    if let Some(error) = submit_error {
        // 补偿：取消已提交的任务（pending 直接终止，running 在批次边界停止）。
        let registry = app.state::<Arc<fsops::JobRegistry>>().inner().clone();
        for job_id in &job_ids {
            if let Some(handle) = registry.get(job_id) {
                handle.cancel();
            }
        }
        let _ = batches::update(
            &db,
            &batch_id,
            BatchUpdate {
                status: "failed",
                ok: 0,
                failed: total_units.max(1),
                skipped: 0,
                entries: &[],
                undo_state: Some("unavailable"),
                message: &error,
            },
        );
        let _ = tiers_emit(app, &db, &batch_id);
        return Err(AppError::Unavailable(format!(
            "{error}（已取消已提交的任务）"
        )));
    }

    batches::attach_jobs(&db, &batch_id, &job_ids, "running", "正在发送")?;
    let _ = store::mark_sending(&db, &all_item_ids);
    let batch = batches::get(&db, &batch_id)?;
    let app_clone = app.clone();
    let batch_clone = batch_id.clone();
    std::thread::spawn(move || monitor(&app_clone, &batch_clone));
    Ok(batch)
}
