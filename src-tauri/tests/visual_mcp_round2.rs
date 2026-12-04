//! Second-round MCP acceptance on migrated SQLite, exercising the public dispatcher.

use std::sync::Arc;

use serde_json::{json, Value};
use task_dock_lib::collab::actor::Actor;
use task_dock_lib::collab::model::{IssueInput, VisualInput};
use task_dock_lib::collab::service::Core;
use task_dock_lib::db::Db;
use task_dock_lib::mcp::auth::{McpAgentRow, McpScope};
use task_dock_lib::mcp::protocol::ERR_FORBIDDEN;
use task_dock_lib::mcp::tools::{run_tool_call, ToolCtx};

const ROOT: &str = "mcp-r2-workspace";
const PLAN: &str = "mcp-r2-plan";
const OTHER_ROOT: &str = "mcp-r2-other-workspace";
const OTHER_PLAN: &str = "mcp-r2-other-plan";
const CREATE: &str = "taskdock_collab_create_workspace_visualization";
const ADD: &str = "taskdock_collab_add_visual_link";
const REMOVE: &str = "taskdock_collab_remove_visual_link";
const IMPORT: &str = "taskdock_collab_import_visual_asset";

fn fixture() -> ToolCtx {
    let ctx = ToolCtx {
        db: Arc::new(Db::open_in_memory().unwrap()),
        agent: McpAgentRow {
            row_id: "mcp-r2-agent-row".into(),
            agent_id: "mcp-r2-agent".into(),
            display_name: "Visual MCP test".into(),
            scope: McpScope::ProjectRw,
        },
        emit: Arc::new(|_| {}),
    };
    ctx.db.with_transaction(|conn| {
        for (root, plan) in [(ROOT, PLAN), (OTHER_ROOT, OTHER_PLAN)] {
            conn.execute(
                "INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at,description,goal)
                 VALUES (?1,?1,'general','active','2026-01-01','2026-01-01','','')", [root],
            )?;
            conn.execute(
                "INSERT INTO planning_projects (id,name,description,status,created_at,updated_at,workspace_project_id,is_active)
                 VALUES (?1,?1,'','in_progress','2026-01-01','2026-01-01',?2,1)",
                [plan, root],
            )?;
            conn.execute("UPDATE workspace_projects SET active_plan_id=?2 WHERE id=?1", [root,plan])?;
        }
        conn.execute(
            "INSERT INTO mcp_agents (id,agent_id,display_name,token_hash,scope,created_at,updated_at)
             VALUES (?1,?2,'test','test','project_rw','2026-01-01','2026-01-01')",
            [&ctx.agent.row_id, &ctx.agent.agent_id],
        )?;
        conn.execute(
            "INSERT INTO mcp_agent_grants (id,agent_row_id,project_id,created_at)
             VALUES ('grant',?1,?2,'2026-01-01')", [ctx.agent.row_id.as_str(), ROOT],
        )?;
        Ok(())
    }).unwrap();
    ctx
}

fn payload(result: &Value) -> Value {
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

fn success(ctx: &ToolCtx, tool: &str, args: &Value) -> Value {
    let result = run_tool_call(ctx, tool, args).unwrap();
    assert_eq!(result["isError"], false, "{result}");
    payload(&result)
}

fn business_error(ctx: &ToolCtx, tool: &str, args: &Value) -> Value {
    let result = run_tool_call(ctx, tool, args).unwrap();
    assert_eq!(result["isError"], true, "{result}");
    payload(&result)
}

fn create_args() -> Value {
    json!({
        "workspace_project_id": ROOT,"requestId":"create",
        "kind":"flowchart","title":"Root diagram",
        "source_format":"mermaid","source_content":"graph TD\nA[Start] --> B[Done]"
    })
}

#[test]
fn root_creation_link_mutations_and_replay_obey_scope_revision_and_archive() {
    let ctx = fixture();
    let create = create_args();
    let doc = success(&ctx, CREATE, &create);
    assert_eq!(doc["workspaceProjectId"], ROOT);
    assert_eq!(doc["revision"], 1);
    assert_eq!(doc["authoringMode"], "agent_authored");
    assert_eq!(success(&ctx, CREATE, &create), doc);
    let mut missing_req = create.clone();
    missing_req.as_object_mut().unwrap().remove("requestId");
    assert_eq!(
        business_error(&ctx, CREATE, &missing_req)["error"],
        "VALIDATION_ERROR"
    );
    let mut changed = create.clone();
    changed["title"] = json!("Changed same request");
    assert_eq!(
        business_error(&ctx, CREATE, &changed)["error"],
        "VALIDATION_ERROR"
    );

    let target = |plan: &str| {
        ctx.db
            .with_transaction(|conn| {
                Core::new(conn).create_issue(
                    &Actor::ui(),
                    plan,
                    &IssueInput {
                        kind: "feature".into(),
                        title: "Test target".into(),
                        ..IssueInput::default()
                    },
                )
            })
            .unwrap()
            .issue
            .id
    };
    let id = &doc["id"];
    let mut add = json!({
        "workspace_project_id":ROOT,"requestId":"add","expected_revision":1,
        "document_id":id,"target_kind":"issue","target_id":target(PLAN),"relation":"illustrates",
    });
    let mut bad_link = add.clone();
    bad_link["target_id"] = json!(target(OTHER_PLAN));
    assert_eq!(
        run_tool_call(&ctx, ADD, &bad_link).unwrap_err().code,
        ERR_FORBIDDEN
    );
    add["expected_revision"] = json!(2);
    assert_eq!(business_error(&ctx, ADD, &add)["error"], "CONFLICT");
    add["expected_revision"] = json!(1);
    let link = success(&ctx, ADD, &add);
    assert_eq!(link["documentId"], id.clone());
    assert_eq!(success(&ctx, ADD, &add), link);
    let remove = json!({
        "workspace_project_id":ROOT,"requestId":"remove","expected_revision":1,
        "document_id":id,"link_id":link["id"],
    });
    assert_eq!(link["target"]["id"], link["targetId"]);
    assert_eq!(link["target"]["name"], "Test target");
    assert_eq!(link["target"]["status"], "open");
    let mut link_record = link.clone();
    // Add/list include the resolved live target. Remove returns the underlying
    // link record; its own idempotent replay must be byte-for-byte equivalent.
    assert!(link_record
        .as_object_mut()
        .unwrap()
        .remove("target")
        .is_some());
    let removed = success(&ctx, REMOVE, &remove);
    assert_eq!(removed, link_record);
    assert_eq!(success(&ctx, REMOVE, &remove), removed);

    ctx.db
        .with_transaction(|conn| {
            Core::new(conn).delete_visual(&Actor::ui(), id.as_str().unwrap())?;
            Ok(())
        })
        .unwrap();
    let mut new_add = add.clone();
    new_add["requestId"] = json!("new-after-doc-archive");
    assert_eq!(
        run_tool_call(&ctx, ADD, &new_add).unwrap_err().code,
        ERR_FORBIDDEN
    );
    assert_eq!(
        run_tool_call(&ctx, REMOVE, &remove).unwrap_err().code,
        ERR_FORBIDDEN
    );
    assert_eq!(
        success(
            &ctx,
            "taskdock_collab_get_visualization",
            &json!({"document_id":id})
        )["status"],
        "archived"
    );
    ctx.db.with_transaction(|conn| {
        let counts: (i64,i64) = conn.query_row(
            "SELECT (SELECT count(*) FROM collab_visual_docs), (SELECT count(*) FROM collab_visual_links)",
            [], |row| Ok((row.get(0)?,row.get(1)?)),
        )?;
        assert_eq!(counts,(1,0));
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[ROOT])?;
        Ok(())
    }).unwrap();
    let mut new_create = create.clone();
    new_create["requestId"] = json!("fresh-after-archive");
    assert_eq!(
        run_tool_call(&ctx, CREATE, &new_create).unwrap_err().code,
        ERR_FORBIDDEN
    );
    for (tool, args) in [(CREATE, create), (ADD, add), (REMOVE, remove)] {
        assert_eq!(
            run_tool_call(&ctx, tool, &args).unwrap_err().code,
            ERR_FORBIDDEN,
            "archived {tool}"
        );
    }
}

#[test]
fn visual_rpc_does_not_distinguish_cross_project_from_missing() {
    let ctx = fixture();
    let visible = success(&ctx, CREATE, &create_args())["id"].clone();
    let other = ctx
        .db
        .with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(
                &Actor::ui(),
                OTHER_ROOT,
                None,
                &VisualInput {
                    title: "Other".into(),
                    description: String::new(),
                    kind: "flowchart".into(),
                    source_format: "mermaid".into(),
                    source_content: "graph TD\nA[Start] --> B[Done]".into(),
                    plan_id: None,
                    preview_asset: None,
                    authoring_mode: None,
                },
            )
        })
        .unwrap();
    for (tool, mut args) in [
        ("taskdock_collab_get_visualization", json!({})),
        ("taskdock_collab_visual_versions", json!({})),
        (
            "taskdock_collab_compare_visual_versions",
            json!({"from_version":1,"to_version":1}),
        ),
        ("taskdock_collab_get_prototype", json!({})),
        (
            "taskdock_collab_modify_visualization",
            json!({"title":"Changed","expected_revision":1}),
        ),
        (
            ADD,
            json!({"workspace_project_id":ROOT,"requestId":"add-hidden","expected_revision":1,
                    "target_kind":"issue","target_id":"not-used"}),
        ),
        (
            REMOVE,
            json!({"workspace_project_id":ROOT,"requestId":"remove-hidden","expected_revision":1,
                       "link_id":"not-used"}),
        ),
    ] {
        args["document_id"] = json!(other.id);
        let inaccessible = run_tool_call(&ctx, tool, &args).unwrap_err();
        args["document_id"] = json!("absent-test-visual");
        let absent = run_tool_call(&ctx, tool, &args).unwrap_err();
        assert_eq!(inaccessible.code, ERR_FORBIDDEN, "{tool}");
        assert_eq!(
            (inaccessible.code, inaccessible.message, inaccessible.data),
            (absent.code, absent.message, absent.data),
            "{tool}"
        );
    }
    let evidence = |id: &str| {
        run_tool_call(
            &ctx,
            "taskdock_collab_attach_evidence",
            &json!({"project_id":PLAN,"subject_kind":"visual","subject_id":id,
                    "kind":"other","title":"synthetic evidence","text":"test text"}),
        )
    };
    let inaccessible = evidence(&other.id).unwrap_err();
    let absent = evidence("absent-test-visual").unwrap_err();
    assert_eq!(inaccessible.code, ERR_FORBIDDEN);
    assert_eq!(
        (inaccessible.code, inaccessible.message, inaccessible.data),
        (absent.code, absent.message, absent.data),
    );
    ctx.db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE mcp_agents SET scope='readonly' WHERE id=?1",
                [&ctx.agent.row_id],
            )?;
            Ok(())
        })
        .unwrap();
    assert_eq!(
        success(
            &ctx,
            "taskdock_collab_get_visualization",
            &json!({"document_id":visible})
        )["id"],
        visible
    );
    assert_eq!(
        run_tool_call(&ctx, CREATE, &create_args())
            .unwrap_err()
            .code,
        ERR_FORBIDDEN
    );
    ctx.db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE mcp_agents SET scope='project_rw' WHERE id=?1",
                [&ctx.agent.row_id],
            )?;
            conn.execute("DELETE FROM mcp_agent_grants WHERE id='grant'", [])?;
            Ok(())
        })
        .unwrap();
    assert_eq!(
        run_tool_call(&ctx, CREATE, &create_args())
            .unwrap_err()
            .code,
        ERR_FORBIDDEN
    );
}

#[test]
fn controlled_asset_import_rolls_back_files_if_mcp_audit_fails() {
    use std::path::Path;
    struct FixtureRoot(std::path::PathBuf);
    impl Drop for FixtureRoot {
        fn drop(&mut self) {
            // This root was exclusively created for this test under the system temp directory.
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let dir = FixtureRoot(
        std::env::temp_dir().join(format!("taskdock-visual-mcp-{}", uuid::Uuid::new_v4())),
    );
    std::fs::create_dir(&dir.0).unwrap();
    let prior = std::env::var_os("TASK_DOCK_DATA_DIR");
    struct EnvGuard(Option<std::ffi::OsString>);
    impl Drop for EnvGuard {
        fn drop(&mut self) {
            if let Some(previous) = self.0.take() {
                std::env::set_var("TASK_DOCK_DATA_DIR", previous);
            } else {
                std::env::remove_var("TASK_DOCK_DATA_DIR");
            }
        }
    }
    let _guard = EnvGuard(prior);
    std::env::set_var("TASK_DOCK_DATA_DIR", &dir.0);
    let files = |path: &Path| -> usize {
        fn count(path: &Path) -> usize {
            let Ok(entries) = std::fs::read_dir(path) else {
                return 0;
            };
            entries
                .map(|entry| {
                    let entry = entry.unwrap();
                    if entry.file_type().unwrap().is_dir() {
                        count(&entry.path())
                    } else {
                        1
                    }
                })
                .sum()
        }
        count(path)
    };
    let ctx = fixture();
    let args = json!({
        "workspace_project_id":ROOT,"requestId":"image","kind":"static_image","title":"Image",
        "filename":"fixture.png",
        "content_base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgZGL+DwABFAEG1rmmRQAAAABJRU5ErkJggg=="
    });
    let mut malformed = args.clone();
    malformed["content_base64"] = json!("not valid base64");
    assert_eq!(
        business_error(&ctx, IMPORT, &malformed)["error"],
        "VALIDATION_ERROR"
    );
    let mut oversized = args.clone();
    oversized["content_base64"] = json!("A".repeat(220_000));
    assert_eq!(
        business_error(&ctx, IMPORT, &oversized)["error"],
        "VALIDATION_ERROR"
    );
    let mut path_arg = args.clone();
    path_arg["filename"] = json!("subdir/fixture.png");
    assert_eq!(
        business_error(&ctx, IMPORT, &path_arg)["error"],
        "VALIDATION_ERROR"
    );
    ctx.db.with_transaction(|conn| {
        conn.execute_batch("CREATE TRIGGER test_mcp_import_audit_failure BEFORE INSERT ON mcp_audit_log
            WHEN NEW.action='taskdock_collab_import_visual_asset' AND NEW.success=1 BEGIN SELECT RAISE(ABORT,'test audit unavailable'); END;")?;
        Ok(())
    }).unwrap();
    let rejected = run_tool_call(&ctx, IMPORT, &args).unwrap_err();
    assert_eq!(rejected.code, task_dock_lib::mcp::protocol::INTERNAL_ERROR);
    let assets = dir.0.join("collab-assets");
    assert_eq!(files(&assets), 0);
    ctx.db.with_transaction(|conn| {
        let counts: (i64,i64) = conn.query_row(
            "SELECT (SELECT count(*) FROM collab_visual_docs), (SELECT count(*) FROM collab_visual_assets)",
            [], |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(counts,(0,0));
        conn.execute_batch("DROP TRIGGER test_mcp_import_audit_failure;")?;
        Ok(())
    }).unwrap();
    let doc = success(&ctx, IMPORT, &args);
    assert_eq!(doc["workspaceProjectId"], ROOT);
    assert_eq!(doc["revision"], 1);
    let content: Value = serde_json::from_str(doc["sourceContent"].as_str().unwrap()).unwrap();
    assert_eq!(content["width"].as_f64(), Some(1.0));
    assert_eq!(content["height"].as_f64(), Some(1.0));
    assert_eq!(success(&ctx, IMPORT, &args), doc);
    assert_eq!(files(&assets), 1);
    let mut annotation = args.clone();
    annotation["requestId"] = json!("annotation");
    annotation["kind"] = json!("bug_annotation");
    let another = success(&ctx, IMPORT, &annotation);
    assert_ne!(another["id"], doc["id"]);
    let another_content: Value =
        serde_json::from_str(another["sourceContent"].as_str().unwrap()).unwrap();
    assert_eq!(another_content["assetId"], content["assetId"]);
    assert_eq!(files(&assets), 1);
}

#[test]
fn workspace_creation_preserves_pinned_style_and_rejects_unpinned_style() {
    let ctx = fixture();
    let mut args = create_args();
    args["source_format"] = json!("json");
    let mut graph = json!({
        "nodes":[{"id":"n1","label":"Entry"}],"edges":[],
        "stylePreset":{"id":"taskdock-blueprint"}
    });
    args["source_content"] = json!(graph.to_string());
    assert_eq!(
        business_error(&ctx, CREATE, &args)["error"],
        "VALIDATION_ERROR"
    );
    graph["stylePreset"]["version"] = json!("1.0.0");
    args["source_content"] = json!(graph.to_string());
    let doc = success(&ctx, CREATE, &args);
    let stored: Value = serde_json::from_str(doc["sourceContent"].as_str().unwrap()).unwrap();
    assert_eq!(stored["stylePreset"]["id"], "taskdock-blueprint");
    assert_eq!(stored["stylePreset"]["version"], "1.0.0");
    assert_eq!(success(&ctx, CREATE, &args), doc);
}
