//! 已登记资源的原地修复、目录文件边界与文件提交后的崩溃续跑。
use super::*;
use task_dock_lib::commands::restore::{recover_pending, RestoreFaults};

fn managed_paths(f: &Fixture, dir: &Path, db: &Db) -> (PathBuf, PathBuf) {
    let knowledge = dir
        .join("knowledge")
        .join(managed_rel(db, &f.managed_id).unwrap());
    let skill = PathBuf::from(skills::summary_by_id(db, &f.skill_id).unwrap().source_path);
    assert!(knowledge.starts_with(dir.join("knowledge")));
    assert!(skill.starts_with(dir.join("skills")));
    (knowledge, skill)
}

fn assert_originals_and_index(f: &Fixture, dir: &Path, db: &Db) {
    let (knowledge_path, skill_dir) = managed_paths(f, dir, db);
    assert_eq!(fs::read(&knowledge_path).unwrap(), f.managed_raw);
    knowledge::reindex_document_impl(db, dir, &f.managed_id).unwrap();
    assert_cached(f, db);
    assert_eq!(
        fs::read(skill_dir.join("SKILL.md")).unwrap(),
        SKILL_RAW.as_bytes()
    );
    assert_eq!(
        fs::read(skill_dir.join("assets/payload.bin")).unwrap(),
        BINARY
    );
    assert_eq!(
        skill_files::read_file_content(db, &f.skill_id, "references/nested/guide.md")
            .unwrap()
            .content,
        String::from_utf8(GUIDE.to_vec()).unwrap()
    );
    let rows = skill_index_rows(db);
    let binary_hash = format!("{:x}", Sha256::digest(BINARY));
    assert!(rows.iter().any(|row| {
        row[0] == f.skill_id && row[1] == "assets/payload.bin" && row[6] == binary_hash
    }));
}

#[test]
fn full_repairs_registered_knowledge_and_skill_after_originals_are_moved() {
    let f = Fixture::new();
    let full = f.write(BackupKind::Full, "repair-missing-originals");
    let (dir, db, _) = f.restore(&full, "repair-missing-target", false);
    let (knowledge_path, skill_dir) = managed_paths(&f, &dir, &db);
    let moved_knowledge = f.scratch.0.join("moved-knowledge.md");
    let moved_skill = f.scratch.0.join("moved-skill");
    let allowed_root = f.scratch.0.canonicalize().unwrap();
    for (from, to) in [
        (&knowledge_path, &moved_knowledge),
        (&skill_dir, &moved_skill),
    ] {
        assert!(from.canonicalize().unwrap().starts_with(&allowed_root));
        assert_eq!(to.parent(), Some(f.scratch.0.as_path()));
        assert!(!to.exists());
        fs::rename(from, to).unwrap();
    }
    // 登记仍有效、缓存仍可读，只有磁盘原件离线；有效 Full 应能修复这种状态。
    assert!(managed_rel(&db, &f.managed_id).is_some());
    assert!(!skills::summary_by_id(&db, &f.skill_id).unwrap().missing);
    assert_cached(&f, &db);
    assert!(!knowledge_path.exists());
    assert!(!skill_dir.exists());

    let outcome = restore_bundle(&dir, &db, &full, &RestoreOptions::default()).unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    drop(db);
    let reopened = Db::open(&dir.join("restore.db")).unwrap();
    assert_eq!(
        managed_paths(&f, &dir, &reopened),
        (knowledge_path, skill_dir)
    );
    assert_originals_and_index(&f, &dir, &reopened);
    assert_eq!(fs::read(moved_knowledge).unwrap(), f.managed_raw);
    assert_eq!(
        fs::read(moved_skill.join("SKILL.md")).unwrap(),
        SKILL_RAW.as_bytes()
    );
}

#[test]
fn full_restores_in_place_with_extra_empty_managed_skill_directories() {
    let f = Fixture::new();
    let full = f.write(BackupKind::Full, "empty-directories");
    let (dir, db, _) = f.restore(&full, "empty-directories-target", false);
    let (_, skill_dir) = managed_paths(&f, &dir, &db);
    let extra = skill_dir.join("not-in-file-manifest/nested-empty");
    fs::create_dir_all(&extra).unwrap();
    skill_files::save_document(
        &db,
        &f.skill_id,
        &SKILL_RAW.replace("portable-skill-marker", "current-skill-before-restore"),
    )
    .unwrap();
    assert_ne!(
        fs::read(skill_dir.join("SKILL.md")).unwrap(),
        SKILL_RAW.as_bytes()
    );

    let outcome = restore_bundle(&dir, &db, &full, &RestoreOptions::default()).unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    assert_eq!(managed_paths(&f, &dir, &db).1, skill_dir);
    assert_originals_and_index(&f, &dir, &db);
    assert_eq!(fs::read_dir(extra).unwrap().count(), 0);
}

#[test]
fn full_rejects_extra_managed_skill_files_before_changing_data() {
    let f = Fixture::new();
    let full = f.write(BackupKind::Full, "unlisted-file");
    let (dir, db, _) = f.restore(&full, "unlisted-file-target", false);
    let (knowledge_path, skill_dir) = managed_paths(&f, &dir, &db);
    skill_files::save_document(
        &db,
        &f.skill_id,
        &SKILL_RAW.replace("portable-skill-marker", "keep-current-skill-on-rejection"),
    )
    .unwrap();
    let extra = skill_dir.join("not-in-file-manifest/nested/extra.txt");
    fs::create_dir_all(extra.parent().unwrap()).unwrap();
    fs::write(&extra, b"unlisted-file-must-survive").unwrap();
    let skill_before = fs::read(skill_dir.join("SKILL.md")).unwrap();
    let knowledge_before = fs::read(&knowledge_path).unwrap();
    let index_before = skill_index_rows(&db);
    let cached_before = serde_json::to_value(skills::get_impl(&db, &f.skill_id).unwrap()).unwrap();

    let error = restore_bundle(&dir, &db, &full, &RestoreOptions::default())
        .unwrap_err()
        .to_string();
    assert!(error.contains("清单外"), "{error}");
    assert_eq!(fs::read(&extra).unwrap(), b"unlisted-file-must-survive");
    assert_eq!(fs::read(skill_dir.join("SKILL.md")).unwrap(), skill_before);
    assert_eq!(fs::read(knowledge_path).unwrap(), knowledge_before);
    assert_eq!(skill_index_rows(&db), index_before);
    assert_eq!(
        serde_json::to_value(skills::get_impl(&db, &f.skill_id).unwrap()).unwrap(),
        cached_before
    );
    assert!(recover_pending(&dir, &db).unwrap().is_none());
}

#[test]
fn full_crash_after_overwriting_managed_file_resumes_from_reopened_database() {
    let f = Fixture::new();
    let full = f.write(BackupKind::Full, "crash-after-managed-file");
    let (dir, db, _) = f.restore(&full, "crash-managed-target", false);
    let (_, skill_dir) = managed_paths(&f, &dir, &db);
    let expected_index_count = skill_index_rows(&db).len();
    let read = backup::read_bundle(&full, &f.scratch.0.join("read-crash-order")).unwrap();
    let manifest_rel = format!(
        "skills/{}/SKILL.md",
        skill_dir.file_name().unwrap().to_string_lossy()
    );
    // 序号来自真实包顺序：故障必须发生在 manifest 已覆盖、后续附件未提交时。
    let overwritten = read
        .assets
        .iter()
        .position(|asset| asset.rel == manifest_rel)
        .unwrap();
    let later = read
        .assets
        .iter()
        .skip(overwritten + 1)
        .find(|asset| asset.rel.starts_with("skills/"))
        .unwrap();
    let later_path = dir.join(&later.rel);
    let later_original = fs::read(&later.path).unwrap();
    let later_before = b"later-file-not-yet-restored";
    skill_files::save_document(
        &db,
        &f.skill_id,
        &SKILL_RAW.replace("portable-skill-marker", "manifest-before-crash"),
    )
    .unwrap();
    fs::write(&later_path, later_before).unwrap();
    assert_ne!(
        fs::read(skill_dir.join("SKILL.md")).unwrap(),
        SKILL_RAW.as_bytes()
    );
    assert_ne!(later_before.as_slice(), later_original.as_slice());

    let error = restore_bundle(
        &dir,
        &db,
        &full,
        &RestoreOptions {
            faults: RestoreFaults {
                crash_after_file: Some(overwritten),
                ..Default::default()
            },
            ..Default::default()
        },
    )
    .unwrap_err()
    .to_string();
    assert!(error.contains("模拟进程中断"), "{error}");
    assert_eq!(
        fs::read(skill_dir.join("SKILL.md")).unwrap(),
        SKILL_RAW.as_bytes()
    );
    assert_eq!(fs::read(&later_path).unwrap(), later_before);
    drop(db);

    let reopened = Db::open(&dir.join("restore.db")).unwrap();
    let recovered = recover_pending(&dir, &reopened)
        .unwrap()
        .expect("应续跑已提交的恢复");
    assert_eq!(recovered.state, RestoreState::Completed);
    assert_eq!(recovered.action, "forward_completed");
    assert_eq!(fs::read(later_path).unwrap(), later_original);
    assert_originals_and_index(&f, &dir, &reopened);
    assert_eq!(skill_index_rows(&reopened).len(), expected_index_count);
    assert!(recover_pending(&dir, &reopened).unwrap().is_none());
}
