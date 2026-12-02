//! Visual Workbench P0 验收：真实 SQLite 内存库，distinct workspace/plan ID。
//!
//! 独立集成测试：不编译其他模块的 `#[cfg(test)]` 代码，避免被并行任务的
//! 测试编译错误阻塞。断言全部来自公开 API。

use rusqlite::Connection;

use task_dock_lib::collab::actor::Actor;
use task_dock_lib::collab::model::{IssueInput, VisualInput, VisualScope};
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
