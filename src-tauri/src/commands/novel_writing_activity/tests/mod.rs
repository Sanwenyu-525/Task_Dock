use super::*;
use crate::commands::project_workspace as chapters;
use chrono::{DateTime, Utc};

mod backup;
mod calendar;
mod lifecycle;
mod saves;

fn fixture() -> (Db, String, String) {
    let db = Db::open_in_memory().unwrap();
    let project = chapters::workspace_project_save_impl(
        &db,
        None,
        "写作活动测试".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let chapter =
        chapters::novel_chapter_save_impl(&db, None, project.clone(), None, "第一章".into(), None)
            .unwrap()
            .id;
    (db, project, chapter)
}

fn snapshot(db: &Db, project: &str) -> WritingActivitySnapshot {
    db.with_read(|conn| get_in_conn(conn, project, None))
        .unwrap()
}

fn event_count(db: &Db, project: &str) -> u64 {
    db.with_read(|conn| Ok(clear_preview_in_conn(conn, project, None)?.count))
        .unwrap()
}

fn configure(db: &Db, project: &str, enabled: bool, timezone: &str) {
    db.with_transaction(|conn| settings_save_in_conn(conn, project, enabled, timezone))
        .unwrap();
}

fn instant(value: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(value)
        .unwrap()
        .with_timezone(&Utc)
}

fn record_at(db: &Db, project: &str, chapter: &str, at: &str, before: i64, after: i64) {
    db.with_transaction(|conn| {
        record_desktop_save_in_conn(conn, project, chapter, before, after, at)
    })
    .unwrap();
}
