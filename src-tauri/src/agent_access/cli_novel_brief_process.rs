//! 注册 Agent 经独立 CLI 进程保存长梗概、回读、UI 冲突及冻结重放。
use super::*;

pub(super) fn verify_brief(
    db: &Db,
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    dir: &std::path::Path,
) {
    let read = |group: &str, action: &str, project: &str, code| {
        invoke(
            vec![
                "novel".into(),
                group.into(),
                action.into(),
                "--project-id".into(),
                project.into(),
            ],
            code,
        )["data"]
            .clone()
    };
    assert_eq!(
        read("planning", "snapshot", "cli-novel", 0)["briefRevision"],
        0
    );
    let synopsis = "长".repeat(100_000);
    let payload = json!({"expectedRevision":0,"draft":{"title":"进程企划","status":"active","synopsis":synopsis,"genre":["奇幻"],"plannedDeadline":"2028-02-29"}});
    assert!(payload.to_string().len() > 256 * 1024);
    let file = dir.join("brief-large.json");
    std::fs::write(&file, payload.to_string()).unwrap();
    let args = || {
        vec![
            "novel".into(),
            "brief".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload-file".into(),
            file.to_str().unwrap().into(),
            "--request-id".into(),
            "brief-process-create".into(),
        ]
    };
    let first = invoke(args(), 0)["data"].clone();
    assert_eq!(first["revision"], 1);
    assert_eq!(first["synopsis"], synopsis);
    assert_eq!(read("brief", "get", "cli-novel", 0), first);
    assert_eq!(
        read("planning", "snapshot", "cli-novel", 0)["briefRevision"],
        1
    );
    read("brief", "get", "other-novel", 6);
    crate::commands::novel_story_planning::story_brief_save_checked_impl(
        db,
        "cli-novel",
        serde_json::from_value(json!({"title":"UI 修改后的企划","status":"draft"})).unwrap(),
        Some(1),
    )
    .unwrap();
    assert_eq!(read("brief", "get", "cli-novel", 0)["revision"], 2);
    assert_eq!(invoke(args(), 0)["data"], first);
    let write = |revision: i64, request: &str, code| {
        invoke(
            vec![
                "novel".into(),
                "brief".into(),
                "save".into(),
                "--project-id".into(),
                "cli-novel".into(),
                "--payload".into(),
                json!({"expectedRevision":revision,"draft":{"title":"新企划","status":"draft"}})
                    .to_string(),
                "--request-id".into(),
                request.into(),
            ],
            code,
        )["data"]
            .clone()
    };
    write(1, "brief-process-conflict", 5);
    assert_eq!(
        read("brief", "get", "cli-novel", 0)["title"],
        "UI 修改后的企划"
    );
    assert_eq!(write(2, "brief-process-update", 0)["revision"], 3);
    db.with_conn(|conn| {
        let op: (String,String) = conn.query_row("SELECT resource_kind,resource_id FROM agent_operations WHERE request_id='brief-process-create'",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(op,("novel.story_brief".into(),"cli-novel".into()));
        let body_count:i64=conn.query_row("SELECT COUNT(*) FROM novel_chapters WHERE project_id='cli-novel' AND content<>''",[],|r|r.get(0))?;
        assert_eq!(body_count,0,"企划保存不生成或改写正文");
        Ok(())
    }).unwrap();
}
