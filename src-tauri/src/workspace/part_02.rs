use super::*;

/// 窗口已唤醒后应用捕获的几何：DPI 换算 + 多显示器收敛（纯函数决策，Win32 落地）。
///
/// 只在窗口确已找到（outcome == restored）时调用；任何几何失败只影响本项的
/// `geometry` 状态与原因说明，不改变「窗口已恢复」这一事实，也不阻断其他项。
/// 无几何数据（旧快照/捕获时最小化）时保持 None，反馈与升级前一致。
pub(crate) fn apply_captured_geometry(
    app: &AppHandle,
    hwnd: isize,
    item: &SnapshotItem,
    r: &mut RestoreItemResult,
) {
    use geometry::{GeometryAdjust, GeometryRestoreState};
    let Some(g) = item.window_geometry.as_ref() else {
        return;
    };
    if geometry::window_is_maximized(hwnd) {
        r.geometry = Some(GeometryRestoreState::Skipped);
        append_reason(r, "窗口当前处于最大化，未调整几何");
        return;
    }
    let monitors = geometry::monitor_layouts(app);
    if monitors.is_empty() {
        r.geometry = Some(GeometryRestoreState::Skipped);
        append_reason(r, "无法枚举显示器信息，未调整窗口几何");
        return;
    }
    match geometry::plan_restore(g, &monitors) {
        Some((rect, adjust)) => {
            if geometry::set_window_rect(hwnd, &rect) {
                r.geometry = Some(match adjust {
                    GeometryAdjust::Converged => GeometryRestoreState::Converged,
                    GeometryAdjust::AsIs | GeometryAdjust::Rescaled => {
                        GeometryRestoreState::Applied
                    }
                });
                append_reason(
                    r,
                    match adjust {
                        GeometryAdjust::AsIs => "已恢复窗口位置与尺寸",
                        GeometryAdjust::Rescaled => "已按当前显示器 DPI 换算并恢复窗口位置与尺寸",
                        GeometryAdjust::Converged => "显示器布局已变化，窗口已收敛到当前可见区域",
                    },
                );
            } else {
                r.geometry = Some(GeometryRestoreState::Failed);
                append_reason(r, "系统拒绝了窗口位置调整，已保持当前位置");
            }
        }
        None => {
            r.geometry = Some(GeometryRestoreState::Skipped);
            append_reason(r, "捕获的几何数据不完整，未调整窗口几何");
        }
    }
}

pub(crate) fn do_restore_item(db: &Db, app: &AppHandle, item: &SnapshotItem) -> RestoreItemResult {
    match item.item_kind.as_str() {
        "application" => {
            // 先尝试唤醒已有窗口，绝不重复启动
            if let Some((w, fallback)) = focus_matching_window(item) {
                let mut r = focus_existing_window(item, &w, fallback);
                // 窗口确已找到才应用捕获的几何（失败/消失的窗口无从摆位）
                if r.outcome == "restored" {
                    apply_captured_geometry(app, w.hwnd, item, &mut r);
                }
                return r;
            }
            let exe_missing = !item.app_user_model_id.trim().is_empty()
                && item.exe_path.trim().is_empty()
                || (!item.exe_path.trim().is_empty()
                    && !std::path::Path::new(item.exe_path.trim()).exists());
            if exe_missing && item.app_user_model_id.trim().is_empty() {
                return skipped(item, format!("程序不存在或已卸载: {}", item.exe_path));
            }
            match ensure_target(db, item) {
                Ok(tid) => {
                    let r = router::navigate(
                        db,
                        app,
                        &tid,
                        &router::NavigateOptions {
                            action: Some(ACTION_OPEN_APP.into()),
                            ..Default::default()
                        },
                    );
                    if r.success && r.verification_level == VerificationLevel::None.as_str() {
                        // 防御：成功但无证据时按「启动请求已提交」标注，不虚报窗口恢复
                        RestoreItemResult {
                            verification_level: VerificationLevel::LaunchRequested.as_str().into(),
                            ..from_nav(item, &r)
                        }
                    } else {
                        from_nav(item, &r)
                    }
                }
                Err(e) => skipped(item, e.to_string()),
            }
        }
        "url" => match ensure_target(db, item) {
            Ok(tid) => from_nav(
                item,
                &router::navigate(
                    db,
                    app,
                    &tid,
                    &router::NavigateOptions {
                        action: Some(ACTION_OPEN_URL.into()),
                        ..Default::default()
                    },
                ),
            ),
            Err(e) => skipped(item, e.to_string()),
        },
        "file" => {
            if !std::path::Path::new(item.path.trim()).is_file() {
                return skipped(item, format!("文件不存在: {}", item.path));
            }
            match ensure_target(db, item) {
                Ok(tid) => from_nav(
                    item,
                    &router::navigate(
                        db,
                        app,
                        &tid,
                        &router::NavigateOptions {
                            action: Some(ACTION_OPEN_FILE.into()),
                            ..Default::default()
                        },
                    ),
                ),
                Err(e) => skipped(item, e.to_string()),
            }
        }
        "directory" => {
            if !std::path::Path::new(item.path.trim()).is_dir() {
                return skipped(item, format!("目录不存在: {}", item.path));
            }
            match ensure_target(db, item) {
                Ok(tid) => from_nav(
                    item,
                    &router::navigate(
                        db,
                        app,
                        &tid,
                        &router::NavigateOptions {
                            action: Some(ACTION_OPEN_DIRECTORY.into()),
                            ..Default::default()
                        },
                    ),
                ),
                Err(e) => skipped(item, e.to_string()),
            }
        }
        "agent_session" => {
            let alive: i64 = match db.with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM agent_sessions WHERE source_id = ?1 AND external_id = ?2",
                    params![item.agent_source_id, item.agent_session_id],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            }) {
                Ok(n) => n,
                Err(e) => return failed(item, e.to_string()),
            };
            if alive == 0 {
                return skipped(item, "本地已无该 Agent 会话记录，无法恢复");
            }
            match ensure_target(db, item) {
                Ok(tid) => from_nav(
                    item,
                    &router::navigate(
                        db,
                        app,
                        &tid,
                        &router::NavigateOptions {
                            action: Some(ACTION_RESUME_SESSION.into()),
                            ..Default::default()
                        },
                    ),
                ),
                Err(e) => skipped(item, e.to_string()),
            }
        }
        other => failed(item, format!("未知条目类型: {}", other)),
    }
}

pub(crate) fn persist_item_result(db: &Db, snapshot_id: &str, r: &RestoreItemResult) {
    let now = now_iso();
    let _ = db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_snapshot_items
               SET last_result = ?1, last_verification = ?2, last_restored_at = ?3
             WHERE id = ?4 AND snapshot_id = ?5",
            params![r.outcome, r.verification_level, now, r.item_id, snapshot_id],
        )?;
        Ok::<_, AppError>(())
    });
}

pub(crate) fn finish_snapshot(db: &Db, snapshot_id: &str) {
    let now = now_iso();
    let _ = db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_snapshots
               SET last_restored_at = ?1, restore_count = restore_count + 1, updated_at = ?1
             WHERE id = ?2",
            params![now, snapshot_id],
        )?;
        Ok::<_, AppError>(())
    });
}

/// 同步执行恢复（命令层放到阻塞线程，避免卡 UI）。
/// 取消只在项间生效：已发出的启动请求无法撤回。
pub fn restore_snapshot(
    db: &Db,
    app: &AppHandle,
    snapshot_id: &str,
    operation_id: &str,
    cancel: &AtomicBool,
) -> AppResult<RestoreSummary> {
    let detail = get_snapshot(db, snapshot_id)?;
    let total = detail.items.len();
    let mut summary = RestoreSummary {
        snapshot_id: snapshot_id.to_string(),
        total,
        ..Default::default()
    };
    let _ = app.emit(
        "workspace-restore-progress",
        serde_json::json!({
            "snapshot_id": snapshot_id, "operation_id": operation_id, "index": 0, "total": total,
            "phase": "started", "item_id": null
        }),
    );
    for (i, item) in detail.items.iter().enumerate() {
        if cancel.load(Ordering::Acquire) {
            summary.cancelled += total - i;
            for rest in &detail.items[i..] {
                let r = RestoreItemResult {
                    item_id: rest.id.clone(),
                    display_name: rest.display_name.clone(),
                    item_kind: rest.item_kind.clone(),
                    outcome: "cancelled".into(),
                    action: None,
                    verification_level: VerificationLevel::None.as_str().into(),
                    fallback_used: false,
                    reason: Some("用户取消，尚未执行".into()),
                    geometry: None,
                };
                persist_item_result(db, snapshot_id, &r);
                summary.items.push(r);
            }
            break;
        }
        let _ = app.emit(
            "workspace-restore-progress",
            serde_json::json!({
                "snapshot_id": snapshot_id, "index": i, "total": total,
                "phase": "running", "item_id": item.id, "display_name": item.display_name
            }),
        );
        // 单项异常/panic 不得中断整个现场，也不得把失败报成成功
        let r = match std::panic::catch_unwind(AssertUnwindSafe(|| do_restore_item(db, app, item)))
        {
            Ok(r) => r,
            Err(_) => failed(item, "恢复该项时发生内部错误（已跳过，其余继续）"),
        };
        match r.outcome.as_str() {
            "restored" => summary.restored += 1,
            "failed" => summary.failed += 1,
            _ => summary.skipped += 1,
        }
        persist_item_result(db, snapshot_id, &r);
        let _ = app.emit(
            "workspace-restore-progress",
            serde_json::json!({
                "snapshot_id": snapshot_id, "index": i, "total": total,
                "phase": "item-done", "item_id": item.id, "result": r
            }),
        );
        summary.items.push(r);
        if i + 1 < total {
            // 间隔可被取消打断，避免用户等 30×350ms 才能停
            let deadline =
                std::time::Instant::now() + std::time::Duration::from_millis(RESTORE_INTERVAL_MS);
            while std::time::Instant::now() < deadline {
                if cancel.load(Ordering::Acquire) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
    }
    // 取消后剩余项已在循环内逐条持久化，这里不再重复写入
    finish_snapshot(db, snapshot_id);
    let _ = app.emit(
        "workspace-restore-progress",
        serde_json::json!({
            "snapshot_id": snapshot_id, "operation_id": operation_id, "index": total, "total": total,
            "phase": "done", "summary": summary
        }),
    );
    let _ = app.emit(
        "workspace-changed",
        serde_json::json!({ "kind": "restored" }),
    );
    Ok(summary)
}

pub(crate) fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "未知 panic".into()
    }
}

/// 启动后台恢复：同一时刻只允许一个现场（避免多个任务争抢前台）。
/// 已有恢复时先请求取消并等待其真正退出（最多 5s）；超时返回冲突错误，
/// 绝不允许新旧两个恢复并发运行。返回 Ok(true) 表示已受理。
pub fn start_restore(db: Arc<Db>, app: AppHandle, snapshot_id: String) -> AppResult<bool> {
    ensure_workspace_enabled(&db, "恢复")?;
    let op_id = uuid::Uuid::new_v4().to_string();
    // 桌面协调（2026-11-29）：恢复不抢占场景进入 / 工作流步骤（立即冲突）；
    // 恢复替换恢复时先转发取消给旧恢复并等待其退出（保留旧门禁替换语义）。
    // 工作流步骤 / 场景进入线程内的嵌套恢复按协调器重入规则直接放行。
    let desktop_guard = crate::desktop_ops::global()
        .begin_restore(
            &op_id,
            &snapshot_id,
            std::time::Duration::from_secs(5),
            |old_op| {
                let _ = request_cancel_operation(old_op);
            },
        )
        .map_err(|busy| {
            AppError::Conflict(format!(
                "另一项桌面操作（{}）正在进行，工作现场恢复未启动；请稍后重试",
                busy.holder
            ))
        })?;
    let cancel = restore_gate()
        .begin(&op_id, &snapshot_id, std::time::Duration::from_secs(5))
        .map_err(|busy| {
            AppError::Conflict(format!(
                "上一个工作现场恢复仍在退出（已等待 {}ms），请稍后重试",
                busy.waited_ms
            ))
        })?;
    let guard = gate::SlotGuard::new(restore_gate(), op_id.clone());

    let app2 = app.clone();
    let op2 = op_id.clone();
    let snapshot2 = snapshot_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 两个 guard 随闭包一起移动：正常/取消/失败/panic 均释放
        // （桌面协调槽按令牌、恢复门禁按 operation_id）。
        let _desktop_guard = desktop_guard;
        let _guard = guard;
        let outcome = std::panic::catch_unwind(AssertUnwindSafe(|| {
            restore_snapshot(&db, &app2, &snapshot2, &op2, &cancel)
        }));
        match outcome {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => {
                let _ = app2.emit(
                    "workspace-restore-progress",
                    serde_json::json!({
                        "snapshot_id": snapshot2, "operation_id": op2, "phase": "error",
                        "error": e.to_string()
                    }),
                );
            }
            Err(payload) => {
                let detail = panic_message(payload.as_ref());
                tracing::error!(operation_id = %op2, "工作现场恢复线程异常退出: {}", detail);
                let _ = app2.emit(
                    "workspace-restore-progress",
                    serde_json::json!({
                        "snapshot_id": snapshot2, "operation_id": op2, "phase": "error",
                        "error": format!("恢复线程异常退出：{}", detail)
                    }),
                );
            }
        }
    });
    Ok(true)
}

/// 当前前台窗口的可捕获列表（工作现场选择器用）。只返回身份元数据。
pub fn visible_capture_windows() -> Vec<serde_json::Value> {
    window_manager::top_windows_force()
        .into_iter()
        .filter(|w| !w.title.trim().is_empty())
        .take(80)
        .map(|w| {
            serde_json::json!({
                "hwnd": w.hwnd,
                "title": w.title,
                "class_name": w.class_name,
                "exe_path": w.exe_path,
                "is_minimized": w.is_minimized,
            })
        })
        .collect()
}

/// 命令层便捷函数：让 Tauri 状态能取到 Db。
pub fn db_from(app: &AppHandle) -> Option<Arc<Db>> {
    app.try_state::<Arc<Db>>().map(|s| s.inner().clone())
}
