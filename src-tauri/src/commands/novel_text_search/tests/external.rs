use super::*;
use crate::commands::novel_sources::{root, scan_lifecycle, NovelSourceRootDraft};
use std::{fs, path::PathBuf, sync::atomic::AtomicBool};

struct Fixture {
    db: Db,
    dir: PathBuf,
    book: String,
}

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("td-external-search-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let dir = fs::canonicalize(dir).unwrap();
        let db = Db::open(&dir.join("test.db")).unwrap();
        let book = project(&db, "外部搜索测试");
        Self { db, dir, book }
    }
    fn root(&self, name: &str) -> (String, PathBuf) {
        let path = self.dir.join(name);
        fs::create_dir(&path).unwrap();
        let root = root::save_root_impl(
            &self.db,
            &self.book,
            NovelSourceRootDraft {
                root_id: None,
                folder_path: path.to_string_lossy().into_owned(),
                role: None,
                enabled: None,
                recursive: None,
                max_depth: None,
                include_hidden: None,
                include_extensions: None,
                exclude_patterns: None,
            },
        )
        .unwrap();
        (root.id, path)
    }
    fn scan(&self, root: &str) -> crate::commands::novel_sources::NovelSourceScanRun {
        let id = uuid::Uuid::new_v4().to_string();
        self.db
            .with_transaction(|conn| {
                scan_lifecycle::queue_scan_in_conn(conn, &self.book, root, None, &id)
            })
            .unwrap();
        let scan = scan_lifecycle::run_scan_blocking(
            &self.db,
            &self.book,
            root,
            &id,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(scan.status, "succeeded");
        scan
    }
    fn search(
        &self,
        query: &str,
        root: Option<&str>,
        cursor: Option<&str>,
        limit: Option<u32>,
    ) -> SearchPage {
        search_with_external_root_impl(
            &self.db,
            &self.book,
            query,
            SearchScope::External,
            cursor,
            limit,
            None,
            root,
        )
        .unwrap()
    }
    fn file_id(&self, root: &str) -> String {
        self.db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT id FROM novel_source_files WHERE root_id=?1",
                    [root],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn external_is_project_authorized_readonly_and_keeps_other_index_scopes() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let f = Fixture::new();
    let (first, first_path) = f.root("作者原件");
    let (second, second_path) = f.root("参考资料");
    fs::write(first_path.join("a.md"), "沈砚第一次抵达").unwrap();
    fs::write(second_path.join("b.txt"), "沈砚沿途所见").unwrap();
    f.scan(&first);
    f.scan(&second);
    let chapter = chapter(&f.db, &f.book, "沈砚的当前正文");
    f.db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO notes(id,title,content,created_at,updated_at)
            VALUES('external-note','本书笔记','沈砚的笔记正文','now','now');
            INSERT INTO knowledge_bases(id,name,kind,created_at,updated_at)
            VALUES('external-kb','资料库','personal','now','now');
            INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,mime,
              size_bytes,content,content_hash,status,error,chunk_count,created_at,updated_at)
            VALUES('external-doc','external-kb','本书文档','text','imported','text/plain',30,
              '沈砚的文档正文','doc-hash','indexed','',0,'now','now');",
        )?;
        conn.execute(
            "INSERT INTO workspace_resource_links(id,project_id,kind,target,created_at,updated_at)
            VALUES('external-link',?1,'note','external-note','now','now')",
            [&f.book],
        )?;
        conn.execute(
            "INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,created_at)
            VALUES('external-doc-link','external-doc','project',?1,'now')",
            [&f.book],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        search_impl(&f.db, &f.book, "沈砚", SearchScope::All, None, None, None)
            .unwrap()
            .hits
            .len(),
        3
    );
    let all = f.search("沈砚", None, None, None);
    assert_eq!(all.hits.len(), 2);
    assert!(all.hits.iter().all(|hit| hit.kind == "external"));
    let original = all
        .hits
        .iter()
        .find(|hit| hit.source_root_id.as_deref() == Some(&first))
        .unwrap();
    assert_eq!(original.source_path.as_deref(), Some("a.md"));
    assert_eq!(original.source_root_name.as_deref(), Some("作者原件"));
    assert_eq!(
        search_document_impl(&f.db, &f.book, "external", &original.id)
            .unwrap()
            .content,
        "沈砚第一次抵达"
    );
    let other = project(&f.db, "另一本书");
    assert!(search_document_impl(&f.db, &other, "external", &original.id).is_err());
    assert!(search_with_external_root_impl(
        &f.db,
        &other,
        "沈砚",
        SearchScope::External,
        None,
        None,
        None,
        Some(&first)
    )
    .is_err());
    assert!(search_with_external_root_impl(
        &f.db,
        &f.book,
        "沈砚",
        SearchScope::All,
        None,
        None,
        None,
        Some(&first)
    )
    .is_err());
    assert_eq!(f.search("沈砚", Some(&first), None, None).hits.len(), 1);
    let (index, _) = index::open(&f.db).unwrap();
    let keys: Vec<String> = index
        .prepare("SELECT source_key FROM documents WHERE project_id=?1")
        .unwrap()
        .query_map([&f.book], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for key in [
        format!("chapter:{chapter}"),
        "note:external-note".into(),
        "document:external-doc".into(),
        format!("external:{}", f.file_id(&second)),
    ] {
        assert!(keys.contains(&key), "{key}");
    }
    assert_eq!(
        search_impl(
            &f.db,
            &f.book,
            "沈砚",
            SearchScope::Materials,
            None,
            None,
            None
        )
        .unwrap()
        .hits
        .len(),
        2
    );
    assert_eq!(f.search("沈砚", None, None, None).hits.len(), 2);
    f.db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&f.book],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(f.search("沈砚", None, None, None).hits.len(), 2);
    assert_eq!(
        fs::read_to_string(first_path.join("a.md")).unwrap(),
        "沈砚第一次抵达"
    );
    assert!(f
        .db
        .with_transaction(|conn| scan_lifecycle::queue_scan_in_conn(
            conn,
            &f.book,
            &first,
            None,
            "archived-scan"
        ))
        .is_err());
}

#[test]
fn changed_moved_deleted_and_disabled_sources_cannot_return_stale_hits() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let f = Fixture::new();
    let (root, path) = f.root("原件");
    let file = path.join("a.txt");
    fs::write(&file, "a😀沈砚，沈砚，沈砚").unwrap();
    f.scan(&root);
    let first = f.search("沈砚", None, None, Some(1));
    assert_eq!(first.hits[0].start_scalar, 2);
    assert!(first.has_more);
    let second = f.search("沈砚", None, first.next_cursor.as_deref(), Some(1));
    assert_eq!(second.hits[0].start_scalar, 5);
    let id = first.hits[0].id.clone();
    let old_time = fs::metadata(&file).unwrap().modified().unwrap();
    // Same bytes/time/identity still require a full hash check on every external query.
    fs::write(&file, "a😀李明，李明，李明").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(old_time)
        .unwrap();
    let changed = f.search("沈砚", None, None, None);
    assert!(changed.hits.is_empty() && changed.truncated && changed.warning.is_some());
    assert!(search_document_impl(&f.db, &f.book, "external", &id).is_err());
    assert!(search_with_external_root_impl(
        &f.db,
        &f.book,
        "沈砚",
        SearchScope::External,
        first.next_cursor.as_deref(),
        None,
        None,
        None
    )
    .is_err());
    // Force the normal incremental scan to notice the timestamp change.
    fs::OpenOptions::new()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(old_time + std::time::Duration::from_secs(2))
        .unwrap();
    f.scan(&root);
    assert_eq!(f.search("李明", None, None, None).hits.len(), 3);
    assert!(f.search("沈砚", None, None, None).hits.is_empty());
    fs::rename(&file, path.join("moved.txt")).unwrap();
    assert!(f.search("李明", None, None, None).hits.is_empty());
    assert!(search_document_impl(&f.db, &f.book, "external", &id).is_err());
    f.scan(&root);
    let moved = f.search("李明", None, None, None);
    assert_eq!(moved.hits[0].source_path.as_deref(), Some("moved.txt"));
    let moved_id = moved.hits[0].id.clone();
    f.db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_source_root_settings SET enabled=0 WHERE id=?1",
            [&root],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(f.search("李明", None, None, None).hits.is_empty());
    assert!(search_document_impl(&f.db, &f.book, "external", &moved_id).is_err());
    f.db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_source_root_settings SET enabled=1 WHERE id=?1",
            [&root],
        )?;
        Ok(())
    })
    .unwrap();
    fs::remove_file(path.join("moved.txt")).unwrap();
    assert!(f.search("李明", None, None, None).hits.is_empty());
    assert!(search_document_impl(&f.db, &f.book, "external", &moved_id).is_err());
    root::delete_root_impl(&f.db, &f.book, &root).unwrap();
    assert!(f.search("李明", None, None, None).hits.is_empty());
}

#[test]
fn default_incremental_scan_upgrades_legacy_identity_and_size_is_bounded() {
    let _serial = SEARCH_TEST_GATE.lock().unwrap();
    let f = Fixture::new();
    let (root, path) = f.root("旧扫描");
    fs::write(path.join("a.txt"), "沈砚的原件").unwrap();
    f.scan(&root);
    let id = f.file_id(&root);
    f.db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_source_files SET file_identity=NULL WHERE id=?1",
            [&id],
        )?;
        Ok(())
    })
    .unwrap();
    let old = f.search("沈砚", None, None, None);
    assert!(old.hits.is_empty() && old.warning.is_some());
    let upgrade = f.scan(&root);
    assert!(
        upgrade.bytes_read > 0,
        "old identity-free rows must be read by the default scan"
    );
    assert_eq!(f.search("沈砚", None, None, None).hits.len(), 1);
    let unchanged = f.scan(&root);
    assert_eq!(
        unchanged.bytes_read, 0,
        "identity-aware incremental scans preserve their fast path"
    );
    fs::write(path.join("new.md"), "尚未扫描的新原件").unwrap();
    assert!(f.search("新原件", None, None, None).hits.is_empty());
    f.scan(&root);
    assert_eq!(f.search("新原件", None, None, None).hits.len(), 1);
    fs::File::create(path.join("huge.txt"))
        .unwrap()
        .set_len(crate::commands::novel_sources::MAX_SOURCE_FILE_BYTES + 1)
        .unwrap();
    f.scan(&root);
    let page = f.search("沈砚", None, None, None);
    assert_eq!(page.hits.len(), 1);
    assert!(page.truncated && page.warning.is_some());
    assert!(super::super::budget(Instant::now(), MAX_READ_BYTES + 1).is_err());
    let valid = search_document_impl(&f.db, &f.book, "external", &id).unwrap();
    fs::rename(path.join("a.txt"), path.join("old.txt")).unwrap();
    fs::write(path.join("a.txt"), &valid.content).unwrap();
    assert!(
        search_document_impl(&f.db, &f.book, "external", &id).is_err(),
        "same-path replacement has a new identity"
    );
}
