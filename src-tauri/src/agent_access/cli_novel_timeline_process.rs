//! 独立CLI进程验证时间线七类写入、Unicode长载荷与删除后的完整冻结重放。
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
fn read(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    group: &str,
    action: &str,
    id: &str,
    code: i32,
) -> Value {
    let flag = match group {
        "timeline-event" => "--event-id",
        "timeline-relation" => "--relation-id",
        _ => "--presentation-id",
    };
    command(invoke, group, action, vec![flag.into(), id.into()], code)
}
fn deletion(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"],"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true})
}
pub(super) fn verify_timeline(
    db: &Db,
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    dir: &std::path::Path,
) {
    let base = crate::commands::novel_timeline_scene::timeline_snapshot_impl(db, "cli-novel")
        .unwrap()
        .timeline_revision;
    db.with_transaction(|conn|{for i in 0..50{conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES(?1,'cli-novel','时间线长关联','t','t')",[format!("timeline-long-{i}")])?;}Ok(())}).unwrap();
    let mut input = timeline_tests::input("独立进程事件", base);
    input["draft"]["summary"] = json!("🙂".repeat(4000));
    input["links"]=json!((0..50).map(|i|json!({"entityType":"character","entityId":format!("timeline-long-{i}"),"role":"参与者","note":"🙂".repeat(1000)})).collect::<Vec<_>>());
    let text = input.to_string();
    assert!(text.encode_utf16().count() > 32767);
    assert!(text.len() < 256 * 1024);
    let path = dir.join("timeline-long.json");
    std::fs::write(&path, text).unwrap();
    let flags = || {
        vec![
            "--payload-file".into(),
            path.to_str().unwrap().into(),
            "--request-id".into(),
            "timeline-process-create".into(),
        ]
    };
    let a = command(invoke, "timeline-event", "save", flags(), 0);
    let aid = a["id"].as_str().unwrap();
    assert_eq!(a["revision"], base + 1);
    assert_eq!(a["links"].as_array().unwrap().len(), 50);
    assert_eq!(read(invoke, "timeline-event", "get", aid, 0), a);
    let b = write(
        invoke,
        "timeline-event",
        "save",
        timeline_tests::input("B", base + 1),
        "timeline-process-b",
        0,
    );
    let bid = b["id"].as_str().unwrap();
    let r = write(
        invoke,
        "timeline-relation",
        "save",
        timeline_tests::relation(aid, bid, base + 2),
        "timeline-process-rel",
        0,
    );
    let rid = r["id"].as_str().unwrap();
    let mut change = timeline_tests::relation(aid, bid, base + 3);
    change["id"] = json!(rid);
    change["draft"]["relationType"] = json!("after");
    assert_eq!(
        write(
            invoke,
            "timeline-relation",
            "save",
            change,
            "timeline-process-rel-change",
            0
        )["revision"],
        base + 4
    );
    let chapter = write(
        invoke,
        "chapter",
        "save",
        json!({"title":"读者章节"}),
        "timeline-process-chapter",
        0,
    );
    let cid = chapter["id"].as_str().unwrap();
    let pres = write(
        invoke,
        "event-presentation",
        "save",
        timeline_tests::presentation(aid, cid, None, base + 4),
        "timeline-process-presentation",
        0,
    );
    let pid = pres["id"].as_str().unwrap();
    assert_eq!(read(invoke, "event-presentation", "get", pid, 0), pres);
    let links = json!({"id":aid,"expectedRevision":base+5,"links":[]});
    assert_eq!(
        write(
            invoke,
            "timeline-event",
            "links-set",
            links.clone(),
            "timeline-process-links",
            0
        )["revision"],
        base + 6
    );
    write(
        invoke,
        "timeline-event",
        "links-set",
        links,
        "timeline-process-stale",
        5,
    );
    let preview = read(invoke, "event-presentation", "delete-impact", pid, 0);
    write(
        invoke,
        "event-presentation",
        "delete",
        deletion(&preview),
        "timeline-process-p-delete",
        0,
    );
    let preview = read(invoke, "timeline-relation", "delete-impact", rid, 0);
    write(
        invoke,
        "timeline-relation",
        "delete",
        deletion(&preview),
        "timeline-process-r-delete",
        0,
    );
    let preview = read(invoke, "timeline-event", "delete-impact", aid, 0);
    let mut d = deletion(&preview);
    d["confirm"] = json!(false);
    write(
        invoke,
        "timeline-event",
        "delete",
        d,
        "timeline-process-unconfirmed",
        4,
    );
    let d = deletion(&preview);
    let deleted = write(
        invoke,
        "timeline-event",
        "delete",
        d.clone(),
        "timeline-process-delete",
        0,
    );
    assert_eq!(deleted["revision"], base + 9);
    assert_eq!(
        write(
            invoke,
            "timeline-event",
            "delete",
            d,
            "timeline-process-delete",
            0
        ),
        deleted
    );
    read(invoke, "timeline-event", "get", aid, 6);
    assert_eq!(
        command(invoke, "timeline-event", "save", flags(), 0),
        a,
        "删除后仍恢复创建时的50条完整关联响应"
    );
    let preview = read(invoke, "timeline-event", "delete-impact", bid, 0);
    write(
        invoke,
        "timeline-event",
        "delete",
        deletion(&preview),
        "timeline-process-b-delete",
        0,
    );
}
