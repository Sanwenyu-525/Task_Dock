use super::*;
use crate::commands::project_workspace::{
    chapter_merge::{
        novel_chapter_merge_apply_impl, novel_chapter_merge_preview_impl, NovelChapterMergeInput,
    },
    novel_chapter_delete_impl, novel_volume_delete_impl, novel_volume_save_impl,
};
use std::{fs, path::PathBuf};

struct SearchTestDir(PathBuf);

impl SearchTestDir {
    fn new() -> Self {
        let root = std::env::temp_dir().canonicalize().unwrap();
        let path = root.join(format!("taskdock-scoped-search-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for SearchTestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn volume(db: &Db, project: &str) -> String {
    novel_volume_save_impl(db, None, project.into(), "第一卷".into(), None)
        .unwrap()
        .id
}

fn place(db: &Db, project: &str, chapter: &str, volume: Option<&str>) {
    novel_chapter_save_impl(
        db,
        Some(chapter.into()),
        project.into(),
        volume.map(str::to_owned),
        "第一章".into(),
        None,
    )
    .unwrap();
}

fn search(db: &Db, project: &str, filter: Option<&ManuscriptFilter>) -> AppResult<SearchPage> {
    search_impl(
        db,
        project,
        "沈砚",
        SearchScope::Manuscript,
        None,
        None,
        filter,
    )
}

#[test]
fn filter_contract_uses_tagged_camel_case_ids() {
    for value in [
        serde_json::json!({"kind":"volume","volumeId":"v"}),
        serde_json::json!({"kind":"unfiled"}),
        serde_json::json!({"kind":"chapter","chapterId":"c"}),
    ] {
        let filter: ManuscriptFilter = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(filter).unwrap(), value);
    }
    for value in [
        serde_json::json!({"kind":"volume"}),
        serde_json::json!({"kind":"chapter","chapterId":"c","volumeId":"v"}),
        serde_json::json!({"kind":"all"}),
    ] {
        assert!(serde_json::from_value::<ManuscriptFilter>(value).is_err());
    }
}

#[test]
fn filters_validate_project_scope_deleted_targets_and_allow_archive_reads() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let db = Db::open_in_memory().unwrap();
    let book = project(&db, "筛选本书");
    let other = project(&db, "筛选外书");
    let id = chapter(&db, &book, "沈砚");
    let local = ManuscriptFilter::Chapter {
        chapter_id: id.clone(),
    };
    for filter in [
        ManuscriptFilter::Volume {
            volume_id: volume(&db, &other),
        },
        ManuscriptFilter::Chapter {
            chapter_id: chapter(&db, &other, "沈砚"),
        },
        ManuscriptFilter::Volume {
            volume_id: "missing-volume".into(),
        },
        ManuscriptFilter::Chapter {
            chapter_id: "missing-chapter".into(),
        },
        ManuscriptFilter::Chapter {
            chapter_id: "\n".into(),
        },
    ] {
        assert!(search(&db, &book, Some(&filter)).is_err());
    }
    for scope in [SearchScope::All, SearchScope::Materials] {
        assert!(matches!(
            search_impl(&db, &book, "沈砚", scope, None, None, Some(&local)),
            Err(AppError::Validation(_))
        ));
    }
    let empty_volume = volume(&db, &book);
    let empty_filter = ManuscriptFilter::Volume {
        volume_id: empty_volume.clone(),
    };
    assert!(search(&db, &book, Some(&empty_filter))
        .unwrap()
        .hits
        .is_empty());
    novel_volume_delete_impl(&db, &empty_volume).unwrap();
    assert!(search(&db, &book, Some(&empty_filter)).is_err());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&book],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(search(&db, &book, Some(&local)).unwrap().hits.len(), 1);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id=?1",
            [&book],
        )?;
        Ok(())
    })
    .unwrap();
    novel_chapter_delete_impl(&db, &id).unwrap();
    assert!(search(&db, &book, Some(&local)).is_err());
}

#[test]
fn volume_and_unfiled_filters_apply_before_body_size_budget() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let db = Db::open_in_memory().unwrap();
    let book = project(&db, "范围预算");
    let selected = chapter(&db, &book, "😀沈砚");
    let unfiled = chapter(&db, &book, "未分卷的沈砚");
    let oversized = chapter(&db, &book, "另一卷的沈砚");
    let v = volume(&db, &book);
    let other_v = volume(&db, &book);
    place(&db, &book, &selected, Some(&v));
    place(&db, &book, &oversized, Some(&other_v));
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content=CAST(zeroblob(?2) AS TEXT) WHERE id=?1",
            params![oversized, MAX_SOURCE_BYTES + 1],
        )?;
        Ok(())
    })
    .unwrap();
    for filter in [
        ManuscriptFilter::Volume { volume_id: v },
        ManuscriptFilter::Chapter {
            chapter_id: selected.clone(),
        },
    ] {
        let page = search(&db, &book, Some(&filter)).unwrap();
        assert_eq!(page.indexed_documents, 1);
        assert_eq!(page.hits[0].id, selected);
        assert_eq!(page.hits[0].start_scalar, 1);
    }
    let page = search(&db, &book, Some(&ManuscriptFilter::Unfiled)).unwrap();
    assert_eq!(page.indexed_documents, 1);
    assert_eq!(page.hits[0].id, unfiled);
    assert!(matches!(
        search(&db, &book, None),
        Err(AppError::Unavailable(_))
    ));
}

#[test]
fn a_single_chapter_filter_is_applied_before_the_document_count_limit() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE workspace_projects(id TEXT,kind TEXT,status TEXT);
         INSERT INTO workspace_projects VALUES('book','novel','active');
         CREATE TABLE novel_volumes(id TEXT,project_id TEXT,title TEXT,sort_order INTEGER,created_at TEXT);
         CREATE TABLE novel_chapters(id TEXT,project_id TEXT,title TEXT,content TEXT,
           content_sha256 TEXT,updated_at TEXT,volume_id TEXT,sort_order INTEGER,created_at TEXT);
         CREATE VIEW novel_active_chapters AS SELECT * FROM novel_chapters;",
    ).unwrap();
    conn.execute(
        "WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<?1)
         INSERT INTO novel_chapters
         SELECT printf('chapter-%05d',n),'book','章名','沈砚','hash','now',NULL,n,'now' FROM seq",
        [MAX_DOCUMENTS],
    )
    .unwrap();
    assert!(matches!(
        source::list(&conn, "book", SearchScope::Manuscript, None),
        Err(AppError::Unavailable(_))
    ));
    let filter = ManuscriptFilter::Chapter {
        chapter_id: format!("chapter-{MAX_DOCUMENTS:05}"),
    };
    let sources = source::list(&conn, "book", SearchScope::Manuscript, Some(&filter)).unwrap();
    assert_eq!(sources.len(), 1);
    assert_eq!(sources[0].id, "chapter-20000");
}

#[test]
fn cursor_rejects_filter_identity_switches_and_chapter_placement_changes() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let db = Db::open_in_memory().unwrap();
    let book = project(&db, "分页范围");
    let id = chapter(&db, &book, "沈砚看见沈砚");
    let v = volume(&db, &book);
    place(&db, &book, &id, Some(&v));
    let current = search_document_impl(&db, &book, "chapter", &id).unwrap();
    assert_eq!(current.volume_id.as_deref(), Some(v.as_str()));
    let volume_filter = ManuscriptFilter::Volume { volume_id: v };
    let chapter_filter = ManuscriptFilter::Chapter {
        chapter_id: id.clone(),
    };
    let first = search_impl(
        &db,
        &book,
        "沈砚",
        SearchScope::Manuscript,
        None,
        Some(1),
        Some(&volume_filter),
    )
    .unwrap();
    assert!(first.has_more);
    let next = search_impl(
        &db,
        &book,
        "沈砚",
        SearchScope::Manuscript,
        first.next_cursor.as_deref(),
        Some(1),
        Some(&volume_filter),
    )
    .unwrap();
    assert_eq!(next.hits[0].start_scalar, 4);
    for filter in [Some(&chapter_filter), None] {
        assert!(matches!(
            search_impl(
                &db,
                &book,
                "沈砚",
                SearchScope::Manuscript,
                first.next_cursor.as_deref(),
                Some(1),
                filter,
            ),
            Err(AppError::Conflict(_))
        ));
    }
    place(&db, &book, &id, None);
    assert!(search_document_impl(&db, &book, "chapter", &id)
        .unwrap()
        .volume_id
        .is_none());
    assert!(matches!(
        search_impl(
            &db,
            &book,
            "沈砚",
            SearchScope::Manuscript,
            first.next_cursor.as_deref(),
            Some(1),
            Some(&volume_filter),
        ),
        Err(AppError::Conflict(_))
    ));
    assert!(search(&db, &book, Some(&volume_filter))
        .unwrap()
        .hits
        .is_empty());
    assert_eq!(
        search(&db, &book, Some(&ManuscriptFilter::Unfiled))
            .unwrap()
            .hits
            .len(),
        2
    );
}

#[test]
fn partial_search_preserves_unscanned_index_and_merge_sources_stay_retired() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let dir = SearchTestDir::new();
    let db = Db::open(&dir.0.join("main.db")).unwrap();
    let book = project(&db, "局部索引");
    let target = chapter(&db, &book, "沈砚抵达");
    let source = chapter(&db, &book, "沈砚离开");
    let v = volume(&db, &book);
    place(&db, &book, &target, Some(&v));
    assert_eq!(search(&db, &book, None).unwrap().hits.len(), 2);
    let filter = ManuscriptFilter::Volume { volume_id: v };
    assert_eq!(search(&db, &book, Some(&filter)).unwrap().hits.len(), 1);
    let (index, _) = index::open(&db).unwrap();
    let count = || {
        index
            .query_row(
                "SELECT COUNT(*) FROM documents WHERE project_id=?1",
                [&book],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
    };
    assert_eq!(
        count(),
        2,
        "a volume scan must retain the unscanned chapter index"
    );
    let input = NovelChapterMergeInput {
        target_chapter_id: target.clone(),
        source_chapter_id: source.clone(),
    };
    let preview = novel_chapter_merge_preview_impl(&db, &book, input.clone()).unwrap();
    novel_chapter_merge_apply_impl(&db, &book, input, &preview.preview_hash).unwrap();
    assert!(matches!(
        search(
            &db,
            &book,
            Some(&ManuscriptFilter::Chapter {
                chapter_id: source.clone()
            })
        ),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        search_document_impl(&db, &book, "chapter", &source),
        Err(AppError::NotFound(_))
    ));
    assert!(search(&db, &book, Some(&ManuscriptFilter::Unfiled))
        .unwrap()
        .hits
        .is_empty());
    assert_eq!(
        count(),
        2,
        "empty local scans must not remove unscanned index entries"
    );
    let page = search(&db, &book, None).unwrap();
    assert_eq!(page.indexed_documents, 1);
    assert_eq!(page.hits.len(), 2);
    assert!(page.hits.iter().all(|h| h.id == target));
    assert_eq!(
        count(),
        1,
        "a complete scan cleans up the retired source index"
    );
}
