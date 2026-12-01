//! 审校保存响应与事务提交同生共死，同版本并发只允许一个写入。
use super::review_tests::{get, issue, round};
use super::*;
use crate::agent_access::domains::novel::{self, ReviewKind};

#[test]
fn review_round_creation_and_update_response_failures_do_not_commit() {
    let (db, p) = fixture("review-round-response");
    let input = json!({"draft":{"name":"不能落库"}});
    let result = novel::save_review(
        &db,
        &p,
        "cli-novel",
        ReviewKind::Round,
        serde_json::from_value(input.clone()).unwrap(),
        "review-round-fail-create",
        &thread_tests::Fail,
    );
    assert!(result.unwrap_err().to_string().contains("模拟响应保存失败"));
    let r = save(&db, &p, "review-round", input, "review-round-fail-create")
        .unwrap()
        .data;
    assert_eq!(r["roundNo"], 1);
    assert_eq!(r["revision"], 1);
    let rid = r["id"].as_str().unwrap();
    let before = get(&db, &p, ReviewKind::Round, rid);
    let input =
        json!({"id":rid,"expectedRevision":1,"draft":{"name":"不能更新","status":"active"}});
    let result = novel::save_review(
        &db,
        &p,
        "cli-novel",
        ReviewKind::Round,
        serde_json::from_value(input).unwrap(),
        "review-round-fail-save",
        &thread_tests::Fail,
    );
    assert!(result.unwrap_err().to_string().contains("模拟响应保存失败"));
    assert_eq!(get(&db, &p, ReviewKind::Round, rid), before);
}

#[test]
fn review_issue_creation_response_failure_restores_parent_version_and_history() {
    let (db, p) = fixture("review-issue-create-response");
    let r = round(&db, &p);
    let rid = r["id"].as_str().unwrap();
    let before = get(&db, &p, ReviewKind::Round, rid);
    let input = json!({"draft":{"roundId":rid,"title":"不能新增的问题"}});
    let result = novel::save_review(
        &db,
        &p,
        "cli-novel",
        ReviewKind::Issue,
        serde_json::from_value(input.clone()).unwrap(),
        "review-issue-fail-create",
        &thread_tests::Fail,
    );
    assert!(result.unwrap_err().to_string().contains("模拟响应保存失败"));
    assert_eq!(get(&db, &p, ReviewKind::Round, rid), before);
    save(&db, &p, "review-issue", input, "review-issue-fail-create").unwrap();
    assert_eq!(get(&db, &p, ReviewKind::Round, rid)["revision"], 2);
}

#[test]
fn review_issue_same_version_concurrent_writes_have_one_winner() {
    let (db, p) = fixture("review-issue-race");
    let r = round(&db, &p);
    let rid = r["id"].as_str().unwrap().to_string();
    let i = issue(&db, &p, &rid, json!({}), "review-race-create");
    let iid = i["id"].as_str().unwrap().to_string();
    let db = std::sync::Arc::new(db);
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let mut workers = Vec::new();
    for n in 0..2 {
        let db = db.clone();
        let p = p.clone();
        let rid = rid.clone();
        let iid = iid.clone();
        let barrier = barrier.clone();
        workers.push(std::thread::spawn(move|| {
            barrier.wait();
            save(&db,&p,"review-issue",json!({"id":iid,"expectedRevision":1,"draft":{"roundId":rid,"title":format!("并发问题{n}")}}),&format!("review-race-{n}"))
        }));
    }
    let results = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|result| matches!(result, Err(AppError::Conflict(_))))
            .count(),
        1
    );
    assert_eq!(get(&db, &p, ReviewKind::Issue, &iid)["revision"], 2);
    assert_eq!(get(&db, &p, ReviewKind::Round, &rid)["revision"], 3);
}
