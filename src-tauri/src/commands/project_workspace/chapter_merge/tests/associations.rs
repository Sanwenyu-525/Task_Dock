use super::*;

fn seed_current_and_historical_links(db: &Db, project: &str, input: &NovelChapterMergeInput) {
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,sort_order,created_at,updated_at)
            VALUES('target-scene',?1,?2,'目标场景',7,'t','t'),('source-scene',?1,?3,'来源场景',0,'t','t')",
            params![project,input.target_chapter_id,input.source_chapter_id])?;
        conn.execute("INSERT INTO novel_outline_nodes(id,project_id,node_kind,title,target_chapter_id,created_at,updated_at)
            VALUES('outline',?1,'chapter_ref','章纲',?2,'t','t')",params![project,input.source_chapter_id])?;
        conn.execute("INSERT INTO novel_timeline_events(id,project_id,title,created_at,updated_at)
            VALUES('event',?1,'事件','t','t')",[project])?;
        conn.execute("INSERT INTO novel_event_presentations(id,project_id,event_id,chapter_id,scene_id,created_at,updated_at)
            VALUES('scene-presentation',?1,'event',?2,'source-scene','t','t'),
                  ('chapter-presentation',?1,'event',?2,NULL,'t','t')",params![project,input.source_chapter_id])?;
        conn.execute("INSERT INTO novel_review_rounds(id,project_id,round_no,name,scope_kind,scope_chapter_id,created_at,updated_at)
            VALUES('round',?1,1,'旧审校','chapter',?2,'t','t')",params![project,input.source_chapter_id])?;
        conn.execute("INSERT INTO novel_review_issues(id,project_id,round_id,title,chapter_id,scene_id,evidence,created_at,updated_at)
            VALUES('issue',?1,'round','旧问题',?2,'source-scene','旧证据','t','t')",params![project,input.source_chapter_id])?;
        conn.execute("INSERT INTO novel_exports(id,project_id,project_name,relative_path,file_name,format,encoding,content_sha256,byte_count,word_count,chapter_count,created_by,created_at)
            VALUES('export',?1,'旧书名','novel-exports/test.txt','test.txt','txt','utf-8','old',1,1,1,'author','t')",[project])?;
        conn.execute("INSERT INTO novel_export_chapters(export_id,project_id,position,chapter_id,chapter_title,volume_title,revision_id,revision_no,content_sha256,word_count,char_count)
            VALUES('export',?1,0,?2,'旧章名','未分卷','old-revision',1,'old',1,1)",params![project,input.source_chapter_id])?;
        Ok(())
    }).unwrap();
    seed_provenance(db, project, input);
}

#[test]
fn migrates_current_scenes_outline_and_presentations_but_keeps_historical_evidence_ids() {
    let (db, project, input) = fixture("目标", "来源");
    seed_current_and_historical_links(&db, &project, &input);
    let preview = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    assert_eq!(
        (
            preview.impact.scenes,
            preview.impact.outline_nodes,
            preview.impact.review_issues,
            preview.impact.historical_exports,
            preview.impact.source_files
        ),
        (1, 1, 1, 1, 2)
    );
    apply(&db, &project, &input);
    db.with_read(|conn| {
        let scene: (String, i64) = conn.query_row(
            "SELECT chapter_id,sort_order FROM novel_scene_plans WHERE id='source-scene'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        assert_eq!(scene, (input.target_chapter_id.clone(), 8));
        let outline: String = conn.query_row(
            "SELECT target_chapter_id FROM novel_outline_nodes WHERE id='outline'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(outline, input.target_chapter_id);
        let migrated: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_event_presentations WHERE chapter_id=?1",
            [&input.target_chapter_id],
            |r| r.get(0),
        )?;
        assert_eq!(migrated, 2);
        let history: (String, String, String) = conn.query_row(
            "SELECT chapter_id,scene_id,evidence FROM novel_review_issues WHERE id='issue'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        assert_eq!(
            history,
            (
                input.source_chapter_id.clone(),
                "source-scene".into(),
                "旧证据".into()
            )
        );
        let scope: String = conn.query_row(
            "SELECT scope_chapter_id FROM novel_review_rounds WHERE id='round'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(scope, input.source_chapter_id);
        let exported: (String, String) = conn.query_row(
            "SELECT chapter_id,content_sha256 FROM novel_export_chapters WHERE export_id='export'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        assert_eq!(exported, (input.source_chapter_id.clone(), "old".into()));
        Ok(())
    })
    .unwrap();
}

#[test]
fn late_failure_rolls_back_body_snapshots_planning_revisions_and_source_sync() {
    let (db, project, input) = fixture("目标", "来源");
    seed_current_and_historical_links(&db, &project, &input);
    let target_before = novel_chapter_get_impl(&db, &input.target_chapter_id).unwrap();
    let version_before = version(&db, &input.target_chapter_id);
    let preview = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER fail_merge_ledger BEFORE INSERT ON novel_chapter_merges
            BEGIN SELECT RAISE(ABORT,'合章回滚验证'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(
        novel_chapter_merge_apply_impl(&db, &project, input.clone(), &preview.preview_hash)
            .is_err()
    );
    assert_eq!(
        json!(novel_chapter_get_impl(&db, &input.target_chapter_id).unwrap()),
        json!(target_before)
    );
    assert_eq!(version(&db, &input.target_chapter_id), version_before);
    assert_eq!(count(&db, "novel_manuscript_revisions"), 0);
    assert_eq!(count(&db, "novel_chapter_merges"), 0);
    db.with_read(|conn| {
        let scene:String = conn.query_row("SELECT chapter_id FROM novel_scene_plans WHERE id='source-scene'",[],|r|r.get(0))?;
        assert_eq!(scene,input.source_chapter_id);
        let active:i64 = conn.query_row("SELECT COUNT(*) FROM novel_chapter_source_provenance WHERE sync_enabled=1 AND sync_block_reason=''",[],|r|r.get(0))?;
        assert_eq!(active,2);
        Ok(())
    }).unwrap();
}

#[test]
fn duplicate_chapter_level_event_presentations_fail_before_any_mutation() {
    let (db, project, input) = fixture("目标", "来源");
    seed_current_and_historical_links(&db, &project, &input);
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_event_presentations(id,project_id,event_id,chapter_id,created_at,updated_at)
            VALUES('duplicate',?1,'event',?2,'t','t')",params![project,input.target_chapter_id])?;Ok(())
    }).unwrap();
    assert!(novel_chapter_merge_preview_impl(&db, &project, input).is_err());
    assert_eq!(count(&db, "novel_chapter_merges"), 0);
    assert_eq!(count(&db, "novel_manuscript_revisions"), 0);
}
