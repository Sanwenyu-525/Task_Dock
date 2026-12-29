use super::*;
use crate::commands::{project_workspace, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput, UpdateNoteInput};

fn project(db: &Db, kind: &str) -> String {
    project_workspace::workspace_project_save_impl(
        db,
        None,
        "采纳测试项目".into(),
        kind.into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn fixture() -> (Db, String, Note, String) {
    let db = Db::open_in_memory().unwrap();
    let project = project(&db, "novel");
    let note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("调研原题".into()),
            content: Some("第一段\r\n原文\r第三段\n  保留空白  ".into()),
            category_id: None,
        },
    )
    .unwrap();
    let link = workspace_resources::save_impl(&db, &project, "note", &note.id, "", "").unwrap();
    (db, project, note, link.id)
}

fn draft() -> NovelStoryBriefDraft {
    NovelStoryBriefDraft {
        title: "  新小说  ".into(),
        genre: Vec::new(),
        audience: "青少年".into(),
        premise: "作者自己的结论".into(),
        logline: String::new(),
        theme: String::new(),
        synopsis: "梗概采用第一段，包含作者判断".into(),
        tone: String::new(),
        pov_strategy: String::new(),
        tense: String::new(),
        planned_deadline: None,
        constraints: Vec::new(),
        status: "draft".into(),
    }
}

fn adoption(note: &Note, link: &str) -> BriefAdoptionDraft {
    BriefAdoptionDraft {
        link_id: link.into(),
        note_id: note.id.clone(),
        note_revision: note.revision,
        field: "synopsis".into(),
        source_excerpts: vec!["第一段\n原文".into(), "第三段".into()],
        applied_text: "作者判断".into(),
    }
}

fn history(db: &Db, project: &str) -> Vec<BriefAdoption> {
    db.with_read(|conn| list_brief_adoptions_in_conn(conn, project, 201, 0))
        .unwrap()
}

fn revision(db: &Db, project: &str) -> i64 {
    db.with_read(|conn| story_brief_revision_in_conn(conn, project))
        .unwrap()
}

#[test]
fn adoptions_save_normalized_brief_multiple_excerpts_and_author_conclusion() {
    let (db, project, note, link) = fixture();
    let mut conclusion = adoption(&note, &link);
    conclusion.field = "premise".into();
    conclusion.source_excerpts.clear();
    conclusion.applied_text = "作者自己的结论".into();
    let mut current = draft();
    current.premise = "原有卖点\r作者自己的结论".into();
    current.synopsis = "原有梗概\r\n\r\n梗概采用第一段，包含作者判断".into();
    let saved = save_brief_with_adoptions_impl(
        &db,
        &project,
        current,
        0,
        vec![adoption(&note, &link), conclusion],
    )
    .unwrap();
    assert_eq!(saved.title, "新小说");
    assert_eq!(saved.premise, "原有卖点\n作者自己的结论");
    assert_eq!(saved.synopsis, "原有梗概\n\n梗概采用第一段，包含作者判断");
    let rows = history(&db, &project);
    assert_eq!(rows.len(), 2);
    assert!(rows
        .iter()
        .all(|row| row.brief_revision == 1 && row.source_available));
    let excerpt = rows.iter().find(|row| row.field == "synopsis").unwrap();
    assert_eq!(excerpt.source_excerpts, ["第一段\n原文", "第三段"]);
    assert_eq!(excerpt.note_title, "调研原题");
    assert_eq!(excerpt.note_revision, 1);
    let json = serde_json::to_value(excerpt).unwrap();
    assert_eq!(json["appliedText"], "作者判断");
    assert!(json.get("sourceExcerpts").is_some());
    assert!(json.get("sourceAvailable").is_some());
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
    assert!(save_brief_with_adoptions_impl(&db, &project, draft(), 1, Vec::new()).is_err());
    assert_eq!(revision(&db, &project), 1);
    story_brief_save_checked_impl(&db, &project, draft(), Some(1)).unwrap();
    assert_eq!(revision(&db, &project), 2);
    assert_eq!(history(&db, &project).len(), 2);
}

#[test]
fn brief_single_line_fields_and_other_control_characters_stay_restricted() {
    let (db, project, note, link) = fixture();
    let mut current = draft();
    current.premise = "作者自己的\0结论".into();
    assert!(save_brief_with_adoptions_impl(
        &db,
        &project,
        current,
        0,
        vec![adoption(&note, &link)]
    )
    .is_err());
    let mut current = draft();
    current.audience = "青少年\n成年人".into();
    assert!(story_brief_save_checked_impl(&db, &project, current, Some(0)).is_err());
    assert_eq!(revision(&db, &project), 0);
    assert!(history(&db, &project).is_empty());
}

#[test]
fn bad_later_adoption_rolls_back_brief_revision_and_earlier_history() {
    let (db, project, note, link) = fixture();
    let mut invalid = adoption(&note, &link);
    invalid.source_excerpts = vec!["并不存在的选区".into()];
    assert!(save_brief_with_adoptions_impl(
        &db,
        &project,
        draft(),
        0,
        vec![adoption(&note, &link), invalid]
    )
    .is_err());
    assert_eq!(revision(&db, &project), 0);
    assert!(history(&db, &project).is_empty());
    db.with_read(|conn| {
        assert!(read_brief(conn, &project)?.is_none());
        Ok(())
    })
    .unwrap();
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}

#[test]
fn stale_source_or_brief_revision_cannot_record_adoption() {
    let (db, project, note, link) = fixture();
    save_brief_with_adoptions_impl(&db, &project, draft(), 0, vec![adoption(&note, &link)])
        .unwrap();
    assert!(matches!(
        save_brief_with_adoptions_impl(&db, &project, draft(), 0, vec![adoption(&note, &link)]),
        Err(AppError::Conflict(_))
    ));
    let changed = notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: "修改后的调研标题".into(),
            content: note.content.clone(),
            expected_revision: Some(1),
            force: false,
        },
    )
    .unwrap();
    assert!(matches!(
        save_brief_with_adoptions_impl(&db, &project, draft(), 1, vec![adoption(&note, &link)]),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(revision(&db, &project), 1);
    let rows = history(&db, &project);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].note_title, note.title);
    assert_eq!(rows[0].note_revision, 1);
    assert!(rows[0].source_available);
    db.with_read(|conn| {
        assert_eq!(
            read_brief_adoption_note_in_conn(conn, &project, &rows[0].id)?,
            changed
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn exact_project_link_note_and_target_field_are_required() {
    let (db, project_id, note, link) = fixture();
    let other_project = project(&db, "novel");
    let other_note = notes::create(&db, CreateNoteInput::default()).unwrap();
    let other_link =
        workspace_resources::save_impl(&db, &other_project, "note", &note.id, "", "").unwrap();
    let mut wrong_project = adoption(&note, &link);
    wrong_project.link_id = other_link.id;
    let mut wrong_note = adoption(&note, &link);
    wrong_note.note_id = other_note.id;
    let mut wrong_target = adoption(&note, &link);
    wrong_target.field = "audience".into();
    let mut empty_source = adoption(&note, &link);
    empty_source.source_excerpts = vec!["".into()];
    let mut altered_whitespace = adoption(&note, &link);
    altered_whitespace.source_excerpts = vec!["第一段\n 原文".into()];
    for invalid in [
        wrong_project,
        wrong_note,
        wrong_target,
        empty_source,
        altered_whitespace,
    ] {
        assert!(
            save_brief_with_adoptions_impl(&db, &project_id, draft(), 0, vec![invalid]).is_err()
        );
    }
    assert_eq!(revision(&db, &project_id), 0);
    assert!(history(&db, &project_id).is_empty());
}

#[test]
fn removed_or_replaced_association_preserves_history_but_blocks_note_read() {
    let (db, project_id, note, link) = fixture();
    save_brief_with_adoptions_impl(&db, &project_id, draft(), 0, vec![adoption(&note, &link)])
        .unwrap();
    let row = history(&db, &project_id).remove(0);
    let other_project = project(&db, "novel");
    db.with_transaction(|conn| {
        assert!(read_brief_adoption_note_in_conn(conn, &other_project, &row.id).is_err());
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1", [&link])?;
        assert!(read_brief_adoption_note_in_conn(conn, &project_id, &row.id).is_err());
        Ok(())
    })
    .unwrap();
    let new_link =
        workspace_resources::save_impl(&db, &project_id, "note", &note.id, "", "").unwrap();
    assert_ne!(new_link.id, link);
    assert!(!history(&db, &project_id)[0].source_available);
    db.with_read(|conn| {
        assert!(read_brief_adoption_note_in_conn(conn, &project_id, &row.id).is_err());
        Ok(())
    })
    .unwrap();
    assert!(notes::delete(&db, &note.id).unwrap());
    let remaining = history(&db, &project_id);
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].note_title, note.title);
    assert_eq!(remaining[0].source_excerpts, row.source_excerpts);
}

#[test]
fn deleting_note_with_retained_link_marks_history_unavailable() {
    let (db, project, note, link) = fixture();
    save_brief_with_adoptions_impl(&db, &project, draft(), 0, vec![adoption(&note, &link)])
        .unwrap();
    notes::delete(&db, &note.id).unwrap();
    let rows = history(&db, &project);
    assert_eq!(rows.len(), 1);
    assert!(!rows[0].source_available);
    db.with_read(|conn| {
        assert!(read_brief_adoption_note_in_conn(conn, &project, &rows[0].id).is_err());
        Ok(())
    })
    .unwrap();
}

#[test]
fn history_paginates_stably_in_project_and_allows_archived_reads() {
    let (db, project_id, note, link) = fixture();
    for expected in 0..3 {
        save_brief_with_adoptions_impl(
            &db,
            &project_id,
            draft(),
            expected,
            vec![adoption(&note, &link)],
        )
        .unwrap();
    }
    let other_project = project(&db, "novel");
    let full = history(&db, &project_id);
    assert_eq!(
        full.iter()
            .map(|row| row.brief_revision)
            .collect::<Vec<_>>(),
        [3, 2, 1]
    );
    assert!(history(&db, &other_project).is_empty());
    db.with_read(|conn| {
        let page = list_brief_adoptions_in_conn(conn, &project_id, 1, 1)?;
        assert_eq!(page[0].id, full[1].id);
        for (limit, offset) in [(0, 0), (202, 0), (1, -1), (1, 1_000_001)] {
            assert!(list_brief_adoptions_in_conn(conn, &project_id, limit, offset).is_err());
        }
        Ok(())
    })
    .unwrap();
    project_workspace::workspace_project_set_status_impl(&db, &project_id, "archived".into())
        .unwrap();
    assert_eq!(history(&db, &project_id).len(), 3);
    assert!(save_brief_with_adoptions_impl(
        &db,
        &project_id,
        draft(),
        3,
        vec![adoption(&note, &link)]
    )
    .is_err());
    assert_eq!(revision(&db, &project_id), 3);
    db.with_read(|conn| {
        assert_eq!(
            read_brief_adoption_note_in_conn(conn, &project_id, &full[0].id)?.id,
            note.id
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn adoptions_reject_unknown_fields_and_bound_write_sizes() {
    let (db, project, note, link) = fixture();
    let valid = adoption(&note, &link);
    assert!(
        save_brief_with_adoptions_impl(&db, &project, draft(), 0, vec![valid.clone(); 31]).is_err()
    );
    let mut many = valid.clone();
    many.source_excerpts = vec!["原文".into(); 31];
    let mut long = valid.clone();
    long.source_excerpts = vec!["字".repeat(20_001)];
    let mut unknown = valid.clone();
    unknown.field = "title".into();
    let mut blank = valid.clone();
    blank.applied_text = " \r\n ".into();
    let mut long_applied = valid.clone();
    long_applied.applied_text = "字".repeat(100_001);
    for invalid in [many, long, unknown, blank, long_applied] {
        assert!(save_brief_with_adoptions_impl(&db, &project, draft(), 0, vec![invalid]).is_err());
    }
    assert_eq!(revision(&db, &project), 0);
    assert!(history(&db, &project).is_empty());
}

#[test]
fn migration_has_only_project_foreign_key_and_project_removal_cascades_history() {
    let (db, project, note, link) = fixture();
    save_brief_with_adoptions_impl(&db, &project, draft(), 0, vec![adoption(&note, &link)])
        .unwrap();
    db.with_transaction(|conn| {
        let mut statement = conn.prepare("PRAGMA foreign_key_list(novel_brief_adoptions)")?;
        let tables = statement
            .query_map([], |row| row.get::<_, String>(2))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(tables, ["workspace_projects"]);
        drop(statement);
        conn.execute("DELETE FROM workspace_projects WHERE id=?1", [&project])?;
        let count: i64 =
            conn.query_row("SELECT COUNT(*) FROM novel_brief_adoptions", [], |row| {
                row.get(0)
            })?;
        assert_eq!(count, 0);
        Ok(())
    })
    .unwrap();
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}

#[test]
fn duplicate_normalized_adoptions_in_one_brief_save_record_once_but_later_explicit_revision_remains() {
    let (db, project, note, link) = fixture();
    let original = adoption(&note, &link);
    let mut duplicate = original.clone();
    duplicate.source_excerpts = vec!["第一段\r\n原文".into(), "第三段".into()];
    let mut distinct = original.clone();
    distinct.source_excerpts = vec!["第三段".into()];
    let saved = save_brief_with_adoptions_impl(&db, &project, draft(), 0,
        vec![original.clone(), duplicate.clone(), distinct.clone()]).unwrap();
    assert_eq!(saved.synopsis, draft().synopsis);
    let rows = history(&db, &project);
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row.brief_revision == 1));
    assert!(rows.iter().any(|row| row.source_excerpts == original.source_excerpts));
    assert!(rows.iter().any(|row| row.source_excerpts == distinct.source_excerpts));
    save_brief_with_adoptions_impl(&db, &project, draft(), 1, vec![original, duplicate]).unwrap();
    let rows = history(&db, &project);
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].brief_revision, 2);
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}