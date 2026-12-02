//! 注册 Agent 的独立进程剧情线 CRUD、排序、长载荷与双重删除确认。
use super::*;
fn command(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    group: &str,
    action: &str,
    flags: Vec<String>,
    code: i32,
) -> Value {
    let mut args = vec![
        "novel".into(),
        group.into(),
        action.into(),
        "--project-id".into(),
        "cli-novel".into(),
    ];
    args.extend(flags);
    invoke(args, code)["data"].clone()
}
fn write(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    group: &str,
    action: &str,
    payload: Value,
    request: &str,
    code: i32,
) -> Value {
    command(
        invoke,
        group,
        action,
        vec![
            "--payload".into(),
            payload.to_string(),
            "--request-id".into(),
            request.into(),
        ],
        code,
    )
}
fn read(invoke: &impl Fn(Vec<String>, i32) -> Value, action: &str, id: &str, code: i32) -> Value {
    command(
        invoke,
        "plotline",
        action,
        vec!["--plotline-id".into(), id.into()],
        code,
    )
}
fn deletion(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"],"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true})
}
pub(super) fn verify_plotlines(
    db: &Db,
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    dir: &std::path::Path,
) {
    let snapshot = command(invoke, "planning", "snapshot", vec![], 0);
    let base = snapshot["plotlineRevision"].as_i64().unwrap();
    let input = json!({"expectedRevision":base,"draft":{"name":"进程主线","kind":"main","status":"active","sortOrder":0,"summary":"🙂".repeat(20_000),"coreQuestion":"问".repeat(2_000)}});
    assert!(input.to_string().encode_utf16().count() > 32767);
    let path = dir.join("plotline-large.json");
    std::fs::write(&path, input.to_string()).unwrap();
    let file_args = || {
        vec![
            "--payload-file".into(),
            path.to_str().unwrap().into(),
            "--request-id".into(),
            "plotline-process-create".into(),
        ]
    };
    let a = command(invoke, "plotline", "save", file_args(), 0);
    let id = a["id"].as_str().unwrap();
    assert_eq!(a["revision"], base + 1);
    assert_eq!(read(invoke, "get", id, 0), a);
    read(invoke, "get", "other-project-object", 6);
    let b = write(
        invoke,
        "plotline",
        "save",
        json!({"expectedRevision":base+1,"draft":{"name":"进程支线","kind":"sub","status":"planned","sortOrder":0}}),
        "plotline-process-b",
        0,
    );
    let current = command(invoke, "planning", "snapshot", vec![], 0);
    let ids = current["plotlines"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .map(|x| x["id"].clone())
        .collect::<Vec<_>>();
    let order = json!({"expectedRevision":base+2,"orderedIds":ids});
    let ordered = write(
        invoke,
        "plotline",
        "reorder",
        order.clone(),
        "plotline-process-order",
        0,
    );
    assert_eq!(ordered["revision"], base + 3);
    crate::commands::novel_story_planning::plotline_save_checked_impl(
        db,
        "cli-novel",
        Some(id.into()),
        serde_json::from_value(
            json!({"name":"UI 剧情线新稿","kind":"main","status":"active","sortOrder":0}),
        )
        .unwrap(),
        Some(base + 3),
    )
    .unwrap();
    write(
        invoke,
        "plotline",
        "save",
        json!({"id":id,"expectedRevision":base+3,"draft":{"name":"旧稿","kind":"main","status":"active","sortOrder":0}}),
        "plotline-process-stale",
        5,
    );
    assert_eq!(read(invoke, "get", id, 0)["name"], "UI 剧情线新稿");
    assert_eq!(command(invoke, "plotline", "save", file_args(), 0), a);
    let old = read(invoke, "delete-impact", id, 0);
    let node = crate::commands::novel_story_planning::outline_node_save_impl(
        db,
        "cli-novel",
        None,
        serde_json::from_value(
            json!({"nodeKind":"note","title":"保留大纲节点","status":"planned","sortOrder":0}),
        )
        .unwrap(),
    )
    .unwrap();
    crate::commands::novel_story_planning::node_plotlines_set_impl(
        db,
        "cli-novel",
        &node.id,
        vec![id.into()],
    )
    .unwrap();
    write(
        invoke,
        "plotline",
        "delete",
        deletion(&old),
        "plotline-process-old-node",
        5,
    );
    let no_weak = read(invoke, "delete-impact", id, 0);
    let thread = write(
        invoke,
        "thread",
        "save",
        json!({"draft":{"threadKind":"clue","title":"保留伏笔证据"}}),
        "plotline-process-thread",
        0,
    );
    write(
        invoke,
        "thread",
        "links-set",
        json!({"id":thread["id"],"expectedRevision":thread["revision"],"links":[{"role":"related","targetType":"plotline","targetId":id,"note":"原始关联证据"}]}),
        "plotline-process-weak-link",
        0,
    );
    write(
        invoke,
        "plotline",
        "delete",
        deletion(&no_weak),
        "plotline-process-old-weak",
        5,
    );
    let preview = read(invoke, "delete-impact", id, 0);
    assert_eq!(preview["impact"]["nodeLinksRemoved"], 1);
    assert_eq!(preview["impact"]["weakThreadLinksPreserved"], 1);
    let mut no_confirm = deletion(&preview);
    no_confirm["confirm"] = json!(false);
    write(
        invoke,
        "plotline",
        "delete",
        no_confirm,
        "plotline-process-no-confirm",
        4,
    );
    let deleted = write(
        invoke,
        "plotline",
        "delete",
        deletion(&preview),
        "plotline-process-delete",
        0,
    );
    assert_eq!(deleted["revision"], base + 6);
    assert_eq!(
        write(
            invoke,
            "plotline",
            "delete",
            deletion(&preview),
            "plotline-process-delete",
            0
        ),
        deleted
    );
    read(invoke, "get", id, 6);
    assert_eq!(
        write(
            invoke,
            "plotline",
            "reorder",
            order,
            "plotline-process-order",
            0
        ),
        ordered
    );
    let current = command(invoke, "planning", "snapshot", vec![], 0);
    assert!(current["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == node.id));
    assert!(current["plotlines"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == b["id"]));
    let t = command(
        invoke,
        "thread",
        "get",
        vec!["--thread-id".into(), thread["id"].as_str().unwrap().into()],
        0,
    );
    assert_eq!(t["links"][0]["invalid"], true);
    assert_eq!(t["links"][0]["note"], "原始关联证据");
    db.with_conn(|conn|{
        let pointer:(String,String)=conn.query_row("SELECT resource_kind,resource_id FROM agent_operations WHERE request_id='plotline-process-order'",[],|r|Ok((r.get(0)?,r.get(1)?)))?;assert_eq!(pointer,("novel.plotlines".into(),"cli-novel".into()));Ok(())
    }).unwrap();
}
