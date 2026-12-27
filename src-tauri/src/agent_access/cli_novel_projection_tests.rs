//! 三个增量投影保留查询范围、顺序、只读权限与多语句快照。
use super::*;
use crate::{
    agent_access::domains::novel,
    commands::{
        novel_story_planning as planning, novel_timeline_scene as timeline, project_workspace,
    },
};
fn read(db: &Db, p: &Principal, group: &str, action: &str, limit: u32) -> AppResult<Value> {
    execute_with_request(
        db,
        p,
        &Cli {
            json: true,
            limit,
            offset: 0,
            fields: vec![],
        },
        vec![
            "novel".into(),
            group.into(),
            action.into(),
            "--project-id".into(),
            "cli-novel".into(),
        ],
        "",
        &store::NoGuard,
    )
    .map(|r| r.data)
}
#[test]
fn projections_recent_queries_order_and_limit_without_loading_manuscripts_or_old_events() {
    let (db, p) = fixture("projection-recent");
    let first = scene_tests::chapter(&db, &p, "最新章节");
    let old = scene_tests::chapter(&db, &p, "旧章节");
    let event = timeline_tests::create(&db, &p, "最新事件", "projection-event");
    let old_event = timeline_tests::create(&db, &p, "旧事件", "projection-old-event");
    db.with_transaction(|c|{
        c.execute("UPDATE novel_chapters SET content=X'ff',updated_at=CASE WHEN id=?1 THEN '2099-02-02' ELSE '2099-01-01' END,sort_order=CASE WHEN id=?1 THEN 9999 ELSE 0 END WHERE project_id='cli-novel'",[&first])?;
        c.execute("UPDATE novel_timeline_events SET updated_at=CASE WHEN id=?1 THEN '2099-02-02' ELSE '2099-01-01' END WHERE project_id='cli-novel'",[event["id"].as_str().unwrap()])?;
        c.execute("UPDATE novel_timeline_events SET summary=X'ff' WHERE id=?1",[old_event["id"].as_str().unwrap()])?;Ok(())
    }).unwrap();
    assert!(project_workspace::novel_chapter_get_impl(&db, &old).is_err());
    assert!(timeline::timeline_snapshot_impl(&db, "cli-novel").is_err());
    let recent = read(&db, &p, "chapter", "recent", 1).unwrap();
    assert_eq!(recent["chapters"][0]["id"], first);
    assert_eq!(recent["truncated"], true);
    assert!(recent["chapters"][0].get("content").is_none());
    assert!(recent["chapters"][0]["revision"].as_i64().unwrap() > 0);
    assert_eq!(
        project_workspace::novel_chapter_recent_list_impl(&db, "cli-novel", Some(1))
            .unwrap()
            .chapters[0]
            .id,
        first
    );
    let events = read(&db, &p, "timeline", "recent", 1).unwrap();
    assert_eq!(events["events"].as_array().unwrap().len(), 1);
    assert_eq!(events["events"][0]["id"], event["id"]);
    assert_eq!(events["timelineRevision"], 2);
    assert_eq!(
        read(&db, &p, "chapter", "recent", u32::MAX).unwrap()["limit"],
        100
    );
    // CLI 省略 `--limit` 时取默认 50；下界夹紧在投影层验证。
    assert_eq!(novel::recent_timeline_events(&db, &p, "cli-novel", Some(0)).unwrap()["limit"], 1);
}
#[test]
fn projection_summary_reads_counts_and_brief_without_materializing_full_planning_rows() {
    let (db, p) = fixture("projection-summary");
    save(
        &db,
        &p,
        "brief",
        json!({"expectedRevision":0,"draft":{"title":"企划摘要","status":"draft"}}),
        "projection-brief",
    )
    .unwrap();
    let node = outline_tests::create(&db, &p, "节点", None, "projection-node");
    let plot = plotline_tests::create(&db, &p, "主线", "projection-plot");
    db.with_transaction(|c| {
        c.execute(
            "UPDATE novel_outline_nodes SET summary=X'ff' WHERE id=?1",
            [node["id"].as_str().unwrap()],
        )?;
        c.execute(
            "UPDATE novel_plotlines SET summary=X'ff' WHERE id=?1",
            [plot["id"].as_str().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(planning::story_planning_snapshot_impl(&db, "cli-novel").is_err());
    let result = read(&db, &p, "planning", "summary", 50).unwrap();
    assert_eq!(result["brief"]["title"], "企划摘要");
    assert_eq!(result["outlineNodes"], 1);
    assert_eq!(result["plotlines"], 1);
    for key in ["briefRevision", "outlineRevision", "plotlineRevision"] {
        assert_eq!(result[key], 1);
    }
    let native = planning::story_planning_summary_impl(&db, "cli-novel").unwrap();
    assert_eq!(native.outline_nodes, 1);
    assert_eq!(native.brief.unwrap().title, "企划摘要");
}
#[test]
fn projections_allow_readonly_and_archive_but_reject_missing_grants_and_never_record_operations() {
    let (db, p) = fixture("projection-policy");
    let mut ro = p.clone();
    ro.read_only = true;
    db.with_transaction(|c|{c.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('projection-private','私有','novel','active','t','t')",[])?;c.execute("UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",[])?;Ok(())}).unwrap();
    let cases = [
        ("chapter", "recent"),
        ("planning", "summary"),
        ("timeline", "recent"),
    ];
    for (group, action) in cases {
        assert!(read(&db, &ro, group, action, 1).is_ok());
    }
    assert!(novel::recent_chapters(&db, &p, "projection-private", None).is_err());
    assert!(novel::planning_summary(&db, &p, "projection-private").is_err());
    assert!(novel::recent_timeline_events(&db, &p, "projection-private", None).is_err());
    db.with_read(|c| {
        let count: i64 = c.query_row("SELECT COUNT(*) FROM agent_operations", [], |r| r.get(0))?;
        assert_eq!(count, 0);
        Ok(())
    })
    .unwrap();
    mcp_auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    for (group, action) in cases {
        assert!(read(&db, &p, group, action, 1).is_err());
    }
    let operations = crate::agent_access::domains::registry::all_operations();
    for id in [
        "novel.chapter.recent",
        "novel.story_planning.summary",
        "novel.timeline.recent",
    ] {
        let op = operations.iter().find(|op| op.id == id).unwrap();
        assert_eq!(op.access.as_str(), "read");
        assert_eq!(op.permission.as_str(), "projects.read");
        assert_eq!(
            op.interfaces.iter().map(|i| i.as_str()).collect::<Vec<_>>(),
            ["cli"]
        );
        assert!(!op.request_id_required && !op.revision_required);
    }
}
#[test]
fn projection_native_and_cli_summary_keep_counts_and_brief_in_one_file_database_snapshot() {
    let dir = std::env::temp_dir().join(format!(
        "taskdock-projection-snapshot-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("isolated.db");
    let db = Db::open(&path).unwrap();
    db.with_transaction(|c|{c.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('projection-snapshot','快照','novel','active','t','t')",[])?;Ok(())}).unwrap();
    planning::story_brief_save_impl(
        &db,
        "projection-snapshot",
        serde_json::from_value(json!({"title":"0","status":"draft"})).unwrap(),
    )
    .unwrap();
    let writer_db = Db::open(&path).unwrap();
    let writer = std::thread::spawn(move || {
        for n in 1..=30 {
            writer_db.with_transaction(|c|{c.execute("UPDATE novel_story_briefs SET title=?1 WHERE project_id='projection-snapshot'",[n.to_string()])?;c.execute("DELETE FROM novel_outline_nodes WHERE project_id='projection-snapshot'",[])?;for i in 0..n {c.execute("INSERT INTO novel_outline_nodes(id,project_id,node_kind,title,created_at,updated_at) VALUES(?1,'projection-snapshot','note','节点','t','t')",[format!("node-{i}")])?;}Ok(())}).unwrap();
            std::thread::yield_now();
        }
    });
    let local = Principal::local(Source::Cli);
    for _ in 0..80 {
        let native = planning::story_planning_summary_impl(&db, "projection-snapshot").unwrap();
        assert_eq!(
            native.brief.unwrap().title,
            native.outline_nodes.to_string()
        );
        let cli = novel::planning_summary(&db, &local, "projection-snapshot").unwrap();
        assert_eq!(
            cli["brief"]["title"].as_str().unwrap(),
            cli["outlineNodes"].to_string()
        );
    }
    writer.join().unwrap();
    drop(db);
    std::fs::remove_dir_all(&dir).unwrap();
}
