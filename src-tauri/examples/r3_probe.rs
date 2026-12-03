//! 临时第三轮资源探针：验证项目详情资源在授权前后的实际返回。
use serde_json::json;

fn main() {
    let dir = std::env::temp_dir().join(format!("td-r3-probe-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = task_dock_lib::db::Db::open(&dir.join("task-dock.db")).unwrap();
    let created = task_dock_lib::mcp::auth::create_agent(&db, "probe-agent", "探针").unwrap();
    task_dock_lib::mcp::auth::set_agent_scope(&db, &created.info.id, "project_rw").unwrap();
    task_dock_lib::mcp::permissions::grant(&db, &created.info.id, "projects.read", "").unwrap();
    task_dock_lib::mcp::permissions::grant(&db, &created.info.id, "context.read", "").unwrap();
    let root = "C:\\secret\\taskdock-project";
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO workspace_projects
               (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at,
                active_plan_id)
             VALUES ('proj-secret', '秘密项目', 'general', 'active', ?1, NULL, '',
                     '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'proj-secret')",
            rusqlite::params![root],
        )
        .map_err(task_dock_lib::error::AppError::from)?;
        c.execute(
            "INSERT INTO planning_projects
               (id, name, workspace_project_id, revision, created_at, updated_at)
             VALUES ('proj-secret', '秘密项目', 'proj-secret', 1,
                     '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .map_err(task_dock_lib::error::AppError::from)
    })
    .unwrap();
    let principal = task_dock_lib::agent_access::Principal::agent(
        created.info.id.clone(),
        created.info.agent_id.clone(),
        task_dock_lib::agent_access::Source::Mcp,
    );
    let uri = "taskdock://projects/proj-secret";
    let before = task_dock_lib::agent_access::mcp_tools::read_resource(&db, &principal, uri);
    println!("BEFORE={before:?}");
    let grant = task_dock_lib::mcp::auth::grant_project(&db, &created.info.id, "proj-secret");
    println!("GRANT={grant:?}");
    let after = task_dock_lib::agent_access::mcp_tools::read_resource(&db, &principal, uri);
    println!("AFTER={after:?}");
    let value = after.unwrap();
    println!(
        "CONTENT0={}",
        serde_json::to_string_pretty(&value["contents"][0]).unwrap()
    );
    let _ = json!({});
}
