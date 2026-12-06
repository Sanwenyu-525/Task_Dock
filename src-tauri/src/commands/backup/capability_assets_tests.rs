//! 小数据隔离回归：无真实用户目录、外部服务或全量数据库依赖。

use super::*;
use rusqlite::params;
use serde_json::json;
use std::io::Write;

struct Fixture {
    root: PathBuf,
    conn: Connection,
}

impl Fixture {
    fn new() -> Self {
        let root = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("taskdock-capability-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE knowledge_documents(id TEXT,kb_id TEXT,source_mode TEXT,source_kind TEXT,managed_rel_path TEXT);
             CREATE TABLE capability_skills(id TEXT,source_kind TEXT,source_path TEXT,missing INTEGER);",
        ).unwrap();
        Self { root, conn }
    }

    fn file(&self, rel: &str, bytes: &[u8]) {
        let path = self.root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    fn seed(&self) {
        self.file("knowledge/kb/document.txt", b"knowledge original");
        self.file("skills/demo/SKILL.md", b"---\nname: demo\n---\nbody");
        self.file("skills/demo/assets/unindexed.bin", &[0, 1, 2, 255]);
        self.file("skills/demo/.hidden", b"hidden attachment");
        self.conn.execute("INSERT INTO knowledge_documents VALUES('doc','kb','imported','file','kb/document.txt')", []).unwrap();
        self.conn
            .execute(
                "INSERT INTO capability_skills VALUES('skill','imported',?1,0)",
                [self.root.join("skills/demo").to_str().unwrap()],
            )
            .unwrap();
    }

    fn duplicate_skill_adapter(&self) {
        self.conn.execute("INSERT INTO capability_skills SELECT 'second_adapter',source_kind,source_path,missing FROM capability_skills LIMIT 1", []).unwrap();
    }

    fn spill(&self) -> PathBuf {
        let rows = self.root.join("rows");
        std::fs::create_dir_all(&rows).unwrap();
        for (table, query, names) in [
            (
                "knowledge_documents",
                "SELECT id,kb_id,source_mode,source_kind,managed_rel_path FROM knowledge_documents",
                vec![
                    "id",
                    "kb_id",
                    "source_mode",
                    "source_kind",
                    "managed_rel_path",
                ],
            ),
            (
                "capability_skills",
                "SELECT id,source_kind,source_path,missing FROM capability_skills",
                vec!["id", "source_kind", "source_path", "missing"],
            ),
        ] {
            let mut stmt = self.conn.prepare(query).unwrap();
            let mut cursor = stmt.query([]).unwrap();
            let mut file = std::fs::File::create(rows.join(format!("{table}.jsonl"))).unwrap();
            while let Some(row) = cursor.next().unwrap() {
                let mut value = serde_json::Map::new();
                for (index, name) in names.iter().enumerate() {
                    let cell = match row.get_ref(index).unwrap() {
                        rusqlite::types::ValueRef::Null => Value::Null,
                        rusqlite::types::ValueRef::Integer(value) => json!(value),
                        rusqlite::types::ValueRef::Text(value) => {
                            json!(std::str::from_utf8(value).unwrap())
                        }
                        _ => panic!("unexpected fixture cell"),
                    };
                    value.insert(name.to_string(), cell);
                }
                serde_json::to_writer(&mut file, &value).unwrap();
                file.write_all(b"\n").unwrap();
            }
        }
        rows
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        // 根为本用例创建的绝对临时目录；Rust remove_dir_all不跟随子项链接。
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn staged(manifest: &CapabilityAssetManifest) -> Vec<StagedAsset> {
    manifest
        .files
        .iter()
        .map(|entry| StagedAsset {
            rel: entry.path.clone(),
            path: PathBuf::from("data-only-does-not-exist"),
            size: entry.size,
            sha256: entry.sha256.clone(),
        })
        .collect()
}

fn validate(
    fixture: &Fixture,
    manifest: &CapabilityAssetManifest,
    assets: &[StagedAsset],
) -> AppResult<Vec<String>> {
    validate_capability_assets(
        &fixture.spill(),
        BackupKind::Full,
        Some(1),
        Some(&serde_json::to_value(manifest).unwrap()),
        assets,
        true,
    )
}

#[test]
fn full_uses_directory_not_index_and_writes_stable_snapshot() {
    let fixture = Fixture::new();
    fixture.seed();
    fixture.duplicate_skill_adapter();
    let plan =
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).unwrap();
    assert_eq!(plan.manifest.files.len(), 4);
    assert!(plan
        .manifest
        .files
        .iter()
        .any(|entry| entry.path.ends_with("assets/unindexed.bin")));
    assert!(plan
        .manifest
        .files
        .iter()
        .any(|entry| entry.path.ends_with("/.hidden")));
    let snapshot = plan.snapshot_root.clone().unwrap();
    fixture.file("knowledge/kb/document.txt", b"changed after prepare");
    let mut writer = BundleWriter::create(&fixture.root.join("assets.jsonl")).unwrap();
    let (count, bytes) = write_capability_assets(&mut writer, &plan).unwrap();
    writer.file.flush().unwrap();
    assert_eq!(count, 4);
    assert_eq!(
        bytes,
        plan.manifest
            .files
            .iter()
            .map(|entry| entry.size)
            .sum::<u64>()
    );
    let lines = std::fs::read_to_string(&writer.path).unwrap();
    for line in lines.lines() {
        let value: Value = serde_json::from_str(line).unwrap();
        let entry = plan
            .manifest
            .files
            .iter()
            .find(|entry| entry.path == value["path"].as_str().unwrap())
            .unwrap();
        assert_eq!(value["sha256"].as_str().unwrap(), entry.sha256);
    }
    drop(plan);
    assert!(!snapshot.exists());
}

#[test]
fn quick_never_reads_registered_originals() {
    let fixture = Fixture::new();
    fixture.seed();
    std::fs::remove_dir_all(fixture.root.join("knowledge")).unwrap();
    std::fs::remove_dir_all(fixture.root.join("skills")).unwrap();
    let plan = prepare_capability_assets(&fixture.conn, None, BackupKind::Quick).unwrap();
    assert!(plan.manifest.files.is_empty());
    assert_eq!(plan.warnings.len(), 1);
    assert!(
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).is_err()
    );
    fixture
        .conn
        .execute_batch("DELETE FROM knowledge_documents; DELETE FROM capability_skills;")
        .unwrap();
    fixture
        .conn
        .execute(
            "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<?1)
         INSERT INTO knowledge_documents SELECT CAST(x AS TEXT),'kb','imported','file',NULL FROM n",
            [MAX_ROWS as i64 + 1],
        )
        .unwrap();
    let plan = prepare_capability_assets(&fixture.conn, None, BackupKind::Quick).unwrap();
    assert!(plan.manifest.files.is_empty());
    let rows = fixture.spill();
    assert!(validate_capability_assets(&rows, BackupKind::Full, None, None, &[], true).is_ok());
    assert!(validate_capability_assets(
        &rows,
        BackupKind::Quick,
        Some(1),
        Some(&json!({"files":[]})),
        &[],
        true
    )
    .is_ok());
}

#[test]
fn explicitly_missing_records_allow_full_prebackup() {
    let fixture = Fixture::new();
    fixture.seed();
    fixture
        .conn
        .execute("UPDATE knowledge_documents SET managed_rel_path=NULL", [])
        .unwrap();
    fixture
        .conn
        .execute("UPDATE capability_skills SET missing=1", [])
        .unwrap();
    let plan = prepare_capability_assets(&fixture.conn, None, BackupKind::Full).unwrap();
    assert!(plan.manifest.files.is_empty());
    assert_eq!(plan.warnings.len(), 1);
    assert_eq!(validate(&fixture, &plan.manifest, &[]).unwrap().len(), 1);
}

#[test]
fn full_rejects_unmanaged_import_install_and_missing_manifest() {
    let fixture = Fixture::new();
    fixture.seed();
    fixture
        .conn
        .execute(
            "UPDATE capability_skills SET source_path=?1",
            [fixture.root.join("external/demo").to_str().unwrap()],
        )
        .unwrap();
    assert!(
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).is_err()
    );
    fixture
        .conn
        .execute(
            "UPDATE capability_skills SET source_path=?1",
            [fixture.root.join("skills/demo").to_str().unwrap()],
        )
        .unwrap();
    std::fs::remove_file(fixture.root.join("skills/demo/SKILL.md")).unwrap();
    assert!(
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).is_err()
    );
}

#[test]
fn small_file_exercises_total_budget_without_large_allocation() {
    let fixture = Fixture::new();
    fixture.file("knowledge/kb/a", b"ab");
    let mut plan = prepare_capability_assets(&fixture.conn, None, BackupKind::Full).unwrap();
    plan.bytes = MAX_TOTAL_BYTES - 1;
    assert!(plan.add(&fixture.root, "knowledge/kb/a", false).is_err());
    assert!(plan.snapshot_root.is_none());
}

#[test]
fn directory_depth_budget_fails_instead_of_skipping_attachments() {
    let fixture = Fixture::new();
    fixture.seed();
    let rel = format!(
        "skills/demo/{}/attachment",
        vec!["d"; MAX_DEPTH + 1].join("/")
    );
    fixture.file(&rel, b"deep");
    assert!(
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).is_err()
    );
}

#[test]
fn full_read_accepts_verified_metadata_without_staging_files() {
    let fixture = Fixture::new();
    fixture.seed();
    fixture.duplicate_skill_adapter();
    let plan =
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).unwrap();
    assert!(validate(&fixture, &plan.manifest, &staged(&plan.manifest))
        .unwrap()
        .is_empty());
}

#[test]
fn full_read_rejects_missing_original_or_declared_attachment() {
    let fixture = Fixture::new();
    fixture.seed();
    let plan =
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).unwrap();
    let mut manifest = plan.manifest.clone();
    manifest
        .files
        .retain(|entry| !entry.path.starts_with("knowledge/"));
    assert!(validate(&fixture, &manifest, &staged(&manifest)).is_err());
    let mut assets = staged(&plan.manifest);
    assets.retain(|entry| !entry.rel.ends_with("unindexed.bin"));
    assert!(validate(&fixture, &plan.manifest, &assets).is_err());
}

#[test]
fn full_read_rejects_orphan_duplicate_and_bad_digest() {
    let fixture = Fixture::new();
    fixture.seed();
    let plan =
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).unwrap();
    let mut assets = staged(&plan.manifest);
    assets[0].sha256 = "0".repeat(64);
    assert!(validate(&fixture, &plan.manifest, &assets).is_err());
    let mut manifest = plan.manifest.clone();
    manifest.files.push(manifest.files[0].clone());
    assert!(validate(&fixture, &manifest, &staged(&manifest)).is_err());
    let mut manifest = plan.manifest.clone();
    manifest.files[0].path = "knowledge/other/orphan.txt".into();
    assert!(validate(&fixture, &manifest, &staged(&manifest)).is_err());
    fixture.duplicate_skill_adapter();
    for conflicting in [
        "C:/different/skills/demo".to_string(),
        fixture
            .root
            .join("skills/Demo")
            .to_string_lossy()
            .into_owned(),
    ] {
        fixture
            .conn
            .execute(
                "UPDATE capability_skills SET source_path=?1 WHERE id='second_adapter'",
                [conflicting],
            )
            .unwrap();
        assert!(validate(&fixture, &plan.manifest, &staged(&plan.manifest)).is_err());
        assert!(
            prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full)
                .is_err()
        );
    }
}

#[test]
fn legacy_and_quick_warn_and_new_marker_is_required() {
    let fixture = Fixture::new();
    fixture.seed();
    let rows = fixture.spill();
    let empty = json!({"files": []});
    assert_eq!(
        validate_capability_assets(&rows, BackupKind::Full, None, None, &[], true)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        validate_capability_assets(&rows, BackupKind::Quick, Some(1), Some(&empty), &[], true)
            .unwrap()
            .len(),
        1
    );
    assert!(validate_capability_assets(&rows, BackupKind::Full, Some(1), None, &[], true).is_err());
    assert!(
        validate_capability_assets(&rows, BackupKind::Full, Some(2), Some(&empty), &[], true)
            .is_err()
    );
    let plan =
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).unwrap();
    assert!(validate_capability_assets(
        &rows,
        BackupKind::Quick,
        Some(1),
        Some(&empty),
        &staged(&plan.manifest),
        true
    )
    .is_err());
    assert!(validate_capability_assets(
        &rows,
        BackupKind::Full,
        None,
        None,
        &staged(&plan.manifest),
        true
    )
    .is_err());
}

#[test]
fn external_references_are_not_copied_and_request_manual_rebind() {
    let fixture = Fixture::new();
    fixture
        .conn
        .execute(
            "INSERT INTO knowledge_documents VALUES('ref','kb','reference','file',NULL)",
            [],
        )
        .unwrap();
    fixture
        .conn
        .execute(
            "INSERT INTO capability_skills VALUES('ref','reference','C:/external/SKILL',0)",
            [],
        )
        .unwrap();
    let plan = prepare_capability_assets(&fixture.conn, None, BackupKind::Full).unwrap();
    assert!(plan.manifest.files.is_empty());
    assert_eq!(validate(&fixture, &plan.manifest, &[]).unwrap().len(), 1);
    fixture
        .conn
        .execute_batch(
            "DELETE FROM knowledge_documents; DELETE FROM capability_skills;
         INSERT INTO knowledge_documents VALUES('note','kb','reference','note',NULL);
         INSERT INTO knowledge_documents VALUES('text','kb','reference','text',NULL);",
        )
        .unwrap();
    assert!(validate(&fixture, &plan.manifest, &[]).unwrap().is_empty());
}

#[test]
fn unicode_installation_matches_its_manifest_without_case_aliases() {
    let fixture = Fixture::new();
    fixture.file("skills/écriture/SKILL.md", b"body");
    fixture
        .conn
        .execute(
            "INSERT INTO capability_skills VALUES('skill','imported',?1,0)",
            params![fixture.root.join("skills/écriture").to_str().unwrap()],
        )
        .unwrap();
    let plan =
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).unwrap();
    assert!(validate(&fixture, &plan.manifest, &staged(&plan.manifest)).is_ok());
}

#[path = "capability_recovery_snapshot_tests.rs"]
mod recovery_snapshot;
