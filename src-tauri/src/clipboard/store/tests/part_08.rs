//! 剪贴板持久化测试分片 8/8。

use super::*;

#[test]
fn input_sent_step_commits_count_and_remaining_atomically() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ids, job) = seed_job_with_items(&db, &root.0, &s, &["一", "二"], "");
    record_paste_input_sent_step(
        &db,
        &job,
        1,
        std::slice::from_ref(&ids[1]),
        &ids[0],
        None,
    )
    .unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.sent, 1);
    assert_eq!(row.remaining_items, vec![ids[1].clone()]);
    let item = list_paste_items(&db, &job)
        .unwrap()
        .into_iter()
        .find(|r| r.item_id == ids[0])
        .unwrap();
    assert_eq!(item.state, "input_sent");
}
#[test]
fn input_sent_step_rejects_non_incrementing_sent() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ids, job) = seed_job_with_items(&db, &root.0, &s, &["一", "二"], "");
    // next_sent=2 而当前 sent=0：不是恰好 +1，必须报错而不是静默写坏计数。
    let err = record_paste_input_sent_step(
        &db,
        &job,
        2,
        std::slice::from_ref(&ids[1]),
        &ids[0],
        None,
    )
    .expect_err("计数不一致必须返回错误");
    assert!(!err.to_string().is_empty());
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.sent, 0);
    assert_eq!(row.remaining_items, ids);
}
#[test]
fn input_sent_crash_reopen_keeps_consistent_state_and_skips_resend() {
    let tmp = TempRoot::new();
    let db_path = tmp.0.join("app.db");
    let (ids, job) = {
        let db = Db::open(&db_path).unwrap();
        let root = TempRoot::new();
        let s = settings();
        seed_job_with_items(&db, &root.0, &s, &["一", "二"], "")
    };
    // 模拟「SendInput 成功 → InputSent 已落库 → Settling 未落库 → 进程退出」。
    let db = Db::open(&db_path).unwrap();
    record_paste_input_sent_step(
        &db,
        &job,
        1,
        std::slice::from_ref(&ids[1]),
        &ids[0],
        None,
    )
    .unwrap();
    drop(db);
    // 重新打开同一数据库文件，不伪造内存状态。
    let db = Db::open(&db_path).unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.sent, 1, "InputSent 提交后 sent 必须已 +1");
    assert_eq!(
        row.remaining_items,
        vec![ids[1].clone()],
        "已发送项不得留在剩余队列"
    );
    assert!(!row.remaining_items.contains(&ids[0]));
    let item = list_paste_items(&db, &job)
        .unwrap()
        .into_iter()
        .find(|r| r.item_id == ids[0])
        .unwrap();
    assert_eq!(item.state, "input_sent");
}
#[test]
fn settling_step_does_not_advance_count() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ids, job) = seed_job_with_items(&db, &root.0, &s, &["一", "二"], "");
    record_paste_input_sent_step(
        &db,
        &job,
        1,
        std::slice::from_ref(&ids[1]),
        &ids[0],
        None,
    )
    .unwrap();
    record_paste_step(
        &db,
        &job,
        1,
        std::slice::from_ref(&ids[1]),
        &ids[0],
        "settling",
        None,
    )
    .unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.sent, 1, "Settling 观察阶段不得再推进计数");
    assert_eq!(row.remaining_items, vec![ids[1].clone()]);
}
#[test]
fn finish_persist_failure_keeps_running_until_startup_recovery() {
    let tmp = TempRoot::new();
    let db_path = tmp.0.join("app.db");
    let (ids, job) = {
        let db = Db::open(&db_path).unwrap();
        let root = TempRoot::new();
        let s = settings();
        seed_job_with_items(&db, &root.0, &s, &["一"], "")
    };
    let db = Db::open(&db_path).unwrap();
    db.with_conn(|conn| {
        conn.pragma_update(None, "query_only", true)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let err = finish_paste_job(
        &db,
        &job,
        "completed",
        1,
        &[],
        &[],
        "完成",
        false,
    )
    .expect_err("只读库收尾必须报错");
    assert!(!err.to_string().is_empty());
    db.with_conn(|conn| {
        conn.pragma_update(None, "query_only", false)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.status, "running", "持久化失败不得把任务写成完成态");
    // 重启后由启动恢复识别为 interrupted（与 3.1 串起来，同一数据库文件验证）。
    assert_eq!(interrupt_stale_paste_jobs(&db).unwrap(), 1);
    assert_eq!(get_paste_job(&db, &job).unwrap().status, "interrupted");
    let _ = ids;
}
#[test]
fn resend_clears_terminal_markers_and_resets_per_attempt_flags() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ids, job) = seed_job_with_items(&db, &root.0, &s, &["甲", "乙", "丙"], "");
    finish_paste_job(
        &db,
        &job,
        "failed",
        2,
        std::slice::from_ref(&ids[1]),
        std::slice::from_ref(&ids[0]),
        "不确定",
        false,
    )
    .unwrap();
    // 显式落到 uncertain 终态（写 finished_at/key_sent），并残留上一轮投递时间，
    // 验证 resend 回 pending 时这些痕迹被清掉。
    record_paste_item_state(&db, &job, &ids[0], "uncertain", Some("不确定")).unwrap();
    db.with_conn(|c| {
        c.execute(
            "UPDATE clipboard_paste_items SET dispatch_started_at = ?1
             WHERE job_id = ?2 AND item_id = ?3",
            params!["2026-01-01T00:00:00Z", job, ids[0]],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    resolve_uncertain_item(&db, &job, &ids[0], "resend").unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(
        row.remaining_items,
        vec![ids[0].clone(), ids[1].clone()],
        "重发按原始 position 升序排回队列"
    );
    let item = list_paste_items(&db, &job)
        .unwrap()
        .into_iter()
        .find(|r| r.item_id == ids[0])
        .unwrap();
    assert_eq!(item.state, "pending");
    assert!(item.finished_at.is_none(), "pending 阶段不得残留 finished_at");
    assert!(
        item.dispatch_started_at.is_none(),
        "重新 pending 必须清空 dispatch_started_at"
    );
    assert!(!item.key_sent, "新一轮尝试尚未发按键");
    assert!(!item.confirmed);
    assert!(item.retry_safe, "新一轮未发按键，可安全重试");
}
#[test]
fn received_confirms_and_removes_from_unresolved_set() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ids, job) = seed_job_with_items(&db, &root.0, &s, &["一", "二"], "");
    finish_paste_job(
        &db,
        &job,
        "failed",
        1,
        std::slice::from_ref(&ids[1]),
        std::slice::from_ref(&ids[0]),
        "不确定",
        false,
    )
    .unwrap();
    resolve_uncertain_item(&db, &job, &ids[0], "received").unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert!(row.uncertain_items.is_empty());
    let item = list_paste_items(&db, &job)
        .unwrap()
        .into_iter()
        .find(|r| r.item_id == ids[0])
        .unwrap();
    assert_eq!(item.state, "confirmed");
    assert!(item.confirmed);
}
#[test]
fn uncertain_stays_uncertain_across_repeated_recovery() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ids, job) = seed_job_with_items(&db, &root.0, &s, &["一", "二"], "");
    finish_paste_job(
        &db,
        &job,
        "failed",
        1,
        std::slice::from_ref(&ids[1]),
        std::slice::from_ref(&ids[0]),
        "不确定",
        false,
    )
    .unwrap();
    interrupt_stale_paste_jobs(&db).unwrap();
    interrupt_stale_paste_jobs(&db).unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert!(row.uncertain_items.contains(&ids[0]), "不处置时不得自动移除");
    let item = list_paste_items(&db, &job)
        .unwrap()
        .into_iter()
        .find(|r| r.item_id == ids[0])
        .unwrap();
    assert_eq!(item.state, "uncertain", "不确定项绝不自动变 pending");
}
#[test]
fn two_uncertain_items_resolved_independently() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ids, job) = seed_job_with_items(&db, &root.0, &s, &["甲", "乙", "丙"], "");
    finish_paste_job(
        &db,
        &job,
        "failed",
        1,
        std::slice::from_ref(&ids[2]),
        &[ids[0].clone(), ids[1].clone()],
        "两项不确定",
        false,
    )
    .unwrap();
    // 甲确认已接收；乙明确要求重发。两项处置互不影响。
    resolve_uncertain_item(&db, &job, &ids[0], "received").unwrap();
    resolve_uncertain_item(&db, &job, &ids[1], "resend").unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert!(row.uncertain_items.is_empty());
    assert!(!row.remaining_items.contains(&ids[0]), "confirmed 项不回队列");
    assert!(row.remaining_items.contains(&ids[1]), "resend 项回队列");
    let a = list_paste_items(&db, &job)
        .unwrap()
        .into_iter()
        .find(|r| r.item_id == ids[0])
        .unwrap();
    let b = list_paste_items(&db, &job)
        .unwrap()
        .into_iter()
        .find(|r| r.item_id == ids[1])
        .unwrap();
    assert_eq!(a.state, "confirmed");
    assert_eq!(b.state, "pending");
}
