//! 独立CLI进程验证大纲完整写链路、冻结重放与长载荷文件。
use super::*;
fn read(invoke: &impl Fn(Vec<String>, i32) -> Value, action: &str, id: &str, code: i32) -> Value {
    invoke(
        vec![
            "novel".into(),
            "outline".into(),
            action.into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--node-id".into(),
            id.into(),
        ],
        code,
    )["data"]
        .clone()
}
fn write(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    action: &str,
    payload: Value,
    request: &str,
    code: i32,
) -> Value {
    invoke(
        vec![
            "novel".into(),
            "outline".into(),
            action.into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            payload.to_string(),
            "--request-id".into(),
            request.into(),
        ],
        code,
    )["data"]
        .clone()
}
fn revision(db: &Db) -> i64 {
    crate::commands::novel_story_planning::story_planning_snapshot_impl(db, "cli-novel")
        .unwrap()
        .outline_revision
}
pub(super) fn verify_outline(
    db: &Db,
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    dir: &std::path::Path,
) {
    let base = revision(db);
    let draft = json!({"title":"进程大纲","nodeKind":"note","status":"planned","sortOrder":0,"summary":"🙂".repeat(20_000)});
    let payload = json!({"expectedRevision":base,"draft":draft,"plotlineIds":[]});
    let path = dir.join("outline-long.json");
    std::fs::write(&path, payload.to_string()).unwrap();
    let args = || {
        vec![
            "novel".into(),
            "outline".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload-file".into(),
            path.to_str().unwrap().into(),
            "--request-id".into(),
            "outline-process-long".into(),
        ]
    };
    let a = invoke(args(), 0)["data"].clone();
    let id = a["id"].as_str().unwrap();
    assert_eq!(a["revision"], base + 1);
    assert_eq!(read(invoke, "get", id, 0), a);
    let child = write(
        invoke,
        "save",
        json!({"expectedRevision":base+1,"draft":{"title":"子项","nodeKind":"beat","status":"planned","parentId":id,"sortOrder":0}}),
        "outline-process-child",
        0,
    );
    let cid = child["id"].as_str().unwrap();
    let moved = write(
        invoke,
        "move",
        json!({"id":cid,"expectedRevision":base+2,"parentId":null,"sortOrder":0}),
        "outline-process-move",
        0,
    );
    assert!(moved["parentId"].is_null());
    let snapshot =
        crate::commands::novel_story_planning::story_planning_snapshot_impl(db, "cli-novel")
            .unwrap();
    let ids = snapshot
        .nodes
        .iter()
        .filter(|n| n.parent_id.is_none())
        .rev()
        .map(|n| n.id.clone())
        .collect::<Vec<_>>();
    let order = json!({"expectedRevision":base+3,"orderedIds":ids});
    let ordered = write(invoke, "reorder", order.clone(), "outline-process-order", 0);
    assert_eq!(ordered["revision"], base + 4);
    assert!(ordered.get("nodes").is_none());
    write(invoke, "reorder", order, "outline-process-stale", 5);
    let links = json!({"id":cid,"expectedRevision":base+4,"plotlineIds":[]});
    assert_eq!(
        write(
            invoke,
            "plotlines-set",
            links.clone(),
            "outline-process-links",
            0
        )["revision"],
        base + 5
    );
    assert_eq!(
        invoke(args(), 0)["data"],
        a,
        "跨进程重放保持创建时的完整响应"
    );
    let preview = read(invoke, "delete-impact", cid, 0);
    let mut deletion = json!({"id":cid,"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":false,"cascadeChildren":true});
    write(
        invoke,
        "delete",
        deletion.clone(),
        "outline-process-unconfirmed",
        4,
    );
    deletion["confirm"] = json!(true);
    let deleted = write(
        invoke,
        "delete",
        deletion.clone(),
        "outline-process-delete",
        0,
    );
    assert_eq!(
        write(invoke, "delete", deletion, "outline-process-delete", 0),
        deleted
    );
    read(invoke, "get", cid, 6);
    assert_eq!(
        write(invoke, "plotlines-set", links, "outline-process-links", 0)["id"],
        cid,
        "删除后仍重放冻结响应"
    );
    let preview = read(invoke, "delete-impact", id, 0);
    write(
        invoke,
        "delete",
        json!({"id":id,"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true}),
        "outline-process-root-delete",
        0,
    );
}
