//! 暂存架文件操作：移动原文件、复制到目录、最近目录与失效重定位。
//!
//! 安全边界：
//! - 条目路径一律从数据库按 id 读取，前端传入的源路径不予采信；
//! - managed 托管副本只能「导出副本」，绝不当外部原文件移动；
//! - 同名冲突默认跳过，或按 `名称 (1).ext` 自动改名，绝不静默覆盖；
//! - 跨卷移动先流式复制到 `.shelf-part`，完整校验后才删除源文件；
//! - 磁盘移动与 SQLite 引用更新非原子，通过 `shelf_file_ops` 日志在启动时恢复。

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

use super::drop_targets::{DropTarget, OP_COPY, OP_MOVE};
use super::*;
use crate::diagnostics;

/// 单批允许处理的条目上限（与添加接口一致量级，避免一次卡住阻塞线程过久）。
const MAX_BATCH: usize = 200;
/// 最近目录保留数量（含固定项）。
pub const MAX_RECENT_DIRS: usize = 8;
/// 跨卷复制临时文件后缀：崩溃恢复只清理带此后缀的文件。
const PART_SUFFIX: &str = ".shelf-part";
/// 文件夹递归复制深度上限（防御联接点/异常目录结构）。
const MAX_TREE_DEPTH: u32 = 64;
/// Windows 重解析点属性（符号链接、联接点、挂载点等）。
#[cfg(windows)]
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

/// 测试专用故障注入：线程本地，避免并行用例互相影响；生产构建不包含。

#[cfg(test)]
pub(crate) mod test_support;

fn is_reparse_point(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// 目录/文件快照：相对路径、大小、修改时间。用于检测复制/校验期间源发生变化。
#[derive(Debug, PartialEq, Eq)]
struct SourceSnapshot {
    /// 相对路径（小写），目录以 `/` 结尾以区分空目录。
    entries: Vec<(String, u64, u128)>,
}

fn rel_key(path: &Path, root: &Path, is_dir: bool) -> AppResult<String> {
    let rel = path
        .strip_prefix(root)
        .map_err(|_| AppError::Validation("校验路径越界".into()))?;
    let mut key = rel.to_string_lossy().replace('\\', "/").to_lowercase();
    if is_dir && !key.is_empty() {
        key.push('/');
    }
    Ok(key)
}

fn modified_nanos(meta: &std::fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

/// 递归快照（不读取文件内容）：拒绝符号链接/重解析点/不支持类型。
fn snapshot_source(path: &Path) -> AppResult<SourceSnapshot> {
    let root_meta = std::fs::symlink_metadata(path)?;
    if is_reparse_point(&root_meta) {
        return Err(AppError::Validation(format!(
            "路径是符号链接/联接点/重解析点，暂不支持文件操作: {}",
            path.display()
        )));
    }
    if root_meta.is_file() {
        return Ok(SourceSnapshot {
            entries: vec![(String::new(), root_meta.len(), modified_nanos(&root_meta))],
        });
    }
    if !root_meta.is_dir() {
        return Err(AppError::Validation(format!(
            "路径不是普通文件或文件夹: {}",
            path.display()
        )));
    }
    let mut entries = Vec::new();
    let mut visited = HashSet::new();
    let mut stack: Vec<(PathBuf, u32)> = vec![(path.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        if depth > MAX_TREE_DEPTH {
            return Err(AppError::Validation("文件夹层级过深，已停止校验".into()));
        }
        let canon = std::fs::canonicalize(&dir)?;
        if !visited.insert(canon) {
            return Err(AppError::Validation(format!(
                "检测到目录循环或联接点: {}",
                dir.display()
            )));
        }
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            let meta = entry.metadata()?;
            let child = entry.path();
            if is_reparse_point(&meta) {
                return Err(AppError::Validation(format!(
                    "路径包含符号链接/联接点/重解析点，暂不支持文件操作: {}",
                    child.display()
                )));
            }
            if meta.is_dir() {
                // 目录修改时间在 Windows 上可能因写回延迟而变化，不作为变化判据；
                // 目录结构由路径集合与复制后校验覆盖。
                entries.push((rel_key(&child, path, true)?, 0, 0));
                stack.push((child, depth + 1));
            } else if meta.is_file() {
                entries.push((
                    rel_key(&child, path, false)?,
                    meta.len(),
                    modified_nanos(&meta),
                ));
            } else {
                return Err(AppError::Validation(format!(
                    "路径包含不支持的文件类型: {}",
                    child.display()
                )));
            }
        }
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(SourceSnapshot { entries })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConflictStrategy {
    Skip,
    Rename,
}

pub fn parse_conflict_strategy(raw: &str) -> AppResult<ConflictStrategy> {
    match raw {
        "" | "skip" => Ok(ConflictStrategy::Skip),
        "rename" => Ok(ConflictStrategy::Rename),
        other => Err(AppError::Validation(format!(
            "未知同名冲突策略: {other}（仅支持 skip / rename）"
        ))),
    }
}

#[derive(Debug, Serialize)]
pub struct ShelfOpEntry {
    pub id: String,
    pub display_name: String,
    pub source: Option<String>,
    pub target: Option<String>,
    /// ok / skipped / failed / partial
    ///
    /// partial：文件已完整复制并校验到目标，但源清理或记录更新未完成。
    /// 该状态不会被 `remove_after` 自动移除记录，保留人工确认入口。
    pub status: String,
    pub reason: Option<String>,
    /// 部分完成时的建议动作（兼容扩展字段，前端可忽略）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<String>,
    /// 部分完成时仍残留的源路径（兼容扩展字段，前端可忽略）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub residual_source: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ShelfOpReport {
    pub success: i64,
    pub skipped: i64,
    pub failed: i64,
    /// 文件操作成功但源清理/记录更新未完成的数量（兼容扩展字段）
    pub partial: i64,
    /// 操作成功后按用户选择从暂存架移除的记录数
    pub removed: i64,
    /// 记录已移除但托管文件清理失败的数量（下次清理兜底）
    pub remove_failed_files: i64,
    /// 文件操作成功但移除暂存记录失败的数量（兼容扩展字段）
    pub record_cleanup_failed: i64,
    /// 记录清理失败的原因摘要（兼容扩展字段）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub record_cleanup_error: Option<String>,
    pub entries: Vec<ShelfOpEntry>,
}

#[derive(Debug, Serialize)]
pub struct ShelfRecentDir {
    pub path: String,
    pub pinned: bool,
    pub last_used_at: String,
    /// 仅在打开面板/执行时探测；启动阶段不扫描目录
    pub available: bool,
}

// ── 并发保护 ────────────────────────────────────────────────

static ACTIVE_OPS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn active_ops() -> &'static Mutex<HashSet<String>> {
    ACTIVE_OPS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 批次级占用：同一批 id 只允许一个文件操作，重复点击返回可读错误。
struct OpClaim {
    ids: Vec<String>,
}

impl Drop for OpClaim {
    fn drop(&mut self) {
        let mut set = active_ops().lock().unwrap_or_else(|e| e.into_inner());
        for id in &self.ids {
            set.remove(id);
        }
    }
}

fn claim_ids(ids: &[String]) -> AppResult<OpClaim> {
    let mut set = active_ops().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(busy) = ids.iter().find(|id| set.contains(*id)) {
        return Err(AppError::Conflict(format!(
            "条目 {busy} 正在被其他文件操作处理，请稍后再试"
        )));
    }
    for id in ids {
        set.insert(id.clone());
    }
    Ok(OpClaim { ids: ids.to_vec() })
}

/// 物理路径占用：文件操作同时保护**源**与**目标**两侧。
///
/// 只用「完全相同的路径」做互斥不足以保护目录树：批次 A 向 `D:\Archive` 复制、
/// 批次 B 同时把 `D:\Archive` 整个搬走时，两边源路径毫不相干，却会互相破坏
/// （目标目录在写入过程中消失、日志里的目标路径失效）。因此占用按
/// **路径分量 + 读写模式**判定：
///
/// - `Exclusive`：会改变该路径及其子树的存在/内容的操作（移动源、最终写入目标）；
/// - `Shared`：只要求该路径保持原位、可以并行的操作（向同一目录复制、复制时读取源）。
///
/// 冲突规则：
/// - Exclusive vs Exclusive：相等或互为祖先/后代 → 冲突；
/// - Exclusive vs Shared：Exclusive 是 Shared 的祖先或同一路径 → 冲突
///   （移动父目录会毁掉写入方；移动无关子目录不影响写入）；
/// - Shared vs Shared：从不冲突（同目录并行复制不同文件是安全的）。
static ACTIVE_PATHS: OnceLock<Mutex<Vec<ActiveClaim>>> = OnceLock::new();

fn active_paths() -> &'static Mutex<Vec<ActiveClaim>> {
    ACTIVE_PATHS.get_or_init(|| Mutex::new(Vec::new()))
}

static CLAIM_OWNER_SEQ: OnceLock<Mutex<u64>> = OnceLock::new();

fn next_claim_owner() -> u64 {
    let mut seq = CLAIM_OWNER_SEQ
        .get_or_init(|| Mutex::new(0))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    *seq += 1;
    *seq
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClaimMode {
    /// 只读 / 只要求保持原位（并行安全）
    Shared,
    /// 独占：会移动、删除或最终写入该路径
    Exclusive,
}

/// 一次占用的规范化路径。`parts` 用于比较，`label` 只用于错误信息。
#[derive(Debug, Clone, PartialEq, Eq)]
struct ClaimKey {
    parts: Vec<String>,
    label: String,
    mode: ClaimMode,
}

#[derive(Debug, Clone)]
struct ActiveClaim {
    key: ClaimKey,
    /// 每次 `claim_paths` 生成一个 owner：释放时只删除自己的登记，
    /// 不会误删其他批次同路径的占用。
    owner: u64,
}

/// 规范化路径分量：`canonicalize` 解析重解析点、8.3 短名与大小写；路径尚不存在时
/// 逐级上溯到最近的已存在祖先，再把尾部拼回去——否则「父目录已规范化、子路径只做
/// 了词法归一」会漏判父子关系。
fn claim_components(path: &Path) -> Vec<String> {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };
    let mut tail: Vec<String> = Vec::new();
    let mut cur = absolute.as_path();
    loop {
        if let Ok(canonical) = std::fs::canonicalize(cur) {
            let mut out: Vec<String> = canonical
                .components()
                .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
                .collect();
            for part in tail.iter().rev() {
                out.push(part.clone());
            }
            return out;
        }
        match (cur.parent(), cur.file_name()) {
            (Some(parent), Some(name)) => {
                tail.push(name.to_string_lossy().to_lowercase());
                cur = parent;
            }
            _ => break,
        }
    }
    canonical_components(&absolute)
}

fn claim_key(path: &Path, mode: ClaimMode) -> ClaimKey {
    ClaimKey {
        parts: claim_components(path),
        label: path.to_string_lossy().into_owned(),
        mode,
    }
}

/// 相等或互为祖先/后代即冲突（按分量比较，避免 `C:\a` 与 `C:\ab` 被误判）。
fn claim_keys_overlap(a: &[String], b: &[String]) -> bool {
    components_prefix(a, b) || components_prefix(b, a)
}

/// 两条占用是否冲突（见上方规则）。
fn claims_conflict(a: &ClaimKey, b: &ClaimKey) -> bool {
    match (a.mode, b.mode) {
        (ClaimMode::Shared, ClaimMode::Shared) => false,
        // 独占方是共享方本身或它的祖先：共享方脚下的路径会被搬走/删除。
        (ClaimMode::Shared, ClaimMode::Exclusive) => components_prefix(&b.parts, &a.parts),
        (ClaimMode::Exclusive, ClaimMode::Shared) => components_prefix(&a.parts, &b.parts),
        (ClaimMode::Exclusive, ClaimMode::Exclusive) => claim_keys_overlap(&a.parts, &b.parts),
    }
}

#[derive(Debug)]
struct PathClaim {
    owner: u64,
}

impl Drop for PathClaim {
    fn drop(&mut self) {
        let mut set = active_paths().lock().unwrap_or_else(|e| e.into_inner());
        // 只删除本次 owner 的登记：成功、失败、提前返回都由 Drop 统一释放。
        set.retain(|active| active.owner != self.owner);
    }
}

/// 占用一批物理路径。任一占用与在途操作冲突时整体拒绝，不做「部分占用」，
/// 避免调用方拿到不完整的保护。
fn claim_paths(claims: &[(PathBuf, ClaimMode)]) -> AppResult<PathClaim> {
    if claims.is_empty() {
        return Ok(PathClaim {
            owner: next_claim_owner(),
        });
    }
    let keys: Vec<ClaimKey> = claims.iter().map(|(p, m)| claim_key(p, *m)).collect();
    let owner = next_claim_owner();
    let mut set = active_paths().lock().unwrap_or_else(|e| e.into_inner());
    for key in &keys {
        // 同一批次内部的多个占用互不冲突（例如共享目标目录 + 独占其中的目标文件）
        if let Some(active) = set
            .iter()
            .filter(|active| active.owner != owner)
            .find(|active| claims_conflict(&active.key, key))
        {
            let what = match key.mode {
                ClaimMode::Shared => "只读",
                ClaimMode::Exclusive => "写入/移动",
            };
            return Err(AppError::Conflict(format!(
                "路径 {}（{what}）与正在进行的文件操作（{}）冲突：两者是同一路径或父子目录，请等该操作结束后重试",
                key.label, active.key.label
            )));
        }
    }
    for key in keys {
        let exists = set
            .iter()
            .any(|active| active.key.parts == key.parts && active.key.mode == key.mode);
        if !exists {
            set.push(ActiveClaim { key, owner });
        }
    }
    Ok(PathClaim { owner })
}

/// 批次级占用：源路径（复制=Shared 可并行读；移动=Exclusive）+ 目标目录（Shared）。
///
/// 目标目录只要求「保持原位」：另一个批次向同一目录复制不同文件是安全的（Shared vs
/// Shared 不冲突）；但任何把该目录或其祖先搬走/删除的操作（Exclusive）都会冲突。
fn claim_batch(
    sources: &[PathBuf],
    source_mode: ClaimMode,
    target_dir: &Path,
) -> AppResult<PathClaim> {
    let mut claims: Vec<(PathBuf, ClaimMode)> =
        sources.iter().map(|p| (p.clone(), source_mode)).collect();
    claims.push((target_dir.to_path_buf(), ClaimMode::Shared));
    claim_paths(&claims)
}

fn path_depth(path: &Path) -> usize {
    path.components().count()
}

fn is_strict_descendant(path: &Path, ancestor: &Path) -> bool {
    strip_under_ci(path, ancestor)
        .map(|rest| !rest.as_os_str().is_empty())
        .unwrap_or(false)
}

// ── 公共辅助 ────────────────────────────────────────────────

fn dedup_ids(ids: &[String]) -> AppResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for id in ids {
        let id = id.trim();
        if id.is_empty() {
            continue;
        }
        if seen.insert(id.to_string()) {
            out.push(id.to_string());
        }
    }
    if out.is_empty() {
        return Err(AppError::Validation("未选择任何条目".into()));
    }
    if out.len() > MAX_BATCH {
        return Err(AppError::Validation(format!(
            "单批最多处理 {MAX_BATCH} 个条目"
        )));
    }
    Ok(out)
}

fn load_items(db: &Db, ids: &[String]) -> AppResult<HashMap<String, ShelfItem>> {
    let ph = placeholders(ids.len());
    let sql = format!("SELECT {ITEM_COLS} FROM shelf_items WHERE id IN ({ph})");
    let rows = db.with_read(|conn| {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(ids.iter()), item_from_row)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })?;
    Ok(rows.into_iter().map(|i| (i.id.clone(), i)).collect())
}

/// 目标目录：绝对路径、必须存在且为目录；禁止指向暂存架内部（避免被清理兜底误删）。
pub fn normalize_target_dir(raw: &str, root: &Path) -> AppResult<PathBuf> {
    let dir = normalize_original_path(raw)?;
    let meta = std::fs::metadata(&dir)
        .map_err(|e| AppError::NotFound(format!("目标目录不可访问: {}（{e}）", dir.display())))?;
    if !meta.is_dir() {
        return Err(AppError::Validation(format!(
            "目标不是目录: {}",
            dir.display()
        )));
    }
    if let Ok(root_c) = std::fs::canonicalize(root) {
        if let Ok(dir_c) = std::fs::canonicalize(&dir) {
            if dir_c.starts_with(&root_c) {
                return Err(AppError::Validation(
                    "不能把暂存架内部目录作为文件操作目标".into(),
                ));
            }
        }
    }
    Ok(dir)
}

fn source_name(src: &Path) -> AppResult<OsString> {
    src.file_name()
        .map(|n| n.to_os_string())
        .ok_or_else(|| AppError::Validation("源路径缺少文件名".into()))
}

/// 解析条目当前可操作的物理路径；link/text 无文件语义直接拒绝。
fn op_source(root: &Path, item: &ShelfItem) -> AppResult<PathBuf> {
    match (item.kind.as_str(), item.storage_mode.as_str()) {
        (KIND_LINK, _) => Err(AppError::Validation("链接条目没有可操作的文件".into())),
        (KIND_TEXT, _) => Err(AppError::Validation("文本条目没有可操作的文件".into())),
        (_, MODE_MANAGED) => {
            let rel = item
                .managed_path
                .as_deref()
                .ok_or_else(|| AppError::Validation("托管条目缺少文件路径".into()))?;
            let p = root.join(safe_managed_rel(rel)?);
            if !p.exists() {
                return Err(AppError::NotFound(
                    "托管副本已丢失（可能被外部删除），请通过备份恢复".into(),
                ));
            }
            Ok(p)
        }
        _ => {
            let raw = item
                .original_path
                .as_deref()
                .ok_or_else(|| AppError::Validation("条目缺少原路径".into()))?;
            let p = normalize_original_path(raw)?;
            if !p.exists() {
                return Err(AppError::NotFound("原文件已失效，请先重新定位".into()));
            }
            Ok(p)
        }
    }
}

fn same_volume(a: &Path, b: &Path) -> bool {
    fn prefix(p: &Path) -> Option<String> {
        p.components().next().and_then(|c| match c {
            Component::Prefix(_) => Some(format!("{:?}", c)),
            _ => None,
        })
    }
    match (prefix(a), prefix(b)) {
        (Some(x), Some(y)) => x.eq_ignore_ascii_case(&y),
        _ => false,
    }
}

fn components_ci_eq(a: &Component<'_>, b: &Component<'_>) -> bool {
    match (a, b) {
        (Component::Prefix(x), Component::Prefix(y)) => {
            format!("{x:?}").eq_ignore_ascii_case(&format!("{y:?}"))
        }
        (Component::RootDir, Component::RootDir) => true,
        (Component::CurDir, Component::CurDir) => true,
        (Component::ParentDir, Component::ParentDir) => true,
        (Component::Normal(x), Component::Normal(y)) => x
            .to_string_lossy()
            .eq_ignore_ascii_case(&y.to_string_lossy()),
        _ => false,
    }
}

/// candidate 是否位于 base 之内（含 base 本身，Windows 大小写不敏感）。
fn strip_under_ci(candidate: &Path, base: &Path) -> Option<PathBuf> {
    let mut cit = candidate.components();
    for b in base.components() {
        let c = cit.next()?;
        if !components_ci_eq(&c, &b) {
            return None;
        }
    }
    let mut rest = PathBuf::new();
    for c in cit {
        match c {
            Component::Normal(s) => rest.push(s),
            _ => return None,
        }
    }
    Some(rest)
}

fn parent_eq_ci(a: &Path, b: &Path) -> bool {
    match (a.parent(), Some(b)) {
        (Some(p), Some(q)) => {
            let mut pc = p.components();
            let mut qc = q.components();
            loop {
                match (pc.next(), qc.next()) {
                    (None, None) => return true,
                    (Some(x), Some(y)) if components_ci_eq(&x, &y) => {}
                    _ => return false,
                }
            }
        }
        _ => false,
    }
}

/// 规范化后的路径分量（大小写不敏感）：优先 canonicalize（解析符号链接/8.3 名），
/// 路径尚不存在时退化为词法归一化（处理 `.`/`..`），避免因临时目录不存在而误判。
fn canonical_components(path: &Path) -> Vec<String> {
    if let Ok(canonical) = std::fs::canonicalize(path) {
        return canonical
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
            .collect();
    }
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };
    let mut out: Vec<String> = Vec::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str().to_string_lossy().to_lowercase()),
        }
    }
    out
}

fn components_prefix(prefix: &[String], path: &[String]) -> bool {
    path.len() >= prefix.len() && path[..prefix.len()] == *prefix
}

/// 源路径与暂存架根是否重叠（相等 / 互为祖先）。
/// 允许移动暂存架数据目录或其上级目录，会把托管资产与数据库一起搬走，
/// 使所有 `managed_path` 失效；必须在磁盘操作前拒绝。
fn overlaps_shelf_root(src: &Path, root: &Path) -> bool {
    let a = canonical_components(src);
    let b = canonical_components(root);
    components_prefix(&a, &b) || components_prefix(&b, &a)
}

/// 「不覆盖」提交原语：同卷移动与复制最终提交共用。
///
/// `std::fs::rename` 在 Windows 上等价于 `MoveFileExW(REPLACE_EXISTING)`，
/// 与 `resolve_target` / `copy_with_verify` 里的存在性检查之间存在竞态：检查通过后
/// 目标若被并发创建，改名会静默覆盖它（文件被替换、目录被替换为空目录）。
/// 这里显式使用不带 REPLACE 标志的 `MoveFileExW`，目标已存在时返回 `AlreadyExists`，
/// 由调用方按冲突处理，绝不覆盖。文件和目录走同一条系统调用，语义一致。
///
/// 非 Windows 平台 `std` 没有 `RENAME_NOREPLACE` 等价物，只能先检查再改名；
/// 这是明确记录的平台限制，当前交付目标为 Windows。
#[cfg(windows)]
pub(crate) fn rename_no_replace(src: &Path, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }
    let src_w = wide(src);
    let target_w = wide(target);
    // SAFETY: 两个宽字符串都以 NUL 结尾且在调用期间保持存活；没有回调或额外生命周期。
    let ok = unsafe { MoveFileExW(src_w.as_ptr(), target_w.as_ptr(), MOVEFILE_WRITE_THROUGH) };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
pub(crate) fn rename_no_replace(src: &Path, target: &Path) -> std::io::Result<()> {
    if path_lexists(target) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "target already exists",
        ));
    }
    std::fs::rename(src, target)
}

/// 目标已存在的错误码：Windows 183 (ERROR_ALREADY_EXISTS) / 80 (ERROR_FILE_EXISTS)。
fn is_already_exists(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(183) | Some(80))
        || err.kind() == std::io::ErrorKind::AlreadyExists
}

/// 生成目标路径：默认跳过同名；rename 时按 `名称 (n).ext`（文件夹不带扩展名拆分）。
fn resolve_target(
    dir: &Path,
    name: &OsString,
    is_dir: bool,
    strategy: ConflictStrategy,
) -> AppResult<(PathBuf, bool)> {
    let first = dir.join(name);
    if !first.exists() {
        return Ok((first, false));
    }
    if strategy == ConflictStrategy::Skip {
        return Ok((first, true));
    }
    let name_path = Path::new(name);
    let (stem, ext) = if is_dir {
        (name.to_string_lossy().into_owned(), String::new())
    } else {
        (
            name_path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| name.to_string_lossy().into_owned()),
            name_path
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy()))
                .unwrap_or_default(),
        )
    };
    for n in 1..=999u32 {
        let candidate = dir.join(format!("{stem} ({n}){ext}"));
        if !candidate.exists() {
            return Ok((candidate, false));
        }
    }
    Err(AppError::Conflict(format!(
        "目标目录中同名文件过多，无法自动重命名: {}",
        first.display()
    )))
}

/// 临时副本名：`.原名.<uuid>.shelf-part`，仅本次操作创建，绝不预先删除同名文件。
fn part_path(target: &Path) -> AppResult<PathBuf> {
    let name = source_name(target)?;
    let part = format!(
        ".{}.{}{}",
        name.to_string_lossy(),
        uuid::Uuid::new_v4(),
        PART_SUFFIX
    );
    Ok(target.with_file_name(part))
}

fn is_part_name(path: &Path) -> bool {
    path.file_name()
        .map(|n| n.to_string_lossy().ends_with(PART_SUFFIX))
        .unwrap_or(false)
}

/// 仅用于本次操作创建的临时副本：失败要记录，但绝不吞掉异常或触碰用户数据。
fn remove_best_effort(path: &Path) {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() && !is_reparse_point(&m) => {
            if let Err(e) = std::fs::remove_dir_all(path) {
                tracing::warn!(
                    "临时目录清理失败（不影响源与目标）: {} ({e})",
                    path.display()
                );
            }
        }
        Ok(_) => {
            if let Err(e) = std::fs::remove_file(path) {
                tracing::warn!(
                    "临时文件清理失败（不影响源与目标）: {} ({e})",
                    path.display()
                );
            }
        }
        Err(_) => {}
    }
}

fn remove_part(part: &Path) {
    if is_part_name(part) {
        remove_best_effort(part);
    }
}

fn copy_file_stream(src: &Path, dst: &Path) -> AppResult<u64> {
    let mut reader = std::fs::File::open(src)?;
    let mut writer = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dst)?;
    let mut written = 0u64;
    let mut buf = vec![0u8; COPY_CHUNK];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        writer.write_all(&buf[..n])?;
        written += n as u64;
    }
    writer.flush()?;
    // 删除源文件之前必须确认落盘（掉电/崩溃恢复依赖完整副本）。
    writer.sync_all()?;
    Ok(written)
}

/// 流式逐字节校验（不整体读入内存）；失败即视为复制不完整。
fn verify_files_equal(src: &Path, dst: &Path) -> AppResult<()> {
    let a = std::fs::metadata(src)?;
    let b = std::fs::metadata(dst)?;
    if a.len() != b.len() {
        return Err(AppError::Conflict(format!(
            "复制校验失败：大小不一致（{} != {}）",
            a.len(),
            b.len()
        )));
    }
    let mut ra = std::fs::File::open(src)?;
    let mut rb = std::fs::File::open(dst)?;
    let mut ba = vec![0u8; COPY_CHUNK];
    let mut bb = vec![0u8; COPY_CHUNK];
    loop {
        let na = ra.read(&mut ba)?;
        let nb = rb.read(&mut bb)?;
        if na != nb {
            return Err(AppError::Conflict("复制校验失败：读取长度不一致".into()));
        }
        if na == 0 {
            return Ok(());
        }
        if ba[..na] != bb[..nb] {
            return Err(AppError::Conflict("复制校验失败：内容不一致".into()));
        }
    }
}

fn entry_meta(path: &Path) -> AppResult<std::fs::Metadata> {
    std::fs::symlink_metadata(path).map_err(AppError::from)
}

/// 递归复制目录；拒绝符号链接/联接点/重解析点，按 canonical 目录去重防循环。
fn copy_tree(src: &Path, dst: &Path) -> AppResult<(u64, u64)> {
    let root_meta = entry_meta(src)?;
    if is_reparse_point(&root_meta) {
        return Err(AppError::Validation(
            "源文件夹是符号链接/联接点/重解析点，暂不支持跨盘移动".into(),
        ));
    }
    if !root_meta.is_dir() {
        return Err(AppError::Validation("源路径不是文件夹".into()));
    }
    std::fs::create_dir(dst)?;
    let mut files = 0u64;
    let mut bytes = 0u64;
    let mut visited = HashSet::new();
    let mut stack: Vec<(PathBuf, PathBuf, u32)> = vec![(src.to_path_buf(), dst.to_path_buf(), 0)];
    while let Some((sdir, ddir, depth)) = stack.pop() {
        if depth > MAX_TREE_DEPTH {
            return Err(AppError::Validation("文件夹层级过深，已停止复制".into()));
        }
        let canon = std::fs::canonicalize(&sdir)?;
        if !visited.insert(canon) {
            return Err(AppError::Validation(format!(
                "检测到目录循环或联接点: {}",
                sdir.display()
            )));
        }
        for entry in std::fs::read_dir(&sdir)? {
            let entry = entry?;
            let from = entry.path();
            let to = ddir.join(entry.file_name());
            let meta = std::fs::symlink_metadata(&from)?;
            if is_reparse_point(&meta) {
                return Err(AppError::Validation(format!(
                    "文件夹包含符号链接/联接点/重解析点，暂不支持跨盘移动: {}",
                    from.display()
                )));
            }
            if meta.is_dir() {
                std::fs::create_dir(&to)?;
                stack.push((from, to, depth + 1));
            } else if meta.is_file() {
                let n = copy_file_stream(&from, &to)?;
                files += 1;
                bytes += n;
            } else {
                return Err(AppError::Validation(format!(
                    "文件夹包含不支持的文件类型: {}",
                    from.display()
                )));
            }
        }
    }
    Ok((files, bytes))
}

struct TreeManifest {
    dirs: Vec<String>,
    files: Vec<(String, PathBuf, u64)>,
}

/// 目录清单：包含空目录与全部文件（相对路径小写 + 原始相对路径 + 大小）。
fn walk_tree(root: &Path) -> AppResult<TreeManifest> {
    let mut dirs = Vec::new();
    let mut files = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            let path = entry.path();
            let meta = std::fs::symlink_metadata(&path)?;
            if is_reparse_point(&meta) {
                return Err(AppError::Validation(format!(
                    "目录包含符号链接/联接点/重解析点，无法校验: {}",
                    path.display()
                )));
            }
            let rel = path
                .strip_prefix(root)
                .map_err(|_| AppError::Validation("校验路径越界".into()))?
                .to_path_buf();
            if meta.is_dir() {
                dirs.push(format!(
                    "{}/",
                    rel.to_string_lossy().replace('\\', "/").to_lowercase()
                ));
                stack.push(path);
            } else if meta.is_file() {
                files.push((
                    rel.to_string_lossy().replace('\\', "/").to_lowercase(),
                    rel,
                    meta.len(),
                ));
            } else {
                return Err(AppError::Validation(format!(
                    "目录包含不支持的文件类型: {}",
                    path.display()
                )));
            }
        }
    }
    dirs.sort();
    files.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(TreeManifest { dirs, files })
}

/// 目录复制后的完整性校验：
/// 1）目录结构（含空目录）一致；2）文件相对路径与大小一致；3）逐文件流式比对内容。
/// 不把整目录读入内存，也不引入哈希依赖。
fn verify_tree(src: &Path, dst: &Path) -> AppResult<()> {
    let a = walk_tree(src)?;
    let b = walk_tree(dst)?;
    if a.dirs != b.dirs {
        return Err(AppError::Conflict(
            "复制校验失败：目录结构不一致（含空目录）".into(),
        ));
    }
    let a_meta: Vec<(&str, u64)> = a.files.iter().map(|(k, _, n)| (k.as_str(), *n)).collect();
    let b_meta: Vec<(&str, u64)> = b.files.iter().map(|(k, _, n)| (k.as_str(), *n)).collect();
    if a_meta != b_meta {
        return Err(AppError::Conflict(
            "复制校验失败：文件集合或大小不一致".into(),
        ));
    }
    for ((key, rel, size), (_, _, _)) in a.files.iter().zip(b.files.iter()) {
        let from = src.join(rel);
        let to = dst.join(rel);
        verify_files_equal(&from, &to).map_err(|e| {
            AppError::Conflict(format!(
                "复制校验失败：文件内容不一致（{}，{size} 字节；{e}）",
                key
            ))
        })?;
    }
    Ok(())
}

mod drop;
mod journal;
mod recent;

pub(crate) use drop::*;
pub(crate) use journal::*;
pub(crate) use recent::*;

#[cfg(test)]
mod move_safety_tests;
