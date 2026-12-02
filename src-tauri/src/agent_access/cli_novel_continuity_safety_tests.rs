//! 连续性写入的原子响应、容量、权限与并发边界。
use super::continuity_tests::{
    candidate, command, deletion, run_input, setup, snapshot, update_input,
};
use super::*;
use crate::agent_access::domains::novel;

#[test]
fn continuity_all_response_failures_roll_back_findings_versions_and_pruned_runs() {
    let (db, p, id) = setup("continuity-response");
    db.with_transaction(|conn| {
        for n in 0..199 { conn.execute("INSERT INTO novel_continuity_runs(id,project_id,scope_kind,started_at,ended_at,created_at) VALUES(?1,'cli-novel','book','2025','2025','2025')",[format!("old-run-{n}")])?; }
        Ok(())
    }).unwrap();
    let before = snapshot(&db, &p);
    let failure = novel::run_continuity(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(run_input(1)).unwrap(),
        "continuity-fail-run",
        &thread_tests::Fail,
    )
    .unwrap_err();
    assert!(failure.to_string().contains("模拟响应保存失败"));
    assert_eq!(snapshot(&db, &p), before);
    let chapter = save(
        &db,
        &p,
        "chapter",
        json!({"title":"导入目标"}),
        "continuity-fail-chapter",
    )
    .unwrap()
    .data;
    let input = json!({"expectedRevision":1,"candidates":[candidate(chapter["id"].as_str().unwrap(),"新增建议")]});
    let failure = novel::import_continuity(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input).unwrap(),
        "continuity-fail-import",
        &thread_tests::Fail,
    )
    .unwrap_err();
    assert!(failure.to_string().contains("模拟响应保存失败"));
    assert_eq!(snapshot(&db, &p), before);
    let failure = novel::update_continuity_finding(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(update_input(&id, 1, "dismissed")).unwrap(),
        "continuity-fail-update",
        &thread_tests::Fail,
    )
    .unwrap_err();
    assert!(failure.to_string().contains("模拟响应保存失败"));
    assert_eq!(snapshot(&db, &p), before);
    command(
        &db,
        &p,
        "continuity-finding",
        "update",
        update_input(&id, 1, "dismissed"),
        "continuity-before-delete",
    )
    .unwrap();
    let before = snapshot(&db, &p);
    let failure = novel::delete_continuity_finding(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(deletion(&db, &p, &id)).unwrap(),
        "continuity-fail-delete",
        &thread_tests::Fail,
    )
    .unwrap_err();
    assert!(failure.to_string().contains("模拟响应保存失败"));
    assert_eq!(snapshot(&db, &p), before);
}

#[test]
fn continuity_ai_unique_capacity_and_strict_nested_validation_are_atomic() {
    let (db, p, id) = setup("continuity-capacity");
    let chapter = save(
        &db,
        &p,
        "chapter",
        json!({"title":"容量目标"}),
        "continuity-cap-chapter",
    )
    .unwrap()
    .data;
    let c = candidate(chapter["id"].as_str().unwrap(), "唯一新增");
    for (n, mut bad) in [c.clone(), c.clone(), c.clone(), c.clone()]
        .into_iter()
        .enumerate()
    {
        match n {
            0 => bad["source"] = json!("deterministic"),
            1 => bad["confidence"] = json!(0.99),
            2 => bad["targetId"] = json!("foreign-or-missing"),
            _ => {
                bad["evidence"] = json!([{"refType":"chapter","refId":chapter["id"],"role":"support","label":"","excerpt":"","status":"fixed"}])
            }
        }
        assert!(command(
            &db,
            &p,
            "continuity",
            "ai-import",
            json!({"expectedRevision":1,"candidates":[c.clone(),bad]}),
            &format!("continuity-bad-ai-{n}")
        )
        .is_err());
        assert_eq!(snapshot(&db, &p)["findings"].as_array().unwrap().len(), 1);
        assert_eq!(snapshot(&db, &p)["revision"], 1);
    }
    db.with_transaction(|conn| {
        for n in 0..498 {
            conn.execute("INSERT INTO novel_continuity_findings(id,project_id,rule_id,rule_title,source,severity,title,explanation,target_type,target_id,fingerprint,first_seen_at,last_seen_at,created_at,updated_at) SELECT ?1,project_id,rule_id,rule_title,source,severity,title,explanation,target_type,target_id,?1,first_seen_at,last_seen_at,created_at,updated_at FROM novel_continuity_findings WHERE id=?2",rusqlite::params![format!("capacity-{n}"),id])?;
        }
        Ok(())
    }).unwrap();
    let imported = command(
        &db,
        &p,
        "continuity",
        "ai-import",
        json!({"expectedRevision":1,"candidates":[c.clone(),c]}),
        "continuity-capacity-import",
    )
    .unwrap();
    assert_eq!(imported["createdCount"], 1);
    assert_eq!(imported["run"]["findingsTotal"], 500);
    assert!(command(&db,&p,"continuity","ai-import",json!({"expectedRevision":2,"candidates":[candidate(chapter["id"].as_str().unwrap(),"超额建议")]}),"continuity-over-capacity").is_err());
    assert_eq!(snapshot(&db, &p)["revision"], 2);
}

#[test]
fn continuity_readonly_archive_revocation_and_missing_foreign_resources_are_isolated() {
    let (db, p, id) = setup("continuity-policy");
    let mut readonly = p.clone();
    readonly.read_only = true;
    assert!(novel::get_continuity_finding(&db, &readonly, "cli-novel", &id).is_ok());
    assert!(command(
        &db,
        &readonly,
        "continuity",
        "run",
        run_input(1),
        "continuity-readonly"
    )
    .is_err());
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('continuity-private','私有','novel','active','2026','2026')",[])?;
        conn.execute("INSERT INTO novel_continuity_findings(id,project_id,rule_id,rule_title,source,severity,title,explanation,target_type,target_id,fingerprint,first_seen_at,last_seen_at,created_at,updated_at) VALUES('private-finding','continuity-private','ai.continuity_suggestion','私有','ai_suggestion','low','私有标题','私有解释','chapter','private-chapter','private','2026','2026','2026','2026')",[])?;
        Ok(())
    }).unwrap();
    let missing = novel::get_continuity_finding(&db, &p, "cli-novel", "missing").unwrap_err();
    let foreign =
        novel::get_continuity_finding(&db, &p, "cli-novel", "private-finding").unwrap_err();
    assert_eq!(missing.code(), foreign.code());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(command(
        &db,
        &p,
        "continuity",
        "run",
        run_input(1),
        "continuity-archived"
    )
    .is_err());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    crate::mcp::auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    assert!(command(
        &db,
        &p,
        "continuity",
        "run",
        run_input(0),
        "continuity-initial-run"
    )
    .is_err());
    assert!(novel::get_continuity_finding(&db, &p, "cli-novel", &id).is_err());
}

#[test]
fn continuity_run_and_manual_finding_update_compete_for_one_consistent_state() {
    let (db, p, id) = setup("continuity-race");
    let db = std::sync::Arc::new(db);
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let mut workers = Vec::new();
    for n in 0..2 {
        let db = db.clone();
        let p = p.clone();
        let id = id.clone();
        let barrier = barrier.clone();
        workers.push(std::thread::spawn(move || {
            barrier.wait();
            if n == 0 {
                command(
                    &db,
                    &p,
                    "continuity",
                    "run",
                    run_input(1),
                    "continuity-race-run",
                )
            } else {
                command(
                    &db,
                    &p,
                    "continuity-finding",
                    "update",
                    update_input(&id, 1, "accepted"),
                    "continuity-race-update",
                )
            }
        }));
    }
    let results = workers
        .into_iter()
        .map(|w| w.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| matches!(r, Err(AppError::Conflict(_))))
            .count(),
        1
    );
    assert_eq!(snapshot(&db, &p)["revision"], 2);
    assert_eq!(
        novel::get_continuity_finding(&db, &p, "cli-novel", &id).unwrap()["revision"],
        2
    );
}

#[test]
fn continuity_single_finding_read_avoids_other_findings_and_foreign_scope_titles() {
    let (db, p, id) = setup("continuity-scoped-read");
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('foreign-scope','私有','novel','active','2026','2026')",[])?;
        conn.execute("INSERT INTO novel_chapters(id,project_id,title,created_at,updated_at) VALUES('foreign-chapter','foreign-scope','不应泄露的标题','2026','2026')",[])?;
        conn.execute("UPDATE novel_continuity_findings SET scope_chapter_id='foreign-chapter' WHERE id=?1",[&id])?;
        conn.execute("INSERT INTO novel_continuity_findings(id,project_id,rule_id,rule_title,source,severity,title,explanation,target_type,target_id,fingerprint,first_seen_at,last_seen_at,created_at,updated_at) SELECT 'malformed',project_id,rule_id,rule_title,source,severity,title,X'ff',target_type,target_id,'malformed',first_seen_at,last_seen_at,created_at,updated_at FROM novel_continuity_findings WHERE id=?1",[&id])?;
        Ok(())
    }).unwrap();
    let finding = novel::get_continuity_finding(&db, &p, "cli-novel", &id).unwrap();
    assert_eq!(finding["scopeChapterTitle"], "");
    assert!(!finding.to_string().contains("不应泄露的标题"));
    assert_eq!(finding["history"].as_array().unwrap().len(), 1);
}

#[test]
fn continuity_delete_replay_preserves_later_same_fingerprint_finding() {
    let (db, p, id) = setup("continuity-delete-recreated");
    command(
        &db,
        &p,
        "continuity-finding",
        "update",
        update_input(&id, 1, "dismissed"),
        "continuity-dismissed",
    )
    .unwrap();
    let input = deletion(&db, &p, &id);
    let first = command(
        &db,
        &p,
        "continuity-finding",
        "delete",
        input.clone(),
        "continuity-delete",
    )
    .unwrap();
    command(
        &db,
        &p,
        "continuity",
        "run",
        run_input(3),
        "continuity-recreate",
    )
    .unwrap();
    let state = snapshot(&db, &p);
    assert_eq!(state["findings"].as_array().unwrap().len(), 1);
    assert_ne!(state["findings"][0]["id"], id);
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
        first
    );
    assert_eq!(snapshot(&db, &p), state);
}

#[test]
fn continuity_book_scope_rejects_contradictory_id_before_business_write() {
    let (db, p, _) = setup("continuity-book-scope");
    let before = snapshot(&db, &p);
    let mut input = run_input(1);
    input["scopeId"] = json!("chapter-or-scene-id");
    let failure = command(
        &db,
        &p,
        "continuity",
        "run",
        input,
        "continuity-invalid-book",
    )
    .unwrap_err();
    assert!(matches!(failure, AppError::Validation(_)));
    assert_eq!(snapshot(&db, &p), before);
}
