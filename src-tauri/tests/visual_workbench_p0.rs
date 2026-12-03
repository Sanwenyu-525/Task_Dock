//! Visual Workbench P0 验收：真实 SQLite 内存库，distinct workspace/plan ID。
//!
//! 独立集成测试：不编译其他模块的 `#[cfg(test)]` 代码，避免被并行任务的
//! 测试编译错误阻塞。断言全部来自公开 API。

use rusqlite::Connection;

use task_dock_lib::collab::actor::Actor;
use task_dock_lib::collab::model::{IssueInput, VisualInput, VisualPatch, VisualScope};
use task_dock_lib::collab::service::Core;
use task_dock_lib::db::Db;
use task_dock_lib::error::AppError;
use task_dock_lib::mcp::auth::{McpAgentRow, McpScope};

const WS: &str = "it-ws-visual-p0";
const PLAN: &str = "it-plan-visual-p0";
const PLAN_B: &str = "it-plan-visual-p0-b";
const WS2: &str = "it-ws-visual-p0-other";
const PLAN2: &str = "it-plan-visual-p0-other";

fn setup() -> Db {
    let db = Db::open_in_memory().expect("内存库");
    db.with_transaction(|conn: &Connection| {
        for (workspace, active_plan) in [(WS, PLAN), (WS2, PLAN2)] {
            conn.execute(
                "INSERT INTO workspace_projects
                 (id, name, kind, status, created_at, updated_at, description, goal)
                 VALUES (?1, ?1, 'general', 'active', '2026-01-01T00:00:00Z',
                         '2026-01-01T00:00:00Z', '', '')",
                rusqlite::params![workspace],
            )?;
            conn.execute(
                "INSERT INTO planning_projects
                 (id, name, description, status, created_at, updated_at,
                  workspace_project_id, is_active)
                 VALUES (?1, ?1, '测试计划', 'in_progress', '2026-01-01T00:00:00Z',
                         '2026-01-01T00:00:00Z', ?2, 1)",
                rusqlite::params![active_plan, workspace],
            )?;
            conn.execute(
                "UPDATE workspace_projects SET active_plan_id=?2 WHERE id=?1",
                rusqlite::params![workspace, active_plan],
            )?;
        }
        conn.execute(
            "INSERT INTO planning_projects
             (id, name, description, status, created_at, updated_at,
              workspace_project_id, is_active)
             VALUES (?1, '计划 B', '', 'planning', '2026-01-01T00:00:00Z',
                     '2026-01-01T00:00:00Z', ?2, 0)",
            rusqlite::params![PLAN_B, WS],
        )?;
        Ok(())
    })
    .expect("项目结构");
    db
}

fn graphic(title: &str) -> VisualInput {
    VisualInput {
        title: title.to_string(),
        description: String::new(),
        kind: "flowchart".to_string(),
        source_format: "mermaid".to_string(),
        source_content: "graph TD\n A[开始] --> B[结束]".to_string(),
        plan_id: None,
        preview_asset: None,
        authoring_mode: None,
    }
}

fn feature(title: &str) -> IssueInput {
    IssueInput {
        kind: "feature".to_string(),
        title: title.to_string(),
        description: "P0 验收".to_string(),
        acceptance: "通过".to_string(),
        ..Default::default()
    }
}

fn scope(db: &Db) -> VisualScope {
    db.with_conn(|conn| Core::new(conn).resolve_visual_scope(&Actor::ui(), WS))
        .expect("解析项目根")
}

#[test]
fn p0_scope_resolves_active_plan_and_blocks_archived_writes() {
    let db = setup();
    let ui = Actor::ui();
    let s = scope(&db);
    assert_eq!(s.workspace_project_id, WS);
    assert_eq!(s.planning_project_id, PLAN);
    assert!(!s.archived);

    let readable = db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(&ui, WS, None, &graphic("归档前"))
        })
        .expect("归档前创建");
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            rusqlite::params![WS],
        )?;
        Ok(())
    })
    .expect("归档");
    let err = db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(&ui, WS, None, &graphic("归档后"))
        })
        .expect_err("归档后禁止写入");
    assert!(matches!(err, AppError::Forbidden(_)), "{err:?}");

    let loaded = db
        .with_conn(|conn| Core::new(conn).get_visual_in_workspace(&ui, WS, &readable.id))
        .expect("归档项目仍可读");
    assert_eq!(loaded.id, readable.id);
}

#[test]
fn p0_dual_ids_and_cross_plan_aggregation() {
    let db = setup();
    let ui = Actor::ui();
    let legacy = db
        .with_transaction(|conn| Core::new(conn).create_visual(&ui, PLAN, &graphic("旧入口")))
        .expect("旧入口");
    assert_eq!(legacy.project_id, PLAN);
    assert_eq!(legacy.workspace_project_id, WS);
    assert_ne!(legacy.project_id, legacy.workspace_project_id);

    let via_ws = db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(&ui, WS, Some(PLAN_B), &graphic("新入口"))
        })
        .expect("新入口");
    assert_eq!(via_ws.project_id, PLAN_B);
    assert_eq!(via_ws.workspace_project_id, WS);

    let page = db
        .with_conn(|conn| Core::new(conn).list_visuals_in_workspace(&ui, WS, None, None, None))
        .expect("聚合列表");
    assert_eq!(page.items.len(), 2, "两个计划应聚合到同一项目根");

    let err = db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(&ui, WS2, Some(PLAN), &graphic("错配"))
        })
        .expect_err("双 ID 错配必须拒绝");
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
}

#[test]
fn p0_links_are_whitelisted_scoped_and_idempotent() {
    let db = setup();
    let ui = Actor::ui();
    let issue = db
        .with_transaction(|conn| Core::new(conn).create_issue(&ui, PLAN, &feature("关联需求")))
        .expect("需求");
    let doc = db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(&ui, WS, None, &graphic("关联图"))
        })
        .expect("文档");

    let link = db
        .with_transaction(|conn| {
            Core::new(conn).add_visual_link(
                &ui,
                &doc.id,
                "issue",
                &issue.issue.id,
                Some("implements"),
            )
        })
        .expect("新增关联");
    assert_eq!(link.workspace_project_id, WS);
    let replay = db
        .with_transaction(|conn| {
            Core::new(conn).add_visual_link(
                &ui,
                &doc.id,
                "issue",
                &issue.issue.id,
                Some("implements"),
            )
        })
        .expect("幂等");
    assert_eq!(replay.id, link.id);

    let other = db
        .with_transaction(|conn| Core::new(conn).create_issue(&ui, PLAN2, &feature("外部需求")))
        .expect("外部需求");
    let err = db
        .with_transaction(|conn| {
            Core::new(conn).add_visual_link(&ui, &doc.id, "issue", &other.issue.id, None)
        })
        .expect_err("跨项目关联必须拒绝");
    assert!(matches!(err, AppError::Forbidden(_)), "{err:?}");

    let links = db
        .with_conn(|conn| Core::new(conn).visual_links(&ui, &doc.id))
        .expect("列表");
    assert_eq!(links.len(), 1);
    let removed = db
        .with_transaction(|conn| Core::new(conn).remove_visual_link(&ui, &link.id))
        .expect("删除");
    assert_eq!(removed.id, link.id);
}

#[test]
fn p0_agent_grant_is_checked_on_workspace_root() {
    let db = setup();
    let granted = McpAgentRow {
        row_id: "it-agent-granted".to_string(),
        agent_id: "it-agent-granted-id".to_string(),
        display_name: "Granted".to_string(),
        scope: McpScope::ProjectRw,
    };
    let denied = McpAgentRow {
        row_id: "it-agent-denied".to_string(),
        agent_id: "it-agent-denied-id".to_string(),
        display_name: "Denied".to_string(),
        scope: McpScope::ProjectRw,
    };
    for (row, project) in [(&granted, WS), (&denied, WS2)] {
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO mcp_agents (id, agent_id, display_name, token_hash, scope, created_at, updated_at)
                 VALUES (?1,?2,?3,'hash','project_rw','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                rusqlite::params![row.row_id, row.agent_id, row.display_name],
            )?;
            conn.execute(
                "INSERT INTO mcp_agent_grants (id, agent_row_id, project_id, created_at)
                 VALUES (?1,?2,?3,'2026-01-01T00:00:00Z')",
                rusqlite::params![format!("g-{}", row.row_id), row.row_id, project],
            )?;
            Ok(())
        })
        .expect("agent");
    }

    let granted_actor = Actor::agent(&granted, "mcp");
    let doc = db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(&granted_actor, WS, None, &graphic("授权"))
        })
        .expect("授权可写");
    let denied_actor = Actor::agent(&denied, "mcp");
    let err = db
        .with_transaction(|conn| {
            Core::new(conn).get_visual_in_workspace(&denied_actor, WS, &doc.id)
        })
        .expect_err("未授权必须拒绝");
    assert!(matches!(err, AppError::Forbidden(_)), "{err:?}");
}

#[test]
fn catalog_mcp_checks_root_grant_and_pins_resource_versions() {
    use serde_json::{json, Value};
    use std::sync::Arc;
    use task_dock_lib::mcp::protocol::ERR_FORBIDDEN;
    use task_dock_lib::mcp::tools::{run_tool_call, tool_defs, ToolCtx};

    const LIST: &str = "taskdock_collab_list_visual_resources";
    const GET: &str = "taskdock_collab_get_visual_resource";
    for name in [LIST, GET] {
        let def = tool_defs().iter().find(|tool| tool.name == name).unwrap();
        assert!(!def.write);
    }

    let db = Arc::new(setup());
    let agent = McpAgentRow {
        row_id: "catalog-readonly".into(),
        agent_id: "catalog-reader".into(),
        display_name: "Catalog reader".into(),
        scope: McpScope::ReadOnly,
    };
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO mcp_agents (id, agent_id, display_name, token_hash, scope, created_at, updated_at)
             VALUES (?1,?2,?3,'hash','readonly','2026-01-01','2026-01-01')",
            rusqlite::params![agent.row_id, agent.agent_id, agent.display_name],
        )?;
        conn.execute(
            "INSERT INTO mcp_agent_grants (id, agent_row_id, project_id, created_at)
             VALUES ('catalog-grant',?1,?2,'2026-01-01')",
            rusqlite::params![agent.row_id, WS],
        )?;
        Ok(())
    }).unwrap();
    let ctx = ToolCtx {
        db,
        agent,
        emit: Arc::new(|_| {}),
    };
    fn payload(result: &Value) -> Value {
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
    }

    let list = run_tool_call(
        &ctx,
        LIST,
        &json!({
            "workspace_project_id": WS, "kind": "template", "search": "bug-diagnosis",
            "scope": "all", "page_size": 1
        }),
    )
    .unwrap();
    assert_eq!(list["isError"], false);
    let list = payload(&list);
    assert_eq!(list["total"], 1);
    assert_eq!(list["items"][0]["id"], "bug-diagnosis");
    assert!(list["items"][0].get("content").is_none());

    let resource = run_tool_call(
        &ctx,
        GET,
        &json!({
            "workspace_project_id": WS, "resource_id": "bug-diagnosis", "version": "1.0.0"
        }),
    )
    .unwrap();
    assert_eq!(resource["isError"], false);
    let resource = payload(&resource);
    assert_eq!(resource["content"]["kind"], "flowchart");
    assert_eq!(resource["contentSha256"], list["items"][0]["contentSha256"]);

    let wrong_version = run_tool_call(
        &ctx,
        GET,
        &json!({
            "workspace_project_id": WS, "resource_id": "bug-diagnosis", "version": "9.9.9"
        }),
    )
    .unwrap();
    assert_eq!(wrong_version["isError"], true);
    assert!(payload(&wrong_version)["message"]
        .as_str()
        .unwrap()
        .contains("RESOURCE_VERSION_NOT_FOUND"));

    for root in [WS2, PLAN, "missing-workspace"] {
        for name in [LIST, GET] {
            let denied = run_tool_call(
                &ctx,
                name,
                &json!({
                    "workspace_project_id": root, "resource_id": "bug-diagnosis"
                }),
            )
            .expect_err("other, missing and legacy roots must all be denied");
            assert_eq!(denied.code, ERR_FORBIDDEN);
        }
    }
}

#[test]
fn pinned_template_creation_is_audited_and_mcp_rechecks_replay_access() {
    use serde_json::{json, Value};
    use std::sync::Arc;
    use task_dock_lib::collab::visual_resources::create::{
        create_from_template, TemplateCanvasInput,
    };
    use task_dock_lib::mcp::protocol::ERR_FORBIDDEN;
    use task_dock_lib::mcp::tools::{run_tool_call, ToolCtx};

    const CREATE: &str = "taskdock_collab_create_visual_from_template";
    let db = Arc::new(setup());
    let agent = McpAgentRow {
        row_id: "template-agent".into(),
        agent_id: "template-agent-id".into(),
        display_name: "Template agent".into(),
        scope: McpScope::ProjectRw,
    };
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO mcp_agents (id, agent_id, display_name, token_hash, scope, created_at, updated_at)
             VALUES (?1,?2,?3,'hash','project_rw','2026-01-01','2026-01-01')",
            rusqlite::params![agent.row_id, agent.agent_id, agent.display_name],
        )?;
        conn.execute(
            "INSERT INTO mcp_agent_grants (id, agent_row_id, project_id, created_at)
             VALUES ('template-grant',?1,?2,'2026-01-01')",
            rusqlite::params![agent.row_id, WS],
        )?;
        Ok(())
    }).unwrap();
    let ctx = ToolCtx {
        db: db.clone(),
        agent,
        emit: Arc::new(|_| {}),
    };
    let input = TemplateCanvasInput {
        template_id: "product-dashboard-wireframe".into(),
        version: "1.0.0".into(),
        title: None,
    };
    let ui = db
        .with_transaction(|conn| create_from_template(conn, &Actor::ui(), WS, &input))
        .unwrap();
    assert_eq!(ui.document.kind, "prototype");
    assert_eq!(ui.document.title, ui.template.name);
    assert_eq!(ui.document.workspace_project_id, WS);

    let args = json!({"workspace_project_id":WS,"template_id":"bug-diagnosis","version":"1.0.0","title":"诊断","requestId":"create-once"});
    let mut invalid = args.clone();
    invalid["version"] = json!("9.9.9");
    invalid["requestId"] = json!("invalid-version");
    assert_eq!(
        run_tool_call(&ctx, CREATE, &invalid).unwrap()["isError"],
        true
    );
    let mut cross = args.clone();
    cross["workspace_project_id"] = json!(WS2);
    assert_eq!(
        run_tool_call(&ctx, CREATE, &cross).unwrap_err().code,
        ERR_FORBIDDEN
    );

    let fresh = run_tool_call(&ctx, CREATE, &args).unwrap();
    assert_eq!(fresh["isError"], false, "{fresh}");
    let replay = run_tool_call(&ctx, CREATE, &args).unwrap();
    let parse = |result: &Value| -> Value {
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
    };
    let result = parse(&fresh);
    let id = result["document"]["id"].as_str().unwrap();
    assert_eq!(parse(&replay)["document"]["id"], id);
    assert_eq!(result["document"]["authoringMode"], "agent_authored");
    assert_eq!(result["template"]["version"], "1.0.0");
    let origin = json!({
        "id": "bug-diagnosis",
        "version": "1.0.0",
        "sha256": result["template"]["contentSha256"],
    });
    assert_eq!(result["document"]["templateOrigin"], origin);
    assert_eq!(parse(&replay)["document"]["templateOrigin"], origin);
    let get_args = json!({"document_id": id});
    let get = "taskdock_collab_get_visualization";
    assert_eq!(
        parse(&run_tool_call(&ctx, get, &get_args).unwrap())["templateOrigin"],
        origin
    );

    db.with_transaction(|conn| {
        let core = Core::new(conn);
        let actor = Actor::ui();
        let ui_read = core.get_visual_in_workspace(&actor, WS, &ui.document.id)?;
        assert_eq!(
            ui_read.template_origin.unwrap().sha256,
            ui.template.content_sha256
        );
        assert!(core.get_visual_in_workspace(&actor, WS2, id).is_err());
        let doc = core.get_visual_in_workspace(&actor, WS, id)?;
        let patch = VisualPatch {
            title: Some("edited".into()),
            ..Default::default()
        };
        let edited = core.update_visual(&actor, id, doc.revision, &patch, "rename")?;
        assert_eq!(serde_json::to_value(edited)?["templateOrigin"], origin);
        Ok(())
    })
    .unwrap();
    assert_eq!(
        parse(&run_tool_call(&ctx, get, &get_args).unwrap())["templateOrigin"],
        origin
    );

    db.with_transaction(|conn| {
        let count: i64 = conn.query_row("SELECT count(*) FROM collab_visual_docs", [], |row| row.get(0))?;
        assert_eq!(count, 2);
        let audit: String = conn.query_row(
            "SELECT detail_json FROM collab_audit WHERE entity_id=?1 AND action='create_from_template'",
            [id], |row| row.get(0),
        )?;
        let audit: Value = serde_json::from_str(&audit)?;
        assert_eq!(audit["templateId"], "bug-diagnosis");
        assert_eq!(audit["contentSha256"], result["template"]["contentSha256"]);
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1", [WS])?;
        Ok(())
    }).unwrap();
    assert_eq!(
        run_tool_call(&ctx, CREATE, &args).unwrap_err().code,
        ERR_FORBIDDEN
    );

    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id=?1",
            [WS],
        )?;
        let core = Core::new(conn);
        let manual =
            core.create_visual_in_workspace(&Actor::ui(), WS, Some(PLAN), &graphic("manual"))?;
        let reopened = core.get_visual_in_workspace(&Actor::ui(), WS, &manual.id)?;
        assert!(serde_json::to_value(reopened)?
            .get("templateOrigin")
            .is_none());
        conn.execute("DELETE FROM mcp_agent_grants WHERE id='template-grant'", [])?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        run_tool_call(&ctx, CREATE, &args).unwrap_err().code,
        ERR_FORBIDDEN
    );
    assert_eq!(
        run_tool_call(&ctx, get, &get_args).unwrap_err().code,
        ERR_FORBIDDEN
    );
}
