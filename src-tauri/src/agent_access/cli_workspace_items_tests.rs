//! 公共事项真实 CLI 分发与事务回归；覆盖小说及原 Development 别名。
#[path = "cli_workspace_items_deletion_tests.rs"]
mod deletion;

use super::super::*;
use crate::commands::project_workspace::{
    workspace_item_list_impl, workspace_item_save_checked_impl,
};

fn fixture() -> (Db, Principal) {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        for (id, kind) in [("n", "novel"), ("d", "development"), ("g", "game"), ("c", "ai_comic"), ("p", "general"), ("other", "novel")] {
            conn.execute("INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at) VALUES (?1,?1,?2,'active','2026-01-01','2026-01-01')", rusqlite::params![id,kind])?;
        }
        Ok(())
    }).unwrap();
    let agent =
        crate::mcp::auth::create_agent(&db, "workspace-items-test", "公共事项测试").unwrap();
    crate::mcp::auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    for capability in ["projects.read", "projects.write"] {
        crate::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
    }
    for id in ["n", "d", "g", "c", "p"] {
        crate::mcp::auth::grant_project(&db, &agent.info.id, id).unwrap();
    }
    (
        db,
        Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli),
    )
}
fn run(db: &Db, p: &Principal, args: Vec<String>, request: &str) -> AppResult<Outcome> {
    let cli = Cli {
        json: true,
        limit: 1,
        offset: 0,
        fields: Vec::new(),
    };
    execute_with_request(db, p, &cli, args, request, &store::NoGuard)
}
fn save(db: &Db, p: &Principal, project: &str, input: Value, request: &str) -> AppResult<Value> {
    run(
        db,
        p,
        vec![
            "project".into(),
            "item".into(),
            "save".into(),
            "--project-id".into(),
            project.into(),
            "--payload".into(),
            input.to_string(),
        ],
        request,
    )
    .map(|o| o.data)
}
fn read(db: &Db, p: &Principal, project: &str, action: &str, flags: &[&str]) -> AppResult<Outcome> {
    let mut args = vec![
        "project".into(),
        "item".into(),
        action.into(),
        "--project-id".into(),
        project.into(),
    ];
    args.extend(flags.iter().map(|s| s.to_string()));
    run(db, p, args, "read")
}

#[test]
fn common_items_support_all_project_kinds_and_keep_development_gate() {
    let (db, p) = fixture();
    for project in ["n", "d", "g", "c", "p"] {
        let first = save(
            &db,
            &p,
            project,
            json!({"title":"CLI 事项","stage":"章节","metadata_json":"{\"priority\":1}"}),
            &format!("create-{project}"),
        )
        .unwrap();
        assert_eq!(first["projectId"], project);
        assert_eq!(first["revision"], 1);
        let id = first["id"].as_str().unwrap();
        let row = read(&db, &p, project, "get", &["--item-id", id])
            .unwrap()
            .data;
        assert_eq!(row["title"], "CLI 事项");
        assert_eq!(row["revision"], 1);
        assert_eq!(workspace_item_list_impl(&db, project).unwrap()[0].id, id);
    }
    let args = vec![
        "development".into(),
        "item".into(),
        "list".into(),
        "--project-id".into(),
        "n".into(),
    ];
    assert!(run(&db, &p, args, "dev-gate")
        .err()
        .unwrap()
        .user_message()
        .contains("项目类型不匹配"));
}

#[test]
fn common_item_ui_cli_versions_and_patch_fields_are_shared() {
    let (db, p) = fixture();
    let first = save(
        &db,
        &p,
        "n",
        json!({"title":"起稿","stage":"章节","metadata_json":"{\"keep\":true}"}),
        "create",
    )
    .unwrap();
    let id = first["id"].as_str().unwrap();
    let ui = workspace_item_save_checked_impl(
        &db,
        Some(id.into()),
        "n".into(),
        None,
        "桌面修改".into(),
        Some("章节".into()),
        Some("doing".into()),
        Some(1),
        Some("{\"keep\":true}".into()),
        Some(1),
    )
    .unwrap();
    assert_eq!(ui.revision, 2);
    assert!(matches!(
        save(
            &db,
            &p,
            "n",
            json!({"id":id,"title":"过期草稿","expected_revision":1}),
            "stale"
        ),
        Err(AppError::Conflict(_))
    ));
    assert!(save(
        &db,
        &p,
        "n",
        json!({"id":id,"title":"无版本"}),
        "missing-version"
    )
    .is_err());
    let fresh = save(
        &db,
        &p,
        "n",
        json!({"id":id,"status":"done","expected_revision":2}),
        "fresh",
    )
    .unwrap();
    assert_eq!(fresh["revision"], 3);
    assert_eq!(fresh["item"]["title"], "桌面修改");
    assert_eq!(fresh["item"]["metadataJson"], "{\"keep\":true}");
    let cleared = save(
        &db,
        &p,
        "n",
        json!({"id":id,"stage":null,"metadata_json":null,"expected_revision":3}),
        "clear",
    )
    .unwrap();
    assert_eq!(cleared["item"]["stage"], "");
    assert_eq!(cleared["item"]["metadataJson"], "{}");
}

#[test]
fn common_item_replay_writes_once_and_rechecks_current_grants() {
    let (db, p) = fixture();
    let payload = json!({"title":"一次写入"});
    let first = save(&db, &p, "n", payload.clone(), "idem").unwrap();
    assert_eq!(save(&db, &p, "n", payload, "idem").unwrap(), first);
    assert!(save(&db, &p, "n", json!({"title":"换内容"}), "idem").is_err());
    assert_eq!(workspace_item_list_impl(&db, "n").unwrap().len(), 1);
    let ops = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM agent_operations WHERE action='workspace.item.save'",
                [],
                |row| row.get::<_, i64>(0),
            )?)
        })
        .unwrap();
    assert_eq!(ops, 1);
    let row = p.agent_row_id.as_deref().unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM mcp_agent_grants WHERE agent_row_id=?1 AND project_id='n'",
            [row],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(save(&db, &p, "n", json!({"title":"一次写入"}), "idem").is_err());
}

#[test]
fn common_items_filter_pagination_and_ownership_are_enforced() {
    let (db, p) = fixture();
    let parent = save(
        &db,
        &p,
        "n",
        json!({"title":"父事项","stage":"卷"}),
        "parent",
    )
    .unwrap();
    let id = parent["id"].as_str().unwrap();
    save(
        &db,
        &p,
        "n",
        json!({"title":"第一章","parent_id":id,"stage":"章节"}),
        "child",
    )
    .unwrap();
    save(
        &db,
        &p,
        "n",
        json!({"title":"第二章","parent_id":id,"stage":"章节"}),
        "child2",
    )
    .unwrap();
    let page = read(
        &db,
        &p,
        "n",
        "list",
        &["--parent-id", id, "--stage", "章节", "--status", "todo"],
    )
    .unwrap();
    assert_eq!(page.data.as_array().unwrap().len(), 1);
    assert_eq!(page.page.unwrap().total, 2);
    assert!(read(&db, &p, "d", "get", &["--item-id", id]).is_err());
    assert!(read(&db, &p, "other", "list", &[]).is_err());
    assert!(save(
        &db,
        &p,
        "d",
        json!({"title":"跨项目父级","parent_id":id}),
        "foreign-parent"
    )
    .is_err());
    assert!(save(
        &db,
        &p,
        "d",
        json!({"id":id,"title":"跨项目事项","expected_revision":1}),
        "foreign-item"
    )
    .is_err());
}

#[test]
fn common_items_readonly_archived_and_bad_arguments_do_not_write() {
    let (db, p) = fixture();
    let mut readonly = p.clone();
    readonly.read_only = true;
    assert!(save(&db, &readonly, "n", json!({"title":"只读"}), "ro").is_err());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='n'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(read(&db, &p, "n", "list", &[]).is_ok());
    assert!(save(&db, &p, "n", json!({"title":"归档"}), "archived").is_err());
    let bad = vec![
        "project".into(),
        "item".into(),
        "save".into(),
        "--project-id".into(),
        "d".into(),
        "--payload".into(),
        "{\"title\":\"不能写\"}".into(),
        "--typo".into(),
    ];
    assert!(run(&db, &p, bad, "bad").is_err());
    assert!(workspace_item_list_impl(&db, "d").unwrap().is_empty());
    let args = vec![
        "project".into(),
        "item".into(),
        "save".into(),
        "--project-id".into(),
        "d".into(),
    ];
    assert_eq!(classify_cli_write(&args).unwrap().0, "workspace.item.save");
}

#[test]
fn common_item_equals_flags_keep_resource_and_project_hints() {
    let args = vec![
        "project".into(),
        "item".into(),
        "save".into(),
        "--project-id=n".into(),
        "--payload={\"id\":\"i\"}".into(),
    ];
    assert_eq!(flag_value(&args, "--project-id").as_deref(), Some("n"));
    assert_eq!(classify_cli_write(&args).unwrap().2, "i");
}
