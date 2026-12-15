//! 构建 → 功能验收反向索引：只按已保存的制品快照反查，不重算范围与证据。

use super::setup;
use task_dock_lib::collab::util::sha256_bytes;
use task_dock_lib::development_lifecycle::build_reviews;
use task_dock_lib::error::AppError;

const CRITERIA: &str = "打开预览";

fn saved_json(build_id: &str, dev_project_id: &str, verdict: &str, run: &str) -> String {
    serde_json::json!([{
        "criterion": "打开预览", "verdict": "pass", "evidenceKind": "artifact_test",
        "evidenceId": run, "note": "", "assertionName": "smoke launch", "assertionStatus": "passed",
        "artifact": {
            "buildLinkId": "d1", "runId": run, "digest": "a".repeat(64),
            "repoName": "main", "devProjectId": dev_project_id, "buildId": build_id,
            "artifactName": "app.exe", "artifactSha256": "b".repeat(64), "bytes": 6,
            "commit": "c".repeat(40), "reportSha256": "d".repeat(64),
            "sourceName": "smoke", "reportFile": "report.json",
            "observedAt": "2026-12-05", "verdict": verdict
        }
    }])
    .to_string()
}

/// 夹具里的 f1 默认没有验收标准；这里补上，便于核对标准哈希变化。
fn with_criteria(db: &task_dock_lib::db::Db) {
    db.with_transaction(|c| {
        c.execute_batch("UPDATE planning_features SET acceptance_criteria='打开预览' WHERE id='f1'")?;
        Ok(())
    })
    .unwrap();
}

/// 直接落一行已保存的验收记录：本查询只读 `results_json` 的 `$[0].artifact`。
fn insert_review(
    db: &task_dock_lib::db::Db,
    id: &str,
    feature: &str,
    at: &str,
    criteria: &str,
    results: String,
) {
    db.with_transaction(|c| {
        c.execute(
            "INSERT INTO development_feature_reviews(id,workspace_project_id,feature_id,feature_revision,
               criteria_version,scope_version,code_snapshot,observed_head,results_json,actor,created_at)
             VALUES (?1,'a',?2,1,?3,'scope','snapshot',NULL,?4,'human',?5)",
            rusqlite::params![id, feature, sha256_bytes(criteria.as_bytes()), results, at],
        )?;
        Ok(())
    })
    .unwrap();
}

#[test]
fn matches_only_the_same_repository_and_build_number() {
    let db = setup();
    with_criteria(&db);
    insert_review(&db, "r1", "f1", "2026-12-10T00:00:00Z", CRITERIA, saved_json("b1", "main", "pass", "run-1"));
    insert_review(&db, "other-build", "f1", "2026-12-11T00:00:00Z", CRITERIA, saved_json("b2", "main", "pass", "run-2"));
    insert_review(&db, "other-repo", "f1", "2026-12-12T00:00:00Z", CRITERIA, saved_json("b1", "second", "pass", "run-3"));

    let page = build_reviews::read(&db, "a", "main", "b1").unwrap();
    assert_eq!(page.reviews.len(), 1);
    let row = &page.reviews[0];
    assert_eq!(row.r#ref.id, "f1");
    assert_eq!(row.r#ref.kind, "feature");
    assert_eq!(row.r#ref.planning_project_id.as_deref(), Some("current"));
    assert_eq!(row.title, "预览功能");
    assert_eq!(row.review_id, "r1");
    assert_eq!(row.verdict, "pass");
    assert_eq!(row.artifact_name, "app.exe");
    assert_eq!(row.run_id, "run-1");
    assert_eq!(row.build_link_id, "d1");
    assert_eq!(row.review_count, 1);
    assert!(row.revision_matches);
    assert!(row.criteria_matches);
    assert!(!page.truncated);
    assert!(!page.unreadable);

    // 同号构建在不同仓库、以及未登记的构建编号都不能互相顶替。
    assert_eq!(build_reviews::read(&db, "a", "second", "b1").unwrap().reviews.len(), 1);
    assert!(build_reviews::read(&db, "a", "main", "b9").unwrap().reviews.is_empty());
}

#[test]
fn keeps_the_latest_review_per_feature_and_counts_repeats() {
    let db = setup();
    with_criteria(&db);
    insert_review(&db, "early", "f1", "2026-12-10T00:00:00Z", CRITERIA, saved_json("b1", "main", "fail", "run-early"));
    insert_review(&db, "late", "f1", "2026-12-12T00:00:00Z", CRITERIA, saved_json("b1", "main", "pass", "run-late"));

    let page = build_reviews::read(&db, "a", "main", "b1").unwrap();
    assert_eq!(page.reviews.len(), 1);
    assert_eq!(page.reviews[0].review_id, "late");
    assert_eq!(page.reviews[0].verdict, "pass");
    assert_eq!(page.reviews[0].review_count, 2);
}

#[test]
fn reports_changed_revision_and_criteria_without_rechecking_evidence() {
    let db = setup();
    with_criteria(&db);
    insert_review(&db, "r1", "f1", "2026-12-10T00:00:00Z", CRITERIA, saved_json("b1", "main", "pass", "run-1"));
    db.with_transaction(|c| {
        c.execute_batch(
            "UPDATE planning_features SET revision=revision+1, acceptance_criteria='打开预览
显示下一页' WHERE id='f1'",
        )?;
        Ok(())
    })
    .unwrap();
    let page = build_reviews::read(&db, "a", "main", "b1").unwrap();
    let row = &page.reviews[0];
    assert!(!row.revision_matches);
    assert!(!row.criteria_matches);
    // 记录里保留的是记录时点的值，不被当前功能覆盖。
    assert_eq!(row.feature_revision, 1);
    assert_eq!(row.current_revision, 2);
}

#[test]
fn caps_one_page_and_flags_truncation() {
    let db = setup();
    with_criteria(&db);
    db.with_transaction(|c| {
        c.execute_batch(
            "WITH RECURSIVE n(v) AS (SELECT 2 UNION ALL SELECT v+1 FROM n WHERE v<21)
             INSERT INTO planning_features(id,project_id,title,acceptance_criteria,created_at,updated_at)
             SELECT 'fx'||v,'current','功能 '||v,'打开预览','2026-12-05','2026-12-05' FROM n",
        )?;
        Ok(())
    })
    .unwrap();
    for v in 1..=21 {
        let feature = if v == 1 { "f1".to_string() } else { format!("fx{v}") };
        insert_review(
            &db,
            &format!("r{v}"),
            &feature,
            &format!("2026-12-{:02}T00:00:00Z", v.min(28)),
            CRITERIA,
            saved_json("b1", "main", "pass", &format!("run-{v}")),
        );
    }
    let page = build_reviews::read(&db, "a", "main", "b1").unwrap();
    assert_eq!(page.reviews.len(), 20);
    assert!(page.truncated);
}

#[test]
fn rejects_unsafe_build_numbers_missing_repository_and_non_development_projects() {
    let db = setup();
    for build in ["", "../escape", "a/b", &"x".repeat(201)] {
        assert!(
            matches!(build_reviews::read(&db, "a", "main", build), Err(AppError::Validation(_))),
            "{build}"
        );
    }
    assert!(matches!(
        build_reviews::read(&db, "a", "   ", "b1"),
        Err(AppError::Validation(_))
    ));
    // 普通项目没有这套验收记录：门禁按校验错误拒绝。
    db.with_transaction(|c| {
        c.execute_batch(
            "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
             VALUES ('general','普通项目','general','active','2026-12-05','2026-12-05')",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        build_reviews::read(&db, "general", "main", "b1"),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        build_reviews::read(&db, "missing", "main", "b1"),
        Err(AppError::NotFound(_))
    ));
}