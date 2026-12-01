//! 真实进程的审校 CRUD、版本冲突、跨进程重放与引用删除联动。
use super::*;
fn command(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    kind: &str,
    action: &str,
    id: Option<&str>,
    input: Option<Value>,
    request: &str,
    code: i32,
) -> Value {
    let mut args = vec![
        "novel".into(),
        format!("review-{kind}"),
        action.into(),
        "--project-id".into(),
        "cli-novel".into(),
    ];
    if let Some(id) = id {
        args.extend([format!("--{kind}-id"), id.into()]);
    }
    if let Some(input) = input {
        args.extend(["--payload".into(), input.to_string()]);
    }
    if !request.is_empty() {
        args.extend(["--request-id".into(), request.into()]);
    }
    invoke(args, code)["data"].clone()
}
fn delete_input(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"],"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true})
}
pub(super) fn verify_reviews(db: &Db, invoke: &impl Fn(Vec<String>, i32) -> Value) {
    let input = json!({"draft":{"name":"进程审校"}});
    let first = command(
        invoke,
        "round",
        "save",
        None,
        Some(input.clone()),
        "review-process-round",
        0,
    );
    assert_eq!(
        command(
            invoke,
            "round",
            "save",
            None,
            Some(input),
            "review-process-round",
            0
        ),
        first
    );
    let rid = first["id"].as_str().unwrap();
    let chapter = invoke(
        vec![
            "novel".into(),
            "chapter".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            json!({"title":"审校定位"}).to_string(),
            "--request-id".into(),
            "review-process-chapter".into(),
        ],
        0,
    )["data"]
        .clone();
    let i = command(
        invoke,
        "issue",
        "save",
        None,
        Some(
            json!({"draft":{"roundId":rid,"title":"进程问题","chapterId":chapter["id"],"evidence":"保留证据"}}),
        ),
        "review-process-issue",
        0,
    );
    let iid = i["id"].as_str().unwrap();
    let r = command(invoke, "round", "get", Some(rid), None, "", 0);
    assert_eq!(r["revision"], 2);
    assert_eq!(r["issues"].as_array().unwrap().len(), 1);
    command(
        invoke,
        "round",
        "save",
        None,
        Some(json!({"id":rid,"expectedRevision":1,"draft":{"name":"旧轮次"}})),
        "review-process-stale",
        5,
    );
    let updated = command(
        invoke,
        "round",
        "save",
        None,
        Some(json!({"id":rid,"expectedRevision":2,"draft":{"name":"进程审校","status":"active"}})),
        "review-process-active",
        0,
    );
    assert_eq!(updated["status"], "active");
    let accepted_input = json!({"id":iid,"expectedRevision":1,"draft":{"roundId":rid,"title":"确认问题","chapterId":chapter["id"],"evidence":"保留证据","status":"accepted","statusReason":"核对正文"}});
    let accepted = command(
        invoke,
        "issue",
        "save",
        None,
        Some(accepted_input.clone()),
        "review-process-accepted",
        0,
    );
    assert_eq!(accepted["revision"], 2);
    command(
        invoke,
        "issue",
        "save",
        None,
        Some(json!({"id":iid,"expectedRevision":1,"draft":{"roundId":rid,"title":"旧问题"}})),
        "review-process-stale-issue",
        5,
    );
    let preview = command(invoke, "round", "delete-impact", Some(rid), None, "", 0);
    db.with_transaction(|conn| {
        crate::commands::project_workspace::novel_chapter_delete_in_conn(
            conn,
            chapter["id"].as_str().unwrap(),
            &Principal::local(Source::Ui),
        )
    })
    .unwrap();
    let current = command(invoke, "issue", "get", Some(iid), None, "", 0);
    assert_eq!(current["revision"], 3);
    assert!(current["chapterId"].is_null());
    assert_eq!(current["evidence"], "保留证据");
    assert_eq!(current["statusHistory"].as_array().unwrap().len(), 2);
    assert_eq!(
        command(
            invoke,
            "issue",
            "save",
            None,
            Some(accepted_input),
            "review-process-accepted",
            0
        ),
        accepted
    );
    command(
        invoke,
        "round",
        "delete",
        None,
        Some(delete_input(&preview)),
        "review-process-stale-delete",
        5,
    );
    let issue_preview = command(invoke, "issue", "delete-impact", Some(iid), None, "", 0);
    let deleted = command(
        invoke,
        "issue",
        "delete",
        None,
        Some(delete_input(&issue_preview)),
        "review-process-delete-issue",
        0,
    );
    assert_eq!(
        command(
            invoke,
            "issue",
            "delete",
            None,
            Some(delete_input(&issue_preview)),
            "review-process-delete-issue",
            0
        ),
        deleted
    );
    let after = command(invoke, "round", "get", Some(rid), None, "", 0);
    assert_eq!(after["revision"], 6);
    assert_eq!(after["issueCount"], 0);
    command(
        invoke,
        "issue",
        "save",
        None,
        Some(json!({"draft":{"roundId":rid,"title":"随轮次级联"}})),
        "review-process-cascade",
        0,
    );
    let preview = command(invoke, "round", "delete-impact", Some(rid), None, "", 0);
    let deleted = command(
        invoke,
        "round",
        "delete",
        None,
        Some(delete_input(&preview)),
        "review-process-delete-round",
        0,
    );
    assert_eq!(deleted["impact"]["issuesDeleted"], 1);
    assert_eq!(
        command(
            invoke,
            "round",
            "delete",
            None,
            Some(delete_input(&preview)),
            "review-process-delete-round",
            0
        ),
        deleted
    );
    command(invoke, "round", "get", Some(rid), None, "", 6);
    db.with_read(|conn| {
        let committed:i64=conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action IN('novel.review_round.save','novel.review_round.delete','novel.review_issue.save','novel.review_issue.delete') AND status='committed'",[],|r|r.get(0))?;
        assert!(committed>=7); Ok(())
    }).unwrap();
}
