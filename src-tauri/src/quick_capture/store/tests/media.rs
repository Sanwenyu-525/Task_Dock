//! 快速捕获：图片附件与草稿/提交联动测试。

use super::*;

#[test]
fn draft_with_only_images_survives_and_restores() {
    let (dir, db) = temp_db("att-draft");
    let files = files_for(&dir);
    let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加图片");
    // 没有任何正文：save_draft 不能把草稿行删掉，否则图片无法恢复
    save_draft(&db, "task", "").expect("保存空草稿");
    let st = state(&db).expect("状态");
    let draft = st.draft.expect("有附件时草稿必须存在");
    assert_eq!(draft.content, "");
    assert_eq!(draft.attachments.len(), 1);
    assert_eq!(draft.attachments[0].id, a.id);
    // 正常正文 + 附件
    save_draft(&db, "task", "买菜").expect("保存正文");
    let draft = state(&db).expect("状态").draft.expect("草稿");
    assert_eq!(draft.content, "买菜");
    assert_eq!(draft.attachments.len(), 1);
    // 显式清空草稿：附件行与文件一起回收
    clear_draft(&db, &files).expect("清空");
    assert!(state(&db).expect("状态").draft.is_none());
    assert!(!files.image_abs(&a.id).exists());
    drop(db);
    cleanup(&dir);
}

#[test]
fn focus_page_keyset_keeps_same_timestamp_items_stable() {
    let (dir, db) = temp_db("focus");
    let created = "2026-12-02T01:00:00.000Z";
    for (id, content) in [
        ("f1", "第一条"),
        ("f2", "第二条"),
        ("f3", "第三条"),
        ("f4", "第四条"),
    ] {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO quick_capture_items \
                 (id, client_id, kind, content, status, created_at, updated_at) \
                 VALUES (?1, ?1, 'text', ?2, 'inbox', ?3, ?3)",
                params![id, content, created],
            )?;
            Ok(())
        })
        .unwrap();
    }

    let first = focus_page(&db, Some("inbox"), None, None, Some(2), None, None).unwrap();
    assert_eq!(first.total, 4);
    assert_eq!(first.items.len(), 2);
    assert!(first.has_more);
    assert!(first.next_cursor.is_some());
    assert!(first.session_token.starts_with("v2:"));
    // 会话开始后新加入的捕获（更高 rowid）不得进入本次会话，初始总数也不跳动。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO quick_capture_items \
             (id, client_id, kind, content, status, created_at, updated_at) \
             VALUES ('late', 'late', 'text', '会话开始后新增', 'inbox', \
                     '2026-12-02T02:00:00.000Z', '2026-12-02T02:00:00.000Z')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let second = focus_page(
        &db,
        Some("inbox"),
        None,
        None,
        Some(2),
        first.next_cursor.as_deref(),
        Some(&first.session_token),
    )
    .unwrap();
    assert_eq!(second.total, 4, "会话总数必须冻结");
    assert_eq!(second.items.len(), 2);
    assert!(!second.has_more);
    let mut ids = first.items.iter().map(|i| i.id.clone()).collect::<Vec<_>>();
    ids.extend(second.items.iter().map(|i| i.id.clone()));
    assert_eq!(ids.len(), 4);
    assert_eq!(
        ids.iter().collect::<std::collections::HashSet<_>>().len(),
        4
    );
    assert!(!ids.iter().any(|id| id == "late"));
    // v1（rowid 高水位）已废弃，必须按失效会话拒绝；v2 非数字同样拒绝。
    assert!(
        focus_page(
            &db,
            Some("inbox"),
            None,
            None,
            Some(10),
            None,
            Some("v1:bad")
        )
        .is_err(),
        "废弃的 v1 会话 token 必须拒绝"
    );
    assert!(
        focus_page(
            &db,
            Some("inbox"),
            None,
            None,
            Some(10),
            None,
            Some("v2:bad")
        )
        .is_err(),
        "非法会话 token 必须拒绝"
    );
    assert!(
        focus_page(&db, Some("bogus"), None, None, Some(10), None, None).is_err(),
        "非法状态必须拒绝"
    );
    cleanup(&dir);
}

#[test]
fn batch_actions_report_per_item_results() {
    let (dir, db) = temp_db("batch");
    for (id, status) in [
        ("b1", "inbox"),
        ("b2", "inbox"),
        ("b3", "handled"),
        ("b4", "converted"),
    ] {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO quick_capture_items \
                 (id, client_id, kind, content, status, created_at, updated_at) \
                 VALUES (?1, ?1, 'text', ?1, ?2, '2026-12-02T01:00:00Z', '2026-12-02T01:00:00Z')",
                params![id, status],
            )?;
            Ok(())
        })
        .unwrap();
    }

    let report = batch_mark_handled(
        &db,
        &[
            "b1".into(),
            "b2".into(),
            "b3".into(),
            "b4".into(),
            "missing".into(),
        ],
    )
    .unwrap();
    assert_eq!(report.requested, 5);
    assert_eq!(report.succeeded, 2);
    assert_eq!(report.skipped, 2);
    assert_eq!(report.failed.len(), 1);
    assert_eq!(report.succeeded_ids.len(), 2);

    let convert = batch_convert_to_task(&db, &["b1".into(), "missing".into()]).unwrap();
    assert_eq!(convert.succeeded, 1);
    assert_eq!(convert.failed.len(), 1);
    assert!(batch_mark_handled(&db, &[]).is_err());
    cleanup(&dir);
}

#[test]
fn deliver_to_shelf_is_idempotent_and_keeps_capture() {
    let (dir, db) = temp_db("deliver");
    let group = crate::shelf::group_create(&db, "收集投递").unwrap();
    let capture = submit(&db, input("d1", "text", "投递正文")).unwrap();

    let first = deliver_to_shelf(&db, &capture.id, &group.id).unwrap();
    assert!(!first.duplicate);
    assert_eq!(first.delivery_count, 1);
    let second = deliver_to_shelf(&db, &capture.id, &group.id).unwrap();
    assert!(second.duplicate);
    assert_eq!(second.shelf_item_id, first.shelf_item_id);
    assert_eq!(second.delivery_count, 2);

    let item = get(&db, &capture.id).unwrap();
    assert_eq!(item.status, "inbox", "投递不改变捕获状态");
    assert_eq!(count_rows(&db, "shelf_items"), 1, "重复投递不重复创建");
    assert_eq!(count_rows(&db, "capture_shelf_deliveries"), 1);
    assert!(deliver_to_shelf(&db, "missing", &group.id).is_err());
    cleanup(&dir);
}

#[test]
fn submit_moves_draft_attachments_onto_the_item() {
    let (dir, db) = temp_db("att-submit");
    let files = files_for(&dir);
    let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
    save_draft(&db, "text", "带图的想法").expect("保存草稿");
    let mut inp = input("att-client", "text", "带图的想法");
    inp.attachment_ids = vec![a.id.clone()];
    let r = submit(&db, inp).expect("提交");
    assert_eq!(r.status, "inbox");
    let items = list(&db, None, None, None, None, None).expect("列表");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].attachments.len(), 1);
    assert_eq!(items[0].attachments[0].id, a.id);
    assert!(files.image_abs(&a.id).is_file(), "转正后原图仍在");
    assert!(state(&db).expect("状态").draft.is_none(), "提交后草稿清空");
    // 再读一次：附件归属已从草稿转到条目
    let item = list(&db, None, None, None, None, None).expect("列表")[0].clone();
    assert_eq!(item.attachments.len(), 1);
    drop(db);
    cleanup(&dir);
}

#[test]
fn duplicate_submit_never_duplicates_attachments() {
    let (dir, db) = temp_db("att-dup");
    let files = files_for(&dir);
    let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
    let mut inp = input("att-dup-client", "text", "图");
    inp.attachment_ids = vec![a.id.clone()];
    let first = submit(&db, inp.clone()).expect("首次提交");
    let again = submit(&db, inp).expect("重复提交");
    assert!(again.duplicate);
    assert_eq!(again.id, first.id);
    let items = list(&db, None, None, None, None, None).expect("列表");
    assert_eq!(items.len(), 1, "不得新增条目");
    assert_eq!(items[0].attachments.len(), 1, "不得重复挂附件");
    // 文件只有一个
    let count = std::fs::read_dir(files.root.join("images"))
        .unwrap()
        .count();
    assert_eq!(count, 1);
    drop(db);
    cleanup(&dir);
}

#[test]
fn submit_with_stale_attachment_rolls_back_and_keeps_draft() {
    let (dir, db) = temp_db("att-stale");
    let files = files_for(&dir);
    let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
    save_draft(&db, "text", "正文").expect("草稿");
    // 用户在另一个入口删掉了这张图（或已提交过）：ID 失效
    attachments::remove_draft(&db, &files, &a.id).expect("删除附件");
    let mut inp = input("att-stale-client", "text", "正文");
    inp.attachment_ids = vec![a.id.clone()];
    let err = submit(&db, inp).expect_err("附件失效应失败");
    assert!(matches!(err, AppError::Conflict(_)));
    assert_eq!(count_rows(&db, "quick_capture_items"), 0, "整体回滚");
    assert!(state(&db).expect("状态").draft.is_some(), "草稿保留供重试");
    drop(db);
    cleanup(&dir);
}

#[test]
fn failed_task_submit_keeps_attachments_as_draft() {
    let (dir, db) = temp_db("att-rollback");
    let files = files_for(&dir);
    let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
    save_draft(&db, "task", "长标题").expect("草稿");
    // 标题超长 → 建任务失败 → 整个事务回滚，附件仍属于草稿
    let long_title = "长".repeat(MAX_TITLE + 1);
    let mut inp = input("att-rollback-client", "task", &long_title);
    inp.attachment_ids = vec![a.id.clone()];
    assert!(submit(&db, inp).is_err());
    let draft = state(&db).expect("状态").draft.expect("草稿保留");
    assert_eq!(draft.attachments.len(), 1, "提交失败不得丢图");
    assert!(files.image_abs(&a.id).is_file());
    drop(db);
    cleanup(&dir);
}

#[test]
fn deleting_item_removes_attachment_rows_and_files() {
    let (dir, db) = temp_db("att-delete");
    let files = files_for(&dir);
    let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
    let mut inp = input("att-del-client", "idea", "带图");
    inp.attachment_ids = vec![a.id.clone()];
    let item = submit(&db, inp).expect("提交");
    delete(&db, &item.id, &files).expect("删除条目");
    assert_eq!(count_rows(&db, "quick_capture_attachments"), 0);
    assert!(!files.image_abs(&a.id).exists());
    assert!(!files.thumb_abs(&a.id).exists());
    drop(db);
    cleanup(&dir);
}

#[test]
fn attachments_survive_mark_handled_and_convert() {
    let (dir, db) = temp_db("att-ops");
    let files = files_for(&dir);
    let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
    let mut inp = input("att-ops-client", "idea", "带图");
    inp.attachment_ids = vec![a.id.clone()];
    let item = submit(&db, inp).expect("提交");
    let handled = mark_handled(&db, &item.id).expect("已处理");
    assert_eq!(handled.attachments.len(), 1, "已处理记录仍能看原图");
    let converted = convert_to_task(&db, &item.id).expect("转任务");
    assert_eq!(converted.attachments.len(), 1, "已转任务仍能看原图");
    drop(db);
    cleanup(&dir);
}
