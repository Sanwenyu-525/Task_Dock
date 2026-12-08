use super::*;

fn seed(db: &Db, project: &str, input: &NovelChapterMergeInput) {
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at)
            VALUES('character',?1,'人物甲','t','t')",[project])?;
        conn.execute("INSERT INTO novel_entity_refs(id,project_id,entity_type,entity_id,chapter_id,note,created_at)
            VALUES('entity-ref',?1,'character','character',?2,'原备注','t')",params![project,input.source_chapter_id])?;
        conn.execute("INSERT INTO novel_story_threads(id,project_id,thread_kind,title,created_at,updated_at)
            VALUES('thread',?1,'foreshadow','门后的伏笔','t','t')",[project])?;
        conn.execute("INSERT INTO novel_story_thread_links(id,project_id,thread_id,role,target_type,target_id,note,created_at)
            VALUES('thread-link',?1,'thread','setup','chapter',?2,'原关联','t')",params![project,input.source_chapter_id])?;
        conn.execute("INSERT INTO novel_story_thread_status_history(id,project_id,thread_id,from_status,to_status,reason,chapter_id,changed_at)
            VALUES('thread-history',?1,'thread','planned','planted','原状态证据',?2,'t')",params![project,input.source_chapter_id])?;
        conn.execute("INSERT INTO novel_character_arcs(id,project_id,character_id,title,created_at,updated_at)
            VALUES('arc',?1,'character','人物弧光','t','t')",[project])?;
        conn.execute("INSERT INTO novel_character_arc_nodes(id,project_id,arc_id,title,chapter_id,created_at,updated_at)
            VALUES('arc-node',?1,'arc','无场景的规划',?2,'t','t')",params![project,input.source_chapter_id])?;
        Ok(())
    }).unwrap();
}

#[test]
fn current_links_keep_ids_and_notes_follow_target_and_leave_thread_history_in_source() {
    let (db, project, input) = fixture("目标", "来源");
    seed(&db, &project, &input);
    let preview = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    assert_eq!(
        (preview.impact.entity_refs, preview.impact.thread_links),
        (1, 1)
    );
    apply(&db, &project, &input);
    db.with_read(|conn| {
        let refs: (String, String, String) = conn.query_row(
            "SELECT id,chapter_id,note FROM novel_entity_refs",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        assert_eq!(
            refs,
            (
                "entity-ref".into(),
                input.target_chapter_id.clone(),
                "原备注".into()
            )
        );
        let link: (String, String, String) = conn.query_row(
            "SELECT id,target_id,note FROM novel_story_thread_links",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        assert_eq!(
            link,
            (
                "thread-link".into(),
                input.target_chapter_id.clone(),
                "原关联".into()
            )
        );
        let history: String = conn.query_row(
            "SELECT chapter_id FROM novel_story_thread_status_history",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(history, input.source_chapter_id);
        let node: String = conn.query_row(
            "SELECT chapter_id FROM novel_character_arc_nodes",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(node, input.target_chapter_id);
        assert_eq!(
            crate::commands::novel_workspace::entity_refs_revision_in_conn(conn, &project)?,
            1
        );
        assert!(
            revision::read_revision_snapshot(conn, "novel.story_thread", "thread", "t")?.revision
                > 0
        );
        assert!(
            revision::read_revision_snapshot(conn, "novel.character_arc_node", "arc-node", "t")?
                .revision
                > 0
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn duplicate_current_links_report_which_object_needs_author_cleanup() {
    for duplicate_entity in [true, false] {
        let (db, project, input) = fixture("目标", "来源");
        seed(&db, &project, &input);
        db.with_transaction(|conn| {
            if duplicate_entity {
                conn.execute("INSERT INTO novel_entity_refs(id,project_id,entity_type,entity_id,chapter_id,created_at)
                    VALUES('duplicate',?1,'character','character',?2,'t')",params![project,input.target_chapter_id])?;
            } else {
                conn.execute("INSERT INTO novel_story_thread_links(id,project_id,thread_id,role,target_type,target_id,created_at)
                    VALUES('duplicate',?1,'thread','setup','chapter',?2,'t')",params![project,input.target_chapter_id])?;
            }
            Ok(())
        }).unwrap();
        let error = novel_chapter_merge_preview_impl(&db, &project, input)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains(if duplicate_entity {
                "人物甲"
            } else {
                "门后的伏笔"
            }),
            "{error}"
        );
        assert_eq!(count(&db, "novel_manuscript_revisions"), 0);
    }
}

#[test]
fn chained_merges_expose_all_original_manuscripts_from_final_target() {
    let (db, project, input) = fixture("B", "A");
    apply(&db, &project, &input);
    let c = novel_chapter_save_impl(&db, None, project.clone(), None, "C".into(), None).unwrap();
    novel_chapter_save_content_impl(&db, &c.id, "C".into()).unwrap();
    apply(
        &db,
        &project,
        &NovelChapterMergeInput {
            target_chapter_id: c.id.clone(),
            source_chapter_id: input.target_chapter_id.clone(),
        },
    );
    let history = novel_chapter_merge_list_impl(&db, &project, &c.id).unwrap();
    assert_eq!(history.len(), 2);
    let a = history
        .iter()
        .find(|r| r.source_chapter_id == input.source_chapter_id)
        .unwrap();
    assert_eq!(
        manuscript::revision_get_impl(&db, &project, &a.source_before_revision_id)
            .unwrap()
            .content,
        "A"
    );
    let b = history
        .iter()
        .find(|r| r.source_chapter_id == input.target_chapter_id)
        .unwrap();
    assert_eq!(
        manuscript::revision_get_impl(&db, &project, &b.source_before_revision_id)
            .unwrap()
            .content,
        "B\n\nA"
    );
    assert_eq!(
        novel_chapter_get_impl(&db, &c.id).unwrap().content,
        "C\n\nB\n\nA"
    );
}
