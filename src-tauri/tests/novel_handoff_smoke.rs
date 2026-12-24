//! 第三批 I/K：手机阅读进度、桌面接力、每日目标与字数聚合的冒烟测试。

use chrono::{Datelike, Duration, Local};
use serde_json::{json, Map, Value};
use task_dock_lib::commands::novel_handoff::{
    daily_goal_get_impl, daily_goal_record_desktop_impl, daily_goal_set_impl,
    handoff_get_impl, handoff_save_computer_impl,
};
use task_dock_lib::commands::novel_mobile_companion::push_impl;
use task_dock_lib::db::Db;
use task_dock_lib::mobile_sync::sync::{apply_push, SyncOp};

fn today() -> String {
    Local::now().date_naive().format("%Y-%m-%d").to_string()
}

fn yesterday() -> String {
    (Local::now().date_naive() - Duration::days(1))
        .format("%Y-%m-%d")
        .to_string()
}

fn weekday_sunday_zero() -> i64 {
    Local::now()
        .date_naive()
        .weekday()
        .num_days_from_sunday() as i64
}

fn test_db() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
             VALUES ('p1', '雾港纪事', 'novel', 'active', '', NULL, '',
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_volumes (id, project_id, title, sort_order, created_at, updated_at)
             VALUES ('v1', 'p1', '第一卷', 0,
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order,
                created_at, updated_at)
             VALUES ('c1', 'p1', 'v1', '雾里的灯塔', '正文内容', 4, 0,
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    db
}

fn progress_op(
    op_id: &str,
    day: &str,
    today_words: i64,
    updated_at: i64,
) -> SyncOp {
    let mut patch = Map::new();
    patch.insert("projectId".into(), json!("p1"));
    patch.insert("chapterId".into(), json!("c1"));
    patch.insert("chapterTitle".into(), json!("雾里的灯塔"));
    patch.insert("paragraphIndex".into(), json!(2));
    patch.insert("mode".into(), json!("read"));
    patch.insert("percent".into(), json!(68));
    patch.insert("day".into(), json!(day));
    patch.insert("todayWords".into(), json!(today_words));
    patch.insert("updatedAt".into(), json!(updated_at));
    SyncOp {
        op_id: op_id.into(),
        entity: "novel_progress".into(),
        id: "p1".into(),
        base_rev: 0,
        patch,
        deleted: false,
        base_fields: Map::new(),
    }
}

fn stored_companion_payload(db: &Db) -> Value {
    db.with_conn(|conn| {
        let payload: String = conn.query_row(
            "SELECT payload FROM novel_mobile_snapshots WHERE project_id = 'p1'",
            [],
            |row| row.get(0),
        )?;
        Ok(serde_json::from_str::<Value>(&payload).unwrap())
    })
    .unwrap()
}

fn scalar_i64<P: rusqlite::Params>(db: &Db, sql: &str, params: P) -> i64 {
    db.with_conn(|conn| Ok(conn.query_row(sql, params, |row| row.get(0))?))
        .unwrap()
}

#[test]
fn novel_progress_persists_is_idempotent_and_uses_phone_max() {
    let db = test_db();
    let day = today();

    let first = apply_push(
        &db,
        "device-1",
        &[progress_op("op-progress-1", &day, 230, 1_790_000_000_000)],
    )
    .unwrap();
    assert_eq!(first.ack, vec!["op-progress-1".to_string()]);
    assert!(first.conflicts.is_empty());

    let (chapter_id, title, paragraph, mode, percent, row_day, words, updated_at):
        (String, String, i64, String, i64, String, i64, String) = db
            .with_conn(|conn| {
                let row = conn.query_row(
                    "SELECT chapter_id, chapter_title, paragraph_index, mode, percent,
                            day, today_words, updated_at
                       FROM novel_mobile_progress WHERE project_id = 'p1'",
                    [],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                            row.get(5)?,
                            row.get(6)?,
                            row.get(7)?,
                        ))
                    },
                )?;
                Ok(row)
            })
            .unwrap();
    assert_eq!(chapter_id, "c1");
    assert_eq!(title, "雾里的灯塔");
    assert_eq!(paragraph, 2);
    assert_eq!(mode, "read");
    assert_eq!(percent, 68);
    assert_eq!(row_day, day);
    assert_eq!(words, 230);
    assert_eq!(updated_at, "1790000000000");

    let phone_words: i64 = scalar_i64(
        &db,
        "SELECT words FROM novel_daily_writing
          WHERE project_id = 'p1' AND day = ?1 AND source = 'phone'",
        [&day],
    );
    assert_eq!(phone_words, 230);

    // 同一 op_id 重放：apply_push 幂等 ack，不重复写。
    let replay = apply_push(
        &db,
        "device-1",
        &[progress_op("op-progress-1", &day, 230, 1_790_000_000_000)],
    )
    .unwrap();
    assert_eq!(replay.ack, vec!["op-progress-1".to_string()]);
    let progress_count: i64 = scalar_i64(
        &db,
        "SELECT COUNT(*) FROM novel_mobile_progress WHERE project_id = 'p1'",
        [],
    );
    assert_eq!(progress_count, 1);

    // 较新的低字数上报不能让 phone 日聚合下降；max 保留 230。
    let lower = apply_push(
        &db,
        "device-1",
        &[progress_op("op-progress-2", &day, 150, 1_790_000_001_000)],
    )
    .unwrap();
    assert_eq!(lower.ack, vec!["op-progress-2".to_string()]);
    let phone_words_after_lower: i64 = scalar_i64(
        &db,
        "SELECT words FROM novel_daily_writing
          WHERE project_id = 'p1' AND day = ?1 AND source = 'phone'",
        [&day],
    );
    assert_eq!(phone_words_after_lower, 230);

    // 更高的净增字数可以更新 max。
    let higher = apply_push(
        &db,
        "device-1",
        &[progress_op("op-progress-3", &day, 300, 1_790_000_002_000)],
    )
    .unwrap();
    assert_eq!(higher.ack, vec!["op-progress-3".to_string()]);
    let phone_words_after_higher: i64 = scalar_i64(
        &db,
        "SELECT words FROM novel_daily_writing
          WHERE project_id = 'p1' AND day = ?1 AND source = 'phone'",
        [&day],
    );
    assert_eq!(phone_words_after_higher, 300);

    // 非法项目不 ack、不落库。
    let bad_project = {
        let mut op = progress_op("op-progress-bad", &day, 10, 1_790_000_003_000);
        op.patch.insert("projectId".into(), json!("missing"));
        op
    };
    let bad = apply_push(&db, "device-1", &[bad_project]).unwrap();
    assert!(bad.ack.is_empty());
    assert_eq!(bad.conflicts[0].reason, "invalid_patch");
}

#[test]
fn handoff_save_updates_companion_payload_and_chapter_exists() {
    let db = test_db();

    let state = handoff_save_computer_impl(&db, "p1", "c1", 2, "read", 68).unwrap();
    assert_eq!(state["projectId"], "p1");
    assert_eq!(state["computer"]["chapterId"], "c1");
    assert_eq!(state["computer"]["chapterTitle"], "雾里的灯塔");
    assert_eq!(state["computer"]["paragraphIndex"], 2);
    assert_eq!(state["computer"]["mode"], "read");
    assert_eq!(state["computer"]["percent"], 68);
    assert_eq!(state["chapterExists"], true);
    assert_eq!(state["chapters"].as_array().unwrap().len(), 1);
    assert_eq!(state["chapters"][0]["id"], "c1");
    assert!(state["syncedAt"].as_i64().is_some());

    // 显式再推一次也应保持快照字段完整。
    let pushed = push_impl(&db, "p1").unwrap();
    assert!(pushed["generatedAt"].as_i64().is_some());

    let payload = stored_companion_payload(&db);
    assert_eq!(payload["handoff"]["computer"]["chapterId"], "c1");
    assert_eq!(payload["handoff"]["computer"]["chapterTitle"], "雾里的灯塔");
    assert_eq!(payload["handoff"]["computer"]["paragraphIndex"], 2);
    assert_eq!(payload["handoff"]["chapters"][0]["id"], "c1");
    assert_eq!(payload["handoff"]["chapters"][0]["title"], "雾里的灯塔");
    assert_eq!(payload["settings"]["handoff"]["computer"]["mode"], "read");
    assert_eq!(payload["settings"]["handoff"]["chapters"][0]["id"], "c1");

    // 章节删除后：computer 记录仍可读取，但 chapterExists=false。
    db.with_conn(|conn| {
        conn.execute("DELETE FROM novel_chapters WHERE id = 'c1'", [])?;
        Ok(())
    })
    .unwrap();
    let after_delete = handoff_get_impl(&db, "p1").unwrap();
    assert_eq!(after_delete["chapterExists"], false);
    assert_eq!(after_delete["computer"]["chapterId"], "c1");
    assert_eq!(after_delete["computer"]["chapterTitle"], "");

    assert!(handoff_save_computer_impl(&db, "p1", "c1", 0, "read", 0).is_err());
}

#[test]
fn daily_goal_validation_accumulation_cross_day_and_companion() {
    let db = test_db();
    let day = today();
    let old_day = yesterday();
    let weekday = weekday_sunday_zero();

    // 越界目标和非法休息日不落库。
    assert!(daily_goal_set_impl(&db, "p1", Some(299), vec![]).is_err());
    assert!(daily_goal_set_impl(&db, "p1", Some(10_001), vec![]).is_err());
    assert!(daily_goal_set_impl(&db, "p1", Some(1000), vec![7]).is_err());
    let goal_count: i64 = scalar_i64(
        &db,
        "SELECT COUNT(*) FROM novel_daily_goals WHERE project_id = 'p1'",
        [],
    );
    assert_eq!(goal_count, 0);

    // 休息日去重排序；非今天的星期不会改变 isRestDay。
    let set = daily_goal_set_impl(&db, "p1", Some(1000), vec![1, 0, 1]).unwrap();
    assert_eq!(set["target"], 1000);
    assert_eq!(set["restDays"], json!([0, 1]));
    assert_eq!(set["isRestDay"], false);
    assert_eq!(set["achieved"], false);
    assert_eq!(set["remaining"], 1000);

    // 桌面字数累加。
    let recorded = daily_goal_record_desktop_impl(&db, "p1", 420).unwrap();
    assert_eq!(recorded["todayWords"]["computer"], 420);
    let recorded = daily_goal_record_desktop_impl(&db, "p1", 100).unwrap();
    assert_eq!(recorded["todayWords"]["computer"], 520);
    assert_eq!(recorded["todayWords"]["total"], 520);

    // 手机今日字数通过 push 的 max 聚合。
    apply_push(
        &db,
        "device-1",
        &[progress_op("op-goal-phone", &day, 230, 1_790_000_004_000)],
    )
    .unwrap();

    // 旧自然日的 computer/phone 行不能计入今天。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_daily_writing
               (project_id, day, source, words, updated_at)
             VALUES ('p1', ?1, 'computer', 999, '1790000000000'),
                    ('p1', ?1, 'phone', 888, '1790000000000')",
            [&old_day],
        )?;
        Ok(())
    })
    .unwrap();

    let state = daily_goal_get_impl(&db, "p1").unwrap();
    assert_eq!(state["date"], day);
    assert_eq!(state["target"], 1000);
    assert_eq!(state["todayWords"]["computer"], 520);
    assert_eq!(state["todayWords"]["phone"], 230);
    assert_eq!(state["todayWords"]["total"], 750);
    assert_eq!(state["achieved"], false);
    assert_eq!(state["remaining"], 250);
    assert!(state["updatedAt"].as_i64().is_some());

    // 手机进度写入不产生 sync_changes；下一次桌面 companion push 会把最新聚合写入快照。
    push_impl(&db, "p1").unwrap();

    let payload = stored_companion_payload(&db);
    assert_eq!(payload["dailyGoal"]["date"], day);
    assert_eq!(payload["dailyGoal"]["target"], 1000);
    assert_eq!(payload["dailyGoal"]["restDays"], json!([0, 1]));
    assert_eq!(payload["dailyGoal"]["todayWords"]["computer"], 520);
    assert_eq!(payload["dailyGoal"]["todayWords"]["phone"], 230);
    assert_eq!(payload["dailyGoal"]["todayWords"]["total"], 750);
    assert_eq!(payload["dailyGoal"]["achieved"], false);
    assert_eq!(payload["settings"]["dailyGoal"]["todayWords"]["total"], 750);
    assert!(payload["dailyGoal"].get("remaining").is_none());

    // 今天是休息日：isRestDay=true，但不影响 achieved 计算。
    let rest = daily_goal_set_impl(&db, "p1", Some(1000), vec![weekday]).unwrap();
    assert_eq!(rest["isRestDay"], true);
    assert_eq!(rest["achieved"], false);
    assert_eq!(rest["todayWords"]["total"], 750);

    // 达到目标后 remaining 夹紧为 0。
    let achieved = daily_goal_set_impl(&db, "p1", Some(500), vec![]).unwrap();
    assert_eq!(achieved["achieved"], true);
    assert_eq!(achieved["remaining"], 0);

    // 非正增量直接返回当前状态，不写库、不触发新的字数累加。
    let before_zero = daily_goal_get_impl(&db, "p1").unwrap();
    let zero = daily_goal_record_desktop_impl(&db, "p1", 0).unwrap();
    let negative = daily_goal_record_desktop_impl(&db, "p1", -10).unwrap();
    assert_eq!(zero["todayWords"]["computer"], before_zero["todayWords"]["computer"]);
    assert_eq!(negative["todayWords"]["computer"], before_zero["todayWords"]["computer"]);

    // 清除目标：target=null、achieved=false、remaining=null，字数仍保留。
    let cleared = daily_goal_set_impl(&db, "p1", None, vec![]).unwrap();
    assert_eq!(cleared["target"], Value::Null);
    assert_eq!(cleared["achieved"], false);
    assert_eq!(cleared["remaining"], Value::Null);
    assert_eq!(cleared["todayWords"]["total"], 750);

    let payload_after_clear = stored_companion_payload(&db);
    assert_eq!(payload_after_clear["dailyGoal"]["target"], Value::Null);
    assert_eq!(payload_after_clear["dailyGoal"]["achieved"], false);
}
