//! 收集箱转笔记、追加来源、暂存架链接与模板测试。

use super::*;

#[test]
fn convert_capture_preserves_source_and_is_idempotent() {
    let (dir, db) = temp_db("convert");
    insert_capture(
        &db,
        "cap1",
        "这是一条收集箱想法\n第二行",
        Some("https://example.com/a"),
        Some("补充备注"),
    );

    let first = convert_capture(&db, "cap1").expect("转换失败");
    assert!(!first.duplicate);
    assert_eq!(first.note.title, "这是一条收集箱想法");
    assert_eq!(first.note.source_capture_id.as_deref(), Some("cap1"));
    assert!(first.note.content.contains("https://example.com/a"));
    assert!(first.note.content.contains("补充备注"));

    // 原条目保持不变
    let original = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT content, status FROM quick_capture_items WHERE id = 'cap1'",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .map_err(AppError::from)
        })
        .expect("读取原条目失败");
    assert_eq!(original.0, "这是一条收集箱想法\n第二行");
    assert_eq!(original.1, "inbox");

    // 重试不重复创建
    let second = convert_capture(&db, "cap1").expect("重试失败");
    assert!(second.duplicate);
    assert_eq!(second.note.id, first.note.id);
    let relation: String = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT relation_kind FROM note_capture_sources \
                 WHERE note_id = ?1 AND capture_id = 'cap1'",
                [&first.note.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .expect("读取转笔记来源关系失败");
    assert_eq!(relation, "converted_from");
    let count = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM notes WHERE source_capture_id = 'cap1'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map_err(AppError::from)
        })
        .expect("统计失败");
    assert_eq!(count, 1);

    let err = convert_capture(&db, "missing").expect_err("不存在的条目应失败");
    assert!(matches!(err, AppError::NotFound(_)));
    cleanup(&dir);
}

#[test]
fn categories_tags_and_revision_isolation() {
    let (dir, db) = temp_db("taxonomy");
    let cat = create_category(&db, "工作", "work", "blue").expect("创建分类失败");
    assert!(
        create_category(&db, "工作", "folder", "neutral").is_err(),
        "分类名必须大小写不敏感去重"
    );
    assert!(create_category(&db, "  ", "folder", "neutral").is_err());
    assert!(create_category(&db, "太长分类", "不存在的图标", "neutral").is_err());

    let note = create(
        &db,
        CreateNoteInput {
            title: Some("分类笔记".into()),
            content: Some("正文".into()),
            category_id: Some(cat.id.clone()),
        },
    )
    .expect("按分类创建失败");
    assert_eq!(note.category_id.as_deref(), Some(cat.id.as_str()));
    let revision_before = note.revision;

    let tagged = set_note_tags(
        &db,
        &note.id,
        &[" Alpha ".into(), "alpha".into(), "Beta".into()],
    )
    .expect("设置标签失败");
    assert_eq!(tagged.tags.len(), 2, "trim + NOCASE 去重后应只剩两个标签");
    assert_eq!(tagged.revision, revision_before, "标签不递增正文 revision");
    let tags = list_tags(&db).expect("读取标签失败");
    assert!(tags
        .iter()
        .any(|item| item.tag == "Alpha" && item.note_count == 1));

    let too_many: Vec<String> = (0..21).map(|i| format!("tag-{i}")).collect();
    assert!(
        set_note_tags(&db, &note.id, &too_many).is_err(),
        "最多 20 个标签"
    );

    let updated = set_note_category(&db, &note.id, None).expect("清除分类失败");
    assert_eq!(updated.category_id, None);
    assert_eq!(updated.revision, revision_before, "分类不递增正文 revision");
    delete_category(&db, &cat.id).expect("删除分类失败");
    assert_eq!(
        get(&db, &note.id).unwrap().category_id,
        None,
        "删除分类后笔记归未分类"
    );

    let second = create_category(&db, "学习", "book", "green").unwrap();
    reorder_categories(&db, &[second.id.clone(), cat.id.clone()])
        .expect_err("已删除分类不能参与重排");
    cleanup(&dir);
}

#[test]
fn append_captures_blocks_duplicates_and_cas() {
    let (dir, db) = temp_db("append");
    insert_capture(&db, "c1", "第一条收集", None, None);
    insert_capture(&db, "c2", "第二条收集", Some("https://example.com"), None);
    insert_capture(&db, "c3", "第三条收集", None, None);
    let note = new_note(&db, "目标笔记", "原正文");
    let result = append_captures(
        &db,
        &note.id,
        &["c1".into(), "c2".into()],
        Some(note.revision),
    )
    .expect("追加失败");
    assert_eq!(result.appended, 2);
    assert_eq!(result.skipped, 0);
    assert!(result.note.content.starts_with("原正文"));
    assert!(result.note.content.contains("【收集箱追加 ·"));
    assert!(result.note.content.contains("第一条收集"));
    assert!(result.note.content.contains("https://example.com"));
    assert!(result.note.revision > note.revision);

    // 契约：入参先去重，重复条目只跳过、不重复计数；c1 已在来源关系中 → skipped=1。
    let duplicate = append_captures(
        &db,
        &note.id,
        &["c1".into(), "c1".into()],
        Some(result.note.revision),
    )
    .expect("重复追加应幂等");
    assert_eq!(duplicate.appended, 0);
    assert_eq!(duplicate.skipped, 1);

    // 旧 revision 必须冲突：用尚未关联的新来源 c3，避免被纯重复幂等短路。
    let stale = append_captures(&db, &note.id, &["c3".into()], Some(1))
        .expect_err("旧 revision 必须冲突");
    assert!(matches!(stale, AppError::Conflict(_)));
    assert!(append_captures(&db, &note.id, &[], None).is_err());

    // 来源关系：converted_from 由转笔记写入，appended 由追加写入。
    let relation_count: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM note_capture_sources WHERE note_id = ?1",
                params![note.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(relation_count, 2);
    cleanup(&dir);
}

#[test]
fn shelf_links_are_weak_and_report_missing() {
    let (dir, db) = temp_db("shelflinks");
    let note = new_note(&db, "引用笔记", "正文");
    let shelf_item =
        crate::shelf::add_text(&db, "被引用文本", "manual", None).expect("创建暂存条目失败");
    link_shelf(&db, &note.id, &shelf_item.id).expect("建立引用失败");
    let links = list_shelf_links(&db, &note.id).expect("读取引用失败");
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].state, "active");
    assert_eq!(links[0].display_name.as_deref(), Some("被引用文本"));

    // 条目不存在时列表标 missing，不保存磁盘路径。
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM shelf_items WHERE id = ?1",
            params![shelf_item.id],
        )?;
        Ok(())
    })
    .unwrap();
    let links = list_shelf_links(&db, &note.id).unwrap();
    assert_eq!(links[0].state, "missing");
    assert!(unlink_shelf(&db, &note.id, &shelf_item.id).unwrap());
    assert!(link_shelf(&db, &note.id, "missing-shelf").is_err());
    cleanup(&dir);
}

#[test]
fn capture_sources_track_existing_missing_and_legacy_fallback() {
    let (dir, db) = temp_db("sources");
    insert_capture(
        &db,
        "cap-a",
        "第一条收集想法\n第二行",
        Some("https://example.com/a"),
        Some("备注"),
    );
    let converted = convert_capture(&db, "cap-a").expect("转换失败");

    let sources = list_capture_sources(&db, &converted.note.id).expect("读取来源失败");
    assert_eq!(sources.len(), 1);
    let first = &sources[0];
    assert!(first.exists);
    assert_eq!(first.relation_kind, "converted_from");
    assert_eq!(first.kind.as_deref(), Some("text"));
    assert!(first.preview.as_deref().unwrap().contains("第一条收集想法"));

    // 来源条目删除后：关系行保留为弱引用，exists=false，不回显正文摘要。
    db.with_conn(|conn| {
        conn.execute("DELETE FROM quick_capture_items WHERE id = 'cap-a'", [])?;
        Ok(())
    })
    .unwrap();
    let sources = list_capture_sources(&db, &converted.note.id).expect("读取失效来源失败");
    assert_eq!(sources.len(), 1);
    assert!(!sources[0].exists);
    assert!(sources[0].kind.is_none());
    assert!(sources[0].preview.is_none());

    // 旧库兼容：无关系行时回退读 notes.source_capture_id（只读，不回填关系行）。
    let legacy = new_note(&db, "旧笔记", "历史正文");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE notes SET source_capture_id = 'cap-legacy' WHERE id = ?1",
            params![legacy.id],
        )?;
        Ok(())
    })
    .unwrap();
    let legacy_sources = list_capture_sources(&db, &legacy.id).expect("回退读取失败");
    assert_eq!(legacy_sources.len(), 1);
    assert_eq!(legacy_sources[0].capture_id, "cap-legacy");
    assert!(!legacy_sources[0].exists, "不存在的旧来源标记为失效");
    cleanup(&dir);
}

#[test]
fn append_conflict_rolls_back_body_and_sources() {
    let (dir, db) = temp_db("append-rollback");
    insert_capture(&db, "c1", "第一条收集", None, None);
    let note = new_note(&db, "目标笔记", "原正文");

    let stale = append_captures(&db, &note.id, &["c1".into()], Some(99))
        .expect_err("旧 revision 必须冲突");
    assert!(matches!(stale, AppError::Conflict(_)));

    // 冲突整体回滚：正文未变，来源关系未写入。
    let fetched = get(&db, &note.id).expect("读取失败");
    assert_eq!(fetched.content, "原正文");
    let source_count: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM note_capture_sources WHERE note_id = ?1",
                params![note.id],
                |r| r.get::<_, i64>(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(source_count, 0);
    cleanup(&dir);
}

#[test]
fn append_without_baseline_rejects_new_content_but_allows_pure_duplicate() {
    let (dir, db) = temp_db("append-baseline");
    insert_capture(&db, "c1", "第一条收集", None, None);
    let note = new_note(&db, "目标笔记", "原正文");

    // None 基线 + 新来源：必须 Validation，正文与来源关系均不写入。
    let missing = append_captures(&db, &note.id, &["c1".into()], None)
        .expect_err("无基线追加新内容必须报错");
    assert!(matches!(missing, AppError::Validation(_)));
    let fetched = get(&db, &note.id).expect("读取失败");
    assert_eq!(fetched.content, "原正文");
    let source_count: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM note_capture_sources WHERE note_id = ?1",
                params![note.id],
                |r| r.get::<_, i64>(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(source_count, 0);

    // 先带基线正常追加一次。
    let first = append_captures(&db, &note.id, &["c1".into()], Some(note.revision))
        .expect("带基线追加失败");
    assert_eq!(first.appended, 1);

    // None 基线 + 纯重复：幂等跳过，不要求基线、不递增 revision。
    let duplicate = append_captures(&db, &note.id, &["c1".into()], None)
        .expect("纯重复应幂等成功");
    assert_eq!(duplicate.appended, 0);
    assert_eq!(duplicate.skipped, 1);
    assert_eq!(
        duplicate.note.revision, first.note.revision,
        "纯重复不递增正文 revision"
    );
    cleanup(&dir);
}

#[test]
fn metadata_edits_do_not_bump_body_revision() {
    let (dir, db) = temp_db("meta-rev");
    let note = new_note(&db, "标题", "正文");
    let before = note.revision;

    set_flags(&db, &note.id, Some(true), Some(true)).expect("置顶收藏失败");
    let after_flags = get(&db, &note.id).unwrap();
    assert_eq!(after_flags.revision, before);

    let cat = create_category(&db, "工作", "work", "blue").unwrap();
    set_note_category(&db, &note.id, Some(cat.id.clone())).expect("分类失败");
    set_note_tags(&db, &note.id, &["标签A".into()]).expect("标签失败");
    let after_meta = get(&db, &note.id).unwrap();
    assert_eq!(after_meta.revision, before, "元数据修改不递增正文 revision");
    cleanup(&dir);
}

#[test]
fn shelf_links_lifecycle_delete_restore_purge_and_note_delete_keeps_items() {
    let (dir, db) = temp_db("shelf-lifecycle");
    let note = new_note(&db, "引用笔记", "正文");
    let item =
        crate::shelf::add_text(&db, "被引用文本", "manual", None).expect("创建暂存条目失败");
    link_shelf(&db, &note.id, &item.id).expect("建立引用失败");

    // 删除条目 → 失效弱引用。
    db.with_conn(|conn| {
        conn.execute("DELETE FROM shelf_items WHERE id = ?1", params![item.id])?;
        Ok(())
    })
    .unwrap();
    let links = list_shelf_links(&db, &note.id).unwrap();
    assert_eq!(links[0].state, "missing");

    // 撤销恢复（同 id 行重新落库）→ 引用恢复 active。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO shelf_items \
             (id, kind, display_name, source_kind, storage_mode, content, note, \
              exists_state, created_at, updated_at) \
             VALUES (?1, 'text', '被引用文本', 'manual', 'reference', '被引用文本', '', \
              'ok', ?2, ?2)",
            params![item.id, now_iso()],
        )?;
        Ok(())
    })
    .unwrap();
    let links = list_shelf_links(&db, &note.id).unwrap();
    assert_eq!(links[0].state, "active");

    // 永久清理 → 再次失效，弱引用仍保留。
    db.with_conn(|conn| {
        conn.execute("DELETE FROM shelf_items WHERE id = ?1", params![item.id])?;
        Ok(())
    })
    .unwrap();
    let links = list_shelf_links(&db, &note.id).unwrap();
    assert_eq!(links[0].state, "missing");

    // 删除笔记只删 note_shelf_links 关系，不删 shelf_items。
    let item2 = crate::shelf::add_text(&db, "保留条目", "manual", None).unwrap();
    link_shelf(&db, &note.id, &item2.id).unwrap();
    let items_before: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM shelf_items", [], |r| r.get::<_, i64>(0))
                .map_err(AppError::from)
        })
        .unwrap();
    delete(&db, &note.id).unwrap();
    let items_after: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM shelf_items", [], |r| r.get::<_, i64>(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(items_before, items_after, "删除笔记不得删除暂存条目");
    let link_count: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM note_shelf_links", [], |r| {
                r.get::<_, i64>(0)
            })
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(link_count, 0);
    cleanup(&dir);
}

#[test]
fn templates_are_non_empty() {
    let templates = templates();
    assert!(!templates.is_empty());
    assert!(templates
        .iter()
        .all(|t| !t.name.is_empty() && !t.content.is_empty()));
}
