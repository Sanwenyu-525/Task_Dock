//! 回收站清空计划与启动。

use super::*;

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmptyRequest {
    /// `None` = 全部卷；`Some([...])` = 指定盘符（`D:`）。
    #[serde(default)]
    pub volumes: Option<Vec<String>>,
}

/// 单卷清空后的处置计划（纯数据，便于单测穷举所有分支）。
///
/// Shell 结果与索引更新是**两件独立的事**：Shell 成功 + 索引失败必须表现为
/// 「系统操作已完成、索引更新失败、需要重新对账」，既不是纯失败，也不是成功。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmptyVolumePlan {
    /// 条目结果状态：ok | failed | skipped | partial
    pub(crate) entry_status: &'static str,
    pub(crate) code: String,
    pub(crate) message: Option<String>,
    /// 该卷缓存已不可信：标记 stale 并请求重新对账。
    pub(crate) mark_reconcile: bool,
    /// 任务整体按「取消」收尾（可能发生在已删除部分条目之后）。
    pub(crate) cancelled: bool,
    /// 运行期间的单卷提示；最终结果必须按全任务汇总。
    pub(crate) job_message: Option<String>,
}

/// 清空结果 → 处置计划。纯函数：不碰磁盘、不碰数据库，所有分支都可单测。
pub(crate) fn plan_empty_outcome(
    outcome: &crate::recycle::volume::EmptyOutcome,
    reconcile: Option<Result<(), String>>,
) -> EmptyVolumePlan {
    use crate::recycle::volume::EmptyOutcome;
    match outcome {
        // 启动前取消：什么都没发生 —— 不标 stale、不清索引、不谎报成功。
        EmptyOutcome::CancelledBeforeStart => EmptyVolumePlan {
            entry_status: "skipped",
            code: "RECYCLE_CANCELLED".into(),
            message: Some("本卷在启动前取消，未执行删除".into()),
            mark_reconcile: false,
            cancelled: true,
            job_message: Some("本卷在启动前取消，本卷未被修改".into()),
        },
        // 启动后取消：已有批次不可逆，必须重新对账；绝不尝试「恢复」已删除的数据。
        EmptyOutcome::CancelledAfterStart { batches } => EmptyVolumePlan {
            entry_status: "skipped",
            code: "RECYCLE_CANCELLED_AFTER_START".into(),
            message: Some(format!(
                "执行中取消：已确认完成 {batches} 批，其余条目状态未知"
            )),
            mark_reconcile: true,
            cancelled: true,
            job_message: Some("本卷执行中取消，删除结果待核对；已删除的项目无法恢复".into()),
        },
        EmptyOutcome::Completed => match reconcile {
            Some(Ok(())) => EmptyVolumePlan {
                entry_status: "ok",
                code: "OK".into(),
                message: None,
                mark_reconcile: false,
                cancelled: false,
                job_message: None,
            },
            // 系统操作已经完成：不能记成 Shell 失败，也不能记成成功。
            Some(Err(error)) => EmptyVolumePlan {
                entry_status: "partial",
                code: "INDEX_UPDATE_FAILED".into(),
                message: Some(format!(
                    "系统操作已结束，但索引核对失败，请重新同步：{error}"
                )),
                mark_reconcile: true,
                cancelled: false,
                job_message: Some("本卷系统操作已结束，索引核对失败".into()),
            },
            // 不应发生：Completed 必须带对账结果；缺失时按未核实处理，绝不冒充成功。
            None => EmptyVolumePlan {
                entry_status: "failed",
                code: "EMPTY_UNVERIFIED".into(),
                message: Some("清空已完成，但未执行索引对账".into()),
                mark_reconcile: true,
                cancelled: false,
                job_message: Some("本卷清空结果未完成核对".into()),
            },
        },
        EmptyOutcome::Failed { code, message } => EmptyVolumePlan {
            entry_status: "failed",
            code: code.clone(),
            message: Some(message.clone()),
            mark_reconcile: true,
            cancelled: false,
            // 失败原因必须进任务级说明：UI 的失败文案会把它展示给用户，
            // 否则只会显示任务创建时的「永久删除，无法恢复」。
            job_message: Some(message.clone()),
        },
        EmptyOutcome::Unverified {
            code,
            message,
            batches,
        } => EmptyVolumePlan {
            entry_status: "failed",
            code: code.clone(),
            message: Some(format!("{message}（已确认 {batches} 批）")),
            // 保留 unverified 语义：不用「失败」断言磁盘没变，也不写成成功。
            mark_reconcile: true,
            cancelled: false,
            job_message: Some(format!(
                "本卷清空结果无法确认：{message}（已确认 {batches} 批）"
            )),
        },
    }
}

/// 只在卷或阶段切换时通知，不按文件、批次或心跳广播。
fn set_empty_progress(worker: &JobHandle, volume: &str, verifying: bool) -> bool {
    let mut changed = false;
    worker.update(|s| {
        if s.cancel_requested {
            return;
        }
        let (phase, action) = if verifying {
            ("verifying", "正在核对")
        } else {
            ("executing", "正在清空")
        };
        let message = format!("{action} {volume} 卷；永久删除，无法恢复");
        if s.phase != phase || s.message.as_deref() != Some(message.as_str()) {
            s.phase = phase.into();
            s.message = Some(message);
            changed = true;
        }
    });
    changed
}

/// 不能把最后一卷的取消/失败当作整次清空的结果。明细只含盘符和安全错误文案。
fn finish_empty(worker: &JobHandle, cancelled: bool, resync_failed: bool) {
    worker.update(|s| {
        // 与 cancel 共用快照锁，避免所有卷处理完后迟到的取消覆盖最终说明。
        s.cancelable = false;
        let mut message = if cancelled
            && s.ok + s.failed + s.partial == 0
            && s.failures
                .iter()
                .all(|entry| entry.code == "RECYCLE_CANCELLED")
        {
            "清空在开始前取消，回收站未被修改".to_string()
        } else if cancelled {
            format!(
                "已取消后续清空，已核对完成 {}/{} 个卷；已删除的项目无法恢复",
                s.ok, s.total
            )
        } else if s.ok == s.total && s.cancel_requested {
            format!(
                "已收到取消请求，但已核对完成全部 {} 个卷，已删除的项目无法恢复",
                s.total
            )
        } else {
            format!("已核对完成 {}/{} 个卷", s.ok, s.total)
        };
        // 已有先前卷错误时，也要保留当前卷取消时已确认的批次数。
        let first_error = s.failures.iter().find(|entry| entry.status != "skipped");
        let cancelled_volume = s
            .failures
            .iter()
            .find(|entry| entry.code == "RECYCLE_CANCELLED_AFTER_START");
        for entry in first_error.into_iter().chain(cancelled_volume) {
            let detail = entry.message.as_deref().unwrap_or(&entry.code);
            message.push_str(&format!("；{} {detail}", entry.label));
        }
        if resync_failed {
            message.push_str("；自动同步失败，请手动同步");
        }
        s.message = Some(message);
    });
    finish(worker, cancelled);
}

/// 清空回收站：逐卷执行、逐卷报告。
///
/// 语义要点（与「取消 = 什么都没发生」的直觉不同，必须如实表达）：
/// - 启动前取消 → 未删除任何项目，缓存保持原样；
/// - 启动后取消 → 已删除的不可恢复，卷标记 stale、index_pending+1，并调度重新扫描；
/// - Shell 成功但索引失败 → 条目 `partial` + `INDEX_UPDATE_FAILED`，不是纯失败；
/// - 结果无法确认（子进程异常退出/超时）→ 保留 `EMPTY_UNVERIFIED` 语义，绝不报成功。
pub fn start_empty(
    app: &AppHandle,
    request: EmptyRequest,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    validate_empty_selection(request.volumes.as_deref())?;
    let recycle = app
        .state::<Arc<crate::recycle::RecycleService>>()
        .inner()
        .clone();
    let volumes = crate::recycle::volume::bin_volumes()
        .map_err(|(code, message)| AppError::Unavailable(format!("{code}: {message}")))?;
    let selected: Vec<_> = match request.volumes.as_ref() {
        Some(list) => volumes
            .into_iter()
            .filter(|v| list.iter().any(|item| item == &v.volume))
            .collect(),
        _ => volumes,
    };
    if selected.is_empty() {
        return Err(AppError::NotFound("没有可清空的回收站".into()));
    }
    let total = selected.len();
    submit(
        app,
        JobSpec {
            kind: "empty",
            total,
            message: Some("永久删除，无法恢复".into()),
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
            let mut cancelled = false;
            let mut needs_resync = false;
            for volume in selected {
                if worker.should_stop() {
                    cancelled = true;
                    break;
                }
                let bin_root = volume.root.to_string_lossy().into_owned();
                // 卷级占用：该卷任何条目操作都会拒绝整卷清空，反之亦然。
                if let Some(conflict) =
                    claims.try_claim_volume(volume_claim_key(&bin_root), &job_id, "empty")
                {
                    record_result(
                        worker,
                        JobEntryResult {
                            label: volume.volume.clone(),
                            status: "failed".into(),
                            code: if conflict.volume_wide {
                                "RECYCLE_VOLUME_BUSY"
                            } else {
                                "RECYCLE_ENTRY_BUSY"
                            }
                            .into(),
                            message: Some(if conflict.volume_wide {
                                format!(
                                    "该磁盘正在被其他任务（{}）清空，本次未执行",
                                    conflict.holder
                                )
                            } else {
                                format!(
                                    "该磁盘仍有其他任务（{}）在处理条目，本次未执行清空",
                                    conflict.holder
                                )
                            }),
                        },
                    );
                    emit_progress(app, worker);
                    continue;
                }
                if set_empty_progress(worker, &volume.volume, false) {
                    emit_progress(app, worker);
                }
                let outcome =
                    crate::recycle::volume::empty_recycle_bin(&volume, || worker.should_stop());
                let reconcile =
                    if matches!(outcome, crate::recycle::volume::EmptyOutcome::Completed) {
                        if set_empty_progress(worker, &volume.volume, true) {
                            emit_progress(app, worker);
                        }
                        Some(
                            recycle
                                .reconcile_empty(&volume)
                                .map_err(|error| error.user_message()),
                        )
                    } else {
                        None
                    };
                let mut plan = plan_empty_outcome(&outcome, reconcile);
                if plan.mark_reconcile {
                    let marked = recycle.mark_unverified_empty(crate::recycle::ReconcileTarget {
                        bin_root: bin_root.clone(),
                        volume: volume.volume.clone(),
                        code: plan.code.clone(),
                    });
                    if marked == 0 {
                        plan.message
                            .get_or_insert_with(String::new)
                            .push_str("；缓存失效标记未写入，请手动同步");
                    } else {
                        worker.update(|snapshot| snapshot.index_pending += marked);
                    }
                    needs_resync = true;
                }
                record_result(
                    worker,
                    JobEntryResult {
                        label: volume.volume.clone(),
                        status: plan.entry_status.into(),
                        code: plan.code,
                        message: plan.message,
                    },
                );
                if let Some(message) = plan.job_message {
                    worker.update(|snapshot| {
                        if !snapshot.cancel_requested {
                            snapshot.message = Some(format!("{} {message}", volume.volume));
                        }
                    });
                }
                if plan.cancelled {
                    cancelled = true;
                    emit_progress(app, worker);
                    break;
                }
                emit_progress(app, worker);
            }
            let resync_failed = needs_resync && {
                // 不在扫描进行中并发启动第二个扫描：服务端会登记「收尾后补扫」。
                let status = recycle.request_resync(app);
                !status.running && status.last_error.is_some()
            };
            finish_empty(worker, cancelled, resync_failed);
            emit_progress(app, worker);
            emit_job_diagnostic("empty", operation_id.as_deref(), None, worker, started);
        },
    )
}

/// null 才代表全部卷；空选择绝不能意外扩大为永久清空全部。
pub(crate) fn validate_empty_selection(volumes: Option<&[String]>) -> AppResult<()> {
    if volumes.is_some_and(|items| items.is_empty()) {
        return Err(AppError::Validation("未选择要清空的回收站卷".into()));
    }
    Ok(())
}
