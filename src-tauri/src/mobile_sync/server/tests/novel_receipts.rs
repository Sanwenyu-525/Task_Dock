//! 小说提交回执：加密信封、归属隔离与请求校验。

use super::*;
use crate::mobile_sync::sync::{apply_push, SyncOp};

const SUBMISSION_ID: &str = "0b0f6a1e-8f2d-4c3b-9a57-1d2e3f4a5b6c";
const OTHER_ID: &str = "7c1e4b92-5f3a-4d8e-9a10-2b6c7d8e9f01";

fn receipts_body(aad: &str, token: &str, value: Value) -> String {
    let key = derive_key(&hash_token(token));
    let envelope = encrypt_envelope(&key, aad, &value).unwrap();
    serde_json::to_string(&envelope).unwrap()
}

fn receipts_query(version: u64, items: Value) -> Value {
    json!({ "version": version, "items": items })
}

fn submission_op() -> SyncOp {
    SyncOp {
        op_id: SUBMISSION_ID.into(),
        entity: "novel_mobile_intake".into(),
        id: SUBMISSION_ID.into(),
        base_rev: 0,
        patch: json!({
            "kind": "excerpt",
            "projectId": "p1",
            "chapterId": "c1",
            "paragraphIndex": 3,
            "excerpt": "灯塔在雾里眨了三下",
            "idea": "这里是不是该埋一个伏笔？",
            "clientSavedAt": 1766830000000i64,
            "clientSentAt": 1766830001000i64,
            "chapterUpdatedAt": "2026-12-01T08:00:00.000Z",
            "chapterHash": null
        })
        .as_object()
        .cloned()
        .unwrap(),
        deleted: false,
        base_fields: serde_json::Map::new(),
    }
}

fn seed_intake(db: &Arc<Db>, device_id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
             VALUES ('p1', '雾港纪事', 'novel', 'active', '', NULL, '',
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
             VALUES ('c1', 'p1', NULL, '雾里的灯塔', '初稿正文', 4, 0,
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let pushed = apply_push(db, device_id, &[submission_op()]).unwrap();
    assert_eq!(pushed.ack, vec![SUBMISSION_ID.to_string()]);
}

async fn fetch_receipts(port: u16, token: &str, body: &str) -> (u16, Value) {
    let (status, resp) =
        tls_request(port, "POST", "/v1/novel/receipts", Some(token), Some(body)).await;
    let data = if status == 200 {
        let key = derive_key(&hash_token(token));
        decrypt_envelope(
            &key,
            AAD_NOVEL_RECEIPTS,
            &serde_json::from_str(&resp).unwrap(),
        )
        .expect("回执应可用设备密钥解密")
    } else {
        serde_json::from_str(&resp).unwrap_or(Value::Null)
    };
    (status, data)
}

#[tokio::test]
async fn receipts_are_owner_bound_ordered_and_encrypted() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let owner_token = device_token_fixture();
    let other_token = "cd".repeat(32);
    insert_device(&db, "device-owner", &owner_token);
    insert_device(&db, "device-other", &other_token);
    seed_intake(&db, "device-owner");
    // 桌面端的处理结果要如实回给手机。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_mobile_intake
                SET status = 'ignored', revision = 2, resolved_at = '2026-12-27T09:00:00.000Z',
                    resolution_reason = 'not_useful'
              WHERE id = ?1",
            rusqlite::params![SUBMISSION_ID],
        )?;
        Ok(())
    })
    .unwrap();

    let own = json!([{ "kind": "excerpt", "id": SUBMISSION_ID }]);
    let body = receipts_body(
        AAD_NOVEL_RECEIPTS,
        &owner_token,
        receipts_query(
            1,
            json!([
                { "kind": "excerpt", "id": OTHER_ID },
                { "kind": "inspiration", "id": SUBMISSION_ID },
                { "kind": "excerpt", "id": SUBMISSION_ID }
            ]),
        ),
    );
    let (status, resp) = tls_request(
        port,
        "POST",
        "/v1/novel/receipts",
        Some(&owner_token),
        Some(&body),
    )
    .await;
    assert_eq!(status, 200, "{resp}");
    assert!(!resp.contains("灯塔在雾里眨了三下"), "回执必须加密：{resp}");
    let key = derive_key(&hash_token(&owner_token));
    let data = decrypt_envelope(
        &key,
        AAD_NOVEL_RECEIPTS,
        &serde_json::from_str(&resp).unwrap(),
    )
    .unwrap();
    assert_eq!(data["version"], 1);
    assert!(
        data.get("draftReceiptVersion").is_none(),
        "excerpt-only legacy wire shape"
    );
    let receipts = data["receipts"].as_array().unwrap();
    assert_eq!(receipts.len(), 3, "按请求顺序逐条回执");
    assert_eq!(
        receipts[0],
        json!({ "kind": "excerpt", "id": OTHER_ID, "status": "unavailable" })
    );
    assert_eq!(receipts[1]["status"], "unavailable", "未知 kind 不报错");
    let receipt = &receipts[2];
    assert_eq!(receipt["id"], SUBMISSION_ID);
    assert_eq!(receipt["status"], "ignored");
    assert_eq!(receipt["revision"], 2);
    assert_eq!(receipt["projectId"], "p1");
    assert_eq!(receipt["chapterId"], "c1");
    assert_eq!(receipt["paragraphIndex"], 3);
    assert_eq!(receipt["resolvedAt"], "2026-12-27T09:00:00.000Z");
    assert_eq!(receipt["resolutionReason"], "not_useful");
    assert_eq!(receipt["resolutionNote"], "");
    assert_eq!(
        receipt["target"],
        json!({ "kind": "none", "id": null, "projectId": null })
    );

    // 另一台已配对设备：同一条提交不可见，不暴露他人批注。
    let body = receipts_body(
        AAD_NOVEL_RECEIPTS,
        &other_token,
        receipts_query(1, own.clone()),
    );
    let (status, data) = fetch_receipts(port, &other_token, &body).await;
    assert_eq!(status, 200);
    assert_eq!(data["receipts"][0]["status"], "unavailable");

    // 所有权随恢复丢失（只剩备份里的收件行）：不自动认领，回执不再下发。
    db.with_conn(|conn| {
        conn.execute("DELETE FROM novel_mobile_submission_owners", [])?;
        Ok(())
    })
    .unwrap();
    let body = receipts_body(AAD_NOVEL_RECEIPTS, &owner_token, receipts_query(1, own));
    let (status, data) = fetch_receipts(port, &owner_token, &body).await;
    assert_eq!(status, 200);
    assert_eq!(data["receipts"][0]["status"], "unavailable");
}

#[tokio::test]
async fn receipts_reject_malformed_queries_and_foreign_envelopes() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-receipts", &token);

    let own = json!([{ "kind": "excerpt", "id": SUBMISSION_ID }]);
    for (value, code) in [
        (receipts_query(1, json!([])), "invalid_request"),
        (
            receipts_query(1, json!([{ "kind": "excerpt", "id": " padded" }])),
            "invalid_request",
        ),
        (receipts_query(2, own.clone()), "unsupported_version"),
    ] {
        let body = receipts_body(AAD_NOVEL_RECEIPTS, &token, value);
        let (status, resp) = tls_request(
            port,
            "POST",
            "/v1/novel/receipts",
            Some(&token),
            Some(&body),
        )
        .await;
        assert_eq!(status, 400, "{resp}");
        assert!(resp.contains(code), "{resp}");
    }

    // 用 push 端点 AAD 加密的信封不能拿到回执端点重放。
    let body = receipts_body(AAD_PUSH, &token, receipts_query(1, own));
    let (status, _) = tls_request(
        port,
        "POST",
        "/v1/novel/receipts",
        Some(&token),
        Some(&body),
    )
    .await;
    assert_eq!(status, 400);

    let (status, _) = tls_request(port, "GET", "/v1/novel/receipts", Some(&token), None).await;
    assert_eq!(status, 405);
    let (status, _) = tls_request(port, "POST", "/v1/novel/receipts", None, Some("{}")).await;
    assert_eq!(status, 401);
}

fn draft_op(id: &str, sent: i64) -> SyncOp {
    SyncOp {
        op_id: id.into(),
        entity: "novel_draft".into(),
        id: "p1:c1".into(),
        base_rev: 0,
        patch: json!({
            "projectId": "p1", "chapterId": "c1", "title": "雾里的灯塔",
            "content": "初稿正文", "draftSavedAt": sent - 1, "sentAt": sent,
        })
        .as_object()
        .cloned()
        .unwrap(),
        deleted: false,
        base_fields: serde_json::Map::new(),
    }
}

fn draft_item(id: &str, sent: i64) -> Value {
    use sha2::{Digest, Sha256};
    let frozen = json!([
        "draft",
        id,
        "p1",
        "c1",
        "雾里的灯塔",
        "初稿正文",
        sent - 1,
        null,
        sent,
        "",
        []
    ])
    .to_string();
    json!({"kind":"draft","id":id,"projectId":"p1","chapterId":"c1",
        "payloadHash":format!("{:x}", Sha256::digest(frozen.as_bytes()))})
}

async fn draft_query(port: u16, token: &str, items: Value) -> (u16, Value) {
    let body = receipts_body(AAD_NOVEL_RECEIPTS, token, receipts_query(1, items));
    fetch_receipts(port, token, &body).await
}

#[tokio::test]
async fn draft_receipts_reflect_real_author_processing_and_never_infer_from_matching_body() {
    use crate::commands::novel_draft_inbox::{
        apply_impl, apply_merged_impl, detail_impl, reject_impl,
    };
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "draft-owner", &token);
    seed_intake(&db, "draft-owner");
    let first = draft_op("draft-a", 100);
    assert_eq!(
        apply_push(&db, "draft-owner", &[first]).unwrap().ack,
        vec!["draft-a"]
    );
    let a = draft_item("draft-a", 100);
    let (status, data) = draft_query(port, &token, json!([a.clone()])).await;
    assert_eq!(status, 200);
    let first_version = data["draftReceiptVersion"].as_str().unwrap().to_owned();
    assert_eq!(first_version.len(), 64);
    assert_eq!(
        data["receipts"][0],
        json!({
            "kind":"draft","id":"draft-a","projectId":"p1","chapterId":"c1",
            "payloadHash":a["payloadHash"],"status":"pending","resolvedAt":null,"merged":false
        })
    );
    // Current body is identical. Only an explicit real inbox apply may change the receipt.
    let revision = detail_impl(&db, "draft-a").unwrap().original_revision;
    apply_impl(&db, "draft-a", true, revision.as_deref()).unwrap();
    assert_eq!(
        apply_push(&db, "draft-owner", &[draft_op("draft-b", 200)])
            .unwrap()
            .ack,
        vec!["draft-b"]
    );
    reject_impl(&db, "draft-b", Some("not adopting"), None).unwrap();
    assert_eq!(
        apply_push(&db, "draft-owner", &[draft_op("draft-c", 300)])
            .unwrap()
            .ack,
        vec!["draft-c"]
    );
    assert_eq!(
        apply_push(&db, "draft-owner", &[draft_op("draft-d", 400)])
            .unwrap()
            .ack,
        vec!["draft-d"]
    );
    let rev = detail_impl(&db, "draft-d").unwrap().original_revision;
    apply_merged_impl(&db, "draft-d", "合并稿", "已合并的内容", rev.as_deref()).unwrap();
    let (_, data) = draft_query(
        port,
        &token,
        json!([
            a,
            draft_item("draft-b", 200),
            draft_item("draft-c", 300),
            draft_item("draft-d", 400)
        ]),
    )
    .await;
    let receipts = data["receipts"].as_array().unwrap();
    assert_ne!(
        data["draftReceiptVersion"].as_str(),
        Some(first_version.as_str())
    );
    assert_eq!(
        receipts
            .iter()
            .map(|r| r["status"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["applied", "rejected", "superseded", "applied"]
    );
    for r in receipts {
        assert!(r["resolvedAt"].as_i64().unwrap() >= 0);
    }
    assert_eq!(receipts[0]["merged"], false);
    assert_eq!(receipts[3]["merged"], true);
    // The receipt remains exact even after a different manuscript exists.
    let content = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content FROM novel_chapters WHERE id='c1'",
                [],
                |r| r.get::<_, String>(0),
            )?)
        })
        .unwrap();
    assert_eq!(content, "已合并的内容");
}

#[tokio::test]
async fn draft_receipt_requires_original_pairing_and_frozen_digest_even_after_pruning_and_legacy_replay(
) {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    let other = "cd".repeat(32);
    insert_device(&db, "draft-original-pair", &token);
    insert_device(&db, "draft-new-pair", &other);
    seed_intake(&db, "draft-original-pair");
    assert_eq!(
        apply_push(&db, "draft-original-pair", &[draft_op("scope-draft", 100)])
            .unwrap()
            .ack,
        vec!["scope-draft"]
    );
    let item = draft_item("scope-draft", 100);
    let unavailable = json!({"kind":"draft","id":"scope-draft","status":"unavailable"});
    let (_, data) = draft_query(port, &other, json!([item.clone()])).await;
    assert_eq!(data["receipts"][0], unavailable);
    let mut wrong_project = item.clone();
    wrong_project["projectId"] = json!("other");
    let mut wrong_chapter = item.clone();
    wrong_chapter["chapterId"] = json!("missing");
    let mut wrong_hash = item.clone();
    wrong_hash["payloadHash"] = json!("0".repeat(64));
    let (_, data) = draft_query(
        port,
        &token,
        json!([wrong_project, wrong_chapter, wrong_hash,
        {"kind":"draft","id":"scope-draft"}]),
    )
    .await;
    assert_eq!(
        data["receipts"],
        json!([
            unavailable.clone(),
            unavailable.clone(),
            unavailable.clone(),
            unavailable.clone()
        ])
    );
    // Transient operation acknowledgments are not authorization and may be pruned.
    db.with_conn(|conn| {
        conn.execute("DELETE FROM sync_ops WHERE op_id='scope-draft'", [])?;
        Ok(())
    })
    .unwrap();
    let duplicate = apply_push(&db, "draft-new-pair", &[draft_op("scope-draft", 100)]).unwrap();
    assert!(duplicate.ack.is_empty());
    let (_, data) = draft_query(port, &token, json!([item.clone()])).await;
    assert_eq!(data["receipts"][0]["status"], "pending");
    // A corrupted inbox with a valid stored owner digest is not a matching original payload.
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_draft_inbox SET content='other saved bytes' WHERE id='scope-draft'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let (_, data) = draft_query(port, &token, json!([item.clone()])).await;
    assert_eq!(data["receipts"][0], unavailable);
    // Simulate restored legacy data with no owner. Exact replay may ACK the old snapshot,
    // but must not create new authority for either device or become a receipt.
    db.with_conn(|conn| {
        conn.execute("UPDATE novel_draft_inbox SET content='初稿正文' WHERE id='scope-draft'",[])?;
        conn.execute("DELETE FROM novel_mobile_submission_owners WHERE submission_kind='draft' AND submission_id='scope-draft'", [])?;
        Ok(())
    }).unwrap();
    assert_eq!(
        apply_push(&db, "draft-new-pair", &[draft_op("scope-draft", 100)])
            .unwrap()
            .ack,
        vec!["scope-draft"]
    );
    for key in [&token, &other] {
        let (_, data) = draft_query(port, key, json!([item.clone()])).await;
        assert_eq!(data["receipts"][0], unavailable);
    }
    // An in-progress restore must not expose even an otherwise valid old pairing.
    db.set_setting(
        crate::commands::backup::RESTORE_COMMIT_KEY,
        json!("pending"),
    )
    .unwrap();
    assert_eq!(
        draft_query(port, &token, json!([item.clone()])).await.0,
        503
    );
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM application_settings WHERE key=?1",
            [crate::commands::backup::RESTORE_COMMIT_KEY],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(crate::mobile_sync::revoke_device(&db, "draft-original-pair").unwrap());
    assert_eq!(draft_query(port, &token, json!([item])).await.0, 401);
}

#[test]
fn draft_owner_insert_failure_rolls_back_inbox_and_ack() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    seed_intake(&db, "fixture-pair");
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER fail_draft_owner BEFORE INSERT ON novel_mobile_submission_owners
            WHEN NEW.submission_kind='draft' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(apply_push(&db, "fixture-pair", &[draft_op("rollback-draft", 100)]).is_err());
    db.with_read(|conn| {
        let count: i64 = conn.query_row("SELECT
            (SELECT COUNT(*) FROM novel_draft_inbox WHERE id='rollback-draft')+
            (SELECT COUNT(*) FROM sync_ops WHERE op_id='rollback-draft')+
            (SELECT COUNT(*) FROM novel_mobile_submission_owners WHERE submission_id='rollback-draft')",
            [], |r| r.get(0))?;
        assert_eq!(count, 0);
        Ok(())
    }).unwrap();
}
