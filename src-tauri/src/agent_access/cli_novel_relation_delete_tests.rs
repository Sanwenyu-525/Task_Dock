//! 关系解除的确认、阶段变化指纹、原子重放与回滚。
use super::relation_tests::pair;
use super::*;
use crate::agent_access::domains::novel;

fn setup(suffix: &str) -> (Db, Principal, String) {
    let (db, p) = fixture(suffix);
    let (a, b) = pair(&db, &p);
    let row = save(
        &db,
        &p,
        "relation",
        json!({"fromCharacterId":a,"toCharacterId":b,"relationType":"friend"}),
        "delete-relation-create",
    )
    .unwrap()
    .data;
    let id = row["id"].as_str().unwrap().to_string();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_relation_stages(id,project_id,relation_id,label,relation_type,change_reason,created_at,updated_at) VALUES ('stage','cli-novel',?1,'阶段','friend','旧','2026-11-30','2026-11-30')",[&id])?;
        Ok(())
    }).unwrap();
    (db, p, id)
}
fn payload(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"],"expectedRevision":preview["target"]["revision"],
        "previewHash":preview["previewHash"],"confirm":true})
}
fn remove(db: &Db, p: &Principal, input: &Value, request: &str) -> AppResult<Outcome> {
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
            "relation".into(),
            "delete".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            input.to_string(),
        ],
        request,
        &store::NoGuard,
    )
}

#[test]
fn relation_delete_confirms_full_stage_fingerprint_and_replays_without_deleting_people() {
    let (db, p, id) = setup("relation-delete");
    let first = novel::preview_relation_deletion(&db, &p, "cli-novel", &id).unwrap();
    assert_eq!(first["impact"]["relationStages"], 1);
    let mut unconfirmed = payload(&first);
    unconfirmed["confirm"] = json!(false);
    assert!(matches!(
        remove(&db, &p, &unconfirmed, "relation-unconfirmed"),
        Err(AppError::Validation(_))
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_relation_stages SET change_reason='新' WHERE id='stage'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        remove(&db, &p, &payload(&first), "relation-stale-stage"),
        Err(AppError::Conflict(_))
    ));
    let second = novel::preview_relation_deletion(&db, &p, "cli-novel", &id).unwrap();
    assert_eq!(first["target"]["revision"], second["target"]["revision"]);
    assert_ne!(first["previewHash"], second["previewHash"]);
    let input = payload(&second);
    let deleted = remove(&db, &p, &input, "relation-delete").unwrap().data;
    assert_eq!(deleted["deleted"], true);
    assert_eq!(deleted["revision"], 2);
    assert_eq!(
        remove(&db, &p, &input, "relation-delete").unwrap().data,
        deleted
    );
    assert!(novel::get_relation(&db, &p, "cli-novel", &id).is_err());
    db.with_read(|conn| {
        for table in ["novel_character_relations", "novel_relation_stages"] {
            let count: i64 =
                conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
            assert_eq!(count, 0);
        }
        let people: i64 =
            conn.query_row("SELECT COUNT(*) FROM novel_characters", [], |r| r.get(0))?;
        assert_eq!(people, 2);
        Ok(())
    })
    .unwrap();
}

#[test]
fn relation_delete_response_failure_rolls_back_stages_revision_and_operation() {
    struct FailResponse;
    impl store::WriteGuard for FailResponse {
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
            Err(AppError::Conflict("响应失败".into()))
        }
    }
    let (db, p, id) = setup("relation-delete-rollback");
    let preview = novel::preview_relation_deletion(&db, &p, "cli-novel", &id).unwrap();
    let input = payload(&preview);
    assert!(novel::delete_relation(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input.clone()).unwrap(),
        "relation-delete-rollback",
        &FailResponse
    )
    .is_err());
    assert_eq!(
        novel::get_relation(&db, &p, "cli-novel", &id).unwrap()["revision"],
        1
    );
    db.with_read(|conn| {
        let stages:i64=conn.query_row("SELECT COUNT(*) FROM novel_relation_stages",[],|r|r.get(0))?;assert_eq!(stages,1);
        let committed:i64=conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.character_relation.delete' AND status='committed'",[],|r|r.get(0))?;assert_eq!(committed,0);Ok(())
    }).unwrap();
    assert!(remove(&db, &p, &input, "relation-delete-rollback").is_ok());
}

#[test]
fn relation_delete_requires_write_capability_and_active_project() {
    let (db, p, id) = setup("relation-delete-policy");
    let preview = novel::preview_relation_deletion(&db, &p, "cli-novel", &id).unwrap();
    let agent = p.agent_row_id.as_deref().unwrap();
    crate::mcp::permissions::revoke(&db, agent, "projects.write", "").unwrap();
    let denied = remove(&db, &p, &payload(&preview), "relation-delete-no-write")
        .err()
        .expect("撤销写能力必须拒绝解除");
    assert_eq!(crate::agent_access::error_code(&denied), "FORBIDDEN");
    assert_eq!(
        novel::get_relation(&db, &p, "cli-novel", &id).unwrap()["revision"],
        1
    );
    crate::mcp::permissions::grant(&db, agent, "projects.write", "").unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(novel::preview_relation_deletion(&db, &p, "cli-novel", &id).is_ok());
    assert!(matches!(
        remove(&db, &p, &payload(&preview), "relation-delete-archived"),
        Err(AppError::Forbidden(_))
    ));
}
