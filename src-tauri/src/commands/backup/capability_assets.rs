//! 能力中心受管原件：Full携带原件，Quick只携带记录；外部引用不自动复制。
//! 文件清单来自真实目录，不能以可能截断的Skill文件索引代替。

use super::{
    for_each_spilled_row, hash_file, write_asset_unchecked, BackupKind, BundleWriter, StagedAsset,
};
use crate::error::{AppError, AppResult};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

#[path = "capability_asset_paths.rs"]
mod paths;
use paths::path_spelling;
#[path = "capability_recovery_snapshot.rs"]
mod snapshot;
pub(crate) use paths::{
    ensure_capability_destination, imported_skill_basename, validate_capability_asset_rel,
};
pub(crate) use snapshot::{prepare_capability_assets, prepare_capability_assets_for_snapshot};

pub(super) const MAX_FILES: usize = 20_000;
const MAX_ROWS: usize = 20_000;
pub(crate) const MAX_TREE_ENTRIES: usize = 40_000;
const MAX_DEPTH: usize = 16;
const MAX_PATH_BYTES: usize = 512;
pub(super) const MAX_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct CapabilityAssetEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

/// 放在header.capability_assets_manifest；另由宿主写capability_assets_version=1。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct CapabilityAssetManifest {
    pub files: Vec<CapabilityAssetEntry>,
}

pub(crate) struct CapabilityAssetPlan {
    pub manifest: CapabilityAssetManifest,
    pub warnings: Vec<String>,
    pub(crate) incomplete_snapshot: bool,
    snapshot_root: Option<PathBuf>,
    bytes: u64,
    seen: BTreeSet<String>,
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::Validation(message.into())
}

/// 不同adapter可登记同一安装；同名目录的跨根或拼写冲突不能混入一个资产前缀。
fn register_skill_installation(
    roots: &mut BTreeMap<String, String>,
    source: &str,
) -> AppResult<Option<String>> {
    let basename = imported_skill_basename(source)?;
    let key = basename.to_uppercase();
    // 集合只保留定长身份摘要，避免累积整条旧设备绝对路径。
    let mut identity = Sha256::new();
    identity.update(path_spelling(Path::new(source)).as_bytes());
    let spelling = super::sha_hex(identity);
    if let Some(previous) = roots.get(&key) {
        return if previous == &spelling {
            Ok(None)
        } else {
            Err(invalid("受管Skill同名安装存在跨根或拼写冲突"))
        };
    }
    if roots.len() >= MAX_ROWS {
        return Err(invalid("受管Skill安装目录超过备份预算"));
    }
    roots.insert(key, spelling);
    Ok(Some(basename))
}

pub(crate) fn write_capability_assets(
    writer: &mut BundleWriter,
    plan: &CapabilityAssetPlan,
) -> AppResult<(usize, u64)> {
    let Some(root) = plan.snapshot_root.as_deref() else {
        return Ok((0, 0));
    };
    let mut bytes = 0;
    for entry in &plan.manifest.files {
        let path = ensure_capability_destination(root, &entry.path)?;
        let (size, hash) = hash_file(&path)?;
        if size != entry.size || hash != entry.sha256 {
            return Err(invalid("受管原件备份快照发生变化"));
        }
        bytes += write_asset_unchecked(writer, root, &entry.path, &entry.path)?;
    }
    Ok((plan.manifest.files.len(), bytes))
}

fn field<'a>(row: &'a Value, name: &str) -> AppResult<&'a str> {
    row.get(name)
        .and_then(Value::as_str)
        .ok_or_else(|| invalid(format!("受管资料记录缺少{name}")))
}

/// 只使用已校验的分块摘要与散落行；不重新打开stage文件，data-only回滚同样适用。
pub(crate) fn validate_capability_assets(
    rows_dir: &Path,
    kind: BackupKind,
    version: Option<i64>,
    manifest: Option<&Value>,
    assets: &[StagedAsset],
    data_only: bool,
) -> AppResult<Vec<String>> {
    validate_capability_assets_for_snapshot(
        rows_dir, kind, version, manifest, assets, data_only, false,
    )
}

pub(crate) fn validate_capability_assets_for_snapshot(
    rows_dir: &Path,
    kind: BackupKind,
    version: Option<i64>,
    manifest: Option<&Value>,
    assets: &[StagedAsset],
    _data_only: bool,
    local_recovery_snapshot: bool,
) -> AppResult<Vec<String>> {
    let capability: Vec<_> = assets
        .iter()
        .filter(|asset| asset.rel.starts_with("knowledge/") || asset.rel.starts_with("skills/"))
        .collect();
    if capability.len() > MAX_FILES {
        return Err(invalid("受管资料资产超过读取预算"));
    }
    if version.is_some_and(|version| version != 1) {
        return Err(invalid("不支持的受管资料资产清单版本"));
    }
    if kind == BackupKind::Quick && !capability.is_empty() {
        return Err(invalid("Quick备份不得携带受管资料原件"));
    }
    if version.is_none() && (!capability.is_empty() || manifest.is_some()) {
        return Err(invalid("受管资料资产缺少版本标记"));
    }
    let listed: CapabilityAssetManifest = match (version, manifest) {
        (Some(1), Some(value)) => serde_json::from_value(value.clone())
            .map_err(|_| invalid("受管资料资产清单格式非法"))?,
        (Some(1), None) => return Err(invalid("新备份缺少受管资料资产清单")),
        _ => CapabilityAssetManifest::default(),
    };
    if listed.files.len() > MAX_FILES || (kind == BackupKind::Quick && !listed.files.is_empty()) {
        return Err(invalid("受管资料资产清单超过预算或与Quick策略不符"));
    }
    let strict = version == Some(1) && kind == BackupKind::Full;
    let mut knowledge = BTreeSet::new();
    let mut skills = BTreeMap::new();
    let mut missing = 0usize;
    let mut managed = 0usize;
    let mut external = 0usize;
    for_each_spilled_row(rows_dir, "knowledge_documents", |_, row| {
        if row.get("source_mode").and_then(Value::as_str) == Some("reference")
            && matches!(
                row.get("source_kind").and_then(Value::as_str),
                Some("file" | "folder")
            )
        {
            external += 1;
        }
        if row.get("source_mode").and_then(Value::as_str) != Some("imported")
            || !matches!(
                row.get("source_kind").and_then(Value::as_str),
                Some("file" | "folder")
            )
        {
            return Ok(());
        }
        managed += 1;
        let Some(relative) = row.get("managed_rel_path").and_then(Value::as_str) else {
            missing += 1;
            return Ok(());
        };
        if strict {
            let record = format!("knowledge/{relative}");
            validate_capability_asset_rel(&record)?;
            if relative.split('/').next() != Some(field(&row, "kb_id")?)
                || !knowledge.insert(record)
            {
                return Err(invalid("知识原件登记重复或知识库归属不符"));
            }
            if knowledge.len() > MAX_ROWS {
                return Err(invalid("受管知识原件集合超过读取预算"));
            }
        }
        Ok(())
    })?;
    for_each_spilled_row(rows_dir, "capability_skills", |_, row| {
        if row.get("source_kind").and_then(Value::as_str) != Some("imported") {
            external += 1;
            return Ok(());
        }
        managed += 1;
        if row.get("missing").and_then(Value::as_i64).unwrap_or(0) != 0 {
            missing += 1;
            return Ok(());
        }
        if strict {
            register_skill_installation(&mut skills, field(&row, "source_path")?)?;
        }
        Ok(())
    })?;
    let mut expected = BTreeMap::new();
    let mut aliases = BTreeSet::new();
    let mut total = 0u64;
    for entry in &listed.files {
        validate_capability_asset_rel(&entry.path)?;
        if entry.sha256.len() != 64
            || !entry
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        {
            return Err(invalid("受管资料资产摘要非法"));
        }
        total = total
            .checked_add(entry.size)
            .ok_or_else(|| invalid("受管资料字节数溢出"))?;
        if total > MAX_TOTAL_BYTES
            || !aliases.insert(entry.path.to_uppercase())
            || expected.insert(entry.path.as_str(), entry).is_some()
        {
            return Err(invalid("受管资料清单超预算或存在重复路径"));
        }
        if let Some(bare) = entry.path.strip_prefix("knowledge/") {
            if !knowledge.contains(&entry.path) || bare.split('/').count() != 2 {
                return Err(invalid("知识资产未对应真实受管文档登记"));
            }
        } else {
            let basename = entry
                .path
                .split('/')
                .nth(1)
                .unwrap_or_default()
                .to_uppercase();
            if !skills.contains_key(&basename) {
                return Err(invalid("Skill资产未对应真实受管安装登记"));
            }
        }
    }
    if strict && !local_recovery_snapshot {
        if knowledge
            .iter()
            .any(|path| !expected.contains_key(path.as_str()))
        {
            return Err(invalid("Full备份缺少必需的知识原件"));
        }
        for basename in skills.keys() {
            if !listed.files.iter().any(|entry| {
                entry.path.to_uppercase() == format!("skills/{basename}/SKILL.md").to_uppercase()
            }) {
                return Err(invalid("Full备份缺少必需的Skill manifest原件"));
            }
        }
    }
    let mut actual = BTreeSet::new();
    for asset in capability {
        validate_capability_asset_rel(&asset.rel)?;
        let entry = expected
            .get(asset.rel.as_str())
            .ok_or_else(|| invalid("受管资料包包含孤儿或未列入清单的资产"))?;
        if !actual.insert(asset.rel.as_str())
            || entry.size != asset.size
            || entry.sha256 != asset.sha256
        {
            return Err(invalid("受管资料原件大小/摘要不符或重复"));
        }
    }
    if actual.len() != expected.len() {
        return Err(invalid("受管资料资产清单声明的原件或附件缺失"));
    }
    let mut warnings = Vec::new();
    if local_recovery_snapshot {
        warnings.push("本机恢复点含已确认缺失的受管原件；保留数据库登记与缓存，缺失文件需要重新绑定或从完整备份恢复。".into());
    }
    if version.is_none() && managed > 0 {
        warnings.push(format!("旧备份未包含受管资料原件：{managed}项记录仅恢复缓存，缺件需要重新绑定或从Full备份恢复。"));
    }
    if kind == BackupKind::Quick && managed > 0 {
        warnings.push(format!(
            "Quick备份未包含{managed}项受管资料原件，已保留数据库缓存。"
        ));
    }
    if missing > 0 {
        warnings.push(format!(
            "{missing}项受管资料在备份时已标明缺件，仅恢复缓存。"
        ));
    }
    if external > 0 {
        warnings.push(format!("{external}项外部引用需要在本机手动重新绑定。"));
    }
    Ok(warnings)
}

#[cfg(test)]
#[path = "capability_assets_tests.rs"]
mod tests;
