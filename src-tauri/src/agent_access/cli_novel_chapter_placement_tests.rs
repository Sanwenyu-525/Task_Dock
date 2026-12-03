//! 章节移卷使原范围失配可见，不修改作者状态、证据或历史。
use super::timeline_tests::command_guard;
use super::*;
use crate::{
    agent_access::domains::novel::{self, ReviewKind as Kind},
    commands::{novel_revisions, project_workspace},
};
struct FailCompletion;
impl store::WriteGuard for FailCompletion {
    fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
        Ok(())
    }
    fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
        Err(AppError::Conflict("模拟章节事务收尾失败".into()))
    }
}
fn setup(suffix: &str) -> (Db, Principal, Value, Value, Value, Value, Vec<Value>) {
    let (db, p) = fixture(suffix);
    let a = save(&db, &p, "volume", json!({"title":"卷A"}), "placement-va")
        .unwrap()
        .data;
    let b = save(&db, &p, "volume", json!({"title":"卷B"}), "placement-vb")
        .unwrap()
        .data;
    let ch = save(
        &db,
        &p,
        "chapter",
        json!({"title":"章节","volumeId":a["id"]}),
        "placement-ch",
    )
    .unwrap()
    .data;
    let round = save(
        &db,
        &p,
        "review-round",
        json!({"draft":{"name":"卷A审校","scopeKind":"volume","scopeVolumeId":a["id"]}}),
        "placement-round",
    )
    .unwrap()
    .data;
    let scene = scene_tests::create(&db, &p, ch["id"].as_str().unwrap(), "场景");
    let mut issues = Vec::new();
    for i in 0..2 {
        let extra = if i == 0 {
            json!({"chapterId":ch["id"]})
        } else {
            json!({"chapterId":ch["id"],"sceneId":scene["id"]})
        };
        issues.push(review_tests::issue(
            &db,
            &p,
            round["id"].as_str().unwrap(),
            extra,
            &format!("placement-issue-{i}"),
        ));
    }
    (db, p, a, b, ch, round, issues)
}
#[test]
fn chapter_volume_move_marks_old_issues_stale_and_advances_parent_once_without_history_changes() {
    let (db, p, a, b, ch, round, issues) = setup("placement-scope");
    let cid = ch["id"].as_str().unwrap();
    let rid = round["id"].as_str().unwrap();
    let history_before = json!(
        novel_revisions::review_snapshot_impl(&db, "cli-novel")
            .unwrap()
            .history
    );
    assert!(!history_before.as_array().unwrap().is_empty());
    let rb = review_tests::get(&db, &p, Kind::Round, rid)["revision"]
        .as_i64()
        .unwrap();
    let input = json!({"id":cid,"expectedRevision":ch["revision"],"volumeId":b["id"]});
    save(&db, &p, "chapter", input.clone(), "placement-move").unwrap();
    save(&db, &p, "chapter", input, "placement-move").unwrap();
    let current = review_tests::get(&db, &p, Kind::Round, rid);
    assert_eq!(current["revision"], rb + 1);
    assert_eq!(current["scopeVolumeId"], a["id"]);
    assert_eq!(current["scopeValid"], true);
    for issue in &issues {
        let id = issue["id"].as_str().unwrap();
        let after = review_tests::get(&db, &p, Kind::Issue, id);
        assert_eq!(after["revision"], 2);
        assert_eq!(after["locationState"], "stale");
        for field in [
            "chapterId",
            "sceneId",
            "roundId",
            "status",
            "evidence",
            "history",
        ] {
            assert_eq!(after[field], issue[field], "历史{field}");
        }
        assert!(matches!(
            save(
                &db,
                &p,
                "review-issue",
                json!({"id":id,"expectedRevision":1,"draft":{"roundId":rid,"title":"旧草稿"}}),
                &format!("placement-stale-{id}")
            ),
            Err(AppError::Conflict(_))
        ));
    }
    let snapshot = novel_revisions::review_snapshot_impl(&db, "cli-novel").unwrap();
    assert_eq!(json!(snapshot.history), history_before);
    assert!(snapshot.issues.iter().all(|i| i.location_state == "stale"));
    save(
        &db,
        &p,
        "chapter",
        json!({"id":cid,"expectedRevision":2,"volumeId":a["id"]}),
        "placement-return",
    )
    .unwrap();
    for issue in issues {
        let after = review_tests::get(&db, &p, Kind::Issue, issue["id"].as_str().unwrap());
        assert_eq!(after["locationState"], "chapter");
        assert_eq!(after["revision"], 3);
    }
    assert_eq!(
        review_tests::get(&db, &p, Kind::Round, rid)["revision"],
        rb + 2
    );
    assert_eq!(
        json!(
            novel_revisions::review_snapshot_impl(&db, "cli-novel")
                .unwrap()
                .history
        ),
        history_before
    );
}
#[test]
fn chapter_volume_move_failure_rolls_back_scope_versions_and_native_unfile_uses_same_core() {
    let (db, p, _, b, ch, round, issues) = setup("placement-rollback");
    let cid = ch["id"].as_str().unwrap();
    let rid = round["id"].as_str().unwrap();
    let before = novel::get_review(&db, &p, "cli-novel", Kind::Round, rid).unwrap();
    let ib = review_tests::get(&db, &p, Kind::Issue, issues[0]["id"].as_str().unwrap());
    assert!(command_guard(
        &db,
        &p,
        "chapter",
        "save",
        json!({"id":cid,"expectedRevision":1,"volumeId":b["id"]}),
        "placement-fail",
        &FailCompletion
    )
    .is_err());
    assert_eq!(review_tests::get(&db, &p, Kind::Round, rid), before);
    assert_eq!(
        review_tests::get(&db, &p, Kind::Issue, issues[0]["id"].as_str().unwrap()),
        ib
    );
    assert_eq!(
        db.with_read(
            |conn| Ok(
                project_workspace::read_chapter_summary_in_project(conn, "cli-novel", cid)?
                    .volume_id
            )
        )
        .unwrap(),
        ch["volumeId"].as_str().map(str::to_string)
    );
    project_workspace::novel_chapter_save_impl(
        &db,
        Some(cid.into()),
        "cli-novel".into(),
        None,
        "未分卷章节".into(),
        None,
    )
    .unwrap();
    assert_eq!(
        review_tests::get(&db, &p, Kind::Round, rid)["revision"],
        before["revision"].as_i64().unwrap() + 1
    );
    assert_eq!(
        review_tests::get(&db, &p, Kind::Issue, issues[0]["id"].as_str().unwrap())["locationState"],
        "stale"
    );
}
#[test]
fn chapter_rename_keeps_review_context_versions_and_scope_free_issue_stays_unlocated() {
    let (db, p, a, _, ch, round, issues) = setup("placement-rename");
    let cid = ch["id"].as_str().unwrap();
    let rid = round["id"].as_str().unwrap();
    let unlocated = review_tests::issue(&db, &p, rid, json!({}), "placement-freeform");
    let before = review_tests::get(&db, &p, Kind::Round, rid)["revision"].clone();
    save(
        &db,
        &p,
        "chapter",
        json!({"id":cid,"expectedRevision":1,"title":"改名","volumeId":a["id"]}),
        "placement-rename",
    )
    .unwrap();
    assert_eq!(
        review_tests::get(&db, &p, Kind::Round, rid)["revision"],
        before
    );
    assert_eq!(
        review_tests::get(&db, &p, Kind::Issue, issues[0]["id"].as_str().unwrap())["revision"],
        1
    );
    assert_eq!(
        review_tests::get(&db, &p, Kind::Issue, unlocated["id"].as_str().unwrap())["locationState"],
        "none"
    );
}
