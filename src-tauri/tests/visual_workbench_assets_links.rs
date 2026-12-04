use std::io::Cursor;
use std::sync::Mutex;

use rusqlite::Connection;
use task_dock_lib::collab::actor::Actor;
use task_dock_lib::collab::assets::PendingVisualFiles;
use task_dock_lib::collab::model::{
    AnnotationReplacement, IssueInput, VisualAssetInput, VisualDocument, VisualInput, VisualPatch,
};
use task_dock_lib::collab::service::Core;
use task_dock_lib::db::Db;
use task_dock_lib::error::{AppError, AppResult};
use task_dock_lib::mcp::auth::{McpAgentRow, McpScope};

static ASSET_ENV_LOCK: Mutex<()> = Mutex::new(());

fn setup() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        for (workspace, plan) in [("ws-a", "plan-a"), ("ws-b", "plan-b")] {
            conn.execute(
                "INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at)
                 VALUES (?1,?1,'general','active','2026-12-04','2026-12-04')",
                [workspace],
            )?;
            conn.execute(
                "INSERT INTO planning_projects (id,name,status,workspace_project_id,created_at,updated_at)
                 VALUES (?1,?1,'in_progress',?2,'2026-12-04','2026-12-04')",
                [plan, workspace],
            )?;
            conn.execute(
                "UPDATE workspace_projects SET active_plan_id=?2 WHERE id=?1",
                [workspace, plan],
            )?;
        }
        Ok(())
    }).unwrap();
    db
}

fn graph() -> VisualInput {
    serde_json::from_value(serde_json::json!({
        "title":"graph", "kind":"flowchart", "sourceFormat":"mermaid",
        "sourceContent":"graph LR\nA[Task] --> B[Result]"
    }))
    .unwrap()
}

fn png(w: u32, h: u32) -> Vec<u8> {
    let img = image::DynamicImage::new_rgb8(w, h);
    let mut bytes = Cursor::new(Vec::new());
    img.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    bytes.into_inner()
}

#[test]
fn real_image_dimensions_dedupe_and_file_rollback_include_outer_commit() {
    let _env = ASSET_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // This test executable owns its isolated data path/environment.
    let root =
        std::env::temp_dir().join(format!("task-dock-visual-r2-test-{}", uuid::Uuid::new_v4()));
    std::env::set_var("TASK_DOCK_DATA_DIR", &root);
    let db = setup();
    let ui = Actor::ui();
    let import = |conn: &Connection,
                  title: &str,
                  kind: &str,
                  size: (u32, u32),
                  files: &mut PendingVisualFiles| {
        Core::new(conn).import_visual_image_bytes(
            &ui,
            "ws-a",
            None,
            title,
            "",
            kind,
            "截图.png",
            png(size.0, size.1),
            files,
        )
    };
    let paths = || {
        std::fs::read_dir(root.join("collab-assets").join("plan-a"))
            .map(|d| d.count())
            .unwrap_or_default()
    };
    for (size, kind) in [
        ((320, 180), "static_image"),
        ((100, 250), "bug_annotation"),
        ((160, 160), "static_image"),
    ] {
        let mut files = PendingVisualFiles::default();
        let doc = db
            .with_transaction(|conn| import(conn, "图像", kind, size, &mut files))
            .unwrap();
        files.commit();
        let dsl: serde_json::Value = serde_json::from_str(&doc.source_content).unwrap();
        assert_eq!(dsl["width"].as_f64(), Some(size.0.into()));
        assert_eq!(dsl["height"].as_f64(), Some(size.1.into()));
        db.with_conn(|conn| {
            let core = Core::new(conn);
            let asset = core
                .list_visual_assets(&ui, "plan-a", Some(&doc.id))?
                .remove(0);
            assert_eq!(asset.document_id.as_deref(), Some(doc.id.as_str()));
            assert_eq!(dsl["assetId"], asset.id);
            let content = core.read_visual_asset(&ui, &asset.id)?;
            assert_eq!(
                (content.width, content.height),
                (Some(size.0), Some(size.1))
            );
            assert_eq!(core.get_visual(&ui, &doc.id)?.revision, 1);
            Ok(())
        })
        .unwrap();
    }
    assert_eq!(paths(), 3);
    let mut files = PendingVisualFiles::default();
    let duplicate = db
        .with_transaction(|conn| import(conn, "同一截图", "bug_annotation", (320, 180), &mut files))
        .unwrap();
    files.commit();
    assert_eq!(paths(), 3);
    db.with_conn(|conn| {
        let list = Core::new(conn).list_visual_assets(&ui, "plan-a", Some(&duplicate.id))?;
        assert_eq!(list.len(), 1);
        assert_ne!(list[0].document_id.as_deref(), Some(duplicate.id.as_str()));
        let count: i64 = conn.query_row("SELECT count(*) FROM collab_visual_assets", [], |r| {
            r.get(0)
        })?;
        assert_eq!(count, 3);
        Ok(())
    })
    .unwrap();

    let mut files = PendingVisualFiles::default();
    let err = db
        .with_transaction(|conn| {
            Core::new(conn).import_visual_image_bytes(
                &ui,
                "ws-a",
                None,
                "Bad image",
                "",
                "static_image",
                "invalid.png",
                b"not an image".to_vec(),
                &mut files,
            )
        })
        .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    drop(files);

    let mut files = PendingVisualFiles::default();
    let err = db
        .with_transaction(|conn| import(conn, "", "static_image", (17, 29), &mut files))
        .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    drop(files);
    assert_eq!(paths(), 3);

    let mut files = PendingVisualFiles::default();
    let failed: AppResult<()> = db.with_transaction(|conn| {
        import(conn, "Outer failure", "static_image", (17, 29), &mut files)?;
        assert_eq!(paths(), 4);
        Err(AppError::Validation(
            "outer transaction failure".to_string(),
        ))
    });
    assert!(failed.is_err());
    drop(files);
    assert_eq!(paths(), 3);
    db.with_conn(|conn| {
        let count: i64 =
            conn.query_row("SELECT count(*) FROM collab_visual_docs", [], |r| r.get(0))?;
        assert_eq!(count, 4);
        let count: i64 =
            conn.query_row("SELECT count(*) FROM collab_visual_versions", [], |r| {
                r.get(0)
            })?;
        assert_eq!(count, 4);
        let count: i64 = conn.query_row("SELECT count(*) FROM collab_visual_assets", [], |r| {
            r.get(0)
        })?;
        assert_eq!(count, 3);
        Ok(())
    })
    .unwrap();
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn foreign_document_ids_are_indistinguishable_from_unknown_to_agents() {
    let db = setup();
    let ui = Actor::ui();
    let row = McpAgentRow {
        row_id: "restricted-row".to_string(),
        agent_id: "restricted".to_string(),
        display_name: "Restricted".to_string(),
        scope: McpScope::ReadOnly,
    };
    let foreign = db.with_transaction(|conn| {
        conn.execute("INSERT INTO mcp_agents (id,agent_id,display_name,token_hash,scope,created_at,updated_at)
            VALUES ('restricted-row','restricted','Restricted','hash','readonly','2026-12-04','2026-12-04')", [])?;
        conn.execute("INSERT INTO mcp_agent_grants (id,agent_row_id,project_id,created_at)
            VALUES ('grant','restricted-row','ws-a','2026-12-04')", [])?;
        Core::new(conn).create_visual_in_workspace(&ui, "ws-b", None, &graph())
    }).unwrap();
    let agent = Actor::agent(&row, "mcp");
    db.with_conn(|conn| {
        let core = Core::new(conn);
        let a = core.get_visual(&agent, &foreign.id).unwrap_err();
        let b = core.get_visual(&agent, "unknown-id").unwrap_err();
        assert!(matches!(a, AppError::Forbidden(_)));
        assert_eq!(a.to_string(), b.to_string());
        let a = core
            .get_visual_in_workspace(&agent, "ws-a", &foreign.id)
            .unwrap_err();
        let b = core
            .get_visual_in_workspace(&agent, "ws-a", "unknown-id")
            .unwrap_err();
        assert_eq!(a.to_string(), b.to_string());
        let a = core.visual_links(&agent, &foreign.id).unwrap_err();
        let b = core.visual_links(&agent, "unknown-id").unwrap_err();
        assert_eq!(a.to_string(), b.to_string());
        assert!(matches!(
            core.get_visual_in_workspace(&ui, "ws-a", &foreign.id),
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            core.get_visual_in_workspace(&ui, "ws-a", "unknown-id"),
            Err(AppError::NotFound(_))
        ));
        Ok(())
    })
    .unwrap();
}

#[test]
fn link_targets_resolve_current_state_and_hard_delete_prunes() {
    let db = setup();
    let ui = Actor::ui();
    db.with_transaction(|conn| {
        let core = Core::new(conn);
        let doc = core.create_visual_in_workspace(&ui, "ws-a", None, &graph())?;
        let issue = core
            .create_issue(
                &ui,
                "plan-a",
                &IssueInput {
                    title: "需求 Link Test".to_string(),
                    kind: "feature".to_string(),
                    description: "target details".to_string(),
                    ..Default::default()
                },
            )?
            .issue;
        let link = core.add_visual_link(&ui, &doc.id, "issue", &issue.id, None)?;
        let items = core.search_visual_link_targets(&ui, "ws-a", "issue", Some("link test"))?;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].description.as_deref(), Some("target details"));
        assert!(core
            .search_visual_link_targets(&ui, "ws-b", "issue", Some("link test"))?
            .is_empty());
        assert!(matches!(
            core.add_visual_link_checked(&ui, "ws-a", &doc.id, 99, "issue", &issue.id, None),
            Err(AppError::Conflict(_))
        ));
        conn.execute(
            "UPDATE collab_issues SET status='archived' WHERE id=?1",
            [&issue.id],
        )?;
        let current = core.visual_links(&ui, &doc.id)?.remove(0);
        assert_eq!(current.target.unwrap().status, "archived");
        conn.execute("DELETE FROM collab_issues WHERE id=?1", [&issue.id])?;
        assert!(core.visual_links(&ui, &doc.id)?.is_empty());
        let rows: i64 = conn.query_row(
            "SELECT count(*) FROM collab_visual_links WHERE id=?1",
            [&link.id],
            |r| r.get(0),
        )?;
        assert_eq!(rows, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn visual_task_link_survives_one_source_then_prunes_on_last_source() {
    let db = setup();
    let ui = Actor::ui();
    db.with_transaction(|conn| {
        let core = Core::new(conn);
        let doc = core.create_visual_in_workspace(&ui, "ws-a", None, &graph())?;
        conn.execute(
            "INSERT INTO tasks (id,title,created_at,updated_at)
            VALUES ('task-a','Task sources','2026-12-04','2026-12-04')",
            [],
        )?;
        conn.execute(
            "INSERT INTO workspace_task_links (project_id,task_id,created_at)
            VALUES ('ws-a','task-a','2026-12-04'),('ws-b','task-a','2026-12-04')",
            [],
        )?;
        conn.execute(
            "INSERT INTO task_plan_links (id,project_id,task_id,created_at)
            VALUES ('plan-source','ws-a','task-a','2026-12-04')",
            [],
        )?;
        let foreign_doc = core.create_visual_in_workspace(&ui, "ws-b", None, &graph())?;
        core.add_visual_link(&ui, &doc.id, "task", "task-a", None)?;
        core.add_visual_link(&ui, &foreign_doc.id, "task", "task-a", None)?;
        conn.execute(
            "DELETE FROM workspace_task_links WHERE project_id='ws-a' AND task_id='task-a'",
            [],
        )?;
        assert_eq!(core.visual_links(&ui, &doc.id)?.len(), 1);
        conn.execute("DELETE FROM task_plan_links WHERE id='plan-source'", [])?;
        assert!(core.visual_links(&ui, &doc.id)?.is_empty());
        assert_eq!(core.visual_links(&ui, &foreign_doc.id)?.len(), 1);
        conn.execute("DELETE FROM tasks WHERE id='task-a'", [])?;
        assert!(core.visual_links(&ui, &foreign_doc.id)?.is_empty());
        Ok(())
    })
    .unwrap();
}

fn asset_tx<T>(
    db: &Db,
    write: impl FnOnce(&Connection, &mut PendingVisualFiles) -> AppResult<T>,
) -> AppResult<T> {
    let mut files = PendingVisualFiles::default();
    let result = db.with_transaction(|conn| write(conn, &mut files));
    if result.is_ok() {
        files.commit();
    }
    result
}

fn image_doc(db: &Db, workspace: &str, w: u32, h: u32) -> VisualDocument {
    asset_tx(db, |conn, files| {
        Core::new(conn).import_visual_image_bytes(
            &Actor::ui(),
            workspace,
            None,
            "Screenshot",
            "",
            "bug_annotation",
            "original.png",
            png(w, h),
            files,
        )
    })
    .unwrap()
}

fn dsl(doc: &VisualDocument) -> serde_json::Value {
    serde_json::from_str(&doc.source_content).unwrap()
}

fn asset_id(doc: &VisualDocument) -> String {
    dsl(doc)["assetId"].as_str().unwrap().to_string()
}

fn asset_root(test: &str) -> (std::sync::MutexGuard<'static, ()>, std::path::PathBuf) {
    let guard = ASSET_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let root = std::env::temp_dir().join(format!(
        "task-dock-visual-r3-{test}-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&root).unwrap();
    std::env::set_var("TASK_DOCK_DATA_DIR", &root);
    (guard, root)
}

#[test]
fn replacement_is_revision_and_sha_guarded_and_old_version_keeps_original() {
    let (_env, root) = asset_root("replace");
    let db = setup();
    let ui = Actor::ui();
    let initial = image_doc(&db, "ws-a", 48, 26);
    let old_id = asset_id(&initial);
    let mut draft = dsl(&initial);
    draft["annotations"] = serde_json::json!([
        {"shape":"rect","x":2,"y":3,"w":6,"h":9,"note":"keep me","severity":"high"}
    ]);
    let saved = db
        .with_transaction(|conn| {
            Core::new(conn).update_visual(
                &ui,
                &initial.id,
                initial.revision,
                &VisualPatch {
                    source_content: Some(draft.to_string()),
                    ..Default::default()
                },
                "Annotate",
            )
        })
        .unwrap();
    let count = || {
        std::fs::read_dir(root.join("collab-assets").join("plan-a"))
            .unwrap()
            .count()
    };
    let old_file = root.join("same.png");
    let old_bytes = png(48, 26);
    let new_file = root.join("new.png");
    let new_bytes = png(21, 64);
    std::fs::write(&old_file, &old_bytes).unwrap();
    std::fs::write(&new_file, &new_bytes).unwrap();
    let old_sha = task_dock_lib::collab::util::sha256_bytes(&old_bytes);
    let sha = task_dock_lib::collab::util::sha256_bytes(&new_bytes);
    let same = asset_tx(&db, |conn, files| {
        Core::new(conn).replace_visual_image_path(
            &saved.id,
            saved.revision,
            &VisualPatch::default(),
            old_file.to_str().unwrap(),
            &old_sha,
            Some(AnnotationReplacement::Clear),
            files,
        )
    })
    .unwrap();
    assert_eq!(same.revision, saved.revision);
    assert_eq!(dsl(&same)["annotations"], dsl(&saved)["annotations"]);
    assert_eq!(count(), 1);
    let attempt = |revision, supplied_sha: &str, policy, patch: &VisualPatch| {
        asset_tx(&db, |conn, files| {
            Core::new(conn).replace_visual_image_path(
                &saved.id,
                revision,
                patch,
                new_file.to_str().unwrap(),
                supplied_sha,
                policy,
                files,
            )
        })
    };
    assert!(matches!(
        attempt(saved.revision, &sha, None, &VisualPatch::default()),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        attempt(
            saved.revision + 1,
            &sha,
            Some(AnnotationReplacement::Clear),
            &VisualPatch::default()
        ),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        attempt(
            saved.revision,
            &old_sha,
            Some(AnnotationReplacement::Clear),
            &VisualPatch::default()
        ),
        Err(AppError::Conflict(_))
    ));
    // Core stages and encodes a new physical asset before the document update
    // rejects this late validation error. The outer guard must clean it.
    assert!(matches!(
        attempt(
            saved.revision,
            &sha,
            Some(AnnotationReplacement::Clear),
            &VisualPatch {
                title: Some(String::new()),
                ..Default::default()
            }
        ),
        Err(AppError::Validation(_))
    ));
    assert_eq!(count(), 1);
    db.with_conn(|conn| {
        let asset_count: i64 =
            conn.query_row("SELECT count(*) FROM collab_visual_assets", [], |r| {
                r.get(0)
            })?;
        assert_eq!(asset_count, 1);
        assert_eq!(
            Core::new(conn).get_visual(&ui, &saved.id)?.revision,
            saved.revision
        );
        Ok(())
    })
    .unwrap();
    let changed = attempt(
        saved.revision,
        &sha,
        Some(AnnotationReplacement::Clear),
        &VisualPatch::default(),
    )
    .unwrap();
    assert_ne!(asset_id(&changed), old_id);
    assert_eq!(dsl(&changed)["width"].as_f64(), Some(21.));
    assert_eq!(dsl(&changed)["height"].as_f64(), Some(64.));
    assert!(dsl(&changed)["annotations"].as_array().unwrap().is_empty());
    assert_eq!(count(), 2);
    let restored = db
        .with_transaction(|conn| {
            Core::new(conn).restore_visual(&ui, &changed.id, saved.version, changed.revision)
        })
        .unwrap();
    assert_eq!(asset_id(&restored), old_id);
    assert_eq!(dsl(&restored)["annotations"], dsl(&saved)["annotations"]);
    db.with_conn(|conn| {
        let original = Core::new(conn).read_visual_asset_in_document(&ui, &old_id, &restored.id)?;
        assert_eq!(original.sha256, old_sha);
        assert_eq!((original.width, original.height), (Some(48), Some(26)));
        Ok(())
    })
    .unwrap();
    assert_eq!(count(), 2);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn malformed_imports_are_rejected_before_persisting_any_asset() {
    let (_env, root) = asset_root("malformed");
    let db = setup();
    for (filename, bytes) in [
        ("wrong.exe", png(12, 15)),
        ("wrong.jpg", png(12, 15)),
        ("broken.png", png(12, 15)[..40].to_vec()),
        ("oversize.png", png(16_385, 1)),
    ] {
        let path = root.join(filename);
        std::fs::write(&path, bytes).unwrap();
        let result = asset_tx(&db, |conn, files| {
            Core::new(conn).import_visual_asset(
                &Actor::ui(),
                "plan-a",
                &VisualAssetInput {
                    path: path.to_string_lossy().into_owned(),
                    title: "bad image".into(),
                    document_id: None,
                },
                files,
            )
        });
        assert!(
            matches!(result, Err(AppError::Validation(_))),
            "{filename}: {result:?}"
        );
    }
    assert!(!root.join("collab-assets").exists());
    db.with_conn(|conn| {
        let count: i64 = conn.query_row("SELECT count(*) FROM collab_visual_assets", [], |r| {
            r.get(0)
        })?;
        assert_eq!(count, 0);
        Ok(())
    })
    .unwrap();
    std::fs::remove_dir_all(root).unwrap();
}

fn register_agent(db: &Db, id: &str, root: &str) -> Actor {
    let row = McpAgentRow {
        row_id: id.into(),
        agent_id: id.into(),
        display_name: id.into(),
        scope: McpScope::ProjectRw,
    };
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO mcp_agents (id,agent_id,display_name,token_hash,scope,created_at,updated_at)
            VALUES (?1,?1,?1,?1,'project_rw','2026-12-04','2026-12-04')", [id])?;
        conn.execute("INSERT INTO mcp_agent_grants (id,agent_row_id,project_id,created_at)
            VALUES (?1,?1,?2,'2026-12-04')", [id,root])?;
        Ok(())
    }).unwrap();
    Actor::agent(&row, "mcp")
}

#[test]
fn asset_references_obey_scope_state_guards_and_do_not_mutate_on_denial() {
    let (_env, root) = asset_root("security");
    let db = std::sync::Arc::new(setup());
    let asset_a = image_doc(&db, "ws-a", 40, 20);
    let asset_b = image_doc(&db, "ws-b", 40, 20);
    let id_a = asset_id(&asset_a);
    let id_b = asset_id(&asset_b);
    assert_ne!(id_a, id_b);
    let a = register_agent(&db, "agent-a", "ws-a");
    let b = register_agent(&db, "agent-b", "ws-b");
    let ui = Actor::ui();
    let image = |id: &str| -> VisualInput {
        serde_json::from_value(serde_json::json!({
            "title":"Shared", "kind":"static_image", "sourceFormat":"json",
            "sourceContent":serde_json::json!({"assetId":id}).to_string()
        }))
        .unwrap()
    };
    let create = |actor: &Actor, ws, id: &str| {
        db.with_transaction(|conn| {
            Core::new(conn).create_visual_in_workspace(actor, ws, None, &image(id))
        })
    };
    let ctx = task_dock_lib::mcp::tools::ToolCtx {
        db: db.clone(),
        agent: McpAgentRow {
            row_id: "agent-a".into(),
            agent_id: "agent-a".into(),
            display_name: "agent-a".into(),
            scope: McpScope::ProjectRw,
        },
        emit: std::sync::Arc::new(|_| {}),
    };
    let mcp_deny = |asset: &str| {
        task_dock_lib::mcp::tools::run_tool_call(
            &ctx,
            "taskdock_collab_create_visualization",
            &serde_json::json!({
                "project_id":"plan-a", "title":"MCP denied", "kind":"static_image",
                "source_format":"json", "source_content":image(asset).source_content,
            }),
        )
        .unwrap_err()
    };
    let mcp_foreign = mcp_deny(&id_b);
    let mcp_unknown = mcp_deny("va_missing");
    assert_eq!(
        mcp_foreign.code,
        task_dock_lib::mcp::protocol::ERR_FORBIDDEN
    );
    assert_eq!(mcp_foreign.code, mcp_unknown.code);
    assert_eq!(mcp_foreign.message, mcp_unknown.message);
    let allowed_a = create(&a, "ws-a", &id_a).unwrap();
    let allowed_b = create(&b, "ws-b", &id_b).unwrap();
    let denied = create(&a, "ws-a", &id_b).unwrap_err();
    let unknown = create(&a, "ws-a", "va_missing").unwrap_err();
    assert_eq!(denied.to_string(), unknown.to_string());
    assert!(matches!(
        create(&b, "ws-b", &id_a),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        create(&a, "ws-a", "some/path.png"),
        Err(AppError::Validation(_))
    ));
    db.with_transaction(|conn| {
        let core = Core::new(conn);
        assert_eq!(
            core.read_visual_asset(&a, &id_b).unwrap_err().to_string(),
            core.read_visual_asset(&a, "va_missing").unwrap_err().to_string()
        );
        assert!(core.read_visual_asset_in_document(&ui, &id_b, &allowed_a.id).is_err());
        assert!(core.list_visual_assets(&a, "plan-a", Some(&allowed_b.id)).is_err());
        let patch = VisualPatch { source_content: Some(image(&id_b).source_content), ..Default::default() };
        assert!(matches!(core.update_visual(&a, &allowed_a.id, allowed_a.revision, &patch, "blocked"),
            Err(AppError::Forbidden(_))));
        let prototype: VisualInput = serde_json::from_value(serde_json::json!({
            "title":"Prototype", "kind":"prototype",
            "sourceContent":serde_json::json!({"pages":[{"id":"p","name":"p","width":360,"height":800,
                "components":[{"id":"image","type":"image","props":{"assetId":id_b}}]}]}).to_string()
        })).unwrap();
        let prototype_error = core.create_visual_in_workspace(&a, "ws-a", None, &prototype).unwrap_err();
        assert!(matches!(prototype_error, AppError::Forbidden(_)), "{prototype_error:?}");
        // Simulate a pre-fix corrupted historical reference without mutating
        // the current document; attempting to restore must create no new row.
        let version = core.visual_version(&a, &allowed_a.id, allowed_a.version)?;
        let mut old: serde_json::Value = serde_json::from_str(&version.snapshot)?;
        old["sourceContent"] = serde_json::json!(patch.source_content);
        conn.execute("UPDATE collab_visual_versions SET snapshot_json=?2 WHERE document_id=?1",
            [&allowed_a.id, &old.to_string()])?;
        assert!(matches!(core.restore_visual(&a, &allowed_a.id, 1, allowed_a.revision),
            Err(AppError::Forbidden(_))));
        assert_eq!(core.get_visual(&a, &allowed_a.id)?.source_content, allowed_a.source_content);
        assert_eq!(core.visual_versions(&a, &allowed_a.id, None, None)?.total, 1);
        conn.execute("DELETE FROM mcp_agent_grants WHERE agent_row_id='agent-a'", [])?;
        assert!(matches!(core.update_visual(&a,&allowed_a.id,allowed_a.revision,&VisualPatch::default(),"revoked"),
            Err(AppError::Forbidden(_))));
        core.archive_visual_asset(&ui, &id_b)?;
        assert!(core.read_visual_asset_in_document(&b, &id_b, &allowed_b.id).is_ok());
        assert!(matches!(core.create_visual_in_workspace(&b,"ws-b",None,&image(&id_b)),
            Err(AppError::Forbidden(_))));
        let archived = core.delete_visual(&ui, &allowed_b.id)?;
        assert!(core.update_visual(&b,&archived.id,archived.revision,&VisualPatch::default(),"archived").is_err());
        assert!(core.restore_visual(&b,&archived.id,1,archived.revision).is_err());
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='ws-a'", [])?;
        assert!(core.archive_visual_asset(&ui, &id_a).is_err());
        assert!(core.update_visual(&ui, &allowed_a.id, allowed_a.revision, &VisualPatch::default(), "archived").is_err());
        let total: i64=conn.query_row("SELECT count(*) FROM collab_visual_docs",[],|r|r.get(0))?;
        assert_eq!(total,4);
        Ok(())
    }).unwrap();
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn managed_asset_integrity_rejects_tampering_and_original_reimport_repairs_history() {
    let (_env, root) = asset_root("integrity");
    let db = setup();
    let ui = Actor::ui();
    let first = image_doc(&db, "ws-a", 41, 20);
    let id = asset_id(&first);
    let original = db.with_conn(|conn| {
        Ok(Core::new(conn).list_visual_assets(&ui, "plan-a", Some(&first.id))?.remove(0))
    }).unwrap();
    let expected_bytes = png(41, 20);
    let path = std::path::Path::new(&original.path);
    let read = || db.with_conn(|conn| {
        Core::new(conn).read_visual_asset_in_document(&ui, &id, &first.id)
    });
    assert_eq!(read().unwrap().sha256, original.sha256);
    std::fs::remove_file(path).unwrap();
    assert!(matches!(read(), Err(AppError::NotFound(_))));
    std::fs::write(path, &expected_bytes).unwrap();
    let mut modified = expected_bytes.clone();
    modified.push(1);
    let mut jpeg = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(41, 20).write_to(&mut jpeg, image::ImageFormat::Jpeg).unwrap();
    let wrong_encoding = jpeg.into_inner();
    for bytes in [modified, png(40, 21), wrong_encoding.clone()] {
        std::fs::write(path, bytes).unwrap();
        let result = read();
        assert!(matches!(&result, Err(AppError::Validation(message)) if message.contains("重新导入原图")));
    }
    // Also reject a mismatched legacy row whose originally recorded digest
    // *does* match the JPEG bytes lying behind its declared PNG extension.
    db.with_transaction(|conn| {
        let wrong_sha = task_dock_lib::collab::util::sha256_bytes(&wrong_encoding);
        conn.execute("UPDATE collab_visual_assets SET sha256=?2 WHERE id=?1", [&id, &wrong_sha])?;
        assert!(matches!(
            Core::new(conn).read_visual_asset_in_document(&ui, &id, &first.id),
            Err(AppError::Validation(_))
        ));
        conn.execute("UPDATE collab_visual_assets SET sha256=?2 WHERE id=?1", [&id, &original.sha256])?;
        Ok(())
    }).unwrap();
    let another = image_doc(&db, "ws-a", 64, 28);
    let second = db.with_transaction(|conn| {
        Core::new(conn).update_visual(&ui, &first.id, first.revision, &VisualPatch {
            source_content: Some(another.source_content.clone()), ..Default::default()
        }, "new image")
    }).unwrap();
    let restore = || db.with_transaction(|conn| {
        Core::new(conn).restore_visual(&ui, &first.id, first.version, second.revision)
    });
    assert!(matches!(restore(), Err(AppError::Validation(_))));
    db.with_conn(|conn| {
        let core = Core::new(conn);
        assert_eq!(core.get_visual(&ui, &first.id)?.revision, second.revision);
        assert_eq!(core.visual_versions(&ui, &first.id, None, None)?.total, 2);
        Ok(())
    }).unwrap();
    let source = root.join("original.png");
    std::fs::write(&source, &expected_bytes).unwrap();
    let repaired = asset_tx(&db, |conn, files| {
        Core::new(conn).import_visual_asset(&ui, "plan-a", &VisualAssetInput {
            path: source.to_string_lossy().into_owned(),
            title: "Original repair".into(),
            document_id: None,
        }, files)
    }).unwrap();
    assert_eq!(repaired.id, id);
    assert_eq!(repaired.sha256, original.sha256);
    assert_ne!(repaired.path, original.path);
    assert!(path.exists(), "repair must not overwrite or remove any pre-existing file");
    assert_eq!(std::fs::read(&repaired.path).unwrap(), expected_bytes);
    let restored = restore().unwrap();
    assert_eq!(asset_id(&restored), id);
    let result = read().unwrap();
    assert_eq!(result.sha256, original.sha256);
    assert_eq!((result.width, result.height), (Some(41), Some(20)));
    std::env::remove_var("TASK_DOCK_DATA_DIR");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn archived_asset_is_editable_in_place_and_restorable_but_cannot_gain_new_slots() {
    let (_env, root) = asset_root("archived-asset");
    let db = setup();
    let ui = Actor::ui();
    let agent = register_agent(&db, "asset-reader", "ws-a");
    let other_agent = register_agent(&db, "other-asset-reader", "ws-b");
    let original = image_doc(&db, "ws-a", 24, 10);
    let fresh = image_doc(&db, "ws-a", 28, 12);
    let id = asset_id(&original);
    let mut revised = dsl(&original);
    revised["annotations"] = serde_json::json!([
        {"shape":"rect","x":2,"y":3,"w":6,"h":4,"note":"archived image, current draft"}
    ]);
    db.with_transaction(|conn| {
        let core = Core::new(conn);
        core.archive_visual_asset(&ui, &id)?;
        assert_eq!(core.list_visual_assets(&agent, "plan-a", Some(&original.id))?[0].status, "archived");
        assert!(core.list_visual_assets(&agent, "plan-a", None)?.iter().all(|asset| asset.id != id));
        assert!(core.read_visual_asset_in_document(&agent, &id, &original.id).is_ok());
        assert!(matches!(core.read_visual_asset_in_document(&other_agent, &id, &original.id),
            Err(AppError::Forbidden(_))));
        let new_slot = VisualPatch {
            preview_asset: Some(id.clone()),
            source_content: Some(revised.to_string()),
            ..Default::default()
        };
        assert!(matches!(core.update_visual(&agent, &original.id, original.revision, &new_slot, "blocked"),
            Err(AppError::Forbidden(_))));
        assert_eq!(core.visual_versions(&agent, &original.id, None, None)?.total, 1);
        let edited = core.update_visual(&agent, &original.id, original.revision, &VisualPatch {
            source_content: Some(revised.to_string()), ..Default::default()
        }, "allowed")?;
        assert_eq!(dsl(&edited)["annotations"][0]["note"], "archived image, current draft");
        let replaced = core.update_visual(&agent, &edited.id, edited.revision, &VisualPatch {
            source_content: Some(fresh.source_content.clone()), ..Default::default()
        }, "replace")?;
        assert!(matches!(core.restore_visual(&other_agent, &edited.id, edited.version, replaced.revision),
            Err(AppError::Forbidden(_))));
        let restored = core.restore_visual(&agent, &edited.id, edited.version, replaced.revision)?;
        assert_eq!(asset_id(&restored), id);
        assert_eq!(core.visual_versions(&agent, &edited.id, None, None)?.total, 4);
        conn.execute("DELETE FROM mcp_agent_grants WHERE agent_row_id='asset-reader'", [])?;
        assert!(matches!(core.restore_visual(&agent, &edited.id, 1, restored.revision),
            Err(AppError::Forbidden(_))));
        assert_eq!(core.visual_versions(&ui, &edited.id, None, None)?.total, 4);
        Ok(())
    }).unwrap();
    // Reimporting bytes does not use the fact that they are identical to bypass archive state.
    let source = root.join("archived.png");
    std::fs::write(&source, png(24, 10)).unwrap();
    let reimported = asset_tx(&db, |conn, files| {
        Core::new(conn).import_visual_asset(&ui, "plan-a", &VisualAssetInput {
            path: source.to_string_lossy().into_owned(), title: "Same image".into(), document_id: None,
        }, files)
    }).unwrap();
    assert_eq!(reimported.id, id);
    assert_eq!(reimported.status, "archived");
    assert!(matches!(asset_tx(&db, |conn, files| {
        Core::new(conn).import_visual_image_bytes(&ui, "ws-a", None, "New archived reference", "",
            "static_image", "archived.png", png(24, 10), files)
    }), Err(AppError::Forbidden(_))));
    std::env::remove_var("TASK_DOCK_DATA_DIR");
    std::fs::remove_dir_all(root).unwrap();
}



fn budget_prototype(groups: &[&[String]]) -> VisualInput {
    let pages: Vec<_> = groups.iter().enumerate().map(|(page, ids)| {
        let components: Vec<_> = ids.iter().enumerate().map(|(slot, id)| {
            serde_json::json!({
                "id": format!("p{page}-c{slot}"), "type": "image", "props": {"assetId": id}
            })
        }).collect();
        serde_json::json!({"id": format!("p{page}"), "components": components})
    }).collect();
    VisualInput {
        title: "Asset budget fixture".into(),
        description: String::new(),
        kind: "prototype".into(),
        source_format: "json".into(),
        source_content: serde_json::json!({"pages": pages}).to_string(),
        plan_id: None,
        preview_asset: None,
        authoring_mode: None,
    }
}

fn budget_asset(db: &Db, directory: &std::path::Path, index: usize, size: Option<u64>) -> String {
    use sha2::{Digest, Sha256};
    let id = format!("va_budget_{index:03}");
    let path = directory.join(format!("{id}.png"));
    let mut bytes = png(index as u32 + 1, 1);
    if let Some(size) = size {
        // File-tail padding is tolerated by PNG, but must still be hashed and budgeted.
        bytes.resize(size as usize, 0);
    }
    std::fs::write(&path, &bytes).unwrap();
    let sha = format!("{:x}", Sha256::digest(&bytes));
    db.with_transaction(|conn| {
        // Intentionally use wrong recorded sizes: metadata, not this column, drives the budget.
        conn.execute(
            "INSERT INTO collab_visual_assets
             (id,project_id,workspace_project_id,path,sha256,size_bytes,mime,ext,created_at)
             VALUES (?1,'plan-a','ws-a',?2,?3,1,'image/png','png','2026-12-04')",
            rusqlite::params![id, path.to_string_lossy().as_ref(), sha],
        )?;
        Ok(())
    }).unwrap();
    id
}

fn assert_budget_validation(error: AppError, detail: &str) {
    assert!(matches!(error, AppError::Validation(message) if message.contains(detail)));
}

#[test]
fn visual_reference_count_limit_deduplicates_across_pages_and_matches_mcp() {
    use task_dock_lib::collab::model::MAX_VISUAL_DOCUMENT_ASSET_REFS;
    let (_env, root) = asset_root("ref-count-budget");
    let db = std::sync::Arc::new(setup());
    let ui = Actor::ui();
    let directory = root.join("collab-assets").join("plan-a");
    std::fs::create_dir_all(&directory).unwrap();
    let ids: Vec<_> = (0..=MAX_VISUAL_DOCUMENT_ASSET_REFS)
        .map(|i| budget_asset(&db, &directory, i, None)).collect();
    let accepted = &ids[..MAX_VISUAL_DOCUMENT_ASSET_REFS];
    let create = |input: &VisualInput| db.with_transaction(|conn| {
        Core::new(conn).create_visual_in_workspace(&ui, "ws-a", None, input)
    });
    let doc = create(&budget_prototype(&[accepted, accepted])).unwrap();
    let rejected = budget_prototype(&[&ids]);
    let limit = format!("{MAX_VISUAL_DOCUMENT_ASSET_REFS} 个");
    assert_budget_validation(create(&rejected).unwrap_err(), &limit);

    register_agent(&db, "budget-agent", "ws-a");
    let ctx = task_dock_lib::mcp::tools::ToolCtx {
        db: db.clone(),
        agent: McpAgentRow {
            row_id: "budget-agent".into(),
            agent_id: "budget-agent".into(),
            display_name: "budget-agent".into(),
            scope: McpScope::ProjectRw,
        },
        emit: std::sync::Arc::new(|_| {}),
    };
    let outcome = task_dock_lib::mcp::tools::run_tool_call(
        &ctx,
        "taskdock_collab_create_visualization",
        &serde_json::json!({
            "project_id":"plan-a", "title":rejected.title, "kind":"prototype",
            "source_format":"json", "source_content":rejected.source_content
        }),
    ).unwrap();
    assert_eq!(outcome["isError"], true);
    let error: serde_json::Value =
        serde_json::from_str(outcome["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(error["error"], "VALIDATION_ERROR");
    assert!(error["message"].as_str().unwrap().contains(&limit), "{error:?}");

    db.with_conn(|conn| {
        let counts: (i64, i64, i64) = conn.query_row(
            "SELECT (SELECT count(*) FROM collab_visual_docs),
              (SELECT count(*) FROM collab_visual_versions),
              (SELECT count(*) FROM collab_visual_assets)",
            [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        assert_eq!(counts, (1, 1, ids.len() as i64));
        assert_eq!(Core::new(conn).get_visual(&ui, &doc.id)?.revision, 1);
        Ok(())
    }).unwrap();
    assert_eq!(std::fs::read_dir(&directory).unwrap().count(), ids.len());
    std::env::remove_var("TASK_DOCK_DATA_DIR");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn visual_reference_byte_budget_checks_all_metadata_before_hashing_and_writing() {
    use std::io::Write;
    use task_dock_lib::collab::model::{
        MAX_VISUAL_ASSET_READ_BYTES, MAX_VISUAL_DOCUMENT_ASSET_BYTES,
    };
    let (_env, root) = asset_root("ref-byte-budget");
    let db = setup();
    let ui = Actor::ui();
    let directory = root.join("collab-assets").join("plan-a");
    std::fs::create_dir_all(&directory).unwrap();
    let at_limit = (MAX_VISUAL_DOCUMENT_ASSET_BYTES / MAX_VISUAL_ASSET_READ_BYTES) as usize;
    let mut ids: Vec<_> = (0..at_limit)
        .map(|i| budget_asset(&db, &directory, i, Some(MAX_VISUAL_ASSET_READ_BYTES))).collect();
    let boundary = budget_prototype(&[&ids, &ids[..1]]);
    let doc = db.with_transaction(|conn| {
        Core::new(conn).create_visual_in_workspace(&ui, "ws-a", None, &boundary)
    }).unwrap();
    // Corrupt the first sorted file without changing its length. At the boundary,
    // the very first content verification fails SHA. Beyond it the budget must
    // reject before that content verification would have been reached.
    std::fs::OpenOptions::new().write(true).open(directory.join(format!("{}.png", ids[0])))
        .unwrap().write_all(&[0]).unwrap();
    ids.push(budget_asset(&db, &directory, at_limit, None));
    let update = |content: &VisualInput| db.with_transaction(|conn| {
        Core::new(conn).update_visual(
            &ui, &doc.id, doc.revision,
            &VisualPatch { source_content: Some(content.source_content.clone()), ..Default::default() },
            "budget test",
        )
    });
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tracing_subscriber::prelude::*;

    struct AssetReadCounter(std::sync::Arc<AtomicUsize>);
    impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for AssetReadCounter {
        fn on_event(
            &self,
            event: &tracing::Event<'_>,
            _ctx: tracing_subscriber::layer::Context<'_, S>,
        ) {
            if event.metadata().target() == "task_dock_lib::visual_asset_io" {
                self.0.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
    let reads = std::sync::Arc::new(AtomicUsize::new(0));
    let subscriber = tracing_subscriber::registry().with(AssetReadCounter(reads.clone()));
    tracing::subscriber::with_default(subscriber, || {
        assert_budget_validation(update(&boundary).unwrap_err(), "完整性校验失败");
        // Positive control proves this observer sees real content-read attempts.
        assert_eq!(reads.swap(0, Ordering::Relaxed), 1);
        let mib = MAX_VISUAL_DOCUMENT_ASSET_BYTES / (1024 * 1024);
        assert_budget_validation(
            update(&budget_prototype(&[&ids])).unwrap_err(), &format!("总预算超过 {mib} MiB")
        );
        assert_eq!(reads.load(Ordering::Relaxed), 0);
    });
    db.with_conn(|conn| {
        let saved = Core::new(conn).get_visual(&ui, &doc.id)?;
        assert_eq!((saved.revision, saved.version), (doc.revision, doc.version));
        assert_eq!(saved.source_content, doc.source_content);
        assert_eq!(Core::new(conn).visual_versions(&ui, &doc.id, None, None)?.total, 1);
        let count: i64 = conn.query_row("SELECT count(*) FROM collab_visual_assets", [], |r| r.get(0))?;
        assert_eq!(count, ids.len() as i64);
        Ok(())
    }).unwrap();
    assert_eq!(std::fs::read_dir(&directory).unwrap().count(), ids.len());
    std::env::remove_var("TASK_DOCK_DATA_DIR");
    std::fs::remove_dir_all(root).unwrap();
}
