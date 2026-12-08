use std::fs;
use std::path::PathBuf;

use rusqlite::params;
use serde_json::json;

use super::*;
use crate::agent_access::{Principal, Source};
use crate::commands::novel_exports::{create_export_impl, NovelExportDetail};
use crate::commands::novel_revisions::{
    read_review_issue_in_conn, review_round_save_impl, NovelReviewIssue, NovelReviewRoundDraft,
};
use crate::commands::project_workspace::{
    novel_chapter_save_content_impl, novel_chapter_save_impl, novel_volume_save_impl,
    workspace_project_save_impl,
};

mod boundaries;
mod conversion;
mod deletion_preview;
mod history;
mod original;
mod snapshot_deletion;

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("taskdock-beta-read-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Fixture {
    db: Db,
    _dir: Scratch,
    project: String,
    first: String,
    second: String,
    volume: String,
    export: NovelExportDetail,
}

fn project(db: &Db, name: &str, kind: &str) -> String {
    workspace_project_save_impl(db, None, name.into(), kind.into(), None, None, None)
        .unwrap()
        .id
}

fn chapter(db: &Db, project: &str, volume: Option<&str>, title: &str, body: &str) -> String {
    let row = novel_chapter_save_impl(
        db,
        None,
        project.into(),
        volume.map(str::to_string),
        title.into(),
        Some(0),
    )
    .unwrap();
    novel_chapter_save_content_impl(db, &row.id, body.into()).unwrap();
    row.id
}

fn fixture() -> Fixture {
    let dir = Scratch::new();
    let db = Db::open(&dir.0.join("isolated.db")).unwrap();
    let project = project(&db, "试读验收作品", "novel");
    let volume = novel_volume_save_impl(&db, None, project.clone(), "第一卷".into(), Some(0))
        .unwrap()
        .id;
    let first = chapter(&db, &project, Some(&volume), "交付时首章", "原稿第一章");
    let second = chapter(&db, &project, None, "交付时次章", "原稿第二章");
    let export = create_export_impl(&db, &project, &Principal::local(Source::Ui)).unwrap();
    Fixture {
        db,
        _dir: dir,
        project,
        first,
        second,
        volume,
        export,
    }
}

fn round(f: &Fixture) -> BetaReadRound {
    round_create_impl(&f.db, &f.project, &f.export.record.id, "读者甲").unwrap()
}

fn feedback(f: &Fixture, round: &BetaReadRound, chapter: Option<&str>) -> BetaReadFeedback {
    feedback_create_impl(
        &f.db,
        &f.project,
        &round.id,
        chapter,
        "节奏反馈",
        "第一段转折太快。\n希望保留伏笔。",
    )
    .unwrap()
}

fn review(f: &Fixture, scope: &str, target: Option<&str>) -> String {
    let mut value = json!({"name":"外部试读审校","scopeKind":scope});
    if let Some(target) = target {
        value[if scope == "volume" {
            "scopeVolumeId"
        } else {
            "scopeChapterId"
        }] = json!(target);
    }
    let draft: NovelReviewRoundDraft = serde_json::from_value(value).unwrap();
    review_round_save_impl(&f.db, &f.project, None, draft)
        .unwrap()
        .id
}

fn issue(f: &Fixture, id: &str) -> NovelReviewIssue {
    f.db.with_read(|conn| read_review_issue_in_conn(conn, &f.project, id, true))
        .unwrap()
}

fn count(db: &Db, table: &str) -> i64 {
    db.with_read(|conn| {
        Ok(conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?)
    })
    .unwrap()
}

fn original_revision(f: &Fixture, chapter: &str) -> String {
    f.export
        .chapters
        .iter()
        .find(|c| c.chapter_id == chapter)
        .unwrap()
        .revision_id
        .clone()
}
