use super::super::{tests::Fixture, ImportInput, SCHEMA, SCHEMA_VERSION};
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::io::Cursor;

mod recovery;

fn specimen() -> ImportInput {
    let mut bytes = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2, 3)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    ImportInput {
        title: "Manual".into(),
        requirement: "Reference".into(),
        file_name: "ref.png".into(),
        base64: STANDARD.encode(bytes.into_inner()),
    }
}

fn make_scope(db: &Db) -> String {
    crate::commands::project_workspace::workspace_project_save_checked_impl(
        db,
        None,
        "Proposal project".into(),
        "development".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn parsed(action: serde_json::Value) -> Action {
    serde_json::from_value(action).unwrap()
}

fn make_session(service: &DesignProposalService<'_>, scope: Option<&str>) -> Detail {
    get_detail(
        service
            .write(
                scope,
                Action::CreateSession {
                    title: "Session".into(),
                    requirement: "Original".into(),
                },
            )
            .unwrap(),
    )
}

fn get_detail(value: Response) -> Detail {
    match value {
        Response::Detail { detail, .. } => detail,
        other => panic!("expected detail: {other:?}"),
    }
}

fn version_content() -> VersionInput {
    VersionInput {
        name: "Initial".into(),
        description: "Concept".into(),
        requirement: "Original".into(),
        visual_features: vec!["Light".into()],
        layout_description: "Top".into(),
        interaction_description: "Click".into(),
        source_type: SourceType::ManualImport,
        preview_ids: Vec::new(),
    }
}

#[test]
fn versions_remain_immutable_and_selection_does_not_follow_latest() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let db = Db::open_in_memory().unwrap();
    let service = DesignProposalService::new(&db, &store);
    assert!(
        matches!(service.read(None, Query::List { offset: None }).unwrap(),
        Response::List { sessions, has_more: false, read_only: false } if sessions.is_empty())
    );
    let initial = make_session(&service, None);
    let sid = initial.session.id;
    let create = parsed(serde_json::json!({
        "type":"createScheme","sessionId":sid,"expectedRevision":1,"name":"First","description":"immutable",
        "requirement":"Original","visualFeatures":["Light"],"layoutDescription":"Top",
        "interactionDescription":"Click","sourceType":"manual_import","previewIds":[]
    }));
    let first = get_detail(service.write(None, create).unwrap());
    let oldest = first.versions[0].id.clone();
    let scheme = first.schemes[0].id.clone();
    assert!(matches!(
        service.write(
            None,
            Action::SelectVersion {
                session_id: sid.clone(),
                expected_revision: 1,
                version_id: oldest.clone()
            }
        ),
        Err(AppError::Conflict(_))
    ));
    service
        .write(
            None,
            Action::SelectVersion {
                session_id: sid.clone(),
                expected_revision: 2,
                version_id: oldest.clone(),
            },
        )
        .unwrap();
    let mut newer = version_content();
    newer.name = "Second".into();
    let second = get_detail(
        service
            .write(
                None,
                Action::AppendVersion {
                    session_id: sid.clone(),
                    expected_revision: 3,
                    scheme_id: scheme,
                    parent_version_id: oldest.clone(),
                    input: newer,
                },
            )
            .unwrap(),
    );
    assert_eq!(
        second.session.selected_version_id.as_deref(),
        Some(oldest.as_str())
    );
    assert_eq!(second.versions.len(), 2);
    let latest = second
        .versions
        .iter()
        .find(|v| v.version == 2)
        .unwrap()
        .id
        .clone();
    let reopened_store = fixture.store();
    let reopened = DesignProposalService::new(&db, &reopened_store);
    match reopened
        .read(
            None,
            Query::Compare {
                session_id: sid.clone(),
                version_ids: vec![oldest.clone(), latest],
            },
        )
        .unwrap()
    {
        Response::Compare { versions, .. } => {
            assert_eq!(versions[0].description, "immutable");
            assert_eq!(versions[0].version, 1);
            assert_eq!(
                versions[1].parent_version_id.as_deref(),
                Some(oldest.as_str())
            );
        }
        other => panic!("expected comparison: {other:?}"),
    }
    let invalid = serde_json::json!({
        "type":"createScheme","sessionId":sid,"expectedRevision":4,"name":"Fake","description":"",
        "requirement":"","visualFeatures":[],"layoutDescription":"","interactionDescription":"",
        "sourceType":"ai_generated","previewIds":[]
    });
    assert!(serde_json::from_value::<Action>(invalid).is_err());
}

#[test]
fn scope_archive_and_confirmed_delete_do_not_remove_shared_images() {
    let _serial = super::super::tests::TEST_SERIAL.lock().unwrap();
    let fixture = Fixture::new();
    let store = fixture.store();
    let db = Db::open_in_memory().unwrap();
    let project = make_scope(&db);
    let service = DesignProposalService::new(&db, &store);
    let origin = store.import(&db, Some(&project), specimen()).unwrap();
    let foreign = store.import(&db, None, specimen()).unwrap();
    let created = make_session(&service, Some(&project));
    let sid = created.session.id;
    let mut bad = version_content();
    bad.preview_ids = vec![foreign.id];
    assert!(matches!(
        service.write(
            Some(&project),
            Action::CreateScheme {
                session_id: sid.clone(),
                expected_revision: 1,
                input: bad,
            }
        ),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        service.read(
            None,
            Query::Detail {
                session_id: sid.clone()
            }
        ),
        Err(AppError::NotFound(_))
    ));
    let mut good = version_content();
    good.preview_ids = vec![origin.id.clone()];
    let with_version = get_detail(
        service
            .write(
                Some(&project),
                Action::CreateScheme {
                    session_id: sid.clone(),
                    expected_revision: 1,
                    input: good,
                },
            )
            .unwrap(),
    );
    assert_eq!(with_version.schemes.len(), 1);
    assert_eq!(with_version.versions[0].preview_ids, [origin.id.clone()]);
    let other = make_session(&service, Some(&project)).session.id;
    let mut shared = version_content();
    shared.preview_ids = vec![origin.id.clone()];
    service
        .write(
            Some(&project),
            Action::CreateScheme {
                session_id: other.clone(),
                expected_revision: 1,
                input: shared,
            },
        )
        .unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        service
            .read(
                Some(&project),
                Query::Detail {
                    session_id: sid.clone()
                }
            )
            .unwrap(),
        Response::Detail {
            read_only: true,
            ..
        }
    ));
    assert!(matches!(
        service.write(
            Some(&project),
            Action::PrepareDelete {
                session_id: sid.clone(),
                expected_revision: 2
            }
        ),
        Err(AppError::Forbidden(_))
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id=?1",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        service.write(
            Some(&project),
            Action::DeleteSession {
                session_id: sid.clone(),
                expected_revision: 2,
                token: Uuid::new_v4().to_string(),
            }
        ),
        Err(AppError::Conflict(_))
    ));
    let confirmation = service
        .write(
            Some(&project),
            Action::PrepareDelete {
                session_id: sid.clone(),
                expected_revision: 2,
            },
        )
        .unwrap();
    let token = match confirmation {
        Response::DeleteConfirmation { token, .. } => token,
        _ => panic!("expected confirmation"),
    };
    assert!(matches!(
        service
            .write(
                Some(&project),
                Action::DeleteSession {
                    session_id: sid.clone(),
                    expected_revision: 2,
                    token
                }
            )
            .unwrap(),
        Response::Deleted { .. }
    ));
    assert!(matches!(
        service.read(Some(&project), Query::Detail { session_id: sid }),
        Err(AppError::NotFound(_))
    ));
    let still_linked = get_detail(
        service
            .read(Some(&project), Query::Detail { session_id: other })
            .unwrap(),
    );
    assert_eq!(still_linked.versions[0].preview_ids, [origin.id.clone()]);
    assert!(store.read_preview(Some(&project), &origin.id).is_ok());
}

#[test]
fn migration_upgrades_real_legacy_content_and_rolls_back_failure() {
    let _serial = super::super::tests::TEST_SERIAL.lock().unwrap();
    let fixture = Fixture::new();
    let store = fixture.store();
    let db = Db::open_in_memory().unwrap();
    let service = DesignProposalService::new(&db, &store);
    std::fs::create_dir_all(&store.directory).unwrap();
    let path = store.directory.join("index.sqlite3");
    let legacy = Connection::open(&path).unwrap();
    legacy.execute_batch(SCHEMA).unwrap();
    legacy.pragma_update(None, "user_version", 1).unwrap();
    let image = specimen();
    let bytes = STANDARD.decode(&image.base64).unwrap();
    let id = Uuid::new_v4().to_string();
    std::fs::write(store.directory.join(format!("{id}.png")), &bytes).unwrap();
    legacy.execute("INSERT INTO specimens(id,scope,title,requirement,file_name,mime,width,height,created_at,byte_count)
        VALUES(?1,'','legacy','','ref.png','image/png',2,3,'legacy',?2)", params![id,bytes.len() as i64]).unwrap();
    let version = |conn: &Connection| {
        conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap()
    };
    assert!(
        matches!(service.read(None,Query::List { offset:None }).unwrap(),Response::List{sessions,..} if sessions.is_empty())
    );
    assert_eq!(version(&legacy), 1);
    assert_eq!(store.read_preview(None, &id).unwrap().base64, image.base64);
    legacy
        .execute_batch("CREATE TABLE design_previews(broken TEXT)")
        .unwrap();
    assert!(service
        .write(
            None,
            Action::CreateSession {
                title: "Valid".into(),
                requirement: String::new()
            }
        )
        .is_err());
    assert_eq!(version(&legacy), 1);
    for name in [
        "design_sessions",
        "design_schemes",
        "design_scheme_versions",
    ] {
        let exists: bool = legacy
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name=?1)",
                [name],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!exists);
    }
    assert_eq!(store.read_preview(None, &id).unwrap().base64, image.base64);
    legacy.execute_batch("DROP TABLE design_previews").unwrap();
    make_session(&service, None);
    assert_eq!(version(&legacy), SCHEMA_VERSION);
    make_session(&service, None);
    assert_eq!(version(&legacy), SCHEMA_VERSION);
    assert_eq!(store.read_preview(None, &id).unwrap().base64, image.base64);
}

#[test]
fn same_revision_concurrent_edits_have_one_winner() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let db = Db::open_in_memory().unwrap();
    let service = DesignProposalService::new(&db, &store);
    let sid = make_session(&service, None).session.id;
    let start = std::sync::Barrier::new(2);
    let run = || {
        start.wait();
        service.write(
            None,
            Action::CreateScheme {
                session_id: sid.clone(),
                expected_revision: 1,
                input: version_content(),
            },
        )
    };
    let (a, b) = std::thread::scope(|threads| {
        let a = threads.spawn(&run);
        let b = threads.spawn(&run);
        (a.join().unwrap(), b.join().unwrap())
    });
    assert!(matches!(
        (&a, &b),
        (Ok(_), Err(AppError::Conflict(_))) | (Err(AppError::Conflict(_)), Ok(_))
    ));
    let final_detail = get_detail(
        service
            .read(None, Query::Detail { session_id: sid })
            .unwrap(),
    );
    assert_eq!(final_detail.session.revision, 2);
    assert_eq!(final_detail.schemes.len(), 1);
    assert_eq!(final_detail.versions.len(), 1);
}

#[test]
fn staged_preview_retries_are_scoped_and_promote_once_with_write_receipt() {
    let _serial = super::super::tests::TEST_SERIAL.lock().unwrap();
    let fixture = Fixture::new();
    let store = fixture.store();
    let db = Db::open_in_memory().unwrap();
    let service = DesignProposalService::new(&db, &store);
    let sid = make_session(&service, None).session.id;
    let other = make_session(&service, None).session.id;
    let upload = Uuid::new_v4().to_string();
    let image = store
        .stage_preview(&db, None, &sid, &upload, specimen())
        .unwrap();
    let replay = store
        .stage_preview(&db, None, &sid, &upload, specimen())
        .unwrap();
    assert_eq!(image.id, replay.id);
    let mut changed = specimen();
    changed.title = "Different".into();
    assert!(matches!(
        store.stage_preview(&db, None, &sid, &upload, changed),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        store.stage_preview(&db, None, &other, &upload, specimen()),
        Err(AppError::Conflict(_))
    ));
    assert!(store.list(None, None, None).unwrap().is_empty());
    assert!(matches!(
        store.read_preview(None, &image.id),
        Err(AppError::NotFound(_))
    ));

    let action = |session: &str, title: &str| {
        let mut input = version_content();
        input.name = title.into();
        input.preview_ids = vec![image.id.clone()];
        Action::CreateScheme {
            session_id: session.into(),
            expected_revision: 1,
            input,
        }
    };
    let receipt = Uuid::new_v4().to_string();
    assert!(matches!(
        service.write_with_receipt(None, Some(&receipt), action(&other, "Other")),
        Err(AppError::NotFound(_))
    ));
    let first = get_detail(
        service
            .write_with_receipt(None, Some(&receipt), action(&sid, "First"))
            .unwrap(),
    );
    let id = first.versions[0].id.clone();
    let reopened_store = fixture.store();
    let reopened = DesignProposalService::new(&db, &reopened_store);
    match reopened
        .write_with_receipt(None, Some(&receipt), action(&sid, "First"))
        .unwrap()
    {
        Response::Detail {
            detail,
            committed_version_id,
            replayed: true,
            ..
        } => {
            assert_eq!(committed_version_id.as_deref(), Some(id.as_str()));
            assert_eq!(detail.versions.len(), 1);
            assert_eq!(detail.session.revision, 2);
        }
        other => panic!("expected durable replay: {other:?}"),
    }
    assert!(matches!(
        reopened.write_with_receipt(None, Some(&receipt), action(&sid, "Different")),
        Err(AppError::Conflict(_))
    ));
    assert!(reopened_store.read_preview(None, &image.id).is_ok());
    // Promoted images are reusable in any other session of the same scope.
    assert!(reopened
        .write_with_receipt(
            None,
            Some(&Uuid::new_v4().to_string()),
            action(&other, "Shared")
        )
        .is_ok());
    reopened_store.clean_expired_previews(i64::MAX).unwrap();
    assert!(reopened_store.read_preview(None, &image.id).is_ok());
}

#[test]
fn expired_staging_cleanup_retries_and_preserves_history() {
    let _serial = super::super::tests::TEST_SERIAL.lock().unwrap();
    let fixture = Fixture::new();
    let store = fixture.store();
    let db = Db::open_in_memory().unwrap();
    let service = DesignProposalService::new(&db, &store);
    let sid = make_session(&service, None).session.id;
    let historical = store.import(&db, None, specimen()).unwrap();
    let upload = Uuid::new_v4().to_string();
    let pending = store
        .stage_preview(&db, None, &sid, &upload, specimen())
        .unwrap();
    let conn = store.open(true).unwrap().unwrap();
    conn.execute(
        "UPDATE design_preview_staging SET expires_at = 0 WHERE specimen_id = ?1",
        [&pending.id],
    )
    .unwrap();
    let mut input = version_content();
    input.preview_ids = vec![pending.id.clone()];
    assert!(matches!(
        service.write_with_receipt(
            None,
            Some(&Uuid::new_v4().to_string()),
            Action::CreateScheme {
                session_id: sid.clone(),
                expected_revision: 1,
                input
            }
        ),
        Err(AppError::Conflict(_))
    ));
    // A real unexpected disk object prevents unlink and leaves a recoverable claim.
    let path = store.directory.join(format!("{}.png", pending.id));
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    store.clean_expired_previews(1).unwrap();
    let state: String = conn
        .query_row(
            "SELECT state FROM design_preview_staging WHERE specimen_id=?1",
            [&pending.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "cleanup_pending");
    assert!(matches!(
        store.stage_preview(&db, None, &sid, &upload, specimen()),
        Err(AppError::Conflict(_))
    ));
    std::fs::remove_dir(&path).unwrap();
    fixture.store().clean_expired_previews(602).unwrap();
    assert!(!conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM specimens WHERE id=?1)",
            [&pending.id],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    assert!(store.read_preview(None, &historical.id).is_ok());
}

#[test]
fn v2_upgrade_preserves_legacy_sessions_and_concurrent_first_upgrade() {
    let fixture = Fixture::new();
    let store = fixture.store();
    std::fs::create_dir_all(&store.directory).unwrap();
    let legacy = Connection::open(store.directory.join("index.sqlite3")).unwrap();
    legacy.execute_batch(SCHEMA).unwrap();
    legacy.execute_batch(SCHEMA_V2).unwrap();
    legacy.pragma_update(None, "user_version", 2).unwrap();
    let id = Uuid::new_v4().to_string();
    legacy
        .execute(
            "INSERT INTO design_sessions(id,scope,title,requirement,revision,created_at,updated_at)
           VALUES (?1,'','Existing','',1,'past','past')",
            [&id],
        )
        .unwrap();
    let db = Db::open_in_memory().unwrap();
    let service = DesignProposalService::new(&db, &store);
    assert_eq!(
        get_detail(
            service
                .read(
                    None,
                    Query::Detail {
                        session_id: id.clone()
                    }
                )
                .unwrap()
        )
        .session
        .title,
        "Existing"
    );
    assert_eq!(super::preview_lifecycle::version(&legacy).unwrap(), 2);
    let start = std::sync::Barrier::new(2);
    let upgrade = || {
        start.wait();
        let other = fixture.store();
        let conn = other.open(true).unwrap().unwrap();
        super::preview_lifecycle::version(&conn).unwrap()
    };
    std::thread::scope(|threads| {
        let a = threads.spawn(&upgrade);
        let b = threads.spawn(&upgrade);
        assert_eq!(a.join().unwrap(), SCHEMA_VERSION);
        assert_eq!(b.join().unwrap(), SCHEMA_VERSION);
    });
    assert_eq!(
        get_detail(
            service
                .read(None, Query::Detail { session_id: id })
                .unwrap()
        )
        .session
        .revision,
        1
    );
    assert_eq!(
        legacy
            .query_row("SELECT count(*) FROM design_sessions", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(!legacy
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
}

#[test]
fn cleanup_after_successful_unlink_and_failed_metadata_delete_is_recoverable() {
    let _serial = super::super::tests::TEST_SERIAL.lock().unwrap();
    let fixture = Fixture::new();
    let store = fixture.store();
    let db = Db::open_in_memory().unwrap();
    let service = DesignProposalService::new(&db, &store);
    let sid = make_session(&service, None).session.id;
    let uuid = Uuid::new_v4().to_string();
    let staged = store
        .stage_preview(&db, None, &sid, &uuid, specimen())
        .unwrap();
    let conn = store.open(true).unwrap().unwrap();
    conn.execute(
        "UPDATE design_preview_staging SET expires_at=0 WHERE specimen_id=?1",
        [&staged.id],
    )
    .unwrap();
    conn.execute_batch(
        "CREATE TRIGGER fail_specimen_delete BEFORE DELETE ON specimens
        BEGIN SELECT RAISE(ABORT,'fixture blocked deletion'); END;",
    )
    .unwrap();
    assert!(store.clean_expired_previews(1).is_err());
    let path = store.directory.join(format!("{}.png", staged.id));
    assert!(!path.exists());
    let state: String = conn
        .query_row(
            "SELECT state FROM design_preview_staging WHERE upload_id=?1",
            [&uuid],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "cleanup_pending");
    conn.execute_batch("DROP TRIGGER fail_specimen_delete")
        .unwrap();
    fixture.store().clean_expired_previews(2).unwrap();
    let state: (String, Option<String>) = conn
        .query_row(
            "SELECT state,specimen_id FROM design_preview_staging WHERE upload_id=?1",
            [&uuid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, ("cleaned".into(), None));
    assert!(matches!(
        store.stage_preview(&db, None, &sid, &uuid, specimen()),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn cleanup_and_version_commit_never_publish_a_removed_preview() {
    let _serial = super::super::tests::TEST_SERIAL.lock().unwrap();
    let fixture = Fixture::new();
    let store = fixture.store();
    let db = Db::open_in_memory().unwrap();
    let service = DesignProposalService::new(&db, &store);
    let sid = make_session(&service, None).session.id;
    let upload = Uuid::new_v4().to_string();
    let asset = store
        .stage_preview(&db, None, &sid, &upload, specimen())
        .unwrap();
    let path = store.directory.join(format!("{}.png", asset.id));
    let start = std::sync::Barrier::new(2);
    let cleaner = fixture.store();
    let (commit, cleanup) = std::thread::scope(|threads| {
        let clean = threads.spawn(|| {
            start.wait();
            // The cleanup clock is deliberately advanced past the same lease.
            cleaner.clean_expired_previews(chrono::Utc::now().timestamp() + 2 * 24 * 60 * 60)
        });
        let commit = threads.spawn(|| {
            let mut input = version_content();
            input.preview_ids = vec![asset.id.clone()];
            start.wait();
            service.write_with_receipt(
                None,
                Some(&Uuid::new_v4().to_string()),
                Action::CreateScheme {
                    session_id: sid.clone(),
                    expected_revision: 1,
                    input,
                },
            )
        });
        (commit.join().unwrap(), clean.join().unwrap())
    });
    cleanup.unwrap();
    let saved = get_detail(
        service
            .read(None, Query::Detail { session_id: sid })
            .unwrap(),
    );
    if commit.is_ok() {
        assert!(path.is_file());
        assert_eq!(saved.versions[0].preview_ids, [asset.id]);
    } else {
        assert!(matches!(
            commit,
            Err(AppError::Conflict(_) | AppError::NotFound(_))
        ));
        assert!(!path.exists());
        assert!(saved.schemes.is_empty());
        assert!(saved.versions.is_empty());
        assert_eq!(saved.session.revision, 1);
    }
}
