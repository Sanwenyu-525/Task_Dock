use super::*;
use std::{fs, path::PathBuf};

struct SearchIndexDir(PathBuf);

impl SearchIndexDir {
    fn new() -> Self {
        let root = std::env::temp_dir().canonicalize().unwrap();
        let path = root.join(format!("taskdock-search-index-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn db(&self) -> Db {
        Db::open(&self.0.join("task-dock.db")).unwrap()
    }
}

impl Drop for SearchIndexDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn add_note(db: &Db, project: &str, id: &str, title: &str, body: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO notes(id,title,content,created_at,updated_at) VALUES(?1,?2,?3,'now','now')",
            params![id, title, body],
        )?;
        conn.execute(
            "INSERT INTO workspace_resource_links(id,project_id,kind,target,created_at,updated_at)
             VALUES(?1,?2,'note',?3,'now','now')",
            params![format!("{id}-link"), project, id],
        )?;
        Ok(())
    })
    .unwrap();
}

fn rebuild_to_end(
    db: &Db,
    project: &str,
    batch_size: u32,
) -> Vec<SearchIndexRebuildPage> {
    let mut pages = Vec::new();
    let mut cursor = None;
    loop {
        let page = rebuild_index_impl(db, project, cursor.as_deref(), Some(batch_size)).unwrap();
        let done = page.done;
        cursor = page.next_cursor.clone();
        pages.push(page);
        if done {
            assert!(pages.len() <= 32, "分批重建未在合理批次内结束");
            return pages;
        }
        assert!(
            pages.len() < 32,
            "分批重建没有结束：游标 {}",
            cursor.unwrap_or_default()
        );
    }
}

#[test]
fn status_reports_not_built_current_stale_missing_removed_and_batched_rebuild() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let dir = SearchIndexDir::new();
    let db = dir.db();
    let book = project(&db, "索引状态测试");
    let first = chapter(&db, &book, "旧版本内容一");
    let _second = chapter(&db, &book, "第二章内容二");
    add_note(&db, &book, "note-index", "资料笔记", "笔记里的线索");

    let status = index_status_impl(&db, &book).unwrap();
    assert_eq!(status.state, SearchIndexState::NotBuilt);
    assert_eq!(status.current_documents, 3);
    assert_eq!(status.indexed_documents, 0);
    assert_eq!(status.missing_documents, 3);
    assert_eq!(status.pending_documents, 3);
    assert_eq!(status.indexed_chapters, 0);
    assert_eq!(status.indexed_notes, 0);
    assert!(!dir.0.join("novel_index.db").exists(), "仅查看状态不应创建索引");

    let pages = rebuild_to_end(&db, &book, 1);
    assert_eq!(
        pages
            .iter()
            .map(|page| page.processed_documents)
            .collect::<Vec<_>>(),
        vec![1, 1, 1]
    );
    assert_eq!(
        pages
            .iter()
            .map(|page| page.total_documents)
            .collect::<Vec<_>>(),
        vec![3, 3, 3]
    );
    assert!(pages.last().unwrap().done);
    assert!(pages.last().unwrap().next_cursor.is_none());

    let status = index_status_impl(&db, &book).unwrap();
    assert_eq!(status.state, SearchIndexState::Current);
    assert_eq!(status.current_documents, 3);
    assert_eq!(status.indexed_documents, 3);
    assert_eq!(status.up_to_date_documents, 3);
    assert_eq!(status.pending_documents, 0);
    assert_eq!(status.indexed_chapters, 2);
    assert_eq!(status.indexed_notes, 1);
    assert_eq!(status.indexed_knowledge_documents, 0);

    crate::commands::project_workspace::novel_chapter_save_content_impl(
        &db,
        &first,
        "修改后的第一章".into(),
    )
    .unwrap();
    let status = index_status_impl(&db, &book).unwrap();
    assert_eq!(status.state, SearchIndexState::Stale);
    assert_eq!(status.stale_documents, 1);
    assert_eq!(status.up_to_date_documents, 2);
    assert_eq!(status.pending_documents, 1);
    assert_eq!(status.current_documents, 3);

    let third = chapter(&db, &book, "新增第三章");
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM workspace_resource_links WHERE id='note-index-link'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let status = index_status_impl(&db, &book).unwrap();
    assert_eq!(status.stale_documents, 1);
    assert_eq!(status.missing_documents, 1);
    assert_eq!(status.removed_documents, 1);
    assert_eq!(status.pending_documents, 3);
    assert_eq!(status.current_documents, 3);
    assert_eq!(status.indexed_documents, 3);

    let pages = rebuild_to_end(&db, &book, 2);
    assert_eq!(
        pages
            .iter()
            .map(|page| page.processed_documents)
            .collect::<Vec<_>>(),
        vec![2, 1]
    );
    let status = index_status_impl(&db, &book).unwrap();
    assert_eq!(status.state, SearchIndexState::Current);
    assert_eq!(status.indexed_documents, 3);
    assert_eq!(status.indexed_chapters, 3);
    assert_eq!(status.indexed_notes, 0);
    assert_eq!(status.removed_documents, 0);
    assert_eq!(status.pending_documents, 0);

    let hits = search_impl(
        &db,
        &book,
        "新增第三章",
        SearchScope::All,
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(hits.hits.len(), 1);
    assert_eq!(hits.hits[0].id, third);
}

#[test]
fn rebuild_cursor_rejects_changed_manifest_and_projects_stay_isolated() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let dir = SearchIndexDir::new();
    let db = dir.db();
    let first_book = project(&db, "重建第一本");
    let other_book = project(&db, "重建第二本");
    chapter(&db, &first_book, "第一本首章");
    chapter(&db, &first_book, "第一本末章");
    chapter(&db, &other_book, "第二本独有正文");

    let first = rebuild_index_impl(&db, &first_book, None, Some(1)).unwrap();
    assert!(!first.done);
    let cursor = first.next_cursor.clone().unwrap();
    chapter(&db, &first_book, "批次之间新增的章节");
    assert!(matches!(
        rebuild_index_impl(&db, &first_book, Some(&cursor), Some(1)),
        Err(AppError::Conflict(_))
    ));

    rebuild_to_end(&db, &first_book, 1);
    let status = index_status_impl(&db, &first_book).unwrap();
    assert_eq!(status.state, SearchIndexState::Current);
    assert_eq!(status.indexed_documents, 3);

    let other = index_status_impl(&db, &other_book).unwrap();
    assert_eq!(other.indexed_documents, 0);
    assert_eq!(other.current_documents, 1);
    assert_eq!(other.missing_documents, 1);
    assert_eq!(other.pending_documents, 1);
    assert_eq!(other.state, SearchIndexState::Stale);

    let hits = search_impl(
        &db,
        &first_book,
        "第一本首章",
        SearchScope::All,
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(hits.hits.len(), 1);
    assert_eq!(hits.hits[0].title, "第一章");
    let other_hits = search_impl(
        &db,
        &other_book,
        "第二本独有正文",
        SearchScope::All,
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(other_hits.hits.len(), 1);
    let first_again = index_status_impl(&db, &first_book).unwrap();
    assert_eq!(first_again.state, SearchIndexState::Current);
    assert_eq!(first_again.indexed_documents, 3);
}

#[test]
fn rebuild_marks_empty_project_current_and_rejects_tampered_cursor() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let dir = SearchIndexDir::new();
    let db = dir.db();
    let empty = project(&db, "空索引书");
    let page = rebuild_index_impl(&db, &empty, None, None).unwrap();
    assert!(page.done);
    assert_eq!(page.processed_documents, 0);
    assert_eq!(page.total_documents, 0);
    assert!(page.next_cursor.is_none());
    let status = index_status_impl(&db, &empty).unwrap();
    assert_eq!(status.state, SearchIndexState::Current);
    assert_eq!(status.indexed_documents, 0);
    assert_eq!(status.pending_documents, 0);

    let book = project(&db, "游标校验书");
    chapter(&db, &book, "一");
    chapter(&db, &book, "二");
    let page = rebuild_index_impl(&db, &book, Some("not-json"), Some(1));
    assert!(matches!(page, Err(AppError::Validation(_))));
    let page = rebuild_index_impl(&db, &book, None, Some(1)).unwrap();
    let mut cursor: serde_json::Value =
        serde_json::from_str(page.next_cursor.as_deref().unwrap()).unwrap();
    cursor["processed"] = serde_json::Value::from(99);
    assert!(matches!(
        rebuild_index_impl(&db, &book, Some(&cursor.to_string()), Some(1)),
        Err(AppError::Validation(_))
    ));

    let memory = Db::open_in_memory().unwrap();
    let book = project(&memory, "内存库");
    assert!(matches!(
        rebuild_index_impl(&memory, &book, None, None),
        Err(AppError::Unavailable(_))
    ));
}
