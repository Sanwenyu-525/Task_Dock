//! 任务管理命令：CRUD、快速录入、筛选视图、重复任务、稍后提醒、Agent 关联。

use chrono::{DateTime, Duration, Local, TimeZone, Utc};

use rusqlite::{Connection, OptionalExtension};

use serde::{Deserialize, Deserializer, Serialize};

use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};

use crate::agents::{now_iso, validate_session_id, AgentHub};

use crate::db::{Db, RecurrenceRule, Task, TaskAgentLink};

use crate::diagnostics::trace;

use crate::diagnostics::{self, DiagLevel, DiagStatus, Diagnostics};

use crate::error::{AppError, AppResult};

use crate::nlp;

use crate::recurrence::RecurrenceRuleInput;

const TASK_SELECT: &str = "SELECT t.id, t.title, t.description, t.priority, t.status, t.category, t.tags, t.due_at, t.remind_at, t.advance_minutes, t.created_at, t.updated_at, t.completed_at,
     rr.id, rr.freq, rr.interval, rr.by_weekday, rr.by_monthday, rr.until, rr.anchor, rr.by_setpos,
     (SELECT COUNT(*) FROM (
       SELECT source_id, session_external_id FROM task_agent_links WHERE task_id = t.id
       UNION
       SELECT n.agent_source_id, n.agent_session_id FROM task_navigation_targets l
       JOIN navigation_targets n ON n.id = l.target_id
       WHERE l.task_id = t.id AND n.target_type = 'agent_session'
     )),
     (SELECT MIN(r.remind_at) FROM task_reminders r WHERE r.task_id = t.id AND r.fired = 0)
   FROM tasks t
   LEFT JOIN recurrence_rules rr ON rr.id = t.recurrence_rule_id";

#[tauri::command]
pub fn list_tasks(db: State<'_, Arc<Db>>, filter: TaskFilter) -> AppResult<Vec<Task>> {
    list_tasks_inner(&db, filter)
}

/// 单个任务读取：微件点击时主窗口列表可能因筛选未包含该任务，需要按 ID 取回详情。
#[tauri::command]
pub fn fetch_task(db: State<'_, Arc<Db>>, id: String) -> AppResult<Task> {
    get_task(&db, &id)
}

/// 创建任务。`trace_id` 为可选诊断链路标识：合法沿用、非法丢弃并重新生成、
/// None 不挂链路；只用于诊断事件关联，**不参与业务/鉴权判断**。
/// 跨窗口失效信号：主窗/Dock/桌面层收到后按节流重新拉取任务列表与统计。
fn notify_tasks_changed(app: &AppHandle, id: Option<&str>) {
    let payload = match id {
        Some(id) => serde_json::json!({ "id": id }),
        None => serde_json::json!({}),
    };
    let _ = app.emit("tasks-changed", payload);
}

#[tauri::command]
pub fn create_task(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    diag: State<'_, Arc<Diagnostics>>,
    trace_id: Option<String>,
    input: TaskInput,
) -> AppResult<Task> {
    let diag = diag.inner().clone();
    let trace = resolve_external_trace(&trace_id);
    let started = std::time::Instant::now();

    match create_task_inner(&db, input) {
        Ok(task) => {
            let elapsed = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;
            record_trace_event(
                &diag,
                &trace,
                diagnostics::event(DiagLevel::Info, "task", "create_task", "success")
                    .status(DiagStatus::Success)
                    .stage("persist")
                    .duration_ms(elapsed),
            );
            notify_tasks_changed(&app, Some(&task.id));
            Ok(task)
        }
        Err(err) => {
            let level = DiagLevel::from_category(err.category().as_str());
            record_trace_event(
                &diag,
                &trace,
                diagnostics::event(level, "task", "create_task", "failed")
                    .status(DiagStatus::Failed)
                    .stage("persist")
                    .from_error(&err)
                    .message("任务创建失败"),
            );
            Err(err)
        }
    }
}

#[tauri::command]
pub fn task_stats(db: State<'_, Arc<Db>>) -> AppResult<TaskStats> {
    task_stats_inner(&db)
}

#[tauri::command]
pub fn update_task(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    id: String,
    input: TaskInput,
) -> AppResult<Task> {
    let task = update_task_inner(&db, &id, input)?;
    notify_tasks_changed(&app, Some(&task.id));
    Ok(task)
}

/// UI 编辑用的乐观并发更新：`expected_updated_at` 与任务当前 `updated_at`
/// 不一致时返回 `CONFLICT`，**不写库**。
///
/// 为什么单独开命令而不是改 `update_task`：`update_task` 被既有调用方共用，
/// 加必填参数会改变所有调用点语义；这里保持旧入口不变，只给编辑器提供 CAS。
/// 校验与写入在**同一个事务**内，避免「校验通过后被别的写入插队」。
#[tauri::command]
pub fn update_task_cas(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    id: String,
    input: TaskInput,
    expected_updated_at: Option<String>,
) -> AppResult<Task> {
    let task = update_task_cas_inner(&db, &id, input, expected_updated_at.as_deref())?;
    notify_tasks_changed(&app, Some(&task.id));
    Ok(task)
}

#[tauri::command]
pub fn toggle_task(app: AppHandle, db: State<'_, Arc<Db>>, id: String) -> AppResult<Task> {
    let task = toggle_task_inner(&db, &id)?;
    // 跨窗口失效信号：只带非敏感的任务 ID；主窗收到后按节流重新拉取列表/统计。
    let _ = app.emit("tasks-changed", serde_json::json!({ "id": task.id }));
    Ok(task)
}

#[tauri::command]
pub fn undo_task_completion(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    id: String,
    updated_at: String,
) -> AppResult<Task> {
    let task = toggle_task_checked(&db, &id, Some(&updated_at))?;
    let _ = app.emit("tasks-changed", serde_json::json!({ "id": task.id }));
    Ok(task)
}

#[tauri::command]
pub fn delete_task(app: AppHandle, db: State<'_, Arc<Db>>, id: String) -> AppResult<()> {
    let deleted = db.with_conn(|conn| {
        Ok(conn.execute("DELETE FROM tasks WHERE id = ?1", rusqlite::params![id])?)
    })?;
    if deleted == 0 {
        return Err(AppError::NotFound(format!("任务不存在: {}", id)));
    }
    notify_tasks_changed(&app, Some(&id));
    Ok(())
}

/// 自然语言解析预览（不落库）。
#[tauri::command]
pub fn parse_quick_add(text: String) -> AppResult<nlp::ParsedInput> {
    if text.trim().is_empty() {
        return Err(AppError::Validation("内容为空".into()));
    }
    Ok(nlp::parse(&text))
}

/// 从自然语言直接创建任务（用户确认后的结果）。
#[tauri::command]
pub fn create_from_quick_add(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    text: String,
    due_at: Option<String>,
    recurrence: Option<RecurrenceRuleInput>,
    advance_minutes: Option<i64>,
) -> AppResult<Task> {
    let parsed = nlp::parse(&text);
    let input = TaskInput {
        title: parsed.title,
        description: String::new(),
        priority: None,
        category: None,
        tags: None,
        due_at: tri(due_at.or_else(|| parsed.due_at.map(|d| d.with_timezone(&Utc).to_rfc3339()))),
        remind_at: None,
        advance_minutes: advance_minutes.or(parsed.advance_minutes),
        recurrence: recurrence.or(parsed.recurrence).map(Some),
    };
    let task = create_task_inner(&db, input)?;
    notify_tasks_changed(&app, Some(&task.id));
    Ok(task)
}

#[tauri::command]
pub fn snooze_reminder(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    task_id: String,
    minutes: i64,
) -> AppResult<SnoozeResult> {
    let result = snooze_reminder_inner(&db, &task_id, minutes)?;
    // 统一反馈通道：任何入口（任务卡 / 详情 / 倒计时 / 桌面通知）延后成功后，
    // 主窗口都能弹带「撤销」的 Toast；撤销只作用于本次实际改动的行。
    let _ = tauri::Emitter::emit(
        &app,
        "reminder-snoozed",
        serde_json::to_value(&result).unwrap_or(serde_json::json!({})),
    );
    Ok(result)
}

#[tauri::command]
pub fn undo_snooze(
    db: State<'_, Arc<Db>>,
    task_id: String,
    changes: Vec<SnoozeChange>,
    inserted_id: Option<String>,
) -> AppResult<(usize, usize)> {
    undo_snooze_inner(&db, &task_id, &changes, inserted_id.as_deref())
}

#[tauri::command]
pub fn active_reminders(db: State<'_, Arc<Db>>) -> AppResult<Vec<ActiveReminder>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT r.id, r.task_id, t.title, r.remind_at, r.occurrence, r.kind, t.status,
                    (t.recurrence_rule_id IS NOT NULL)
             FROM task_reminders r JOIN tasks t ON t.id = r.task_id
             WHERE r.fired = 0 AND t.status = 'pending'
             ORDER BY r.remind_at ASC LIMIT 20",
        )?;
        let rows = stmt.query_map([], |r| {
            let remind_at: String = r.get(3)?;
            let occurrence: String = r.get(4)?;
            Ok(ActiveReminder {
                reminder_id: r.get(0)?,
                task_id: r.get(1)?,
                task_title: r.get(2)?,
                snoozed: remind_at != occurrence,
                remind_at,
                occurrence,
                kind: r.get(5)?,
                task_status: r.get(6)?,
                has_recurrence: r.get::<_, i64>(7)? != 0,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

/// 取消提醒：删除该任务全部未触发提醒。
///
/// - 重复任务的 due 提醒是推进引擎的输入，删除会让任务永久卡死，
///   这里明确拒绝（而不是悄悄破坏推进）；
/// - 已触发的提醒历史不删（通知历史同样保留）。
#[tauri::command]
pub fn cancel_reminders(db: State<'_, Arc<Db>>, task_id: String) -> AppResult<usize> {
    db.with_conn(|conn| {
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM tasks WHERE id = ?1",
                rusqlite::params![task_id],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::NotFound(format!("任务不存在: {}", task_id)));
        }
        let recurring: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tasks WHERE id = ?1 AND recurrence_rule_id IS NOT NULL",
            rusqlite::params![task_id],
            |r| r.get(0),
        )?;
        if recurring > 0 {
            return Err(AppError::Validation(
                "重复任务的提醒由规则推进，无法单独取消；请编辑任务调整重复规则".into(),
            ));
        }
        let tx = conn.unchecked_transaction()?;
        let n = tx.execute(
            "DELETE FROM task_reminders WHERE task_id = ?1 AND fired = 0",
            rusqlite::params![task_id],
        )?;
        tx.commit()?;
        Ok(n)
    })
}

// ── 任务 ↔ Agent 关联 ────────────────────────────────────────

#[tauri::command]
pub fn link_task_agent(
    db: State<'_, Arc<Db>>,
    hub: State<'_, std::sync::Arc<AgentHub>>,
    task_id: String,
    source_id: String,
    session_external_id: String,
    run_external_id: Option<String>,
) -> AppResult<TaskAgentLink> {
    let _ = &hub;
    link_task_agent_inner(
        &db,
        &task_id,
        &source_id,
        &session_external_id,
        run_external_id.as_deref(),
    )
}

#[tauri::command]
pub fn unlink_task_agent(db: State<'_, Arc<Db>>, link_id: String) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM task_agent_links WHERE id = ?1",
            rusqlite::params![link_id],
        )?;
        Ok::<_, AppError>(())
    })
}

#[tauri::command]
pub fn list_task_links(db: State<'_, Arc<Db>>, task_id: String) -> AppResult<Vec<TaskAgentLink>> {
    list_task_links_inner(&db, &task_id)
}

/// Agent 执行结果中的待处理事项 → 新普通任务（必须经用户确认后由前端调用）。
#[tauri::command]
pub fn pending_items_to_tasks(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    items: Vec<String>,
) -> AppResult<Vec<Task>> {
    let mut out = Vec::new();
    for item in items {
        let item = item.trim();
        if item.is_empty() || item.chars().count() > 200 {
            continue;
        }
        let task = create_task_inner(
            &db,
            TaskInput {
                title: item.to_string(),
                ..Default::default()
            },
        )?;
        out.push(task);
    }
    if !out.is_empty() {
        notify_tasks_changed(&app, None);
    }
    Ok(out)
}

// ── 任务提醒联动（v41）：任务 ↔ 场景 / 工作现场 ─────────────────────
//
// 一条任务最多一条联动（通知卡不堆多个启动按钮）。只存目标 UUID，不落窗口
// 标题/路径/HWND；目标存在性在写入与读取时都校验（双保险），删除目标在
// scenario::delete_guarded / workspace::delete_snapshot 的事务里同步清理，
// 删除任务经外键级联清理。提醒触发时绝不自动执行联动，只在用户点击时执行。

const LINK_KIND_WORKSPACE: &str = "workspace";

const LINK_KIND_SCENE: &str = "scene";

#[tauri::command]
pub fn task_reminder_link_get(
    db: State<'_, Arc<Db>>,
    task_id: String,
) -> AppResult<Option<TaskReminderLink>> {
    reminder_link_get_inner(&db, &task_id)
}

#[tauri::command]
pub fn task_reminder_link_set(
    db: State<'_, Arc<Db>>,
    task_id: String,
    kind: String,
    target_id: String,
) -> AppResult<TaskReminderLink> {
    reminder_link_set_inner(&db, &task_id, &kind, &target_id)
}

#[tauri::command]
pub fn task_reminder_link_clear(db: State<'_, Arc<Db>>, task_id: String) -> AppResult<()> {
    reminder_link_clear_inner(&db, &task_id)
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod trace_wiring_tests {
    use super::*;
    use crate::diagnostics::trace;

    #[test]
    fn valid_trace_is_adopted() {
        let valid = "0123456789abcdef";
        assert_eq!(
            resolve_external_trace(&Some(valid.to_string())).as_deref(),
            Some(valid)
        );
    }

    #[test]
    fn invalid_trace_is_dropped_and_regenerated() {
        let cases = [
            "0123456789ABCDEF", // 大写非法
            "not-a-trace!!",    // 非 hex
            "0123456789abcde",  // 长度不足
            "",                 // 空串
        ];
        for bad in cases {
            let resolved = resolve_external_trace(&Some(bad.to_string()))
                .expect("非法 trace 应被替换为新生成的链路 ID");
            assert_ne!(resolved, bad);
            assert!(
                trace::validate_external_id(&resolved).is_some(),
                "重新生成的 ID 必须合法: {resolved}"
            );
        }
        // 超长同样丢弃并重新生成。
        let overlong = "x".repeat(64);
        let resolved = resolve_external_trace(&Some(overlong)).expect("超长 trace 应被替换");
        assert!(trace::validate_external_id(&resolved).is_some());
    }

    #[test]
    fn none_trace_keeps_no_context() {
        // 旧调用方不传：保持无链路上下文，行为与旧版一致。
        assert!(resolve_external_trace(&None).is_none());
    }

    #[test]
    fn event_builder_attaches_trace_to_event() {
        let trace_id = trace::new_trace_id();
        let event = diagnostics::event(DiagLevel::Info, "task", "create_task", "success")
            .trace(&trace_id)
            .build();
        assert_eq!(event.trace_id.as_deref(), Some(trace_id.as_str()));
    }
}

pub(crate) mod completion;
mod core;
mod lifecycle;
mod links;
mod reminders;

pub use core::*;
pub use lifecycle::*;
pub use links::*;
pub use reminders::*;
