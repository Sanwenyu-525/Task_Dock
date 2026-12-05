//! 快速捕获：ingest 会话快照与批量投递/转任务测试。

use super::*;

// ── ingest_seq 会话快照（v123）─────────────────────────────

fn read_ingest_seq(db: &Db, id: &str) -> Option<i64> {
    db.with_read(|conn| {
        let seq = conn
            .query_row(
                "SELECT ingest_seq FROM quick_capture_items WHERE id = ?1",
                params![id],
                |r| r.get::<_, i64>(0),
            )
            .optional()?;
        Ok::<_, AppError>(seq)
    })
    .unwrap()
}

#[test]
fn ingest_seq_monotonic_and_assigned_within_submit_transaction() {
    let (dir, db) = temp_db("seq-monotonic");
    let a = submit(&db, input("seq-a", "idea", "甲条")).expect("提交甲");
    let b = submit(&db, input("seq-b", "idea", "乙条")).expect("提交乙");
    let seq_a = read_ingest_seq(&db, &a.id).expect("甲应有序号");
    let seq_b = read_ingest_seq(&db, &b.id).expect("乙应有序号");
    assert!(seq_b > seq_a, "序号必须单调递增，不得复用");
    cleanup(&dir);
}

#[test]
fn focus_session_excludes_late_capture_after_deleting_max_seq() {
    let (dir, db) = temp_db("focus-del");
    for (id, content) in [("d1", "第一条"), ("d2", "第二条"), ("d3", "第三条")] {
        submit(&db, input(id, "idea", content)).expect("提交");
    }
    let first = focus_page(&db, Some("inbox"), None, None, Some(10), None, None).unwrap();
    assert_eq!(first.total, 3);

    // 记录并删除当前 ingest_seq 最大的那条。
    let (deleted_id, deleted_seq): (String, i64) = db
        .with_read(|conn| {
            let row = conn.query_row(
                "SELECT id, ingest_seq FROM quick_capture_items \
                 ORDER BY ingest_seq DESC LIMIT 1",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )?;
            Ok::<_, AppError>(row)
        })
        .unwrap();
    let files = files_for(&dir);
    delete(&db, &deleted_id, &files).expect("删除应成功");

    // 会话开始后新捕获：序号必须严格大于被删除序号，不复用被删序号。
    let late = submit(&db, input("d-late", "idea", "会话后新增")).expect("提交迟到记录");
    let late_seq = read_ingest_seq(&db, &late.id).expect("迟到记录应有序号");
    assert!(late_seq > deleted_seq, "新记录序号不得复用被删除序号");

    // 继续旧会话：迟到记录序号高于会话高水位，不得混入。被删除的最大序号条目
    // 已不在库中，存活的会话内条目为 d1/d2 两条；迟到记录不得把总数抬高。
    let second = focus_page(
        &db,
        Some("inbox"),
        None,
        None,
        Some(10),
        first.next_cursor.as_deref(),
        Some(&first.session_token),
    )
    .unwrap();
    assert_eq!(second.total, 2, "迟到记录不得计入旧会话总数");
    let all_ids: Vec<String> = first
        .items
        .iter()
        .chain(second.items.iter())
        .map(|i| i.id.clone())
        .collect();
    assert!(!all_ids.contains(&"d-late".to_string()));
    cleanup(&dir);
}

// ── 批量投递 / 批量转任务报告 ──────────────────────────────

#[test]
fn batch_deliver_partitions_delivered_duplicate_failed_and_validates_limits() {
    let (dir, db) = temp_db("batch-deliver");
    let group = crate::shelf::group_create(&db, "投递分区").unwrap();
    let c1 = submit(&db, input("bd1", "text", "投递正文一")).unwrap();
    let c2 = submit(&db, input("bd2", "text", "投递正文二")).unwrap();
    // c1 已投递过一次：批量内第二次投递为 duplicate。
    deliver_to_shelf(&db, &c1.id, &group.id).unwrap();

    let report = batch_deliver_to_shelf(
        &db,
        &[c1.id.clone(), c2.id.clone(), "missing".into()],
        &group.id,
    )
    .unwrap();
    assert_eq!(report.requested, 3);
    assert_eq!(report.delivered, 1);
    assert_eq!(report.duplicate, 1);
    assert_eq!(report.failed, 1);
    let failed = report
        .items
        .iter()
        .find(|i| i.status == "failed")
        .expect("应有失败项");
    assert_eq!(failed.capture_id, "missing");
    assert!(failed.reason.is_some());
    assert!(failed.shelf_item_id.is_none());
    let dup = report
        .items
        .iter()
        .find(|i| i.status == "duplicate")
        .unwrap();
    assert_eq!(dup.target_id, group.id);

    // 空列表与超限（>100）明确报错；空分区报错。
    assert!(batch_deliver_to_shelf(&db, &[], &group.id).is_err());
    let too_many: Vec<String> = (0..=MAX_BATCH).map(|i| format!("x{i}")).collect();
    assert!(batch_deliver_to_shelf(&db, &too_many, &group.id).is_err());
    assert!(batch_deliver_to_shelf(&db, &[c2.id.clone()], "  ").is_err());
    cleanup(&dir);
}

#[test]
fn batch_convert_reports_created_existing_and_failed() {
    let (dir, db) = temp_db("batch-convert");
    let a = submit(&db, input("bc1", "idea", "新建任务甲")).unwrap();
    let b = submit(&db, input("bc2", "idea", "已有任务乙")).unwrap();
    // b 先单独转一次：批量内属于命中已有任务（existing）。
    convert_to_task(&db, &b.id).unwrap();

    let report =
        batch_convert_to_task(&db, &[a.id.clone(), b.id.clone(), "missing".into()]).unwrap();
    assert_eq!(report.succeeded, 2);
    assert_eq!(report.created, Some(1));
    assert_eq!(report.existing, Some(1));
    assert_eq!(report.failed.len(), 1);
    assert_eq!(report.failed[0].id, "missing");
    cleanup(&dir);
}

#[test]
fn batch_deliver_does_not_migrate_attachments() {
    let (dir, db) = temp_db("batch-deliver-att");
    let files = files_for(&dir);
    let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加图片");
    let mut inp = input("bd-att-client", "idea", "带图条目");
    inp.attachment_ids = vec![a.id.clone()];
    let item = submit(&db, inp).expect("提交");
    let group = crate::shelf::group_create(&db, "附件分区").unwrap();

    let report = batch_deliver_to_shelf(&db, &[item.id.clone()], &group.id).unwrap();
    assert_eq!(report.delivered, 1);

    // 附件仍挂在原收集箱条目上，没有随投递迁走；原图文件仍在。
    let after = get(&db, &item.id).expect("重读条目");
    assert_eq!(after.attachments.len(), 1, "附件留在原条目");
    assert!(files.image_abs(&a.id).is_file());
    drop(db);
    cleanup(&dir);
}
