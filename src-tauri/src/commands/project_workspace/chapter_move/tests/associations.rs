use super::*;

fn seed_links(db: &Db, project: &str, chapter: &str, a: &str, b: &str) {
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_outline_nodes(id,project_id,node_kind,title,target_chapter_id,created_at,updated_at)
            VALUES('outline',?1,'chapter_ref','章纲',?2,'t','t')", params![project,chapter])?;
        conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at)
            VALUES('scene',?1,?2,'场景','t','t')", params![project,chapter])?;
        for (id, volume, number) in [("ra",a,1),("rb",b,2)] {
            conn.execute("INSERT INTO novel_review_rounds(id,project_id,round_no,name,scope_kind,scope_volume_id,created_at,updated_at)
                VALUES(?1,?2,?3,?1,'volume',?4,'t','t')", params![id,project,number,volume])?;
            conn.execute("INSERT INTO novel_review_issues(id,project_id,round_id,title,chapter_id,scene_id,evidence,created_at,updated_at)
                VALUES(?1,?2,?3,'历史问题',?4,'scene','作者证据','t','t')", params![format!("i{id}"),project,id,chapter])?;
        }
        conn.execute("INSERT INTO novel_review_issue_history(id,project_id,issue_id,from_status,to_status,reason,changed_at)
            VALUES('history',?1,'ira','accepted','open','复查原问题','t')", [project])?;
        conn.execute("INSERT INTO novel_exports(id,project_id,project_name,relative_path,file_name,format,encoding,content_sha256,byte_count,word_count,chapter_count,created_by,created_at)
            VALUES('export',?1,'旧书名','novel-exports/test.txt','test.txt','txt','utf-8','historical',1,1,1,'author','t')", [project])?;
        conn.execute("INSERT INTO novel_export_chapters(export_id,project_id,position,chapter_id,chapter_title,volume_id,volume_title,revision_id,revision_no,content_sha256,word_count,char_count)
            VALUES('export',?1,0,?2,'旧章名',?3,'旧卷名','old-revision',1,'old-hash',1,1)", params![project,chapter,a])?;
        Ok(())
    }).unwrap();
    review::revision_create_impl(
        db,
        project,
        chapter,
        review::NovelManuscriptRevisionDraft {
            source: "manual".into(),
            note: "移动前".into(),
        },
    )
    .unwrap();
}

#[test]
fn cross_volume_preserves_associations_history_revisions_and_immutable_exports() {
    let (db, project, a, b) = fixture();
    let moving = chapter(&db, &project, Some(&a), "稳定章", 0);
    seed_links(&db, &project, &moving, &a, &b);
    let before = review::review_snapshot_impl(&db, &project).unwrap();
    let original_revisions = review::revision_list_impl(&db, &project, &moving).unwrap();
    let request = input(&moving, Some(&b), NovelChapterMovePlacement::Start {});
    let preview = novel_chapter_move_preview_impl(&db, &project, request.clone()).unwrap();
    assert_eq!(
        (
            preview.impact.outline_nodes,
            preview.impact.scenes,
            preview.impact.historical_exports
        ),
        (1, 1, 1)
    );
    assert_eq!(
        (
            preview.impact.review_issues_leaving_scope,
            preview.impact.review_issues_returning_to_scope
        ),
        (1, 1)
    );
    novel_chapter_move_apply_impl(&db, &project, request, &preview.preview_hash).unwrap();
    let after = review::review_snapshot_impl(&db, &project).unwrap();
    assert_eq!(json!(before.history), json!(after.history));
    for old in &before.issues {
        let new = after.issues.iter().find(|row| row.id == old.id).unwrap();
        assert_eq!(
            (&new.chapter_id, &new.scene_id, &new.evidence, &new.status),
            (&old.chapter_id, &old.scene_id, &old.evidence, &old.status)
        );
        assert_eq!(new.revision, old.revision + 1);
        assert_eq!(
            new.location_state,
            if new.round_id == "ra" {
                "stale"
            } else {
                "chapter"
            }
        );
    }
    for old in before.rounds {
        let new = after.rounds.iter().find(|row| row.id == old.id).unwrap();
        assert_eq!(new.revision, old.revision + 1);
        assert_eq!(new.scope_volume_id, old.scope_volume_id);
    }
    assert_eq!(
        json!(original_revisions.revisions),
        json!(
            review::revision_list_impl(&db, &project, &moving)
                .unwrap()
                .revisions
        )
    );
    db.with_read(|conn| {
        let scene: String = conn.query_row("SELECT chapter_id FROM novel_scene_plans WHERE id='scene'", [], |r| r.get(0))?;
        let outline: String = conn.query_row("SELECT target_chapter_id FROM novel_outline_nodes WHERE id='outline'", [], |r| r.get(0))?;
        let exported: (String,String,String,String) = conn.query_row("SELECT chapter_id,volume_id,chapter_title,content_sha256 FROM novel_export_chapters WHERE export_id='export'", [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
        assert_eq!(scene, moving);
        assert_eq!(outline, moving);
        assert_eq!(exported, (moving.clone(),a.clone(),"旧章名".into(),"old-hash".into()));
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get::<_,i64>(0))?, 0);
        Ok(())
    }).unwrap();
}

#[test]
fn review_callback_failure_rolls_back_both_directory_and_all_versions() {
    let (db, project, a, b) = fixture();
    let moving = chapter(&db, &project, Some(&a), "回滚章", 0);
    seed_links(&db, &project, &moving, &a, &b);
    let before = novel_chapter_get_impl(&db, &moving).unwrap();
    let old_version = version(&db, "novel.chapter", &moving, &before.summary.updated_at);
    let review_before = review::review_snapshot_impl(&db, &project).unwrap();
    let request = input(&moving, Some(&b), NovelChapterMovePlacement::End {});
    let preview = novel_chapter_move_preview_impl(&db, &project, request.clone()).unwrap();
    db.with_transaction(|conn| {
        conn.execute_batch("CREATE TEMP TRIGGER fail_move_review BEFORE INSERT ON agent_resource_revisions
            WHEN NEW.resource_kind='novel.review_issue' BEGIN SELECT RAISE(ABORT,'review rejected'); END;")?;
        Ok(())
    }).unwrap();
    assert!(novel_chapter_move_apply_impl(&db, &project, request, &preview.preview_hash).is_err());
    assert_eq!(
        json!(novel_chapter_get_impl(&db, &moving).unwrap()),
        json!(before)
    );
    assert_eq!(
        version(&db, "novel.chapter", &moving, &before.summary.updated_at),
        old_version
    );
    assert_eq!(
        json!(review::review_snapshot_impl(&db, &project).unwrap()),
        json!(review_before)
    );
}
