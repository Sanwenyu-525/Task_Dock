//! 小说 CLI 分发的注册 Agent 写入闭环，使用真实业务事务与内存数据库。
use super::*;
#[path = "cli_novel_brief_tests.rs"]
mod brief_tests;
#[path = "cli_novel_export_tests.rs"]
mod export_tests;
#[path = "cli_novel_outline_reference_tests.rs"]
mod outline_reference_tests;
#[path = "cli_novel_outline_safety_tests.rs"]
mod outline_safety_tests;
#[path = "cli_novel_outline_tests.rs"]
mod outline_tests;
#[path = "cli_novel_plotline_safety_tests.rs"]
mod plotline_safety_tests;
#[path = "cli_novel_plotline_tests.rs"]
mod plotline_tests;
#[path = "cli_novel_scene_reference_tests.rs"]
mod scene_reference_tests;
#[path = "cli_novel_scene_safety_tests.rs"]
mod scene_safety_tests;
#[path = "cli_novel_scene_tests.rs"]
mod scene_tests;
#[path = "cli_novel_timeline_reference_tests.rs"]
mod timeline_reference_tests;
#[path = "cli_novel_timeline_safety_tests.rs"]
mod timeline_safety_tests;
#[path = "cli_novel_timeline_tests.rs"]
mod timeline_tests;

#[path = "cli_novel_arc_delete_tests.rs"]
mod arc_delete_tests;
#[path = "cli_novel_arc_tests.rs"]
mod arc_tests;
#[path = "cli_novel_continuity_reference_tests.rs"]
mod continuity_reference_tests;
#[path = "cli_novel_continuity_safety_tests.rs"]
mod continuity_safety_tests;
#[path = "cli_novel_continuity_tests.rs"]
mod continuity_tests;
#[path = "cli_novel_deletion_tests.rs"]
mod deletion_tests;
#[path = "cli_novel_manuscript_action_tests.rs"]
mod manuscript_action_tests;
#[path = "cli_novel_manuscript_tests.rs"]
mod manuscript_tests;
#[path = "cli_novel_overview_tests.rs"]
mod overview_tests;
#[path = "cli_novel_chapter_goal_tests.rs"]
mod chapter_goal_tests;
#[path = "cli_novel_process_tests.rs"]
mod process_tests;
#[path = "cli_novel_relation_delete_tests.rs"]
mod relation_delete_tests;
#[path = "cli_novel_relation_tests.rs"]
mod relation_tests;
#[path = "cli_novel_review_reference_tests.rs"]
mod review_reference_tests;
#[path = "cli_novel_review_tests.rs"]
mod review_tests;
#[path = "cli_novel_review_transaction_tests.rs"]
mod review_transaction_tests;
#[path = "cli_novel_snapshot_tests.rs"]
mod snapshot_tests;
#[path = "cli_novel_structure_tests.rs"]
mod structure_tests;
#[path = "cli_novel_thread_delete_tests.rs"]
mod thread_delete_tests;
#[path = "cli_novel_thread_policy_tests.rs"]
mod thread_policy_tests;
#[path = "cli_novel_thread_tests.rs"]
mod thread_tests;

fn fixture(suffix: &str) -> (Db, Principal) {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at) VALUES ('cli-novel','小说','novel','active','2026-01-01','2026-01-01')", [])?;
        Ok(())
    }).unwrap();
    let agent =
        crate::mcp::auth::create_agent(&db, &format!("novel-object-{suffix}"), "CLI 测试").unwrap();
    crate::mcp::auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    for capability in ["projects.read", "projects.write"] {
        crate::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
    }
    crate::mcp::auth::grant_project(&db, &agent.info.id, "cli-novel").unwrap();
    let principal = Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli);
    (db, principal)
}

fn save(
    db: &Db,
    p: &Principal,
    resource: &str,
    payload: Value,
    request: &str,
) -> AppResult<Outcome> {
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
            resource.into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            payload.to_string(),
        ],
        request,
        &store::NoGuard,
    )
}

#[test]
fn registered_novel_object_cli_create_patch_replay_and_operation_identity() {
    for resource in ["character", "worldview"] {
        let (db, p) = fixture(resource);
        let mut input = json!({"name":"原始名称"});
        if resource == "worldview" {
            input["kind"] = json!("location");
        }
        let first = save(&db, &p, resource, input.clone(), "create-one").unwrap();
        let replay = save(&db, &p, resource, input.clone(), "create-one").unwrap();
        assert_eq!(first.data, replay.data);
        let id = first.data["id"].as_str().unwrap();
        let revision = first.data["revision"].as_i64().unwrap();
        let updated = save(
            &db,
            &p,
            resource,
            json!({"id":id, "name":"更新名称", "expectedRevision":revision}),
            "update-one",
        )
        .unwrap();
        assert_eq!(updated.data["revision"], revision + 1);
        assert!(save(
            &db,
            &p,
            resource,
            json!({"id":id, "name":"过期写入", "expectedRevision":revision}),
            "stale-one"
        )
        .is_err());
        input["name"] = json!("改变同一幂等请求");
        assert!(save(&db, &p, resource, input, "create-one").is_err());
        db.with_read(|conn| {
            let mut stmt = conn.prepare("SELECT resource_kind,resource_id,project_id,revision FROM agent_operations WHERE status='committed' ORDER BY revision")?;
            let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?,row.get::<_, String>(1)?,row.get::<_, String>(2)?,row.get::<_, i64>(3)?)))?
                .collect::<Result<Vec<_>,_>>()?;
            assert_eq!(rows.len(), 2, "重放不能创建第二条提交记录");
            for row in rows {
                assert_eq!(row.0, format!("novel.{resource}"));
                assert_eq!(row.1, id);
                assert_eq!(row.2, "cli-novel");
                assert!(row.3 >= revision);
            }
            Ok(())
        }).unwrap();
    }
}

#[test]
fn novel_object_cli_rejects_unknown_payload_fields_and_archive_writes() {
    let (db, p) = fixture("denied");
    assert!(save(
        &db,
        &p,
        "character",
        json!({"name":"角色", "unrecognized":true}),
        "unknown"
    )
    .is_err());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(save(
        &db,
        &p,
        "character",
        json!({"name":"归档项目不可写"}),
        "archived"
    )
    .is_err());
}

#[path = "cli_novel_entity_delete_tests.rs"]
mod entity_delete_tests;
#[path = "cli_novel_entity_ref_safety_tests.rs"]
mod entity_ref_safety_tests;
#[path = "cli_novel_entity_ref_tests.rs"]
mod entity_ref_tests;

#[path = "cli_novel_entity_native_tests.rs"]
mod entity_native_tests;

#[path = "cli_novel_chapter_placement_tests.rs"]
mod chapter_placement_tests;

#[path = "cli_novel_projection_tests.rs"]
mod projection_tests;
