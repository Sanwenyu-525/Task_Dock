use super::*;

#[test]
fn migration_requires_typed_idempotency_keys_and_keeps_legacy_null_rows() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE novel_review_issue_history (
        id TEXT PRIMARY KEY,project_id TEXT NOT NULL,issue_id TEXT NOT NULL,from_status TEXT NOT NULL DEFAULT '',
        to_status TEXT NOT NULL,reason TEXT NOT NULL,changed_at TEXT NOT NULL);
        INSERT INTO novel_review_issue_history VALUES ('legacy','p','i','','open','原有历史','old');").unwrap();
    conn.execute_batch(REVIEW_WORKFLOW_MIGRATION_SQL).unwrap();
    let legacy:(Option<String>,Option<String>)=conn.query_row(
        "SELECT workflow_kind,workflow_context_json FROM novel_review_issue_history WHERE id='legacy'",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(legacy, (None, None));
    let valid = serde_json::json!({"version":1,"cycleNo":1,"requestActor":"local","requestId":"request-1",
        "actorKind":"human","actorLabel":"local","issueRevisionAfter":1,"requestFingerprint":"a".repeat(64)});
    let insert = |id: &str, value: &serde_json::Value| {
        conn.execute(
        "INSERT INTO novel_review_issue_history(id,project_id,issue_id,to_status,reason,changed_at,workflow_kind,workflow_context_json)
         VALUES (?1,'p','i','in_progress','修订动作','now','revision_started',?2)",params![id,value.to_string()])
    };
    for key in [
        "version",
        "cycleNo",
        "requestActor",
        "requestId",
        "actorKind",
        "actorLabel",
        "issueRevisionAfter",
        "requestFingerprint",
    ] {
        let mut missing = valid.clone();
        missing.as_object_mut().unwrap().remove(key);
        assert!(
            insert(&format!("missing-{key}"), &missing).is_err(),
            "缺少 {key} 必须拒绝"
        );
        let mut null = valid.clone();
        null[key] = serde_json::Value::Null;
        assert!(
            insert(&format!("null-{key}"), &null).is_err(),
            "{key}=null 必须拒绝"
        );
        let mut wrong = valid.clone();
        wrong[key] = if matches!(key, "version" | "cycleNo" | "issueRevisionAfter") {
            serde_json::json!("1")
        } else {
            serde_json::json!(123)
        };
        assert!(
            insert(&format!("wrong-{key}"), &wrong).is_err(),
            "{key} 类型错误必须拒绝"
        );
    }
    for (key, value) in [
        ("version", serde_json::json!(2)),
        ("cycleNo", serde_json::json!(0)),
        ("requestActor", serde_json::json!("")),
        ("requestId", serde_json::json!("")),
    ] {
        let mut invalid = valid.clone();
        invalid[key] = value;
        assert!(insert(&format!("invalid-{key}"), &invalid).is_err());
    }
    insert("valid", &valid).unwrap();
    assert!(
        insert("duplicate-request", &valid).is_err(),
        "请求幂等唯一索引必须生效"
    );
    let mut same_cycle = valid;
    same_cycle["requestId"] = serde_json::json!("another-request");
    assert!(
        insert("duplicate-cycle", &same_cycle).is_err(),
        "同周期开始动作必须唯一"
    );
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM novel_review_issue_history", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(count, 2);
}
