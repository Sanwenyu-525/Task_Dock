use super::*;
use serde_json::json;

fn fixture() -> (Db, PathBuf, ComponentSource) {
    let root = std::env::temp_dir().join(format!(
        "taskdock-component-assets-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(
        root.join("package.json"),
        r#"{"dependencies":{"react":"19"}}"#,
    )
    .unwrap();
    std::fs::write(root.join("tsconfig.json"), "{}").unwrap();
    let db = Db::open_in_memory().unwrap();
    let source = add_source_impl(&db, &root.to_string_lossy(), "global", None, None).unwrap();
    (db, root, source)
}

fn asset(name: &str) -> ScannedComponent {
    serde_json::from_value(json!({
        "id": format!("src/{name}.tsx#{name}"), "name": name, "exportName": name,
        "exportKind":"named", "relativeFilePath":format!("src/{name}.tsx"), "lineStart":1,
        "category":"unknown", "categoryOrigin":"detected", "description":"fixture",
        "propsTypeName":"Props", "props":[{"name":"label","type":"string","required":true,"description":null,"control":"text"}],
        "parseStatus":"complete", "contentHash":"hash", "previewMode":"metadata_only",
        "assetType":"react-component", "moduleGroup":"ui", "visibility":"public", "catalogScope":"reusable",
        "aliases":[name,"Alias"], "exportNames":[name,"Alias"], "diagnostics":[]
    })).unwrap()
}

fn commit(
    db: &Db,
    source: &ComponentSource,
    status: &str,
    name: &str,
    tokens: Vec<ScannedToken>,
) -> ScanCommitResult {
    let scan_id = format!("test-{}", uuid::Uuid::new_v4());
    register_scan_task(&scan_id, &source.id).unwrap();
    commit_scan_impl(
        db,
        ScanCommitPayload {
            source_id: source.id.clone(),
            project_id: None,
            scan_id,
            status: status.into(),
            files_seen: 1,
            files_parsed: 1,
            truncated: status == "partial",
            errors: vec![],
            components: vec![asset(name)],
            tokens,
            report: json!({"truncated":status == "partial","filesSeen":1}),
        },
    )
    .unwrap()
}

#[test]
fn first_partial_is_visible_but_never_replaces_a_published_complete_index() {
    let (db, root, source) = fixture();
    let first = commit(&db, &source, "partial", "First", vec![]);
    assert!(!first.preserved_previous_index);
    assert_eq!(
        load_source(&db, &source.id)
            .unwrap()
            .published_status
            .as_deref(),
        Some("partial")
    );
    commit(&db, &source, "succeeded", "Full", vec![]);
    let full = load_source(&db, &source.id).unwrap();
    let later = commit(&db, &source, "partial", "Incomplete", vec![]);
    assert!(later.preserved_previous_index);
    let latest = load_source(&db, &source.id).unwrap();
    assert_eq!(latest.scan_status, "partial");
    assert_eq!(latest.published_scan_id, full.published_scan_id);
    assert_eq!(latest.published_status.as_deref(), Some("complete"));
    assert!(latest.last_scan_report.unwrap()["truncated"]
        .as_bool()
        .unwrap());
    let rows = list_components_impl(&db, &source.id, None).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "Full");
    assert!(rows[0].metadata.aliases.contains(&"Alias".into()));
    assert_eq!(rows[0].props[0].description, "");
    assert_eq!(rows[0].content_hash, "hash");
    let scan_id = format!("test-{}", uuid::Uuid::new_v4());
    register_scan_task(&scan_id, &source.id).unwrap();
    let normalized = commit_scan_impl(
        &db,
        ScanCommitPayload {
            source_id: source.id.clone(),
            project_id: None,
            scan_id,
            status: "succeeded".into(),
            files_seen: 1,
            files_parsed: 1,
            truncated: true,
            errors: vec![],
            components: vec![asset("ForgedComplete")],
            tokens: vec![],
            report: JsonValue::Null,
        },
    )
    .unwrap();
    assert_eq!(normalized.status, "partial");
    assert!(normalized.preserved_previous_index);
    assert!(root.starts_with(std::env::temp_dir()));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn token_definition_identity_deduplicates_root_tokens_and_preserves_other_files() {
    let (db, root, source) = fixture();
    let token = |path: &str, value: &str| {
        serde_json::from_value(json!({
            "tokenName":"--accent", "category":"color", "rawValue":value, "themeName":null,
            "relativeFilePath":path, "line":1, "contentHash":"hash"
        }))
        .unwrap()
    };
    commit(
        &db,
        &source,
        "succeeded",
        "Card",
        vec![
            token("a.css", "red"),
            token("a.css", "blue"),
            token("b.css", "green"),
        ],
    );
    let rows = list_tokens_impl(&db, &source.id, None).unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().any(|row| row.raw_value == "blue"));
    assert!(rows.iter().any(|row| row.raw_value == "green"));
    assert!(root.starts_with(std::env::temp_dir()));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn waiting_partial_rechecks_publication_after_another_connection_commits_complete() {
    let (temporary_db, root, _) = fixture();
    drop(temporary_db);
    let db = Db::open(&root.join("index.sqlite")).unwrap();
    let source = add_source_impl(&db, &root.to_string_lossy(), "global", None, None).unwrap();
    commit(&db, &source, "partial", "Initial", vec![]);
    db.with_conn(|conn| {
        conn.busy_timeout(Duration::from_secs(30))?;
        Ok(())
    })
    .unwrap();
    let other_process = db.open_worker_connection().unwrap();
    other_process.execute_batch("BEGIN IMMEDIATE").unwrap();
    let scan_id = format!("test-{}", uuid::Uuid::new_v4());
    let task = register_scan_task(&scan_id, &source.id).unwrap();
    let payload = ScanCommitPayload {
        source_id: source.id.clone(),
        project_id: None,
        scan_id,
        status: "partial".into(),
        files_seen: 1,
        files_parsed: 1,
        truncated: true,
        errors: vec![],
        components: vec![asset("LatePartial")],
        tokens: vec![],
        report: JsonValue::Null,
    };
    std::thread::scope(|scope| {
        let db_ref = &db;
        let waiting = scope.spawn(move || commit_scan_impl(db_ref, payload));
        // 状态屏障确认 partial 已读过旧摘要并准备提交；外部写锁阻止它进入事务。
        let deadline = Instant::now() + Duration::from_secs(10);
        while task.state.load(Ordering::SeqCst) != SCAN_TASK_COMMITTING {
            if Instant::now() > deadline {
                other_process.execute_batch("ROLLBACK").unwrap();
                panic!("partial 未到达提交屏障");
            }
            std::thread::yield_now();
        }
        other_process
            .execute(
                "UPDATE component_entries SET name = 'ConcurrentFull' WHERE source_id = ?1",
                [&source.id],
            )
            .unwrap();
        other_process.execute("UPDATE component_sources SET published_status = 'complete', published_scan_id = 'concurrent-full' WHERE id = ?1", [&source.id]).unwrap();
        other_process.execute_batch("COMMIT").unwrap();
        assert!(waiting.join().unwrap().unwrap().preserved_previous_index);
    });
    let rows = list_components_impl(&db, &source.id, None).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "ConcurrentFull");
    assert_eq!(
        load_source(&db, &source.id)
            .unwrap()
            .published_scan_id
            .as_deref(),
        Some("concurrent-full")
    );
    drop(other_process);
    drop(db);
    assert!(root.starts_with(std::env::temp_dir()));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn migration_131_preserves_legacy_indexes_and_normalizes_duplicate_null_theme_tokens() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    let source = include_str!("../db/migrations/part_03.rs");
    let legacy = source
        .split_once("CREATE TABLE component_sources (")
        .unwrap()
        .1
        .split_once("\"#,")
        .unwrap()
        .0;
    conn.execute_batch(&format!("CREATE TABLE component_sources ({legacy}"))
        .unwrap();
    conn.execute_batch("INSERT INTO component_sources(id,name,source_kind,scope,project_id,root_path,created_at,updated_at) VALUES ('a','A','local_project','project','A','D:/same','now','now');
      INSERT INTO component_tokens(id,source_id,token_name,raw_value,relative_file_path,updated_at) VALUES ('old','a','--x','red','a.css','1'),('new','a','--x','blue','a.css','2');
      INSERT INTO component_tokens(id,source_id,token_name,raw_value,relative_file_path,line,updated_at) VALUES ('local','a','--x','green','a.css',2,'2');").unwrap();
    conn.execute_batch(include_str!("schema.sql")).unwrap();
    conn.execute_batch("INSERT INTO component_sources(id,name,source_kind,scope,project_id,root_path,created_at,updated_at) VALUES ('b','B','local_project','project','B','D:/same','now','now');").unwrap();
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM component_tokens", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 2);
    let value: String = conn
        .query_row(
            "SELECT raw_value FROM component_tokens WHERE id = 'new'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(value, "blue");
    let selector: String = conn
        .query_row(
            "SELECT selector FROM component_tokens WHERE id = 'new'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(selector, "<legacy-unresolved>");
    conn.execute_batch("INSERT INTO component_tokens(id,source_id,token_name,raw_value,relative_file_path,updated_at) VALUES ('backup1','a','--restore','red','a.css','3'),('backup2','a','--restore','blue','a.css','4');").unwrap();
    let restored: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM component_tokens WHERE token_name = '--restore'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(restored, 1);
}
