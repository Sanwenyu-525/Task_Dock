use super::*;

/// 现场恢复：`start_restore` 是后台异步，受理成功即记 ok，
/// 真实逐项进度由 `workspace-restore-progress` 事件呈现，这里不冒充「已恢复完成」。
pub fn enter_snapshot(db: &Arc<Db>, app: &AppHandle, snapshot_id: &str) -> ScenarioEnterItemResult {
    let label = snapshot_display_name(db, snapshot_id);
    let exists = db
        .with_read(|conn| row_exists(conn, "workspace_snapshots", snapshot_id))
        .unwrap_or(false);
    if !exists {
        return ScenarioEnterItemResult::skipped("snapshot", label, "关联工作现场已被删除");
    }
    match workspace::start_restore(db.clone(), app.clone(), snapshot_id.to_string()) {
        Ok(_) => {
            let mut item = ScenarioEnterItemResult::ok("snapshot", label);
            item.snapshot_id = Some(snapshot_id.to_string());
            // 受理成功后立即读取门禁：恢复已注册，operation_id 就是本次操作的 ref_id
            let status = workspace::restore_status();
            item.ref_id = status
                .snapshot_id
                .filter(|sid| sid == snapshot_id)
                .and(status.operation_id);
            item
        }
        Err(e) => ScenarioEnterItemResult::failed("snapshot", label, e.to_string()),
    }
}

/// 快照展示名：查询失败回退 id，不让名称问题拖垮进入流程（结果不暴露 UUID）。
pub fn snapshot_display_name(db: &Db, id: &str) -> String {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT name FROM workspace_snapshots WHERE id = ?1",
            params![id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(AppError::from)
    })
    .ok()
    .flatten()
    .filter(|n| !n.trim().is_empty())
    .unwrap_or_else(|| id.to_string())
}

/// 工作流展示名：同上，查询失败回退 id。
pub fn workflow_display_name(db: &Db, id: &str) -> String {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT name FROM workflows WHERE id = ?1",
            params![id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(AppError::from)
    })
    .ok()
    .flatten()
    .filter(|n| !n.trim().is_empty())
    .unwrap_or_else(|| id.to_string())
}

/// 工作流内进入场景时等待现场恢复真正退出；取消只发给当前场景自己的恢复操作。
pub fn enter_snapshot_and_wait(
    db: &Arc<Db>,
    app: &AppHandle,
    snapshot_id: &str,
    cancel: &AtomicBool,
) -> ScenarioEnterItemResult {
    let label = snapshot_display_name(db, snapshot_id);
    let item_id = snapshot_id.to_string();
    let mut item_ref: Option<String> = None;
    if cancel.load(Ordering::Acquire) {
        return ScenarioEnterItemResult::failed(
            "snapshot",
            label,
            "场景进入已取消，现场恢复尚未启动",
        );
    }
    match workspace::start_restore(db.clone(), app.clone(), snapshot_id.to_string()) {
        Ok(_) => {
            let initial = workspace::restore_status();
            item_ref = initial
                .snapshot_id
                .filter(|sid| sid == snapshot_id)
                .and(initial.operation_id);
        }
        Err(e) => return ScenarioEnterItemResult::failed("snapshot", label, e.to_string()),
    }

    const WAIT_TIMEOUT: Duration = Duration::from_secs(120);
    let deadline = Instant::now() + WAIT_TIMEOUT;
    let initial = workspace::restore_status();
    let operation_id = initial
        .snapshot_id
        .as_deref()
        .filter(|id| *id == snapshot_id)
        .and(initial.operation_id);
    let mut cancel_sent = false;
    loop {
        let status = workspace::restore_status();
        if cancel.load(Ordering::Acquire) && !cancel_sent {
            // 只对本场景启动的恢复转发取消：按 operation_id 定向，槽被其他恢复
            // 接管（或已退出）时 gate 自身拒发，绝不误伤后续操作。
            if status.running && status.snapshot_id.as_deref() == Some(snapshot_id) {
                if let Some(op) = status.operation_id.as_deref() {
                    workspace::request_cancel_operation(op);
                }
            }
            cancel_sent = true;
        }
        let operation_finished = !status.running
            || operation_id
                .as_deref()
                .is_some_and(|id| status.operation_id.as_deref() != Some(id));
        if operation_finished {
            let detail = match workspace::get_snapshot(db, snapshot_id) {
                Ok(detail) => detail,
                Err(e) => {
                    let mut item =
                        ScenarioEnterItemResult::failed("snapshot", label, e.to_string());
                    item.ref_id = item_ref.clone();
                    item.snapshot_id = Some(item_id.clone());
                    return item;
                }
            };
            let mut restored = 0usize;
            let mut failed = 0usize;
            let mut skipped = 0usize;
            let mut cancelled = 0usize;
            let mut unknown = 0usize;
            for item in &detail.items {
                match item.last_result.as_str() {
                    "restored" => restored += 1,
                    "failed" => failed += 1,
                    "skipped" => skipped += 1,
                    "cancelled" => cancelled += 1,
                    _ => unknown += 1,
                }
            }
            let summary = format!(
                "工作现场结果：恢复 {}，跳过 {}，失败 {}，取消 {}，未知 {}",
                restored, skipped, failed, cancelled, unknown
            );
            if cancel.load(Ordering::Acquire) || cancelled > 0 {
                let mut item = ScenarioEnterItemResult::failed(
                    "snapshot",
                    label,
                    format!("{summary}；场景进入已取消"),
                );
                item.ref_id = item_ref.clone();
                item.snapshot_id = Some(item_id.clone());
                return item;
            }
            if failed > 0 || skipped > 0 || unknown > 0 {
                let mut item = ScenarioEnterItemResult::failed("snapshot", label, summary);
                item.ref_id = item_ref.clone();
                item.snapshot_id = Some(item_id.clone());
                return item;
            }
            let mut item = ScenarioEnterItemResult::ok("snapshot", label);
            item.ref_id = item_ref.clone();
            item.snapshot_id = Some(item_id.clone());
            return item;
        }
        if Instant::now() >= deadline {
            let mut item = ScenarioEnterItemResult::failed(
                "snapshot",
                label,
                "现场恢复等待超过 120 秒，已停止等待；系统恢复操作仍可能继续",
            );
            item.ref_id = item_ref.clone();
            item.snapshot_id = Some(item_id.clone());
            return item;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// 工作流：同样受全局单实例约束；已在运行别的工作流时返回 failed 并带冲突原因。
pub fn enter_workflow(db: &Arc<Db>, app: &AppHandle, workflow_id: &str) -> ScenarioEnterItemResult {
    let label = workflow_display_name(db, workflow_id);
    let exists = db
        .with_read(|conn| row_exists(conn, "workflows", workflow_id))
        .unwrap_or(false);
    if !exists {
        return ScenarioEnterItemResult::skipped("workflow", label, "关联工作流已被删除");
    }
    match engine::start_run(db.clone(), app.clone(), workflow_id) {
        Ok(run_id) => {
            let mut item = ScenarioEnterItemResult::ok("workflow", label);
            item.ref_id = Some(run_id);
            item
        }
        Err(e) => ScenarioEnterItemResult::failed("workflow", label, e.to_string()),
    }
}

pub fn finish_enter(db: &Db, id: &str, started_at: &str) -> AppResult<()> {
    let scenario_id = id.to_string();
    let entered_at = started_at.to_string();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE scenarios SET last_entered_at = ?1 WHERE id = ?2",
            params![entered_at, scenario_id],
        )?;
        Ok::<_, AppError>(())
    })
}

/// 计划项总数 = 现场(0/1) + 应用 + 网址 + 目录 + 关联工作流(0/1)。
/// 取消/超时未执行的项不计入 `items`，用该总数让用户看到「已处理 X / 共 Y」。
pub fn enter_plan_total(detail: &ScenarioDetail) -> usize {
    usize::from(detail.snapshot_id.is_some())
        + detail.apps.len()
        + detail.urls.len()
        + detail.folders.len()
        + usize::from(detail.summary.linked_workflow_id.is_some())
}

/// 进入场景：逐项尽力执行，单项失败不阻断后续；取消/超时只在项间生效（已启动项不回滚）。
/// `run` 为 None 保留旧行为（无取消、无预算），仅供无句柄测试与兜底；两条真实入口都传 Some。
pub fn enter_inner(
    db: &Arc<Db>,
    app: &AppHandle,
    id: &str,
    run: Option<&EnterRun<'_>>,
    allow_linked_workflow: bool,
) -> AppResult<ScenarioEnterResult> {
    let detail = get(db, id)?;
    workflows::validate_scene_graph_for_scene(
        db,
        id,
        detail.summary.linked_workflow_id.as_deref(),
    )?;
    let started_at = now_iso();
    let scenario_run_id = uuid::Uuid::new_v4().to_string();
    let total = enter_plan_total(&detail);
    let mut items = Vec::new();
    let mut stop_cancelled = false;
    let mut stop_timed_out = false;

    if let Some(sn) = &detail.snapshot_id {
        if !boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            items.push(match run {
                // 有取消位时等待现场恢复终态：取消要按 operation_id 转发给恢复，
                // 结果也要等真实终态而不是「已受理」。
                Some(r) => enter_snapshot_and_wait(db, app, sn, r.cancel),
                None => enter_snapshot(db, app, sn),
            });
        }
    }
    for a in &detail.apps {
        if boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            break;
        }
        items.push(enter_app(db, app, a));
    }
    for u in &detail.urls {
        if boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            break;
        }
        items.push(enter_path_entry(db, app, "url", u));
    }
    for f in &detail.folders {
        if boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            break;
        }
        items.push(enter_path_entry(db, app, "folder", f));
    }
    if let Some(wf) = &detail.summary.linked_workflow_id {
        if !boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            items.push(if allow_linked_workflow {
                enter_workflow(db, app, wf)
            } else {
                ScenarioEnterItemResult::skipped(
                    "workflow",
                    wf.clone(),
                    "当前工作流持有唯一运行槽，未递归启动场景关联工作流",
                )
            });
        }
    }

    // 进入时间单独一次写：即使部分项失败/被取消也要留下「进过」这一事实，
    // 失败与停止原因已在 items 和 cancelled/timed_out 里。
    finish_enter(db, id, &started_at)?;

    Ok(ScenarioEnterResult {
        items,
        started_at,
        run_id: scenario_run_id,
        total,
        cancelled: stop_cancelled,
        timed_out: stop_timed_out,
    })
}

/// 直接进入：持有全局进入槽（第二个进入立即冲突，不排队不驱逐），
/// 带用户可取消位与整体预算；guard RAII 保证正常/取消/失败/panic 都释放槽。
pub fn enter(db: &Arc<Db>, app: &AppHandle, id: &str) -> AppResult<ScenarioEnterResult> {
    let guard = global_enter_gate()
        .begin(id)
        .map_err(|busy| match busy.scenario_id {
            Some(scenario_id) => AppError::Conflict(format!(
                "场景「{scenario_id}」正在进入中，请等待其完成或先取消"
            )),
            None => AppError::Conflict(format!(
                "另一项桌面操作（{}）正在进行，场景进入未执行；请稍后重试",
                busy.holder
            )),
        })?;
    let run = EnterRun {
        cancel: guard.cancel_flag(),
        deadline: Some(Instant::now() + ENTER_TOTAL_BUDGET),
    };
    let result = enter_inner(db, app, id, Some(&run), true);
    drop(guard);
    result
}

/// 场景展示名：轻量查询（不解析清单 JSON）；查询失败回退 id，不让名称问题拖垮步骤回执。
pub fn display_name(db: &Db, id: &str) -> String {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT name FROM scenarios WHERE id = ?1",
            params![id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(AppError::from)
    })
    .ok()
    .flatten()
    .unwrap_or_else(|| id.to_string())
}

/// 由进入结果构造场景步骤回执（纯函数，可脱离 AppHandle 单测）。
///
/// 引擎把该值写入 `workflow_run_steps.result`，前端逐项展示；`outcome` 供引擎判定
/// 步骤状态：completed → succeeded，partial → failed，cancelled → cancelled。
/// items 只含展示名、状态与原因，不落窗口标题/路径/HWND。
pub fn build_scene_step_receipt(
    scene_id: &str,
    scene_name: &str,
    result: &ScenarioEnterResult,
) -> serde_json::Value {
    let failed = result
        .items
        .iter()
        .filter(|item| item.status == "failed")
        .count();
    let skipped = result
        .items
        .iter()
        .filter(|item| item.status == "skipped")
        .count();
    let processed = result.items.len();
    let remaining = result.total.saturating_sub(processed);
    // 取消优先于超时（与 boundary_stop 的口径一致）；工作流路径无预算，timed_out
    // 只是防御分支——按部分失败处理而不是取消整个运行。
    let outcome = if result.cancelled {
        "cancelled"
    } else if result.timed_out || failed > 0 || skipped > 0 {
        "partial"
    } else {
        "completed"
    };
    let stop_summary = |prefix: &str| -> String {
        let head = format!(
            "场景「{name}」{prefix}已处理 {processed}/{total} 项",
            name = scene_name,
            total = result.total
        );
        if remaining > 0 {
            format!("{head}，剩余 {remaining} 项未执行")
        } else {
            head
        }
    };
    let summary = if result.cancelled {
        stop_summary("已取消：")
    } else if result.timed_out {
        stop_summary("超时停止：")
    } else if failed > 0 || skipped > 0 {
        let mut parts = Vec::new();
        if failed > 0 {
            parts.push(format!("失败 {failed}"));
        }
        if skipped > 0 {
            parts.push(format!("跳过 {skipped}"));
        }
        format!(
            "场景「{name}」完成 {processed}/{total} 项（{parts}）",
            name = scene_name,
            total = result.total,
            parts = parts.join("、")
        )
    } else {
        format!(
            "场景「{name}」完成 {total}/{total} 项",
            name = scene_name,
            total = result.total
        )
    };
    let items: Vec<serde_json::Value> = result
        .items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            serde_json::json!({
                "index": index + 1,
                "kind": item.kind,
                "label": item.label,
                "status": item.status,
                "detail": item.detail,
            })
        })
        .collect();
    serde_json::json!({
        "summary": summary,
        "scene_id": scene_id,
        "scene_name": scene_name,
        "total": result.total,
        "processed": processed,
        "cancelled": result.cancelled,
        "timed_out": result.timed_out,
        "outcome": outcome,
        "items": items,
    })
}

/// 工作流内调用场景服务：共用同一进入槽（冲突按步骤失败返回），等待现场恢复
/// 终态、传递取消位，并禁止场景再次启动工作流。工作流步骤自带取消位，不再叠加预算。
///
/// 返回语义（2026-11-08 调整）：gate 冲突、场景不存在等错误仍返回 `Err`（无可展示
/// items）；正常进入后无论结果如何都返回 `Ok(ScenarioEnterResult)`——部分失败/跳过与
/// 取消的逐项明细恰恰最有价值，由引擎按 `build_scene_step_receipt` 的 outcome 判定
/// 步骤状态，不再把明细压成一行 Err 文字。
pub fn enter_for_workflow(
    db: &Arc<Db>,
    app: &AppHandle,
    id: &str,
    cancel: &AtomicBool,
) -> AppResult<ScenarioEnterResult> {
    // 先取详情：参数错误（场景不存在等）无可展示 items，仍按 Err 失败；
    // 同时拿到计划总数，供「已取消、未执行」的回执如实展示剩余项。
    let detail = get(db, id)?;
    let total = enter_plan_total(&detail);
    if cancel.load(Ordering::Acquire) {
        // 启动前已取消：不进入、不占槽，返回空回执（0 项已处理），不伪造 skipped/failed。
        return Ok(ScenarioEnterResult {
            items: Vec::new(),
            started_at: now_iso(),
            run_id: uuid::Uuid::new_v4().to_string(),
            total,
            cancelled: true,
            timed_out: false,
        });
    }
    let guard = global_enter_gate()
        .begin(id)
        .map_err(|busy| match busy.scenario_id {
            Some(scenario_id) => AppError::Conflict(format!(
                "场景「{scenario_id}」正在进入中，本工作流步骤未执行"
            )),
            None => AppError::Conflict(format!(
                "另一项桌面操作（{}）正在进行，本工作流步骤未执行",
                busy.holder
            )),
        })?;
    let run = EnterRun {
        cancel,
        deadline: None,
    };
    let result = enter_inner(db, app, id, Some(&run), false);
    drop(guard);
    result
}
