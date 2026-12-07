use super::*;
use crate::commands::{project_workspace as chapters, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput, UpdateNoteInput};

mod backup;
mod lifecycle;
mod save;
mod validation;

const BODY: &str = "序😀\r\n重复句\r重复句\n末";

fn create_project(db: &Db) -> String {
    chapters::workspace_project_save_impl(
        db,
        None,
        "本章调研测试".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn fixture() -> (Db, String, String, Note, String) {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db);
    let chapter = chapters::novel_chapter_save_impl(
        &db,
        None,
        project.clone(),
        None,
        "最初章名".into(),
        None,
    )
    .unwrap();
    chapters::novel_chapter_save_content_impl(&db, &chapter.id, BODY.into()).unwrap();
    let note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("原始资料".into()),
            content: Some("来源第一段\r\n来源第二段".into()),
            category_id: None,
        },
    )
    .unwrap();
    let link = workspace_resources::save_impl(&db, &project, "note", &note.id, "", "").unwrap();
    (db, project, chapter.id, note, link.id)
}

fn source(note: &Note, link: &str) -> ChapterResearchSourceDraft {
    ChapterResearchSourceDraft {
        link_id: link.into(),
        note_id: note.id.clone(),
        note_revision: note.revision,
        source_excerpts: vec!["来源第一段\n来源第二段".into()],
        applied_text: "我的说明没有写入正文\n仍作为调研保留".into(),
    }
}

fn selected_anchor() -> ChapterResearchAnchor {
    ChapterResearchAnchor {
        start: 8,
        end: 11,
        text: "重复句".into(),
    }
}

fn record(db: &Db, project: &str, chapter: &str, note: &Note, link: &str) -> ChapterResearchRecord {
    save_chapter_research_impl(
        db,
        project,
        chapter,
        &chapters::content_sha256(BODY),
        source(note, link),
        Some(selected_anchor()),
    )
    .unwrap()
}

fn history(db: &Db, project: &str, chapter: Option<&str>) -> Vec<ChapterResearchRecord> {
    chapter_research_list_impl(db, project, chapter, 200, 0)
        .unwrap()
        .items
}

fn chapter_revision(db: &Db, chapter: &str) -> i64 {
    db.with_read(|conn| {
        let current = chapters::read_chapter(conn, chapter)?;
        Ok(
            crate::agent_access::domains::revision::read_revision_snapshot(
                conn,
                "novel.chapter",
                chapter,
                &current.summary.updated_at,
            )?
            .revision,
        )
    })
    .unwrap()
}
