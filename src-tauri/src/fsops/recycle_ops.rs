//! 回收站还原与彻底删除。

use super::*;

/// 恢复任务：从回收站恢复到原位置。成功后写墓碑并移除索引记录。
///
/// 逐项反馈：无效/已消失/状态不可恢复/目标受保护/条目被其他任务占用
/// 都各自产生一条失败结果，任务总数始终等于请求条数，不缩小操作范围。
pub fn start_restore(
    app: &AppHandle,
    ids: Vec<String>,
    conflict: RestoreConflict,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    if ids.is_empty() {
        return Err(AppError::Validation("没有要恢复的项目".into()));
    }
    let db = app.state::<Arc<Db>>().inner().clone();
    let resolved = db.with_read(|conn| recycle_index::resolve(conn, &ids))?;
    let protected = protected_dirs(app);
    let mut failures: Vec<JobEntryResult> =
        resolved.unresolved.iter().map(unresolved_entry).collect();
    let mut runnable = Vec::with_capacity(resolved.items.len());
    for item in resolved.items {
        if item.state != recycle_index::STATE_PRESENT {
            failures.push(JobEntryResult {
                label: item.name.clone(),
                status: "failed".into(),
                code: "RECYCLE_STATE_NOT_RESTORABLE".into(),
                message: Some("该项目缺少数据或元数据损坏，只能从索引移除".into()),
            });
            continue;
        }
        let target = match crate::file_workspace::validate_abs_path(&item.original_path) {
            Ok(target) => target,
            Err(error) => {
                failures.push(JobEntryResult {
                    label: item.name.clone(),
                    status: "failed".into(),
                    code: error.code().to_string(),
                    message: Some(error.to_string()),
                });
                continue;
            }
        };
        if let Err(error) = crate::file_workspace::ensure_not_protected(&target, &protected) {
            failures.push(JobEntryResult {
                label: item.name.clone(),
                status: "failed".into(),
                code: error.code().to_string(),
                message: Some(error.to_string()),
            });
            continue;
        }
        runnable.push(item);
    }
    let total = ids.len();
    if runnable.is_empty() {
        return Ok(immediate_job(
            app,
            "restore",
            total,
            Some("没有可恢复的项目，详见失败明细".into()),
            failures,
        ));
    }
    let pre_failures = failures.clone();
    submit(
        app,
        JobSpec {
            kind: "restore",
            total,
            message: None,
            cancelable: true,
        },
        move |app, worker| {
            let started = std::time::Instant::now();
            let claims = recycle_claims();
            let job_id = worker.snapshot().id;
            let _guard = ClaimsGuard {
                claims,
                job_id: job_id.clone(),
            };
            for entry in pre_failures {
                record_result(worker, entry);
            }
            let mut claimed_items: Vec<recycle_index::ResolvedItem> =
                Vec::with_capacity(runnable.len());
            for item in runnable.into_iter() {
                if let Some(conflict) =
                    claims.try_claim_entry(&item.bin_root, &item.record_key, &job_id, "restore")
                {
                    record_result(
                        worker,
                        JobEntryResult {
                            label: item.name.clone(),
                            status: "failed".into(),
                            code: if conflict.volume_wide {
                                "RECYCLE_VOLUME_BUSY"
                            } else {
                                "RECYCLE_ENTRY_BUSY"
                            }
                            .into(),
                            message: Some(conflict.for_entry()),
                        },
                    );
                    continue;
                }
                claimed_items.push(item);
            }
            let mut cancelled = false;
            for chunk in claimed_items.chunks(NATIVE_BATCH) {
                if worker.should_stop() {
                    cancelled = true;
                    break;
                }
                let targets: Vec<NativeTarget> = chunk
                    .iter()
                    .map(|item| NativeTarget {
                        name: item.name.clone(),
                        bin_root: item.bin_root.clone(),
                        data_name: item.data_name.clone(),
                        original_path: item.original_path.clone(),
                    })
                    .collect();
                let outcomes = ops::restore_batch(&targets, conflict);
                if outcomes.len() != chunk.len() {
                    // 契约被破坏时宁可整批如实失败，也不按下标错位映射（P0）。
                    for item in chunk {
                        record_result(
                            worker,
                            JobEntryResult {
                                label: item.name.clone(),
                                status: "failed".into(),
                                code: "RESULT_MISMATCH".into(),
                                message: Some("批量结果数量与输入不一致，未更新索引".into()),
                            },
                        );
                    }
                    emit_progress(app, worker);
                    continue;
                }
                let mut index_ok: Vec<(&recycle_index::ResolvedItem, ops::NativeOutcome)> =
                    Vec::with_capacity(chunk.len());
                for (item, outcome) in chunk.iter().zip(outcomes) {
                    if outcome.status == "ok" {
                        index_ok.push((item, outcome));
                    } else {
                        record_result(
                            worker,
                            JobEntryResult {
                                label: outcome.target.clone(),
                                status: outcome.status.clone(),
                                code: outcome.code.clone(),
                                message: outcome.message.clone(),
                            },
                        );
                    }
                }
                if !index_ok.is_empty() {
                    let keys: Vec<(String, String)> = index_ok
                        .iter()
                        .map(|(item, _)| (item.bin_root.clone(), item.record_key.clone()))
                        .collect();
                    match db.with_conn(|conn| recycle_index::mark_removed_batch(conn, &keys)) {
                        Ok(_) => {
                            for (_, outcome) in index_ok {
                                record_result(
                                    worker,
                                    JobEntryResult {
                                        label: outcome.target.clone(),
                                        status: outcome.status.clone(),
                                        code: outcome.code.clone(),
                                        message: outcome.message.clone(),
                                    },
                                );
                            }
                        }
                        Err(error) => {
                            // 整批索引写入失败：逐项如实记 partial，并标记该卷对账。
                            for (item, outcome) in index_ok {
                                record_index_failure(
                                    worker,
                                    &db,
                                    &item.bin_root,
                                    &item.volume,
                                    outcome.target.clone(),
                                    error.to_string(),
                                );
                            }
                        }
                    }
                }
                if worker.should_stop() {
                    cancelled = true;
                    break;
                }
                emit_progress(app, worker);
            }
            finish(worker, cancelled);
            emit_progress(app, worker);
            emit_job_diagnostic("restore", operation_id.as_deref(), None, worker, started);
        },
    )
}

/// 「只能从索引移除」的逐条说明。必须让用户明白：磁盘上的 `$I`/`$R` 没有被修改，
/// 因此这不是磁盘空间清理，也不是「永久删除」。
pub fn index_only_message(item: &recycle_index::ResolvedItem) -> String {
    if item.state == recycle_index::STATE_MISSING_DATA {
        "数据已不存在（$R 缺失），本次仅从索引移除；磁盘上的 $I 元数据未改动".into()
    } else if item.anomaly.as_deref() == Some(crate::recycle::scan::ANOMALY_ORPHAN_DATA) {
        "缺少 $I 元数据的孤儿数据：本次仅从索引隐藏，磁盘上的 $R 数据仍在回收站目录中，未删除"
            .into()
    } else {
        "元数据损坏：本次仅从索引隐藏，磁盘上的 $I/$R 均未改动".into()
    }
}

/// 永久删除回收站项目。
///
/// 分流规则（对应「真正的永久删除」与「从索引移除异常记录」必须区分）：
/// - `present`：走 Windows Shell 真删除，成功后写墓碑并移除索引记录；
/// - `missing_data` / `unreadable`：**不调用 Shell**（没有数据可删、或定位不可信），
///   只写墓碑并移除索引记录，逐条返回 `status=ok` + `code=RECYCLE_INDEX_ONLY`，
///   文案明确说明磁盘未被修改。
///
/// 逐项反馈规则同 [`start_restore`]；条目被占用时该条失败，不影响其余条目。
pub fn start_purge(
    app: &AppHandle,
    ids: Vec<String>,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    if ids.is_empty() {
        return Err(AppError::Validation("没有要删除的项目".into()));
    }
    let db = app.state::<Arc<Db>>().inner().clone();
    let resolved = db.with_read(|conn| recycle_index::resolve(conn, &ids))?;
    let failures: Vec<JobEntryResult> = resolved.unresolved.iter().map(unresolved_entry).collect();
    let mut native_items = Vec::with_capacity(resolved.items.len());
    let mut index_only_items = Vec::with_capacity(resolved.items.len());
    for item in resolved.items {
        if recycle_index::supports_native_action(&item.state) {
            native_items.push(item);
        } else {
            index_only_items.push(item);
        }
    }
    let total = ids.len();
    if native_items.is_empty() && index_only_items.is_empty() {
        return Ok(immediate_job(
            app,
            "purge",
            total,
            Some("没有可处理的条目，详见失败明细".into()),
            failures,
        ));
    }
    let pre_failures = failures.clone();
    submit(
        app,
        JobSpec {
            kind: "purge",
            total,
            message: None,
            cancelable: true,
        },
        move |app, worker| {
            let started = std::time::Instant::now();
            let claims = recycle_claims();
            let job_id = worker.snapshot().id;
            let _guard = ClaimsGuard {
                claims,
                job_id: job_id.clone(),
            };
            for entry in pre_failures {
                record_result(worker, entry);
            }
            let mut claimed_native: Vec<recycle_index::ResolvedItem> =
                Vec::with_capacity(native_items.len());
            for item in native_items.into_iter() {
                if let Some(conflict) =
                    claims.try_claim_entry(&item.bin_root, &item.record_key, &job_id, "purge")
                {
                    record_result(
                        worker,
                        JobEntryResult {
                            label: item.name.clone(),
                            status: "failed".into(),
                            code: if conflict.volume_wide {
                                "RECYCLE_VOLUME_BUSY"
                            } else {
                                "RECYCLE_ENTRY_BUSY"
                            }
                            .into(),
                            message: Some(conflict.for_entry()),
                        },
                    );
                    continue;
                }
                claimed_native.push(item);
            }
            let mut claimed_index_only: Vec<recycle_index::ResolvedItem> =
                Vec::with_capacity(index_only_items.len());
            for item in index_only_items.into_iter() {
                if let Some(conflict) =
                    claims.try_claim_entry(&item.bin_root, &item.record_key, &job_id, "purge")
                {
                    record_result(
                        worker,
                        JobEntryResult {
                            label: item.name.clone(),
                            status: "failed".into(),
                            code: if conflict.volume_wide {
                                "RECYCLE_VOLUME_BUSY"
                            } else {
                                "RECYCLE_ENTRY_BUSY"
                            }
                            .into(),
                            message: Some(conflict.for_entry()),
                        },
                    );
                    continue;
                }
                claimed_index_only.push(item);
            }
            // 异常条目：只动索引。写墓碑保证「清空前启动的旧扫描快照」不会把它写回来。
            if !claimed_index_only.is_empty() {
                let keys: Vec<(String, String)> = claimed_index_only
                    .iter()
                    .map(|item| (item.bin_root.clone(), item.record_key.clone()))
                    .collect();
                match db.with_conn(|conn| recycle_index::mark_removed_batch(conn, &keys)) {
                    Ok(_) => {
                        for item in claimed_index_only {
                            record_result(
                                worker,
                                JobEntryResult {
                                    label: item.name.clone(),
                                    status: "ok".into(),
                                    code: RECYCLE_INDEX_ONLY.into(),
                                    message: Some(index_only_message(&item)),
                                },
                            );
                        }
                    }
                    Err(error) => {
                        for item in claimed_index_only {
                            record_index_failure(
                                worker,
                                &db,
                                &item.bin_root,
                                &item.volume,
                                item.name.clone(),
                                error.to_string(),
                            );
                        }
                    }
                }
                emit_progress(app, worker);
            }
            let mut cancelled = false;
            for chunk in claimed_native.chunks(NATIVE_BATCH) {
                if worker.should_stop() {
                    cancelled = true;
                    break;
                }
                let targets: Vec<NativeTarget> = chunk
                    .iter()
                    .map(|item| NativeTarget {
                        name: item.name.clone(),
                        bin_root: item.bin_root.clone(),
                        data_name: item.data_name.clone(),
                        original_path: item.original_path.clone(),
                    })
                    .collect();
                let outcomes = ops::purge_batch(&targets);
                if outcomes.len() != chunk.len() {
                    for item in chunk {
                        record_result(
                            worker,
                            JobEntryResult {
                                label: item.name.clone(),
                                status: "failed".into(),
                                code: "RESULT_MISMATCH".into(),
                                message: Some("批量结果数量与输入不一致，未更新索引".into()),
                            },
                        );
                    }
                    emit_progress(app, worker);
                    continue;
                }
                let mut index_ok: Vec<(&recycle_index::ResolvedItem, ops::NativeOutcome)> =
                    Vec::with_capacity(chunk.len());
                for (item, outcome) in chunk.iter().zip(outcomes) {
                    if outcome.status == "ok" {
                        index_ok.push((item, outcome));
                    } else {
                        record_result(
                            worker,
                            JobEntryResult {
                                label: outcome.target.clone(),
                                status: outcome.status.clone(),
                                code: outcome.code.clone(),
                                message: outcome.message.clone(),
                            },
                        );
                    }
                }
                if !index_ok.is_empty() {
                    let keys: Vec<(String, String)> = index_ok
                        .iter()
                        .map(|(item, _)| (item.bin_root.clone(), item.record_key.clone()))
                        .collect();
                    match db.with_conn(|conn| recycle_index::mark_removed_batch(conn, &keys)) {
                        Ok(_) => {
                            for (_, outcome) in index_ok {
                                record_result(
                                    worker,
                                    JobEntryResult {
                                        label: outcome.target.clone(),
                                        status: outcome.status.clone(),
                                        code: outcome.code.clone(),
                                        message: outcome.message.clone(),
                                    },
                                );
                            }
                        }
                        Err(error) => {
                            // 整批索引写入失败：逐项如实记 partial，并标记该卷对账。
                            for (item, outcome) in index_ok {
                                record_index_failure(
                                    worker,
                                    &db,
                                    &item.bin_root,
                                    &item.volume,
                                    outcome.target.clone(),
                                    error.to_string(),
                                );
                            }
                        }
                    }
                }
                if worker.should_stop() {
                    cancelled = true;
                    break;
                }
                emit_progress(app, worker);
            }
            finish(worker, cancelled);
            emit_progress(app, worker);
            emit_job_diagnostic("purge", operation_id.as_deref(), None, worker, started);
        },
    )
}
