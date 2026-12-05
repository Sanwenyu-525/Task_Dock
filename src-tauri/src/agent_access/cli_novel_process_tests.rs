//! 显式指定当前构建的 CLI 后，验证独立进程及持久数据库链路。
use super::*;
use std::process::Command;
#[path = "cli_novel_arc_process.rs"]
mod arc_process;
#[path = "cli_novel_brief_process.rs"]
mod brief_process;
#[path = "cli_novel_chapter_placement_process.rs"]
mod chapter_placement_process;
#[path = "cli_novel_continuity_process.rs"]
mod continuity_process;
#[path = "cli_novel_entity_process.rs"]
mod entity_process;
#[path = "cli_novel_manuscript_process.rs"]
mod manuscript_process;
#[path = "cli_novel_outline_process.rs"]
mod outline_process;
#[path = "cli_novel_plotline_process.rs"]
mod plotline_process;
#[path = "cli_novel_projection_process.rs"]
mod projection_process;
#[path = "cli_novel_relation_process.rs"]
mod relation_process;
#[path = "cli_novel_review_process.rs"]
mod review_process;
#[path = "cli_novel_scene_process.rs"]
mod scene_process;
#[path = "cli_novel_thread_process.rs"]
mod thread_process;
#[path = "cli_novel_timeline_process.rs"]
mod timeline_process;
#[path = "cli_workspace_items_process.rs"]
mod workspace_items_process;

#[test]
#[ignore = "需要 TASKDOCK_TEST_CLI_BIN 指向本轮构建的 taskdock 可执行文件"]
fn registered_objects_through_real_cli_processes() {
    let binary = std::env::var_os("TASKDOCK_TEST_CLI_BIN")
        .expect("必须显式指定本轮构建的 CLI，不能误用历史安装版本");
    let dir = std::env::temp_dir().join(format!("taskdock-novel-cli-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("isolated.db");
    let db = Db::open(&path).unwrap();
    db.with_conn(|conn| {
        for id in ["cli-novel", "other-novel"] {
            conn.execute("INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at) VALUES (?1,'小说','novel','active','2026-01-01','2026-01-01')", [id])?;
        }
        Ok(())
    }).unwrap();
    let agent = mcp_auth::create_agent(&db, "novel-process-test", "隔离 CLI 进程测试").unwrap();
    mcp_auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    for permission in ["projects.read", "projects.write"] {
        crate::mcp::permissions::grant(&db, &agent.info.id, permission, "").unwrap();
    }
    mcp_auth::grant_project(&db, &agent.info.id, "cli-novel").unwrap();
    let invoke = |args: Vec<String>, code: i32| -> Value {
        let route = args.iter().take(3).cloned().collect::<Vec<_>>().join(" ");
        let output = Command::new(&binary)
            .arg("--json")
            .args(args)
            .env("TASKDOCK_DB_PATH", &path)
            .env("TASK_DOCK_DATA_DIR", &dir)
            .env("TASKDOCK_AGENT_TOKEN", &agent.token)
            .env_remove("TASKDOCK_CLI_READONLY")
            .output()
            .unwrap();
        assert_eq!(
            output.status.code(),
            Some(code),
            "{route} stdout={} stderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).expect("stdout 必须是单个 JSON 信封")
    };
    for resource in ["character", "worldview", "volume", "chapter"] {
        let field = if matches!(resource, "volume" | "chapter") {
            "title"
        } else {
            "name"
        };
        let mut input = json!({});
        input[field] = json!("进程创建");
        if resource == "worldview" {
            input["kind"] = json!("location");
        }
        let save_args = |payload: Value, request: &str| {
            vec![
                "novel".into(),
                resource.into(),
                "save".into(),
                "--project-id".into(),
                "cli-novel".into(),
                "--payload".into(),
                payload.to_string(),
                "--request-id".into(),
                format!("{resource}-{request}"),
            ]
        };
        let first = invoke(save_args(input.clone(), "create"), 0);
        let replay = invoke(save_args(input, "create"), 0);
        assert_eq!(
            first["data"], replay["data"],
            "独立进程间重复请求只创建一次"
        );
        let id = first["data"]["id"].as_str().unwrap();
        let revision = first["data"]["revision"].as_i64().unwrap();
        let read_args = |project: &str| {
            vec![
                "novel".into(),
                resource.into(),
                "get".into(),
                "--project-id".into(),
                project.into(),
                format!("--{resource}-id"),
                id.into(),
            ]
        };
        assert_eq!(invoke(read_args("cli-novel"), 0)["data"][field], "进程创建");
        let mut patch = json!({"id":id,"expectedRevision":revision});
        patch[field] = json!("进程更新");
        assert_eq!(
            invoke(save_args(patch.clone(), "update"), 0)["data"]["revision"],
            revision + 1
        );
        invoke(save_args(patch, "stale"), 5);
        assert_eq!(invoke(read_args("cli-novel"), 0)["data"][field], "进程更新");
        invoke(read_args("other-novel"), 6);
        if matches!(resource, "volume" | "chapter") {
            let child = if resource == "volume" {
                let child = invoke(
                    vec![
                        "novel".into(),
                        "chapter".into(),
                        "save".into(),
                        "--project-id".into(),
                        "cli-novel".into(),
                        "--payload".into(),
                        json!({"title":"随卷删除","volumeId":id}).to_string(),
                        "--request-id".into(),
                        "volume-child".into(),
                    ],
                    0,
                );
                Some(child["data"]["id"].as_str().unwrap().to_string())
            } else {
                None
            };
            let preview = invoke(
                vec![
                    "novel".into(),
                    resource.into(),
                    "delete-impact".into(),
                    "--project-id".into(),
                    "cli-novel".into(),
                    format!("--{resource}-id"),
                    id.into(),
                ],
                0,
            );
            let mut payload = json!({"id":id,"expectedRevision":preview["data"]["target"]["revision"],
                "previewHash":preview["data"]["previewHash"],"confirm":false});
            let delete_args = |payload: &Value, request: &str| {
                vec![
                    "novel".into(),
                    resource.into(),
                    "delete".into(),
                    "--project-id".into(),
                    "cli-novel".into(),
                    "--payload".into(),
                    payload.to_string(),
                    "--request-id".into(),
                    format!("{resource}-{request}"),
                ]
            };
            invoke(delete_args(&payload, "not-confirmed"), 4);
            payload["confirm"] = json!(true);
            let deleted = invoke(delete_args(&payload, "delete"), 0);
            assert_eq!(deleted["data"]["deleted"], true);
            assert_eq!(
                invoke(delete_args(&payload, "delete"), 0)["data"],
                deleted["data"]
            );
            invoke(read_args("cli-novel"), 6);
            if let Some(child) = child {
                assert_eq!(deleted["data"]["impact"]["chapterCount"], 1);
                invoke(
                    vec![
                        "novel".into(),
                        "chapter".into(),
                        "get".into(),
                        "--project-id".into(),
                        "cli-novel".into(),
                        "--chapter-id".into(),
                        child,
                    ],
                    6,
                );
            }
        }
    }
    let overview_args = |project: &str| {
        vec![
            "novel".into(),
            "overview".into(),
            "stats".into(),
            "--project-id".into(),
            project.into(),
        ]
    };
    let goal_args = |words: i64, revision: i64, request: &str| {
        vec![
            "novel".into(),
            "goal".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            json!({"targetWords":words,"expectedRevision":revision}).to_string(),
            "--request-id".into(),
            request.into(),
        ]
    };
    assert_eq!(
        invoke(overview_args("cli-novel"), 0)["data"]["goalRevision"],
        0
    );
    invoke(overview_args("other-novel"), 6);
    let target = invoke(goal_args(100000, 0, "goal-create"), 0);
    assert_eq!(target["data"]["targetWords"], 100000);
    assert_eq!(
        invoke(goal_args(100000, 0, "goal-create"), 0)["data"],
        target["data"]
    );
    invoke(goal_args(200000, 0, "goal-stale"), 5);
    let clear = invoke(goal_args(0, 1, "goal-clear"), 0);
    assert!(clear["data"]["targetWords"].is_null());
    assert_eq!(clear["data"]["goalRevision"], 2);
    invoke(goal_args(300000, 2, "goal-recreate"), 0);
    assert_eq!(
        invoke(goal_args(0, 1, "goal-clear"), 0)["data"],
        clear["data"]
    );
    assert_eq!(
        invoke(overview_args("cli-novel"), 0)["data"]["targetWords"],
        300000
    );
    for sub in [
        "planning",
        "arc",
        "thread",
        "timeline",
        "scene",
        "continuity",
        "review",
    ] {
        let args = |project: &str| {
            vec![
                "novel".into(),
                sub.into(),
                "snapshot".into(),
                "--project-id".into(),
                project.into(),
            ]
        };
        assert!(invoke(args("cli-novel"), 0)["data"].is_object(), "{sub}");
        invoke(args("other-novel"), 6);
    }
    brief_process::verify_brief(&db, &invoke, &dir);
    plotline_process::verify_plotlines(&db, &invoke, &dir);
    outline_process::verify_outline(&db, &invoke, &dir);
    timeline_process::verify_timeline(&db, &invoke, &dir);
    scene_process::verify_scenes(&db, &invoke, &dir);
    entity_process::verify_entities(&db, &invoke);
    relation_process::verify_relations(&db, &invoke);
    arc_process::verify_arcs(&db, &invoke);
    thread_process::verify_threads(&db, &invoke, &dir);
    let manuscript_chapter = manuscript_process::verify_manuscripts(&db, &invoke);
    review_process::verify_reviews(&db, &invoke);
    let continuity_finding = continuity_process::verify_continuity(&db, &invoke, &dir);
    chapter_placement_process::verify_chapter_placement(&invoke);
    projection_process::verify_projections(&db, &invoke);
    verify_project_metadata(&invoke);
    let item_deletion = workspace_items_process::verify(&db, &invoke, &dir);
    mcp_auth::revoke_project(&db, &agent.info.id, "cli-novel").unwrap();
    workspace_items_process::verify_revoked(&invoke, &dir, item_deletion);
    projection_process::verify_revoked(&invoke);
    invoke(
        vec![
            "novel".into(),
            "continuity-finding".into(),
            "get".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--finding-id".into(),
            continuity_finding,
        ],
        6,
    );
    invoke(
        vec![
            "novel".into(),
            "continuity".into(),
            "ai-import".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload-file".into(),
            dir.join("continuity-ai.json").to_str().unwrap().into(),
            "--request-id".into(),
            "continuity-process-import".into(),
        ],
        6,
    );
    invoke(
        vec![
            "novel".into(),
            "brief".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload-file".into(),
            dir.join("brief-large.json").to_str().unwrap().into(),
            "--request-id".into(),
            "brief-process-create".into(),
        ],
        6,
    );
    invoke(
        vec![
            "novel".into(),
            "plotline".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload-file".into(),
            dir.join("plotline-large.json").to_str().unwrap().into(),
            "--request-id".into(),
            "plotline-process-create".into(),
        ],
        6,
    );
    invoke(overview_args("cli-novel"), 6);
    invoke(goal_args(400000, 3, "goal-denied"), 6);
    invoke(
        vec![
            "novel".into(),
            "revision".into(),
            "list".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--chapter-id".into(),
            manuscript_chapter,
        ],
        6,
    );
    invoke(
        vec![
            "novel".into(),
            "thread".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            json!({"draft":{"threadKind":"clue","title":"撤权后不能创建"}}).to_string(),
            "--request-id".into(),
            "thread-revoked".into(),
        ],
        6,
    );
    invoke(
        vec![
            "novel".into(),
            "character".into(),
            "list".into(),
            "--project-id".into(),
            "cli-novel".into(),
        ],
        6,
    );
    // 仅清理本测试新建的唯一目录；失败时保留数据库用于定位。
    drop(db);
    std::fs::remove_dir_all(&dir).unwrap();
}

fn verify_project_metadata(invoke: &impl Fn(Vec<String>, i32) -> Value) {
    let args = |values: &[&str]| values.iter().map(|value| (*value).to_owned()).collect();
    let summary = || invoke(args(&["project", "get", "cli-novel"]), 0)["data"]["summary"].clone();
    let update = |revision: i64, options: &[&str], exit_code: i32| {
        let base = revision.to_string();
        let mut command = vec!["project", "update", "cli-novel", "--base-revision", &base];
        command.extend_from_slice(options);
        invoke(args(&command), exit_code)
    };
    let original = summary();
    let revision = original["revision"].as_i64().unwrap();
    assert!(original["activePlanId"].is_null());
    assert!(original["targetDate"].is_null());
    let fields = ["--goal", "合订第一卷", "--target-date", "2027-01-26"];
    let saved = update(revision, &fields, 0);
    assert_eq!(saved["data"]["goal"], "合订第一卷");
    let after = summary();
    assert_eq!(after["targetDate"], "2027-01-26");
    assert_eq!(after["goal"], "合订第一卷");
    assert_eq!(after["revision"], revision + 1);
    update(revision, &["--goal", "旧写入"], 5);
    update(revision + 1, &["--goal", "不能写入", "意外参数"], 2);
    assert_eq!(summary(), after);
    update(revision + 1, &["--goal", "", "--target-date", ""], 0);
    let cleared = summary();
    assert_eq!(cleared["goal"], "");
    assert!(cleared["targetDate"].is_null());
    assert_eq!(cleared["revision"], revision + 2);
}
