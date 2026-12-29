use super::*;
use crate::commands::project_workspace as manuscript;

fn project(db: &Db, kind: &str) -> String {
    manuscript::workspace_project_save_impl(
        db,
        None,
        "引用测试".into(),
        kind.into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn brief() -> NovelStoryBriefDraft {
    NovelStoryBriefDraft {
        title: "星河".into(),
        genre: vec!["科幻".into(), "冒险".into()],
        audience: "青少年".into(),
        premise: "第一段\n  原样第二段".into(),
        logline: "少年寻找归途".into(),
        theme: "选择与责任".into(),
        synopsis: "开始\n\n终局".into(),
        tone: "温暖".into(),
        pov_strategy: "第三人称".into(),
        tense: "过去时".into(),
        planned_deadline: None,
        constraints: vec!["不使用时间旅行".into()],
        status: "draft".into(),
    }
}

fn node(db: &Db, project: &str, parent_id: Option<String>, chapter: Option<String>) -> String {
    outline_node_save_impl(
        db,
        project,
        None,
        NovelOutlineNodeDraft {
            parent_id,
            node_kind: "chapter_ref".into(),
            title: "第一幕".into(),
            summary: "计划独立保存".into(),
            status: "planned".into(),
            target_chapter_id: chapter,
            sort_order: 0,
        },
    )
    .unwrap()
    .id
}

fn fixture() -> (Db, String, String) {
    let db = Db::open_in_memory().unwrap();
    let project = project(&db, "novel");
    story_brief_save_checked_impl(&db, &project, brief(), Some(0)).unwrap();
    let node = node(&db, &project, None, None);
    (db, project, node)
}

fn save(db: &Db, project: &str, node: &str, fields: &[&str], version: i64) -> OutlineBriefNodeRefs {
    let revision = db
        .with_read(|conn| story_brief_revision_in_conn(conn, project))
        .unwrap();
    outline_brief_refs_save_impl(
        db,
        project,
        node,
        fields.iter().map(|field| (*field).into()).collect(),
        revision,
        version,
    )
    .unwrap()
}

fn refs(db: &Db, project: &str, node: &str) -> OutlineBriefNodeRefs {
    outline_brief_refs_list_impl(db, project, Some(node), None)
        .unwrap()
        .nodes
        .remove(0)
}

fn field<'a>(node: &'a OutlineBriefNodeRefs, key: &str) -> &'a OutlineBriefFieldRef {
    node.fields.iter().find(|field| field.field == key).unwrap()
}

fn outline_version(db: &Db, project: &str) -> i64 {
    db.with_read(|conn| outline_revision_in_conn(conn, project))
        .unwrap()
}

#[test]
fn captures_only_explicit_fields_with_exact_original_values_and_revision() {
    let (db, project, node) = fixture();
    let original = db
        .with_read(|conn| read_story_brief_in_conn(conn, &project))
        .unwrap();
    let result = save(
        &db,
        &project,
        &node,
        &["premise", "genre", "plannedDeadline"],
        0,
    );
    assert_eq!(result.refs_version, 1);
    assert_eq!(result.fields.len(), 3);
    assert_eq!(
        field(&result, "premise").captured_value,
        "第一段\n  原样第二段"
    );
    assert_eq!(
        field(&result, "genre").captured_value,
        json!(["科幻", "冒险"])
    );
    assert_eq!(
        field(&result, "plannedDeadline").captured_value,
        Value::Null
    );
    assert!(result
        .fields
        .iter()
        .all(|field| !field.stale && field.captured_brief_revision == 1));
    let current = db
        .with_read(|conn| read_story_brief_in_conn(conn, &project))
        .unwrap();
    assert_eq!(
        serde_json::to_value(original).unwrap(),
        serde_json::to_value(current).unwrap()
    );
    db.with_read(|conn| {
        assert_eq!(read_node(conn, &project, &node)?.summary, "计划独立保存");
        let count: i64 =
            conn.query_row("SELECT COUNT(*) FROM novel_outline_brief_refs", [], |r| {
                r.get(0)
            })?;
        assert_eq!(count, 3);
        Ok(())
    })
    .unwrap();
}

#[test]
fn only_changed_adopted_field_is_stale_and_revision_changes_alone_are_not() {
    let (db, project, node) = fixture();
    save(&db, &project, &node, &["premise", "theme"], 0);
    let mut changed = brief();
    changed.tone = "紧张".into();
    story_brief_save_checked_impl(&db, &project, changed.clone(), Some(1)).unwrap();
    assert!(refs(&db, &project, &node)
        .fields
        .iter()
        .all(|field| !field.stale));
    changed.premise = "新的卖点".into();
    story_brief_save_checked_impl(&db, &project, changed.clone(), Some(2)).unwrap();
    let result = refs(&db, &project, &node);
    assert!(field(&result, "premise").stale);
    assert_eq!(
        field(&result, "premise").captured_value,
        "第一段\n  原样第二段"
    );
    assert_eq!(field(&result, "premise").current_value, "新的卖点");
    assert!(!field(&result, "theme").stale);
    story_brief_save_checked_impl(&db, &project, changed, Some(3)).unwrap();
    assert_eq!(
        field(&refs(&db, &project, &node), "theme").captured_brief_revision,
        1
    );
    let refreshed = save(&db, &project, &node, &["premise"], 1);
    assert_eq!(refreshed.fields.len(), 1);
    assert!(!refreshed.fields[0].stale);
    assert_eq!(refreshed.fields[0].captured_brief_revision, 4);
}

#[test]
fn clearing_preserves_monotonic_version_and_rejects_aba_window() {
    let (db, project, node) = fixture();
    save(&db, &project, &node, &["theme"], 0);
    let cleared = save(&db, &project, &node, &[], 1);
    assert_eq!(cleared.refs_version, 2);
    assert!(cleared.fields.is_empty());
    assert!(outline_brief_refs_list_impl(&db, &project, None, None)
        .unwrap()
        .nodes
        .is_empty());
    assert_eq!(refs(&db, &project, &node).refs_version, 2);
    for stale_version in [0, 1] {
        assert!(matches!(
            outline_brief_refs_save_impl(
                &db,
                &project,
                &node,
                vec!["theme".into()],
                1,
                stale_version,
            ),
            Err(AppError::Conflict(_))
        ));
    }
    assert_eq!(save(&db, &project, &node, &["theme"], 2).refs_version, 3);
}

#[test]
fn requires_both_current_brief_and_relationship_versions() {
    let (db, project, node) = fixture();
    save(&db, &project, &node, &["theme"], 0);
    story_brief_save_checked_impl(&db, &project, brief(), Some(1)).unwrap();
    for (brief_version, refs_version) in [(1, 1), (2, 0)] {
        assert!(matches!(
            outline_brief_refs_save_impl(
                &db,
                &project,
                &node,
                vec!["premise".into()],
                brief_version,
                refs_version,
            ),
            Err(AppError::Conflict(_))
        ));
    }
    let saved = refs(&db, &project, &node);
    assert_eq!(saved.refs_version, 1);
    assert_eq!(saved.fields[0].field, "theme");
}

#[test]
fn selected_node_without_adoptions_reads_version_zero_without_fabricated_fields() {
    let db = Db::open_in_memory().unwrap();
    let project = project(&db, "novel");
    let node = node(&db, &project, None, None);
    let empty = outline_brief_refs_list_impl(&db, &project, Some(&node), None).unwrap();
    assert_eq!(empty.brief_revision, 0);
    assert_eq!(empty.nodes[0].refs_version, 0);
    assert!(empty.nodes[0].fields.is_empty());
    assert!(
        outline_brief_refs_save_impl(&db, &project, &node, vec!["theme".into()], 0, 0).is_err()
    );
}

#[test]
fn legacy_brief_without_revision_counter_can_be_explicitly_adopted_at_zero() {
    let (db, project, node) = fixture();
    db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM agent_resource_revisions
            WHERE resource_kind='novel.story_brief' AND resource_id=?1",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    let result =
        outline_brief_refs_save_impl(&db, &project, &node, vec!["theme".into()], 0, 0).unwrap();
    assert_eq!(result.fields[0].captured_brief_revision, 0);
    assert!(!result.fields[0].stale);
}

#[test]
fn chapter_filter_uses_current_real_outline_binding_and_preserves_refs_after_chapter_delete() {
    let (db, project, first) = fixture();
    save(&db, &project, &first, &["theme"], 0);
    let chapter = manuscript::novel_chapter_save_impl(
        &db,
        None,
        project.clone(),
        None,
        "第一章".into(),
        None,
    )
    .unwrap()
    .id;
    let bound = node(&db, &project, None, Some(chapter.clone()));
    save(&db, &project, &bound, &["premise"], 0);
    let filtered = outline_brief_refs_list_impl(&db, &project, None, Some(&chapter)).unwrap();
    assert_eq!(filtered.nodes.len(), 1);
    assert_eq!(filtered.nodes[0].node_id, bound);
    assert_eq!(
        filtered.nodes[0].chapter_id.as_deref(),
        Some(chapter.as_str())
    );
    assert!(
        outline_brief_refs_list_impl(&db, &project, Some(&first), Some(&chapter))
            .unwrap()
            .nodes
            .is_empty()
    );
    manuscript::novel_chapter_delete_impl(&db, &chapter).unwrap();
    assert!(refs(&db, &project, &bound).chapter_id.is_none());
    assert_eq!(
        outline_brief_refs_list_impl(&db, &project, None, None)
            .unwrap()
            .nodes
            .len(),
        2
    );
    assert!(outline_brief_refs_list_impl(&db, &project, None, Some(&chapter)).is_err());
}

#[test]
fn adopting_fields_invalidates_existing_outline_deletion_preview() {
    let (db, project, node) = fixture();
    let before = db
        .with_read(|conn| outline_delete_impact_in_conn(conn, &project, &node))
        .unwrap();
    let original_version = outline_version(&db, &project);
    save(&db, &project, &node, &["theme"], 0);
    assert_eq!(outline_version(&db, &project), original_version + 1);
    let after = db
        .with_read(|conn| outline_delete_impact_in_conn(conn, &project, &node))
        .unwrap();
    assert_ne!(before["previewHash"], after["previewHash"]);
    assert!(matches!(
        outline_delete_checked_impl(
            &db,
            &project,
            &node,
            false,
            None,
            before["previewHash"].as_str(),
        ),
        Err(AppError::Conflict(_))
    ));
}

mod safety;

#[test]
fn outline_delete_preview_counts_and_fingerprints_actual_brief_captures_and_version_watermarks() {
    let (db, project, root) = fixture();
    let child = node(&db, &project, Some(root.clone()), None);
    let outside = node(&db, &project, None, None);
    save(&db, &project, &root, &["theme"], 0);
    save(&db, &project, &root, &[], 1); // no fields, but a version watermark survives
    save(&db, &project, &child, &["premise", "genre"], 0);
    save(&db, &project, &outside, &["synopsis"], 0);
    let preview = || db.with_read(|conn| outline_delete_impact_in_conn(conn, &project, &root)).unwrap();
    let initial = preview();
    assert_eq!(initial["impact"]["briefRefsRemoved"], 2);
    assert_eq!(initial["impact"]["briefRefVersionsRemoved"], 2);
    assert_eq!(initial["briefRefFields"], json!({"genre":1,"premise":1}));
    assert_eq!(initial["impact"]["chaptersDeleted"], 0);
    let version = outline_version(&db, &project);
    let outside_before = serde_json::to_value(refs(&db, &project, &outside)).unwrap();
    let brief_before = serde_json::to_value(db.with_read(|conn| read_story_brief_in_conn(conn, &project)).unwrap()).unwrap();
    // Reproduce a restored persisted capture with the same aggregate outline
    // revision. A stale confirmation must still notice the changed evidence.
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_outline_brief_refs SET captured_value=?1 WHERE project_id=?2 AND node_id=?3 AND field='premise'", params!["\"changed evidence\"",project,child])?;
        Ok(())
    }).unwrap();
    assert_eq!(outline_version(&db, &project), version);
    let changed_capture = preview();
    assert_ne!(initial["previewHash"], changed_capture["previewHash"]);
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_outline_brief_ref_versions SET version=version+1 WHERE project_id=?1 AND node_id=?2", params![project,root])?;
        Ok(())
    }).unwrap();
    let changed_version = preview();
    assert_ne!(changed_capture["previewHash"], changed_version["previewHash"]);
    for stale in [&initial, &changed_capture] {
        assert!(matches!(outline_delete_checked_impl(&db, &project, &root, true, Some(version), stale["previewHash"].as_str()), Err(AppError::Conflict(_))));
    }
    assert_eq!(preview(), changed_version);
    outline_delete_checked_impl(&db, &project, &root, true, Some(version), changed_version["previewHash"].as_str()).unwrap();
    db.with_read(|conn| {
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM novel_outline_brief_refs WHERE project_id=?1", [&project], |row| row.get::<_,i64>(0))?, 1);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM novel_outline_brief_ref_versions WHERE project_id=?1", [&project], |row| row.get::<_,i64>(0))?, 1);
        Ok(())
    }).unwrap();
    assert_eq!(serde_json::to_value(refs(&db, &project, &outside)).unwrap(), outside_before);
    assert_eq!(serde_json::to_value(db.with_read(|conn| read_story_brief_in_conn(conn, &project)).unwrap()).unwrap(), brief_before);
}