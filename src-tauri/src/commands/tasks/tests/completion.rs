//! 桌面与 Agent 完成入口：规则耗尽约定、幂等与守卫失败回滚。

use super::*;
use crate::agent_access::{service, store, Principal, Source};
use crate::mcp::{auth, permissions};

fn writable_agent(db: &Db) -> Principal {
    let agent = auth::create_agent(db, "completion-test", "完成回归测试").unwrap();
    auth::set_agent_scope(db, &agent.info.id, "project_rw").unwrap();
    permissions::grant(db, &agent.info.id, "tasks.write", "").unwrap();
    Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli)
}

fn daily_task(db: &Db) -> Task {
    create(
        db,
        "每日任务",
        Some((Utc::now() + Duration::hours(2)).to_rfc3339()),
        Some(RecurrenceRuleInput {
            freq: "daily".into(),
            interval: 1,
            by_weekday: vec![],
            by_monthday: None,
            by_setpos: None,
        }),
    )
}

fn exhausted_task(db: &Db) -> Task {
    let task = daily_task(db);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE recurrence_rules SET until=?1 WHERE id=?2",
            rusqlite::params![task.due_at, task.recurrence.as_ref().unwrap().id],
        )?;
        Ok(())
    })
    .unwrap();
    get_task(db, &task.id).unwrap()
}

#[derive(Debug, PartialEq)]
struct CompletionState {
    task: serde_json::Value,
    reminders: Vec<(String, String, i64, Option<String>)>,
    events: Vec<(Option<String>, String)>,
    revision: (i64, String, String),
}

fn completion_state(db: &Db, id: &str) -> CompletionState {
    let task = serde_json::to_value(get_task(db, id).unwrap()).unwrap();
    db.with_read(|conn| {
        let reminders = conn
            .prepare("SELECT id, remind_at, fired, fired_at FROM task_reminders WHERE task_id=?1 ORDER BY id")?
            .query_map([id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        let events = conn
            .prepare("SELECT due_at, kind FROM task_completion_events WHERE task_id=?1 ORDER BY id")?
            .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(CompletionState {
            task,
            reminders,
            events,
            revision: store::read_revision(conn, "task", id)?,
        })
    })
    .unwrap()
}

#[test]
fn desktop_toggle_leaves_exhausted_recurrence_unchanged() {
    let db = db();
    let task = exhausted_task(&db);
    let before = completion_state(&db, &task.id);
    assert!(!before.reminders.is_empty());
    assert!(before.events.is_empty());

    for _ in 0..2 {
        let returned = toggle_task_inner(&db, &task.id).unwrap();
        assert_eq!(returned.status, "pending");
        assert_eq!(returned.due_at, task.due_at);
        assert_eq!(completion_state(&db, &task.id), before);
    }
}

#[test]
fn agent_complete_finishes_exhausted_recurrence_once_without_reopening() {
    let db = db();
    let principal = writable_agent(&db);
    let task = exhausted_task(&db);
    let base = service::task_revision(&db, &task).unwrap();
    let done =
        service::complete_task_guarded(&db, &principal, &task.id, Some(base), &store::NoGuard)
            .unwrap();
    assert_eq!(done.status, "completed");
    assert_eq!(done.due_at, task.due_at);
    assert!(done.recurrence.is_some());
    assert!(done.completed_at.is_some());
    assert!(done.next_remind_at.is_none());
    let completed = completion_state(&db, &task.id);
    assert!(completed.reminders.iter().all(|row| row.2 == 1));
    assert_eq!(completed.events, vec![(task.due_at.clone(), "once".into())]);
    assert_eq!(done.revision, Some(base + 1));

    let replay =
        service::complete_task_guarded(&db, &principal, &task.id, done.revision, &store::NoGuard)
            .unwrap();
    assert_eq!(replay.status, "completed");
    assert_eq!(replay.revision, done.revision);
    assert_eq!(completion_state(&db, &task.id), completed);
}

struct RejectCompletion<'a>(&'a Task);

impl store::WriteGuard for RejectCompletion<'_> {
    fn check(&self, _conn: &Connection) -> AppResult<()> {
        Ok(())
    }

    fn complete(&self, conn: &Connection) -> AppResult<()> {
        // 故障必须发生在业务与 revision 已写入之后，不能用前置拒绝冒充回滚。
        let original = self.0;
        let updated = get_task_in_conn(conn, &original.id)?;
        let (due, kind): (Option<String>, String) = conn.query_row(
            "SELECT due_at, kind FROM task_completion_events WHERE task_id=?1",
            [&original.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(due, original.due_at);
        if original.recurrence.is_some() {
            assert_eq!(kind, "recurring");
            assert_eq!(updated.status, "pending");
            assert_ne!(updated.due_at, original.due_at);
        } else {
            assert_eq!(kind, "once");
            assert_eq!(updated.status, "completed");
        }
        assert_eq!(store::read_revision(conn, "task", &original.id)?.0, 1);
        Err(AppError::Conflict(
            "injected completion guard failure".into(),
        ))
    }
}

#[test]
fn agent_completion_guard_failure_rolls_back_task_reminders_events_and_revision() {
    let db = db();
    let principal = writable_agent(&db);
    for recurring in [false, true] {
        let task = if recurring {
            daily_task(&db)
        } else {
            create(
                &db,
                "一次性任务",
                Some((Utc::now() + Duration::hours(2)).to_rfc3339()),
                None,
            )
        };
        let before = completion_state(&db, &task.id);
        let error = service::complete_task_guarded(
            &db,
            &principal,
            &task.id,
            Some(0),
            &RejectCompletion(&task),
        )
        .unwrap_err();
        assert!(
            matches!(&error, AppError::Conflict(message) if message == "injected completion guard failure")
        );
        assert_eq!(completion_state(&db, &task.id), before);
    }
}
