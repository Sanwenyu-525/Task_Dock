use super::*;
use serde_json::json;

mod associations;
mod current_links;
mod mobile_receipts;
mod protection;

fn fixture(target_body: &str, source_body: &str) -> (Db, String, NovelChapterMergeInput) {
    let db = Db::open_in_memory().unwrap();
    let project = workspace_project_save_impl(
        &db,
        None,
        "合章测试".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let target =
        novel_chapter_save_impl(&db, None, project.clone(), None, "保留章".into(), Some(0))
            .unwrap()
            .id;
    let source =
        novel_chapter_save_impl(&db, None, project.clone(), None, "来源章".into(), Some(1))
            .unwrap()
            .id;
    novel_chapter_save_content_impl(&db, &target, target_body.into()).unwrap();
    novel_chapter_save_content_impl(&db, &source, source_body.into()).unwrap();
    (
        db,
        project,
        NovelChapterMergeInput {
            target_chapter_id: target,
            source_chapter_id: source,
        },
    )
}

fn apply(db: &Db, project: &str, input: &NovelChapterMergeInput) -> NovelChapterMergeResult {
    let preview = novel_chapter_merge_preview_impl(db, project, input.clone()).unwrap();
    novel_chapter_merge_apply_impl(db, project, input.clone(), &preview.preview_hash).unwrap()
}

fn version(db: &Db, chapter: &str) -> i64 {
    db.with_read(|conn| {
        let row = read_chapter(conn, chapter)?;
        manuscript::chapter_version(conn, chapter, &row.summary.updated_at)
    })
    .unwrap()
}

fn count(db: &Db, table: &str) -> i64 {
    db.with_read(|conn| {
        Ok(conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?)
    })
    .unwrap()
}

fn seed_provenance(db: &Db, project: &str, input: &NovelChapterMergeInput) {
    db.with_transaction(|conn| {
        for (id, chapter) in [
            ("pt", &input.target_chapter_id),
            ("ps", &input.source_chapter_id),
        ] {
            conn.execute(
                "INSERT INTO novel_chapter_source_provenance
                (id,project_id,chapter_id,relative_path,section_key,last_imported_source_hash,
                 last_synced_chapter_hash,imported_at,created_at,updated_at)
                VALUES(?1,?2,?3,?1,'body','original','original','t','t','t')",
                params![id, project, chapter],
            )?;
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn merges_exact_body_and_preserves_source_identity_versions_and_writing_totals() {
    let (db, project, input) = fixture("  目标😀\n", "\n来源  ");
    seed_provenance(&db, &project, &input);
    let source_before = novel_chapter_get_impl(&db, &input.source_chapter_id).unwrap();
    let source_version = version(&db, &input.source_chapter_id);
    let target_version = version(&db, &input.target_chapter_id);
    let activity_before = count(&db, "novel_writing_activity_events");
    let result = apply(&db, &project, &input);
    assert_eq!(result.target_chapter_id, input.target_chapter_id);
    assert_eq!(
        novel_chapter_get_impl(&db, &input.target_chapter_id)
            .unwrap()
            .content,
        "  目标😀\n\n\n\n来源  "
    );
    assert_eq!(
        json!(novel_chapter_get_impl(&db, &input.source_chapter_id).unwrap()),
        json!(source_before)
    );
    assert_eq!(version(&db, &input.source_chapter_id), source_version);
    assert_eq!(version(&db, &input.target_chapter_id), target_version + 1);
    assert_eq!(count(&db, "novel_writing_activity_events"), activity_before);
    let records = novel_chapter_merge_list_impl(&db, &project, &input.target_chapter_id).unwrap();
    assert_eq!(records.len(), 1);
    let record = &records[0];
    assert_eq!(record.id, result.merge_id);
    assert_eq!(record.separator, "\n\n");
    assert_eq!(record.join_offset_scalar, 8);
    assert_eq!(record.join_offset_utf16, 9);
    let source_snapshot =
        manuscript::revision_get_impl(&db, &project, &record.source_before_revision_id).unwrap();
    assert_eq!(source_snapshot.content, source_before.content);
    db.with_read(|conn| {
        let active: Vec<String> = conn
            .prepare("SELECT id FROM novel_active_chapters WHERE project_id=?1")?
            .query_map([&project], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        assert_eq!(active, vec![input.target_chapter_id.clone()]);
        let disabled: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_chapter_source_provenance
            WHERE project_id=?1 AND sync_enabled=0 AND sync_block_reason='chapter_merge'",
            [&project],
            |r| r.get(0),
        )?;
        assert_eq!(disabled, 2);
        Ok(())
    })
    .unwrap();
}

#[test]
fn empty_bodies_never_add_a_separator_and_can_be_preserved_as_snapshots() {
    for (target, source, expected) in [("", "", ""), ("", "来源", "来源"), ("目标", "", "目标")]
    {
        let (db, project, input) = fixture(target, source);
        let preview = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
        assert_eq!(preview.separator, "");
        apply(&db, &project, &input);
        assert_eq!(
            novel_chapter_get_impl(&db, &input.target_chapter_id)
                .unwrap()
                .content,
            expected
        );
        assert_eq!(
            novel_chapter_get_impl(&db, &input.source_chapter_id)
                .unwrap()
                .content,
            source
        );
    }
}

#[test]
fn stale_body_or_association_preview_cannot_apply_and_retired_chapters_cannot_remerge() {
    let (db, project, input) = fixture("目标", "来源");
    let preview = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    novel_chapter_save_content_impl(&db, &input.source_chapter_id, "新来源".into()).unwrap();
    assert!(matches!(
        novel_chapter_merge_apply_impl(&db, &project, input.clone(), &preview.preview_hash),
        Err(AppError::Conflict(_))
    ));
    let preview = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_outline_nodes(id,project_id,node_kind,title,target_chapter_id,created_at,updated_at)
            VALUES('outline',?1,'chapter_ref','新章纲',?2,'t','t')",params![project,input.source_chapter_id])?;
        Ok(())
    }).unwrap();
    assert!(matches!(
        novel_chapter_merge_apply_impl(&db, &project, input.clone(), &preview.preview_hash),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(count(&db, "novel_manuscript_revisions"), 0);
    apply(&db, &project, &input);
    assert!(novel_chapter_merge_preview_impl(&db, &project, input.clone()).is_err());
    assert_eq!(count(&db, "novel_chapter_merges"), 1);
}

#[test]
fn validates_scope_archived_projects_and_combined_body_limit() {
    let (db, project, input) = fixture("目标", "来源");
    assert!(novel_chapter_merge_preview_impl(
        &db,
        &project,
        NovelChapterMergeInput {
            source_chapter_id: input.target_chapter_id.clone(),
            ..input.clone()
        }
    )
    .is_err());
    assert!(novel_chapter_merge_preview_impl(&db, "missing", input.clone()).is_err());
    novel_chapter_save_content_impl(
        &db,
        &input.target_chapter_id,
        "a".repeat(MAX_CHAPTER_CONTENT_BYTES),
    )
    .unwrap();
    assert!(novel_chapter_merge_preview_impl(&db, &project, input.clone()).is_err());
    novel_chapter_save_content_impl(&db, &input.target_chapter_id, "目标".into()).unwrap();
    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    assert!(novel_chapter_merge_preview_impl(&db, &project, input).is_err());
}

mod merged_sync;
