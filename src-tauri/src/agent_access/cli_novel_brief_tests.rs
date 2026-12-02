//! 故事企划全量保存的并发、身份、幂等与失败回滚。
use super::*;
use crate::agent_access::domains::novel;
use crate::commands::novel_story_planning as business;

fn input(title: &str, revision: i64) -> Value {
    json!({"expectedRevision":revision,"draft":{"title":title,"status":"draft"}})
}
fn get(db: &Db, p: &Principal) -> Value {
    novel::get_brief(db, p, "cli-novel").unwrap()
}
fn snapshot(db: &Db) -> business::NovelStoryPlanningSnapshot {
    business::story_planning_snapshot_impl(db, "cli-novel").unwrap()
}
#[test]
fn brief_save_get_frozen_replay_and_ui_write_share_versions() {
    let (db, p) = fixture("brief-roundtrip");
    assert!(snapshot(&db).brief.is_none());
    assert_eq!(snapshot(&db).brief_revision, 0);
    let first = save(&db, &p, "brief", input("CLI 企划", 0), "brief-create")
        .unwrap()
        .data;
    assert_eq!(first["revision"], 1);
    assert_eq!(get(&db, &p), first);
    business::story_brief_save_impl(
        &db,
        "cli-novel",
        serde_json::from_value(json!({"title":"UI 新企划","status":"draft"})).unwrap(),
    )
    .unwrap();
    assert_eq!(snapshot(&db).brief_revision, 2);
    assert!(matches!(
        save(&db, &p, "brief", input("过期草稿", 1), "brief-stale"),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        save(&db, &p, "brief", input("CLI 企划", 0), "brief-create")
            .unwrap()
            .data,
        first
    );
    assert_eq!(get(&db, &p)["title"], "UI 新企划");
    assert!(business::story_brief_save_checked_impl(
        &db,
        "cli-novel",
        serde_json::from_value(json!({"title":"UI 旧草稿","status":"draft"})).unwrap(),
        Some(1)
    )
    .is_err());
    assert_eq!(get(&db, &p)["revision"], 2);
    db.with_conn(|conn| {
        let operation: (String, String) = conn.query_row("SELECT resource_kind,resource_id FROM agent_operations WHERE request_id='brief-create'",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(operation, ("novel.story_brief".into(), "cli-novel".into()));
        let actor: String = conn.query_row("SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.story_brief' AND resource_id='cli-novel'",[],|r|r.get(0))?;
        assert_eq!(actor, "ui");
        Ok(())
    }).unwrap();
}
#[test]
fn brief_response_failure_rolls_back_creation_and_update() {
    let (db, p) = fixture("brief-rollback");
    let write = |v: Value, request: &str| {
        novel::save_brief(
            &db,
            &p,
            "cli-novel",
            serde_json::from_value(v).unwrap(),
            request,
            &thread_tests::Fail,
        )
    };
    assert!(write(input("不能创建", 0), "brief-fail-create").is_err());
    assert!(snapshot(&db).brief.is_none());
    assert_eq!(snapshot(&db).brief_revision, 0);
    let saved = save(&db, &p, "brief", input("已保存", 0), "brief-fail-create")
        .unwrap()
        .data;
    assert!(write(input("不能更新", 1), "brief-fail-update").is_err());
    assert_eq!(get(&db, &p), saved);
    let updated = save(&db, &p, "brief", input("重试成功", 1), "brief-fail-update")
        .unwrap()
        .data;
    assert_eq!(updated["revision"], 2);
}
#[test]
fn brief_same_version_concurrent_creates_have_one_winner() {
    let (db, p) = fixture("brief-race");
    let db = std::sync::Arc::new(db);
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let workers = (0..2)
        .map(|n| {
            let db = db.clone();
            let p = p.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                save(
                    &db,
                    &p,
                    "brief",
                    input(&format!("企划{n}"), 0),
                    &format!("brief-race-{n}"),
                )
            })
        })
        .collect::<Vec<_>>();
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
    assert_eq!(get(&db, &p)["revision"], 1);
}
#[test]
fn brief_versions_advance_even_when_business_timestamps_match() {
    let (db, p) = fixture("brief-same-time");
    save(&db, &p, "brief", input("原企划", 0), "brief-time-create").unwrap();
    let at = get(&db, &p)["updatedAt"].as_str().unwrap().to_string();
    db.with_transaction(|conn|{
        for n in 1..=2 {
            business::story_brief_save_in_conn(conn,"cli-novel",serde_json::from_value(json!({"title":format!("同时间{n}"),"status":"draft"})).unwrap(),Some(n),&p)?;
            conn.execute("UPDATE novel_story_briefs SET updated_at=?1 WHERE project_id='cli-novel'",[&at])?;
            conn.execute("UPDATE agent_resource_revisions SET updated_at=?1 WHERE resource_kind='novel.story_brief' AND resource_id='cli-novel'",[&at])?;
        }
        Ok(())
    }).unwrap();
    assert_eq!(get(&db, &p)["revision"], 3);
    assert!(matches!(
        save(&db, &p, "brief", input("旧", 1), "brief-same-time-stale"),
        Err(AppError::Conflict(_))
    ));
}
#[test]
fn brief_rejects_missing_version_unknown_fields_and_invalid_drafts_without_mutation() {
    let (db, p) = fixture("brief-input");
    for bad in [
        json!({"draft":{"title":"缺版本","status":"draft"}}),
        json!({"expectedRevision":0,"draft":{"title":"未知字段","status":"draft","content":"不得写正文"}}),
        json!({"expectedRevision":0,"draft":{"title":"","status":"draft"}}),
        json!({"expectedRevision":0,"draft":{"title":"错误日期","status":"draft","plannedDeadline":"2026-02-30"}}),
    ] {
        assert!(save(&db, &p, "brief", bad, "brief-bad").is_err());
    }
    assert!(snapshot(&db).brief.is_none());
    assert_eq!(snapshot(&db).brief_revision, 0);
}
#[test]
fn brief_authorization_archive_and_revoked_replay_are_enforced() {
    let (db, p) = fixture("brief-policy");
    let saved = save(&db, &p, "brief", input("可读企划", 0), "brief-policy-save")
        .unwrap()
        .data;
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at) VALUES ('private','私有','novel','active','t','t')",[])?;
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",[])?;
        Ok(())
    }).unwrap();
    assert_eq!(get(&db, &p), saved);
    assert!(novel::get_brief(&db, &p, "private").is_err());
    assert!(save(&db, &p, "brief", input("归档禁写", 1), "brief-archive").is_err());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    mcp_auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    assert!(novel::get_brief(&db, &p, "cli-novel").is_err());
    assert!(save(&db, &p, "brief", input("可读企划", 0), "brief-policy-save").is_err());
}
