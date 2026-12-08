use super::*;
use crate::commands::novel_revisions as review;

fn seed_export(db: &Db, project: &str, chapter: &str, volume: &str, export: &str) {
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_exports(id,project_id,project_name,relative_path,file_name,format,encoding,content_sha256,byte_count,word_count,chapter_count,created_by,created_at)
            VALUES(?1,?2,'原书名',?3,?4,'txt','utf-8','old-export-hash',1,1,1,'author','old-time')", params![export,project,format!("novel-exports/{export}.txt"),format!("{export}.txt")])?;
        conn.execute("INSERT INTO novel_export_chapters(export_id,project_id,position,chapter_id,chapter_title,volume_id,volume_title,revision_id,revision_no,content_sha256,word_count,char_count)
            VALUES(?1,?2,0,?3,'原章名',?4,'原卷名','original-revision',1,'original-body-hash',1,1)", params![export,project,chapter,volume])?;
        Ok(())
    }).unwrap();
}

#[test]
fn sorting_keeps_immutable_exports_revisions_and_stable_references() {
    let (db, project, v) = fixture();
    let chapter_id = chapter(&db, &project, Some(&v[0]), "稳定章节");
    seed_export(&db, &project, &chapter_id, &v[0], "history-one");
    seed_export(&db, &project, &chapter_id, &v[0], "history-two");
    review::revision_create_impl(
        &db,
        &project,
        &chapter_id,
        review::NovelManuscriptRevisionDraft {
            source: "manual".into(),
            note: "排序前".into(),
        },
    )
    .unwrap();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_outline_nodes(id,project_id,node_kind,title,target_chapter_id,created_at,updated_at)
            VALUES('outline',?1,'chapter_ref','章纲',?2,'t','t')", params![project,chapter_id])?;
        conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at)
            VALUES('scene',?1,?2,'场景','t','t')", params![project,chapter_id])?;
        conn.execute("INSERT INTO novel_review_rounds(id,project_id,round_no,name,scope_kind,scope_volume_id,created_at,updated_at)
            VALUES('round',?1,1,'原卷审校','volume',?2,'t','t')", params![project,v[0]])?;
        conn.execute("INSERT INTO novel_review_issues(id,project_id,round_id,title,chapter_id,scene_id,evidence,created_at,updated_at)
            VALUES('issue',?1,'round','原问题',?2,'scene','作者证据','t','t')", params![project,chapter_id])?;
        Ok(())
    }).unwrap();
    let history_before = json!({
        "exports": rows(&db, "SELECT * FROM novel_exports ORDER BY id"),
        "exportChapters": rows(&db, "SELECT * FROM novel_export_chapters ORDER BY export_id,position"),
        "revisions": rows(&db, "SELECT * FROM novel_manuscript_revisions ORDER BY id"),
        "outline": rows(&db, "SELECT * FROM novel_outline_nodes ORDER BY id"),
        "scenes": rows(&db, "SELECT * FROM novel_scene_plans ORDER BY id"),
        "review": review::review_snapshot_impl(&db, &project).unwrap(),
    });
    let request = input(&v[0], &v[2], NovelVolumeReorderPlacement::After);
    let preview = novel_volume_reorder_preview_impl(&db, &project, request.clone()).unwrap();
    assert_eq!(preview.historical_exports, 2);
    novel_volume_reorder_apply_impl(&db, &project, request, &preview.preview_hash).unwrap();
    assert_eq!(
        history_before,
        json!({
            "exports": rows(&db, "SELECT * FROM novel_exports ORDER BY id"),
            "exportChapters": rows(&db, "SELECT * FROM novel_export_chapters ORDER BY export_id,position"),
            "revisions": rows(&db, "SELECT * FROM novel_manuscript_revisions ORDER BY id"),
            "outline": rows(&db, "SELECT * FROM novel_outline_nodes ORDER BY id"),
            "scenes": rows(&db, "SELECT * FROM novel_scene_plans ORDER BY id"),
            "review": review::review_snapshot_impl(&db, &project).unwrap(),
        })
    );
    assert_eq!(
        rows(&db, "SELECT COUNT(*) FROM pragma_foreign_key_check"),
        json!([[0]])
    );
}

#[test]
fn newly_created_historical_delivery_invalidates_preview_and_count_is_project_scoped() {
    let (db, project, v) = fixture();
    let chapter_id = chapter(&db, &project, Some(&v[0]), "本书章");
    let other =
        workspace_project_save_impl(&db, None, "另一书".into(), "novel".into(), None, None, None)
            .unwrap()
            .id;
    let foreign = chapter(&db, &other, None, "外章");
    // 导出清单中的卷 ID 是历史弱引用，保留原目录信息而不要求当前卷存在。
    seed_export(&db, &other, &foreign, "old-volume", "foreign-export");
    let request = input(&v[0], &v[2], NovelVolumeReorderPlacement::After);
    let preview = novel_volume_reorder_preview_impl(&db, &project, request.clone()).unwrap();
    assert_eq!(preview.historical_exports, 0);
    seed_export(&db, &project, &chapter_id, &v[0], "new-export");
    let before_apply = state(&db);
    assert!(matches!(
        novel_volume_reorder_apply_impl(&db, &project, request.clone(), &preview.preview_hash),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(state(&db), before_apply);
    assert_eq!(
        novel_volume_reorder_preview_impl(&db, &project, request)
            .unwrap()
            .historical_exports,
        1
    );
}
