use super::*;
use crate::commands::project_workspace::{
    novel_chapter_save_content_impl, novel_chapter_save_impl, workspace_project_save_impl,
};
use rusqlite::{params, Connection};

mod external;
mod filter;
mod index_status;

static SEARCH_TEST_GATE: Mutex<()> = Mutex::new(());

fn project(db: &Db, name: &str) -> String {
    workspace_project_save_impl(db, None, name.into(), "novel".into(), None, None, None)
        .unwrap()
        .id
}

fn chapter(db: &Db, project: &str, body: &str) -> String {
    let id = novel_chapter_save_impl(db, None, project.into(), None, "第一章".into(), None)
        .unwrap()
        .id;
    novel_chapter_save_content_impl(db, &id, body.into()).unwrap();
    id
}

#[test]
fn body_sources_scalars_project_isolation_pagination_and_changed_cursor() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let db = Db::open_in_memory().unwrap();
    let first = project(&db, "检索第一本");
    let other = project(&db, "检索第二本");
    let id = chapter(&db, &first, "a😀e\u{301}沈砚，沈砚😀，AI clair RAID。");
    chapter(&db, &other, "另一部作品中的沈砚");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO notes(id,title,content,created_at,updated_at)
             VALUES('search-note','本书笔记','沈砚的笔记正文','now','now')",
            [],
        )?;
        conn.execute(
            "INSERT INTO workspace_resource_links(id,project_id,kind,target,created_at,updated_at)
             VALUES('search-link',?1,'note','search-note','now','now')",
            [&first],
        )?;
        Ok(())
    })
    .unwrap();
    let page = search_impl(&db, &first, "沈砚", SearchScope::All, None, Some(1), None).unwrap();
    assert_eq!(page.hits.len(), 1);
    assert_eq!(page.hits[0].id, id);
    assert_eq!((page.hits[0].start_scalar, page.hits[0].end_scalar), (4, 6));
    assert!(page.has_more);
    let second = search_impl(
        &db,
        &first,
        "沈砚",
        SearchScope::All,
        page.next_cursor.as_deref(),
        Some(1),
        None,
    )
    .unwrap();
    assert_eq!(second.hits[0].start_scalar, 7);
    let third = search_impl(
        &db,
        &first,
        "沈砚",
        SearchScope::All,
        second.next_cursor.as_deref(),
        Some(1),
        None,
    )
    .unwrap();
    assert_eq!(third.hits[0].kind, "note");
    assert!(!third.has_more);
    let material = search_document_impl(&db, &first, "note", "search-note").unwrap();
    assert_eq!(material.content_hash, content_sha256("沈砚的笔记正文"));
    assert!(search_document_impl(&db, &other, "note", "search-note").is_err());
    let word = search_impl(&db, &first, "AI", SearchScope::Manuscript, None, None, None).unwrap();
    assert_eq!(word.hits.len(), 1, "short ASCII is a whole word");
    assert_eq!(
        search_impl(&db, &first, "沈", SearchScope::Manuscript, None, None, None)
            .unwrap()
            .hits
            .len(),
        2
    );
    assert_eq!(
        search_impl(&db, &first, "😀", SearchScope::Manuscript, None, None, None)
            .unwrap()
            .hits
            .len(),
        2
    );
    assert_eq!(
        search_impl(
            &db,
            &first,
            "沈砚😀",
            SearchScope::Manuscript,
            None,
            None,
            None
        )
        .unwrap()
        .hits
        .len(),
        1
    );
    assert!(search_impl(
        &db,
        &first,
        "沈砚\" OR *",
        SearchScope::All,
        None,
        None,
        None
    )
    .unwrap()
    .hits
    .is_empty());
    novel_chapter_save_content_impl(&db, &id, "沈砚已经修订".into()).unwrap();
    assert!(matches!(
        search_impl(
            &db,
            &first,
            "沈砚",
            SearchScope::All,
            page.next_cursor.as_deref(),
            None,
            None,
        ),
        Err(AppError::Conflict(_))
    ));
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM workspace_resource_links WHERE id='search-link'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(search_document_impl(&db, &first, "note", "search-note").is_err());
    assert!(search_impl(
        &db,
        &first,
        "笔记正文",
        SearchScope::Materials,
        None,
        None,
        None
    )
    .unwrap()
    .hits
    .is_empty());
}

#[test]
fn contentless_index_does_not_copy_body_and_rebind_removes_old_source() {
    let db = Db::open_in_memory().unwrap();
    let (mut conn, _) = index::open(&db).unwrap();
    let tx = conn.transaction().unwrap();
    index::bind_source(&tx, "first-profile").unwrap();
    let source = source::Source {
        key: "chapter:one".into(),
        kind: "chapter".into(),
        id: "one".into(),
        title: "题目".into(),
        stamp: "1".into(),
        bytes: 16,
        volume_id: None,
        volume_title: None,
        link_id: None,
        source_path: None,
        source_root_name: None,
        source_root_id: None,
    };
    index::put(
        &tx,
        "book",
        &source,
        "林深😀抵达旧城𰻞_",
        &content_sha256("林深😀抵达旧城𰻞_"),
    )
    .unwrap();
    for query in ["林", "林深", "旧城", "😀", "林深😀", "𰻞", "_"] {
        assert_eq!(
            index::candidates(&tx, "book", query, SearchScope::All, None)
                .unwrap()
                .len(),
            1,
            "{query}"
        );
    }
    let stored: Option<String> = tx
        .query_row("SELECT body FROM fts_tri", [], |r| r.get(0))
        .unwrap();
    assert!(
        stored.is_none(),
        "contentless FTS must not retain source bodies"
    );
    index::bind_source(&tx, "second-profile").unwrap();
    assert!(
        index::candidates(&tx, "book", "旧城", SearchScope::All, None)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn literal_evidence_handles_overlap_combining_marks_emoji_and_hit_cap() {
    let (hits, clipped) = evidence::find("a😀e\u{301}沈砚沈砚", "沈砚");
    assert!(!clipped);
    assert_eq!(hits.iter().map(|h| h.start).collect::<Vec<_>>(), vec![4, 6]);
    assert_eq!(evidence::find("哈哈哈", "哈哈").0.len(), 2);
    assert_eq!(evidence::find("clair AI RAID", "AI").0.len(), 1);
    let (hits, clipped) = evidence::find(&"沈".repeat(201), "沈");
    assert_eq!(hits.len(), 200);
    assert!(clipped);
}

#[test]
fn knowledge_private_ownership_is_not_granted_by_project_link() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE workspace_projects(id TEXT,kind TEXT,status TEXT);
         INSERT INTO workspace_projects VALUES('book','novel','active');
         CREATE TABLE knowledge_bases(id TEXT,kind TEXT,project_id TEXT,workspace_id TEXT);
         INSERT INTO knowledge_bases VALUES('owned','project','book',NULL),
           ('global','personal',NULL,NULL),('foreign','project','other',NULL);
         CREATE TABLE knowledge_documents(id TEXT,kb_id TEXT,title TEXT,content TEXT,
           content_hash TEXT,updated_at TEXT,status TEXT);
         CREATE TABLE knowledge_links(doc_id TEXT,target_kind TEXT,target_id TEXT);
         INSERT INTO knowledge_documents VALUES('ours','owned','本书资料','旧城','h','now','indexed'),
           ('shared','global','已关联资料','旧城','h','now','indexed'),
           ('private','foreign','外书私有','旧城','h','now','indexed'),
           ('unlinked','global','未关联资料','旧城','h','now','indexed');
         INSERT INTO knowledge_links VALUES('shared','project','book'),('private','project','book');"
    ).unwrap();
    assert!(source::read(&conn, "book", "document", "ours").is_ok());
    assert!(source::read(&conn, "book", "document", "shared").is_ok());
    assert!(source::read(&conn, "book", "document", "private").is_err());
    assert!(source::read(&conn, "book", "document", "unlinked").is_err());
    conn.execute(
        "DELETE FROM knowledge_links WHERE doc_id=?1",
        params!["shared"],
    )
    .unwrap();
    assert!(source::read(&conn, "book", "document", "shared").is_err());
}
