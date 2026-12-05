//! 公共写作事项：真实 CLI 独立进程、SQLite、原生业务核心及 Operation 联合回归。
use super::*;
fn args(action: &str, extra: Vec<String>) -> Vec<String> {
    let mut result = vec![
        "project".into(),
        "item".into(),
        action.into(),
        "--project-id=cli-novel".into(),
    ];
    result.extend(extra);
    result
}
fn save_args(payload: &Value, request: &str) -> Vec<String> {
    args(
        "save",
        vec![
            "--payload".into(),
            payload.to_string(),
            "--request-id".into(),
            request.into(),
        ],
    )
}
pub(super) fn verify(
    db: &Db,
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    dir: &std::path::Path,
) -> Vec<String> {
    let path = dir.join("公共事项.json");
    let input = json!({"title":"CLI 写作事项","stage":"章节","metadata_json":json!({"note":"中".repeat(12000)}).to_string()});
    std::fs::write(&path, input.to_string()).unwrap();
    let create = || {
        args(
            "save",
            vec![
                "--payload-file".into(),
                path.to_str().unwrap().into(),
                "--request-id".into(),
                "common-item-create".into(),
            ],
        )
    };
    let first = invoke(create(), 0)["data"].clone();
    let id = first["id"].as_str().unwrap();
    assert_eq!(first["projectId"], "cli-novel");
    assert_eq!(first["revision"], 1);
    assert_eq!(invoke(create(), 0)["data"], first);
    let listed = invoke(
        args(
            "list",
            vec![
                "--stage".into(),
                "章节".into(),
                "--limit".into(),
                "1".into(),
            ],
        ),
        0,
    );
    assert_eq!(listed["data"][0]["id"], id);
    assert_eq!(listed["meta"]["pagination"]["total"], 1);
    let ui = crate::commands::project_workspace::workspace_item_save_checked_impl(
        db,
        Some(id.into()),
        "cli-novel".into(),
        None,
        "UI 写作事项".into(),
        Some("章节".into()),
        Some("doing".into()),
        Some(0),
        Some("{}".into()),
        Some(1),
    )
    .unwrap();
    assert_eq!(ui.revision, 2);
    invoke(
        save_args(
            &json!({"id":id,"title":"不能覆盖","expected_revision":1}),
            "common-item-stale",
        ),
        5,
    );
    let fresh = invoke(
        save_args(
            &json!({"id":id,"status":"done","expected_revision":2}),
            "common-item-fresh",
        ),
        0,
    )["data"]
        .clone();
    assert_eq!(fresh["item"]["title"], "UI 写作事项");
    assert_eq!(fresh["revision"], 3);
    let get = invoke(args("get", vec!["--item-id".into(), id.into()]), 0);
    assert_eq!(get["data"]["status"], "done");
    invoke(
        vec![
            "development".into(),
            "item".into(),
            "list".into(),
            "--project-id".into(),
            "cli-novel".into(),
        ],
        4,
    );
    db.with_read(|conn|{
        let op:(i64,String,String,String,i64)=conn.query_row("SELECT COUNT(*),project_id,resource_kind,resource_id,revision FROM agent_operations WHERE request_id='common-item-create'",[],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)))?;
        assert_eq!(op,(1,"cli-novel".into(),"development.item".into(),id.into(),1));Ok(())
    }).unwrap();
    // 本机身份沿用外层 Operation；等号参数也必须在提交前绑定项目根。
    let binary = std::env::var_os("TASKDOCK_TEST_CLI_BIN").unwrap();
    let output = Command::new(binary)
        .arg("--json")
        .args(save_args(
            &json!({"title":"本机写作事项"}),
            "common-item-local",
        ))
        .env("TASKDOCK_DB_PATH", dir.join("isolated.db"))
        .env("TASK_DOCK_DATA_DIR", dir)
        .env_remove("TASKDOCK_AGENT_TOKEN")
        .env_remove("TASKDOCK_CLI_READONLY")
        .output()
        .unwrap();
    assert_eq!(
        output.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    db.with_read(|conn| {
        let project: String = conn.query_row(
            "SELECT project_id FROM agent_operations WHERE request_id='common-item-local'",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(project, "cli-novel");
        Ok(())
    })
    .unwrap();
    verify_deletion(db, invoke, id)
}

fn verify_deletion(db: &Db, invoke: &impl Fn(Vec<String>, i32) -> Value, id: &str) -> Vec<String> {
    let child = invoke(
        save_args(
            &json!({"title":"写作子事项","parent_id":id}),
            "common-child-create",
        ),
        0,
    );
    let child_id = child["data"]["id"].as_str().unwrap();
    let preview = || {
        invoke(
            args("delete-impact", vec!["--item-id".into(), id.into()]),
            0,
        )["data"]
            .clone()
    };
    let delete = |impact: &Value, cascade: bool, request: &str| {
        let payload = json!({
            "id":id, "expectedRevision":impact["target"]["revision"],
            "previewHash":impact["previewHash"], "confirm":true, "cascadeChildren":cascade,
        });
        args(
            "delete",
            vec![
                "--payload".into(),
                payload.to_string(),
                "--request-id".into(),
                request.into(),
            ],
        )
    };
    let old = preview();
    assert_eq!(old["projectId"], "cli-novel");
    assert_eq!(old["impact"]["descendantsDeleted"], 1);
    assert_eq!(old["impact"]["gameLinksDeleted"], 0);
    invoke(delete(&old, false, "common-delete-implicit"), 4);
    invoke(
        save_args(
            &json!({"id":child_id,"title":"新版子事项","expected_revision":1}),
            "common-child-change",
        ),
        0,
    );
    invoke(delete(&old, true, "common-delete-stale"), 5);
    assert_eq!(preview()["target"]["revision"], old["target"]["revision"]);
    let confirmed = delete(&preview(), true, "common-delete-confirmed");
    let result = invoke(confirmed.clone(), 0)["data"].clone();
    assert_eq!(result["impact"]["descendantsDeleted"], 1);
    assert_eq!(result["revision"], 4);
    assert_eq!(invoke(confirmed.clone(), 0)["data"], result);
    db.with_read(|conn| {
        let remaining: i64 = conn.query_row(
            "SELECT COUNT(*) FROM workspace_items WHERE id IN (?1,?2)",
            [id, child_id],
            |row| row.get(0),
        )?;
        let operations: i64 = conn.query_row(
            "SELECT COUNT(*) FROM agent_operations WHERE request_id='common-delete-confirmed'
             AND status='committed' AND project_id='cli-novel' AND resource_id=?1 AND revision=4",
            [id],
            |row| row.get(0),
        )?;
        assert_eq!((remaining, operations), (0, 1));
        Ok(())
    })
    .unwrap();
    confirmed
}

pub(super) fn verify_revoked(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    dir: &std::path::Path,
    deleted: Vec<String>,
) {
    invoke(args("list", vec![]), 6);
    invoke(
        args("delete-impact", vec!["--item-id".into(), "revoked".into()]),
        6,
    );
    invoke(deleted, 6);
    invoke(
        args(
            "save",
            vec![
                "--payload-file".into(),
                dir.join("公共事项.json").to_str().unwrap().into(),
                "--request-id".into(),
                "common-item-create".into(),
            ],
        ),
        6,
    );
}
