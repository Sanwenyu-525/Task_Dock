//! Tauri 命令派发与 JSON 契约回归；MockRuntime 不代表原生 WebView 验收。
use super::*;
use serde_json::{json, Value};
use std::sync::Arc;
use task_dock_lib::{commands::development_lifecycle_actions, development_lifecycle, project_hub};
use tauri::test::{
    get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY,
};

fn app() -> tauri::App<MockRuntime> {
    let db = Arc::new(setup());
    delivery::seed(&db);
    mock_builder()
        .manage(db)
        .invoke_handler(tauri::generate_handler![
            development_lifecycle::development_lifecycle_items,
            development_lifecycle::development_lifecycle_object,
            development_lifecycle::links::development_lifecycle_create_feature,
            development_lifecycle::links::development_lifecycle_create_feature_receipt,
            development_lifecycle::quality::development_lifecycle_quality,
            development_lifecycle::quality::development_lifecycle_accept,
            development_lifecycle::releases::development_lifecycle_releases,
            development_lifecycle::releases::development_lifecycle_write_release,
            development_lifecycle_actions::development_lifecycle_preview_issue,
            development_lifecycle_actions::development_lifecycle_create_issue,
            development_lifecycle_actions::development_lifecycle_write_issue,
            project_hub::commands::project_hub_goal_create,
            project_hub::commands::project_hub_goal_update,
            project_hub::commands::project_hub_deliverable_create,
            project_hub::commands::project_hub_deliverable_transition,
            project_hub::commands::project_hub_deliverable_history,
        ])
        .build(mock_context(noop_assets()))
        .unwrap()
}

fn invoke(
    window: &tauri::WebviewWindow<MockRuntime>,
    command: &str,
    args: Value,
) -> Result<Value, Value> {
    let origin = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    invoke_at(window, command, args, origin.parse().unwrap())
}

fn invoke_at(
    window: &tauri::WebviewWindow<MockRuntime>,
    command: &str,
    args: Value,
    url: tauri::Url,
) -> Result<Value, Value> {
    get_ipc_response(
        window,
        tauri::webview::InvokeRequest {
            cmd: command.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url,
            body: tauri::ipc::InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        },
    )
    .map(|body| body.deserialize().unwrap())
}

#[test]
fn ipc_signed_issue_create_requires_bound_confirmation_and_replays() {
    let app = app();
    let window = tauri::WebviewWindowBuilder::new(&app, "workspace", Default::default())
        .build()
        .unwrap();
    let mut request = json!({
        "workspaceProjectId": "a",
        "planningProjectId": "current",
        "input": {
            "kind": "feature",
            "title": "IPC 创建的需求",
            "clientRequestId": "ipc-confirmed-create"
        }
    });
    let missing = invoke(
        &window,
        "development_lifecycle_create_issue",
        request.clone(),
    )
    .unwrap_err();
    assert_eq!(missing["code"], "PERMISSION_DENIED");
    let preview = invoke(
        &window,
        "development_lifecycle_preview_issue",
        request.clone(),
    )
    .unwrap();
    assert_eq!(preview["workspaceProjectId"], "a");
    assert_eq!(preview["planningProjectId"], "current");
    assert_eq!(preview["scope"]["kind"], "feature");
    assert!(preview["candidates"].is_array());
    request["confirmation"] = json!({
        "previewToken": preview["previewToken"],
        "confirmed": true
    });
    let mut mixed = request.clone();
    mixed["confirmed"] = json!(true);
    let rejected = invoke(&window, "development_lifecycle_create_issue", mixed).unwrap_err();
    assert_eq!(rejected["code"], "PERMISSION_DENIED");
    let other = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let wrong_window = invoke(
        &other,
        "development_lifecycle_create_issue",
        request.clone(),
    )
    .unwrap_err();
    assert_eq!(wrong_window["code"], "CONFLICT");
    let mut spoofed = request.clone();
    spoofed["input"]["sourceSession"] = json!("untrusted");
    let denied = invoke(&window, "development_lifecycle_preview_issue", spoofed).unwrap_err();
    assert_eq!(denied["code"], "VALIDATION_ERROR");
    let result = invoke(
        &window,
        "development_lifecycle_create_issue",
        request.clone(),
    )
    .unwrap();
    let id = result["issue"]["id"].as_str().unwrap();
    let replay = invoke(&window, "development_lifecycle_create_issue", request).unwrap();
    assert_eq!(replay["issue"]["id"], id);
    assert_eq!(replay["idempotentReplay"], true);
    assert_eq!(result["idempotentReplay"], false);
    check_created_issue(&window, id, "IPC 创建的需求");
}

#[test]
fn ipc_issue_create_read_write_preserves_scope_and_revision_errors() {
    let app = app();
    let window = tauri::WebviewWindowBuilder::new(&app, "workspace", Default::default())
        .build()
        .unwrap();
    let title = "IPC manual intake smoke";
    let input = json!({"kind":"feature","title":title});
    let preview = invoke(
        &window,
        "development_lifecycle_preview_issue",
        json!({
            "workspaceProjectId":"a","planningProjectId":"current","input":input
        }),
    )
    .unwrap();
    assert_eq!(preview["workspaceProjectId"], "a");
    assert_eq!(preview["planningProjectId"], "current");
    let preview_id = preview["previewId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .expect("preview returns an ID");
    let create = |preview_id: &str, confirmed: bool| {
        invoke(
            &window,
            "development_lifecycle_create_issue",
            json!({
                "workspaceProjectId":"a","planningProjectId":"current","input":input,
                "clientRequestId":"ipc-manual-intake","previewId":preview_id,"confirmed":confirmed
            }),
        )
    };
    let unconfirmed = create(preview_id, false).unwrap_err();
    assert_eq!(unconfirmed["code"], "VALIDATION_ERROR");
    let unknown_id = uuid::Uuid::new_v4().to_string();
    let wrong_preview = create(&unknown_id, true).unwrap_err();
    assert_eq!(wrong_preview["code"], "CONFLICT");
    let before_confirmation = invoke(
        &window,
        "development_lifecycle_items",
        json!({"request":{"workspaceProjectId":"a","query":title}}),
    )
    .unwrap();
    assert!(before_confirmation["items"].as_array().unwrap().is_empty());

    let result = create(preview_id, true).unwrap();
    let id = result["issue"]["id"].as_str().unwrap();
    let replay = create(preview_id, true).unwrap();
    assert_eq!(replay["issue"]["id"], id);
    assert_eq!(replay["idempotentReplay"], true);
    check_created_issue(&window, id, title);
}

fn check_created_issue(window: &tauri::WebviewWindow<MockRuntime>, id: &str, title: &str) {
    let target =
        json!({"workspaceProjectId":"a","planningProjectId":"current","kind":"issue","id":id});
    let list = invoke(
        window,
        "development_lifecycle_items",
        json!({
            "request":{"workspaceProjectId":"a","query":title}
        }),
    )
    .unwrap();
    assert!(list["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["ref"]["id"] == id));
    let started = invoke(
        window,
        "development_lifecycle_write_issue",
        json!({
            "target":target,"expectedRevision":1,"action":{"kind":"start"}
        }),
    )
    .unwrap();
    assert_eq!(started["status"], "in_progress");
    assert_eq!(started["revision"], 2);
    let stale = invoke(
        window,
        "development_lifecycle_write_issue",
        json!({
            "target":target,"expectedRevision":1,"action":{"kind":"close","reason":"过期提交"}
        }),
    )
    .unwrap_err();
    assert_eq!(stale["code"], "CONFLICT");
    let detail = invoke(
        window,
        "development_lifecycle_object",
        json!({
            "request":{"ref":target}
        }),
    )
    .unwrap();
    assert_eq!(detail["item"]["nativeStatus"]["value"], "in_progress");
    let foreign = invoke(window, "development_lifecycle_object", json!({
        "request":{"ref":{"workspaceProjectId":"b","planningProjectId":"current","kind":"issue","id":id}}
    })).unwrap_err();
    assert_eq!(foreign["code"], "PERMISSION_DENIED");
}

#[test]
fn ipc_manual_acceptance_release_and_feedback_keep_persisted_history() {
    let app = app();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let quality = invoke(
        &window,
        "development_lifecycle_quality",
        json!({
            "workspaceProjectId":"a","featureId":"f1"
        }),
    )
    .unwrap();
    let review = json!({"operationId":"ipc-review","expectedRevision":quality["revision"],
    "criteriaVersion":quality["criteriaVersion"],"scopeVersion":quality["scopeVersion"],
    "codeSnapshot":"ipc-test-snapshot","results":[
        {"criterion":"打开预览","verdict":"pass","evidenceKind":"acceptance","evidenceId":"manual-record","note":"人工核对"},
        {"criterion":"显示下一页","verdict":"pass","evidenceKind":"acceptance","evidenceId":"manual-record","note":"人工核对"}
    ]});
    invoke(
        &window,
        "development_lifecycle_accept",
        json!({
            "workspaceProjectId":"a","featureId":"f1","input":review
        }),
    )
    .unwrap();
    let release = invoke(
        &window,
        "development_lifecycle_write_release",
        json!({
            "workspaceProjectId":"a","action":delivery::draft()
        }),
    )
    .unwrap();
    let release_id = release.as_str().unwrap();
    invoke(
        &window,
        "development_lifecycle_write_release",
        json!({
            "workspaceProjectId":"a","action":delivery::publish(release_id, 1)
        }),
    )
    .unwrap();
    invoke(
        &window,
        "development_lifecycle_write_release",
        json!({
            "workspaceProjectId":"a","action":delivery::feedback(release_id, 2)
        }),
    )
    .unwrap();
    let reread = invoke(
        &window,
        "development_lifecycle_releases",
        json!({
            "workspaceProjectId":"a","releaseId":release_id
        }),
    )
    .unwrap();
    let saved = &reread["releases"][0];
    assert_eq!(saved["status"], "published");
    assert_eq!(saved["events"][0]["target"], "隔离测试环境");
    let issue_id = saved["retros"][0]["issueId"].as_str().unwrap();
    let feedback = invoke(&window, "development_lifecycle_object", json!({
        "request":{"ref":{"workspaceProjectId":"a","planningProjectId":"current","kind":"issue","id":issue_id}}
    })).unwrap();
    assert_eq!(feedback["item"]["title"], "预览字号过小");
    let quality = invoke(
        &window,
        "development_lifecycle_quality",
        json!({
            "workspaceProjectId":"a","featureId":"f1"
        }),
    )
    .unwrap();
    assert_eq!(
        quality["history"][0]["results"][0]["evidenceTitle"],
        "人工核对两条预览标准"
    );
}

#[test]
fn ipc_v126_goal_revision_and_deliverable_review_use_camel_case_contracts() {
    let app = app();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let goal = invoke(
        &window,
        "project_hub_goal_create",
        json!({
            "projectId":"a","input":{"title":"通过正常 IPC 登记目标"}
        }),
    )
    .unwrap();
    let goal_id = goal["id"].as_str().unwrap();
    let update = json!({"projectId":"a","goalId":goal_id,
        "patch":{"expectedRevision":1,"title":"目标已有可度量结果"}});
    let updated = invoke(&window, "project_hub_goal_update", update.clone()).unwrap();
    assert_eq!(updated["revision"], 2);
    assert_eq!(
        invoke(&window, "project_hub_goal_update", update).unwrap_err()["code"],
        "CONFLICT"
    );
    let artifact = invoke(&window, "project_hub_deliverable_create", json!({
        "projectId":"a","input":{"title":"IPC 交付物","kind":"build","evidence":"build-ipc/report"}
    })).unwrap();
    let artifact_id = artifact["id"].as_str().unwrap();
    let submitted = invoke(
        &window,
        "project_hub_deliverable_transition",
        json!({
            "projectId":"a","deliverableId":artifact_id,"expectedRevision":1,"action":"submit"
        }),
    )
    .unwrap();
    assert_eq!(submitted["status"], "produced");
    let accepted = invoke(
        &window,
        "project_hub_deliverable_transition",
        json!({
            "projectId":"a","deliverableId":artifact_id,"expectedRevision":2,"action":"accept",
            "input":{"reviewNote":"人工验收通过"}
        }),
    )
    .unwrap();
    assert_eq!(accepted["status"], "accepted");
    assert_eq!(accepted["reviewNote"], "人工验收通过");
    let history = invoke(
        &window,
        "project_hub_deliverable_history",
        json!({
            "projectId":"a","deliverableId":artifact_id
        }),
    )
    .unwrap();
    assert_eq!(history.as_array().unwrap().len(), 3);
}

#[test]
fn ipc_exact_feature_receipt_typed_no_write_and_trusted_webview_only() {
    use tauri::Manager;
    let app = app();
    let window = tauri::WebviewWindowBuilder::new(&app, "workspace", Default::default())
        .build()
        .unwrap();
    let request = json!({
        "workspaceProjectId":"a", "issueId":"i1", "planningProjectId":"old",
        "expectedIssueRevision":1, "operationId":"ipc-exact-feature-receipt",
        "title":"IPC 原始关联功能", "description":"原说明", "acceptanceCriteria":"原标准",
        "priority":"P1"
    });
    let lookup = |webview: &tauri::WebviewWindow<MockRuntime>, original: Value| {
        invoke(webview, "development_lifecycle_create_feature_receipt", json!({"original": original}))
    };
    let db = app.state::<Arc<Db>>();
    let counts = || db.with_read(|conn| {
        let mut out = Vec::new();
        for table in ["planning_features", "planning_activity", "collab_issue_feature_links", "collab_audit", "development_lifecycle_operations"] {
            out.push(conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get::<_, i64>(0))?);
        }
        Ok(out)
    }).unwrap();
    let initial = counts();
    assert_eq!(lookup(&window, request.clone()).unwrap(), json!({"state":"notObserved"}));
    assert_eq!(counts(), initial);
    let created = invoke(&window, "development_lifecycle_create_feature", json!({"request": request.clone()})).unwrap();
    db.with_transaction(|conn| {
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='a'", [])?;
        Ok(())
    }).unwrap();
    let after_create = counts();
    let receipt = lookup(&window, request.clone()).unwrap();
    assert_eq!(receipt["state"], "committed");
    assert_eq!(receipt["historicalReceipt"]["featureId"], created["featureId"]);
    assert_eq!(receipt["historicalReceipt"]["linkId"], created["link"]["id"]);
    assert_eq!(receipt["historicalReceipt"], json!({"featureId":created["featureId"],"linkId":created["link"]["id"]}));

    let mut wrong = request.clone();
    wrong["title"] = json!("改变后的标题");
    assert_eq!(lookup(&window, wrong).unwrap_err()["code"], "CONFLICT");
    let mut actor_spoof = request.clone();
    actor_spoof["actorId"] = json!("another-actor");
    assert!(lookup(&window, actor_spoof).is_err());

    // An untrusted child/browser-style WebView must not acquire local-user scope.
    let browser_window = tauri::WebviewWindowBuilder::new(&app, "browser-tab-r16", Default::default())
        .build()
        .unwrap();
    assert_eq!(lookup(&browser_window, request).unwrap_err()["code"], "PERMISSION_DENIED");
    assert_eq!(counts(), after_create);
}

#[test]
fn ipc_exact_feature_receipt_rejects_local_custom_preview_and_non_app_origins_on_main() {
    use tauri::Manager;
    let db = Arc::new(setup());
    let mut context = mock_context::<MockRuntime, _>(noop_assets());
    context.config_mut().build.dev_url = Some("http://localhost:1420".parse().unwrap());
    // Mirror the real app's registered URI scheme so Tauri treats it as local.
    // MockRuntime does not load any actual file or network page.
    let app = mock_builder()
        .manage(db)
        .register_uri_scheme_protocol("taskdock-preview", |_, _| {
            tauri::http::Response::new(Vec::<u8>::new())
        })
        .invoke_handler(tauri::generate_handler![
            development_lifecycle::links::development_lifecycle_create_feature,
            development_lifecycle::links::development_lifecycle_create_feature_receipt,
        ])
        .build(context)
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(
        &app,
        "main",
        tauri::WebviewUrl::App("index.html".into()),
    ).build().unwrap();
    let original = json!({
        "workspaceProjectId":"a", "issueId":"i1", "planningProjectId":"old",
        "expectedIssueRevision":1, "operationId":"ipc-receipt-origin",
        "title":"原功能", "priority":"P1"
    });
    let app_url: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    }.parse().unwrap();
    window.navigate(app_url.clone()).unwrap();
    assert_eq!(window.url().unwrap(), app_url);
    let saved = invoke_at(
        &window, "development_lifecycle_create_feature", json!({"request":original.clone()}), app_url.clone(),
    ).unwrap();
    let db = app.state::<Arc<Db>>();
    let count = || db.with_read(|conn| Ok(conn.query_row(
        "SELECT COUNT(*) FROM development_lifecycle_operations", [], |r| r.get::<_,i64>(0),
    )?)).unwrap();
    let before = count();
    assert!(before > 0);
    let lookup_at = |url: tauri::Url| {
        // Match the MockRuntime document URL to the actual IPC request URL rather
        // than reuse a hard-coded tauri.localhost origin for a preview document.
        window.navigate(url.clone()).unwrap();
        assert_eq!(window.url().unwrap(), url);
        invoke_at(&window, "development_lifecycle_create_feature_receipt",
            json!({"original":original.clone()}), url)
    };
    let committed = lookup_at(app_url.clone()).unwrap();
    assert_eq!(committed["state"], "committed");
    assert_eq!(committed["historicalReceipt"]["featureId"], saved["featureId"]);

    let preview: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://taskdock-preview.localhost/test-token"
    } else {
        "taskdock-preview://localhost/test-token"
    }.parse().unwrap();
    let denied = lookup_at(preview).unwrap_err();
    // The application guard should reject this registered local protocol even
    // when the genuine WebView label is main and Tauri admits local IPC.
    assert_eq!(denied["code"], "PERMISSION_DENIED");
    assert_eq!(count(), before);

    // The virtual app domain must not authorize an arbitrary extra port.
    let unexpected_port = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost:1421/index.html"
    } else {
        "tauri://localhost:1421/index.html"
    };
    assert!(lookup_at(unexpected_port.parse().unwrap()).is_err());
    assert!(lookup_at("http://localhost:1421/index.html".parse().unwrap()).is_err());
    assert!(lookup_at("http://tauri.localhost.evil.invalid/index.html".parse().unwrap()).is_err());
    let configured_dev = lookup_at("http://localhost:1420/workspace.html".parse().unwrap());
    if tauri::is_dev() {
        assert_eq!(configured_dev.unwrap()["historicalReceipt"]["featureId"], saved["featureId"]);
    } else {
        assert!(configured_dev.is_err());
    }
    assert_eq!(lookup_at(app_url).unwrap(), committed);
    assert_eq!(count(), before);
}

#[test]
fn ipc_exact_release_feedback_receipt_rejects_actor_spoof_and_non_app_webviews() {
    use tauri::Manager;
    let db = Arc::new(setup());
    delivery::seed(&db);
    delivery::accept(&db, delivery::review(&db)).unwrap();
    let id = delivery::write(&db, "a", delivery::draft()).unwrap();
    delivery::write(&db, "a", delivery::publish(&id, 1)).unwrap();
    let mut context = mock_context::<MockRuntime, _>(noop_assets());
    context.config_mut().build.dev_url = Some("http://localhost:1420".parse().unwrap());
    let app = mock_builder()
        .manage(db)
        .register_uri_scheme_protocol("taskdock-preview", |_, _| tauri::http::Response::new(Vec::<u8>::new()))
        .invoke_handler(tauri::generate_handler![
            development_lifecycle::releases::development_lifecycle_release_feedback_receipt,
        ])
        .build(context).unwrap();
    let main = tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::App("index.html".into())).build().unwrap();
    let app_url: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/index.html"
    } else { "tauri://localhost/index.html" }.parse().unwrap();
    main.navigate(app_url.clone()).unwrap();
    assert_eq!(main.url().unwrap(), app_url);
    let original = delivery::feedback(&id, 2);
    let lookup = |window: &tauri::WebviewWindow<MockRuntime>, original: Value| {
        invoke(window, "development_lifecycle_release_feedback_receipt", json!({"workspaceProjectId":"a","original":original}))
    };
    assert_eq!(lookup(&main, original.clone()).unwrap(), json!({"state":"notObserved"}));
    let db = app.state::<Arc<Db>>();
    let saved = delivery::write(&db, "a", original.clone()).unwrap();
    db.with_transaction(|conn| Ok(conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='a'", [])?)).unwrap();
    let count = || db.with_read(|conn| Ok(conn.query_row(
        "SELECT count(*) FROM development_lifecycle_operations", [], |r| r.get::<_,i64>(0),
    )?)).unwrap();
    let stable = count();
    let committed = lookup(&main, original.clone()).unwrap();
    assert_eq!(committed, json!({"state":"committed","historicalReceipt":{"issueId":saved}}));
    let mut spoof = original.clone();
    spoof["actorId"] = json!("another-user");
    assert!(lookup(&main, spoof).is_err());
    let mut other_action = original.clone();
    other_action["kind"] = json!("publish");
    assert!(lookup(&main, other_action).is_err());
    let mut other_revision = original.clone();
    other_revision["expectedRevision"] = json!(3);
    assert_eq!(lookup(&main, other_revision).unwrap_err()["code"], "CONFLICT");
    let browser = tauri::WebviewWindowBuilder::new(&app, "browser-tab-r21", Default::default()).build().unwrap();
    assert_eq!(lookup(&browser, original.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
    let preview: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://taskdock-preview.localhost/test-token"
    } else { "taskdock-preview://localhost/test-token" }.parse().unwrap();
    main.navigate(preview.clone()).unwrap();
    assert_eq!(main.url().unwrap(), preview);
    let denied = invoke_at(&main, "development_lifecycle_release_feedback_receipt",
        json!({"workspaceProjectId":"a","original":original}), preview).unwrap_err();
    assert_eq!(denied["code"], "PERMISSION_DENIED");
    assert_eq!(count(), stable);
}

#[test]
fn ipc_exact_feature_task_receipt_trusted_app_actor_and_origin_bound() {
    use tauri::Manager;
    let db = Arc::new(setup());
    let mut context = mock_context::<MockRuntime, _>(noop_assets());
    context.config_mut().build.dev_url = Some("http://localhost:1420".parse().unwrap());
    let app = mock_builder()
        .manage(db)
        .register_uri_scheme_protocol("taskdock-preview", |_, _| tauri::http::Response::new(Vec::<u8>::new()))
        .invoke_handler(tauri::generate_handler![
            development_lifecycle::feature_task_create::development_lifecycle_create_feature_task,
            development_lifecycle::feature_task_create::development_lifecycle_create_feature_task_receipt,
        ])
        .build(context).unwrap();
    let main = tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::App("index.html".into())).build().unwrap();
    let app_url: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/index.html"
    } else { "tauri://localhost/index.html" }.parse().unwrap();
    main.navigate(app_url.clone()).unwrap();
    assert_eq!(main.url().unwrap(), app_url);
    let original = json!({"workspaceProjectId":"a","planningProjectId":"old","featureId":"fold",
        "expectedFeatureRevision":1,"operationId":"r23-ipc-exact-task","title":"IPC 拆分任务",
        "description":"原说明","priority":2,"relation":"tests"});
    let lookup = |window: &tauri::WebviewWindow<MockRuntime>, input: Value| {
        invoke(window, "development_lifecycle_create_feature_task_receipt", json!({"original":input}))
    };
    let db = app.state::<Arc<Db>>();
    let count = || db.with_read(|conn| Ok(conn.query_row("SELECT count(*) FROM development_lifecycle_operations",[],|r|r.get::<_,i64>(0))?)).unwrap();
    let before = count();
    assert_eq!(lookup(&main, original.clone()).unwrap(), json!({"state":"notObserved"}));
    assert_eq!(count(), before);
    let saved = invoke(&main,"development_lifecycle_create_feature_task",json!({"request":original.clone()})).unwrap();
    db.with_transaction(|conn| Ok(conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='a'", [])?)).unwrap();
    let after = count();
    assert_eq!(lookup(&main, original.clone()).unwrap(), json!({"state":"committed",
        "historicalReceipt":{"taskId":saved["taskId"],"linkId":saved["linkId"]}}));
    let mut spoof = original.clone();
    spoof["actorId"] = json!("other-user");
    assert!(lookup(&main, spoof).is_err());
    let mut digest = original.clone();
    digest["title"] = json!("changed");
    assert_eq!(lookup(&main, digest).unwrap_err()["code"], "CONFLICT");
    let browser = tauri::WebviewWindowBuilder::new(&app,"browser-tab-r23",Default::default()).build().unwrap();
    assert_eq!(lookup(&browser, original.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
    let preview: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://taskdock-preview.localhost/test-token"
    } else { "taskdock-preview://localhost/test-token" }.parse().unwrap();
    main.navigate(preview.clone()).unwrap();
    assert_eq!(main.url().unwrap(), preview);
    let denied = invoke_at(&main,"development_lifecycle_create_feature_task_receipt",json!({"original":original}),preview).unwrap_err();
    assert_eq!(denied["code"],"PERMISSION_DENIED");
    assert_eq!(count(), after);
}
