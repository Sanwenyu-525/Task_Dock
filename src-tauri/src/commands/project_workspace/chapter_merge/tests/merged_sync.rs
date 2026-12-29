use super::*;
use crate::mobile_sync::sync::{apply_push, local_day, pull, pull_with_entities, SyncOp};

fn latest(db: &Db) -> i64 {
    db.with_read(|conn| {
        Ok(
            conn.query_row("SELECT COALESCE(MAX(seq),0) FROM sync_changes", [], |r| {
                r.get(0)
            })?,
        )
    })
    .unwrap()
}

#[test]
fn merged_source_is_a_tombstone_for_incremental_full_and_split_pulls() {
    let (db, project, input) = fixture("  前章😀\r\n", "\n\t后章　 \n");
    let source = &input.source_chapter_id;
    let target = &input.target_chapter_id;
    let capabilities = vec!["novel_chapter".to_string()];
    let before = pull_with_entities(&db, 0, 500, None, &capabilities).unwrap();
    let source_seq = before.changes.iter().find(|c| &c.id == source).unwrap().rev;
    let cursor = latest(&db);
    apply(&db, &project, &input);

    let delta = pull_with_entities(&db, cursor, 500, None, &capabilities).unwrap();
    let current = delta.changes.iter().find(|c| &c.id == target).unwrap();
    assert_eq!(current.fields["content"], "  前章😀\r\n\n\n\n\t后章　 \n");
    let retired = delta.changes.iter().find(|c| &c.id == source).unwrap();
    assert!(retired.rev > current.rev && current.rev > cursor);
    assert_eq!(delta.cursor, latest(&db).to_string());
    let full = pull_with_entities(&db, 0, 500, None, &capabilities).unwrap();
    let old_page = pull_with_entities(&db, source_seq - 1, 1, None, &capabilities).unwrap();
    assert_eq!(old_page.cursor, source_seq.to_string());
    for page in [&delta, &full, &old_page] {
        let matching = page
            .changes
            .iter()
            .filter(|c| &c.id == source)
            .collect::<Vec<_>>();
        assert_eq!(matching.len(), 1);
        let item = matching[0];
        assert_eq!(item.entity, "novel_chapter");
        assert!(item.deleted);
        assert_eq!(item.fields, json!({}));
        assert_eq!(item.updated_at, 0);
    }
    assert_eq!(
        novel_chapter_get_impl(&db, source).unwrap().content,
        "\n\t后章　 \n"
    );
    assert_eq!(count(&db, "novel_manuscript_revisions"), 3);
    let legacy = pull(&db, cursor, 500).unwrap();
    assert!(legacy
        .changes
        .iter()
        .all(|c| !c.entity.starts_with("novel_")));
    assert_eq!(legacy.cursor, delta.cursor);
}

#[test]
fn failure_to_record_retirement_rolls_back_merge_and_snapshots() {
    let (db, project, input) = fixture("目标", "来源");
    let cursor = latest(&db);
    let version_before = version(&db, &input.target_chapter_id);
    let preview = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER fail_retirement BEFORE INSERT ON sync_changes
        WHEN NEW.entity='novel_chapter' AND NEW.deleted=1
        BEGIN SELECT RAISE(ABORT,'fixture: reject tombstone'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(
        novel_chapter_merge_apply_impl(&db, &project, input.clone(), &preview.preview_hash)
            .is_err()
    );
    assert_eq!(
        novel_chapter_get_impl(&db, &input.target_chapter_id)
            .unwrap()
            .content,
        "目标"
    );
    assert_eq!(
        novel_chapter_get_impl(&db, &input.source_chapter_id)
            .unwrap()
            .content,
        "来源"
    );
    assert_eq!(latest(&db), cursor);
    assert_eq!(version(&db, &input.target_chapter_id), version_before);
    assert_eq!(count(&db, "novel_chapter_merges"), 0);
    assert_eq!(count(&db, "novel_manuscript_revisions"), 0);
}

#[test]
fn legacy_client_skips_novel_deletes_without_skipping_task_deletes() {
    let (db, _, _) = fixture("前章", "后章");
    let cursor = latest(&db);
    db.with_transaction(|conn| {
        for entity in [
            "novel_chapter",
            "novel_project",
            "novel_volume",
            "novel_companion",
            "task",
        ] {
            conn.execute(
                "INSERT INTO sync_changes(entity,id,deleted,changed_at) VALUES(?1,'fixture',1,'t')",
                [entity],
            )?;
        }
        Ok(())
    })
    .unwrap();
    for page in [
        pull(&db, cursor, 500).unwrap(),
        pull_with_entities(&db, cursor, 500, None, &["unknown".into()]).unwrap(),
    ] {
        assert_eq!(page.changes.len(), 1);
        assert_eq!(page.changes[0].entity, "task");
        assert!(page.changes[0].deleted);
        assert_eq!(page.cursor, latest(&db).to_string());
    }
}

#[test]
fn same_payload_replays_but_premerge_unsent_operations_conflict_by_original_id() {
    let (db, project, input) = fixture("前章", "后章");
    let source = &input.source_chapter_id;
    let day = local_day();
    let mobile_ops = |prefix: &str, stamp: i64| -> Vec<SyncOp> {
        serde_json::from_value(json!([
          {"op_id":format!("{prefix}-draft"),"entity":"novel_draft","id":format!("{project}:{source}"),
           "patch":{"projectId":project,"chapterId":source,"title":"来源章",
                    "content":format!("  未改写 {stamp}\n"),"draftSavedAt":stamp,"sentAt":stamp}},
          {"op_id":format!("{prefix}-position"),"entity":"novel_progress","id":project,
           "patch":{"projectId":project,"chapterId":source,"chapterTitle":"来源章",
                    "paragraphIndex":2,"mode":"read","percent":40,"day":day,"todayWords":123,"updatedAt":stamp}}
        ])).unwrap()
    };
    let known = mobile_ops("accepted", 1000);
    let unseen = mobile_ops("offline", 500);
    let committed = apply_push(&db, "fixture", &known).unwrap();
    assert_eq!(committed.ack.len(), 2);
    apply(&db, &project, &input);
    let before = count(&db, "sync_ops");
    let batch = [known.clone(), unseen].concat();
    let result = apply_push(&db, "fixture", &batch).unwrap();
    assert_eq!(result.ack, committed.ack);
    assert_eq!(result.conflicts.len(), 2);
    for id in ["offline-draft", "offline-position"] {
        let c = result.conflicts.iter().find(|c| c.op_id == id).unwrap();
        assert_eq!(c.reason, "record_missing");
        assert!(c.server_record.is_none());
    }
    let mut changed = known[0].clone();
    changed.patch.insert("content".into(), json!("改过的正文"));
    let response = apply_push(&db, "fixture", &[changed]).unwrap();
    assert!(response.ack.is_empty());
    assert_eq!(response.conflicts[0].reason, "invalid_patch");
    assert_eq!(count(&db, "sync_ops"), before);
    assert_eq!(count(&db, "novel_draft_inbox"), 1);
    let old = crate::commands::novel_draft_inbox::detail_impl(&db, "accepted-draft").unwrap();
    assert_eq!(old.item.status, "pending");
    assert_eq!(old.content, "  未改写 1000\n");
    assert_eq!(novel_chapter_get_impl(&db, source).unwrap().content, "后章");
    assert_eq!(count(&db, "novel_manuscript_revisions"), 3);
}
