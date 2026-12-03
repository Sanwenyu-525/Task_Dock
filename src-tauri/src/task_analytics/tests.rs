use super::*;
use crate::commands::tasks::{create_task_inner, toggle_task_inner, TaskInput};
use crate::recurrence::RecurrenceRuleInput;

/// 建表由迁移 v24 完成（`tmp/acceptance/task-analytics/schema.sql` 已落地到 MIGRATIONS）。
fn setup() -> Db {
    Db::open_in_memory().unwrap()
}

fn fixed_now() -> DateTime<Local> {
    Local.with_ymd_and_hms(2026, 11, 4, 10, 30, 0).unwrap()
}

fn local_iso(y: i32, m: u32, d: u32, h: u32, min: u32) -> String {
    Local
        .with_ymd_and_hms(y, m, d, h, min, 0)
        .unwrap()
        .with_timezone(&Utc)
        .to_rfc3339()
}

/// 依赖真实 `toggle_task_inner`（完成时间取当前时钟）的用例必须按「今天」取日期：
/// 写死具体日期会在第二天起把完成事件排除在 `report_at` 的当日窗口外。
fn today_at(hour: u32, minute: u32) -> String {
    let date = Local::now().date_naive();
    Local
        .from_local_datetime(&date.and_hms_opt(hour, minute, 0).unwrap())
        .unwrap()
        .with_timezone(&Utc)
        .to_rfc3339()
}

fn day_offset(days: i64, hour: u32, minute: u32) -> String {
    let date = Local::now().date_naive() + chrono::Duration::days(days);
    Local
        .from_local_datetime(&date.and_hms_opt(hour, minute, 0).unwrap())
        .unwrap()
        .with_timezone(&Utc)
        .to_rfc3339()
}

fn task_input(
    title: &str,
    due: Option<String>,
    recurrence: Option<RecurrenceRuleInput>,
) -> TaskInput {
    TaskInput {
        title: title.to_string(),
        due_at: Some(due),
        recurrence: Some(recurrence),
        ..Default::default()
    }
}

fn daily() -> RecurrenceRuleInput {
    RecurrenceRuleInput {
        freq: "daily".into(),
        interval: 1,
        by_weekday: vec![],
        by_monthday: None,
        by_setpos: None,
    }
}

fn count_events(db: &Db) -> i64 {
    db.with_read(|conn| {
        Ok(
            conn.query_row("SELECT COUNT(*) FROM task_completion_events", [], |r| {
                r.get(0)
            })?,
        )
    })
    .unwrap()
}

/// 插入一条无截止时间的待办任务（FK 目标），用于只验证完成事件口径的场景。
fn insert_pending_task(db: &Db, id: &str) {
    db.with_conn(|conn| {
        let now = crate::agents::now_iso();
        conn.execute(
            "INSERT INTO tasks
                   (id, title, description, priority, status, category, tags, due_at, remind_at,
                    advance_minutes, recurrence_rule_id, created_at, updated_at, completed_at)
                 VALUES (?1, ?1, '', 2, 'pending', '', '[]', NULL, NULL, 0, NULL, ?2, ?2, NULL)",
            rusqlite::params![id, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn record_at(db: &Db, id: &str, completed_at: &str) {
    db.with_conn(|conn| record_completion(conn, id, completed_at, None, "", 2, "once"))
        .unwrap();
}

fn record_at_due(db: &Db, id: &str, completed_at: &str, due_at: &str) {
    db.with_conn(|conn| record_completion(conn, id, completed_at, Some(due_at), "", 2, "once"))
        .unwrap();
}

#[test]
fn unknown_range_is_rejected() {
    assert!(RangeKind::parse(Some("year")).is_err());
    assert_eq!(RangeKind::parse(None).unwrap(), RangeKind::Day);
    assert_eq!(RangeKind::parse(Some("week")).unwrap(), RangeKind::Week);
}

#[test]
fn empty_db_has_null_rates_and_zero_buckets() {
    let db = setup();
    let report = report_at(&db, RangeKind::Day, fixed_now()).unwrap();
    assert_eq!(report.range, "day");
    assert_eq!(report.summary.completed, 0);
    assert_eq!(report.summary.due, 0);
    assert_eq!(report.summary.completion_rate, None);
    assert_eq!(report.summary.overdue_rate, None);
    assert_eq!(report.trend.len(), 14);
    assert!(report.trend.iter().all(|p| p.completed == 0 && p.due == 0));
    assert!(report.by_category.is_empty());
    assert_eq!(report.by_priority.len(), 4);
    assert!(report.by_priority.iter().all(|p| p.completed == 0));
    assert!(report.definitions.completion_rate.contains("分母"));
    assert!(report.history_complete, "空库没有缺失期次");
}

#[test]
fn completing_task_records_event_and_full_rate() {
    let db = setup();
    // 截止时间放到当天末尾，避免真实时钟决定「是否晚于截止」而影响完成率断言。
    let today_due = today_at(23, 59);
    let task = create_task_inner(&db, task_input("写报告", Some(today_due), None)).unwrap();
    toggle_task_inner(&db, &task.id).unwrap();

    assert_eq!(count_events(&db), 1);
    let report = report_at(&db, RangeKind::Day, Local::now()).unwrap();
    assert_eq!(report.summary.completed, 1);
    assert_eq!(report.summary.recurring_completed, 0);
    assert_eq!(report.summary.due, 1);
    assert_eq!(report.summary.due_completed, 1);
    assert_eq!(report.summary.completion_rate, Some(1.0));
}

#[test]
fn reopening_removes_completion_event() {
    let db = setup();
    let task = create_task_inner(
        &db,
        task_input("可撤销", Some(local_iso(2026, 11, 4, 9, 0)), None),
    )
    .unwrap();
    toggle_task_inner(&db, &task.id).unwrap();
    assert_eq!(count_events(&db), 1);
    toggle_task_inner(&db, &task.id).unwrap(); // 重新打开
    assert_eq!(count_events(&db), 0);
    let report = report_at(&db, RangeKind::Day, fixed_now()).unwrap();
    assert_eq!(report.summary.completed, 0);
    assert_eq!(report.summary.due, 1);
    assert_eq!(report.summary.due_completed, 0);
    assert_eq!(report.summary.completion_rate, Some(0.0));
}

#[test]
fn duplicate_completion_for_same_occurrence_is_ignored() {
    let db = setup();
    let due = local_iso(2026, 11, 4, 9, 0);
    let task = create_task_inner(&db, task_input("同一期次", Some(due.clone()), None)).unwrap();
    record_at_due(&db, &task.id, &local_iso(2026, 11, 4, 10, 0), &due);
    record_at_due(&db, &task.id, &local_iso(2026, 11, 4, 10, 1), &due);
    assert_eq!(
        count_events(&db),
        1,
        "同一 (task_id, due_at) 只能有一条用户事件"
    );
}

#[test]
fn reopening_removes_backfilled_completion_event() {
    let db = setup();
    let due = local_iso(2026, 11, 3, 9, 0);
    let completed_at = local_iso(2026, 11, 3, 10, 0);
    let task = create_task_inner(&db, task_input("升级前完成", Some(due.clone()), None)).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE tasks SET status = 'completed', completed_at = ?1 WHERE id = ?2",
            rusqlite::params![completed_at, task.id],
        )?;
        conn.execute(
            "INSERT INTO task_completion_events
                   (id, task_id, completed_at, due_at, category, priority, origin, kind, created_at)
                 VALUES (?1, ?2, ?3, ?4, '', 2, 'backfill', 'once', ?3)",
            rusqlite::params![uuid::Uuid::new_v4().to_string(), task.id, completed_at, due],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    assert_eq!(count_events(&db), 1);

    toggle_task_inner(&db, &task.id).unwrap(); // 重新打开
    assert_eq!(count_events(&db), 0, "回填事件也必须随重新打开撤销");
}

#[test]
fn editing_due_after_completion_does_not_double_count_due_occurrence() {
    let db = setup();
    let original_due = local_iso(2026, 11, 2, 9, 0);
    let completed_at = local_iso(2026, 11, 4, 10, 0);
    let task =
        create_task_inner(&db, task_input("改期", Some(original_due.clone()), None)).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE tasks SET status = 'completed', completed_at = ?1 WHERE id = ?2",
            rusqlite::params![completed_at, task.id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    record_at_due(&db, &task.id, &completed_at, &original_due);

    // 完成后修改截止时间：到期发生仍以完成事件的 due 快照为准。
    let edit = TaskInput {
        title: "改期".into(),
        due_at: Some(Some(local_iso(2026, 11, 4, 9, 0))),
        ..Default::default()
    };
    crate::commands::tasks::update_task_inner(&db, &task.id, edit).unwrap();

    let report = report_at(&db, RangeKind::Week, fixed_now()).unwrap();
    assert_eq!(report.summary.due, 1, "同一完成事实只能对应一次到期发生");
    assert_eq!(report.summary.due_completed, 1);
}

#[test]
fn recurring_completion_records_each_occurrence_without_completing_task() {
    let db = setup();
    let yesterday = Local.with_ymd_and_hms(2026, 11, 3, 9, 0, 0).unwrap();
    let task = create_task_inner(
        &db,
        task_input(
            "每日站会",
            Some(yesterday.with_timezone(&Utc).to_rfc3339()),
            Some(daily()),
        ),
    )
    .unwrap();

    toggle_task_inner(&db, &task.id).unwrap();
    toggle_task_inner(&db, &task.id).unwrap();

    let after = crate::commands::tasks::get_task(&db, &task.id).unwrap();
    assert_eq!(after.status, "pending", "重复任务完成后必须保持 pending");
    assert!(after.due_at.is_some());
    assert_eq!(count_events(&db), 2);
    // 完成事件由真实 `toggle_task_inner` 按当前时钟写入，统计窗口也必须用
    // 当前时间；写死 `fixed_now()` 会在今天与 2026-11-04 不在同一周时读成 0。
    let report = report_at(&db, RangeKind::Week, Local::now()).unwrap();
    assert_eq!(report.summary.completed, 2);
    assert_eq!(report.summary.recurring_completed, 2);
}

/// v0.10 原子性 #1：重复任务正常完成 → 期次推进且恰好一条「本期」事件。
#[test]
fn recurring_completion_writes_one_event_for_consumed_occurrence() {
    let db = setup();
    let due = local_iso(2026, 11, 4, 23, 59);
    let task = create_task_inner(
        &db,
        task_input("每日复盘", Some(due.clone()), Some(daily())),
    )
    .unwrap();

    toggle_task_inner(&db, &task.id).unwrap();

    let after = crate::commands::tasks::get_task(&db, &task.id).unwrap();
    assert_eq!(after.status, "pending");
    assert_ne!(
        after.due_at.as_deref(),
        Some(due.as_str()),
        "应推进到下一期"
    );
    let rows: Vec<(String, Option<String>, String)> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT completed_at, due_at, kind FROM task_completion_events WHERE task_id = ?1",
            )?;
            let rows = stmt
                .query_map(rusqlite::params![task.id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .unwrap();
    assert_eq!(rows.len(), 1, "一期只允许一条完成事件");
    assert_eq!(
        rows[0].1.as_deref(),
        Some(due.as_str()),
        "事件归属被消耗的期次"
    );
    assert_eq!(rows[0].2, "recurring");
}

/// v0.10 原子性 #2（失败注入）：事件插入失败时，期次推进与提醒重建必须整体回滚。
#[test]
fn completion_event_failure_rolls_back_advance_and_reminders() {
    let db = setup();
    let due = local_iso(2026, 11, 4, 23, 59);
    let task = create_task_inner(
        &db,
        task_input("每日站会", Some(due.clone()), Some(daily())),
    )
    .unwrap();
    let reminders_before: Vec<(String, String)> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT remind_at, kind FROM task_reminders WHERE task_id = ?1 ORDER BY remind_at",
            )?;
            let rows = stmt
                .query_map(rusqlite::params![task.id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .unwrap();
    assert!(!reminders_before.is_empty(), "前置条件：任务应有待触发提醒");

    // 真实失败注入：事件表插入时 ABORT，模拟「第 4 步写入失败」。
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER inject_completion_failure BEFORE INSERT ON task_completion_events
                 BEGIN SELECT RAISE(ABORT, 'injected completion failure'); END;",
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let err = toggle_task_inner(&db, &task.id).unwrap_err();
    assert!(
        format!("{err}").contains("injected"),
        "应返回真实失败原因: {err}"
    );

    let after = crate::commands::tasks::get_task(&db, &task.id).unwrap();
    assert_eq!(
        after.due_at.as_deref(),
        Some(due.as_str()),
        "任务期次必须回滚"
    );
    assert_eq!(count_events(&db), 0, "不得留下半条完成事实");
    let reminders_after: Vec<(String, String)> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT remind_at, kind FROM task_reminders WHERE task_id = ?1 ORDER BY remind_at",
            )?;
            let rows = stmt
                .query_map(rusqlite::params![task.id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .unwrap();
    assert_eq!(reminders_after, reminders_before, "提醒必须回滚到原期次");

    // 回滚后事务仍可正常提交：移除注入后重试成功且只有一条事件。
    db.with_conn(|conn| {
        conn.execute_batch("DROP TRIGGER inject_completion_failure;")?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    toggle_task_inner(&db, &task.id).unwrap();
    assert_eq!(count_events(&db), 1);
}

/// v0.10 原子性 #3：同一期次被并发/重放推进时，后到者必须 Conflict 且不改数据。
#[test]
fn replay_with_same_occurrence_conflicts_without_advancing() {
    use crate::scheduler::{advance_recurrence_tx, AdvanceOutcome};
    let db = setup();
    let due = local_iso(2026, 11, 4, 23, 59);
    let task = create_task_inner(
        &db,
        task_input("每日站会", Some(due.clone()), Some(daily())),
    )
    .unwrap();

    let first = db
        .with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            let out = advance_recurrence_tx(&tx, &task.id, Some(due.as_str()), &Utc::now())?;
            tx.commit()?;
            Ok(out)
        })
        .unwrap();
    let expected_to = match first {
        AdvanceOutcome::Advanced { to_due, .. } => to_due,
        other => panic!("首次推进应成功: {other:?}"),
    };

    // 重放同一个 expected_due（模拟第二个并发请求持有旧快照）
    let second = db
        .with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            let out = advance_recurrence_tx(&tx, &task.id, Some(due.as_str()), &Utc::now())?;
            tx.commit()?;
            Ok(out)
        })
        .unwrap();
    assert_eq!(second, AdvanceOutcome::Conflict, "同一期次不得推进两次");

    let after = crate::commands::tasks::get_task(&db, &task.id).unwrap();
    assert_eq!(
        after.due_at.as_deref(),
        Some(expected_to.as_str()),
        "期次保持不变"
    );
}

/// v0.10 原子性 #5：自动到期推进（调度器路径）不是用户完成，不得写完成事件。
#[test]
fn auto_advance_does_not_create_user_events() {
    use crate::scheduler::advance_recurrence_tx;
    let db = setup();
    let due = local_iso(2026, 11, 4, 23, 59);
    let task = create_task_inner(
        &db,
        task_input("每日站会", Some(due.clone()), Some(daily())),
    )
    .unwrap();

    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let _ = advance_recurrence_tx(&tx, &task.id, Some(due.as_str()), &Utc::now())?;
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    assert_eq!(count_events(&db), 0, "自动推进不得伪造成用户完成");
    let after = crate::commands::tasks::get_task(&db, &task.id).unwrap();
    assert_ne!(after.due_at.as_deref(), Some(due.as_str()));
}

#[test]
fn late_completion_counts_as_overdue() {
    let db = setup();
    let due = local_iso(2026, 11, 2, 9, 0);
    let task = create_task_inner(&db, task_input("迟交", Some(due.clone()), None)).unwrap();
    // 完成事件用固定时刻写入：真实 toggle 取当前时钟，写死的统计窗口会随
    // 运行日期漂移（2026-11-04 之后必然读成 0）。本用例验证统计口径，不验证时钟。
    let completed_at = local_iso(2026, 11, 3, 10, 0);
    record_at_due(&db, &task.id, &completed_at, &due);
    // 与 toggle 的落库形态一致：任务行也要标完成，否则统计把「未完成 ·
    // 有旧事件」当作重开后的残留事件，覆盖掉这次完成。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE tasks SET status = 'completed', completed_at = ?1 WHERE id = ?2",
            rusqlite::params![completed_at, task.id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let report = report_at(&db, RangeKind::Week, fixed_now()).unwrap();
    assert_eq!(report.summary.completed, 1);
    assert_eq!(report.summary.due, 1);
    assert_eq!(report.summary.due_completed, 1);
    assert_eq!(report.summary.due_overdue, 1);
    assert_eq!(report.summary.completion_rate, Some(1.0));
    assert_eq!(report.summary.overdue_rate, Some(1.0));
}

#[test]
fn pending_past_due_counts_as_overdue_but_future_due_does_not() {
    let db = setup();
    create_task_inner(
        &db,
        task_input("逾期未做", Some(local_iso(2026, 11, 3, 9, 0)), None),
    )
    .unwrap();
    create_task_inner(
        &db,
        task_input("今晚到期", Some(local_iso(2026, 11, 4, 23, 0)), None),
    )
    .unwrap();

    // 本周窗口同时覆盖 11-03（已过）与 11-04（未到），分母固定为「本周到期任务数」。
    let report = report_at(&db, RangeKind::Week, fixed_now()).unwrap();
    assert_eq!(report.summary.completed, 0);
    assert_eq!(report.summary.due, 2);
    assert_eq!(report.summary.due_completed, 0);
    assert_eq!(report.summary.due_overdue, 1);
    assert_eq!(report.summary.overdue_rate, Some(0.5));
}

#[test]
fn local_day_boundary_is_not_utc() {
    let db = setup();
    insert_pending_task(&db, "early");
    insert_pending_task(&db, "late");
    // 本地 00:30 → UTC 前一天 16:30，必须计入「今日」。
    record_at(&db, "early", &local_iso(2026, 11, 4, 0, 30));
    // 本地前一天 23:30 → 不计入「今日」。
    record_at(&db, "late", &local_iso(2026, 11, 3, 23, 30));

    let day = report_at(&db, RangeKind::Day, fixed_now()).unwrap();
    assert_eq!(day.summary.completed, 1);
    let week = report_at(&db, RangeKind::Week, fixed_now()).unwrap();
    assert_eq!(week.summary.completed, 2);
}

#[test]
fn month_and_week_windows_align_to_local_calendar() {
    let db = setup();
    // 2026-11-04 是周三；本周起点 2026-11-02（周一）。
    insert_pending_task(&db, "prev-month");
    insert_pending_task(&db, "this-week");
    record_at(&db, "prev-month", &local_iso(2026, 10, 31, 9, 0));
    record_at(&db, "this-week", &local_iso(2026, 11, 3, 9, 0));

    let month = report_at(&db, RangeKind::Month, fixed_now()).unwrap();
    assert_eq!(month.summary.completed, 1, "10-31 不属于 11 月");
    let week = report_at(&db, RangeKind::Week, fixed_now()).unwrap();
    assert_eq!(week.summary.completed, 1, "11-03 属于本周");
    let day = report_at(&db, RangeKind::Day, fixed_now()).unwrap();
    assert_eq!(day.summary.completed, 0);
}

#[test]
fn distribution_uses_completion_snapshot() {
    let db = setup();
    let a = task_input("A", Some(today_at(9, 0)), None);
    let mut a = a;
    a.category = Some("工作".into());
    a.priority = Some(0);
    let task_a = create_task_inner(&db, a).unwrap();
    let mut b = task_input("B", Some(today_at(9, 30)), None);
    b.category = Some("工作".into());
    b.priority = Some(0);
    let task_b = create_task_inner(&db, b).unwrap();
    let task_c = create_task_inner(&db, task_input("C", Some(today_at(10, 0)), None)).unwrap();

    toggle_task_inner(&db, &task_a.id).unwrap();
    toggle_task_inner(&db, &task_b.id).unwrap();
    toggle_task_inner(&db, &task_c.id).unwrap();

    let report = report_at(&db, RangeKind::Day, Local::now()).unwrap();
    let work = report
        .by_category
        .iter()
        .find(|c| c.category == "工作")
        .unwrap();
    assert_eq!(work.completed, 2);
    assert!((work.share - 2.0 / 3.0).abs() < 1e-9);
    assert!(report
        .by_category
        .iter()
        .any(|c| c.category == "未分类" && c.completed == 1));
    assert_eq!(report.by_priority[0].completed, 2);
    assert_eq!(report.by_priority[2].completed, 1);

    // 完成后再改分类，不影响已完成事件的历史快照。
    let mut edit = TaskInput {
        title: "A".into(),
        category: Some("生活".into()),
        ..Default::default()
    };
    edit.priority = Some(1);
    crate::commands::tasks::update_task_inner(&db, &task_a.id, edit).unwrap();
    let again = report_at(&db, RangeKind::Day, Local::now()).unwrap();
    assert!(again
        .by_category
        .iter()
        .any(|c| c.category == "工作" && c.completed == 2));
    assert!(!again.by_category.iter().any(|c| c.category == "生活"));
}

#[test]
fn deleting_task_cascades_completion_events() {
    let db = setup();
    let task = create_task_inner(
        &db,
        task_input("待删除", Some(local_iso(2026, 11, 4, 9, 0)), None),
    )
    .unwrap();
    toggle_task_inner(&db, &task.id).unwrap();
    assert_eq!(count_events(&db), 1);
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM tasks WHERE id = ?1",
            rusqlite::params![task.id],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(count_events(&db), 0);
    let report = report_at(&db, RangeKind::Day, fixed_now()).unwrap();
    assert_eq!(report.summary.completed, 0);
    assert_eq!(report.summary.due, 0);
}

#[test]
fn trend_buckets_cover_windows_and_summary_equals_last_bucket() {
    let db = setup();
    let task = create_task_inner(
        &db,
        task_input("趋势", Some(local_iso(2026, 11, 4, 9, 0)), None),
    )
    .unwrap();
    toggle_task_inner(&db, &task.id).unwrap();

    for kind in [RangeKind::Day, RangeKind::Week, RangeKind::Month] {
        let report = report_at(&db, kind, fixed_now()).unwrap();
        let last = report.trend.last().unwrap();
        assert_eq!(last.completed, report.summary.completed);
        assert_eq!(last.due, report.summary.due);
        assert_eq!(last.due_overdue, report.summary.due_overdue);
    }
    assert_eq!(
        report_at(&db, RangeKind::Day, fixed_now())
            .unwrap()
            .trend
            .len(),
        14
    );
    assert_eq!(
        report_at(&db, RangeKind::Week, fixed_now())
            .unwrap()
            .trend
            .len(),
        12
    );
    assert_eq!(
        report_at(&db, RangeKind::Month, fixed_now())
            .unwrap()
            .trend
            .len(),
        12
    );
}

#[test]
fn large_volume_stays_correct() {
    let db = setup();
    // 截止放到当天末尾：以注入的固定时间 10:30 判断，不算逾期。
    let due = local_iso(2026, 11, 4, 23, 0);
    db.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            for i in 0..2000 {
                let id = uuid::Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO tasks (id, title, description, priority, status, category, tags, due_at, remind_at, advance_minutes, recurrence_rule_id, created_at, updated_at, completed_at)
                     VALUES (?1, ?2, '', 2, 'pending', '压测', '[]', ?3, NULL, 0, NULL, ?4, ?4, NULL)",
                    rusqlite::params![id, format!("批量 {i}"), due, crate::agents::now_iso()],
                )?;
            }
            tx.commit()?;
            Ok::<_, AppError>(())
        })
        .unwrap();

    let report = report_at(&db, RangeKind::Day, fixed_now()).unwrap();
    assert_eq!(report.summary.due, 2000);
    assert_eq!(report.summary.completed, 0);
    assert_eq!(report.summary.overdue_rate, Some(0.0));
    assert!(report.history_complete, "普通任务的到期期次全部可还原");
}

// ── 历史完整性（B2）：区分实际统计与不完整统计 ─────────────────────

fn weekly(days: Vec<u32>) -> RecurrenceRuleInput {
    RecurrenceRuleInput {
        freq: "weekly".into(),
        interval: 1,
        by_weekday: days,
        by_monthday: None,
        by_setpos: None,
    }
}

fn set_task_due(db: &Db, id: &str, due: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE tasks SET due_at = ?1 WHERE id = ?2",
            rusqlite::params![due, id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

/// 调度器自动推进（到期触发）不写完成事件；被跨过的期次无法还原，
/// 本期分母偏小，必须标记为不完整而不是给出虚高的完成率。
#[test]
fn auto_advanced_recurring_occurrence_marks_history_incomplete() {
    let db = setup();
    let due = local_iso(2026, 11, 3, 9, 0);
    let task = create_task_inner(
        &db,
        task_input("每日站会", Some(due.clone()), Some(daily())),
    )
    .unwrap();
    let now_utc = fixed_now().with_timezone(&Utc);
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let _ =
            crate::scheduler::advance_recurrence_tx(&tx, &task.id, Some(due.as_str()), &now_utc)?;
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    assert_eq!(count_events(&db), 0, "自动推进不是用户完成");
    let report = report_at(&db, RangeKind::Day, fixed_now()).unwrap();
    assert_eq!(report.summary.completed, 0);
    assert_eq!(report.summary.due, 0, "被自动推进掉的今日期次没有独立记录");
    assert_eq!(
        report.summary.completion_rate, None,
        "分母为 0 不得伪装成 0%"
    );
    assert!(!report.history_complete, "存在无法还原的自动推进期次");
}

/// 多日未开机：一次补偿推进跨过多个每日期次，全部缺失。
#[test]
fn multi_day_gap_marks_history_incomplete() {
    let db = setup();
    let due = local_iso(2026, 11, 1, 9, 0);
    let task = create_task_inner(
        &db,
        task_input("每日打卡", Some(due.clone()), Some(daily())),
    )
    .unwrap();
    let now_utc = fixed_now().with_timezone(&Utc);
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let outcome =
            crate::scheduler::advance_recurrence_tx(&tx, &task.id, Some(due.as_str()), &now_utc)?;
        tx.commit()?;
        Ok::<_, AppError>(outcome)
    })
    .unwrap();

    assert_eq!(count_events(&db), 0);
    let report = report_at(&db, RangeKind::Week, fixed_now()).unwrap();
    // 推进后的下一期（11-05）仍在周窗口内，计入分母；更早的期次不可还原。
    assert_eq!(report.summary.due, 1);
    assert_eq!(report.summary.completion_rate, Some(0.0));
    assert!(!report.history_complete, "补偿跳期后本周分母无法完整还原");
}

/// 提前完成（截止时间未到）是真实完成事件，分母与完成率都准确。
#[test]
fn early_recurring_completion_keeps_history_complete() {
    let db = setup();
    let due = today_at(23, 59);
    let task = create_task_inner(&db, task_input("每日复盘", Some(due), Some(daily()))).unwrap();
    toggle_task_inner(&db, &task.id).unwrap();

    let report = report_at(&db, RangeKind::Day, Local::now()).unwrap();
    assert_eq!(report.summary.completed, 1);
    assert_eq!(report.summary.due, 1);
    assert_eq!(report.summary.due_completed, 1);
    assert_eq!(report.summary.due_overdue, 0, "提前完成不算逾期");
    assert_eq!(report.summary.completion_rate, Some(1.0));
    assert!(report.history_complete);
}

/// 提前完成「首次发生日在窗口之后」的期次：规则行必须仍被加载，
/// 不能因为当前 due_at 在窗口外就误判成规则已解除、凭空标记不完整。
#[test]
fn future_first_occurrence_completed_early_keeps_history_complete() {
    let db = setup();
    // 首次发生日在明天 09:00，落在「今日」窗口之外；今天提前完成。
    let due = day_offset(1, 9, 0);
    let task = create_task_inner(&db, task_input("明日周报", Some(due), Some(daily()))).unwrap();
    toggle_task_inner(&db, &task.id).unwrap();

    let report = report_at(&db, RangeKind::Day, Local::now()).unwrap();
    assert_eq!(report.summary.completed, 1);
    assert_eq!(report.summary.recurring_completed, 1);
    assert_eq!(report.summary.due, 0, "首次到期在窗口外，不计本期分母");
    assert!(
        report.history_complete,
        "提前完成未来期次不是历史缺失，不得标记不完整"
    );
}

/// 每个已到期期次都有完成事件或任务行时，历史可完整还原。
#[test]
fn fully_reconstructed_recurring_week_is_complete() {
    let db = setup();
    let monday = local_iso(2026, 11, 2, 9, 0);
    let tuesday = local_iso(2026, 11, 3, 9, 0);
    let wednesday = local_iso(2026, 11, 4, 9, 0);
    let task = create_task_inner(
        &db,
        task_input("每日站会", Some(monday.clone()), Some(daily())),
    )
    .unwrap();
    record_at_due(&db, &task.id, &local_iso(2026, 11, 2, 8, 55), &monday);
    record_at_due(&db, &task.id, &local_iso(2026, 11, 3, 8, 55), &tuesday);
    // 周三期次仍未完成（任务行就是它），应计入分母且算逾期。
    set_task_due(&db, &task.id, &wednesday);

    let report = report_at(&db, RangeKind::Week, fixed_now()).unwrap();
    assert_eq!(report.summary.due, 3);
    assert_eq!(report.summary.due_completed, 2);
    assert_eq!(report.summary.due_overdue, 1);
    assert!(report.history_complete, "周一/周二/周三期次全部可还原");
}

/// 每日任务本期截止已过、当时未完成，今天才补做：补偿推进同时跳过了今天的期次，
/// 完成动作本身仍计入实际完成数，但本期到期分母不完整。
#[test]
fn late_completion_after_missed_period_marks_history_incomplete() {
    let db = setup();
    // 昨天 00:00 已逾期：无论测试在几点运行，补做后的下一期都落在明天，
    // 完成事件归属昨天，不会给今天凭空补出到期分母。
    let overdue = day_offset(-1, 0, 0);
    let task = create_task_inner(&db, task_input("补做", Some(overdue), Some(daily()))).unwrap();
    toggle_task_inner(&db, &task.id).unwrap();

    assert_eq!(count_events(&db), 1);
    let report = report_at(&db, RangeKind::Day, Local::now()).unwrap();
    assert_eq!(report.summary.completed, 1, "补做是真实完成动作");
    assert_eq!(report.summary.due, 0, "今日期次被补偿推进跨过");
    assert!(!report.history_complete);
}

/// 每周多日规则：未完成的周一/周三期次被自动推进跨过时标记不完整。
#[test]
fn weekly_auto_skip_marks_history_incomplete() {
    let db = setup();
    let monday = local_iso(2026, 11, 2, 9, 0);
    let task = create_task_inner(
        &db,
        task_input(
            "每周例会",
            Some(monday.clone()),
            Some(weekly(vec![1, 3, 5])),
        ),
    )
    .unwrap();
    let now_utc = fixed_now().with_timezone(&Utc);
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let _ = crate::scheduler::advance_recurrence_tx(
            &tx,
            &task.id,
            Some(monday.as_str()),
            &now_utc,
        )?;
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let report = report_at(&db, RangeKind::Week, fixed_now()).unwrap();
    assert_eq!(report.summary.completed, 0);
    // 推进后的周五期次仍在周窗口内，计入分母；周一/周三期次不可还原。
    assert_eq!(report.summary.due, 1);
    assert!(!report.history_complete, "周一/周三期次不可还原");
}

/// 每 N 月规则按锚点月对齐：间隔月份不应被误算为缺失期次。
#[test]
fn monthly_interval_aligns_without_phantom_occurrences() {
    let db = setup();
    let september = local_iso(2026, 9, 10, 9, 0);
    let october_now = Local.with_ymd_and_hms(2026, 10, 15, 10, 30, 0).unwrap();
    let task = create_task_inner(
        &db,
        task_input(
            "双月报表",
            Some(september.clone()),
            Some(RecurrenceRuleInput {
                freq: "monthly".into(),
                interval: 2,
                by_weekday: vec![],
                by_monthday: Some(10),
                by_setpos: None,
            }),
        ),
    )
    .unwrap();
    // 10 月不是锚点月的 2 个月倍数，推进应直接到 11-10。
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let _ = crate::scheduler::advance_recurrence_tx(
            &tx,
            &task.id,
            Some(september.as_str()),
            &october_now.with_timezone(&Utc),
        )?;
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let report = report_at(&db, RangeKind::Month, october_now).unwrap();
    assert_eq!(report.summary.due, 0, "10 月没有该规则的期次");
    assert!(report.history_complete, "间隔月不是缺失期次");
}

/// 跨午夜 / 本地时区：00:10 到期、00:30 完成，属于同一天且算逾期。
#[test]
fn cross_midnight_due_occurrence_counts_in_local_day() {
    let db = setup();
    insert_pending_task(&db, "midnight");
    record_at_due(
        &db,
        "midnight",
        &local_iso(2026, 11, 4, 0, 30),
        &local_iso(2026, 11, 4, 0, 10),
    );

    let report = report_at(&db, RangeKind::Day, fixed_now()).unwrap();
    assert_eq!(report.summary.due, 1);
    assert_eq!(report.summary.due_completed, 1);
    assert_eq!(report.summary.due_overdue, 1);
    assert!(report.history_complete);
}

/// 规则被解除但重复完成事件仍在：后续期次无法再按规则还原。
#[test]
fn detached_rule_with_recurring_history_marks_incomplete() {
    let db = setup();
    let due = today_at(23, 59);
    let task = create_task_inner(&db, task_input("每日总结", Some(due), Some(daily()))).unwrap();
    toggle_task_inner(&db, &task.id).unwrap();
    // 显式清除重复规则（模拟用户「不再重复」）。
    crate::commands::tasks::update_task_inner(
        &db,
        &task.id,
        TaskInput {
            title: "每日总结".into(),
            recurrence: Some(None),
            ..Default::default()
        },
    )
    .unwrap();

    let report = report_at(&db, RangeKind::Day, Local::now()).unwrap();
    assert_eq!(report.summary.completed, 1);
    assert!(!report.history_complete, "规则已解除，重复历史不可校验");
}
