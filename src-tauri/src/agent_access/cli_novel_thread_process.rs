//! 独立 CLI 进程验证故事线与超过 Windows argv 长度的关联文件。
use super::*;
fn command(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    action: &str,
    id: Option<&str>,
    payload: Option<Value>,
    request: &str,
    code: i32,
) -> Value {
    let mut args = vec![
        "novel".into(),
        "thread".into(),
        action.into(),
        "--project-id".into(),
        "cli-novel".into(),
    ];
    if let Some(id) = id {
        args.extend(["--thread-id".into(), id.into()]);
    }
    if let Some(value) = payload {
        args.extend([
            "--payload".into(),
            value.to_string(),
            "--request-id".into(),
            request.into(),
        ]);
    }
    invoke(args, code)["data"].clone()
}
fn deletion(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"],"expectedRevision":preview["target"]["revision"],
        "previewHash":preview["previewHash"],"confirm":true})
}
pub(super) fn verify_threads(
    db: &Db,
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    dir: &std::path::Path,
) {
    let create = json!({"draft":{"threadKind":"clue","title":"进程线索","description":"原始稿"}});
    let first = command(
        invoke,
        "save",
        None,
        Some(create.clone()),
        "process-thread-create",
        0,
    );
    let id = first["id"].as_str().unwrap();
    assert_eq!(first["revision"], 1);
    assert_eq!(command(invoke, "get", Some(id), None, "", 0), first);
    db.with_transaction(|conn| {
        for index in 0..100 {
            conn.execute("INSERT INTO novel_chapters(id,project_id,title,created_at,updated_at) VALUES(?1,'cli-novel',?2,'2026-01-01','2026-01-01')",
                rusqlite::params![format!("thread-process-ch-{index}"),format!("关联章 {index}")])?;
        } Ok(())
    }).unwrap();
    let links = (0..100)
        .map(|index| {
            json!({"role":"evidence","targetType":"chapter",
        "targetId":format!("thread-process-ch-{index}"),"note":"证".repeat(500)})
        })
        .collect::<Vec<_>>();
    let payload = json!({"id":id,"expectedRevision":1,"links":links});
    let bytes = serde_json::to_vec(&payload).unwrap();
    assert!(bytes.len() > 32767);
    let file = dir.join("故事线关联.json");
    std::fs::write(&file, &bytes).unwrap();
    let file_args = || {
        vec![
            "novel".into(),
            "thread".into(),
            "links-set".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload-file".into(),
            file.to_str().unwrap().into(),
            "--request-id".into(),
            "process-thread-links".into(),
        ]
    };
    let linked = invoke(file_args(), 0)["data"].clone();
    assert_eq!(linked["revision"], 2);
    assert_eq!(linked["links"].as_array().unwrap().len(), 100);
    let update = |revision| {
        json!({"id":id,"expectedRevision":revision,
        "draft":{"threadKind":"clue","title":"进程线索已确认","status":"resolved","statusReason":"有回收证据"}})
    };
    command(
        invoke,
        "save",
        None,
        Some(update(1)),
        "process-thread-stale",
        5,
    );
    let updated = command(
        invoke,
        "save",
        None,
        Some(update(2)),
        "process-thread-update",
        0,
    );
    assert_eq!(updated["revision"], 3);
    assert_eq!(updated["statusHistory"].as_array().unwrap().len(), 2);
    assert_eq!(
        command(
            invoke,
            "save",
            None,
            Some(create),
            "process-thread-create",
            0
        ),
        first
    );
    assert_eq!(invoke(file_args(), 0)["data"], linked);
    assert_eq!(command(invoke, "get", Some(id), None, "", 0), updated);
    let mut changed = payload;
    changed["links"][0]["note"] = json!("相同请求不同内容");
    std::fs::write(&file, changed.to_string()).unwrap();
    invoke(file_args(), 5);
    let preview = command(invoke, "delete-impact", Some(id), None, "", 0);
    db.with_transaction(|conn| {conn.execute("UPDATE novel_story_thread_links SET note='预览后改备注' WHERE thread_id=?1 AND target_id='thread-process-ch-0'",[id])?;Ok(())}).unwrap();
    command(
        invoke,
        "delete",
        None,
        Some(deletion(&preview)),
        "process-thread-delete-stale",
        5,
    );
    let preview = command(invoke, "delete-impact", Some(id), None, "", 0);
    let mut input = deletion(&preview);
    input["confirm"] = json!(false);
    command(
        invoke,
        "delete",
        None,
        Some(input),
        "process-thread-delete-unconfirmed",
        4,
    );
    let input = deletion(&preview);
    let deleted = command(
        invoke,
        "delete",
        None,
        Some(input.clone()),
        "process-thread-delete",
        0,
    );
    assert_eq!(deleted["revision"], 4);
    assert_eq!(deleted["impact"]["links"], 100);
    assert_eq!(
        command(
            invoke,
            "delete",
            None,
            Some(input),
            "process-thread-delete",
            0
        ),
        deleted
    );
    command(invoke, "get", Some(id), None, "", 6);
    db.with_read(|conn| {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_chapters WHERE id LIKE 'thread-process-ch-%'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(count, 100);
        Ok(())
    })
    .unwrap();
}
