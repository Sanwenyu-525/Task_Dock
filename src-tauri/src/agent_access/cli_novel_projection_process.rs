//! 独立进程发现与调用三个增量只读投影，撤权后均拒绝读取。
use super::*;
fn args(group: &str, action: &str, project: &str) -> Vec<String> {
    vec![
        "novel".into(),
        group.into(),
        action.into(),
        "--project-id".into(),
        project.into(),
        "--limit".into(),
        "1".into(),
    ]
}
pub(super) fn verify_projections(db: &Db, invoke: &impl Fn(Vec<String>, i32) -> Value) {
    let chapter = invoke(
        vec![
            "novel".into(),
            "chapter".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            json!({"title":"投影最新章","sortOrder":9999}).to_string(),
            "--request-id".into(),
            "projection-process-chapter".into(),
        ],
        0,
    )["data"]
        .clone();
    let timeline_revision = db
        .with_read(|conn| {
            crate::commands::novel_timeline_scene::timeline_revision_in_conn(conn, "cli-novel")
        })
        .unwrap();
    let event = invoke(
        vec![
            "novel".into(),
            "timeline-event".into(),
            "save".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            timeline_tests::input("投影最新事件", timeline_revision).to_string(),
            "--request-id".into(),
            "projection-process-event".into(),
        ],
        0,
    )["data"]
        .clone();
    db.with_transaction(|c| {
        c.execute(
            "UPDATE novel_chapters SET updated_at='2099-01-01' WHERE id=?1",
            [chapter["id"].as_str().unwrap()],
        )?;
        c.execute(
            "UPDATE novel_timeline_events SET updated_at='2099-01-01' WHERE id=?1",
            [event["id"].as_str().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    let recent = invoke(args("chapter", "recent", "cli-novel"), 0)["data"].clone();
    assert_eq!(recent["chapters"].as_array().unwrap().len(), 1);
    assert_eq!(recent["chapters"][0]["id"], chapter["id"]);
    assert_eq!(recent["limit"], 1);
    assert_eq!(recent["truncated"], true);
    assert!(recent["chapters"][0].get("content").is_none());
    let events = invoke(args("timeline", "recent", "cli-novel"), 0)["data"].clone();
    assert_eq!(events["events"].as_array().unwrap().len(), 1);
    assert_eq!(events["events"][0]["id"], event["id"]);
    let summary = invoke(args("planning", "summary", "cli-novel"), 0)["data"].clone();
    db.with_read(|c| {
        let count: i64 = c.query_row(
            "SELECT COUNT(*) FROM novel_outline_nodes WHERE project_id='cli-novel'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(summary["outlineNodes"], count);
        Ok(())
    })
    .unwrap();
    assert!(summary["briefRevision"].is_i64());
    for (group, action) in [
        ("chapter", "recent"),
        ("planning", "summary"),
        ("timeline", "recent"),
    ] {
        invoke(args(group, action, "other-novel"), 6);
    }
    let ops = invoke(vec!["domain".into(), "ops".into()], 0)["data"]
        .as_array()
        .unwrap()
        .clone();
    for id in [
        "novel.chapter.recent",
        "novel.story_planning.summary",
        "novel.timeline.recent",
    ] {
        let op = ops.iter().find(|op| op["id"] == id).unwrap();
        assert_eq!(op["access"], "read");
        assert_eq!(op["interfaces"], json!(["cli"]));
        assert_eq!(op["permission"], "projects.read");
    }
}
pub(super) fn verify_revoked(invoke: &impl Fn(Vec<String>, i32) -> Value) {
    for (group, action) in [
        ("chapter", "recent"),
        ("planning", "summary"),
        ("timeline", "recent"),
    ] {
        invoke(args(group, action, "cli-novel"), 6);
    }
}
