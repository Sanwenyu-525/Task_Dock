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
    get_ipc_response(
        window,
        tauri::webview::InvokeRequest {
            cmd: command.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: if cfg!(any(windows, target_os = "android")) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .unwrap(),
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
