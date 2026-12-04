//! 固定版本样式应用集成测试：真实 SQLite 内存库 + IPC 使用的同一服务。

use rusqlite::Connection;
use serde_json::json;

use task_dock_lib::collab::actor::Actor;
use task_dock_lib::collab::model::VisualInput;
use task_dock_lib::collab::service::Core;
use task_dock_lib::collab::visual_resources::style_apply::{apply_style, ApplyStyleInput};
use task_dock_lib::db::Db;
use task_dock_lib::error::AppError;

const WS: &str = "it-ws-style-apply";
const PLAN: &str = "it-plan-style-apply";

fn setup() -> Db {
    let db = Db::open_in_memory().expect("内存库");
    db.with_transaction(|conn: &Connection| {
        conn.execute(
            "INSERT INTO workspace_projects
             (id, name, kind, status, created_at, updated_at, description, goal)
             VALUES (?1, ?1, 'general', 'active', '2026-01-01T00:00:00Z',
                     '2026-01-01T00:00:00Z', '', '')",
            rusqlite::params![WS],
        )?;
        conn.execute(
            "INSERT INTO planning_projects
             (id, name, description, status, created_at, updated_at,
              workspace_project_id, is_active)
             VALUES (?1, ?1, '测试计划', 'in_progress', '2026-01-01T00:00:00Z',
                     '2026-01-01T00:00:00Z', ?2, 1)",
            rusqlite::params![PLAN, WS],
        )?;
        conn.execute(
            "UPDATE workspace_projects SET active_plan_id=?2 WHERE id=?1",
            rusqlite::params![WS, PLAN],
        )?;
        Ok(())
    })
    .expect("项目");
    db
}

fn input() -> VisualInput {
    VisualInput {
        title: "样式测试".into(),
        description: String::new(),
        kind: "flowchart".into(),
        source_format: "json".into(),
        source_content: json!({
            "nodes": [{"id": "n1", "label": "入库"}],
            "edges": [],
            "layout": {"direction": "LR"},
        })
        .to_string(),
        plan_id: None,
        preview_asset: None,
        authoring_mode: None,
    }
}

#[test]
fn applies_fixed_style_and_writes_version_snapshot() {
    let db = setup();
    let ui = Actor::ui();
    let doc = db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(&ui, WS, None, &input())
        })
        .expect("创建画布");
    let style_input = ApplyStyleInput {
        style_id: "taskdock-blueprint".into(),
        version: "1.0.0".into(),
        expected_revision: doc.revision,
    };
    let result = db
        .with_transaction(|conn| apply_style(conn, &ui, &doc.id, &style_input))
        .expect("应用样式");
    assert_eq!(result.document.revision, 2);
    assert_eq!(result.document.version, 2);
    let content: serde_json::Value =
        serde_json::from_str(&result.document.source_content).expect("内容 JSON");
    assert_eq!(content["stylePreset"]["id"], "taskdock-blueprint");
    assert_eq!(content["stylePreset"]["version"], "1.0.0");
    assert_eq!(content["stylePreset"]["sha256"].as_str().unwrap().len(), 64);
    assert_eq!(content["layout"]["direction"], "LR");

    let versions = db
        .with_conn(|conn| Core::new(conn).visual_versions(&ui, &doc.id, None, None))
        .expect("版本列表");
    let latest = versions.items.first().expect("最新版本");
    let snapshot: serde_json::Value = serde_json::from_str(&latest.snapshot).expect("版本快照");
    let snapshot_content: serde_json::Value =
        serde_json::from_str(snapshot["sourceContent"].as_str().expect("快照内容字符串"))
            .expect("快照内容 JSON");
    assert_eq!(snapshot_content["stylePreset"]["version"], "1.0.0");
}

#[test]
fn explicit_missing_style_version_fails_without_new_version() {
    let db = setup();
    let ui = Actor::ui();
    let doc = db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(&ui, WS, None, &input())
        })
        .expect("创建画布");
    let style_input = ApplyStyleInput {
        style_id: "taskdock-default".into(),
        version: "9.9.9".into(),
        expected_revision: doc.revision,
    };
    let err = db
        .with_transaction(|conn| apply_style(conn, &ui, &doc.id, &style_input))
        .expect_err("错误版本");
    assert!(format!("{err}").contains("RESOURCE_VERSION_NOT_FOUND"));
    let unchanged = db
        .with_conn(|conn| Core::new(conn).get_visual(&ui, &doc.id))
        .expect("读取未修改画布");
    assert_eq!((unchanged.version, unchanged.revision), (1, 1));
}

#[test]
fn rejects_stale_revision_without_overwriting_committed_style() {
    let db = setup();
    let actor = Actor::ui();
    let doc = db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(&actor, WS, None, &input())
        })
        .unwrap();
    let first = ApplyStyleInput {
        style_id: "taskdock-blueprint".into(),
        version: "1.0.0".into(),
        expected_revision: doc.revision,
    };
    let saved = db
        .with_transaction(|conn| apply_style(conn, &actor, &doc.id, &first))
        .unwrap()
        .document;
    let stale = ApplyStyleInput {
        style_id: "minimal-monochrome".into(),
        ..first
    };
    let err = db
        .with_transaction(|conn| apply_style(conn, &actor, &doc.id, &stale))
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    let live = db
        .with_conn(|conn| Core::new(conn).get_visual(&actor, &doc.id))
        .unwrap();
    assert_eq!(
        (live.version, live.revision),
        (saved.version, saved.revision)
    );
    assert_eq!(live.source_content, saved.source_content);
}
