//! 将备份中的安装与资料绑定到本次随包交付的文件。原机绝对路径不能作为恢复授权。

use super::*;
use serde_json::{json, Value};
use std::io::BufWriter;

fn rewrite_rows(
    dir: &Path,
    table: &str,
    mut update: impl FnMut(&mut Value) -> AppResult<()>,
) -> AppResult<()> {
    let original = dir.join(format!("{table}.jsonl"));
    if !original.try_exists()? {
        return Ok(());
    }
    let rewritten = original.with_extension("restore-tmp");
    let mut out = BufWriter::new(std::fs::File::create(&rewritten)?);
    backup::for_each_spilled_row(dir, table, |_, mut row| {
        update(&mut row)?;
        serde_json::to_writer(&mut out, &row)?;
        out.write_all(b"\n")?;
        Ok(())
    })?;
    out.flush()?;
    drop(out);
    backup::commit_file(&rewritten, &original)
}

fn installation_name(manifest: &str) -> Option<&str> {
    let (folder, name) = manifest.strip_prefix("skills/")?.rsplit_once('/')?;
    (!folder.contains('/') && name.eq_ignore_ascii_case("SKILL.md")).then_some(folder)
}

pub(super) fn prepare_rows(read: &ReadBackup, data_dir: &Path) -> AppResult<()> {
    let files: HashSet<_> = read.assets.iter().map(|asset| asset.rel.as_str()).collect();
    let installed: std::collections::HashMap<_, _> = files
        .iter()
        .filter_map(|rel| installation_name(rel))
        .map(|name| (name.to_uppercase(), name))
        .collect();
    rewrite_rows(&read.rows_dir, "knowledge_documents", |row| {
        if !matches!(row["source_kind"].as_str(), Some("file" | "folder")) {
            return Ok(());
        }
        row["source_path"] = Value::Null;
        if row["source_mode"] == "imported" {
            let rel = row["managed_rel_path"].as_str().unwrap_or_default();
            if !files.contains(format!("knowledge/{rel}").as_str()) {
                row["managed_rel_path"] = Value::Null;
            }
        }
        Ok(())
    })?;
    rewrite_rows(&read.rows_dir, "capability_skills", |row| {
        let source = row["source_path"].as_str().unwrap_or_default();
        let restored = if row["source_kind"] == "imported"
            && row["missing"].as_i64() != Some(1)
            && !installed.is_empty()
        {
            let name = backup::capability_assets::imported_skill_basename(source)?;
            installed.get(&name.to_uppercase())
        } else {
            None
        };
        if let Some(name) = restored {
            row["source_path"] = json!(data_dir.join("skills").join(name).to_string_lossy());
        } else {
            // source_path 有唯一约束。为每条未绑定安装保留独立本机占位地址，
            // 使旧版只按路径打开文件的读取器也无法命中原机的安装。
            let id = row["id"]
                .as_str()
                .ok_or_else(|| AppError::Validation("Skill 缺少安装 ID".into()))?;
            let key = crate::capability::content_hash(id.as_bytes());
            let detached_path = data_dir.join("restore").join("unbound-skills").join(key);
            if detached_path.try_exists()? {
                return Err(AppError::Validation(
                    "未绑定 Skill 的保留路径已被占用".into(),
                ));
            }
            row["source_path"] = json!(detached_path.to_string_lossy());
            row["missing"] = json!(1);
            row["source_root_id"] = json!("");
            row["agent_load_state"] = json!("unknown");
            row["access_status"] = json!("unreadable");
        }
        Ok(())
    })?;
    Ok(())
}

/// 避免在旧安装目录上逐个覆盖文件后，将备份外的附件或脚本一起索引进恢复的安装。
pub(super) fn check_skill_directories<'a>(
    data_dir: &Path,
    files: impl Iterator<Item = &'a str>,
) -> AppResult<()> {
    let mut expected = HashSet::new();
    let mut roots = HashSet::new();
    for rel in files.filter(|rel| rel.starts_with("skills/")) {
        backup::safe_asset_rel(rel)?;
        let path = Path::new(rel);
        for parent in path.ancestors().take_while(|p| p.components().count() >= 2) {
            expected.insert(data_dir.join(parent));
            if parent.components().count() == 2 {
                roots.insert(data_dir.join(parent));
            }
        }
    }
    let mut dirs: Vec<_> = roots.into_iter().collect();
    let mut visited = 0;
    while let Some(dir) = dirs.pop() {
        let rel = dir
            .strip_prefix(data_dir)
            .map_err(|_| AppError::Validation("Skill 目标目录越界".into()))?;
        let probe = format!("{}/SKILL.md", rel.to_string_lossy().replace('\\', "/"));
        backup::capability_assets::ensure_capability_destination(data_dir, &probe)?;
        if !dir.try_exists()? {
            continue;
        }
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            visited += 1;
            if visited > backup::capability_assets::MAX_TREE_ENTRIES {
                return Err(AppError::Validation("目标 Skill 目录超过遍历上限".into()));
            }
            if entry.file_type()?.is_dir() {
                dirs.push(path);
            } else if !expected.contains(&path) {
                return Err(AppError::Conflict(format!(
                    "目标 Skill 目录已有备份清单外的文件，已停止恢复：{}",
                    path.display()
                )));
            }
        }
    }
    Ok(())
}

/// 文件提交后重建派生索引。事务失败由恢复日志回滚，崩溃续跑可重复执行。
pub(super) fn index_restored_skills(
    db: &Db,
    data_dir: &Path,
    journal: &RestoreJournal,
) -> AppResult<()> {
    check_skill_directories(data_dir, journal.plan.iter().map(|f| f.rel.as_str()))?;
    let manifests: HashSet<_> = journal
        .plan
        .iter()
        .filter_map(|file| installation_name(&file.rel))
        .collect();
    if manifests.is_empty() {
        return Ok(());
    }
    db.with_transaction(|conn| {
        for name in manifests {
            let dir = data_dir.join("skills").join(name);
            let mut query = conn.prepare("SELECT id FROM capability_skills WHERE source_kind='imported' AND missing=0 AND source_path=?1")?;
            let ids = query.query_map([dir.to_string_lossy().as_ref()], |row| row.get::<_,String>(0))?;
            for id in ids {
                let id = id?;
                let index = crate::capability::skill_files::index_installation(conn, &id, &dir)?;
                conn.execute("UPDATE capability_skills SET manifest_hash=?2, package_hash=?3, package_id=?3, file_count=?4 WHERE id=?1",
                    rusqlite::params![id,index.manifest_hash,index.package_hash,index.file_count])?;
            }
        }
        Ok(())
    })
}

// 安装索引由删除安装的外键级联清理。恢复失败时，原设备的外部目录可能已离线，
// 因而在本地恢复点旁留存原索引，回滚时无需重新读取任何外部文件。
pub(super) fn restore_rollback_index_in_conn(
    conn: &rusqlite::Connection,
    session: &Path,
    device_snapshot: Option<&rusqlite::Connection>,
) -> AppResult<()> {
    if !session.join("capability_skill_files.jsonl").try_exists()? {
        // The device sidecar has always been created after this index. An older
        // journal may lack both, but a present device snapshot with a missing
        // index is incomplete. Do not claim success and delete its private drafts.
        if device_snapshot.is_some() {
            return Err(AppError::Validation(
                "本机恢复点的技能索引缺失，恢复副本仍保留".into(),
            ));
        }
        return Ok(());
    }
    if let Some(snapshot) = device_snapshot {
        backup::device_tables::restore_rollback_tables_from_snapshot(conn, snapshot)?;
    }
    conn.execute("DELETE FROM capability_skill_files", [])?;
    let mut insert = conn.prepare("INSERT INTO capability_skill_files
        (installation_id,relative_path,is_dir,size_bytes,modified_at,category,file_hash)
        SELECT json_extract(?1,'$[0]'), json_extract(?1,'$[1]'), json_extract(?1,'$[2]'),
               json_extract(?1,'$[3]'), json_extract(?1,'$[4]'), json_extract(?1,'$[5]'), json_extract(?1,'$[6]')")?;
    // Unlike a portable optional section, the already-present local index
    // must be readable. File disappearance during restore is an error, not empty.
    backup::for_each_required_spilled_row(session, "capability_skill_files", |_, row| {
        insert.execute([row.to_string()])?;
        Ok(())
    })
}
