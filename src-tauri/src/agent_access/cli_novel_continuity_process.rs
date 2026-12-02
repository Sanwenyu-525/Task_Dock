//! 独立 CLI 进程验证大批 AI 导入、状态 CAS、安全删除与冻结重放。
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
    input: Value,
    request: &str,
    code: i32,
) -> Value {
    command(
        invoke,
        group,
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
fn read(invoke: &impl Fn(Vec<String>, i32) -> Value, action: &str, id: &str, code: i32) -> Value {
    command(
        invoke,
        "continuity-finding",
        action,
        vec!["--finding-id".into(), id.into()],
        code,
    )
}
fn deletion(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"],"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true})
}
pub(super) fn verify_continuity(
    db: &Db,
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    dir: &std::path::Path,
) -> String {
    let initial = command(invoke, "continuity", "snapshot", vec![], 0);
    let expected = initial["revision"].as_i64().unwrap();
    let count = initial["findings"].as_array().unwrap().len();
    let chapter = write(
        invoke,
        "chapter",
        "save",
        json!({"title":"连续性导入目标"}),
        "continuity-process-chapter",
        0,
    );
    let cid = chapter["id"].as_str().unwrap();
    command(
        invoke,
        "chapter",
        "update-content",
        vec![
            "--chapter-id".into(),
            cid.into(),
            "--content".into(),
            "连续性检查必须保留正文".into(),
            "--expected-revision".into(),
            chapter["revision"].to_string(),
            "--request-id".into(),
            "continuity-process-body".into(),
        ],
        0,
    );
    let candidates = (0..20)
        .map(|n| {
            json!({
                "title": format!("CLI AI 建议 {n}"),
                "explanation": "测".repeat(2000), "severity": "medium", "confidence": 0.7,
                "targetType": "chapter", "targetId": cid, "scopeChapterId": cid,
                "evidence": (0..9).map(|e| json!({
                    "refType": "chapter", "refId": cid, "role": format!("support-{e}"),
                    "label": "同章证据", "excerpt": "证".repeat(500),
                })).collect::<Vec<_>>(),
            })
        })
        .collect::<Vec<_>>();
    let input = json!({"expectedRevision":expected,"candidates":candidates});
    let payload = input.to_string();
    assert!(payload.len() > 256 * 1024);
    assert!(payload.encode_utf16().count() > 32767);
    let file = dir.join("continuity-ai.json");
    std::fs::write(&file, payload).unwrap();
    let file_args = || {
        vec![
            "--payload-file".into(),
            file.to_str().unwrap().into(),
            "--request-id".into(),
            "continuity-process-import".into(),
        ]
    };
    let imported = command(invoke, "continuity", "ai-import", file_args(), 0);
    assert_eq!(imported["createdCount"], 20);
    assert_eq!(imported["revision"], expected + 1);
    assert_eq!(
        command(invoke, "continuity", "ai-import", file_args(), 0),
        imported
    );
    let state = command(invoke, "continuity", "snapshot", vec![], 0);
    assert_eq!(state["findings"].as_array().unwrap().len(), count + 20);
    let finding = state["findings"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["title"] == "CLI AI 建议 0")
        .unwrap();
    let id = finding["id"].as_str().unwrap();
    let current = read(invoke, "get", id, 0);
    assert_eq!(current["source"], "ai_suggestion");
    assert_eq!(current["evidence"].as_array().unwrap().len(), 10);
    let update = json!({"id":id,"expectedRevision":1,"status":"accepted","reason":"人工核对"});
    let accepted = write(
        invoke,
        "continuity-finding",
        "update",
        update.clone(),
        "continuity-process-accepted",
        0,
    );
    assert_eq!(accepted["revision"], 2);
    write(
        invoke,
        "continuity-finding",
        "update",
        json!({"id":id,"expectedRevision":1,"status":"dismissed","reason":"旧版本"}),
        "continuity-process-stale-update",
        5,
    );
    crate::commands::novel_continuity::finding_update_checked_impl(
        db,
        "cli-novel",
        id,
        "fixed",
        "界面确认修复",
        Some(2),
    )
    .unwrap();
    assert_eq!(
        write(
            invoke,
            "continuity-finding",
            "update",
            update,
            "continuity-process-accepted",
            0
        ),
        accepted
    );
    db.with_transaction(|conn|{conn.execute("UPDATE novel_continuity_finding_history SET changed_at='2026-12-02T00:00:00Z' WHERE finding_id=?1",[id])?;Ok(())}).unwrap();
    let current = read(invoke, "get", id, 0);
    assert_eq!(current["revision"], 3);
    assert_eq!(current["status"], "fixed");
    assert_eq!(
        current["history"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["toStatus"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["new", "accepted", "fixed"]
    );
    let preview = read(invoke, "delete-impact", id, 0);
    assert_eq!(preview["canDelete"], true);
    db.with_transaction(|conn|{conn.execute("UPDATE novel_continuity_finding_evidence SET excerpt='同时间戳更新' WHERE finding_id=?1",[id])?;Ok(())}).unwrap();
    write(
        invoke,
        "continuity-finding",
        "delete",
        deletion(&preview),
        "continuity-process-stale-preview",
        5,
    );
    let preview = read(invoke, "delete-impact", id, 0);
    let mut unconfirmed = deletion(&preview);
    unconfirmed["confirm"] = json!(false);
    write(
        invoke,
        "continuity-finding",
        "delete",
        unconfirmed,
        "continuity-process-no-confirm",
        4,
    );
    let deleted = write(
        invoke,
        "continuity-finding",
        "delete",
        deletion(&preview),
        "continuity-process-delete",
        0,
    );
    assert_eq!(deleted["revision"], 4);
    assert_eq!(deleted["impact"]["evidenceDeleted"], 10);
    assert_eq!(
        write(
            invoke,
            "continuity-finding",
            "delete",
            deletion(&preview),
            "continuity-process-delete",
            0
        ),
        deleted
    );
    read(invoke, "get", id, 6);
    let state = command(invoke, "continuity", "snapshot", vec![], 0);
    let run = write(
        invoke,
        "continuity",
        "run",
        json!({"expectedRevision":state["revision"],"scopeKind":"book","ruleIds":["thread.resolved_without_actual"]}),
        "continuity-process-run",
        0,
    );
    assert_eq!(run["run"]["status"], "completed");
    assert_eq!(
        command(invoke, "continuity", "ai-import", file_args(), 0),
        imported
    );
    db.with_read(|conn| {
        assert_eq!(conn.query_row::<String,_,_>("SELECT content FROM novel_chapters WHERE id=?1",[cid],|r|r.get(0))?,"连续性检查必须保留正文");
        let pointer:(String,String)=conn.query_row("SELECT resource_kind,resource_id FROM agent_operations WHERE action='novel.continuity.ai_import' AND request_id='continuity-process-import' AND status='committed'",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(pointer,("novel.continuity".into(),"cli-novel".into()));Ok(())
    }).unwrap();
    let state = command(invoke, "continuity", "snapshot", vec![], 0);
    state["findings"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["title"] == "CLI AI 建议 1")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}
