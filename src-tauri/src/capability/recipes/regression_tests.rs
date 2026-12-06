use super::super::{external_mcp, knowledge};
use super::*;
use serde_json::json;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn recipe(db: &Db, steps: Vec<RecipeStep>) -> Recipe {
    save_impl(
        db,
        RecipeInput {
            id: None,
            name: "回归配方".into(),
            description: String::new(),
            project_id: None,
            enabled: true,
            steps,
        },
    )
    .unwrap()
}

fn project(db: &Db, id: &str) {
    db.with_conn(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,root_path,note,status,created_at,updated_at) VALUES(?1,?1,'general','','','active',?2,?2)", params![id, now_iso()])?;
        Ok(())
    }).unwrap();
}

fn base(db: &Db, owner: Option<&str>, name: &str) -> String {
    knowledge::create_base_impl(
        db,
        knowledge::KnowledgeBaseInput {
            name: name.into(),
            description: String::new(),
            kind: if owner.is_some() {
                "project"
            } else {
                "personal"
            }
            .into(),
            project_id: owner.map(str::to_string),
            workspace_id: None,
        },
    )
    .unwrap()
    .id
}

fn doc(db: &Db, kb: &str, title: &str) -> String {
    knowledge::create_text_impl(db, kb, title, &format!("scopeword {title}"))
        .unwrap()
        .1
        .unwrap()
}

fn fixture(db: &Db, mode: &str) -> String {
    let script =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mcp-server.mjs");
    let id = external_mcp::save_server_impl(
        db,
        external_mcp::McpServerInput {
            id: None,
            name: "受控配方夹具".into(),
            command: "node".into(),
            args: vec![script.to_string_lossy().into(), mode.into()],
            env: Vec::new(),
        },
    )
    .unwrap()
    .id;
    assert!(external_mcp::test_server_impl(db, &id).unwrap().ok);
    id
}

fn call_step(server: &str, log: &std::path::Path) -> RecipeStep {
    RecipeStep::McpTool {
        server_id: server.into(),
        tool_name: "echo".into(),
        args: json!({"callLog": log.to_string_lossy()}),
        high_risk: false,
    }
}

#[test]
fn scope_matrix_empty_ids_and_recipe_execution_share_visibility() {
    let db = Db::open_in_memory().unwrap();
    project(&db, "scope-a");
    project(&db, "scope-b");
    let global = base(&db, None, "全局");
    let a = base(&db, Some("scope-a"), "A 私有");
    let b = base(&db, Some("scope-b"), "B 私有");
    doc(&db, &global, "全局未关联");
    let linked = doc(&db, &global, "关联 A");
    knowledge::add_link_impl(&db, &linked, "project", "scope-a", "", None).unwrap();
    doc(&db, &a, "A 内容");
    doc(&db, &b, "B 内容");
    db.with_conn(|conn| {
        conn.execute("INSERT INTO knowledge_bases(id,name,kind,description,favorite,created_at,updated_at) VALUES('scope-orphan','旧孤儿库','project','',0,?1,?1)", [now_iso()])?;
        Ok(())
    }).unwrap();
    doc(&db, "scope-orphan", "孤儿内容");

    for (scope, owner, total) in [
        ("all", None, 5),
        ("global", None, 2),
        ("project", Some("scope-a"), 2),
        ("project", Some("scope-b"), 1),
        ("unowned", None, 1),
    ] {
        let page = knowledge::search_scoped_impl(&db, "scopeword", &[], None, owner, scope, 20, 0)
            .unwrap();
        assert_eq!(page.total, total, "scope={scope}, project={owner:?}");
        assert_eq!(page.hits.len(), total as usize);
    }
    assert!(
        knowledge::search_scoped_impl(&db, "scopeword", &[], None, None, "project", 20, 0).is_err()
    );
    let saved = recipe(
        &db,
        vec![RecipeStep::KnowledgeSearch {
            kb_ids: vec![],
            query: "scopeword".into(),
            limit: 20,
        }],
    );
    for (owner, total) in [(None, 2), (Some("scope-a"), 2), (Some("scope-b"), 1)] {
        let run = run_impl(&db, &saved.id, owner, vec![]).unwrap();
        assert_eq!(run.status, "succeeded");
        assert_eq!(run.steps[0].output["total"], total);
    }
    let cross = recipe(
        &db,
        vec![RecipeStep::KnowledgeSearch {
            kb_ids: vec![b],
            query: "scopeword".into(),
            limit: 20,
        }],
    );
    assert!(
        prepare_run_impl(&db, &cross.id, Some("scope-a"))
            .unwrap()
            .blocked
    );
    let run = run_impl(&db, &cross.id, Some("scope-a"), vec![]).unwrap();
    assert_eq!(run.status, "failed");
    assert!(run.steps.is_empty());
}

#[test]
fn mcp_failures_stop_following_steps_and_never_retry() {
    for (mode, expected) in [
        ("recipe_is_error", "failed"),
        ("recipe_rpc_error", "failed"),
        ("recipe_disconnect", "indeterminate"),
        ("recipe_malformed", "indeterminate"),
        ("recipe_bad_error", "indeterminate"),
        ("recipe_audit_failure", "failed"),
    ] {
        let db = Db::open_in_memory().unwrap();
        let id = fixture(&db, mode);
        if mode == "recipe_audit_failure" {
            db.with_conn(|conn| {
                conn.execute_batch("CREATE TRIGGER reject_call_audit BEFORE INSERT ON external_mcp_calls BEGIN SELECT RAISE(FAIL,'fixture audit failure'); END")?;
                Ok(())
            }).unwrap();
        }
        let log = std::env::temp_dir().join(format!("td-recipe-call-{}", uuid::Uuid::new_v4()));
        let saved = recipe(
            &db,
            vec![
                call_step(&id, &log),
                RecipeStep::SaveNote {
                    title: "不可执行的后续步骤".into(),
                },
            ],
        );
        let run = run_impl(&db, &saved.id, None, vec![]).unwrap();
        assert_eq!(run.status, expected, "mode={mode}");
        assert_eq!(run.steps.len(), 1);
        assert_eq!(run.steps[0].status, expected);
        assert_eq!(std::fs::read_to_string(&log).unwrap().lines().count(), 1);
        std::fs::remove_file(log).unwrap();
    }
}

#[test]
fn running_id_progress_and_cancel_are_persisted_during_real_call() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let id = fixture(&db, "recipe_slow");
    let log = std::env::temp_dir().join(format!("td-recipe-cancel-{}", uuid::Uuid::new_v4()));
    let saved = recipe(
        &db,
        vec![
            RecipeStep::SaveNote {
                title: "取消前完成".into(),
            },
            call_step(&id, &log),
            RecipeStep::SaveNote {
                title: "取消后禁止".into(),
            },
        ],
    );
    let plan = prepare_run_impl(&db, &saved.id, None).unwrap();
    assert_eq!(saved.recipe_revision, plan.recipe_revision);
    assert_eq!(
        get_impl(&db, &saved.id).unwrap().recipe_revision,
        plan.recipe_revision
    );
    let prepared = start_impl(&db, &saved.id, None, vec![], Some(&plan.recipe_revision)).unwrap();
    assert_eq!(prepared.initial.status, "running");
    assert!(prepared.initial.steps.is_empty());
    let run_id = prepared.initial.id.clone();
    let worker_db = db.clone();
    let worker = std::thread::spawn(move || execute_prepared_impl(&worker_db, prepared).unwrap());
    let deadline = Instant::now() + Duration::from_secs(5);
    while !log.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(log.exists(), "受控 MCP 未进入调用阶段");
    assert!(delete_impl(&db, &saved.id).is_err());
    let progress = get_run_impl(&db, &run_id).unwrap();
    assert_eq!(progress.steps.len(), 2);
    assert_eq!(progress.steps[0].status, "succeeded");
    assert_eq!(progress.steps[1].status, "running");
    assert_eq!(cancel_impl(&db, &run_id).unwrap().status, "cancelled");
    assert!(delete_impl(&db, &saved.id).is_err());
    let final_run = worker.join().unwrap();
    assert_eq!(final_run.status, "cancelled");
    assert_eq!(final_run.steps.len(), 2);
    assert_eq!(final_run.steps[1].status, "succeeded");
    assert_eq!(cancel_impl(&db, &run_id).unwrap().status, "cancelled");
    std::fs::remove_file(log).unwrap();
}

#[test]
fn changed_recipe_rejects_old_plan_before_creating_run() {
    let db = Db::open_in_memory().unwrap();
    let saved = recipe(
        &db,
        vec![RecipeStep::SaveNote {
            title: "原步骤".into(),
        }],
    );
    let plan = prepare_run_impl(&db, &saved.id, None).unwrap();
    save_impl(
        &db,
        RecipeInput {
            id: Some(saved.id.clone()),
            name: saved.name,
            description: String::new(),
            project_id: None,
            enabled: true,
            steps: vec![RecipeStep::SaveNote {
                title: "已变化".into(),
            }],
        },
    )
    .unwrap();
    assert!(start_impl(&db, &saved.id, None, vec![], Some(&plan.recipe_revision)).is_err());
    assert!(list_runs_impl(&db, Some(&saved.id), 0, 20)
        .unwrap()
        .items
        .is_empty());
}

#[test]
fn executor_error_and_recovery_do_not_leave_running_or_touch_live_worker() {
    let db = Db::open_in_memory().unwrap();
    let saved = recipe(
        &db,
        vec![RecipeStep::SaveNote {
            title: "合法标题".into(),
        }],
    );
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE capability_recipes SET steps_json=?2 WHERE id=?1",
            params![
                saved.id,
                json!([{"type":"save_note","title":"x".repeat(250)}]).to_string()
            ],
        )?;
        Ok(())
    })
    .unwrap();
    let failed = run_impl(&db, &saved.id, None, vec![]).unwrap();
    assert_ne!(failed.status, "running");
    assert_eq!(failed.steps[0].status, "indeterminate");

    let live = start_impl(&db, &saved.id, None, vec![], None).unwrap();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO capability_recipe_runs(id,recipe_id,status,started_at,steps_json,error) VALUES('legacy-orphan',?1,'running',?2,'not-json','')", params![saved.id, now_iso()])?;
        conn.execute("INSERT INTO capability_recipe_runs(id,recipe_id,status,started_at,finished_at,steps_json,error) VALUES('legacy-cancelled',?1,'cancelled',?2,'original-finish',?3,'用户已取消')", params![saved.id, now_iso(), json!([{
            "index":0,"stepType":"mcp_tool","status":"running","detail":"","output":null,"durationMs":0,"error":null
        }]).to_string()])?;
        Ok(())
    }).unwrap();
    assert_eq!(recover_interrupted_runs_impl(&db).unwrap(), 2);
    assert_eq!(
        get_run_impl(&db, "legacy-orphan").unwrap().status,
        "indeterminate"
    );
    assert_eq!(
        get_run_impl(&db, &live.initial.id).unwrap().status,
        "running"
    );
    let cancelled = get_run_impl(&db, "legacy-cancelled").unwrap();
    assert_eq!(cancelled.status, "cancelled");
    assert_eq!(cancelled.finished_at.as_deref(), Some("original-finish"));
    assert_eq!(cancelled.steps[0].status, "indeterminate");
    assert!(cancelled.error.contains("用户已取消"));
    assert_eq!(recover_interrupted_runs_impl(&db).unwrap(), 0);
}
