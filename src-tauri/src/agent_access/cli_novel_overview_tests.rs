//! 注册 Agent 经 CLI 操作项目字数目标，覆盖清除后的版本和重放。
use super::*;
use crate::agent_access::domains::novel;
use crate::commands::novel_workspace as business;

fn stats(db: &Db, p: &Principal) -> Value {
    novel::overview_stats(db, p, "cli-novel").unwrap()
}

#[test]
fn zero_goal_row_keeps_raw_timestamp_revision_while_displaying_unset() {
    let (db, p) = fixture("goal-zero-row");
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_project_settings(project_id,target_words,updated_at) VALUES ('cli-novel',0,'2026-11-30T00:00:00Z')", [])?;
        crate::agent_access::domains::revision::note_ui_write(conn, "novel.project_goal", "cli-novel", "", "2026-11-30T00:00:00Z")?;
        Ok(())
    }).unwrap();
    let before = stats(&db, &p);
    assert!(before["targetWords"].is_null());
    assert_eq!(before["goalRevision"], 1, "展示未设置不能制造额外版本");
    let saved = save(
        &db,
        &p,
        "goal",
        json!({"targetWords":1,"expectedRevision":1}),
        "zero-row-save",
    )
    .unwrap();
    assert_eq!(saved.data["goalRevision"], 2);
}

#[test]
fn goal_cli_clear_retains_revision_replay_and_ui_conflict() {
    let (db, p) = fixture("goal");
    assert_eq!(stats(&db, &p)["goalRevision"], 0);
    let first = save(
        &db,
        &p,
        "goal",
        json!({"targetWords":100000,"expectedRevision":0}),
        "goal-set",
    )
    .unwrap()
    .data;
    assert_eq!(first["targetWords"], 100000);
    assert_eq!(first["goalRevision"], 1);
    business::novel_project_goal_save_impl(&db, "cli-novel", 200000).unwrap();
    assert_eq!(stats(&db, &p)["goalRevision"], 2);
    assert!(matches!(
        business::novel_project_goal_save_checked_impl(&db, "cli-novel", 999, Some(1)),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(stats(&db, &p)["targetWords"], 200000);
    assert!(matches!(
        save(
            &db,
            &p,
            "goal",
            json!({"targetWords":1,"expectedRevision":1}),
            "goal-stale"
        ),
        Err(AppError::Conflict(_))
    ));
    let clear = json!({"targetWords":0,"expectedRevision":2});
    let cleared = save(&db, &p, "goal", clear.clone(), "goal-clear")
        .unwrap()
        .data;
    assert!(cleared["targetWords"].is_null());
    assert_eq!(cleared["goalRevision"], 3);
    assert_eq!(stats(&db, &p)["goalRevision"], 3);
    let fourth = save(
        &db,
        &p,
        "goal",
        json!({"targetWords":300000,"expectedRevision":3}),
        "goal-reset",
    )
    .unwrap()
    .data;
    assert_eq!(fourth["goalRevision"], 4);
    assert_eq!(
        save(&db, &p, "goal", clear, "goal-clear").unwrap().data,
        cleared
    );
    assert_eq!(
        stats(&db, &p)["targetWords"],
        300000,
        "重放不能再次清除新目标"
    );
    assert!(save(
        &db,
        &p,
        "goal",
        json!({"targetWords":1,"expectedRevision":4}),
        "goal-clear"
    )
    .is_err());
    db.with_read(|conn| {
        let committed: i64 = conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.project_goal.save' AND status='committed'", [], |r| r.get(0))?;
        assert_eq!(committed, 3);
        let resources: i64 = conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.project_goal.save' AND status='committed' AND resource_kind='novel.project_goal' AND resource_id='cli-novel'", [], |r| r.get(0))?;
        assert_eq!(resources, committed);
        Ok(())
    }).unwrap();
}

#[test]
fn overview_goal_permissions_archive_bounds_and_required_revision() {
    let (db, p) = fixture("goal-policy");
    for payload in [
        json!({"targetWords":-1,"expectedRevision":0}),
        json!({"targetWords":50000001,"expectedRevision":0}),
        json!({"targetWords":1}),
    ] {
        assert!(save(&db, &p, "goal", payload.clone(), &payload.to_string()).is_err());
    }
    assert_eq!(stats(&db, &p)["goalRevision"], 0);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(stats(&db, &p)["chapters"], 0);
    assert!(save(
        &db,
        &p,
        "goal",
        json!({"targetWords":1,"expectedRevision":0}),
        "goal-archived"
    )
    .is_err());
    assert!(novel::overview_stats(&db, &p, "unknown-project").is_err());
    crate::mcp::permissions::revoke(&db, p.agent_row_id.as_deref().unwrap(), "projects.read", "")
        .unwrap();
    assert!(novel::overview_stats(&db, &p, "cli-novel").is_err());
}

#[test]
fn goal_completion_failure_rolls_back_settings_revision_operation_and_cache() {
    struct FailCompletion;
    impl store::WriteGuard for FailCompletion {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Err(AppError::Conflict("测试失败".into()))
        }
    }
    let (db, p) = fixture("goal-rollback");
    let input = novel::SaveGoalInput {
        target_words: 123,
        expected_revision: 0,
    };
    assert!(novel::save_goal(
        &db,
        &p,
        "cli-novel",
        input,
        "goal-rollback",
        &FailCompletion
    )
    .is_err());
    assert!(stats(&db, &p)["targetWords"].is_null());
    assert_eq!(stats(&db, &p)["goalRevision"], 0);
    assert!(save(
        &db,
        &p,
        "goal",
        json!({"targetWords":123,"expectedRevision":0}),
        "goal-rollback"
    )
    .is_ok());
}
