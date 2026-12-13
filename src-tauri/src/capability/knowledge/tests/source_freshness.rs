//! 来源检查只读、来源身份与文件安全回归。

use super::*;

pub(super) struct Fixture {
    pub db: Db,
    pub data: PathBuf,
    pub kb_id: String,
    pub file: PathBuf,
    pub id: String,
}

impl Fixture {
    pub fn new(mode: &str) -> Self {
        let db = Db::open_in_memory().unwrap();
        let data = temp_dir("source-freshness");
        let file = data.join("source.md");
        std::fs::write(&file, "Before").unwrap();
        let kb_id = kb(&db, "来源新鲜度");
        let (_, id) =
            import_file_impl(&db, &data, &kb_id, file.to_str().unwrap(), mode, None).unwrap();
        Self {
            db,
            data,
            kb_id,
            file,
            id: id.unwrap(),
        }
    }

    pub fn check(&self) -> KnowledgeSourceCheck {
        check_document_source_impl(&self.db, &self.data, &self.id, None).unwrap()
    }

    pub fn snapshot(&self) -> String {
        let detail = get_document_impl(&self.db, &self.id, None).unwrap();
        let chunks = get_document_chunks_impl(&self.db, &self.id, None, 0, 100).unwrap();
        serde_json::to_string(&(detail, chunks)).unwrap()
    }

    pub fn managed(&self) -> PathBuf {
        let rel: String = self
            .db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT managed_rel_path FROM knowledge_documents WHERE id=?1",
                    [&self.id],
                    |row| row.get(0),
                )?)
            })
            .unwrap();
        knowledge_root(&self.data).join(rel)
    }

    pub fn execute(&self, sql: &str) {
        self.db
            .with_conn(|conn| {
                conn.execute_batch(sql)?;
                Ok(())
            })
            .unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.data);
    }
}

#[test]
fn reference_check_detects_current_changed_and_missing_without_mutating_snapshot() {
    let fixture = Fixture::new("reference");
    let before = fixture.snapshot();
    let current = fixture.check();
    assert_eq!(current.status, KnowledgeSourceStatus::Current);
    assert_eq!(
        current.source_hash.as_deref(),
        Some(current.indexed_hash.as_str())
    );
    std::fs::write(&fixture.file, "After").unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Changed);
    assert_eq!(
        fixture.snapshot(),
        before,
        "检查和取消更新均不得写入快照或分块"
    );
    std::fs::remove_file(&fixture.file).unwrap();
    let missing = fixture.check();
    assert_eq!(missing.status, KnowledgeSourceStatus::Missing);
    assert_eq!(missing.reason_code, "source_missing");
    assert!(!missing.reason.contains(fixture.file.to_str().unwrap()));
    assert_eq!(fixture.snapshot(), before);
}

#[test]
fn imported_check_uses_managed_copy_and_ignores_original_even_for_legacy_folder_rows() {
    let fixture = Fixture::new("imported");
    fixture.execute("UPDATE knowledge_documents SET source_kind='folder'");
    std::fs::write(&fixture.file, "OriginalChanged").unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Current);
    let managed = fixture.managed();
    std::fs::write(&managed, "ManagedChanged").unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Changed);
    std::fs::remove_file(managed).unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Missing);
}

#[test]
fn file_check_rejects_oversized_invalid_format_and_encoding() {
    let fixture = Fixture::new("reference");
    let file = std::fs::OpenOptions::new()
        .write(true)
        .open(&fixture.file)
        .unwrap();
    file.set_len(MAX_DOCUMENT_BYTES as u64 + 1).unwrap();
    drop(file);
    assert_eq!(fixture.check().reason_code, "source_too_large");
    std::fs::write(&fixture.file, [0xff, 0xfe, 0x41]).unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Inaccessible);
    let unsupported = fixture.file.with_extension("pdf");
    std::fs::rename(&fixture.file, &unsupported).unwrap();
    fixture
        .db
        .with_conn(|conn| {
            conn.execute(
                "UPDATE knowledge_documents SET source_path=?1",
                [unsupported.to_str().unwrap()],
            )?;
            Ok(())
        })
        .unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Unsupported);
}

#[cfg(windows)]
#[test]
fn file_check_reports_access_denied_without_modifying_index() {
    use std::os::windows::fs::OpenOptionsExt;
    let fixture = Fixture::new("reference");
    let before = fixture.snapshot();
    let locked = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&fixture.file)
        .unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Inaccessible);
    assert_eq!(fixture.snapshot(), before);
    drop(locked);
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Current);
}

#[test]
fn managed_paths_cannot_traverse_or_read_another_knowledge_base() {
    let fixture = Fixture::new("imported");
    for rel in [
        "../source.md",
        "foreign/source.md",
        "./source.md",
        "a\\..\\source.md",
        "C:/source.md",
    ] {
        fixture
            .db
            .with_conn(|conn| {
                conn.execute("UPDATE knowledge_documents SET managed_rel_path=?1", [rel])?;
                Ok(())
            })
            .unwrap();
        let check = fixture.check();
        assert_eq!(check.status, KnowledgeSourceStatus::Unsupported, "{rel}");
        assert_eq!(check.source_hash, None);
    }
}

#[test]
fn standalone_and_invalid_modes_have_distinct_states_and_camel_case_dto() {
    let fixture = Fixture::new("reference");
    let (_, text) =
        create_text_impl(&fixture.db, &fixture.kb_id, "独立知识", "Standalone").unwrap();
    let text = text.unwrap();
    fixture
        .db
        .with_conn(|conn| {
            conn.execute(
                "UPDATE knowledge_documents SET source_mode='reference' WHERE id=?1",
                [&text],
            )?;
            Ok(())
        })
        .unwrap();
    let check = check_document_source_impl(&fixture.db, &fixture.data, &text, None).unwrap();
    assert_eq!(check.status, KnowledgeSourceStatus::Standalone);
    let value = serde_json::to_value(check).unwrap();
    assert!(value.get("docId").is_some());
    assert!(value.get("indexedHash").is_some());
    assert_eq!(value["sourceHash"], serde_json::Value::Null);
    fixture.execute("UPDATE knowledge_documents SET source_mode='imported',managed_rel_path=NULL WHERE source_kind='file'");
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Missing);
}

#[test]
fn note_and_capture_changes_and_deletions_are_checked_by_real_record_id() {
    let fixture = Fixture::new("reference");
    let now = now_iso();
    fixture.db.with_conn(|conn| {
        conn.execute("INSERT INTO notes(id,title,content,created_at,updated_at) VALUES('note-source','笔记','NoteBefore',?1,?1)", [&now])?;
        conn.execute("INSERT INTO quick_capture_items(id,client_id,kind,content,created_at,updated_at) VALUES('capture-source','capture-source','text','CaptureBefore',?1,?1)", [&now])?;
        Ok(())
    }).unwrap();
    let (_, note) = import_note_impl(&fixture.db, &fixture.kb_id, "note-source").unwrap();
    let (_, capture) = import_capture_impl(&fixture.db, &fixture.kb_id, "capture-source").unwrap();
    for (id, table, content) in [
        (note.unwrap(), "notes", "NoteAfter"),
        (capture.unwrap(), "quick_capture_items", "CaptureAfter"),
    ] {
        let before = get_document_impl(&fixture.db, &id, None).unwrap().content;
        let check = || check_document_source_impl(&fixture.db, &fixture.data, &id, None).unwrap();
        assert_eq!(check().status, KnowledgeSourceStatus::Current);
        fixture.execute(&format!("UPDATE {table} SET content='{content}'"));
        assert_eq!(check().status, KnowledgeSourceStatus::Changed);
        reindex_document_impl(&fixture.db, &fixture.data, &id).unwrap();
        assert_eq!(
            get_document_impl(&fixture.db, &id, None).unwrap().content,
            before
        );
        fixture.execute(&format!("DELETE FROM {table}"));
        assert_eq!(check().status, KnowledgeSourceStatus::Missing);
    }
}

#[test]
fn content_hash_preserves_existing_utf16_html_normalization() {
    let fixture = Fixture::new("reference");
    let bytes = [0xff, 0xfe]
        .into_iter()
        .chain("Before".encode_utf16().flat_map(u16::to_le_bytes))
        .collect::<Vec<_>>();
    std::fs::write(&fixture.file, bytes).unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Current);
}

#[test]
fn restored_unbound_file_rows_report_missing_and_same_hash_rebinding_still_works() {
    for mode in ["reference", "imported"] {
        let fixture = Fixture::new(mode);
        fixture.execute("UPDATE knowledge_documents SET source_path=NULL,managed_rel_path=NULL");
        assert_eq!(fixture.check().status, KnowledgeSourceStatus::Missing);
        let (report, rebound) = import_selected_file(
            &fixture.db,
            &fixture.data,
            &fixture.kb_id,
            fixture.file.to_str().unwrap(),
            mode,
            None,
        )
        .unwrap();
        assert_eq!(report.imported, 1);
        assert_eq!(rebound.as_deref(), Some(fixture.id.as_str()));
        assert_eq!(fixture.check().status, KnowledgeSourceStatus::Current);
    }
}

#[test]
fn managed_source_rejects_windows_directory_and_filename_aliases() {
    let fixture = Fixture::new("imported");
    let name = fixture
        .managed()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    for suffix in [".", " "] {
        let alias = format!("{}{suffix}", fixture.kb_id);
        fixture.db.with_conn(|conn| {
            conn.execute("INSERT INTO knowledge_bases(id,name,kind,created_at,updated_at) VALUES(?1,'Alias','personal',?2,?2)", params![alias, now_iso()])?;
            conn.execute("UPDATE knowledge_documents SET kb_id=?1,managed_rel_path=?2 WHERE id=?3", params![alias, format!("{alias}/{name}"), fixture.id])?;
            Ok(())
        }).unwrap();
        assert_eq!(fixture.check().status, KnowledgeSourceStatus::Unsupported);
    }
    fixture
        .db
        .with_conn(|conn| {
            conn.execute(
                "UPDATE knowledge_documents SET kb_id=?1,managed_rel_path=?2 WHERE id=?3",
                params![
                    fixture.kb_id,
                    format!("{}/{}", fixture.kb_id, name.to_uppercase()),
                    fixture.id
                ],
            )?;
            Ok(())
        })
        .unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Unsupported);
}

#[cfg(windows)]
#[test]
fn managed_source_rejects_case_aliased_knowledge_base_directory() {
    let fixture = Fixture::new("imported");
    let alias = fixture.kb_id.to_uppercase();
    let name = fixture
        .managed()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    fixture.db.with_conn(|conn| {
        conn.execute("INSERT INTO knowledge_bases(id,name,kind,created_at,updated_at) VALUES(?1,'Alias','personal',?2,?2)", params![alias, now_iso()])?;
        conn.execute("UPDATE knowledge_documents SET kb_id=?1,managed_rel_path=?2 WHERE id=?3", params![alias, format!("{alias}/{name}"), fixture.id])?;
        Ok(())
    }).unwrap();
    assert_eq!(fixture.check().status, KnowledgeSourceStatus::Unsupported);
}
