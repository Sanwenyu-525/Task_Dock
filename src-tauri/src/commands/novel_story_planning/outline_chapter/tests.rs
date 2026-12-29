use super::*;
use crate::commands::project_workspace as manuscript;
use std::sync::Barrier;

fn project(db: &Db, kind: &str) -> String {
    manuscript::workspace_project_save_impl(
        db,
        None,
        "日常写作".into(),
        kind.into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn fixture() -> (Db, String, String, i64) {
    let db = Db::open_in_memory().unwrap();
    let project = project(&db, "novel");
    let node = outline_node_save_impl(
        &db,
        &project,
        None,
        NovelOutlineNodeDraft {
            parent_id: None,
            node_kind: "chapter_ref".into(),
            title: "第二章 风起".into(),
            summary: "这是章纲，不应写入正文。".into(),
            status: "planned".into(),
            target_chapter_id: None,
            sort_order: 0,
        },
    )
    .unwrap();
    let revision = db
        .with_read(|conn| outline_revision_in_conn(conn, &project))
        .unwrap();
    (db, project, node.id, revision)
}

fn volume(db: &Db, project: &str) -> String {
    manuscript::novel_volume_save_impl(db, None, project.into(), "第一卷".into(), None)
        .unwrap()
        .id
}

fn chapter(db: &Db, project: &str, volume: Option<&str>, order: i64) -> String {
    manuscript::novel_chapter_save_impl(
        db,
        None,
        project.into(),
        volume.map(str::to_string),
        "既有章节".into(),
        Some(order),
    )
    .unwrap()
    .id
}

#[test]
fn outline_chapter_create_binds_blank_chapter_and_appends_within_volume() {
    let (db, project, node, revision) = fixture();
    let volume = volume(&db, &project);
    let old = chapter(&db, &project, Some(&volume), 17);
    chapter(&db, &project, None, 90);
    manuscript::novel_chapter_save_content_impl(&db, &old, "已有正文\n缩进不变".into()).unwrap();
    let before = manuscript::novel_chapter_get_impl(&db, &old).unwrap();

    let result =
        outline_chapter_create_impl(&db, &project, &node, revision, Some(volume.clone())).unwrap();
    assert!(result.created);
    assert_eq!(result.chapter.title, "第二章 风起");
    assert_eq!(result.chapter.volume_id.as_deref(), Some(volume.as_str()));
    assert_eq!(result.chapter.sort_order, 18);
    assert_eq!(result.chapter.word_count, 0);
    assert_eq!(result.node["targetChapterId"], result.chapter.id);
    assert_eq!(result.node["revision"], revision + 1);
    assert_eq!(result.node["summary"], "这是章纲，不应写入正文。");
    assert_eq!(result.node["status"], "planned");
    assert_eq!(result.node["plotlineIds"], serde_json::json!([]));
    let content = manuscript::novel_chapter_get_impl(&db, &result.chapter.id).unwrap();
    assert_eq!(content.content, "");
    assert_eq!(
        result.chapter.content_sha256,
        Some(manuscript::content_sha256(""))
    );
    let after = manuscript::novel_chapter_get_impl(&db, &old).unwrap();
    assert_eq!(
        serde_json::to_value(before).unwrap(),
        serde_json::to_value(after).unwrap()
    );
}

#[test]
fn outline_chapter_create_without_volume_appends_to_unassigned_group() {
    let (db, project, node, revision) = fixture();
    let volume = volume(&db, &project);
    chapter(&db, &project, Some(&volume), 80);
    chapter(&db, &project, None, 7);
    let result = outline_chapter_create_impl(&db, &project, &node, revision, None).unwrap();
    assert_eq!(result.chapter.volume_id, None);
    assert_eq!(result.chapter.sort_order, 8);
}

#[test]
fn outline_chapter_create_replay_returns_bound_chapter_without_rewriting() {
    let (db, project, node, revision) = fixture();
    let first = outline_chapter_create_impl(&db, &project, &node, revision, None).unwrap();
    manuscript::novel_chapter_save_content_impl(&db, &first.chapter.id, "已经开始写作".into())
        .unwrap();
    let before = manuscript::novel_chapter_get_impl(&db, &first.chapter.id).unwrap();
    // 已绑定请求只回读事实，旧版本及新传卷都不得再次创建或移动。
    let replay =
        outline_chapter_create_impl(&db, &project, &node, revision, Some("另一卷".into())).unwrap();
    assert!(!replay.created);
    assert_eq!(replay.chapter.id, first.chapter.id);
    assert_eq!(replay.chapter.volume_id, None);
    assert_eq!(replay.node["revision"], revision + 1);
    assert_eq!(
        manuscript::novel_chapter_list_impl(&db, &project)
            .unwrap()
            .len(),
        1
    );
    let after = manuscript::novel_chapter_get_impl(&db, &first.chapter.id).unwrap();
    assert_eq!(
        serde_json::to_value(before).unwrap(),
        serde_json::to_value(after).unwrap()
    );
}

#[test]
fn outline_chapter_create_rejects_stale_or_invalid_version_before_creating() {
    let (db, project, node, revision) = fixture();
    let stale = outline_chapter_create_impl(&db, &project, &node, revision - 1, None);
    assert!(matches!(stale, Err(AppError::Conflict(_))));
    assert!(outline_chapter_create_impl(&db, &project, &node, -1, None).is_err());
    assert!(manuscript::novel_chapter_list_impl(&db, &project)
        .unwrap()
        .is_empty());
    assert_eq!(
        db.with_read(|conn| outline_revision_in_conn(conn, &project))
            .unwrap(),
        revision
    );
}

#[test]
fn outline_chapter_create_enforces_node_kind_project_volume_and_archive_gates() {
    let (db, own, node, revision) = fixture();
    let foreign = project(&db, "novel");
    let foreign_volume = volume(&db, &foreign);
    assert!(outline_chapter_create_impl(&db, &foreign, &node, revision, None).is_err());
    assert!(outline_chapter_create_impl(&db, &own, &node, revision, Some(foreign_volume)).is_err());
    let game = project(&db, "game");
    assert!(outline_chapter_create_impl(&db, &game, &node, revision, None).is_err());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_outline_nodes SET node_kind='act' WHERE id=?1",
            [&node],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(outline_chapter_create_impl(&db, &own, &node, revision, None).is_err());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_outline_nodes SET node_kind='chapter_ref' WHERE id=?1",
            [&node],
        )?;
        Ok(())
    })
    .unwrap();
    manuscript::workspace_project_set_status_impl(&db, &own, "archived".into()).unwrap();
    assert!(outline_chapter_create_impl(&db, &own, &node, revision, None).is_err());
    assert!(manuscript::novel_chapter_list_impl(&db, &own)
        .unwrap()
        .is_empty());
    assert!(manuscript::novel_chapter_list_impl(&db, &foreign)
        .unwrap()
        .is_empty());
}

#[test]
fn outline_chapter_create_rolls_back_chapter_when_binding_fails() {
    let (db, project, node, revision) = fixture();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER reject_outline_binding BEFORE UPDATE OF target_chapter_id
            ON novel_outline_nodes BEGIN SELECT RAISE(ABORT, 'binding rejected'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(outline_chapter_create_impl(&db, &project, &node, revision, None).is_err());
    assert!(manuscript::novel_chapter_list_impl(&db, &project)
        .unwrap()
        .is_empty());
    db.with_read(|conn| {
        assert_eq!(outline_revision_in_conn(conn, &project)?, revision);
        assert!(read_node(conn, &project, &node)?
            .target_chapter_id
            .is_none());
        Ok(())
    })
    .unwrap();
}

#[test]
fn outline_chapter_create_concurrent_requests_create_one_chapter() {
    let (db, project, node, revision) = fixture();
    let db = Arc::new(db);
    let barrier = Arc::new(Barrier::new(2));
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let (db, project, node, barrier) =
                (db.clone(), project.clone(), node.clone(), barrier.clone());
            std::thread::spawn(move || {
                barrier.wait();
                outline_chapter_create_impl(&db, &project, &node, revision, None).unwrap()
            })
        })
        .collect();
    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|result| result.created).count(), 1);
    assert_eq!(results[0].chapter.id, results[1].chapter.id);
    assert_eq!(
        manuscript::novel_chapter_list_impl(&db, &project)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        db.with_read(|conn| outline_revision_in_conn(conn, &project))
            .unwrap(),
        revision + 1
    );
}

#[test]
fn outline_chapter_create_deleted_target_requires_fresh_outline_confirmation() {
    let (db, project, node, revision) = fixture();
    let first = outline_chapter_create_impl(&db, &project, &node, revision, None).unwrap();
    manuscript::novel_chapter_delete_impl(&db, &first.chapter.id).unwrap();
    assert!(matches!(
        outline_chapter_create_impl(&db, &project, &node, revision, None),
        Err(AppError::Conflict(_))
    ));
    assert!(manuscript::novel_chapter_list_impl(&db, &project)
        .unwrap()
        .is_empty());
    let fresh = db
        .with_read(|conn| outline_revision_in_conn(conn, &project))
        .unwrap();
    let second = outline_chapter_create_impl(&db, &project, &node, fresh, None).unwrap();
    assert!(second.created);
    assert_ne!(first.chapter.id, second.chapter.id);
}

#[test]
fn outline_chapter_create_bound_foreign_target_is_not_returned() {
    let (db, own, node, revision) = fixture();
    let foreign = project(&db, "novel");
    let foreign_chapter = chapter(&db, &foreign, None, 0);
    // 遗留损坏数据可能绕过命令校验；简单章节 FK 不能保证项目一致。
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_outline_nodes SET target_chapter_id=?1 WHERE id=?2",
            params![foreign_chapter, node],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        outline_chapter_create_impl(&db, &own, &node, revision, None),
        Err(AppError::NotFound(_))
    ));
    assert!(manuscript::novel_chapter_list_impl(&db, &own)
        .unwrap()
        .is_empty());
    assert_eq!(
        manuscript::novel_chapter_list_impl(&db, &foreign)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn bound_outline_retry_uses_merge_survivor_and_refuses_legacy_retired_target() {
    use manuscript::chapter_merge::{novel_chapter_merge_preview_impl, novel_chapter_merge_apply_impl, NovelChapterMergeInput};
    let (db, project, node, revision) = fixture();
    let source = outline_chapter_create_impl(&db, &project, &node, revision, None).unwrap().chapter.id;
    let target = chapter(&db, &project, None, 5);
    manuscript::novel_chapter_save_content_impl(&db, &target, "first body".into()).unwrap();
    manuscript::novel_chapter_save_content_impl(&db, &source, "second body".into()).unwrap();
    let request = NovelChapterMergeInput { target_chapter_id: target.clone(), source_chapter_id: source.clone() };
    let preview = novel_chapter_merge_preview_impl(&db, &project, request.clone()).unwrap();
    novel_chapter_merge_apply_impl(&db, &project, request, &preview.preview_hash).unwrap();
    let replay = outline_chapter_create_impl(&db, &project, &node, revision, None).unwrap();
    assert!(!replay.created);
    assert_eq!(replay.chapter.id, target);
    // Older source data could retain this stale binding. Explicit retry must
    // neither report the retired manuscript as current nor create a duplicate.
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_outline_nodes SET target_chapter_id=?1 WHERE id=?2", params![source,node])?;
        Ok(())
    }).unwrap();
    let before = db.with_read(|conn| outline_node_detail_in_conn(conn, &project, &node)).unwrap();
    assert!(outline_chapter_create_impl(&db, &project, &node, revision, None).is_err());
    assert_eq!(db.with_read(|conn| outline_node_detail_in_conn(conn, &project, &node)).unwrap(), before);
    assert_eq!(manuscript::novel_chapter_list_impl(&db, &project).unwrap().len(), 1);
    assert_eq!(manuscript::novel_chapter_get_impl(&db, &source).unwrap().content, "second body");
}