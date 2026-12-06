//! 能力资源备份契约：仅使用本测试创建的目录、SQLite与小文件，不读取用户目录。
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use task_dock_lib::capability::{knowledge, skill_files, skills};
use task_dock_lib::commands::backup::{self, BackupKind, BackupSources};
use task_dock_lib::commands::restore::{restore_bundle, RestoreOptions, RestoreState};
use task_dock_lib::db::Db;
use task_dock_lib::error::AppError;

#[path = "capability_assets_backup/fixture.rs"]
mod fixture;
use fixture::*;

#[path = "capability_assets_backup/repair_recovery.rs"]
mod repair_recovery;

#[path = "capability_assets_backup/device_tables.rs"]
mod device_tables;

fn capability_warning(warnings: &[String]) {
    assert!(
        warnings
            .iter()
            .any(|warning| ["知识", "Skill", "skill", "受管", "重新绑定"]
                .iter()
                .any(|word| warning.contains(word))),
        "missing capability warning: {warnings:?}"
    );
}
fn assert_cached(f: &Fixture, db: &Db) {
    for (id, body) in [
        (&f.managed_id, MANAGED_BODY),
        (&f.text_id, TEXT_BODY),
        (&f.reference_id, REFERENCE_BODY),
    ] {
        assert_eq!(
            knowledge::get_document_impl(db, id, None).unwrap().content,
            body
        );
    }
    assert!(
        knowledge::search_impl(db, "portable-managed-marker", &[], None, None, 20, 0)
            .unwrap()
            .total
            > 0
    );
    assert!(skills::get_impl(db, &f.skill_id)
        .unwrap()
        .content
        .contains("portable-skill-marker"));
    assert!(skills::get_impl(db, &f.external_skill_id)
        .unwrap()
        .content
        .contains("external-skill-cache-marker"));
}
fn assert_skill_unbound(f: &Fixture, db: &Db, id: &str, old_dir: &Path) {
    assert_ne!(
        Path::new(&skills::summary_by_id(db, id).unwrap().source_path),
        old_dir
    );
    match skill_files::read_document(db, id) {
        Ok(doc) => {
            assert!(doc.raw_content.is_empty());
            assert!(!doc.parse_error.is_empty());
        }
        Err(_) => {}
    }
    let relative = if id == f.skill_id {
        "references/nested/guide.md"
    } else {
        "guide.md"
    };
    assert!(skill_files::read_file_content(db, id, relative).is_err());
    let before = fs::read(old_dir.join("SKILL.md")).unwrap();
    assert!(skill_files::save_document(db, id, SKILL_RAW).is_err());
    assert_eq!(
        fs::read(old_dir.join("SKILL.md")).unwrap(),
        before,
        "restoration must not write old source"
    );
    assert!(old_dir.starts_with(&f.scratch.0));
}
fn assert_external_unbound(f: &Fixture, dir: &Path, db: &Db) {
    for id in [&f.managed_id, &f.reference_id] {
        if let Some(path) = knowledge::get_document_impl(db, id, None)
            .unwrap()
            .document
            .source_path
        {
            assert!(!Path::new(&path).starts_with(f.scratch.0.join("inputs")));
            assert!(!Path::new(&path).starts_with(&f.source_dir));
        }
    }
    let reference = knowledge::get_document_impl(db, &f.reference_id, None).unwrap();
    assert_ne!(
        reference.document.source_path.as_deref(),
        Some(f.reference_file.to_str().unwrap())
    );
    assert!(knowledge::reindex_document_impl(db, dir, &f.reference_id).is_err());
    assert_eq!(
        knowledge::get_document_impl(db, &f.reference_id, None)
            .unwrap()
            .content,
        REFERENCE_BODY
    );
    assert_skill_unbound(f, db, &f.external_skill_id, &f.external_skill_dir);
    assert!(
        skill_files::list_custom_roots(db)
            .unwrap()
            .iter()
            .all(|root| root.path.is_empty()),
        "external scan roots must be rebound manually"
    );
}

fn assert_user_selected_rebinding(f: &Fixture, dir: &Path, db: &Db) {
    let selected = f.scratch.0.join("user-selected");
    fs::create_dir(&selected).unwrap();
    for (id, mode, name, raw) in [
        (
            &f.managed_id,
            "imported",
            "managed.md",
            f.managed_raw.as_slice(),
        ),
        (
            &f.reference_id,
            "reference",
            "reference.md",
            REFERENCE_BODY.as_bytes(),
        ),
    ] {
        let before = knowledge::get_document_impl(db, id, None).unwrap();
        assert!(before.document.source_path.is_none());
        assert!(managed_rel(db, id).is_none());
        let path = selected.join(name);
        fs::write(&path, raw).unwrap();
        // 普通批量/配方共用入口只报告重复，不得替用户重新连接外部文件。
        let (report, imported) = knowledge::import_file_impl(
            db,
            dir,
            &before.document.kb_id,
            &path.to_string_lossy(),
            mode,
            None,
        )
        .unwrap();
        assert_eq!(report.duplicates, 1);
        assert!(imported.is_none());
        assert!(knowledge::get_document_impl(db, id, None)
            .unwrap()
            .document
            .source_path
            .is_none());
        assert!(managed_rel(db, id).is_none());
        assert!(knowledge::reindex_document_impl(db, dir, id).is_err());
        // 注入索引写失败：重绑旧ID必须整体回滚，不能留下新路径或丢失原缓存分块。
        let managed_dir = dir.join("knowledge").join(&before.document.kb_id);
        let managed_files = || -> std::collections::BTreeMap<_, _> {
            if !managed_dir.exists() {
                return Default::default();
            }
            fs::read_dir(&managed_dir)
                .unwrap()
                .map(|entry| {
                    let entry = entry.unwrap();
                    (entry.file_name(), fs::read(entry.path()).unwrap())
                })
                .collect()
        };
        let files_before_failure = managed_files();
        let chunks =
            serde_json::to_value(knowledge::get_document_chunks_impl(db, id, None, 0, 50).unwrap())
                .unwrap();
        db.with_conn(|conn| {
            conn.execute_batch("CREATE TEMP TRIGGER reject_rebind_index BEFORE INSERT ON knowledge_chunks BEGIN SELECT RAISE(ABORT, 'fixture-rebind-index-write'); END;")?;
            Ok(())
        })
        .unwrap();
        let (failed, rebound) = knowledge::import_selected_file(
            db,
            dir,
            &before.document.kb_id,
            &path.to_string_lossy(),
            mode,
            None,
        )
        .unwrap();
        db.with_conn(|conn| {
            conn.execute_batch("DROP TRIGGER reject_rebind_index")?;
            Ok(())
        })
        .unwrap();
        assert_eq!(failed.failed, 1);
        assert!(rebound.is_none());
        assert_eq!(
            serde_json::to_value(knowledge::get_document_impl(db, id, None).unwrap()).unwrap(),
            serde_json::to_value(&before).unwrap(),
        );
        assert_eq!(
            serde_json::to_value(knowledge::get_document_chunks_impl(db, id, None, 0, 50).unwrap())
                .unwrap(),
            chunks,
        );
        assert!(managed_rel(db, id).is_none());
        assert_eq!(managed_files(), files_before_failure);
        let (report, rebound) = knowledge::import_selected_file(
            db,
            dir,
            &before.document.kb_id,
            &path.to_string_lossy(),
            mode,
            None,
        )
        .unwrap();
        assert_eq!(report.imported, 1);
        assert_eq!(rebound.as_deref(), Some(id.as_str()));
        let after = knowledge::get_document_impl(db, id, None).unwrap();
        assert_eq!(after.content, before.content);
        assert_eq!(after.document.source_mode, mode);
        assert_eq!(
            Path::new(after.document.source_path.as_ref().unwrap()),
            path
        );
        knowledge::reindex_document_impl(db, dir, id).unwrap();
        assert_eq!(
            knowledge::get_document_impl(db, id, None).unwrap().content,
            before.content
        );
        if mode == "imported" {
            assert_eq!(
                fs::read(dir.join("knowledge").join(managed_rel(db, id).unwrap())).unwrap(),
                raw
            );
        }
    }
    assert_eq!(
        fs::read_to_string(&f.managed_file).unwrap(),
        "source-changed-after-backup"
    );
    assert_eq!(
        fs::read_to_string(&f.reference_file).unwrap(),
        "external-source-changed"
    );
}

#[test]
fn full_migrates_originals_and_entire_skill_quick_keeps_cache_without_old_source_access() {
    let f = Fixture::new();
    let full = f.write(BackupKind::Full, "full");
    let quick = f.write(BackupKind::Quick, "quick");
    let full_read = backup::read_bundle(&full, &f.scratch.0.join("read-full")).unwrap();
    assert!(full_read
        .assets
        .iter()
        .any(|asset| fs::read(&asset.path).unwrap() == f.managed_raw));
    assert!(backup::read_bundle(&quick, &f.scratch.0.join("read-quick"))
        .unwrap()
        .assets
        .is_empty());
    // 源仍在线且变更：恢复不得回读源机路径来掩盖缺件或缓存迁移。
    fs::write(&f.managed_file, "source-changed-after-backup").unwrap();
    fs::write(
        f.skill_dir.join("references/nested/guide.md"),
        "source-guide-changed",
    )
    .unwrap();
    fs::write(&f.reference_file, "external-source-changed").unwrap();
    for (bundle, label, partial) in [
        (&full, "full-target", false),
        (&quick, "quick-target", true),
    ] {
        let (dir, db, warnings) = f.restore(bundle, label, partial);
        assert_cached(&f, &db);
        assert_external_unbound(&f, &dir, &db);
        assert!(knowledge::reindex_document_impl(&db, &dir, &f.text_id).is_ok());
        if partial {
            capability_warning(&warnings);
            assert_skill_unbound(&f, &db, &f.skill_id, &f.skill_dir);
            if let Some(rel) = managed_rel(&db, &f.managed_id) {
                assert!(!dir.join("knowledge").join(rel).exists());
            }
            assert!(knowledge::reindex_document_impl(&db, &dir, &f.managed_id).is_err());
            assert_cached(&f, &db);
            assert_user_selected_rebinding(&f, &dir, &db);
        } else {
            let knowledge_file = dir
                .join("knowledge")
                .join(managed_rel(&db, &f.managed_id).unwrap());
            assert_eq!(fs::read(knowledge_file).unwrap(), f.managed_raw);
            knowledge::reindex_document_impl(&db, &dir, &f.managed_id).unwrap();
            assert_eq!(
                knowledge::get_document_impl(&db, &f.managed_id, None)
                    .unwrap()
                    .content,
                MANAGED_BODY
            );
            let skill = skills::summary_by_id(&db, &f.skill_id).unwrap();
            let restored = PathBuf::from(&skill.source_path);
            assert!(restored.starts_with(dir.join("skills")));
            for (rel, bytes) in [
                ("SKILL.md", SKILL_RAW.as_bytes()),
                ("references/nested/guide.md", GUIDE),
                (
                    "scripts/task.py",
                    &b"print('fixture only; never execute')\n"[..],
                ),
                ("assets/payload.bin", BINARY),
                ("empty.txt", &[][..]),
            ] {
                assert_eq!(fs::read(restored.join(rel)).unwrap(), bytes, "{rel}");
            }
            assert_eq!(
                skill_files::read_document(&db, &f.skill_id)
                    .unwrap()
                    .raw_content,
                SKILL_RAW
            );
            assert_eq!(
                skill_files::read_file_content(&db, &f.skill_id, "references/nested/guide.md")
                    .unwrap()
                    .content,
                String::from_utf8(GUIDE.to_vec()).unwrap()
            );
            let query = skill_files::SkillFileQuery {
                installation_id: f.skill_id.clone(),
                relative_dir: Some("references/nested".into()),
                offset: None,
                limit: None,
                query: None,
                category: None,
            };
            assert!(skill_files::list_files(&db, &query)
                .unwrap()
                .nodes
                .iter()
                .any(|node| node.name == "guide.md"));
            db.with_conn(|conn| {
                skill_files::index_installation(conn, &f.skill_id, &restored).map(|_| ())
            })
            .unwrap();
            let again = f.scratch.0.join("full-again.jsonl");
            backup::write_bundle(&db, sources(&dir), &again, BackupKind::Full).unwrap();
            let reread = backup::read_bundle(&again, &f.scratch.0.join("read-again")).unwrap();
            assert!(reread
                .assets
                .iter()
                .any(|asset| fs::read(&asset.path).unwrap() == f.managed_raw));
            assert!(reread
                .assets
                .iter()
                .any(|asset| fs::read(&asset.path).unwrap() == BINARY));
        }
    }
}

#[test]
fn legacy_bundle_without_capability_declaration_retains_cache_and_requires_rebinding() {
    let f = Fixture::new();
    let quick = f.write(BackupKind::Quick, "legacy-source");
    let mut rows = records(&quick);
    let header = rows[0].as_object_mut().unwrap();
    header.remove("capability_assets_version");
    header.remove("capability_assets_manifest");
    let old = f.scratch.0.join("legacy.jsonl");
    write_records(&old, rows);
    let (dir, db, warnings) = f.restore(&old, "legacy-target", true);
    capability_warning(&warnings);
    assert_cached(&f, &db);
    assert_external_unbound(&f, &dir, &db);
    assert_skill_unbound(&f, &db, &f.skill_id, &f.skill_dir);
    assert!(knowledge::reindex_document_impl(&db, &dir, &f.managed_id).is_err());
    assert_cached(&f, &db);
}

#[test]
fn missing_original_is_rejected_and_post_commit_failure_restores_existing_file_index() {
    let f = Fixture::new();
    let full = f.write(BackupKind::Full, "complete");
    let read = backup::read_bundle(&full, &f.scratch.0.join("read-complete")).unwrap();
    let original = read
        .assets
        .iter()
        .find(|asset| fs::read(&asset.path).unwrap() == f.managed_raw)
        .unwrap();
    let mut rows = records(&full);
    let before = rows.len();
    rows.retain(|row| {
        !(row["record"] == "asset" && row["path"].as_str() == Some(original.rel.as_str()))
    });
    assert!(rows.len() < before);
    let missing = f.scratch.0.join("missing-original.jsonl");
    // 重算容器摘要：失败必须来自缺件验证，不是未经重签的外层校验和。
    write_records(&missing, rows);
    let error = backup::read_bundle(&missing, &f.scratch.0.join("read-missing"))
        .unwrap_err()
        .to_string();
    assert!(error.contains("原件") && error.contains("缺失"), "{error}");
    let dir = f.scratch.0.join("reject-target");
    fs::create_dir(&dir).unwrap();
    let db = Db::open(&dir.join("restore.db")).unwrap();
    let base = knowledge::create_base_impl(
        &db,
        knowledge::KnowledgeBaseInput {
            name: "保留目标".into(),
            description: String::new(),
            kind: "personal".into(),
            project_id: None,
            workspace_id: None,
        },
    )
    .unwrap();
    let (_, retained) =
        knowledge::create_text_impl(&db, &base.id, "哨兵", "target-must-survive").unwrap();
    assert!(restore_bundle(&dir, &db, &missing, &RestoreOptions::default()).is_err());
    assert_eq!(
        knowledge::get_document_impl(&db, &retained.unwrap(), None)
            .unwrap()
            .content,
        "target-must-survive"
    );
    assert!(
        f.managed_file.is_file(),
        "source remains online; restoration cannot borrow it"
    );

    // 失败回滚必须逐列恢复旧派生索引；外部安装离线也不能靠重新读取旧源补建。
    f.db.with_transaction(|conn| {
        skill_files::index_installation(conn, &f.external_skill_id, &f.external_skill_dir)
            .map(|_| ())
    })
    .unwrap();
    let index_before = skill_index_rows(&f.db);
    assert!(index_before
        .iter()
        .any(|row| row[0] == f.skill_id && row[1] == "assets/payload.bin"));
    assert!(index_before
        .iter()
        .any(|row| row[0] == f.external_skill_id && row[1] == "guide.md"));
    let offline = f
        .external_skill_dir
        .with_file_name("external-package-offline");
    assert!(f
        .external_skill_dir
        .canonicalize()
        .unwrap()
        .starts_with(f.scratch.0.canonicalize().unwrap()));
    assert_eq!(offline.parent(), f.external_skill_dir.parent());
    fs::rename(&f.external_skill_dir, &offline).unwrap();
    let original_skill = fs::read(f.skill_dir.join("SKILL.md")).unwrap();
    let original_knowledge = fs::read(&f.managed_file).unwrap();
    let options = RestoreOptions {
        faults: task_dock_lib::commands::restore::RestoreFaults {
            fail_after_db_commit: true,
            ..Default::default()
        },
        ..Default::default()
    };
    let error = restore_bundle(&f.source_dir, &f.db, &full, &options)
        .unwrap_err()
        .to_string();
    assert!(error.contains("已自动回滚"), "{error}");
    assert_eq!(skill_index_rows(&f.db), index_before);
    assert_eq!(
        fs::read(f.skill_dir.join("SKILL.md")).unwrap(),
        original_skill
    );
    assert_eq!(fs::read(&f.managed_file).unwrap(), original_knowledge);
    assert!(!f.external_skill_dir.exists());
    assert!(offline.join("guide.md").is_file());
    assert_cached(&f, &f.db);
}
