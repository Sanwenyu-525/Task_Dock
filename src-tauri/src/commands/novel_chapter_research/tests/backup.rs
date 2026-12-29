use super::*;
use crate::commands::backup::{self, BackupKind, BackupSources};
use crate::commands::restore::{restore_bundle, RestoreOptions, RestoreState};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

struct ScratchDir(PathBuf);
impl ScratchDir {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("td-chapter-research-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn application_full_and_quick_backup_restore_deleted_chapter_history() {
    let (db, project, chapter, note, link) = fixture();
    record(&db, &project, &chapter, &note, &link);
    chapters::novel_chapter_delete_impl(&db, &chapter).unwrap();
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1", [&link])?;
        Ok(())
    })
    .unwrap();
    let expected = serde_json::to_value(history(&db, &project, None)).unwrap();
    let root = ScratchDir::new();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let path = root.0.join(format!("{}.jsonl", kind.as_str()));
        let written = backup::write_bundle(&db, BackupSources::default(), &path, kind).unwrap();
        assert_eq!(written.counts["novel_chapter_research"], 1);
        let target_dir = root.0.join(kind.as_str());
        std::fs::create_dir(&target_dir).unwrap();
        let target = Db::open(&target_dir.join("target.db")).unwrap();
        let outcome = restore_bundle(
            &target_dir,
            &target,
            &path,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert_eq!(
            serde_json::to_value(history(&target, &project, None)).unwrap(),
            expected
        );
        assert_eq!(notes::get(&target, &note.id).unwrap(), note);
    }
}

#[test]
fn legacy_backup_without_chapter_research_section_restores_empty_history() {
    let (db, project, chapter, note, link) = fixture();
    record(&db, &project, &chapter, &note, &link);
    let root = ScratchDir::new();
    let current = root.0.join("current.jsonl");
    let legacy = root.0.join("pre-v145.jsonl");
    backup::write_bundle(&db, BackupSources::default(), &current, BackupKind::Full).unwrap();
    let mut records: Vec<serde_json::Value> = std::fs::read_to_string(current)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let table = "novel_chapter_research";
    let header = records.first_mut().unwrap();
    header["registry"]
        .as_array_mut()
        .unwrap()
        .retain(|rule| rule["table"] != table);
    header["totals"].as_object_mut().unwrap().remove(table);
    records.last_mut().unwrap()["counts"]
        .as_object_mut()
        .unwrap()
        .remove(table);
    records.retain(|record| record["table"] != table);
    let mut footer = records.pop().unwrap();
    let mut hasher = Sha256::new();
    let mut encoded = String::new();
    for record in records {
        let line = serde_json::to_string(&record).unwrap() + "\n";
        hasher.update(line.as_bytes());
        encoded.push_str(&line);
    }
    footer["sha256"] = serde_json::Value::String(backup::sha_hex(hasher));
    encoded.push_str(&(serde_json::to_string(&footer).unwrap() + "\n"));
    std::fs::write(&legacy, encoded).unwrap();
    let target_dir = root.0.join("legacy");
    std::fs::create_dir(&target_dir).unwrap();
    let target = Db::open(&target_dir.join("target.db")).unwrap();
    let outcome =
        restore_bundle(&target_dir, &target, &legacy, &RestoreOptions::default()).unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    assert!(history(&target, &project, None).is_empty());
    assert_eq!(notes::get(&target, &note.id).unwrap(), note);
}

#[test]
fn research_ui_request_receipt_survives_full_and_quick_backup_with_original_history(){
    let (db,project,chapter,note,link)=fixture();
    let hash=chapters::content_sha256(BODY);
    let save=|db:&Db|save_chapter_research_with_request_impl(
        db,&project,&chapter,&hash,source(&note,&link),Some(selected_anchor()),Some("backup-chapter-request"),
    );
    let original=save(&db).unwrap();
    chapters::novel_chapter_delete_impl(&db,&chapter).unwrap();
    db.with_transaction(|conn|{conn.execute("DELETE FROM workspace_resource_links WHERE id=?1",[&link])?;Ok(())}).unwrap();
    let root=ScratchDir::new();
    for kind in [BackupKind::Full,BackupKind::Quick]{
        let path=root.0.join(format!("{}.jsonl",kind.as_str()));
        backup::write_bundle(&db,BackupSources::default(),&path,kind).unwrap();
        let dest=root.0.join(kind.as_str());
        std::fs::create_dir(&dest).unwrap();
        let target=Db::open(&dest.join("target.db")).unwrap();
        let outcome=restore_bundle(&dest,&target,&path,&RestoreOptions{
            allow_partial:kind==BackupKind::Quick,..Default::default()
        }).unwrap();
        assert_eq!(outcome.state,RestoreState::Completed);
        let replay=save(&target).unwrap();
        assert_eq!(replay.id,original.id);
        assert_eq!(replay.anchor,original.anchor);
        assert_eq!(replay.applied_text,original.applied_text);
        assert!(!replay.chapter_available&&!replay.location_current&&!replay.source_available);
        assert_eq!(history(&target,&project,None).len(),1);
    }
}
