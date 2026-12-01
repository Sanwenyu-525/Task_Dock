//! 审校 CLI 的状态、聚合版本、作用域、幂等与事务回归。
use super::*;
use crate::agent_access::domains::novel::{self, ReviewKind};
use crate::commands::novel_revisions as business;

pub(super) fn round(db: &Db, p: &Principal) -> Value {
    save(
        db,
        p,
        "review-round",
        json!({"draft":{"name":"检查第一稿"}}),
        "review-round-create",
    )
    .unwrap()
    .data
}
pub(super) fn issue(db: &Db, p: &Principal, round: &str, extra: Value, request: &str) -> Value {
    let mut draft = json!({"roundId":round,"title":"时间前后矛盾","evidence":"原始证据"});
    draft
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    save(db, p, "review-issue", json!({"draft":draft}), request)
        .unwrap()
        .data
}
pub(super) fn get(db: &Db, p: &Principal, kind: ReviewKind, id: &str) -> Value {
    novel::get_review(db, p, "cli-novel", kind, id).unwrap()
}
pub(super) fn deletion(db: &Db, p: &Principal, kind: ReviewKind, id: &str) -> Value {
    let preview = novel::preview_review_deletion(db, p, "cli-novel", kind, id).unwrap();
    json!({"id":id,"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true})
}
pub(super) fn delete(
    db: &Db,
    p: &Principal,
    kind: ReviewKind,
    input: Value,
    request: &str,
) -> AppResult<Value> {
    novel::delete_review(
        db,
        p,
        "cli-novel",
        kind,
        serde_json::from_value(input).unwrap(),
        request,
        &store::NoGuard,
    )
}

#[test]
fn review_child_changes_invalidate_round_and_ui_shares_issue_version() {
    let (db, p) = fixture("review-shared");
    let r = round(&db, &p);
    let rid = r["id"].as_str().unwrap();
    let i = issue(&db, &p, rid, json!({}), "review-issue-create");
    let iid = i["id"].as_str().unwrap();
    assert_eq!(r["revision"], 1);
    assert_eq!(get(&db, &p, ReviewKind::Round, rid)["revision"], 2);
    assert!(matches!(
        save(
            &db,
            &p,
            "review-round",
            json!({"id":rid,"expectedRevision":1,"draft":{"name":"旧轮次"}}),
            "review-stale-round"
        ),
        Err(AppError::Conflict(_))
    ));
    let input = json!({"id":iid,"expectedRevision":1,"draft":{"roundId":rid,"title":"已确认","status":"accepted","statusReason":"证据确认"}});
    let accepted = save(&db, &p, "review-issue", input.clone(), "review-accepted")
        .unwrap()
        .data;
    assert_eq!(accepted["revision"], 2);
    let ui_draft = serde_json::from_value(
        json!({"roundId":rid,"title":"界面修复","status":"fixed","statusReason":"已核对原文"}),
    )
    .unwrap();
    let fixed = business::review_issue_save_checked_impl(
        &db,
        "cli-novel",
        Some(iid.into()),
        ui_draft,
        Some(2),
    )
    .unwrap();
    assert_eq!(fixed.revision, 3);
    assert_eq!(
        save(&db, &p, "review-issue", input, "review-accepted")
            .unwrap()
            .data,
        accepted,
        "重放必须冻结原响应"
    );
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_review_issue_history SET changed_at='2026-12-02T00:00:00Z' WHERE issue_id=?1",[iid])?;
        Ok(())
    }).unwrap();
    let current = get(&db, &p, ReviewKind::Issue, iid);
    assert_eq!(current["status"], "fixed");
    assert_eq!(current["statusHistory"].as_array().unwrap().len(), 3);
    assert_eq!(
        current["statusHistory"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["toStatus"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["open", "accepted", "fixed"]
    );
    assert_eq!(get(&db, &p, ReviewKind::Round, rid)["revision"], 4);
    assert!(matches!(
        save(
            &db,
            &p,
            "review-issue",
            json!({"id":iid,"expectedRevision":2,"draft":{"roundId":rid,"title":"旧草稿"}}),
            "review-stale-issue"
        ),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn review_rejects_invalid_transitions_unknown_fields_and_moving_issue() {
    let (db, p) = fixture("review-contract");
    let r = round(&db, &p);
    let rid = r["id"].as_str().unwrap();
    let other = save(
        &db,
        &p,
        "review-round",
        json!({"draft":{"name":"另一个轮次"}}),
        "review-other",
    )
    .unwrap()
    .data;
    let i = issue(&db, &p, rid, json!({}), "review-issue");
    let iid = i["id"].as_str().unwrap();
    for (n, draft) in [
        json!({"roundId":rid,"title":"跳过确认","status":"fixed"}),
        json!({"roundId":rid,"title":"无原因关闭","status":"wont_fix"}),
        json!({"roundId":rid,"title":"伪造来源","source":"ai_suggestion"}),
        json!({"roundId":rid,"title":"未知字段","createdBy":"作者"}),
        json!({"roundId":other["id"],"title":"不能移到其他轮次"}),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(save(
            &db,
            &p,
            "review-issue",
            json!({"id":iid,"expectedRevision":1,"draft":draft}),
            &format!("review-invalid-{n}")
        )
        .is_err());
    }
    assert_eq!(get(&db, &p, ReviewKind::Issue, iid)["revision"], 1);
    assert_eq!(get(&db, &p, ReviewKind::Round, rid)["revision"], 2);
    assert!(save(
        &db,
        &p,
        "review-round",
        json!({"expectedRevision":0,"draft":{"name":"错带版本"}}),
        "review-create-version"
    )
    .is_err());
    assert!(save(
        &db,
        &p,
        "review-round",
        json!({"id":rid,"draft":{"name":"漏版本"}}),
        "review-no-version"
    )
    .is_err());
}

#[test]
fn review_scope_shrink_rolls_back_and_irrelevant_scope_ids_are_cleared() {
    let (db, p) = fixture("review-scope");
    let chapter = save(&db, &p, "chapter", json!({"title":"第一章"}), "review-ch-a")
        .unwrap()
        .data;
    let other = save(&db, &p, "chapter", json!({"title":"第二章"}), "review-ch-b")
        .unwrap()
        .data;
    let r = save(
        &db,
        &p,
        "review-round",
        json!({"draft":{"name":"全书","scopeKind":"book","scopeChapterId":other["id"]}}),
        "review-round-create",
    )
    .unwrap()
    .data;
    let rid = r["id"].as_str().unwrap();
    assert!(r["scopeChapterId"].is_null());
    issue(
        &db,
        &p,
        rid,
        json!({"chapterId":other["id"]}),
        "review-issue",
    );
    let before = get(&db, &p, ReviewKind::Round, rid);
    assert!(save(&db, &p, "review-round", json!({"id":rid,"expectedRevision":2,"draft":{"name":"缩小范围","scopeKind":"chapter","scopeChapterId":chapter["id"]}}), "review-scope-shrink").is_err());
    assert_eq!(get(&db, &p, ReviewKind::Round, rid), before);
}

#[test]
fn review_delete_hash_covers_same_timestamp_evidence_and_history_then_cascades() {
    let (db, p) = fixture("review-delete");
    let r = round(&db, &p);
    let rid = r["id"].as_str().unwrap();
    let i = issue(&db, &p, rid, json!({}), "review-issue");
    let iid = i["id"].as_str().unwrap();
    let old = deletion(&db, &p, ReviewKind::Round, rid);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_review_issues SET evidence='同时间戳的新证据' WHERE id=?1",
            [iid],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        delete(&db, &p, ReviewKind::Round, old, "review-stale-evidence"),
        Err(AppError::Conflict(_))
    ));
    let old = deletion(&db, &p, ReviewKind::Round, rid);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_review_issue_history SET reason='补充原因' WHERE issue_id=?1",
            [iid],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        delete(&db, &p, ReviewKind::Round, old, "review-stale-history"),
        Err(AppError::Conflict(_))
    ));
    let input = deletion(&db, &p, ReviewKind::Round, rid);
    let mut unconfirmed = input.clone();
    unconfirmed["confirm"] = json!(false);
    assert!(delete(
        &db,
        &p,
        ReviewKind::Round,
        unconfirmed,
        "review-unconfirmed"
    )
    .is_err());
    let done = delete(&db, &p, ReviewKind::Round, input.clone(), "review-deleted").unwrap();
    assert_eq!(done["impact"]["issuesDeleted"], 1);
    assert_eq!(
        delete(&db, &p, ReviewKind::Round, input, "review-deleted").unwrap(),
        done
    );
    db.with_read(|conn| {
        assert_eq!(
            conn.query_row::<i64, _, _>(
                "SELECT COUNT(*) FROM novel_review_issue_history WHERE issue_id=?1",
                [iid],
                |r| r.get(0)
            )?,
            0
        );
        let v = crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.review_issue",
            iid,
            "",
        )?;
        assert_eq!(v.revision, 2);
        Ok(())
    })
    .unwrap();
}

#[test]
fn review_response_failure_rolls_back_issue_history_and_both_versions() {
    let (db, p) = fixture("review-rollback");
    let r = round(&db, &p);
    let rid = r["id"].as_str().unwrap();
    let i = issue(&db, &p, rid, json!({}), "review-issue");
    let iid = i["id"].as_str().unwrap();
    let before = get(&db, &p, ReviewKind::Round, rid);
    let input = json!({"id":iid,"expectedRevision":1,"draft":{"roundId":rid,"title":"不能落库","status":"accepted","statusReason":"核对确认"}});
    assert!(novel::save_review(
        &db,
        &p,
        "cli-novel",
        ReviewKind::Issue,
        serde_json::from_value(input).unwrap(),
        "review-fail-save",
        &thread_tests::Fail
    )
    .is_err());
    assert_eq!(get(&db, &p, ReviewKind::Round, rid), before);
    for (kind, id) in [(ReviewKind::Issue, iid), (ReviewKind::Round, rid)] {
        let input = serde_json::from_value(deletion(&db, &p, kind, id)).unwrap();
        assert!(novel::delete_review(
            &db,
            &p,
            "cli-novel",
            kind,
            input,
            &format!("review-fail-{kind:?}"),
            &thread_tests::Fail
        )
        .is_err());
        assert_eq!(get(&db, &p, ReviewKind::Round, rid), before);
    }
}

#[test]
fn review_exact_read_and_delete_do_not_read_unrelated_or_current_body() {
    let (db, p, chapter, first, _) = manuscript_tests::setup("review-scoped-body");
    let r = round(&db, &p);
    let rid = r["id"].as_str().unwrap();
    let i = issue(
        &db,
        &p,
        rid,
        json!({"chapterId":chapter,"revisionId":first["id"]}),
        "review-issue",
    );
    let iid = i["id"].as_str().unwrap();
    let standalone = issue(&db, &p, rid, json!({}), "review-standalone");
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content=X'ff' WHERE id=?1",
            [&chapter],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        get(
            &db,
            &p,
            ReviewKind::Issue,
            standalone["id"].as_str().unwrap()
        )["title"],
        "时间前后矛盾"
    );
    assert!(novel::get_review(&db, &p, "cli-novel", ReviewKind::Issue, iid).is_err());
    let input = deletion(&db, &p, ReviewKind::Issue, iid);
    assert!(!input.to_string().contains("locationState"));
    delete(&db, &p, ReviewKind::Issue, input, "review-delete-no-body").unwrap();
    assert_eq!(get(&db, &p, ReviewKind::Round, rid)["issueCount"], 1);
    assert!(
        novel::get_manuscript(&db, &p, "cli-novel", first["id"].as_str().unwrap()).is_err(),
        "损坏的当前正文未被删除修改"
    );
}
