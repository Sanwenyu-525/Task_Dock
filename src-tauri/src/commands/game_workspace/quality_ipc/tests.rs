//! Real Rust IPC dispatch, SQLite transactions and isolated files; MockRuntime is not native UI acceptance.
use super::*;
use crate::commands::{game_content, game_workspace, project_workspace};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tauri::test::{
    get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY,
};
use tauri::Manager;

type Window = tauri::WebviewWindow<MockRuntime>;

fn ipc(window: &Window, command: &str, args: Value) -> Result<Value, Value> {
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

fn setup() -> tauri::App<MockRuntime> {
    mock_builder()
        .manage(Arc::new(Db::open_in_memory().unwrap()))
        .invoke_handler(tauri::generate_handler![
            project_workspace::workspace_project_save,
            project_workspace::workspace_project_set_status,
            game_content::game_content_save,
            game_content::game_content_get,
            game_content::game_content_design_version_create,
            game_content::game_content_design_version_approve,
            game_content::game_content_test_case_save,
            game_content::game_content_acceptance_overview,
            game_workspace::game_build_save,
            game_test_case_automation_set,
            game_test_execution_request,
            game_test_execution_run,
            game_test_execution_list,
            game_test_fact_list,
        ])
        .build(mock_context(noop_assets()))
        .unwrap()
}

struct Artifact {
    root: PathBuf,
    path: PathBuf,
}
impl Artifact {
    fn new() -> Self {
        // Keep the user-facing Windows path: canonicalize would introduce an unsupported \\?\ prefix.
        let root =
            std::env::temp_dir().join(format!("taskdock-ipc-quality-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("candidate.bin");
        std::fs::write(&path, b"desktop IPC candidate").unwrap();
        Self { root, path }
    }
}
impl Drop for Artifact {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        let _ = std::fs::remove_dir(&self.root);
    }
}

fn create_project(window: &Window, name: &str, artifact: &Artifact) -> Value {
    ipc(
        window,
        "workspace_project_save",
        json!({"name":name,"kind":"game","rootPath":artifact.root}),
    )
    .unwrap()["project"]["id"]
        .clone()
}

struct Fixture {
    app: tauri::App<MockRuntime>,
    window: Window,
    artifact: Artifact,
    input: Value,
    design: Value,
}
impl Fixture {
    fn new() -> Self {
        let app = setup();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let artifact = Artifact::new();
        let project = create_project(&window, "IPC 本机产物验收", &artifact);
        let object = ipc(
            &window,
            "game_content_save",
            json!({"input":{
                "projectId":project,"objectType":"mechanic","name":"候选完整性"
            }}),
        )
        .unwrap()["id"]
            .clone();
        let draft = ipc(
            &window,
            "game_content_design_version_create",
            json!({"input":{
                "projectId":project,"objectId":object,"summary":"IPC 真实基线"
            }}),
        )
        .unwrap();
        let design = ipc(
            &window,
            "game_content_design_version_approve",
            json!({"id":draft["id"]}),
        )
        .unwrap()["id"]
            .clone();
        let case=ipc(&window,"game_content_test_case_save",json!({"input":{
            "projectId":project,"objectId":object,"designVersionId":design,"title":"检查实际候选",
            "steps":"读取登记文件","expected":"摘要相同","mandatory":true
        }})).unwrap();
        let case = ipc(
            &window,
            "game_test_case_automation_set",
            json!({"input":{
                "projectId":project,"objectId":object,"caseId":case["id"],
                "expectedRevision":case["revision"],"automationKind":"artifact_sha256"
            }}),
        )
        .unwrap();
        let build=ipc(&window,"game_build_save",json!({
            "projectId":project,"target":"Windows","status":"success","artifactPath":artifact.path
        })).unwrap()["build"]["id"].clone();
        let input = json!({"projectId":project,"objectId":object,"caseId":case["id"],
            "expectedCaseRevision":case["revision"],"buildId":build,"requestId":"desktop-sha",
            "expectedSha256":format!("{:x}",Sha256::digest(b"desktop IPC candidate"))});
        Self {
            app,
            window,
            artifact,
            input,
            design,
        }
    }
    fn request(&self, input: &Value) -> Result<Value, Value> {
        ipc(
            &self.window,
            "game_test_execution_request",
            json!({"input":input}),
        )
    }
    fn run(&self, input: &Value) -> Result<Value, Value> {
        ipc(
            &self.window,
            "game_test_execution_run",
            json!({"projectId":input["projectId"],"requestId":input["requestId"]}),
        )
    }
    fn list(&self) -> Value {
        ipc(
            &self.window,
            "game_test_execution_list",
            json!({"projectId":self.input["projectId"],"objectId":self.input["objectId"]}),
        )
        .unwrap()
    }
    fn facts(&self) -> Value {
        ipc(
            &self.window,
            "game_test_fact_list",
            json!({"projectId":self.input["projectId"]}),
        )
        .unwrap()
    }
    fn gate(&self) -> Value {
        ipc(
            &self.window,
            "game_content_acceptance_overview",
            json!({
                "projectId":self.input["projectId"],"objectId":self.input["objectId"],
                "designVersionId":self.design,"buildId":self.input["buildId"]
            }),
        )
        .unwrap()["gate"]
            .clone()
    }
    fn db(&self) -> Arc<Db> {
        Arc::clone(self.app.state::<Arc<Db>>().inner())
    }
    fn counts(&self) -> (i64, i64, i64) {
        self.db()
            .with_read(|conn| {
                Ok((
                    conn.query_row(
                        "SELECT COUNT(*) FROM game_test_execution_requests",
                        [],
                        |row| row.get(0),
                    )?,
                    conn.query_row("SELECT COUNT(*) FROM game_test_runs", [], |row| row.get(0))?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM game_test_execution_receipts",
                        [],
                        |row| row.get(0),
                    )?,
                ))
            })
            .unwrap()
    }
    fn archive(&self) {
        ipc(
            &self.window,
            "workspace_project_set_status",
            json!({"id":self.input["projectId"],"status":"archived"}),
        )
        .unwrap();
    }
    fn automation(&self, kind: &str) -> Value {
        ipc(&self.window,"game_test_case_automation_set",json!({"input":{
            "projectId":self.input["projectId"],"objectId":self.input["objectId"],"caseId":self.input["caseId"],
            "expectedRevision":self.input["expectedCaseRevision"],"automationKind":kind
        }})).unwrap()
    }
    fn edit_case(&self) -> Value {
        ipc(&self.window,"game_content_test_case_save",json!({"input":{
            "projectId":self.input["projectId"],"objectId":self.input["objectId"],"caseId":self.input["caseId"],
            "expectedRevision":self.input["expectedCaseRevision"],"designVersionId":self.design,
            "title":"已修订用例","steps":"新的实际步骤","expected":"新的预期","mandatory":true
        }})).unwrap()
    }
}

fn assert_error(reply: Result<Value, Value>, code: &str, label: &str) {
    let error = reply.expect_err(label);
    assert_eq!(error["code"], code, "{label}: {error}");
    assert!(
        error["message"]
            .as_str()
            .is_some_and(|message| !message.is_empty()),
        "{label}: {error}"
    );
}

#[test]
fn desktop_ipc_runs_and_reads_one_controlled_fact_and_object_gate() {
    let f = Fixture::new();
    assert_eq!(f.gate()["approvable"], false);
    let created = f.request(&f.input).unwrap();
    assert_eq!(created["actor"], "local");
    assert_eq!(created["status"], "requested");
    assert!(created["receipt"].is_null());
    assert_eq!(f.counts(), (1, 0, 0));
    assert_eq!(
        f.request(&f.input).unwrap(),
        created,
        "同 requestId 的同内容创建重放"
    );
    let complete = f.run(&f.input).unwrap();
    assert_eq!(complete["status"], "completed");
    assert_eq!(
        complete["receipt"]["executorId"],
        "taskdock.artifact_sha256.v1"
    );
    assert_eq!(complete["receipt"]["result"], "passed");
    assert_eq!(
        complete["receipt"]["actualSha256"],
        f.input["expectedSha256"]
    );
    assert_eq!(complete["receipt"]["artifactSize"], 21);
    assert_eq!(f.run(&f.input).unwrap(), complete, "执行重放不重做写入");
    assert_eq!(
        f.request(&f.input).unwrap(),
        complete,
        "完成后的创建重放读取同一回执"
    );
    assert_eq!(f.list(), json!([complete.clone()]));
    assert_eq!(f.counts(), (1, 1, 1));
    let facts = f.facts();
    assert_eq!(facts["total"], 1);
    let fact = &facts["facts"][0];
    assert_eq!(fact["recordId"], complete["receipt"]["runId"]);
    assert_eq!(fact["trust"], "controlled");
    assert_eq!(fact["evidenceStatus"], "available");
    let gate = f.gate();
    assert_eq!(gate["approvable"], true);
    assert_eq!(gate["status"], "pass");
    assert_eq!(gate["summary"]["pass"], 1);
    assert_eq!(gate["cases"][0]["runId"], complete["receipt"]["runId"]);
    let mut changed = f.input.clone();
    changed["expectedSha256"] = json!("77".repeat(32));
    assert_error(f.request(&changed), "CONFLICT", "同 ID 不同请求内容");
    let mut forged = f.input.clone();
    forged["actor"] = json!("agent:forged");
    assert!(f.request(&forged).is_err(), "调用方不能输入本机身份");
    assert_eq!(f.counts(), (1, 1, 1));
}

#[path = "tests/rejections.rs"]
mod rejections;
