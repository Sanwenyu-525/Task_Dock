//! 发送执行：helpers 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) fn retention(options: &TransferOptions) -> i64 {
    options
        .sent_retention_days
        .unwrap_or(DEFAULT_SENT_RETENTION_DAYS)
        .max(0)
}

/// 把标题整理成一个「安全的文件名主干」：替换非法字符、截断、去尾部点空格。
/// 只做清洗，不做重名处理；重名与保留名由 [`fw::resolve_write_target`] 负责。
pub(crate) fn clean_stem(title: &str, fallback: &str) -> String {
    let base = if title.trim().is_empty() {
        fallback
    } else {
        title.trim()
    };
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .take(80)
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').trim().to_string();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

pub(crate) fn merge_name(format: &str) -> String {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    format!("工作篮合并-{stamp}.{format}")
}

pub(crate) fn short_id(id: &str) -> String {
    id.chars().take(8).collect()
}

pub(crate) fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub(crate) fn name_key(name: &str) -> String {
    name.to_ascii_lowercase()
}

pub(crate) fn suffixed(base: &str, n: u32) -> String {
    match base.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => format!("{stem} ({n}).{ext}"),
        _ => format!("{base} ({n})"),
    }
}

#[derive(Debug, Clone)]
pub(crate) enum PlannedSource {
    Text(String),
    CopyFrom(String),
}

#[derive(Debug, Clone)]
pub(crate) struct PlannedWrite {
    pub(crate) item_ids: Vec<String>,
    pub(crate) label: String,
    pub(crate) name: String,
    pub(crate) source: PlannedSource,
}

#[derive(Debug, Clone)]
pub(crate) struct PlannedPath {
    pub(crate) item_id: String,
    pub(crate) label: String,
    pub(crate) path: String,
    pub(crate) is_dir: bool,
    pub(crate) size: u64,
}

/// 冲突策略决定「这一条根本不会写」：不产生任务，也不改名，如实报告 skipped。
#[derive(Debug, Clone)]
pub(crate) struct PlannedSkip {
    pub(crate) item_ids: Vec<String>,
    pub(crate) label: String,
    pub(crate) name: String,
    pub(crate) reason: String,
}

pub(crate) struct Plan {
    pub(crate) revisions: Vec<crate::transfer::review::Revision>,
    pub(crate) written: Vec<PlannedWrite>,
    pub(crate) skipped: Vec<PlannedSkip>,
    pub(crate) copies: Vec<PlannedPath>,
    pub(crate) moves: Vec<PlannedPath>,
    pub(crate) unsupported: Vec<PreviewUnsupported>,
    pub(crate) conflicts: Vec<PreviewConflict>,
    pub(crate) counts: PreviewCounts,
    pub(crate) estimated_bytes: i64,
}

impl Plan {
    pub(crate) fn empty() -> Self {
        Self {
            revisions: Vec::new(),
            written: Vec::new(),
            skipped: Vec::new(),
            copies: Vec::new(),
            moves: Vec::new(),
            unsupported: Vec::new(),
            conflicts: Vec::new(),
            counts: PreviewCounts::default(),
            estimated_bytes: 0,
        }
    }

    pub(crate) fn units(&self) -> usize {
        let mut ids: Vec<&str> = Vec::new();
        for entry in &self.written {
            ids.extend(entry.item_ids.iter().map(String::as_str));
        }
        for entry in &self.skipped {
            ids.extend(entry.item_ids.iter().map(String::as_str));
        }
        for entry in self.copies.iter().chain(self.moves.iter()) {
            ids.push(entry.item_id.as_str());
        }
        ids.sort_unstable();
        ids.dedup();
        ids.len()
    }
}

/// 批次内文件名预约 + 冲突策略解析（唯一实现，预览与执行共用）。
pub(crate) struct NameBook {
    used: std::collections::HashSet<String>,
}

impl NameBook {
    pub(crate) fn new() -> Self {
        Self {
            used: Default::default(),
        }
    }

    /// 申请最终文件名。
    ///
    /// - `Skip`：目标已存在或批次内已占用 → `None`（调用方记为 skipped，不改名）；
    /// - `Overwrite`：目标已存在 → 沿用原名；批次内已占用 → 追加序号（不能静默丢内容）；
    /// - `Rename`：目标已存在或批次内已占用 → 追加序号。
    pub(crate) fn claim(
        &mut self,
        dir: &Path,
        base: &str,
        conflict: fw::Conflict,
    ) -> AppResult<Option<String>> {
        let base = match fw::sanitize_name(base) {
            Ok(name) => name,
            Err(_) => fw::sanitize_name("工作篮内容")?,
        };
        let first = fw::resolve_write_target(dir, &base, conflict)?;
        let Some(path) = first else {
            return Ok(None);
        };
        let mut name = file_name_of(&path);
        if !self.used.contains(&name_key(&name)) {
            self.used.insert(name_key(&name));
            return Ok(Some(name));
        }
        if matches!(conflict, fw::Conflict::Skip) {
            return Ok(None);
        }
        // 批次内重名：一律让路（overwrite 也不能让两条不同内容互相覆盖）。
        for n in 2..=1000u32 {
            let candidate = suffixed(&base, n);
            let resolved = fw::resolve_write_target(dir, &candidate, fw::Conflict::Rename)?;
            let Some(resolved) = resolved else { continue };
            name = file_name_of(&resolved);
            if !self.used.contains(&name_key(&name)) {
                self.used.insert(name_key(&name));
                return Ok(Some(name));
            }
        }
        Err(AppError::Validation(
            "同名文件过多，无法生成可用文件名".into(),
        ))
    }
}

pub(crate) fn count_type(counts: &mut PreviewCounts, item_type: &str) {
    match item_type {
        "text" => counts.text += 1,
        "richtext" => counts.richtext += 1,
        "image" => counts.image += 1,
        "file" => counts.file += 1,
        "directory" => counts.directory += 1,
        "url" => counts.url += 1,
        "clipboard" => counts.clipboard += 1,
        "task" | "project" | "planning" | "knowledge" | "capture" => counts.entity += 1,
        _ => counts.unsupported += 1,
    }
}

pub(crate) fn conflict_note(
    conflict: fw::Conflict,
    dir: &Path,
    name: &str,
) -> Option<&'static str> {
    if !dir.join(name).exists() {
        return None;
    }
    Some(match conflict {
        fw::Conflict::Rename => "同名文件已存在，将自动重命名",
        fw::Conflict::Overwrite => "同名文件已存在，将覆盖",
        fw::Conflict::Skip => "同名文件已存在，将跳过",
    })
}
