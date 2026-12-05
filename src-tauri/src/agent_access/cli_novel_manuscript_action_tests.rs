//! 恢复、删除的预览、版本、回滚、重放及审校引用保留。
use super::manuscript_tests::{body, command, list, setup};
use super::thread_tests::Fail;
use super::*;
use crate::agent_access::domains::novel::{self, ManuscriptAction as Action};
use crate::commands::novel_revisions as business;

fn preview(db: &Db, p: &Principal, id: &str, action: Action) -> Value {
    novel::preview_manuscript_action(db, p, "cli-novel", id, action).unwrap()
}
fn restore_input(value: &Value) -> Value {
    json!({"id":value["target"]["id"],"expectedRevision":value["chapter"]["revision"],
        "expectedContentSha256":value["chapter"]["contentSha256"],"previewHash":value["previewHash"],"confirm":true})
}
fn delete_input(value: &Value) -> Value {
    json!({"id":value["target"]["id"],"expectedRevision":value["target"]["revision"],"previewHash":value["previewHash"],"confirm":true})
}
fn bind_issue(db: &Db, chapter: &str, revision: &str) {
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_review_rounds(id,project_id,round_no,name,created_at,updated_at) VALUES('manuscript-round','cli-novel',1,'审校','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_review_issues(id,project_id,round_id,title,chapter_id,revision_id,evidence,created_at,updated_at) VALUES('manuscript-issue','cli-novel','manuscript-round','保留问题',?1,?2,'原证据','2026-01-01','2026-01-01')",rusqlite::params![chapter,revision])?;Ok(())
    }).unwrap();
}

#[test]
fn manuscript_restore_is_atomic_and_replay_does_not_overwrite_later_body() {
    let (db, p, chapter, first, _) = setup("manuscript-restore");
    let id = first["id"].as_str().unwrap();
    let before = list(&db, &p, &chapter);
    let confirmation = preview(&db, &p, id, Action::Restore);
    let input = restore_input(&confirmation);
    let mut denied = input.clone();
    denied["confirm"] = json!(false);
    assert!(matches!(
        command(&db, &p, "restore", denied, "restore-unconfirmed"),
        Err(AppError::Validation(_))
    ));
    assert!(novel::restore_manuscript(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input.clone()).unwrap(),
        "restore-rollback",
        &Fail
    )
    .is_err());
    assert_eq!(list(&db, &p, &chapter), before);
    let restored = command(&db, &p, "restore", input.clone(), "restore-rollback").unwrap();
    assert_eq!(restored["revision"], 4);
    assert_eq!(restored["historyRevision"], 3);
    let pre = novel::get_manuscript(
        &db,
        &p,
        "cli-novel",
        restored["preRestoreRevisionId"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(pre["content"], "B稿\n第二稿正文");
    assert_eq!(pre["source"], "pre_restore");
    assert_ne!(pre["createdBy"], "author");
    assert_eq!(
        novel::read_chapter_content(&db, &p, "cli-novel", &chapter)
            .unwrap()
            .content,
        "A稿\n原始正文"
    );
    body(
        &db,
        &p,
        &chapter,
        "恢复后的新写作 C",
        "manuscript-after-restore",
    );
    assert_eq!(
        command(&db, &p, "restore", input, "restore-rollback").unwrap(),
        restored
    );
    assert_eq!(
        novel::read_chapter_content(&db, &p, "cli-novel", &chapter)
            .unwrap()
            .content,
        "恢复后的新写作 C"
    );
    db.with_read(|conn| {
        let row:(String,String)=conn.query_row("SELECT resource_kind,resource_id FROM agent_operations WHERE action='novel.manuscript_revision.restore' AND status='committed'",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(row,("novel.chapter".into(),chapter.clone()));Ok(())
    }).unwrap();
}

#[test]
fn manuscript_restore_checks_chapter_aba_and_full_review_evidence_fingerprint() {
    let (db, p, chapter, first, _) = setup("manuscript-restore-preview");
    let id = first["id"].as_str().unwrap();
    let initial = preview(&db, &p, id, Action::Restore);
    body(&db, &p, &chapter, "中间稿", "manuscript-aba-c");
    body(&db, &p, &chapter, "B稿\n第二稿正文", "manuscript-aba-b");
    assert!(matches!(
        command(&db, &p, "restore", restore_input(&initial), "restore-aba"),
        Err(AppError::Conflict(_))
    ));
    let initial = preview(&db, &p, id, Action::Restore);
    bind_issue(&db, &chapter, id);
    assert!(matches!(
        business::revision_restore_checked_impl(
            &db, "cli-novel", id, initial["chapter"]["contentSha256"].as_str().unwrap(),
            initial["chapter"]["revision"].as_i64(), initial["previewHash"].as_str(),
        ),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        command(
            &db,
            &p,
            "restore",
            restore_input(&initial),
            "restore-new-issue"
        ),
        Err(AppError::Conflict(_))
    ));
    let initial = preview(&db, &p, id, Action::Restore);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_review_issues SET evidence='同时间更新证据' WHERE id='manuscript-issue'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        command(
            &db,
            &p,
            "restore",
            restore_input(&initial),
            "restore-edited-issue"
        ),
        Err(AppError::Conflict(_))
    ));
    let initial = preview(&db, &p, id, Action::Restore);
    assert!(command(
        &db,
        &p,
        "restore",
        restore_input(&initial),
        "restore-current-preview"
    )
    .is_ok());
    assert!(business::revision_create_checked_impl(
        &db,
        "cli-novel",
        &chapter,
        serde_json::from_value(json!({"note":"旧版本创建"})).unwrap(),
        Some(3)
    )
    .is_err());
}

#[test]
fn manuscript_delete_keeps_latest_and_issue_evidence_rolls_back_and_replays() {
    let (db, p, chapter, first, second) = setup("manuscript-delete");
    let latest = preview(&db, &p, second["id"].as_str().unwrap(), Action::Delete);
    assert_eq!(latest["impact"]["canDelete"], false);
    assert!(command(
        &db,
        &p,
        "delete",
        delete_input(&latest),
        "delete-latest-manuscript"
    )
    .is_err());
    let id = first["id"].as_str().unwrap();
    let unbound = business::revision_read_impl(&db, "cli-novel", id, Some(Action::Delete)).unwrap();
    assert_eq!(unbound, preview(&db, &p, id, Action::Delete));
    bind_issue(&db, &chapter, id);
    assert!(matches!(
        business::revision_delete_checked_impl(
            &db, "cli-novel", id, unbound["target"]["revision"].as_i64(),
            unbound["chapter"]["historyRevision"].as_i64(), unbound["previewHash"].as_str(),
        ),
        Err(AppError::Conflict(_))
    ));
    let initial = preview(&db, &p, id, Action::Delete);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_review_issues SET evidence='新证据' WHERE id='manuscript-issue'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        command(
            &db,
            &p,
            "delete",
            delete_input(&initial),
            "delete-stale-issue"
        ),
        Err(AppError::Conflict(_))
    ));
    let initial = preview(&db, &p, id, Action::Delete);
    let input = delete_input(&initial);
    let before = list(&db, &p, &chapter);
    assert!(novel::delete_manuscript(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input.clone()).unwrap(),
        "delete-manuscript-rollback",
        &Fail
    )
    .is_err());
    assert_eq!(list(&db, &p, &chapter), before);
    let deleted = command(
        &db,
        &p,
        "delete",
        input.clone(),
        "delete-manuscript-rollback",
    )
    .unwrap();
    assert_eq!(deleted["impact"]["reviewReferencesCleared"], 1);
    assert_eq!(
        command(&db, &p, "delete", input, "delete-manuscript-rollback").unwrap(),
        deleted
    );
    db.with_read(|conn| {
        let row: (Option<String>, String) = conn.query_row(
            "SELECT revision_id,evidence FROM novel_review_issues WHERE id='manuscript-issue'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        assert_eq!(row, (None, "新证据".into()));
        Ok(())
    })
    .unwrap();
    assert!(novel::get_manuscript(&db, &p, "cli-novel", second["id"].as_str().unwrap()).is_ok());
}

#[test]
fn manuscript_corrupt_snapshot_can_be_deleted_but_not_restored() {
    let (db, p, _, first, _) = setup("manuscript-corruption");
    let id = first["id"].as_str().unwrap();
    db.with_transaction(|conn| {
        conn.execute_batch("DROP TRIGGER novel_manuscript_revisions_immutable")?;
        conn.execute(
            "UPDATE novel_manuscript_revisions SET content='损坏内容' WHERE id=?1",
            [id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(novel::get_manuscript(&db, &p, "cli-novel", id).is_err());
    assert!(novel::preview_manuscript_action(&db, &p, "cli-novel", id, Action::Restore).is_err());
    let initial = preview(&db, &p, id, Action::Delete);
    assert_eq!(initial["integrityValid"], false);
    assert!(command(
        &db,
        &p,
        "delete",
        delete_input(&initial),
        "delete-corrupt-manuscript"
    )
    .is_ok());
}

#[test]
fn manuscript_creation_response_failure_rolls_back_snapshot_versions_and_history() {
    let (db, p, chapter, _, _) = setup("manuscript-create-rollback");
    body(&db, &p, &chapter, "快照创建前新稿 C", "manuscript-create-c");
    let before = list(&db, &p, &chapter);
    let input = json!({"chapterId":chapter,"expectedRevision":4,"note":"响应失败不保留"});
    assert!(novel::create_manuscript(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input.clone()).unwrap(),
        "manuscript-create-failed",
        &Fail
    )
    .is_err());
    assert_eq!(list(&db, &p, &chapter), before);
    let saved = command(&db, &p, "create", input, "manuscript-create-failed").unwrap();
    assert_eq!(saved["revisionNo"], 3);
    assert_eq!(saved["revision"], 1);
    assert_eq!(list(&db, &p, &chapter)["chapter"]["historyRevision"], 3);
    assert_eq!(
        novel::chapter_revision(&db, &p, "cli-novel", &chapter)
            .unwrap()
            .revision,
        4
    );
}

#[test]
fn manuscript_restore_and_normal_body_write_compete_for_one_chapter_version() {
    let (db, p, chapter, first, _) = setup("manuscript-restore-race");
    let confirmation = restore_input(&preview(
        &db,
        &p,
        first["id"].as_str().unwrap(),
        Action::Restore,
    ));
    let db = std::sync::Arc::new(db);
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let mut workers = Vec::new();
    for index in 0..2 {
        let db = db.clone();
        let p = p.clone();
        let chapter = chapter.clone();
        let barrier = barrier.clone();
        let confirmation = confirmation.clone();
        workers.push(std::thread::spawn(move || {
            barrier.wait();
            if index == 0 {
                command(&db, &p, "restore", confirmation, "manuscript-race-restore")
            } else {
                novel::update_chapter_content_with_request(
                    &db,
                    &p,
                    "cli-novel",
                    &chapter,
                    "并发新正文".into(),
                    3,
                    "manuscript-race-body",
                    &store::NoGuard,
                )
                .map(|(_, revision)| json!({"revision":revision}))
            }
        }));
    }
    let results = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|out| out.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|out| matches!(out, Err(AppError::Conflict(_))))
            .count(),
        1
    );
    assert_eq!(
        novel::chapter_revision(&db, &p, "cli-novel", &chapter)
            .unwrap()
            .revision,
        4
    );
}

#[test]
fn manuscript_ui_history_cleanup_does_not_read_or_rewrite_current_body() {
    let (db, p, chapter, first, second) = setup("manuscript-delete-without-body");
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content=X'ff' WHERE id=?1",
            [&chapter],
        )?;
        Ok(())
    })
    .unwrap();
    business::revision_delete_checked_impl(
        &db,
        "cli-novel",
        first["id"].as_str().unwrap(),
        Some(1),
        Some(2),
        None,
    )
    .unwrap();
    db.with_read(|conn| {
        let body: String = conn.query_row(
            "SELECT hex(content) FROM novel_chapters WHERE id=?1",
            [&chapter],
            |r| r.get(0),
        )?;
        assert_eq!(body, "FF");
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_manuscript_revisions WHERE id=?1",
            [second["id"].as_str().unwrap()],
            |r| r.get(0),
        )?;
        assert_eq!(count, 1);
        Ok(())
    })
    .unwrap();
    assert!(novel::get_manuscript(&db, &p, "cli-novel", first["id"].as_str().unwrap()).is_err());
}
