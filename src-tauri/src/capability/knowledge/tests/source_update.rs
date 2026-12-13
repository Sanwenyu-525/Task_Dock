//! 确认更新、乐观并发、事务回滚与旧入口确认旁路回归。

use super::source_freshness::Fixture;
use super::*;

fn update(fixture: &Fixture, check: &KnowledgeSourceCheck) -> AppResult<KnowledgeDocument> {
    update_document_from_source_impl(
        &fixture.db,
        &fixture.data,
        &fixture.id,
        check.source_hash.as_deref().unwrap(),
        &check.indexed_hash,
        None,
    )
}

#[test]
fn confirmed_update_replaces_content_hash_chunks_and_search_in_one_snapshot() {
    let fixture = Fixture::new("reference");
    let content = "NewSource".repeat(600);
    std::fs::write(&fixture.file, &content).unwrap();
    let check = fixture.check();
    let updated = update(&fixture, &check).unwrap();
    let detail = get_document_impl(&fixture.db, &fixture.id, None).unwrap();
    let chunks = get_document_chunks_impl(&fixture.db, &fixture.id, None, 0, 100).unwrap();
    assert_eq!(detail.content, content);
    assert_eq!(updated.content_hash, content_hash(content.as_bytes()));
    assert_eq!(updated.size_bytes, content.len() as i64);
    assert_eq!(updated.status, "indexed");
    assert_eq!(
        updated.indexed_at.as_deref(),
        Some(updated.updated_at.as_str())
    );
    assert_eq!(chunks.chunks.len() as i64, updated.chunk_count);
    for (chunk, (offset, expected)) in chunks.chunks.iter().zip(chunk_text(&content)) {
        assert_eq!(chunk.content, expected);
        assert_eq!(chunk.start_offset, offset as i64);
    }
    assert_eq!(
        search_impl(&fixture.db, "Before", &[], None, None, 10, 0)
            .unwrap()
            .total,
        0
    );
    assert!(
        search_impl(&fixture.db, "NewSource", &[], None, None, 10, 0)
            .unwrap()
            .total
            > 0
    );
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Current);
}

#[test]
fn failed_chunk_insert_rolls_back_content_metadata_chunks_and_knowledge_base_time() {
    let fixture = Fixture::new("reference");
    std::fs::write(&fixture.file, "After").unwrap();
    let check = fixture.check();
    let before = fixture.snapshot();
    let kb_before = get_base_impl(&fixture.db, &fixture.kb_id, None)
        .unwrap()
        .base
        .updated_at;
    fixture.execute("CREATE TRIGGER reject_updated_chunk BEFORE INSERT ON knowledge_chunks BEGIN SELECT RAISE(ABORT,'test index failure'); END;");
    assert!(update(&fixture, &check).is_err());
    assert_eq!(fixture.snapshot(), before);
    assert_eq!(
        get_base_impl(&fixture.db, &fixture.kb_id, None)
            .unwrap()
            .base
            .updated_at,
        kb_before
    );
}

#[test]
fn confirmation_is_rejected_after_source_or_snapshot_changes_and_never_writes() {
    let fixture = Fixture::new("reference");
    std::fs::write(&fixture.file, "After").unwrap();
    let check = fixture.check();
    let before = fixture.snapshot();
    std::fs::write(&fixture.file, "ChangedAgain").unwrap();
    assert!(matches!(
        update(&fixture, &check),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(fixture.snapshot(), before);
    let mut current = fixture.check();
    current.indexed_hash = "untrusted-client-hash".into();
    assert!(matches!(
        update(&fixture, &current),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(fixture.snapshot(), before);
    std::fs::remove_file(&fixture.file).unwrap();
    assert!(update(&fixture, &check).is_err());
    assert_eq!(fixture.snapshot(), before);
}

#[test]
fn imported_update_reads_only_registered_managed_copy() {
    let fixture = Fixture::new("imported");
    std::fs::write(&fixture.file, "OriginalChanged").unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Current);
    std::fs::write(fixture.managed(), "ManagedChanged").unwrap();
    update(&fixture, &fixture.check()).unwrap();
    assert_eq!(
        get_document_impl(&fixture.db, &fixture.id, None)
            .unwrap()
            .content,
        "ManagedChanged"
    );
    assert_eq!(
        std::fs::read_to_string(&fixture.file).unwrap(),
        "OriginalChanged"
    );
}

#[test]
fn source_check_and_update_enforce_project_visibility() {
    let fixture = Fixture::new("reference");
    std::fs::write(&fixture.file, "After").unwrap();
    let check = fixture.check();
    assert!(matches!(
        check_document_source_impl(
            &fixture.db,
            &fixture.data,
            &fixture.id,
            Some("other-project")
        ),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        update_document_from_source_impl(
            &fixture.db,
            &fixture.data,
            &fixture.id,
            check.source_hash.as_deref().unwrap(),
            &check.indexed_hash,
            Some("other-project")
        ),
        Err(AppError::NotFound(_))
    ));
    assert_eq!(
        get_document_impl(&fixture.db, &fixture.id, None)
            .unwrap()
            .content,
        "Before"
    );
}

#[test]
fn failed_source_documents_recover_using_current_reindex_or_confirmed_update() {
    let fixture = Fixture::new("reference");
    std::fs::remove_file(&fixture.file).unwrap();
    assert!(reindex_document_impl(&fixture.db, &fixture.data, &fixture.id).is_err());
    std::fs::write(&fixture.file, "Before").unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Current);
    assert_eq!(
        reindex_document_impl(&fixture.db, &fixture.data, &fixture.id)
            .unwrap()
            .status,
        "indexed"
    );
    std::fs::remove_file(&fixture.file).unwrap();
    assert!(reindex_document_impl(&fixture.db, &fixture.data, &fixture.id).is_err());
    std::fs::write(&fixture.file, "After").unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Changed);
    assert_eq!(
        update(&fixture, &fixture.check()).unwrap().status,
        "indexed"
    );
}

#[test]
fn failed_source_diagnostic_update_rolls_back_chunk_deletion() {
    let fixture = Fixture::new("reference");
    let before = fixture.snapshot();
    fixture.execute("CREATE TRIGGER reject_failure BEFORE UPDATE ON knowledge_documents WHEN NEW.status='failed' BEGIN SELECT RAISE(ABORT,'test failure diagnostic'); END;");
    std::fs::remove_file(&fixture.file).unwrap();
    assert!(reindex_document_impl(&fixture.db, &fixture.data, &fixture.id).is_err());
    assert_eq!(fixture.snapshot(), before);
}

#[test]
fn repeated_file_import_cannot_bypass_source_confirmation() {
    for mode in ["reference", "imported"] {
        let fixture = Fixture::new(mode);
        let before = fixture.snapshot();
        std::fs::write(&fixture.file, "ReimportChanged").unwrap();
        let (report, id) = import_file_impl(
            &fixture.db,
            &fixture.data,
            &fixture.kb_id,
            fixture.file.to_str().unwrap(),
            mode,
            None,
        )
        .unwrap();
        assert_eq!(report.skipped, 1);
        if mode == "reference" {
            assert!(report.items[0].reason.contains("source_changed"));
        } else {
            assert!(report.items[0].reason.contains("托管副本"));
            assert_eq!(fixture.check().status, KnowledgeSourceStatus::Current);
        }
        assert_eq!(report.documents[0].id, fixture.id);
        assert!(id.is_none());
        assert_eq!(fixture.snapshot(), before);
    }
}

#[test]
fn repeated_note_and_capture_imports_require_confirmation_and_can_then_update() {
    let fixture = Fixture::new("reference");
    let now = now_iso();
    fixture.db.with_conn(|conn| {
        conn.execute("INSERT INTO notes(id,title,content,created_at,updated_at) VALUES('n','笔记','NoteBefore',?1,?1)", [&now])?;
        conn.execute("INSERT INTO quick_capture_items(id,client_id,kind,content,created_at,updated_at) VALUES('c','c','text','CaptureBefore',?1,?1)", [&now])?;
        Ok(())
    }).unwrap();
    let (_, note) = import_note_impl(&fixture.db, &fixture.kb_id, "n").unwrap();
    let (_, capture) = import_capture_impl(&fixture.db, &fixture.kb_id, "c").unwrap();
    fixture.execute("UPDATE notes SET content='NoteAfter'; UPDATE quick_capture_items SET content='CaptureAfter'");
    for (id, source_id, kind) in [
        (note.unwrap(), "n", "note"),
        (capture.unwrap(), "c", "capture"),
    ] {
        let before = get_document_impl(&fixture.db, &id, None).unwrap().content;
        let (report, reimported) = if kind == "note" {
            import_note_impl(&fixture.db, &fixture.kb_id, source_id)
        } else {
            import_capture_impl(&fixture.db, &fixture.kb_id, source_id)
        }
        .unwrap();
        assert_eq!(report.skipped, 1);
        assert_eq!(report.documents[0].id, id);
        assert!(reimported.is_none());
        assert_eq!(
            get_document_impl(&fixture.db, &id, None).unwrap().content,
            before
        );
        let check = check_document_source_impl(&fixture.db, &fixture.data, &id, None).unwrap();
        update_document_from_source_impl(
            &fixture.db,
            &fixture.data,
            &id,
            check.source_hash.as_deref().unwrap(),
            &check.indexed_hash,
            None,
        )
        .unwrap();
        assert_eq!(
            check_document_source_impl(&fixture.db, &fixture.data, &id, None)
                .unwrap()
                .status,
            KnowledgeSourceStatus::Current
        );
    }
}

#[test]
fn same_hash_record_reimport_rolls_back_when_reindexing_fails() {
    let fixture = Fixture::new("reference");
    let now = now_iso();
    fixture.db.with_conn(|conn| {
        conn.execute("INSERT INTO notes(id,title,content,created_at,updated_at) VALUES('n','笔记','NoteBefore',?1,?1)", [&now])?;
        conn.execute("INSERT INTO quick_capture_items(id,client_id,kind,content,created_at,updated_at) VALUES('c','c','text','CaptureBefore',?1,?1)", [&now])?;
        Ok(())
    }).unwrap();
    let (_, note) = import_note_impl(&fixture.db, &fixture.kb_id, "n").unwrap();
    let (_, capture) = import_capture_impl(&fixture.db, &fixture.kb_id, "c").unwrap();
    fixture.execute("CREATE TRIGGER reject_reimport BEFORE INSERT ON knowledge_chunks BEGIN SELECT RAISE(ABORT,'test reimport failure'); END;");
    for (id, source_id, kind) in [
        (note.unwrap(), "n", "note"),
        (capture.unwrap(), "c", "capture"),
    ] {
        let snapshot = || {
            serde_json::to_value((
                get_document_impl(&fixture.db, &id, None).unwrap(),
                get_document_chunks_impl(&fixture.db, &id, None, 0, 100).unwrap(),
            ))
            .unwrap()
        };
        let before = snapshot();
        let result = if kind == "note" {
            import_note_impl(&fixture.db, &fixture.kb_id, source_id)
        } else {
            import_capture_impl(&fixture.db, &fixture.kb_id, source_id)
        };
        assert!(result.is_err());
        assert_eq!(
            snapshot(),
            before,
            "同 Hash 重导入失败不得留下 pending 或缺失分块"
        );
    }
}

#[test]
fn unsupported_or_standalone_sources_cannot_be_updated() {
    let fixture = Fixture::new("reference");
    fixture.execute(
        "UPDATE knowledge_documents SET source_mode='imported',managed_rel_path='../escape.md'",
    );
    let before = fixture.snapshot();
    let actual_hash = fixture.check().indexed_hash;
    assert!(update_document_from_source_impl(
        &fixture.db,
        &fixture.data,
        &fixture.id,
        "forged",
        &actual_hash,
        None
    )
    .is_err());
    assert_eq!(fixture.snapshot(), before);
    let (_, id) = create_text_impl(&fixture.db, &fixture.kb_id, "独立知识", "Standalone").unwrap();
    let id = id.unwrap();
    let check = check_document_source_impl(&fixture.db, &fixture.data, &id, None).unwrap();
    assert!(update_document_from_source_impl(
        &fixture.db,
        &fixture.data,
        &id,
        &check.indexed_hash,
        &check.indexed_hash,
        None
    )
    .is_err());
}
