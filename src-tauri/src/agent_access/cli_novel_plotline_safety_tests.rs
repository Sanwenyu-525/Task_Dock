//! 剧情线响应失败回滚、并发、权限与 UI 快照一致性。
use super::plotline_tests::{create, input, revision};
use super::*;
use crate::{agent_access::domains::novel, commands::novel_story_planning as business};

#[test]
fn plotline_save_reorder_delete_response_failures_roll_back_business_and_version() {
    let (db, p) = fixture("plotline-rollback");
    assert!(novel::save_plotline(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input("不能新增", 0)).unwrap(),
        "plotline-fail-create",
        &thread_tests::Fail
    )
    .is_err());
    assert_eq!(revision(&db), 0);
    let a = create(&db, &p, "A", "plotline-fail-create");
    let b = create(&db, &p, "B", "plotline-rollback-b");
    let before = json!(business::story_planning_snapshot_impl(&db, "cli-novel").unwrap());
    let mut patch = input("不能覆盖", 2);
    patch["id"] = a["id"].clone();
    assert!(novel::save_plotline(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(patch).unwrap(),
        "plotline-fail-update",
        &thread_tests::Fail
    )
    .is_err());
    assert!(novel::reorder_plotlines(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(json!({"expectedRevision":2,"orderedIds":[b["id"],a["id"]]}))
            .unwrap(),
        "plotline-fail-order",
        &thread_tests::Fail
    )
    .is_err());
    let d = plotline_tests::deletion(&db, &p, a["id"].as_str().unwrap());
    assert!(novel::delete_plotline(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(d).unwrap(),
        "plotline-fail-delete",
        &thread_tests::Fail
    )
    .is_err());
    assert_eq!(
        json!(business::story_planning_snapshot_impl(&db, "cli-novel").unwrap()),
        before
    );
}
#[test]
fn plotline_same_aggregate_version_allows_only_one_concurrent_write() {
    let (db, p) = fixture("plotline-race");
    create(&db, &p, "基线", "plotline-race-initial");
    let db = std::sync::Arc::new(db);
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let workers = (0..2)
        .map(|n| {
            let db = db.clone();
            let p = p.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                save(
                    &db,
                    &p,
                    "plotline",
                    input(&format!("并发新增{n}"), 1),
                    &format!("plotline-race-{n}"),
                )
            })
        })
        .collect::<Vec<_>>();
    let results = workers
        .into_iter()
        .map(|w| w.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| matches!(r, Err(AppError::Conflict(_))))
            .count(),
        1
    );
    assert_eq!(revision(&db), 2);
}
#[test]
fn plotline_private_project_archive_and_revoked_replay_remain_protected() {
    let (db, p) = fixture("plotline-policy");
    let a = create(&db, &p, "主线", "plotline-policy-create");
    let id = a["id"].as_str().unwrap();
    db.with_transaction(|conn|{
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES ('private-plot','私有','novel','active','t','t')",[])?;
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",[])?;
        Ok(())
    }).unwrap();
    assert!(novel::get_plotline(&db, &p, "private-plot", id).is_err());
    assert!(novel::preview_plotline_deletion(&db, &p, "private-plot", id).is_err());
    assert!(novel::get_plotline(&db, &p, "cli-novel", id).is_ok());
    assert!(save(
        &db,
        &p,
        "plotline",
        input("归档禁写", 1),
        "plotline-archive"
    )
    .is_err());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    mcp_auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    assert!(novel::get_plotline(&db, &p, "cli-novel", id).is_err());
    assert!(save(
        &db,
        &p,
        "plotline",
        input("主线", 0),
        "plotline-policy-create"
    )
    .is_err());
}
#[test]
fn planning_ui_snapshot_keeps_brief_and_revision_in_one_sqlite_read_transaction() {
    let dir = std::env::temp_dir().join(format!(
        "taskdock-planning-snapshot-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db = std::sync::Arc::new(Db::open(&dir.join("isolated.db")).unwrap());
    db.with_transaction(|conn|{conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES ('snapshot-project','快照','novel','active','t','t')",[])?;Ok(())}).unwrap();
    let draft =
        |n| serde_json::from_value(json!({"title":format!("{n}"),"status":"draft"})).unwrap();
    business::story_brief_save_impl(&db, "snapshot-project", draft(1)).unwrap();
    let writer_db = db.clone();
    let writer = std::thread::spawn(move || {
        for n in 2..=60 {
            business::story_brief_save_impl(
                &writer_db,
                "snapshot-project",
                serde_json::from_value(json!({"title":format!("{n}"),"status":"draft"})).unwrap(),
            )
            .unwrap();
            std::thread::yield_now();
        }
    });
    for _ in 0..120 {
        let snapshot = business::story_planning_snapshot_impl(&db, "snapshot-project").unwrap();
        assert_eq!(
            snapshot.brief.unwrap().title,
            snapshot.brief_revision.to_string()
        );
    }
    writer.join().unwrap();
    drop(db);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn planning_read_preview_does_not_delete_or_advance_versions() {
    let (db, p) = fixture("plotline-read-only-preview");
    let a = create(&db, &p, "只读预览", "plotline-preview-read");
    let id = a["id"].as_str().unwrap();
    let snapshot = business::story_planning_read_impl(&db, "cli-novel", None).unwrap();
    let preview = business::story_planning_read_impl(&db, "cli-novel", Some(id)).unwrap();
    assert_eq!(preview["target"]["id"], id);
    assert!(preview["previewHash"].as_str().is_some());
    assert_eq!(
        business::story_planning_read_impl(&db, "cli-novel", None).unwrap(),
        snapshot
    );
    assert_eq!(revision(&db), 1);
    assert!(novel::get_plotline(&db, &p, "cli-novel", id).is_ok());
}
