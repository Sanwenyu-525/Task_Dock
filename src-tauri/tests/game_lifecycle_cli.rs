//! 使用正式 taskdock CLI 可执行文件和独立 SQLite 库验收游戏研发生命周期。

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};
use task_dock_lib::db::Db;
use task_dock_lib::mcp::{auth, permissions};

#[path = "game_lifecycle_cli/local_replay.rs"]
mod local_replay;
#[path = "game_lifecycle_cli/quality.rs"]
mod quality;
#[path = "game_lifecycle_cli/requirements.rs"]
mod requirements;

struct Run {
    dir: PathBuf,
    database: PathBuf,
    token: String,
    steps: Vec<Value>,
}

impl Run {
    fn call(&mut self, agent: bool, args: &[&str], error: Option<&str>) -> Value {
        let mut command = Command::new(env!("CARGO_BIN_EXE_taskdock"));
        command
            .arg("--json")
            .args(args)
            .env("TASK_DOCK_DATA_DIR", &self.dir)
            .env("TASKDOCK_DB_PATH", &self.database)
            .env_remove("TASKDOCK_AGENT_TOKEN")
            .env_remove("TASKDOCK_CLI_READONLY");
        if agent {
            command.env("TASKDOCK_AGENT_TOKEN", &self.token);
        }
        let output = command.output().expect("启动 taskdock 子进程");
        let reply: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|err| {
            panic!(
                "CLI JSON 解析失败 {err}，错误输出 {}",
                String::from_utf8_lossy(&output.stderr)
            )
        });
        let cmd = args.iter().take(3).collect::<Vec<_>>();
        self.steps.push(json!({"command": cmd, "agent": agent, "exitCode": output.status.code(), "error": reply["error"],
            "stage": reply["data"]["stage"], "revision": reply["data"]["revision"],
            "iteration": reply["data"]["iteration"]}));
        std::fs::write(
            self.dir.join("steps.json"),
            serde_json::to_vec_pretty(&self.steps).unwrap(),
        )
        .unwrap();
        if let Some(code) = error {
            assert!(!output.status.success(), "{cmd:?} 应拒绝请求");
            assert_eq!(reply["error"]["code"], code, "{cmd:?}: {reply}");
        } else {
            assert!(output.status.success(), "{cmd:?}: {reply}");
            assert_eq!(reply["error"], Value::Null, "{cmd:?}: {reply}");
        }
        reply
    }

    fn write(
        &mut self,
        agent: bool,
        project: &str,
        command: [&str; 2],
        key: &str,
        fields: Value,
        error: Option<&str>,
    ) -> Value {
        let file = self.dir.join("payload.json");
        std::fs::write(&file, fields.to_string()).unwrap();
        self.call(
            agent,
            &[
                "game",
                command[0],
                command[1],
                "--project-id",
                project,
                "--request-id",
                key,
                "--payload-file",
                file.to_str().unwrap(),
            ],
            error,
        )["data"]
            .clone()
    }

    fn record(&mut self, project: &str, state: &mut Value, kind: &str, reference: Option<&str>) {
        *state = self.write(true, project, ["lifecycle", "record"], &uuid::Uuid::new_v4().to_string(),
            json!({"expectedRevision":state["revision"], "kind": kind, "title": format!("验收证据 {kind}"),
                "details":"已登记本阶段证据和核对范围", "source":"集成验收夹具", "referenceId":reference}), None);
    }

    fn approve(&mut self, project: &str, state: &mut Value, expected_stage: &str) {
        assert_eq!(state["gate"]["ready"], true, "{}", state["gate"]);
        *state = self.write(false, project, ["lifecycle", "review"], &uuid::Uuid::new_v4().to_string(),
            json!({"expectedRevision":state["revision"], "decision":"approve", "reason":"本机人员核对阶段证据后批准"}), None);
        assert_eq!(state["stage"], expected_stage);
        println!("游戏 CLI 已到达 {expected_stage} r{}", state["revision"]);
    }
}

fn string(value: &Value) -> &str {
    value.as_str().expect("响应字段应为字符串")
}

#[test]
fn real_cli_completes_game_lifecycle() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tmp/acceptance/game-lifecycle-cli")
        .join(format!("run-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let database = dir.join("task-dock.db");
    let db = Db::open(&database).unwrap();
    let project_root = dir.join("project");
    std::fs::create_dir_all(&project_root).unwrap();
    let mut run = Run {
        dir,
        database,
        token: String::new(),
        steps: Vec::new(),
    };
    println!("隔离 CLI 证据目录 {}", run.dir.display());
    let new_project = |run: &mut Run, name| {
        run.call(
            false,
            &[
                "project",
                "create",
                "--name",
                name,
                "--kind",
                "game",
                "--dir-mode",
                "metadata_only",
            ],
            None,
        )["data"]["project"]["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let project = string(&run.call(false, &[
        "project", "create", "--name", "游戏 CLI 生命周期验收", "--kind", "game",
        "--dir-mode", "attach_existing", "--root", project_root.to_str().unwrap(),
    ], None)["data"]["project"]["id"]).to_owned();
    let outside = new_project(&mut run, "游戏 CLI 越权对照");
    let agent = auth::create_agent(&db, "game-ci-test", "游戏验收代理").unwrap();
    auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    auth::grant_project(&db, &agent.info.id, &project).unwrap();
    for cap in ["projects.read", "projects.write"] {
        permissions::grant(&db, &agent.info.id, cap, &project).unwrap();
    }
    run.token = agent.token;
    local_replay::verify(&db, &mut run, &agent.info.id, &outside);

    let get = |run: &mut Run, project: &str, error| {
        run.call(
            true,
            &["game", "lifecycle", "get", "--project-id", project],
            error,
        )["data"]
            .clone()
    };
    get(&mut run, &outside, Some("FORBIDDEN"));
    let manifest = run.call(
        true,
        &["domain", "manifest", "--project-id", &project],
        None,
    );
    let found = manifest["data"]["operations"].as_array().unwrap();
    assert!(found
        .iter()
        .any(|row| row["id"] == "game.lifecycle.record" && row["interfaces"] == json!(["cli"])));
    let mut state = get(&mut run, &project, None);
    assert_eq!(state["stage"], "concept");
    assert_eq!(state["revision"], 0);
    let review = json!({"expectedRevision":0, "decision":"approve", "reason":"测试未准备好的过门"});
    run.write(
        true,
        &project,
        ["lifecycle", "review"],
        "agent-no-self-approval",
        review.clone(),
        Some("FORBIDDEN"),
    );
    let missing = run.write(
        false,
        &project,
        ["lifecycle", "review"],
        "missing-gate-evidence",
        review,
        Some("VALIDATION"),
    );
    assert!(missing.is_null());
    let requirement = run.write(true, &project, ["requirement","create"], "lifecycle-requirement",
        json!({"title":"重开后继续经营","problem":"玩家重开后进度丢失","goal":"经营状态在重开后保留",
            "acceptanceCriteria":["重开关卡能看到经营进度"]}), None);
    let requirement_id = string(&requirement["id"]);
    let brief = json!({"expectedRevision":0,"kind":"brief","title":"立项","details":"核心循环、最小范围、角色与预算",
        "source":"策划验收","referenceId":requirement_id});
    state = run.write(
        true,
        &project,
        ["lifecycle", "record"],
        "brief-replay",
        brief.clone(),
        None,
    );
    assert_eq!(state["evidence"][0]["recordedBy"], "game-ci-test");
    assert_eq!(
        run.write(
            true,
            &project,
            ["lifecycle", "record"],
            "brief-replay",
            brief.clone(),
            None
        ),
        state
    );
    let mut changed = brief.clone();
    changed["title"] = json!("不同内容");
    run.write(
        true,
        &project,
        ["lifecycle", "record"],
        "brief-replay",
        changed,
        Some("CONFLICT"),
    );
    run.write(
        true,
        &project,
        ["lifecycle", "record"],
        "brief-stale",
        brief,
        Some("CONFLICT"),
    );
    run.approve(&project, &mut state, "pre_production");

    let object = run.write(
        true,
        &project,
        ["content", "save"],
        "content-create",
        json!({"objectType":"system","name":"核心循环","fields":{"goal":"可复玩经营循环"}}),
        None,
    );
    let object_id = string(&object["id"]);
    let object_detail = run.call(
        true,
        &[
            "game",
            "content",
            "get",
            "--project-id",
            &project,
            "--object-id",
            object_id,
        ],
        None,
    );
    assert_eq!(object_detail["data"]["object"], object);
    let versions = run.write(true, &project, ["design", "create"], "design-create",
        json!({"objectId": object_id, "expectedRevision":object["revision"], "summary":"记录核心玩法设计"}), None);
    let version_id = string(&versions["id"]);
    let approval = json!({"id":version_id, "expectedContentHash":versions["contentHash"]});
    run.write(
        true,
        &project,
        ["design", "approve"],
        "design-agent-denied",
        approval.clone(),
        Some("FORBIDDEN"),
    );
    run.write(
        false,
        &project,
        ["design", "approve"],
        "design-mismatched-hash",
        json!({"id":version_id, "expectedContentHash":"旧设计内容的指纹"}),
        Some("CONFLICT"),
    );
    let approved = run.write(
        false,
        &project,
        ["design", "approve"],
        "design-approve",
        approval,
        None,
    );
    assert_eq!(approved["status"], "approved");
    let version_list = run.call(
        true,
        &[
            "game",
            "design",
            "list",
            "--project-id",
            &project,
            "--object-id",
            object_id,
            "--limit",
            "1",
        ],
        None,
    );
    assert_eq!(version_list["data"][0], approved);
    assert_eq!(version_list["meta"]["pagination"]["total"], 1);
    run.record(&project, &mut state, "design", Some(version_id));
    run.approve(&project, &mut state, "prototype");

    let (item_id, evidence_asset) = quality::register_item_and_asset(&db, &mut run, &project, object_id);
    let (build_id, first_artifact_hash) = quality::register_build(&db, &project_root, &project, "0.1.0", &item_id);
    let candidate = quality::Candidate { project:&project, object:object_id, design:version_id, build:&build_id,
        item:&item_id, evidence:&evidence_asset };
    let case = quality::create_case(&mut run, &project, object_id, version_id, false);
    candidate.manual_run(&db, &case, true);
    candidate.approve(&db, false);
    run.call(false, &[
        "project","item","save","--project-id",&project,"--payload",
        &json!({"id":item_id,"title":"修复主循环重开异常","stage":"已修复","status":"done","expected_revision":1}).to_string(),
    ], None);
    let test_id = candidate.manual_run(&db, &case, false);
    let artifact_case = quality::create_case(&mut run, &project, object_id, version_id, true);
    candidate.execute(&db, &mut run, &artifact_case, &first_artifact_hash);
    candidate.approve(&db, true);
    for (kind, target_id) in [
        ("design_version", version_id),
        ("workspace_item", item_id.as_str()),
        ("test", test_id.as_str()),
    ] {
        run.write(true, &project, ["requirement", "link"], &format!("trace-{kind}"), json!({
            "id": requirement_id, "kind": kind, "targetId": target_id,
        }), None);
    }
    let projection = run.call(true, &["game","test-fact","list","--project-id",&project], None)["data"].clone();
    assert!(projection.as_array().unwrap().iter().any(|fact| fact["factId"] == test_id));
    assert!(projection.as_array().unwrap().iter().any(|fact| fact["trust"] == "controlled"));
    let overview = task_dock_lib::commands::game_workspace::game_overview_stats_impl(&db, &project).unwrap();
    assert_eq!((overview.test_count, overview.passed_test_count, overview.failed_test_count), (3, 2, 1));
    for (from, to) in [
        ("prototype", "vertical_slice"),
        ("vertical_slice", "production"),
        ("production", "alpha"),
        ("alpha", "beta"),
        ("beta", "release"),
    ] {
        assert_eq!(state["stage"], from);
        if from == "vertical_slice" {
            run.record(&project, &mut state, "design", Some(version_id));
        }
        run.record(&project, &mut state, "build", Some(&build_id));
        run.record(&project, &mut state, "test", Some(&test_id));
        run.approve(&project, &mut state, to);
    }
    let receipt = |state: &Value| {
        json!({"expectedRevision":state["revision"], "kind":"release_receipt", "title":"发行回执",
        "details":"外部发布流水线登记编号 TEST-001", "source":"隔离验收回执", "referenceId":build_id,
        "artifactSha256":first_artifact_hash})
    };
    run.write(
        true,
        &project,
        ["lifecycle", "record"],
        "release-receipt-unapproved",
        receipt(&state),
        Some("VALIDATION"),
    );
    let plan = |state: &Value| json!({"expectedRevision":state["revision"],
        "kind":"release_plan","title":"发行计划","details":"部署和运营交接","source":"发布负责人","referenceId":build_id,
        "version":"0.1.0","channel":"验收渠道","rollbackPlan":"撤回当前候选版本并恢复前一稳定包",
        "artifactRef":"fixture:0.1.0.zip","artifactSha256":first_artifact_hash});
    run.write(true, &project, ["lifecycle", "record"], "release-plan-unscoped", plan(&state), Some("VALIDATION"));
    assert_eq!(get(&mut run, &project, None)["revision"], state["revision"]);
    let scope_id = candidate.scope(&db, "0.1.0", 1);
    candidate.concurrent_scope_revision(&run.database, scope_id);
    state = run.write(true, &project, ["lifecycle", "record"], "release-plan-scoped", plan(&state), None);
    run.record(&project, &mut state, "test", Some(&test_id));
    run.approve(&project, &mut state, "release");
    assert_eq!(state["gate"]["nextStage"], "live_ops");
    assert_eq!(state["gate"]["ready"], false);
    let mut mismatched_receipt = receipt(&state);
    mismatched_receipt["artifactSha256"] = json!("de".repeat(32));
    run.write(
        true,
        &project,
        ["lifecycle", "record"],
        "release-receipt-wrong-artifact",
        mismatched_receipt,
        Some("VALIDATION"),
    );
    state = run.write(
        true,
        &project,
        ["lifecycle", "record"],
        "release-receipt",
        receipt(&state),
        None,
    );
    run.approve(&project, &mut state, "live_ops");
    let receipt_id = string(&state["activity"][0]["evidenceId"]);
    run.write(true, &project, ["requirement", "link"], "trace-receipt", json!({
        "id": requirement_id, "kind": "release_receipt", "targetId": receipt_id,
    }), None);

    // 留下运营阶段的独立数据库快照供桌面交叉验收。
    let ui_db = run.dir.join("live-ops.db");
    db.with_conn(|conn| Ok(conn.execute("VACUUM INTO ?1", [ui_db.to_str().unwrap()])?))
        .unwrap();
    std::fs::write(
        run.dir.join("live-ops.json"),
        serde_json::to_vec_pretty(&state).unwrap(),
    )
    .unwrap();
    let observation = candidate.feedback(&db);
    run.record(&project, &mut state, "feedback", Some(&observation));
    let feedback_id = string(&state["evidence"][0]["id"]).to_owned();
    let item = run.call(
        false,
        &[
            "project",
            "item",
            "save",
            "--project-id",
            &project,
            "--payload",
            "{\"title\":\"修正回归反馈\",\"stage\":\"beta\"}",
        ],
        None,
    );
    state = run.write(true, &project, ["lifecycle", "iterate"], "iterate-feedback", json!({
        "expectedRevision":state["revision"],"targetStage":"beta","reason":"将运营反馈纳入后续版本复测",
        "feedbackId":feedback_id,"itemId":item["data"]["id"]}), None);
    assert_eq!(state["stage"], "beta");
    assert_eq!(state["iteration"], 2);
    assert_eq!(state["activity"][0]["feedbackId"], feedback_id.as_str());
    assert_eq!(state["activity"][0]["itemId"], item["data"]["id"]);
    assert_eq!(state["gate"]["ready"], false);
    let item = string(&item["data"]["id"]);
    let (iteration_build_id, next_artifact_hash) = quality::register_build(&db, &project_root, &project, "0.1.1", item);
    let next = quality::Candidate { build:&iteration_build_id, item, ..candidate };
    let iteration_test_id = next.manual_run(&db, &case, false);
    next.approve(&db, true);
    next.scope(&db, "0.1.1", 2);
    run.record(&project, &mut state, "build", Some(&iteration_build_id));
    run.record(&project, &mut state, "test", Some(&iteration_test_id));
    run.approve(&project, &mut state, "release");
    state = run.write(true, &project, ["lifecycle", "record"], "release-plan-r2", json!({"expectedRevision":state["revision"],
        "kind":"release_plan","title":"迭代发行计划","details":"反馈改动的发布与回滚","source":"发布负责人","referenceId":iteration_build_id,
        "version":"0.1.1","channel":"验收渠道","rollbackPlan":"撤回迭代包并恢复 0.1.0",
        "artifactRef":"fixture:0.1.1.zip","artifactSha256":next_artifact_hash}), None);
    run.record(&project, &mut state, "test", Some(&iteration_test_id));
    run.approve(&project, &mut state, "release");
    run.write(
        true,
        &project,
        ["lifecycle", "record"],
        "release-receipt-previous-candidate",
        receipt(&state),
        Some("VALIDATION"),
    );
    let mut iteration_receipt = receipt(&state);
    iteration_receipt["referenceId"] = json!(iteration_build_id);
    iteration_receipt["artifactSha256"] = json!(next_artifact_hash);
    state = run.write(
        true,
        &project,
        ["lifecycle", "record"],
        "release-receipt-r2",
        iteration_receipt,
        None,
    );
    run.approve(&project, &mut state, "live_ops");
    run.record(&project, &mut state, "operations", None);
    run.approve(&project, &mut state, "retired");
    let history = run.call(
        true,
        &[
            "game",
            "lifecycle",
            "history",
            "--project-id",
            &project,
            "--before-revision",
            "2",
        ],
        None,
    );
    assert_eq!(history["data"]["activity"].as_array().unwrap().len(), 1);
    assert_eq!(history["data"]["activity"][0]["revision"], 1);
    let summary = run.call(false, &["project", "get", &project], None);
    let revision = summary["data"]["summary"]["revision"].to_string();
    run.call(
        false,
        &[
            "project",
            "update",
            &project,
            "--base-revision",
            &revision,
            "--status",
            "archived",
        ],
        None,
    );
    assert_eq!(get(&mut run, &project, None)["readOnly"], true);
    run.write(
        true,
        &project,
        ["lifecycle", "record"],
        "archived-denied",
        receipt(&state),
        Some("FORBIDDEN"),
    );
    db.with_read(|conn| {
        let count: i64 = conn.query_row(
            "SELECT count(*) FROM agent_operations WHERE request_id='brief-replay' AND status='committed' AND project_id=?1 AND resource_id=?1 AND revision=1",
            [&project], |row| row.get(0),
        )?;
        assert_eq!(count, 1);
        Ok(())
    }).unwrap();
}
