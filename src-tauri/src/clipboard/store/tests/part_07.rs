//! 剪贴板持久化测试分片 7/8。

use super::*;

#[test]
fn group_cover_items_follow_reorder_and_deletion() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    let ids = capture_ids(&db, &root.0, (21..=25).map(image_payload), &s);
    let g = create_manual_group(&db, "重排", &ids).unwrap();
    assert_eq!(
        cover_ids(
            &list_groups(&db, &ClipboardFilter::default()).unwrap(),
            &g.id
        ),
        ids[..3].to_vec()
    );

    // 重排：最后一张移到最前，封面顺序必须跟随 position。
    move_group_item(&db, &g.id, &ids[4], 0).unwrap();
    assert_eq!(
        cover_ids(
            &list_groups(&db, &ClipboardFilter::default()).unwrap(),
            &g.id
        ),
        vec![ids[4].clone(), ids[0].clone(), ids[1].clone()]
    );

    // 从组内移除一条（条目本身保留）。
    remove_group_item(&db, &g.id, &ids[0]).unwrap();
    assert_eq!(
        cover_ids(
            &list_groups(&db, &ClipboardFilter::default()).unwrap(),
            &g.id
        ),
        vec![ids[4].clone(), ids[1].clone(), ids[2].clone()]
    );

    // 删除底层条目后，封面按剩余条目的 position 重新收敛。
    delete_items(&db, &root.0, &[ids[2].clone()]).unwrap();
    for _ in 0..3 {
        let groups = list_groups(&db, &ClipboardFilter::default()).unwrap();
        assert_eq!(
            cover_ids(&groups, &g.id),
            vec![ids[4].clone(), ids[1].clone(), ids[3].clone()]
        );
        assert_eq!(groups.iter().find(|x| x.id == g.id).unwrap().image_count, 3);
    }
}
#[test]
fn readonly_db_rejects_paste_step_and_keeps_previous_state() {
    let tmp = TempRoot::new();
    let db_path = tmp.0.join("app.db");
    let (job, item) = {
        let db = Db::open(&db_path).unwrap();
        let root = TempRoot::new();
        let s = settings();
        let a = record_capture(&db, &root.0, &text_payload("一"), &s).unwrap();
        let b = record_capture(&db, &root.0, &text_payload("二"), &s).unwrap();
        let ids = vec![a.item.id.clone(), b.item.id.clone()];
        let job = create_paste_job(&db, "", "记事本", "notepad.exe", &ids).unwrap();
        (job, a.item.id.clone())
    };
    let db = Db::open(&db_path).unwrap();
    db.with_conn(|conn| {
        conn.pragma_update(None, "query_only", true)?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    // 模拟「只读库上执行 dispatching 落库」：必须拿到 Err，而不是静默成功。
    let err = record_paste_step(
        &db,
        &job,
        1,
        &[],
        &item,
        "dispatching",
        Some("写入应失败"),
    )
    .expect_err("只读库必须报错");
    assert!(
        !err.to_string().is_empty(),
        "错误必须带可读原因，便于诊断中心定位"
    );

    // 只读解除后读回：任务进度与逐项状态都保持原样，没有被写坏。
    db.with_conn(|conn| {
        conn.pragma_update(None, "query_only", false)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.sent, 0, "失败的那一步不得计入已发送");
    assert_eq!(row.remaining_items.len(), 2);
    assert!(
        list_paste_items(&db, &job).unwrap().is_empty(),
        "写失败时不得留下半条逐项记录"
    );
}
#[test]
fn full_disk_simulation_returns_error_instead_of_fake_progress() {
    let tmp = TempRoot::new();
    let db_path = tmp.0.join("app.db");
    let (job, item) = {
        let db = Db::open(&db_path).unwrap();
        let root = TempRoot::new();
        let s = settings();
        let a = record_capture(&db, &root.0, &text_payload("一"), &s).unwrap();
        let ids = vec![a.item.id.clone()];
        let job = create_paste_job(&db, "", "记事本", "notepad.exe", &ids).unwrap();
        (job, a.item.id.clone())
    };
    let db = Db::open(&db_path).unwrap();
    // 磁盘空间不足的等价模拟：把 max_page_count 压到当前页数，再写入必然 SQLITE_FULL。
    let pages: i64 = db
        .with_read(|conn| conn.query_row("PRAGMA page_count", [], |r| r.get(0)).map_err(AppError::from))
        .unwrap();
    db.with_conn(|conn| {
        conn.pragma_update(None, "max_page_count", pages)?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    // 写一条足够大的 note，确保需要新页 → 触发 SQLITE_FULL 分支。
    let big = "x".repeat(200_000);
    let err = record_paste_step(&db, &job, 1, &[], &item, "dispatching", Some(&big))
        .expect_err("空间不足必须报错");
    let text = err.to_string();
    assert!(
        text.to_lowercase().contains("full")
            || text.contains("空间")
            || text.contains("disk"),
        "错误信息应能看出是空间问题，实际：{text}"
    );
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.sent, 0, "写入失败时任务进度不得前进");
}
#[test]
fn busy_database_surfaces_error_and_does_not_claim_sent() {
    let tmp = TempRoot::new();
    let db_path = tmp.0.join("app.db");
    let (job, item) = {
        let db = Db::open(&db_path).unwrap();
        let root = TempRoot::new();
        let s = settings();
        let a = record_capture(&db, &root.0, &text_payload("一"), &s).unwrap();
        let ids = vec![a.item.id.clone()];
        let job = create_paste_job(&db, "", "记事本", "notepad.exe", &ids).unwrap();
        (job, a.item.id.clone())
    };
    let db = Db::open(&db_path).unwrap();
    // 总线立刻报 BUSY，不要让测试卡在默认 busy_timeout 上。
    db.with_conn(|conn| {
        conn.busy_timeout(std::time::Duration::from_millis(1))?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    // 另一个连接持写锁：本连接的写入会 BUSY/超时，必须冒泡成 Err。
    let holder = rusqlite::Connection::open(&db_path).unwrap();
    holder.execute_batch("BEGIN IMMEDIATE;").unwrap();
    let err = record_paste_step(&db, &job, 1, &[], &item, "dispatching", Some("锁竞争"))
        .expect_err("持锁写入必须报错");
    assert!(!err.to_string().is_empty());
    holder.execute_batch("ROLLBACK;").unwrap();
    drop(holder);
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.sent, 0);
}
#[test]
fn startup_recovery_marks_running_jobs_interrupted() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (_ids, job) = seed_job_with_items(&db, &root.0, &s, &["一"], "");
    // 恢复函数本身不读取 clipboard_enabled / clipboard_paused（签名无 Settings），
    // 因此启用/停用/暂停重启都会走到同一段收尾。
    assert_eq!(interrupt_stale_paste_jobs(&db).unwrap(), 1);
    assert_eq!(get_paste_job(&db, &job).unwrap().status, "interrupted");
}
#[test]
fn startup_recovery_merges_dispatching_into_historical_uncertain() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ids, job) = seed_job_with_items(&db, &root.0, &s, &["一", "二"], "");
    // 历史已有 uncertain：二。
    finish_paste_job(
        &db,
        &job,
        "failed",
        0,
        &ids,
        std::slice::from_ref(&ids[1]),
        "历史不确定",
        false,
    )
    .unwrap();
    // 恢复前把任务拨回 running（模拟上一轮进程退出时仍在运行），保留历史 uncertain。
    set_job_row(&db, &job, "running", 0, &ids, &[ids[1].clone()], "2026-01-01T00:00:00Z");
    record_paste_step(&db, &job, 0, &ids, &ids[0], "dispatching", None).unwrap();
    interrupt_stale_paste_jobs(&db).unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert!(row.uncertain_items.contains(&ids[0]), "崩溃锚点必须并入 uncertain");
    assert!(
        row.uncertain_items.contains(&ids[1]),
        "历史 uncertain 不得被覆盖"
    );
}
#[test]
fn startup_recovery_keeps_input_sent_item_out_of_uncertain() {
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
    interrupt_stale_paste_jobs(&db).unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert!(
        !row.uncertain_items.contains(&ids[0]),
        "input_sent 项不得被转成 uncertain"
    );
    let item = list_paste_items(&db, &job)
        .unwrap()
        .into_iter()
        .find(|r| r.item_id == ids[0])
        .unwrap();
    assert_eq!(item.state, "input_sent");
}
#[test]
fn startup_recovery_handles_multiple_historical_jobs() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (_i1, j1) = seed_job_with_items(&db, &root.0, &s, &["一"], "");
    let (_i2, j2) = seed_job_with_items(&db, &root.0, &s, &["二"], "");
    assert_eq!(interrupt_stale_paste_jobs(&db).unwrap(), 2);
    assert_eq!(get_paste_job(&db, &j1).unwrap().status, "interrupted");
    assert_eq!(get_paste_job(&db, &j2).unwrap().status, "interrupted");
}
#[test]
fn startup_recovery_is_idempotent() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (_ids, job) = seed_job_with_items(&db, &root.0, &s, &["一"], "");
    assert_eq!(interrupt_stale_paste_jobs(&db).unwrap(), 1);
    assert_eq!(interrupt_stale_paste_jobs(&db).unwrap(), 0);
    assert_eq!(get_paste_job(&db, &job).unwrap().status, "interrupted");
}
#[test]
fn startup_recovery_readonly_db_reports_error_without_panic() {
    let tmp = TempRoot::new();
    let db_path = tmp.0.join("app.db");
    let (_ids, job) = {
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
    let err = interrupt_stale_paste_jobs(&db).expect_err("只读库必须报错，而不是 panic");
    assert!(!err.to_string().is_empty());
    db.with_conn(|conn| {
        conn.pragma_update(None, "query_only", false)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.status, "running", "失败的恢复不得改写原状态");
}
#[test]
fn startup_recovery_busy_db_reports_error() {
    let tmp = TempRoot::new();
    let db_path = tmp.0.join("app.db");
    let (_ids, _job) = {
        let db = Db::open(&db_path).unwrap();
        let root = TempRoot::new();
        let s = settings();
        seed_job_with_items(&db, &root.0, &s, &["一"], "")
    };
    let db = Db::open(&db_path).unwrap();
    db.with_conn(|conn| {
        conn.busy_timeout(std::time::Duration::from_millis(1))?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let holder = rusqlite::Connection::open(&db_path).unwrap();
    holder.execute_batch("BEGIN IMMEDIATE;").unwrap();
    let err = interrupt_stale_paste_jobs(&db).expect_err("持锁写入必须报错");
    assert!(!err.to_string().is_empty());
    holder.execute_batch("ROLLBACK;").unwrap();
    drop(holder);
}
#[test]
fn resumable_jobs_lists_candidates_in_started_at_desc_order() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (i1, j1) = seed_job_with_items(&db, &root.0, &s, &["甲"], "");
    let (i2, j2) = seed_job_with_items(&db, &root.0, &s, &["乙"], "");
    let (i3, j3) = seed_job_with_items(&db, &root.0, &s, &["丙"], "");
    set_job_row(&db, &j1, "paused", 0, &i1, &[], "2026-01-01T00:00:01Z");
    set_job_row(&db, &j2, "failed", 0, &i2, &[], "2026-01-01T00:00:03Z");
    // j3 只有 unresolved uncertain，剩余为空。
    set_job_row(&db, &j3, "interrupted", 0, &[], &i3, "2026-01-01T00:00:02Z");
    let jobs = resumable_paste_jobs(&db, None).unwrap();
    let order: Vec<String> = jobs.iter().map(|j| j.id.clone()).collect();
    assert_eq!(order, vec![j2.clone(), j3.clone(), j1.clone()]);
}
#[test]
fn resumable_jobs_filters_by_group_id() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ia, ja) = seed_job_with_items(&db, &root.0, &s, &["甲"], "g1");
    let (ib, jb) = seed_job_with_items(&db, &root.0, &s, &["乙"], "g2");
    set_job_row(&db, &ja, "paused", 0, &ia, &[], "2026-01-01T00:00:01Z");
    set_job_row(&db, &jb, "paused", 0, &ib, &[], "2026-01-01T00:00:02Z");
    let g1 = resumable_paste_jobs(&db, Some("g1")).unwrap();
    assert_eq!(g1.len(), 1);
    assert_eq!(g1[0].id, ja);
}
#[test]
fn resumable_jobs_excludes_completed_cancelled_and_resolved() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (_ic, jc) = seed_job_with_items(&db, &root.0, &s, &["完成"], "");
    set_job_row(&db, &jc, "completed", 1, &[], &[], "2026-01-01T00:00:01Z");
    let (_ix, jx) = seed_job_with_items(&db, &root.0, &s, &["取消"], "");
    set_job_row(&db, &jx, "cancelled", 0, &[], &[], "2026-01-01T00:00:02Z");
    let (ir, jr) = seed_job_with_items(&db, &root.0, &s, &["已确认"], "");
    set_job_row(&db, &jr, "interrupted", 0, &[], &ir, "2026-01-01T00:00:03Z");
    resolve_uncertain_item(&db, &jr, &ir[0], "received").unwrap();
    let jobs = resumable_paste_jobs(&db, None).unwrap();
    assert!(jobs.is_empty());
}
#[test]
fn resumable_jobs_keeps_older_job_when_newer_exists() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (io, jo) = seed_job_with_items(&db, &root.0, &s, &["旧"], "");
    let (in_, jn) = seed_job_with_items(&db, &root.0, &s, &["新"], "");
    set_job_row(&db, &jo, "paused", 0, &io, &[], "2026-01-01T00:00:01Z");
    set_job_row(&db, &jn, "paused", 0, &in_, &[], "2026-01-01T00:00:02Z");
    let jobs = resumable_paste_jobs(&db, None).unwrap();
    assert_eq!(jobs.len(), 2, "旧任务不得被新任务静默覆盖");
    assert!(jobs.iter().any(|j| j.id == jo));
    assert!(jobs.iter().any(|j| j.id == jn));
}
#[test]
fn resumable_jobs_filters_deleted_items_from_remaining() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (ids, job) = seed_job_with_items(&db, &root.0, &s, &["甲", "乙"], "");
    set_job_row(&db, &job, "paused", 0, &ids, &[], "2026-01-01T00:00:01Z");
    delete_items(&db, &root.0, &[ids[0].clone()]).unwrap();
    let jobs = resumable_paste_jobs(&db, None).unwrap();
    let row = jobs.iter().find(|j| j.id == job).unwrap();
    assert_eq!(
        row.remaining_items,
        vec![ids[1].clone()],
        "已删除条目必须被收敛掉"
    );

    // 唯一剩余条目已被删除、又无 uncertain：任务不得出现在列表里。
    let (ids2, job2) = seed_job_with_items(&db, &root.0, &s, &["丙"], "");
    set_job_row(&db, &job2, "paused", 0, &ids2, &[], "2026-01-01T00:00:02Z");
    delete_items(&db, &root.0, &[ids2[0].clone()]).unwrap();
    let jobs2 = resumable_paste_jobs(&db, None).unwrap();
    assert!(jobs2.iter().find(|j| j.id == job2).is_none());
}
#[test]
fn latest_resumable_paste_job_compat_returns_newest() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let (io, jo) = seed_job_with_items(&db, &root.0, &s, &["旧"], "");
    let (in_, jn) = seed_job_with_items(&db, &root.0, &s, &["新"], "");
    set_job_row(&db, &jo, "paused", 0, &io, &[], "2026-01-01T00:00:01Z");
    set_job_row(&db, &jn, "paused", 0, &in_, &[], "2026-01-01T00:00:02Z");
    let latest = latest_resumable_paste_job(&db).unwrap().unwrap();
    assert_eq!(latest.id, jn);
}
