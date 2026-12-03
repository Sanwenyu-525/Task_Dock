use super::*;

fn temp_root(label: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("td-resource-{label}-{}", Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn categories_are_fixed_and_have_no_duplicate_ids() {
    let all = Category::all();
    assert_eq!(all.len(), 3);
    assert_eq!(all.iter().copied().collect::<HashSet<_>>().len(), 3);
}

#[test]
fn temporary_scan_only_selects_stale_shelf_owned_part_files() {
    let root = temp_root("shelf-temp");
    for sub in ["files", "images", "thumbs"] {
        fs::create_dir_all(root.join(sub)).unwrap();
    }
    let stale = root
        .join("files")
        .join(format!("{}.bin.part", Uuid::new_v4()));
    fs::write(&stale, b"stale-part").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&stale)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(48 * 60 * 60))
        .unwrap();
    let recent = root
        .join("images")
        .join(format!("{}.png.part", Uuid::new_v4()));
    fs::write(&recent, b"recent-part").unwrap();
    fs::write(root.join("files/not-owned.part"), b"unknown").unwrap();
    fs::write(
        root.join("thumbs/00000000-0000-0000-0000-000000000001.png"),
        b"complete-thumb",
    )
    .unwrap();

    let scan = scan_shelf_temporaries(&root).unwrap();
    assert_eq!(scan.candidates.len(), 1);
    assert_eq!(
        scan.candidates[0].name,
        format!("files/{}", stale.file_name().unwrap().to_string_lossy())
    );
    assert_eq!(scan.protected, 1);
    assert_eq!(scan.known_files, 2);
    assert_eq!(
        scan.known_bytes,
        b"stale-part".len() as u64 + b"recent-part".len() as u64
    );
    assert!(!scan.incomplete);

    let _ = fs::remove_dir_all(root);
}

#[test]
fn temporary_scan_limit_is_marked_incomplete() {
    let root = temp_root("shelf-temp-limit");
    fs::create_dir_all(root.join("files")).unwrap();
    let scan =
        scan_shelf_temporary_directory(&root, "files", MAX_SCAN_ENTRIES, Duration::ZERO).unwrap();
    assert!(scan.incomplete);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn temporary_deletion_revalidates_stale_candidate() {
    let root = temp_root("shelf-temp-delete");
    fs::create_dir_all(root.join("files")).unwrap();
    let path = root
        .join("files")
        .join(format!("{}.bin.part", Uuid::new_v4()));
    fs::write(&path, b"stale-part").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(48 * 60 * 60))
        .unwrap();
    let scan = scan_shelf_temporaries(&root).unwrap();
    assert_eq!(scan.candidates.len(), 1);

    let outcome = delete_shelf_temporary(&root, &scan.candidates[0]).unwrap();
    #[cfg(windows)]
    {
        assert!(
            matches!(outcome, DeleteOutcome::Deleted(bytes) if bytes == b"stale-part".len() as u64)
        );
        assert!(!path.exists());
    }
    #[cfg(not(windows))]
    {
        assert!(matches!(outcome, DeleteOutcome::Skipped));
        assert!(path.exists());
    }
    let _ = fs::remove_dir_all(root);
}

#[test]
fn temporary_candidate_name_requires_canonical_uuid_and_owned_extension() {
    let id = Uuid::new_v4().to_string();
    assert!(is_owned_shelf_part_name(
        "thumbs",
        &format!("{id}.png.part")
    ));
    assert!(is_owned_shelf_part_name("files", &format!("{id}.part")));
    assert!(!is_owned_shelf_part_name("files", "not-an-id.png.part"));
    assert!(!is_owned_shelf_part_name(
        "thumbs",
        &format!("{id}.png.tmp")
    ));
    assert!(!is_owned_shelf_part_name(
        "images",
        &format!("{id}.some.ext.part")
    ));
    assert!(!is_owned_shelf_part_name(
        "thumbs",
        &format!("{id}.bin.part")
    ));
    assert!(!is_owned_shelf_part_name(
        "thumbs",
        "00000000-0000-0000-0000-000000000001.png.part"
    ));
}

#[test]
fn preview_and_candidate_types_keep_only_server_side_identity() {
    let candidate = Candidate {
        owner: Owner::Shelf,
        name: "00000000-0000-0000-0000-000000000001.png".into(),
        size: 8,
        modified_ns: 10,
        file_identity: 12,
    };
    assert_eq!(candidate.name, "00000000-0000-0000-0000-000000000001.png");
    let json = serde_json::to_value(Category::OrphanThumbnails).unwrap();
    assert_eq!(json, "orphan_thumbnails");
}

#[test]
fn result_classification_does_not_count_missing_files_as_successful_deletions() {
    assert_eq!(classify(0, 1, 0, 1), "skipped");
    assert_eq!(classify(0, 0, 1, 1), "failed");
    assert_eq!(classify(1, 1, 0, 2), "partial");
}

#[test]
fn concurrent_resource_job_returns_busy_immediately() {
    let state = ResourceCleanupState::default();
    let _guard = state.executing.lock().unwrap();
    assert!(matches!(
        state.try_begin_job(),
        Err(AppError::Conflict(code)) if code == "CLEANUP_BUSY"
    ));
}

#[test]
fn protected_or_skipped_category_keeps_execution_report_partial() {
    let category = result(
        Category::Temporary,
        "partial",
        0,
        0,
        0,
        0,
        1,
        0,
        Some("TEMP_SOURCES_PROTECTED".into()),
        None,
    );
    assert_eq!(overall_status(&[category]), "partial");
}

#[test]
fn preview_is_single_use_and_expired_records_are_rejected() {
    let previews = Mutex::new(HashMap::new());
    let id = "one-shot".to_string();
    let mut categories = HashMap::new();
    categories.insert(
        Category::Tts,
        PlannedCategory {
            candidates: Vec::new(),
            skipped_files: 0,
            protected_files: 0,
            incomplete: false,
            error_code: None,
        },
    );
    previews.lock().unwrap().insert(
        id.clone(),
        PreviewRecord {
            expires: Instant::now() + PREVIEW_TTL,
            categories,
        },
    );
    assert!(consume_preview(&previews, &id, &[Category::Tts]).is_ok());
    assert!(consume_preview(&previews, &id, &[Category::Tts]).is_err());

    previews.lock().unwrap().insert(
        id.clone(),
        PreviewRecord {
            expires: Instant::now() - Duration::from_secs(1),
            categories: HashMap::from([(
                Category::Tts,
                PlannedCategory {
                    candidates: Vec::new(),
                    skipped_files: 0,
                    protected_files: 0,
                    incomplete: false,
                    error_code: None,
                },
            )]),
        },
    );
    assert!(consume_preview(&previews, &id, &[Category::Tts]).is_err());
    assert!(!previews.lock().unwrap().contains_key(&id));
}

#[test]
fn clipboard_thumbnail_scan_is_limited_to_thumbs_and_fails_closed_on_db_error() {
    let root = temp_root("thumb-scan");
    fs::create_dir_all(root.join("thumbs")).unwrap();
    fs::create_dir_all(root.join("images")).unwrap();
    let id = Uuid::new_v4().to_string();
    fs::write(root.join("thumbs").join(format!("{id}.png")), b"thumb").unwrap();
    fs::write(root.join("images").join(format!("{id}.png")), b"original").unwrap();
    let db = Db::open_in_memory().unwrap();

    let scan = scan_clipboard_thumbnails(&db, &root).unwrap();
    assert_eq!(scan.candidates.len(), 1);
    assert_eq!(scan.known_files, 1);
    assert_eq!(scan.known_bytes, 5);
    assert_eq!(scan.candidates[0].name, format!("{id}.png"));

    db.with_conn(|conn| {
        conn.execute_batch("DROP TABLE clipboard_assets;")?;
        Ok(())
    })
    .unwrap();
    assert!(scan_clipboard_thumbnails(&db, &root).is_err());
    assert!(root.join("thumbs").join(format!("{id}.png")).exists());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn thumbnail_scan_limit_is_marked_incomplete() {
    let root = temp_root("thumb-scan-limit");
    fs::create_dir_all(root.join("thumbs")).unwrap();
    fs::write(
        root.join("thumbs").join(format!("{}.png", Uuid::new_v4())),
        b"a",
    )
    .unwrap();
    fs::write(
        root.join("thumbs").join(format!("{}.png", Uuid::new_v4())),
        b"b",
    )
    .unwrap();
    let scan = scan_thumbnail_directory_with_limits(
        &root,
        Owner::Clipboard,
        |_| false,
        1,
        Duration::from_secs(1),
    )
    .unwrap();
    assert_eq!(scan.candidates.len(), 1);
    assert!(scan.incomplete);
    assert_eq!(scan.known_files, 1);
    assert_eq!(scan.known_bytes, 1);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn clipboard_thumbnail_reference_added_after_preview_prevents_delete() {
    let root = temp_root("thumb-ref-race");
    fs::create_dir_all(root.join("thumbs")).unwrap();
    let id = Uuid::new_v4().to_string();
    let path = root.join("thumbs").join(format!("{id}.png"));
    fs::write(&path, b"thumb").unwrap();
    let db = Db::open_in_memory().unwrap();
    let scan = scan_clipboard_thumbnails(&db, &root).unwrap();
    let candidate = scan.candidates.into_iter().next().unwrap();

    // 在 preview 与 execute 之间登记新引用；执行端的 IMMEDIATE transaction 必须重查。
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO clipboard_items (id, kind, content_hash, created_at, last_seen_at) VALUES (?1,'image',?2,'now','now')",
                rusqlite::params![id, format!("hash-{id}")],
            )?;
            conn.execute(
                "INSERT INTO clipboard_assets (id, item_id, role, path, created_at) VALUES (?1,?2,'thumb',?3,'now')",
                rusqlite::params![Uuid::new_v4().to_string(), id, format!("thumbs/{id}.png")],
            )?;
            Ok(())
        }).unwrap();

    assert!(matches!(
        delete_clipboard_thumbnail(&db, &root, &candidate).unwrap(),
        DeleteOutcome::Skipped
    ));
    assert!(path.exists(), "执行时新增的数据库引用必须保护缩略图");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn clipboard_thumbnail_delete_fails_closed_when_reference_query_fails() {
    let root = temp_root("thumb-delete-query-fail");
    fs::create_dir_all(root.join("thumbs")).unwrap();
    let id = Uuid::new_v4().to_string();
    let path = root.join("thumbs").join(format!("{id}.png"));
    fs::write(&path, b"thumb").unwrap();
    let db = Db::open_in_memory().unwrap();
    let scan = scan_clipboard_thumbnails(&db, &root).unwrap();
    let candidate = scan.candidates.into_iter().next().unwrap();
    db.with_conn(|conn| {
        conn.execute_batch("DROP TABLE clipboard_assets;")?;
        Ok(())
    })
    .unwrap();

    assert!(delete_clipboard_thumbnail(&db, &root, &candidate).is_err());
    assert!(path.exists(), "引用复查失败必须保留文件");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn thumbnail_replacement_with_same_size_and_mtime_is_not_the_previewed_file() {
    let root = temp_root("thumb-replaced");
    let thumbs = root.join("thumbs");
    fs::create_dir_all(&thumbs).unwrap();
    let id = Uuid::new_v4().to_string();
    let path = thumbs.join(format!("{id}.png"));
    fs::write(&path, b"same-size").unwrap();
    let scan = scan_thumbnail_directory(&root, Owner::Clipboard, |_| false).unwrap();
    let candidate = scan.candidates.into_iter().next().unwrap();
    let old_modified = fs::metadata(&path).unwrap().modified().unwrap();

    let replaced = thumbs.join("replacement.tmp");
    fs::rename(&path, &replaced).unwrap();
    fs::write(&path, b"same-size").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(old_modified)
        .unwrap();

    assert!(verified_file(
        &root,
        &candidate.name,
        candidate.size,
        candidate.modified_ns,
        candidate.file_identity,
    )
    .unwrap()
    .is_none());
    let db = Db::open_in_memory().unwrap();
    assert!(matches!(
        delete_clipboard_thumbnail(&db, &root, &candidate).unwrap(),
        DeleteOutcome::Skipped
    ));
    assert!(path.exists());
    let _ = fs::remove_dir_all(root);
}
