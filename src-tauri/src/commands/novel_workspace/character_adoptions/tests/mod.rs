use super::*;
use crate::commands::{project_workspace, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput, UpdateNoteInput};

mod backup;
mod lifecycle;
mod save;
mod validation;

fn create_project(db: &Db) -> String {
    project_workspace::workspace_project_save_impl(
        db,
        None,
        "人物来源测试".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn fixture() -> (Db, String, Note, String) {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db);
    let note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("原始调研".into()),
            content: Some("第一段\r\n原文\r第三段\n  保留空白  ".into()),
            category_id: None,
        },
    )
    .unwrap();
    let link = workspace_resources::save_impl(&db, &project, "note", &note.id, "", "").unwrap();
    (db, project, note, link.id)
}

fn draft() -> CharacterResearchDraft {
    CharacterResearchDraft {
        name: "  林雷  ".into(),
        aliases: String::new(),
        intro: "第一段\r\n作者判断".into(),
        appearance: "外貌\t性格".into(),
        background: "成长\r经历".into(),
        motivation: "目标\n动机".into(),
        faction: "身份\n组织".into(),
        faction_binding: None,
        status: "unknown".into(),
        notes: "作者补充\n原文".into(),
        tags: vec!["主角".into()],
    }
}

fn adoption(note: &Note, link: &str) -> CharacterAdoptionDraft {
    CharacterAdoptionDraft {
        link_id: link.into(),
        note_id: note.id.clone(),
        note_revision: note.revision,
        field: "intro".into(),
        source_excerpts: vec!["第一段\n原文".into(), "第三段".into()],
        applied_text: "作者判断".into(),
    }
}

fn history(db: &Db, project: &str, character: Option<&str>) -> Vec<CharacterAdoption> {
    character_adoptions_list_impl(db, project, character, 200, 0)
        .unwrap()
        .items
}

fn create(db: &Db, project: &str, note: &Note, link: &str) -> NovelCharacter {
    save_character_with_adoptions_impl(db, project, None, 0, draft(), vec![adoption(note, link)])
        .unwrap()
}

fn update(db: &Db, row: &NovelCharacter, note: &Note, link: &str) -> NovelCharacter {
    save_character_with_adoptions_impl(
        db,
        &row.project_id,
        Some(row.id.clone()),
        row.revision,
        draft(),
        vec![adoption(note, link)],
    )
    .unwrap()
}
