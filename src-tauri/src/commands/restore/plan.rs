//! 恢复计划构建。

use super::*;

pub(crate) fn build_plan(
    trusted: &TrustedPlan,
    read: &ReadBackup,
    data_dir: &Path,
    clipboard_dir: &Path,
    shelf_dir: &Path,
    voice_pack_dir: &Path,
    archive_dir: &Path,
    vault_root: &Path,
) -> AppResult<Vec<PlannedFile>> {
    let mut plan = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    capabilities::check_skill_directories(
        data_dir,
        read.assets.iter().map(|asset| asset.rel.as_str()),
    )?;
    for asset in &read.assets {
        let rel = asset.rel.clone();
        backup::safe_asset_rel(&rel)?;
        // 暂存架托管文件带 `shelf/` 前缀，落盘时剥离为相对 shelf 根目录的路径
        if let Some(sub) = rel.strip_prefix("shelf/") {
            let sub = backup::safe_shelf_rel(sub)?;
            push_planned(
                trusted,
                &mut plan,
                &mut seen,
                "asset",
                &rel,
                asset,
                shelf_dir.join(sub),
                vault_root.join("assets").join(&rel),
            )?;
        } else if let Some(filename) = rel.strip_prefix("voice/") {
            crate::audio::voice_packs::ensure_root(voice_pack_dir)?;
            push_planned(
                trusted,
                &mut plan,
                &mut seen,
                "asset",
                &rel,
                asset,
                voice_pack_dir.join(filename),
                vault_root.join("assets").join(&rel),
            )?;
        } else if rel.starts_with("skills/") || rel.starts_with("knowledge/") {
            let destination =
                backup::capability_assets::ensure_capability_destination(data_dir, &rel)?;
            push_planned(
                trusted,
                &mut plan,
                &mut seen,
                "asset",
                &rel,
                asset,
                destination,
                vault_root.join("assets").join(&rel),
            )?;
        } else if let Some(sub) = rel.strip_prefix("collab/") {
            // 协作可视化资产：恢复到当前设备数据目录，不沿用旧绝对路径。
            push_planned(
                trusted,
                &mut plan,
                &mut seen,
                "asset",
                &rel,
                asset,
                data_dir.join("collab-assets").join(sub),
                vault_root.join("assets").join(&rel),
            )?;
        } else {
            push_planned(
                trusted,
                &mut plan,
                &mut seen,
                "asset",
                &rel,
                asset,
                clipboard_dir.join(&rel),
                vault_root.join("assets").join(&rel),
            )?;
        }
    }
    for archive in &read.archives {
        let name = archive.name.clone();
        push_planned(
            trusted,
            &mut plan,
            &mut seen,
            "archive",
            &name,
            archive,
            archive_dir.join(&name),
            vault_root.join("archives").join(&name),
        )?;
    }
    Ok(plan)
}

/// 协作可视化资产路径回写：把备份里的旧设备绝对路径映射到当前数据目录。
///
/// - 文件存在且 SHA-256/大小与数据库记录一致 → 写入新的绝对路径；
/// - 文件缺失或校验不符 → `path=''`、`status='missing'`（仅 active 行），并返回警告；
/// - 任何情况下都不让数据库继续指向不存在的文件。
/// 目录/文件名单段校验：不允许分隔符、上级引用或空名（资产名已是导入时清洗过的形式，
/// 这里不再二次清洗，否则长度截断会改掉真实文件名）。
pub(crate) fn safe_path_component(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains(['/', '\\', '\0'])
    {
        return None;
    }
    Some(trimmed)
}

pub(crate) fn remap_collab_asset_paths(
    db: &Db,
    data_dir: &Path,
) -> AppResult<(usize, usize, Vec<String>)> {
    let root = data_dir.join("collab-assets");
    db.with_transaction(|conn: &rusqlite::Connection| {
        let mut rows: Vec<(String, String, String, String, i64)> = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, project_id, path, sha256, size_bytes FROM collab_visual_assets",
            )?;
            let mapped = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })?;
            for row in mapped {
                rows.push(row?);
            }
        }
        let mut remapped = 0usize;
        let mut missing = 0usize;
        let mut warnings = Vec::new();
        for (id, project_id, old_path, sha, size) in rows {
            let file = Path::new(&old_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            let target = match safe_path_component(&file) {
                Some(file) => Some(
                    root.join(crate::collab::util::sanitize_filename(&project_id))
                        .join(file),
                ),
                None => None,
            };
            let verified = match target.as_deref() {
                Some(path) if path.is_file() => {
                    let (actual_size, actual_sha) = backup::sha256_file(path)?;
                    actual_size == size as u64 && actual_sha == sha
                }
                _ => false,
            };
            if !verified {
                missing += 1;
                warnings.push(format!(
                    "协作资产 {id} 的文件未随备份恢复（或 SHA-256 不符），已标记为 missing"
                ));
                conn.execute(
                    "UPDATE collab_visual_assets
                     SET path='', status = CASE WHEN status='active' THEN 'missing' ELSE status END
                     WHERE id=?1",
                    rusqlite::params![id],
                )?;
                continue;
            }
            let path = target.expect("已验证存在").to_string_lossy().to_string();
            conn.execute(
                "UPDATE collab_visual_assets SET path=?2 WHERE id=?1",
                rusqlite::params![id, path],
            )?;
            remapped += 1;
        }
        Ok((remapped, missing, warnings))
    })
}

pub(crate) fn push_planned(
    trusted: &TrustedPlan,
    plan: &mut Vec<PlannedFile>,
    seen: &mut HashSet<String>,
    kind: &str,
    rel: &str,
    staged: &dyn StagedAssetLike,
    dest: PathBuf,
    vault: PathBuf,
) -> AppResult<()> {
    let key = format!("{}/{}", kind, rel);
    if !seen.insert(key) {
        return Err(AppError::Validation(format!(
            "恢复计划存在重复目标文件: {}",
            rel
        )));
    }
    let mut file = PlannedFile {
        kind: kind.to_string(),
        rel: rel.to_string(),
        staged: staged.staged_path().to_string_lossy().to_string(),
        dest: dest.to_string_lossy().to_string(),
        vault: vault.to_string_lossy().to_string(),
        existed: false,
        size: staged.staged_size(),
        sha256: staged.staged_sha().to_string(),
        vault_sha256: None,
        vault_size: None,
    };
    validate_planned(trusted, &file)?;
    file.existed = dest.exists();
    if file.existed {
        let (size, sha) = backup::sha256_file(&dest)?;
        file.vault_sha256 = Some(sha);
        file.vault_size = Some(size);
        backup::preserve_file(&dest, &vault)?;
    }
    plan.push(file);
    Ok(())
}
