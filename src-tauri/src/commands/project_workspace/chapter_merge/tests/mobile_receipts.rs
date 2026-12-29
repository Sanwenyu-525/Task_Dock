//! A merged source remains readable as evidence, never as a new mobile write target.
use super::*;
use crate::commands::novel_draft_inbox as inbox;
use crate::mobile_sync::sync::{apply_push, local_day, SyncOp};

fn draft(id: &str, project: &str, chapter: &str, sent: i64) -> SyncOp {
    serde_json::from_value(json!({
        "op_id": id,
        "entity": "novel_draft",
        "id": format!("{project}:{chapter}"),
        "patch": {
            "projectId": project,
            "chapterId": chapter,
            "title": "来源章",
            "content": format!("  手机草稿 {sent}\n"),
            "draftSavedAt": sent,
            "sentAt": sent
        }
    }))
    .unwrap()
}

fn progress(id: &str, project: &str, chapter: &str, day: &str, stamp: i64, words: i64) -> SyncOp {
    serde_json::from_value(json!({
        "op_id": id,
        "entity": "novel_progress",
        "id": project,
        "patch": {
            "projectId": project,
            "chapterId": chapter,
            "chapterTitle": "旧标题",
            "paragraphIndex": 2,
            "mode": "read",
            "percent": 40,
            "day": day,
            "todayWords": words,
            "updatedAt": stamp
        }
    }))
    .unwrap()
}

fn assert_ack(db: &Db, op: &SyncOp) {
    let response = apply_push(db, "phone", std::slice::from_ref(op)).unwrap();
    assert!(response.conflicts.is_empty());
    assert_eq!(response.ack, vec![op.op_id.clone()]);
}

fn assert_missing(db: &Db, op: &SyncOp) {
    let response = apply_push(db, "phone", std::slice::from_ref(op)).unwrap();
    assert!(response.ack.is_empty(), "unexpected ACK for {}", op.op_id);
    assert_eq!(response.conflicts.len(), 1);
    assert_eq!(response.conflicts[0].op_id, op.op_id);
    assert_eq!(response.conflicts[0].reason, "record_missing");
    assert!(response.conflicts[0].server_record.is_none());
    db.with_read(|conn| {
        let recorded: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_ops WHERE op_id=?1)",
            [&op.op_id],
            |r| r.get(0),
        )?;
        assert!(!recorded);
        Ok(())
    })
    .unwrap();
}

#[test]
fn retired_source_rejects_new_draft_without_replacing_accepted_snapshot() {
    let (db, project, input) = fixture("  前章😀\r\n", "\n\t后章　 \n");
    let source = &input.source_chapter_id;
    let target = &input.target_chapter_id;
    let old = draft("old", &project, source, 1000);
    assert_ack(&db, &old);
    apply(&db, &project, &input);
    let source_version = version(&db, source);
    let target_version = version(&db, target);
    let history = count(&db, "novel_manuscript_revisions");
    assert_eq!(history, 3);
    let detail = inbox::detail_impl(&db, "old").unwrap();
    assert!(matches!(
        inbox::apply_impl(&db, "old", true, detail.original_revision.as_deref()),
        Err(AppError::NotFound(_))
    ));
    let record = novel_chapter_merge_list_impl(&db, &project, target)
        .unwrap()
        .remove(0);
    let source_body = "\n\t后章　 \n";
    assert!(matches!(
        manuscript::revision_restore_impl(
            &db,
            &project,
            &record.source_before_revision_id,
            &content_sha256(source_body)
        ),
        Err(AppError::NotFound(_))
    ));
    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    assert_ack(&db, &old);
    assert_missing(&db, &draft("archived", &project, target, 2000));
    workspace_project_set_status_impl(&db, &project, "active".into()).unwrap();
    assert_ack(&db, &old);
    assert_ack(&db, &draft("normal", &project, target, 2000));
    assert_missing(&db, &draft("late", &project, source, 3000));
    assert_eq!(count(&db, "novel_draft_inbox"), 2);
    let old_detail = inbox::detail_impl(&db, "old").unwrap();
    assert_eq!(old_detail.item.status, "pending");
    assert_eq!(old_detail.content, "  手机草稿 1000\n");
    assert_eq!(
        novel_chapter_get_impl(&db, source).unwrap().content,
        source_body
    );
    assert_eq!(
        novel_chapter_get_impl(&db, target).unwrap().content,
        format!("  前章😀\r\n\n\n{source_body}")
    );
    assert_eq!(version(&db, source), source_version);
    assert_eq!(version(&db, target), target_version);
    assert_eq!(count(&db, "novel_manuscript_revisions"), history);
    assert_eq!(
        manuscript::revision_get_impl(&db, &project, &record.source_before_revision_id)
            .unwrap()
            .content,
        source_body
    );
}

#[test]
fn retired_source_progress_cannot_replace_target_position_or_inflate_daily_words() {
    let (db, project, input) = fixture("前章", "后章");
    let source = &input.source_chapter_id;
    let target = &input.target_chapter_id;
    let day = local_day();
    let old = progress("old", &project, source, &day, 1000, 123);
    assert_ack(&db, &old);
    apply(&db, &project, &input);
    assert_ack(&db, &old);
    assert_ack(&db, &progress("normal", &project, target, &day, 2000, 321));
    assert_missing(&db, &progress("late", &project, source, &day, 3000, 9999));
    db.with_read(|conn| {
        let position: (String,String,i64,String) = conn.query_row(
            "SELECT chapter_id,chapter_title,today_words,updated_at
             FROM novel_mobile_progress WHERE project_id=?1",
            [&project],
            |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
        )?;
        assert_eq!(position,(target.clone(),"保留章".into(),321,"2000".into()));
        let words: i64 = conn.query_row(
            "SELECT words FROM novel_daily_writing WHERE project_id=?1 AND day=?2 AND source='phone'",
            params![project,day],
            |r| r.get(0),
        )?;
        assert_eq!(words,321);
        Ok(())
    }).unwrap();
}


#[test]
fn retired_source_handoff_is_history_not_an_active_destination() {
    use crate::commands::novel_handoff::{handoff_get_impl, handoff_save_computer_impl, handoff_snapshot};
    let (db, project, input) = fixture("retained", "merged source");
    let source = &input.source_chapter_id;
    let target = &input.target_chapter_id;
    handoff_save_computer_impl(&db,&project,source,3,"edit",40).unwrap();
    assert_ack(&db,&progress("old-location",&project,source,&local_day(),1000,123));
    let before = handoff_get_impl(&db,&project).unwrap();
    assert_eq!(before["chapterExists"],true);
    assert_eq!(before["chapters"].as_array().unwrap().len(),2);
    apply(&db,&project,&input);
    let after = handoff_get_impl(&db,&project).unwrap();
    assert_eq!(after["chapterExists"],false);
    assert_eq!(after["chapters"].as_array().unwrap().len(),1);
    assert_eq!(after["chapters"][0]["id"],target.as_str());
    // Preserve historic last positions; never reinterpret the source paragraph
    // as an offset in the retained chapter.
    assert_eq!(after["computer"]["chapterId"],source.as_str());
    assert_eq!(after["computer"]["chapterTitle"],before["computer"]["chapterTitle"]);
    assert_eq!(after["phone"],before["phone"]);
    let snapshot = db.with_read(|conn| handoff_snapshot(conn,&project)).unwrap();
    assert_eq!(snapshot["chapters"],after["chapters"]);
    assert_eq!(snapshot["phone"],after["phone"]);
    let raw_position = after["computer"].clone();
    assert!(matches!(handoff_save_computer_impl(&db,&project,source,9,"read",90),Err(AppError::NotFound(_))));
    assert_eq!(handoff_get_impl(&db,&project).unwrap()["computer"],raw_position);
    let resumed = handoff_save_computer_impl(&db,&project,target,0,"read",0).unwrap();
    assert_eq!(resumed["chapterExists"],true);
    assert_eq!(resumed["computer"]["chapterId"],target.as_str());
    workspace_project_set_status_impl(&db,&project,"archived".into()).unwrap();
    let archived = handoff_get_impl(&db,&project).unwrap();
    assert!(matches!(handoff_save_computer_impl(&db,&project,target,9,"read",90),Err(AppError::NotFound(_))));
    assert_eq!(handoff_get_impl(&db,&project).unwrap()["computer"],archived["computer"]);
}

#[test]
fn deleted_handoff_chapter_is_not_selectable_and_historical_position_is_retained() {
    use crate::commands::novel_handoff::{handoff_get_impl, handoff_save_computer_impl};
    let (db, project, input) = fixture("retained", "deleted source");
    let source = &input.source_chapter_id;
    let target = &input.target_chapter_id;
    handoff_save_computer_impl(&db,&project,source,3,"edit",40).unwrap();
    assert_ack(&db,&progress("old-location",&project,source,&local_day(),1000,123));
    let before = handoff_get_impl(&db,&project).unwrap();
    crate::commands::project_workspace::novel_chapter_delete_impl(&db,source).unwrap();
    let after = handoff_get_impl(&db,&project).unwrap();
    assert_eq!(after["chapterExists"],false);
    assert_eq!(after["chapters"].as_array().unwrap().len(),1);
    assert_eq!(after["chapters"][0]["id"],target.as_str());
    assert_eq!(after["computer"]["chapterId"],source.as_str());
    assert_eq!(after["computer"]["paragraphIndex"],3);
    assert_eq!(after["phone"],before["phone"]);
    assert!(matches!(handoff_save_computer_impl(&db,&project,source,9,"read",90),Err(AppError::NotFound(_))));
    assert_eq!(handoff_get_impl(&db,&project).unwrap()["computer"],after["computer"]);
}


#[test]
fn companion_active_catalog_keeps_historical_review_evidence() {
    use crate::commands::novel_mobile_companion::{get_impl, push_impl};
    let (db, project, input) = fixture("保留正文", "历史正文\n\n旧证据");
    let source = &input.source_chapter_id;
    let target = &input.target_chapter_id;
    db.with_conn(|conn| {
        conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES('cast',?1,'角色','t','t')", [&project])?;
        conn.execute("INSERT INTO novel_entity_refs(id,project_id,entity_type,entity_id,chapter_id,created_at) VALUES('cast-source',?1,'character','cast',?2,'t')", params![project,source])?;
        conn.execute("INSERT INTO novel_review_rounds(id,project_id,round_no,name,created_at,updated_at) VALUES('old-round',?1,1,'审校','t','t')", [&project])?;
        conn.execute("INSERT INTO novel_review_issues(id,project_id,round_id,title,chapter_id,evidence,created_at,updated_at) VALUES('old-issue',?1,'old-round','历史问题',?2,'旧证据','t','t')",params![project,source])?;
        Ok(())
    }).unwrap();
    let before = get_impl(&db,&project).unwrap();
    assert_eq!(before["reviewIssues"][0]["paragraphIndex"],1);
    apply(&db,&project,&input);
    let after = get_impl(&db,&project).unwrap();
    assert_eq!(after["chapters"].as_array().unwrap().len(),1);
    assert_eq!(after["chapters"][0]["id"],target.as_str());
    assert_eq!(after["handoff"]["chapters"], serde_json::Value::Array(after["chapters"].as_array().unwrap().iter().map(|c|json!({"id":c["id"],"title":c["title"]})).collect()));
    assert!(after["settings"]["chapterCast"].get(source.as_str()).is_none());
    assert_eq!(after["settings"]["characters"][0]["chapterIds"],json!([target]));
    assert_eq!(after["reviewIssues"][0]["chapterId"],source.as_str());
    assert_eq!(after["reviewIssues"][0]["paragraphIndex"],before["reviewIssues"][0]["paragraphIndex"]);
    assert_eq!(after["reviewIssues"][0]["chapterTitle"],before["reviewIssues"][0]["chapterTitle"]);
    push_impl(&db,&project).unwrap();
    db.with_read(|conn| {
        let payload:String=conn.query_row("SELECT payload FROM novel_mobile_snapshots WHERE project_id=?1",[&project],|r| r.get(0))?;
        let payload:serde_json::Value=serde_json::from_str(&payload)?;
        assert_eq!(payload["chapters"],after["chapters"]);
        assert_eq!(payload["handoff"]["chapters"],after["handoff"]["chapters"]);
        assert!(payload["chapterCast"].get(source.as_str()).is_none());
        assert_eq!(payload["reviewIssues"],after["reviewIssues"]);
        Ok(())
    }).unwrap();
}
