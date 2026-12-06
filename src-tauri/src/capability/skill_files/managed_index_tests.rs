use std::fs;
use std::path::{Path, PathBuf};

use crate::capability::{skill_files, skills};
use crate::db::Db;
use crate::error::{AppError, AppResult};

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("td-managed-index-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let path = self.0.canonicalize().unwrap();
        let temp = std::env::temp_dir().canonicalize().unwrap();
        if path.parent() == Some(temp.as_path())
            && path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("td-managed-index-")
        {
            let _ = fs::remove_dir_all(path);
        }
    }
}

fn write_source(root: &Path) -> PathBuf {
    let source = root.join("source");
    fs::create_dir_all(source.join("templates")).unwrap();
    fs::create_dir_all(source.join("prompts")).unwrap();
    fs::write(
        source.join("SKILL.md"),
        "---\nname: managed-index-fixture\ndescription: index regression\n---\nUse the template.",
    )
    .unwrap();
    fs::write(source.join("templates/old.md"), "# Template").unwrap();
    fs::write(source.join("prompts/draft.txt"), "Draft prompt").unwrap();
    source
}

fn import(db: &Db, root: &Path, source: &Path) -> skills::SkillDetail {
    skills::import_impl(
        db,
        &root.join("data"),
        source.to_str().unwrap(),
        None,
        None,
        None,
        None,
    )
    .unwrap()
}

fn paths(db: &Db, id: &str) -> Vec<String> {
    db.with_read(|conn| {
        let mut statement = conn.prepare("SELECT relative_path FROM capability_skill_files WHERE installation_id=?1 AND is_dir=0 ORDER BY relative_path")?;
        let rows = statement.query_map([id], |row| row.get(0))?;
        Ok::<_, AppError>(rows.collect::<Result<Vec<_>, _>>()?)
    }).unwrap()
}

fn list_templates(db: &Db, id: &str) -> AppResult<skill_files::SkillFilePage> {
    skill_files::list_files(
        db,
        &skill_files::SkillFileQuery {
            installation_id: id.into(),
            relative_dir: Some("templates".into()),
            offset: None,
            limit: None,
            query: None,
            category: None,
        },
    )
}

fn clear_index(db: &Db, id: &str) {
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM capability_skill_files WHERE installation_id=?1", [id])?;
        conn.execute("UPDATE capability_skills SET manifest_hash='',package_hash='',package_id='',file_count=0,source_scope='user' WHERE id=?1", [id])?;
        Ok(())
    }).unwrap();
}

#[test]
fn new_import_commits_files_and_metadata_together() {
    let scratch = Scratch::new();
    let db = Db::open_in_memory().unwrap();
    let imported = import(&db, &scratch.0, &write_source(&scratch.0));
    assert_eq!(imported.summary.source_kind, "imported");
    assert_eq!(
        paths(&db, &imported.summary.id),
        ["SKILL.md", "prompts/draft.txt", "templates/old.md"]
    );
    db.with_read(|conn| {
        let (manifest, package, package_id, count, scope): (String, String, String, i64, String) = conn.query_row(
            "SELECT manifest_hash,package_hash,package_id,file_count,source_scope FROM capability_skills WHERE id=?1",
            [&imported.summary.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)))?;
        assert!(!manifest.is_empty());
        assert!(!package.is_empty());
        assert_eq!(package, package_id);
        assert_eq!(count, 3);
        assert_eq!(scope, "managed");
        Ok(())
    }).unwrap();
}

#[test]
fn repeated_import_replaces_index_without_duplicating_installation() {
    let scratch = Scratch::new();
    let db = Db::open_in_memory().unwrap();
    let source = write_source(&scratch.0);
    let first = import(&db, &scratch.0, &source);
    fs::remove_file(source.join("templates/old.md")).unwrap();
    fs::write(source.join("templates/new.md"), "# Updated").unwrap();
    let second = import(&db, &scratch.0, &source);
    assert_eq!(first.summary.id, second.summary.id);
    assert_eq!(
        paths(&db, &second.summary.id),
        ["SKILL.md", "prompts/draft.txt", "templates/new.md"]
    );
    assert_eq!(
        skills::list_impl(&db, None, None, None, None)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn historical_import_repairs_once_then_reads_only_the_cached_index() {
    let scratch = Scratch::new();
    let db = Db::open_in_memory().unwrap();
    let imported = import(&db, &scratch.0, &write_source(&scratch.0));
    let id = &imported.summary.id;
    clear_index(&db, id);
    assert_eq!(
        list_templates(&db, id).unwrap().nodes[0].relative_path,
        "templates/old.md"
    );
    let managed = PathBuf::from(&imported.summary.source_path);
    let moved = scratch.0.join("cached-package");
    assert!(managed.starts_with(&scratch.0) && moved.starts_with(&scratch.0));
    fs::rename(managed, moved).unwrap();
    assert_eq!(
        list_templates(&db, id).unwrap().nodes[0].relative_path,
        "templates/old.md"
    );
}

#[test]
fn missing_and_discovered_installations_are_not_backfilled() {
    let scratch = Scratch::new();
    let db = Db::open_in_memory().unwrap();
    let imported = import(&db, &scratch.0, &write_source(&scratch.0));
    let id = &imported.summary.id;
    clear_index(&db, id);
    for update in [
        "source_kind='discovered',missing=0",
        "source_kind='imported',missing=1",
    ] {
        db.with_conn(|conn| {
            conn.execute(
                &format!("UPDATE capability_skills SET {update} WHERE id=?1"),
                [id],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(list_templates(&db, id).unwrap().nodes.is_empty());
        assert!(paths(&db, id).is_empty());
    }
}

#[test]
fn failed_metadata_update_rolls_back_the_rebuilt_index() {
    let scratch = Scratch::new();
    let db = Db::open_in_memory().unwrap();
    let imported = import(&db, &scratch.0, &write_source(&scratch.0));
    let id = &imported.summary.id;
    clear_index(&db, id);
    db.with_conn(|conn| { conn.execute_batch("CREATE TRIGGER reject_managed_metadata BEFORE UPDATE OF file_count ON capability_skills BEGIN SELECT RAISE(ABORT,'blocked metadata'); END;")?; Ok(()) }).unwrap();
    assert!(list_templates(&db, id).is_err());
    assert!(paths(&db, id).is_empty());
}
