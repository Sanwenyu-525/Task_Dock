//! 受管原件快照：对外 Full 严格完整；本机恢复点只跳过已确认不存在的源文件。

use super::paths::{component_ok, is_link, open_source, path_key};
use super::*;
use std::fs::OpenOptions;
use std::io::{Read, Write};

impl Drop for CapabilityAssetPlan {
    fn drop(&mut self) {
        if let Some(root) = &self.snapshot_root {
            // 只清理本模块创建的直接临时子目录，不跟随被替换的reparse根。
            if root
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("taskdock-capability-backup-"))
                && root.parent() == std::fs::canonicalize(std::env::temp_dir()).ok().as_deref()
                && std::fs::symlink_metadata(root)
                    .is_ok_and(|meta| meta.is_dir() && !is_link(&meta))
            {
                let _ = std::fs::remove_dir_all(root);
            }
        }
    }
}

impl CapabilityAssetPlan {
    pub(super) fn add(&mut self, data_dir: &Path, rel: &str, local: bool) -> AppResult<()> {
        validate_capability_asset_rel(rel)?;
        if self.manifest.files.len() >= MAX_FILES || !self.seen.insert(rel.to_uppercase()) {
            return Err(invalid("受管资料资产超出文件上限或路径重复"));
        }
        let path = ensure_capability_destination(data_dir, rel)?;
        let Some(mut source) = available_source(open_source(data_dir, rel), &path, local)? else {
            self.incomplete_snapshot = true;
            return Ok(());
        };
        let expected_size = source.metadata()?.len();
        let remaining = MAX_TOTAL_BYTES.saturating_sub(self.bytes);
        if expected_size > remaining {
            return Err(invalid("受管资料原件超过2GiB总预算，未生成完整备份"));
        }
        if self.snapshot_root.is_none() {
            let root = std::fs::canonicalize(std::env::temp_dir())?.join(format!(
                "taskdock-capability-backup-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir(&root)?;
            self.snapshot_root = Some(root);
        }
        let snapshot = self.snapshot_root.as_ref().unwrap().join(rel);
        std::fs::create_dir_all(snapshot.parent().unwrap())?;
        let mut target = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&snapshot)?;
        let copied = std::io::copy(
            &mut Read::by_ref(&mut source).take(remaining + 1),
            &mut target,
        )?;
        target.flush()?;
        if copied != expected_size || copied > remaining {
            return Err(AppError::Conflict("受管资料原件在复制期间发生变化".into()));
        }
        let (size, sha256) = hash_file(&snapshot)?;
        self.bytes += size;
        self.manifest.files.push(CapabilityAssetEntry {
            path: rel.to_string(),
            size,
            sha256,
        });
        Ok(())
    }
}

fn walk_skill(
    plan: &mut CapabilityAssetPlan,
    data_dir: &Path,
    rel: &str,
    depth: usize,
    visited: &mut usize,
    local: bool,
) -> AppResult<()> {
    if depth > MAX_DEPTH {
        return Err(invalid("受管Skill目录超出备份深度预算，未截断备份"));
    }
    // 目录也经过同一组件校验：追加普通叶子后检查父级，不要求该叶子存在。
    let path = ensure_capability_destination(data_dir, &format!("{rel}/.backup-check"))?
        .parent()
        .unwrap()
        .to_path_buf();
    let Some(source) = available_source(
        std::fs::read_dir(&path).map_err(AppError::from),
        &path,
        local,
    )?
    else {
        plan.incomplete_snapshot = true;
        return Ok(());
    };
    let mut entries = Vec::new();
    for entry in source {
        *visited += 1;
        if *visited > MAX_TREE_ENTRIES {
            return Err(invalid("受管Skill目录条目超过备份预算，未截断备份"));
        }
        entries.push(entry?);
    }
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| invalid("受管Skill文件名不是合法Unicode"))?;
        if !component_ok(&name) {
            return Err(invalid("受管Skill附件名称非法"));
        }
        let child = format!("{rel}/{name}");
        let Some(meta) = available_source(
            std::fs::symlink_metadata(entry.path()).map_err(AppError::from),
            &entry.path(),
            local,
        )?
        else {
            plan.incomplete_snapshot = true;
            continue;
        };
        if is_link(&meta) {
            return Err(invalid("受管Skill包含符号链接或reparse point，未生成备份"));
        }
        if meta.is_dir() {
            walk_skill(plan, data_dir, &child, depth + 1, visited, local)?;
        } else if meta.is_file() {
            plan.add(data_dir, &child, local)?;
        } else {
            return Err(invalid("受管Skill附件不是普通文件"));
        }
    }
    Ok(())
}

pub(crate) fn prepare_capability_assets(
    conn: &Connection,
    data_dir: Option<&Path>,
    kind: BackupKind,
) -> AppResult<CapabilityAssetPlan> {
    prepare_capability_assets_for_snapshot(conn, data_dir, kind, false)
}

pub(crate) fn prepare_capability_assets_for_snapshot(
    conn: &Connection,
    data_dir: Option<&Path>,
    kind: BackupKind,
    local_recovery_snapshot: bool,
) -> AppResult<CapabilityAssetPlan> {
    let mut plan = CapabilityAssetPlan {
        manifest: CapabilityAssetManifest::default(),
        incomplete_snapshot: false,
        warnings: Vec::new(),
        snapshot_root: None,
        bytes: 0,
        seen: BTreeSet::new(),
    };
    let mut missing_knowledge = 0usize;
    let mut missing_skills = 0usize;
    let mut managed = 0usize;
    let mut documents = conn.prepare("SELECT kb_id, managed_rel_path FROM knowledge_documents WHERE source_mode='imported' AND source_kind IN ('file','folder') ORDER BY kb_id, id")?;
    let rows = documents.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
    })?;
    for row in rows {
        managed += 1;
        let (kb, relative) = row?;
        let Some(relative) = relative else {
            missing_knowledge += 1;
            continue;
        };
        if kind == BackupKind::Quick {
            continue;
        }
        let record = format!("knowledge/{relative}");
        validate_capability_asset_rel(&record)?;
        if relative.split('/').next() != Some(kb.as_str()) {
            return Err(invalid("知识原件目录与知识库归属不一致"));
        }
        plan.add(
            data_dir.ok_or_else(|| invalid("Full备份受管原件需要应用数据目录"))?,
            &record,
            local_recovery_snapshot,
        )?;
    }
    let mut installations = conn.prepare("SELECT source_path, missing FROM capability_skills WHERE source_kind='imported' ORDER BY source_path, id")?;
    let rows = installations.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    let mut visited = 0;
    let mut roots = BTreeMap::new();
    for row in rows {
        managed += 1;
        let (source, missing) = row?;
        if missing != 0 {
            missing_skills += 1;
            continue;
        }
        if kind == BackupKind::Quick {
            continue;
        }
        let root = data_dir.ok_or_else(|| invalid("Full备份受管Skill需要应用数据目录"))?;
        let Some(basename) = register_skill_installation(&mut roots, &source)? else {
            continue;
        };
        if path_key(Path::new(&source)) != path_key(&root.join("skills").join(&basename)) {
            return Err(invalid("imported Skill登记路径不在应用受管skills目录内"));
        }
        let prefix = format!("skills/{basename}");
        let first = plan.manifest.files.len();
        walk_skill(
            &mut plan,
            root,
            &prefix,
            0,
            &mut visited,
            local_recovery_snapshot,
        )?;
        if !plan.manifest.files[first..].iter().any(|entry| {
            entry
                .path
                .eq_ignore_ascii_case(&format!("{prefix}/SKILL.md"))
        }) {
            let path = ensure_capability_destination(root, &format!("{prefix}/SKILL.md"))?;
            if available_source(
                std::fs::symlink_metadata(&path).map_err(AppError::from),
                &path,
                local_recovery_snapshot,
            )?
            .is_some()
            {
                return Err(invalid("受管Skill缺少SKILL.md原件"));
            }
            plan.incomplete_snapshot = true;
        }
    }
    if kind == BackupKind::Quick && managed > 0 {
        plan.warnings
            .push("Quick仅备份受管资料记录与缓存，不含原件；需要原件时请使用Full备份。".into());
    }
    if missing_knowledge + missing_skills > 0 {
        plan.warnings.push(format!("已标明缺件的受管资料仅保留缓存：知识原件{missing_knowledge}项，Skill {missing_skills}项。"));
    }
    if plan.incomplete_snapshot {
        plan.warnings.push("本机恢复点保留原数据库记录，跳过已确认不存在的受管原件；该恢复点只可作为部分备份恢复。".into());
    }
    plan.manifest.files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(plan)
}

// 仅源对象的 NotFound 可以降级；临时副本、复制与摘要错误不经过这里。
// 再查一次元数据，避免把现存对象的读取失败当成缺失；权限与错误对象类型仍报错。
pub(super) fn available_source<T>(
    result: AppResult<T>,
    path: &Path,
    local: bool,
) -> AppResult<Option<T>> {
    match result {
        Ok(source) => Ok(Some(source)),
        Err(AppError::Io(error)) if local && error.kind() == std::io::ErrorKind::NotFound => {
            match std::fs::symlink_metadata(path) {
                Err(check) if check.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(check) => Err(check.into()),
                Ok(_) => Err(error.into()),
            }
        }
        Err(error) => Err(error),
    }
}
