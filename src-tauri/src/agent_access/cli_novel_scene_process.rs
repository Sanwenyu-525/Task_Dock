//! 独立CLI进程：场景四类写入、Windows长载荷文件与删除后完整重放。
use super::*;
fn command(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    action: &str,
    flags: Vec<String>,
    code: i32,
) -> Value {
    let mut args = vec![
        "novel".into(),
        "scene".into(),
        action.into(),
        "--project-id".into(),
        "cli-novel".into(),
    ];
    args.extend(flags);
    invoke(args, code)["data"].clone()
}
fn write(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    action: &str,
    input: Value,
    request: &str,
    code: i32,
) -> Value {
    command(
        invoke,
        action,
        vec![
            "--payload".into(),
            input.to_string(),
            "--request-id".into(),
            request.into(),
        ],
        code,
    )
}
pub(super) fn verify_scenes(
    db: &Db,
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    dir: &std::path::Path,
) {
    let chapter = invoke(
        vec![
            "novel".into(),
            "chapter".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            json!({"title":"场景进程章"}).to_string(),
            "--request-id".into(),
            "scene-process-chapter".into(),
        ],
        0,
    )["data"]
        .clone();
    let ch = chapter["id"].as_str().unwrap();
    let base = scene_tests::revision(db);
    db.with_transaction(|conn|{for i in 0..50 {conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES(?1,'cli-novel','场景长关联','t','t')",[format!("scene-long-{i}")])?;}Ok(())}).unwrap();
    let mut input = scene_tests::input(ch, "独立进程场景", base);
    input["draft"]["summary"] = json!("🙂".repeat(4000));
    input["links"]=json!((0..50).map(|i|json!({"entityType":"character","entityId":format!("scene-long-{i}"),"role":"参与者","note":"🙂".repeat(1000)})).collect::<Vec<_>>());
    let text = input.to_string();
    assert!(text.encode_utf16().count() > 32767);
    assert!(text.len() < 256 * 1024);
    let path = dir.join("scene-long.json");
    std::fs::write(&path, text).unwrap();
    let flags = || {
        vec![
            "--payload-file".into(),
            path.to_str().unwrap().into(),
            "--request-id".into(),
            "scene-process-create".into(),
        ]
    };
    let first = command(invoke, "save", flags(), 0);
    let id = first["id"].as_str().unwrap();
    assert_eq!(first["revision"], base + 1);
    assert_eq!(first["links"].as_array().unwrap().len(), 50);
    assert_eq!(
        command(invoke, "get", vec!["--scene-id".into(), id.into()], 0),
        first
    );
    let reordered = write(
        invoke,
        "reorder",
        json!({"chapterId":ch,"expectedRevision":base+1,"orderedIds":[id]}),
        "scene-process-order",
        0,
    );
    assert_eq!(reordered["revision"], base + 2);
    write(
        invoke,
        "reorder",
        json!({"chapterId":ch,"expectedRevision":base+1,"orderedIds":[id]}),
        "scene-process-order-stale",
        5,
    );
    let cleared = write(
        invoke,
        "links-set",
        json!({"id":id,"expectedRevision":base+2,"links":[]}),
        "scene-process-links",
        0,
    );
    assert_eq!(cleared["links"], json!([]));
    let preview = command(
        invoke,
        "delete-impact",
        vec!["--scene-id".into(), id.into()],
        0,
    );
    let d = json!({"id":id,"expectedRevision":base+3,"previewHash":preview["previewHash"],"confirm":true});
    let deleted = write(invoke, "delete", d.clone(), "scene-process-delete", 0);
    assert_eq!(deleted["revision"], base + 4);
    assert_eq!(
        write(invoke, "delete", d, "scene-process-delete", 0),
        deleted
    );
    command(invoke, "get", vec!["--scene-id".into(), id.into()], 6);
    assert_eq!(command(invoke, "save", flags(), 0), first);
    assert_eq!(scene_tests::revision(db), base + 4);
}
