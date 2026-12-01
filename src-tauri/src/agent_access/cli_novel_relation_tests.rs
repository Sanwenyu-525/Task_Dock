//! 人物关系 CLI 的版本、原子重放和事务回滚。
use super::*;
use crate::commands::novel_workspace as business;

pub(super) fn pair(db: &Db, p: &Principal) -> (String, String) {
    let a = save(db, p, "character", json!({"name":"甲"}), "relation-a")
        .unwrap()
        .data;
    let b = save(db, p, "character", json!({"name":"乙"}), "relation-b")
        .unwrap()
        .data;
    (
        a["id"].as_str().unwrap().into(),
        b["id"].as_str().unwrap().into(),
    )
}

#[test]
fn relation_cli_patch_ui_conflict_replay_and_paging() {
    let (db, p) = fixture("relation");
    let (a, b) = pair(&db, &p);
    let input = json!({"fromCharacterId":a,"toCharacterId":b,"relationType":"friend","description":"旧关系"});
    let first = save(&db, &p, "relation", input.clone(), "relation-create")
        .unwrap()
        .data;
    assert_eq!(first["revision"], 1);
    let id = first["id"].as_str().unwrap();
    business::novel_character_relation_save_impl(
        &db,
        Some(id.into()),
        "cli-novel".into(),
        a.clone(),
        b.clone(),
        "friend".into(),
        "UI 更新".into(),
    )
    .unwrap();
    assert!(matches!(
        save(
            &db,
            &p,
            "relation",
            json!({"id":id,"description":"过期","expectedRevision":1}),
            "relation-stale"
        ),
        Err(AppError::Conflict(_))
    ));
    let patched = save(
        &db,
        &p,
        "relation",
        json!({"id":id,"description":"新关系","expectedRevision":2}),
        "relation-patch",
    )
    .unwrap()
    .data;
    assert_eq!(patched["revision"], 3);
    assert_eq!(patched["fromCharacterId"], a);
    assert_eq!(
        save(&db, &p, "relation", input, "relation-create")
            .unwrap()
            .data,
        first
    );
    assert!(matches!(
        business::novel_character_relation_delete_checked_impl(&db, id, Some(2)),
        Err(AppError::Conflict(_))
    ));
    save(
        &db,
        &p,
        "relation",
        json!({"fromCharacterId":b,"toCharacterId":a,"relationType":"friend"}),
        "relation-reverse",
    )
    .unwrap();
    let (rows, page) = crate::agent_access::domains::novel::list_relations(
        &db,
        &p,
        "cli-novel",
        Some(&a),
        Some(1),
        Some(1),
    )
    .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(page.total, 2);
    let current =
        crate::agent_access::domains::novel::get_relation(&db, &p, "cli-novel", id).unwrap();
    assert_eq!(current["description"], "新关系");
}

#[test]
fn relation_names_hide_foreign_characters_and_updates_require_owned_endpoints() {
    let (db, p) = fixture("relation-scope");
    let (a, b) = pair(&db, &p);
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES ('private','私有','novel','active','2026-11-30','2026-11-30')", [])?;
        conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES ('foreign-person','private','未授权姓名','2026-11-30','2026-11-30')", [])?;
        conn.execute("INSERT INTO novel_character_relations(id,project_id,from_character_id,to_character_id,relation_type,description,created_at,updated_at) VALUES ('legacy-relation','cli-novel',?1,'foreign-person','friend','','2026-11-30','2026-11-30')", [&a])?;
        Ok(())
    }).unwrap();
    let ui_rows = business::novel_character_relation_list_impl(&db, "cli-novel", None).unwrap();
    assert_eq!(ui_rows[0].to_name, "", "旧 UI 查询也不能暴露外项目人物名称");
    let row =
        crate::agent_access::domains::novel::get_relation(&db, &p, "cli-novel", "legacy-relation")
            .unwrap();
    assert_eq!(row["toName"], "");
    assert_eq!(row["revision"], 0);
    assert!(save(
        &db,
        &p,
        "relation",
        json!({"fromCharacterId":a,"toCharacterId":"foreign-person","relationType":"enemy"}),
        "relation-foreign"
    )
    .is_err());
    let fixed = save(
        &db,
        &p,
        "relation",
        json!({"id":"legacy-relation","toCharacterId":b,"expectedRevision":0}),
        "relation-repair",
    )
    .unwrap()
    .data;
    assert_eq!(fixed["revision"], 1);
    assert_eq!(fixed["toName"], "乙");
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(crate::agent_access::domains::novel::get_relation(
        &db,
        &p,
        "cli-novel",
        "legacy-relation"
    )
    .is_ok());
    assert!(save(
        &db,
        &p,
        "relation",
        json!({"id":"legacy-relation","description":"禁止","expectedRevision":1}),
        "relation-archived"
    )
    .is_err());
}

#[test]
fn relation_completion_failure_rolls_back_business_version_and_operation() {
    use crate::agent_access::domains::novel;
    struct Fail;
    impl store::WriteGuard for Fail {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Err(AppError::Conflict("事务收尾失败".into()))
        }
    }
    let (db, p) = fixture("relation-rollback");
    let (a, b) = pair(&db, &p);
    let input = json!({"fromCharacterId":a,"toCharacterId":b,"relationType":"friend"});
    assert!(novel::save_relation(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input.clone()).unwrap(),
        "relation-rollback",
        &Fail
    )
    .is_err());
    db.with_read(|conn| {
        let count:i64=conn.query_row("SELECT COUNT(*) FROM novel_character_relations",[],|r|r.get(0))?; assert_eq!(count,0);
        let versions:i64=conn.query_row("SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.character_relation'",[],|r|r.get(0))?; assert_eq!(versions,0);
        let committed:i64=conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.character_relation.save' AND status='committed'",[],|r|r.get(0))?; assert_eq!(committed,0); Ok(())
    }).unwrap();
    assert!(save(&db, &p, "relation", input, "relation-rollback").is_ok());
}
