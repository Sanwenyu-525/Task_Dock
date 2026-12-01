//! 独立 CLI 进程中的历史创建、对比、安全恢复、冻结重放与确认删除。
use super::*;
fn command(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    action: &str,
    flags: Vec<String>,
    code: i32,
) -> Value {
    let mut args = vec![
        "novel".into(),
        "revision".into(),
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
fn snapshot(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    action: &str,
    id: &str,
    code: i32,
) -> Value {
    command(
        invoke,
        action,
        vec!["--revision-id".into(), id.into()],
        code,
    )
}
fn body(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    chapter: &str,
    content: &str,
    revision: i64,
    request: &str,
) {
    invoke(
        vec![
            "novel".into(),
            "chapter".into(),
            "update-content".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--chapter-id".into(),
            chapter.into(),
            "--content".into(),
            content.into(),
            "--expected-revision".into(),
            revision.to_string(),
            "--request-id".into(),
            request.into(),
        ],
        0,
    );
}
pub(super) fn verify_manuscripts(db: &Db, invoke: &impl Fn(Vec<String>, i32) -> Value) -> String {
    let chapter = invoke(
        vec![
            "novel".into(),
            "chapter".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            json!({"title":"进程稿件历史"}).to_string(),
            "--request-id".into(),
            "process-manuscript-ch".into(),
        ],
        0,
    )["data"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    body(invoke, &chapter, "A稿\n旧内容", 1, "process-manuscript-a");
    let first_input = json!({"chapterId":chapter,"expectedRevision":2,"note":"原始快照"});
    let first = write(
        invoke,
        "create",
        first_input.clone(),
        "process-manuscript-first",
        0,
    );
    let id = first["id"].as_str().unwrap();
    assert_eq!(snapshot(invoke, "get", id, 0)["content"], "A稿\n旧内容");
    body(invoke, &chapter, "B稿\n新内容", 2, "process-manuscript-b");
    write(
        invoke,
        "create",
        json!({"chapterId":chapter,"expectedRevision":3,"source":"milestone"}),
        "process-manuscript-second",
        0,
    );
    let list = command(
        invoke,
        "list",
        vec![
            "--chapter-id".into(),
            chapter.clone(),
            "--limit".into(),
            "1".into(),
        ],
        0,
    );
    assert_eq!(list["revisions"].as_array().unwrap().len(), 1);
    assert_eq!(list["chapter"]["revisionCount"], 2);
    let diff = command(
        invoke,
        "diff",
        vec![
            "--chapter-id".into(),
            chapter.clone(),
            "--from-revision-id".into(),
            id.into(),
        ],
        0,
    );
    assert!(diff["stats"]["changed"].as_i64().unwrap() > 0);
    let preview = snapshot(invoke, "restore-impact", id, 0);
    let mut input = json!({"id":id,"expectedRevision":preview["chapter"]["revision"],
        "expectedContentSha256":preview["chapter"]["contentSha256"],"previewHash":preview["previewHash"],"confirm":false});
    write(
        invoke,
        "restore",
        input.clone(),
        "process-manuscript-restore-unconfirmed",
        4,
    );
    input["confirm"] = json!(true);
    let mut stale = input.clone();
    stale["expectedRevision"] = json!(2);
    write(
        invoke,
        "restore",
        stale,
        "process-manuscript-restore-stale",
        5,
    );
    let restored = write(
        invoke,
        "restore",
        input.clone(),
        "process-manuscript-restore",
        0,
    );
    assert_eq!(restored["revision"], 4);
    assert_eq!(restored["historyRevision"], 3);
    let pre_id = restored["preRestoreRevisionId"].as_str().unwrap();
    assert_eq!(snapshot(invoke, "get", pre_id, 0)["content"], "B稿\n新内容");
    assert_eq!(
        write(invoke, "create", first_input, "process-manuscript-first", 0),
        first
    );
    body(
        invoke,
        &chapter,
        "C稿：恢复后继续写作",
        4,
        "process-manuscript-c",
    );
    assert_eq!(
        write(
            invoke,
            "restore",
            input.clone(),
            "process-manuscript-restore",
            0
        ),
        restored
    );
    let before = snapshot(invoke, "delete-impact", id, 0);
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_review_rounds(id,project_id,round_no,name,created_at,updated_at) VALUES('process-manuscript-round','cli-novel',1,'进程审校','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_review_issues(id,project_id,round_id,title,chapter_id,revision_id,evidence,created_at,updated_at) VALUES('process-manuscript-issue','cli-novel','process-manuscript-round','证据仍保留',?1,?2,'原证据','2026-01-01','2026-01-01')",rusqlite::params![chapter,id])?;Ok(())
    }).unwrap();
    let deletion = |preview: &Value| json!({"id":id,"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true});
    write(
        invoke,
        "delete",
        deletion(&before),
        "process-manuscript-delete-stale",
        5,
    );
    let preview = snapshot(invoke, "delete-impact", id, 0);
    let deletion = deletion(&preview);
    let deleted = write(
        invoke,
        "delete",
        deletion.clone(),
        "process-manuscript-delete",
        0,
    );
    assert_eq!(deleted["impact"]["reviewReferencesCleared"], 1);
    assert_eq!(
        write(invoke, "delete", deletion, "process-manuscript-delete", 0),
        deleted
    );
    snapshot(invoke, "get", id, 6);
    let latest = snapshot(invoke, "delete-impact", pre_id, 0);
    let latest_input = json!({"id":pre_id,"expectedRevision":latest["target"]["revision"],"previewHash":latest["previewHash"],"confirm":true});
    write(
        invoke,
        "delete",
        latest_input,
        "process-manuscript-keep-latest",
        4,
    );
    assert_eq!(
        write(invoke, "restore", input, "process-manuscript-restore", 0),
        restored
    );
    db.with_read(|conn| {
        let current:String=conn.query_row("SELECT content FROM novel_chapters WHERE id=?1",[&chapter],|r|r.get(0))?;
        assert_eq!(current,"C稿：恢复后继续写作");
        let row:(Option<String>,String)=conn.query_row("SELECT revision_id,evidence FROM novel_review_issues WHERE id='process-manuscript-issue'",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(row,(None,"原证据".into()));Ok(())
    }).unwrap();
    chapter
}
