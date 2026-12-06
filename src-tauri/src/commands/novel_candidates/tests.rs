use super::*;
use crate::commands::{novel_story_planning, project_workspace, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput};
use rusqlite::params;

fn fixture() -> (Db, String, Vec<String>) {
    let db = Db::open_in_memory().unwrap();
    let mut ids = Vec::new();
    for title in ["灵感原文", "调研一", "调研二"] {
        ids.push(
            notes::create(
                &db,
                CreateNoteInput {
                    title: Some(title.into()),
                    content: Some(format!("{title}正文，保持不变")),
                    category_id: None,
                },
            )
            .unwrap()
            .id,
        );
    }
    (db, ids.remove(0), ids)
}

fn input(id: &str, research: &[String], expected: i64) -> SaveCandidate {
    SaveCandidate {
        note_id: id.into(),
        sample: "  样稿第一行\r\n第二行\n\n".into(),
        research_note_ids: research.into(),
        status: "candidate".into(),
        reason: String::new(),
        expected_revision: expected,
    }
}

fn count(db: &Db, table: &str) -> i64 {
    db.with_read(|conn| {
        Ok(conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?)
    })
    .unwrap()
}

#[test]
fn candidate_save_cas_shelve_history_and_original_notes_are_independent() {
    let (db, id, research) = fixture();
    let original = notes::get(&db, &id).unwrap();
    assert_eq!(get_impl(&db, &id).unwrap(), None);
    let first = save_impl(&db, input(&id, &research, 0)).unwrap();
    assert_eq!(first.revision, 1);
    assert_eq!(first.sample, "  样稿第一行\r\n第二行\n\n");
    assert!(save_impl(&db, input(&id, &research, 0)).is_err());
    let mut shelve = input(&id, &research, 1);
    shelve.status = "shelved".into();
    shelve.reason = "先查清市场定位".into();
    let saved = save_impl(&db, shelve.clone()).unwrap();
    assert_eq!(saved.revision, 2);
    assert_eq!(saved.history.len(), 1);
    shelve.expected_revision = 2;
    assert_eq!(
        save_impl(&db, shelve.clone()).unwrap(),
        saved,
        "无变化保存不追加决策"
    );
    shelve.reason = "需要重写人物动机".into();
    let revised = save_impl(&db, shelve).unwrap();
    assert_eq!(revised.history.len(), 2);
    let resumed = save_impl(&db, input(&id, &research, revised.revision)).unwrap();
    assert_eq!(resumed.status, "candidate");
    assert_eq!(resumed.history, revised.history);
    assert_eq!(
        notes::get(&db, &id).unwrap(),
        original,
        "不改变原文、归属和笔记版本"
    );
}

#[test]
fn candidate_validation_rejects_missing_notes_bad_states_and_blank_decisions() {
    let (db, id, research) = fixture();
    for mut invalid in [
        input("missing", &research, 0),
        input(&id, &["missing".into()], 0),
        input(&id, &[id.clone()], 0),
    ] {
        invalid.expected_revision = 0;
        assert!(save_impl(&db, invalid).is_err());
    }
    for state in ["adopted", "shelved", "unknown"] {
        let mut invalid = input(&id, &research, 0);
        invalid.status = state.into();
        invalid.reason = " \n\t ".into();
        assert!(save_impl(&db, invalid).is_err());
    }
    let saved = save_impl(&db, input(&id, &research, 0)).unwrap();
    assert!(adopt_impl(&db, &id, "正式书", " \n\t ", saved.revision).is_err());
    assert_eq!(count(&db, "workspace_projects"), 0);
    db.with_conn(|conn| {
        assert!(conn.execute("UPDATE novel_candidates SET status='adopted',project_id='x',reason='' WHERE note_id=?1", [&id]).is_err());
        assert!(conn.execute("UPDATE novel_candidates SET status='shelved',reason=' ' WHERE note_id=?1", [&id]).is_err());
        Ok(())
    }).unwrap();
}

#[test]
fn candidate_adoption_creates_one_book_with_saved_sample_and_weak_note_links() {
    let (db, id, research) = fixture();
    let original = notes::get(&db, &id).unwrap();
    let first = save_impl(&db, input(&id, &research, 0)).unwrap();
    let adopted = adopt_impl(
        &db,
        &id,
        "正式作品",
        "样稿和调研已足够支持立项",
        first.revision,
    )
    .unwrap();
    let project = adopted.project_id.as_deref().unwrap();
    assert_eq!(adopted.status, "adopted");
    assert_eq!(adopted.revision, first.revision + 1);
    assert_eq!(adopted.history.len(), 1);
    assert_eq!(count(&db, "workspace_projects"), 1);
    assert_eq!(count(&db, "planning_projects"), 1);
    assert_eq!(count(&db, "novel_chapters"), 1);
    let (chapter, body): (String, String) = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT id,content FROM novel_chapters WHERE project_id=?1",
                [project],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!(body, first.sample);
    let links = workspace_resources::list_impl(&db, project, Some("note"), 0, 50).unwrap();
    assert_eq!(links.links.len(), 3);
    assert!(links.links.iter().all(|v| v.target_exists));
    assert!(links.links.iter().any(|v| v.target == id));
    assert_eq!(notes::get(&db, &id).unwrap(), original);
    let brief = db
        .with_read(|conn| novel_story_planning::read_story_brief_in_conn(conn, project))
        .unwrap();
    assert_eq!(brief.title, "正式作品");
    assert_eq!(brief.status, "draft");
    project_workspace::novel_chapter_save_content_impl(&db, &chapter, "正式稿后续编辑".into())
        .unwrap();
    assert_eq!(get_impl(&db, &id).unwrap().unwrap().sample, first.sample);
    assert_eq!(
        adopt_impl(
            &db,
            &id,
            "正式作品",
            "样稿和调研已足够支持立项",
            first.revision
        )
        .unwrap(),
        adopted
    );
    assert_eq!(count(&db, "workspace_projects"), 1);
    assert!(adopt_impl(&db, &id, "另一本书", "重用旧版", first.revision).is_err());
    assert!(save_impl(&db, input(&id, &research, adopted.revision)).is_err());
}

#[test]
fn candidate_saved_revision_and_shelve_reasons_survive_adoption() {
    let (db, id, research) = fixture();
    let mut shelve = input(&id, &research, 0);
    shelve.status = "shelved".into();
    shelve.reason = "人物尚待打磨".into();
    let first = save_impl(&db, shelve).unwrap();
    let mut latest = input(&id, &research[..1], first.revision);
    latest.sample = "最新已保存样稿".into();
    let updated = save_impl(&db, latest).unwrap();
    assert!(adopt_impl(&db, &id, "作品", "确认立项", first.revision).is_err());
    assert_eq!(count(&db, "workspace_projects"), 0);
    let adopted = adopt_impl(&db, &id, "作品", "确认立项", updated.revision).unwrap();
    assert_eq!(adopted.history[0].reason, "人物尚待打磨");
    assert_eq!(adopted.history[1].status, "adopted");
    assert_eq!(adopted.research_note_ids, research[..1]);
    let body: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content FROM novel_chapters WHERE project_id=?1",
                [adopted.project_id.as_deref().unwrap()],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(body, "最新已保存样稿");
}

#[test]
fn candidate_failure_rolls_back_project_and_retries_without_partial_state() {
    let (db, id, research) = fixture();
    let first = save_impl(&db, input(&id, &research, 0)).unwrap();
    db.with_conn(|conn| { conn.execute_batch("CREATE TRIGGER fail_candidate_chapter BEFORE INSERT ON novel_chapters BEGIN SELECT RAISE(ABORT,'candidate failure'); END;")?; Ok(()) }).unwrap();
    assert!(adopt_impl(&db, &id, "失败后重试", "材料齐备", first.revision).is_err());
    for table in [
        "workspace_projects",
        "planning_projects",
        "project_create_requests",
        "novel_chapters",
        "novel_story_briefs",
        "workspace_resource_links",
    ] {
        assert_eq!(count(&db, table), 0, "失败必须回滚 {table}");
    }
    assert_eq!(get_impl(&db, &id).unwrap().unwrap(), first);
    db.with_conn(|conn| {
        conn.execute_batch("DROP TRIGGER fail_candidate_chapter")?;
        Ok(())
    })
    .unwrap();
    let adopted = adopt_impl(&db, &id, "失败后重试", "材料齐备", first.revision).unwrap();
    assert_eq!(adopted.history.len(), 1);
    assert_eq!(count(&db, "workspace_projects"), 1);
}

#[test]
fn candidate_deleted_notes_remain_readable_and_linked_as_missing() {
    let (db, id, research) = fixture();
    let first = save_impl(&db, input(&id, &research, 0)).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM notes WHERE id IN (?1,?2)",
            params![id, research[0]],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(get_impl(&db, &id).unwrap().unwrap(), first);
    let adopted = adopt_impl(
        &db,
        &id,
        "原笔记删除后保留的候选",
        "按已保存样稿继续",
        first.revision,
    )
    .unwrap();
    let links = workspace_resources::list_impl(
        &db,
        adopted.project_id.as_deref().unwrap(),
        Some("note"),
        0,
        50,
    )
    .unwrap();
    assert_eq!(links.links.len(), 3);
    assert_eq!(links.links.iter().filter(|v| !v.target_exists).count(), 2);
    assert_eq!(count(&db, "notes"), 1, "不补造或复制已删除笔记");
}

#[test]
fn candidate_cross_window_adoption_serializes_conflicting_requests() {
    let (db, id, research) = fixture();
    let first = save_impl(&db, input(&id, &research, 0)).unwrap();
    let db = Arc::new(db);
    let barrier = Arc::new(std::sync::Barrier::new(2));
    let handles: Vec<_> = (0..2)
        .map(|index| {
            let db = Arc::clone(&db);
            let barrier = Arc::clone(&barrier);
            let id = id.clone();
            std::thread::spawn(move || {
                barrier.wait();
                adopt_impl(
                    &db,
                    &id,
                    &format!("窗口{index}"),
                    "同一候选立项",
                    first.revision,
                )
                .map_err(|e| e.to_string())
            })
        })
        .collect();
    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(count(&db, "workspace_projects"), 1);
}
