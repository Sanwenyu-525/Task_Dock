//! 连续性 CLI 的规则运行、状态版本与冻结响应。
use super::*;
use crate::agent_access::domains::novel::{self, SnapshotKind};
pub(super) fn command(
    db: &Db,
    p: &Principal,
    group: &str,
    action: &str,
    input: Value,
    request: &str,
) -> AppResult<Value> {
    execute_with_request(
        db,
        p,
        &Cli {
            json: true,
            limit: 50,
            offset: 0,
            fields: vec![],
        },
        vec![
            "novel".into(),
            group.into(),
            action.into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            input.to_string(),
        ],
        request,
        &store::NoGuard,
    )
    .map(|out| out.data)
}
pub(super) fn snapshot(db: &Db, p: &Principal) -> Value {
    novel::read_project_snapshot(db, p, "cli-novel", SnapshotKind::Continuity).unwrap()
}
pub(super) fn setup(suffix: &str) -> (Db, Principal, String) {
    let (db, p) = fixture(suffix);
    save(&db,&p,"thread",json!({"draft":{"threadKind":"clue","title":"铜钥匙","status":"resolved","statusReason":"作者确认"}}),"continuity-thread").unwrap();
    let result = command(
        &db,
        &p,
        "continuity",
        "run",
        run_input(0),
        "continuity-initial-run",
    )
    .unwrap();
    assert_eq!(result["createdCount"], 1);
    let id = snapshot(&db, &p)["findings"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    (db, p, id)
}
pub(super) fn run_input(revision: i64) -> Value {
    json!({"scopeKind":"book","ruleIds":["thread.resolved_without_actual"],"expectedRevision":revision})
}
pub(super) fn update_input(id: &str, revision: i64, status: &str) -> Value {
    json!({"id":id,"expectedRevision":revision,"status":status,"reason":"核对证据后确认"})
}
pub(super) fn candidate(chapter: &str, title: &str) -> Value {
    json!({"title":title,"explanation":"来自外部模型的待人工核对建议","severity":"medium","confidence":0.7,"targetType":"chapter","targetId":chapter,"scopeChapterId":chapter})
}
pub(super) fn deletion(db: &Db, p: &Principal, id: &str) -> Value {
    let v = novel::preview_continuity_finding_deletion(db, p, "cli-novel", id).unwrap();
    json!({"id":id,"expectedRevision":v["target"]["revision"],"previewHash":v["previewHash"],"confirm":true})
}

#[test]
fn continuity_run_status_stale_reappearing_and_fixed_keep_versions_and_evidence() {
    let (db, p, id) = setup("continuity-status");
    command(
        &db,
        &p,
        "continuity-finding",
        "update",
        update_input(&id, 1, "accepted"),
        "continuity-accepted",
    )
    .unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_story_threads SET status='planned' WHERE project_id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let stale = command(
        &db,
        &p,
        "continuity",
        "run",
        run_input(2),
        "continuity-stale",
    )
    .unwrap();
    assert_eq!(stale["staleCount"], 1);
    assert_eq!(
        novel::get_continuity_finding(&db, &p, "cli-novel", &id).unwrap()["revision"],
        3
    );
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_story_threads SET status='resolved' WHERE project_id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let again = command(
        &db,
        &p,
        "continuity",
        "run",
        run_input(3),
        "continuity-again",
    )
    .unwrap();
    assert_eq!(again["createdCount"], 0);
    assert_eq!(again["refreshedCount"], 1);
    let finding = novel::get_continuity_finding(&db, &p, "cli-novel", &id).unwrap();
    assert_eq!(finding["status"], "new");
    assert_eq!(finding["revision"], 4);
    assert_eq!(finding["history"].as_array().unwrap().len(), 4);
    command(
        &db,
        &p,
        "continuity-finding",
        "update",
        update_input(&id, 4, "accepted"),
        "continuity-accepted-again",
    )
    .unwrap();
    command(
        &db,
        &p,
        "continuity-finding",
        "update",
        update_input(&id, 5, "fixed"),
        "continuity-fixed",
    )
    .unwrap();
    command(
        &db,
        &p,
        "continuity",
        "run",
        run_input(6),
        "continuity-preserve-fixed",
    )
    .unwrap();
    let current = novel::get_continuity_finding(&db, &p, "cli-novel", &id).unwrap();
    assert_eq!(current["status"], "fixed");
    assert_eq!(current["revision"], 7);
    assert_eq!(current["history"].as_array().unwrap().len(), 6);
    assert!(!current["evidence"].as_array().unwrap().is_empty());
    let replay = command(
        &db,
        &p,
        "continuity",
        "run",
        run_input(0),
        "continuity-initial-run",
    )
    .unwrap();
    assert_eq!(replay["revision"], 1);
    assert_eq!(replay["createdCount"], 1);
    assert_eq!(snapshot(&db, &p)["revision"], 7);
    assert_eq!(snapshot(&db, &p)["runs"].as_array().unwrap().len(), 4);
}

#[test]
fn continuity_expected_revision_and_status_contract_prevent_stale_edits() {
    let (db, p, id) = setup("continuity-cas");
    assert!(matches!(
        command(
            &db,
            &p,
            "continuity",
            "run",
            run_input(0),
            "continuity-old-run"
        ),
        Err(AppError::Conflict(_))
    ));
    assert!(command(
        &db,
        &p,
        "continuity-finding",
        "update",
        update_input(&id, 1, "fixed"),
        "continuity-skip-state"
    )
    .is_err());
    let mut no_reason = update_input(&id, 1, "accepted");
    no_reason["reason"] = json!("");
    assert!(command(
        &db,
        &p,
        "continuity-finding",
        "update",
        no_reason,
        "continuity-no-reason"
    )
    .is_err());
    let ui = crate::commands::novel_continuity::finding_update_checked_impl(
        &db,
        "cli-novel",
        &id,
        "accepted",
        "界面核对",
        Some(1),
    );
    assert!(ui.is_ok());
    assert!(matches!(
        command(
            &db,
            &p,
            "continuity-finding",
            "update",
            update_input(&id, 1, "dismissed"),
            "continuity-old-finding"
        ),
        Err(AppError::Conflict(_))
    ));
    let current = novel::get_continuity_finding(&db, &p, "cli-novel", &id).unwrap();
    assert_eq!(current["revision"], 2);
    assert_eq!(snapshot(&db, &p)["revision"], 2);
    assert_eq!(current["status"], "accepted");
}

#[test]
fn continuity_ai_import_deduplicates_batch_and_replay_does_not_replace_newer_evidence() {
    let (db, p) = fixture("continuity-ai");
    let chapter = save(
        &db,
        &p,
        "chapter",
        json!({"title":"AI 定位"}),
        "continuity-ai-chapter",
    )
    .unwrap()
    .data;
    let c = candidate(chapter["id"].as_str().unwrap(), "前后矛盾");
    let mut last = c.clone();
    last["explanation"] = json!("最后一项解释");
    last["targetType"] = json!(" chapter ");
    last["targetId"] = json!(format!(" {} ", chapter["id"].as_str().unwrap()));
    let input = json!({"expectedRevision":0,"candidates":[c,last]});
    let first = command(
        &db,
        &p,
        "continuity",
        "ai-import",
        input.clone(),
        "continuity-import",
    )
    .unwrap();
    assert_eq!(first["createdCount"], 1);
    assert_eq!(first["refreshedCount"], 0);
    let current = snapshot(&db, &p)["findings"][0].clone();
    assert_eq!(current["explanation"], "最后一项解释");
    assert_eq!(current["source"], "ai_suggestion");
    assert_eq!(current["revision"], 1);
    let id = current["id"].as_str().unwrap();
    command(
        &db,
        &p,
        "continuity-finding",
        "update",
        update_input(id, 1, "dismissed"),
        "continuity-ai-dismissed",
    )
    .unwrap();
    assert_eq!(
        command(
            &db,
            &p,
            "continuity",
            "ai-import",
            input,
            "continuity-import"
        )
        .unwrap(),
        first
    );
    assert_eq!(
        novel::get_continuity_finding(&db, &p, "cli-novel", id).unwrap()["status"],
        "dismissed"
    );
    assert_eq!(snapshot(&db, &p)["revision"], 2);
}

#[test]
fn continuity_delete_requires_processed_state_confirmation_and_complete_history_hash() {
    let (db, p, id) = setup("continuity-delete");
    let before = deletion(&db, &p, &id);
    assert!(command(
        &db,
        &p,
        "continuity-finding",
        "delete",
        before,
        "continuity-delete-new"
    )
    .is_err());
    command(
        &db,
        &p,
        "continuity-finding",
        "update",
        update_input(&id, 1, "dismissed"),
        "continuity-dismissed",
    )
    .unwrap();
    let before = deletion(&db, &p, &id);
    db.with_transaction(|conn|{conn.execute("UPDATE novel_continuity_finding_evidence SET excerpt='同时间戳新证据' WHERE finding_id=?1",[&id])?;Ok(())}).unwrap();
    assert!(matches!(
        command(
            &db,
            &p,
            "continuity-finding",
            "delete",
            before,
            "continuity-old-evidence"
        ),
        Err(AppError::Conflict(_))
    ));
    let before = deletion(&db, &p, &id);
    db.with_transaction(|conn|{conn.execute("UPDATE novel_continuity_finding_history SET reason='同时间戳新原因' WHERE finding_id=?1",[&id])?;Ok(())}).unwrap();
    assert!(matches!(
        command(
            &db,
            &p,
            "continuity-finding",
            "delete",
            before,
            "continuity-old-history"
        ),
        Err(AppError::Conflict(_))
    ));
    let input = deletion(&db, &p, &id);
    let mut unconfirmed = input.clone();
    unconfirmed["confirm"] = json!(false);
    assert!(command(
        &db,
        &p,
        "continuity-finding",
        "delete",
        unconfirmed,
        "continuity-unconfirmed"
    )
    .is_err());
    let done = command(
        &db,
        &p,
        "continuity-finding",
        "delete",
        input.clone(),
        "continuity-delete",
    )
    .unwrap();
    assert_eq!(done["revision"], 3);
    assert_eq!(done["stateRevision"], 3);
    assert_eq!(
        command(
            &db,
            &p,
            "continuity-finding",
            "delete",
            input,
            "continuity-delete"
        )
        .unwrap(),
        done
    );
    assert!(snapshot(&db, &p)["findings"].as_array().unwrap().is_empty());
    db.with_read(|conn| {
        assert_eq!(
            conn.query_row::<i64, _, _>(
                "SELECT COUNT(*) FROM novel_continuity_finding_history WHERE finding_id=?1",
                [&id],
                |r| r.get(0)
            )?,
            0
        );
        Ok(())
    })
    .unwrap();
}
