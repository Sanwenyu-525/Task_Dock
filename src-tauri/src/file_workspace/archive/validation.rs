use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use super::{invalid, AppResult, MAX_DEPTH, MAX_ENTRIES, MAX_FILE_BYTES, MAX_TOTAL_BYTES};

pub(super) fn component(name: &str) -> AppResult<()> {
    let trimmed = name.trim();
    if trimmed != name
        || name.is_empty()
        || name == "."
        || name == ".."
        || name.chars().count() > 200
        || name.ends_with('.')
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
    {
        return Err(invalid("归档条目包含不安全的名称"));
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    if reserved {
        return Err(invalid("归档条目使用 Windows 保留名称"));
    }
    Ok(())
}

pub(super) fn entry_path(name: &str, directory: bool) -> AppResult<PathBuf> {
    if name.len() > 4096 || name.contains('\\') || name.starts_with('/') {
        return Err(invalid("归档条目路径越界或过长"));
    }
    let value = if directory {
        name.strip_suffix('/').unwrap_or(name)
    } else {
        name
    };
    let parts: Vec<_> = value.split('/').collect();
    if parts.len() > MAX_DEPTH {
        return Err(invalid("归档条目层级超过 64 层"));
    }
    for part in &parts {
        component(part)?;
    }
    Ok(parts.iter().collect())
}

/// 记录隐式目录，拒绝重复、大小写别名，以及文件与目录相互占用。
#[derive(Default)]
pub(super) struct EntryIndex {
    nodes: HashMap<String, (bool, bool, String)>,
    path_bytes: usize,
    pub(super) count: usize,
    pub(super) bytes: u64,
}

impl EntryIndex {
    pub(super) fn add(&mut self, name: &str, directory: bool, bytes: u64) -> AppResult<PathBuf> {
        if self.count >= MAX_ENTRIES || bytes > MAX_FILE_BYTES {
            return Err(invalid("归档超过条目数或单文件 2 GiB 上限"));
        }
        let total = self
            .bytes
            .checked_add(bytes)
            .filter(|v| *v <= MAX_TOTAL_BYTES)
            .ok_or_else(|| invalid("归档展开大小超过 8 GiB 上限"))?;
        let path = entry_path(name, directory)?;
        let parts: Vec<_> = path.components().collect();
        let mut original = String::new();
        for (index, part) in parts.iter().enumerate() {
            if !original.is_empty() {
                original.push('/');
            }
            original.push_str(&part.as_os_str().to_string_lossy());
            let key = original.to_uppercase();
            let last = index + 1 == parts.len();
            let is_dir = !last || directory;
            if let Some((previous_dir, explicit, spelling)) = self.nodes.get_mut(&key) {
                if !*previous_dir || !is_dir || spelling != &original || (last && *explicit) {
                    return Err(invalid("归档包含重复名称或文件与目录冲突"));
                }
                if last {
                    *explicit = true;
                }
            } else {
                if self.nodes.len() >= MAX_ENTRIES * 4
                    || self.path_bytes + original.len() > 16 * 1024 * 1024
                {
                    return Err(invalid("归档目录结构超过上限"));
                }
                self.path_bytes += original.len();
                self.nodes.insert(key, (is_dir, last, original.clone()));
            }
        }
        self.count += 1;
        self.bytes = total;
        Ok(path)
    }
}

pub(super) fn absolute(path: &Path, protected: &[PathBuf]) -> AppResult<PathBuf> {
    let raw = path
        .to_str()
        .ok_or_else(|| invalid("归档路径不是有效 Unicode"))?;
    if raw.chars().count() > 4096 || raw.chars().any(char::is_control) || !path.is_absolute() {
        return Err(invalid("归档操作需要有效绝对路径"));
    }
    #[cfg(windows)]
    let path = super::super::validate_abs_path(raw)?;
    #[cfg(not(windows))]
    let path = path.to_path_buf();
    for part in path.components() {
        if let Component::Normal(name) = part {
            component(
                name.to_str()
                    .ok_or_else(|| invalid("路径名称不是有效 Unicode"))?,
            )?;
        }
    }
    super::super::ensure_not_protected(&path, protected)?;
    Ok(path)
}
