//! 受管导入复用统一文件索引；旧记录仅在索引缺失时补齐一次。
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{index_installation, safe_join};

pub(super) struct InstallRow {
    pub id: String,
    pub name: String,
    pub source_path: String,
    pub source_kind: String,
    pub missing: i64,
}

pub(super) fn load_install(conn: &Connection, installation_id: &str) -> AppResult<InstallRow> {
    let row = conn
        .query_row(
            "SELECT id, name, source_path, source_kind, missing FROM capability_skills WHERE id=?1",
            [installation_id],
            |r| {
                Ok(InstallRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    source_path: r.get(2)?,
                    source_kind: r.get(3)?,
                    missing: r.get(4)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Skill 安装实例不存在: {installation_id}")))?;
    Ok(row)
}

pub(crate) fn persist_skill_with_index(
    db: &Db,
    dir: &Path,
    source_kind: &str,
    persist: impl FnOnce(&Connection) -> AppResult<bool>,
) -> AppResult<bool> {
    db.with_transaction(|conn| {
        let created = persist(conn)?;
        if source_kind == "imported" {
            let id: String = conn.query_row(
                "SELECT id FROM capability_skills WHERE source_path=?1 AND source_kind='imported'",
                [dir.to_string_lossy().to_string()],
                |row| row.get(0),
            )?;
            index_managed_installation(conn, &id, dir)?;
        }
        Ok(created)
    })
}

fn index_managed_installation(
    conn: &Connection,
    installation_id: &str,
    dir: &Path,
) -> AppResult<()> {
    if std::fs::symlink_metadata(dir)?.file_type().is_symlink() {
        return Err(AppError::Forbidden(
            "受管 Skill 根目录不能是符号链接".into(),
        ));
    }
    let manifest = safe_join(dir, "SKILL.md")?;
    if !manifest.is_file()
        || std::fs::symlink_metadata(&manifest)?
            .file_type()
            .is_symlink()
    {
        return Err(AppError::Validation(
            "受管 Skill 缺少可读取的 SKILL.md".into(),
        ));
    }
    let outcome = index_installation(conn, installation_id, dir)?;
    conn.execute(
        "UPDATE capability_skills SET manifest_hash=?2, package_hash=?3, package_id=?3, \
         file_count=?4, source_scope='managed' WHERE id=?1 AND source_kind='imported'",
        params![
            installation_id,
            outcome.manifest_hash,
            outcome.package_hash,
            outcome.file_count
        ],
    )?;
    Ok(())
}

fn unindexed_managed(conn: &Connection, id: &str) -> AppResult<Option<InstallRow>> {
    let row = load_install(conn, id)?;
    if row.source_kind != "imported" || row.missing != 0 {
        return Ok(None);
    }
    let indexed: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM capability_skill_files WHERE installation_id=?1)",
        [id],
        |row| row.get(0),
    )?;
    Ok((!indexed).then_some(row))
}

pub(super) fn ensure_managed_index(db: &Db, id: &str) -> AppResult<()> {
    // 正常访问只查询 DB；已建索引的安装不重新遍历、校验或哈希磁盘文件。
    if db.with_read(|conn| unindexed_managed(conn, id))?.is_none() {
        return Ok(());
    }
    db.with_transaction(|conn| {
        // 另一读取/导入可能已补齐；在写事务内重查，避免重复建索引。
        if let Some(row) = unindexed_managed(conn, id)? {
            let dir = crate::file_workspace::validate_dir(
                &crate::file_workspace::validate_abs_path(&row.source_path)?,
            )?;
            index_managed_installation(conn, id, &dir)?;
        }
        Ok(())
    })
}

#[cfg(test)]
#[path = "managed_index_tests.rs"]
mod tests;
