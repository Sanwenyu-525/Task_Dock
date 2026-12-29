//! 桌面层文件枚举：只读遍历「用户桌面」与「公共桌面」，按类型规则归入分区视图。
//!
//! 边界（ADR-0048）：只读、不移动/不写磁盘文件、不建表；分区只是视图。
//! 图标由前端按文件路径向既有 `fs_thumbnail` 懒取（`iconFallback=true`：缩略图优先，无处理器时取 Shell 真实类型图标），本模块只给元数据。

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use super::desktop_layout_store::{self, LayoutKey, StoredLayout, ZoneOrderGuard};
use super::desktop_layout::{builtin_catalog, validate_zone_override_paths};
pub use super::desktop_layout_store::LayoutRevisions;

use crate::error::{AppError, AppResult};

pub use crate::desktop_layer::desktop_layout::{
    decode_item_order, decode_view_prefs, decode_zone_overrides, encode_item_order,
    encode_view_prefs, encode_zone_overrides, normalize_path_key, validate_item_order,
    validate_zone_overrides, DesktopPartition, DesktopPartitionMutation,
    DesktopViewPrefs, ITEM_ORDER_KEY, MAX_ITEM_ORDER, MAX_ZONE_OVERRIDES,
    VIEW_PREFS_KEY, ZONE_OVERRIDES_KEY,
};

// Automatic classification remains built-in. Manual assignment resolves against
// the authoritative catalog returned by the same persistent snapshot.

/// 单个桌面文件/文件夹的只读元数据。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DesktopFileItem {
    pub id: String,
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// 小写扩展名（不含点）；文件夹为空串。
    pub ext: String,
    pub size: u64,
    pub modified_ms: i64,
    /// 自动归类结果（不受手动 override 影响）：`dev` | `docs` | `apps` | `inbox`。
    pub auto_zone: String,
    /// 当前展示分区（手动 override 优先，否则等于 `auto_zone`）。
    pub zone: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
pub struct DesktopFiles {
    pub items: Vec<DesktopFileItem>,
    pub user_desktop: Option<String>,
    pub public_desktop: Option<String>,
    /// 当前生效的手动归类 map：规范化小写路径 → 分区。
    pub zone_overrides: HashMap<String, String>,
    /// Catalog and overrides share layout_revisions.zone_overrides.
    pub partition_catalog: Vec<DesktopPartition>,
    pub zone_schema_version: Option<u8>,
    pub supports_partition_mutation: bool,
    /// 手动图标排序（规范化小写路径，按视图顺序）；未出现的项按默认排序排在后。
    pub item_order: Vec<String>,
    /// 视图偏好：自动排列与网格对齐（仅影响视图）。
    pub view_prefs: DesktopViewPrefs,
    /// False if a root is unavailable, a read failed, or the bounded snapshot omitted data.
    pub listing_complete: bool,
    pub listing_truncated: bool,
    pub listing_read_errors: usize,
    /// Per-key CAS tokens. Pure fixture reads do not carry persisted revisions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout_revisions: Option<LayoutRevisions>,
}

const MAX_ITEMS: usize = 200;
const APP_EXTS: &[&str] = &["lnk", "url", "exe", "msi", "appref-ms"];
const DEV_EXTS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "java", "c", "cc", "cpp", "h", "hpp",
    "cs", "rb", "php", "swift", "kt", "sh", "ps1", "toml", "yaml", "yml", "json", "xml", "html",
    "htm", "css", "scss", "sql", "ipynb", "gradle", "cmake",
];
const DOC_EXTS: &[&str] = &[
    "md", "markdown", "txt", "rtf", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv",
    "odt", "ods", "odp", "epub",
];
const DEV_DIR_MARKERS: &[&str] = &[
    "Cargo.toml",
    "package.json",
    "pyproject.toml",
    "go.mod",
    ".git",
    ".sln",
    "build.gradle",
    "CMakeLists.txt",
];
const SKIP_NAMES: &[&str] = &["desktop.ini", "thumbs.db", ".ds_store"];

fn ext_of(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

/// 类型归类（纯函数）：文件夹先看是否像代码项目，其余按扩展名归入应用 / 开发 / 文档 / 待整理。
pub fn classify_entry(name: &str, is_dir: bool, has_dev_markers: bool) -> &'static str {
    if is_dir {
        return if has_dev_markers { "dev" } else { "inbox" };
    }
    let ext = ext_of(name);
    if APP_EXTS.contains(&ext.as_str()) {
        "apps"
    } else if DEV_EXTS.contains(&ext.as_str()) {
        "dev"
    } else if DOC_EXTS.contains(&ext.as_str()) {
        "docs"
    } else {
        "inbox"
    }
}

fn is_skipped_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with('.') || lower.starts_with("~$") || SKIP_NAMES.contains(&lower.as_str())
}

fn has_dev_markers(dir: &Path) -> bool {
    DEV_DIR_MARKERS
        .iter()
        .any(|marker| dir.join(marker).exists())
}

#[derive(Default)]
struct RootScan { truncated: bool, errors: usize }

fn read_dir_items(root: &Path, out: &mut Vec<DesktopFileItem>) -> RootScan {
    let mut scan = RootScan::default();
    let Ok(entries) = std::fs::read_dir(root) else {
        return RootScan { truncated: false, errors: 1 };
    };
    for next in entries {
        let Ok(entry) = next else { scan.errors += 1; continue };
        let name = entry.file_name().to_string_lossy().to_string();
        if is_skipped_name(&name) {
            continue;
        }
        if out.len() >= MAX_ITEMS {
            scan.truncated = true;
            break;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::metadata(&path) else {
            scan.errors += 1;
            continue;
        };
        let is_dir = meta.is_dir();
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
            .unwrap_or(0);
        let path_string = path.to_string_lossy().to_string();
        let auto_zone = classify_entry(&name, is_dir, is_dir && has_dev_markers(&path));
        let ext = if is_dir { String::new() } else { ext_of(&name) };
        out.push(DesktopFileItem {
            id: path_string.clone(),
            name,
            path: path_string,
            is_dir,
            ext,
            size: if is_dir { 0 } else { meta.len() },
            modified_ms,
            auto_zone: auto_zone.to_string(),
            zone: auto_zone.to_string(),
        });
    }
    scan
}

fn merge_root_items(items: &mut Vec<DesktopFileItem>, seen: &mut HashSet<String>, current: Vec<DesktopFileItem>) -> bool {
    let mut omitted = false;
    for item in current {
        if !seen.insert(normalize_path_key(&item.path)) { continue; }
        if items.len() < MAX_ITEMS { items.push(item); } else { omitted = true; }
    }
    omitted
}

/// 公共桌面目录：优先 `PUBLIC` 环境变量，退回 `C:\Users\Public\Desktop`。
fn public_desktop_candidate() -> PathBuf {
    std::env::var_os("PUBLIC")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Users\Public"))
        .join("Desktop")
}

fn public_desktop_dir() -> Option<PathBuf> {
    let dir = public_desktop_candidate();
    dir.is_dir().then_some(dir)
}

fn public_desktop_known_absent() -> bool {
    std::fs::metadata(public_desktop_candidate()).err()
        .is_some_and(|error| error.kind() == std::io::ErrorKind::NotFound)
}

/// 只读枚举桌面文件（阻塞文件 IO，调用方放阻塞线程上执行）。
pub fn collect(user_desktop: Option<PathBuf>, public_desktop: Option<PathBuf>) -> DesktopFiles {
    collect_with_overrides(user_desktop, public_desktop, &HashMap::new())
}

fn default_order(left: &DesktopFileItem, right: &DesktopFileItem) -> Ordering {
    right
        .modified_ms
        .cmp(&left.modified_ms)
        .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
}

/// 枚举桌面文件并叠加手动归类 override（仅改变视图分区，不移动磁盘文件）。
pub fn collect_with_overrides(
    user_desktop: Option<PathBuf>,
    public_desktop: Option<PathBuf>,
    overrides: &HashMap<String, String>,
) -> DesktopFiles {
    collect_with_layout(
        user_desktop,
        public_desktop,
        overrides,
        &[],
        DesktopViewPrefs::default(),
    )
}

/// 枚举桌面文件并叠加手动归类、手动排序与视图偏好（均只改变视图，不移动磁盘文件）。
pub fn collect_with_layout(
    user_desktop: Option<PathBuf>,
    public_desktop: Option<PathBuf>,
    overrides: &HashMap<String, String>,
    order: &[String],
    view_prefs: DesktopViewPrefs,
) -> DesktopFiles {
    collect_with_catalog_layout(user_desktop, public_desktop, overrides, order, view_prefs, &builtin_catalog())
}

fn collect_with_catalog_layout(
    user_desktop: Option<PathBuf>, public_desktop: Option<PathBuf>,
    overrides: &HashMap<String, String>, order: &[String], view_prefs: DesktopViewPrefs,
    catalog: &[DesktopPartition],
) -> DesktopFiles {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let mut visited_roots = HashSet::new();
    let mut listing_truncated = false;
    let mut listing_read_errors = 0usize;
    for dir in [user_desktop.as_deref(), public_desktop.as_deref()]
        .into_iter()
        .flatten()
    {
        if !visited_roots.insert(normalize_path_key(&dir.to_string_lossy())) { continue; }
        let mut current = Vec::new();
        let scan = read_dir_items(dir, &mut current);
        listing_read_errors += scan.errors;
        listing_truncated |= scan.truncated;
        listing_truncated |= merge_root_items(&mut items, &mut seen, current);
    }
    for item in &mut items {
        let key = normalize_path_key(&item.path);
        if let Some(zone) = overrides.get(&key) {
            if catalog.iter().any(|partition| partition.id == *zone) {
                item.zone = zone.clone();
            }
        }
    }
    let rank: HashMap<String, usize> = order
        .iter()
        .enumerate()
        .map(|(index, key)| (normalize_path_key(key), index))
        .collect();
    items.sort_by(|left, right| {
        let left_rank = rank.get(&normalize_path_key(&left.path)).copied();
        let right_rank = rank.get(&normalize_path_key(&right.path)).copied();
        match (left_rank, right_rank) {
            (Some(a), Some(b)) => a.cmp(&b),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => default_order(left, right),
        }
    });
    DesktopFiles {
        items,
        user_desktop: user_desktop.map(|path| path.to_string_lossy().to_string()),
        public_desktop: public_desktop.map(|path| path.to_string_lossy().to_string()),
        zone_overrides: overrides.clone(),
        partition_catalog: catalog.to_vec(),
        zone_schema_version: None,
        supports_partition_mutation: false,
        item_order: order.to_vec(),
        view_prefs,
        listing_complete: !listing_truncated && listing_read_errors == 0 && !visited_roots.is_empty(),
        listing_truncated,
        listing_read_errors,
        layout_revisions: None,
    }
}

/// 解析用户桌面与公共桌面根目录（Known Folder 支持 OneDrive/重定向）。
pub async fn resolve_desktop_roots() -> (Option<PathBuf>, Option<PathBuf>) {
    let folders = crate::file_workspace::known_folders::list().await;
    let user_desktop = folders
        .into_iter()
        .find(|folder| folder.kind == "desktop")
        .filter(|folder| folder.available)
        .and_then(|folder| folder.path)
        .map(PathBuf::from);
    (user_desktop, public_desktop_dir())
}

fn desktop_roots(user: Option<&PathBuf>, public: Option<&PathBuf>) -> Vec<PathBuf> {
    [user, public].into_iter().flatten().cloned().collect()
}

fn attach_layout_receipt(mut files: DesktopFiles, layout: StoredLayout, unresolved_roots: usize) -> DesktopFiles {
    files.zone_overrides = layout.overrides;
    files.partition_catalog = layout.partition_catalog;
    files.zone_schema_version = layout.zone_schema_version;
    files.supports_partition_mutation = true;
    files.item_order = layout.order;
    files.view_prefs = layout.view_prefs;
    files.layout_revisions = Some(layout.revisions);
    // Root resolver reports only available directories. None is not evidence
    // of a successful empty enumeration; don't claim full scope.
    if unresolved_roots > 0 {
        files.listing_complete = false;
        files.listing_read_errors += unresolved_roots;
    }
    files
}

async fn list_layout(
    user: Option<PathBuf>, public: Option<PathBuf>, layout: StoredLayout,
    write_committed: bool,
) -> AppResult<DesktopFiles> {
    let unresolved_roots = user.is_none() as usize + (public.is_none() && !public_desktop_known_absent()) as usize;
    let root_names = (user.as_ref().map(|p| p.to_string_lossy().to_string()),
        public.as_ref().map(|p| p.to_string_lossy().to_string()));
    let for_scan = layout.clone();
    let scan = tauri::async_runtime::spawn_blocking(move || {
        collect_with_catalog_layout(user, public, &for_scan.overrides, &for_scan.order,
            for_scan.view_prefs, &for_scan.partition_catalog)
    }).await;
    match scan {
        Ok(files) => Ok(attach_layout_receipt(files, layout, unresolved_roots)),
        // Persistence already committed: don't fabricate a failed write or
        // encourage blind replay. Return real preferences/revisions + unknown list.
        Err(_) if write_committed => Ok(attach_layout_receipt(DesktopFiles {
            user_desktop: root_names.0, public_desktop: root_names.1, listing_read_errors: 1,
            ..DesktopFiles::default()
        }, layout, unresolved_roots)),
        Err(_) => Err(AppError::Agent("读取桌面文件失败".into())),
    }
}

pub struct DesktopLayoutWrite { pub files: DesktopFiles, pub changed: bool }

/// 命令入口：读取同一设置快照后枚举桌面文件。
pub async fn collect_desktop_files(db: &crate::db::Db) -> AppResult<DesktopFiles> {
    let layout = desktop_layout_store::read_layout(db)?;
    let (user, public) = resolve_desktop_roots().await;
    list_layout(user, public, layout, false).await
}

/// 替换手动归类；可选 expected_revision 为升级后的调用方提供 CAS。
pub async fn replace_zone_overrides(
    db: &crate::db::Db, input: HashMap<String, String>, expected_revision: Option<&str>,
    contract_version: Option<u8>,
) -> AppResult<DesktopLayoutWrite> {
    let (user, public) = resolve_desktop_roots().await;
    let roots = desktop_roots(user.as_ref(), public.as_ref());
    let validated = validate_zone_override_paths(&input, &roots)?;
    let receipt = desktop_layout_store::replace_zone_assignments(
        db, expected_revision, contract_version, validated,
    )?;
    let files = list_layout(user, public, receipt.layout, true).await?;
    Ok(DesktopLayoutWrite { files, changed: receipt.changed })
}

#[derive(Debug, Serialize)]
pub struct DesktopPartitionWrite {
    pub files: DesktopFiles,
    pub created_id: Option<String>,
    pub affected_assignment_count: usize,
    pub changed: bool,
}

pub async fn mutate_partition(
    db: &crate::db::Db, expected_revision: &str, operation: DesktopPartitionMutation,
) -> AppResult<DesktopPartitionWrite> {
    // Entire catalog/assignment mutation is committed before any directory enumeration.
    let result = desktop_layout_store::mutate_partition(db, expected_revision, operation)?;
    let (user, public) = resolve_desktop_roots().await;
    let files = list_layout(user, public, result.receipt.layout, true).await?;
    Ok(DesktopPartitionWrite {
        files, created_id: result.created_id, affected_assignment_count: result.affected_assignment_count,
        changed: result.receipt.changed,
    })
}

/// Navigation must use an actual, currently readable partition, not just an ID shape.
pub fn validate_live_partition(db: &crate::db::Db, id: &str) -> AppResult<()> {
    if builtin_catalog().iter().any(|p| p.id == id) { return Ok(()); }
    let layout = desktop_layout_store::read_layout(db)?;
    if layout.zone_schema_version == Some(2)
        && layout.revisions.zone_overrides.is_some()
        && layout.partition_catalog.iter().any(|p| p.id == id) {
        return Ok(());
    }
    Err(AppError::Conflict("桌面分区已不存在或无法确认，请刷新".into()))
}

/// Explicit reorder, restore and reset are distinct; missing intent is the
/// legacy whole-replace contract. New reorder callers must not overwrite unseen ranks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DesktopOrderIntent { Reorder, Restore, Reset }

fn ensure_complete_order_basis(listing: &DesktopFiles, proposed: &[String]) -> AppResult<()> {
    let current: HashSet<String> = listing.items.iter().map(|item| normalize_path_key(&item.path)).collect();
    let proposed: HashSet<String> = proposed.iter().cloned().collect();
    if !listing.listing_complete || proposed != current {
        return Err(AppError::Conflict("桌面列表不完整或已经改变，不能安全重排".into()));
    }
    Ok(())
}

pub async fn replace_item_order(
    db: &crate::db::Db, input: Vec<String>, expected_revision: Option<&str>,
    intent: Option<DesktopOrderIntent>, expected_zone_revision: Option<&str>,
    contract_version: Option<u8>,
) -> AppResult<DesktopLayoutWrite> {
    let (user, public) = resolve_desktop_roots().await;
    let roots = desktop_roots(user.as_ref(), public.as_ref());
    let validated = validate_item_order(&input, &roots)?;
    if intent.is_some() && expected_revision.is_none() {
        return Err(AppError::Conflict("缺少桌面布局版本，请先刷新".into()));
    }
    if intent == Some(DesktopOrderIntent::Reset) && !validated.is_empty() {
        return Err(AppError::Validation("重置桌面排序必须提交空顺序".into()));
    }
    if intent == Some(DesktopOrderIntent::Reorder) {
        let (u,p) = (user.clone(),public.clone());
        if u.is_none() || (p.is_none() && !public_desktop_known_absent()) {
            return Err(AppError::Conflict("桌面列表不完整，不能安全重排".into()));
        }
        let listing = tauri::async_runtime::spawn_blocking(move || collect(u,p))
            .await.map_err(|_| AppError::Agent("读取桌面列表范围失败".into()))?;
        ensure_complete_order_basis(&listing, &validated)?;
    }
    let guard = match intent {
        None => ZoneOrderGuard::Legacy,
        Some(DesktopOrderIntent::Reset) => ZoneOrderGuard::Reset,
        Some(DesktopOrderIntent::Reorder | DesktopOrderIntent::Restore) => ZoneOrderGuard::ReorderOrRestore,
    };
    let receipt = desktop_layout_store::replace_order_with_zone_guard(
        db, expected_revision, expected_zone_revision, contract_version, guard, encode_item_order(&validated),
    )?;
    let files = list_layout(user, public, receipt.layout, true).await?;
    Ok(DesktopLayoutWrite { files, changed: receipt.changed })
}

pub async fn replace_view_prefs(
    db: &crate::db::Db, prefs: DesktopViewPrefs, expected_revision: Option<&str>,
) -> AppResult<DesktopLayoutWrite> {
    let receipt = desktop_layout_store::replace_layout(
        db, LayoutKey::View, expected_revision, encode_view_prefs(&prefs),
    )?;
    let (user, public) = resolve_desktop_roots().await;
    let files = list_layout(user, public, receipt.layout, true).await?;
    Ok(DesktopLayoutWrite { files, changed: receipt.changed })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "taskdock-layer-zones-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn fake_item(path: &str) -> DesktopFileItem {
        DesktopFileItem {
            id:path.into(), name:path.into(), path:path.into(), is_dir:false,
            ext:"txt".into(), size:0, modified_ms:0, auto_zone:"inbox".into(), zone:"inbox".into(),
        }
    }

    #[test]
    fn desktop_listing_reports_global_truncation_and_keeps_dedup_distinct() {
        let mut items=vec![];let mut seen=HashSet::new();
        let user=(0..MAX_ITEMS).map(|i|fake_item(&format!(r"C:\Fixture\User\{i}.txt"))).collect();
        assert!(!merge_root_items(&mut items,&mut seen,user));
        assert_eq!(items.len(),MAX_ITEMS);
        assert!(!merge_root_items(&mut items,&mut seen,vec![fake_item(r"c:\fixture\user\1.txt")]));
        assert!(merge_root_items(&mut items,&mut seen,vec![fake_item(r"C:\Fixture\Public\1.txt")]));
        assert_eq!(items.len(),MAX_ITEMS);
    }

    #[test]
    fn desktop_order_partial_snapshot_cannot_drop_unseen_persisted_keys() {
        let a = r"c:\fixture\a.txt".to_string();
        let b = r"c:\fixture\b.txt".to_string();
        let listing = DesktopFiles {
            items: vec![fake_item(&a),fake_item(&b)], listing_complete: true, ..Default::default()
        };
        assert!(ensure_complete_order_basis(&listing,&[a.clone(),b.clone()]).is_ok());
        assert!(matches!(ensure_complete_order_basis(&listing,&[a.clone()]),Err(AppError::Conflict(_))));
        let truncated = DesktopFiles {listing_complete:false,..listing};
        assert!(matches!(ensure_complete_order_basis(&truncated,&[a,b]),Err(AppError::Conflict(_))));
    }

    #[test]
    fn classifies_entries_by_type_rule() {
        assert_eq!(classify_entry("Task_Dock", true, true), "dev");
        assert_eq!(classify_entry("杂项", true, false), "inbox");
        assert_eq!(classify_entry("report.md", false, false), "docs");
        assert_eq!(classify_entry("notes.PDF", false, false), "docs");
        assert_eq!(classify_entry("main.tsx", false, false), "dev");
        assert_eq!(classify_entry("Cargo.toml", false, false), "dev");
        assert_eq!(classify_entry("钉钉.lnk", false, false), "apps");
        assert_eq!(classify_entry("archive.zip", false, false), "inbox");
    }

    #[test]
    fn skips_system_placeholder_names() {
        assert!(is_skipped_name("desktop.ini"));
        assert!(is_skipped_name("Thumbs.db"));
        assert!(is_skipped_name("~$report.docx"));
        assert!(is_skipped_name(".hidden"));
        assert!(!is_skipped_name("Task_Dock"));
    }

    #[test]
    fn collect_reads_real_directory_metadata() {
        let root = std::env::temp_dir().join(format!(
            "taskdock-desktop-layer-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or_default()
        ));
        std::fs::create_dir_all(root.join("DemoProject")).unwrap();
        std::fs::write(root.join("DemoProject").join("Cargo.toml"), "[package]").unwrap();
        std::fs::write(root.join("readme.md"), "hello").unwrap();
        std::fs::write(root.join("desktop.ini"), "").unwrap();
        let result = collect(Some(root.clone()), None);
        assert_eq!(result.items.len(), 2);
        let names: Vec<_> = result.items.iter().map(|item| item.name.as_str()).collect();
        assert!(names.contains(&"DemoProject"));
        assert!(names.contains(&"readme.md"));
        let project = result
            .items
            .iter()
            .find(|item| item.name == "DemoProject")
            .unwrap();
        assert_eq!(project.zone, "dev");
        let readme = result
            .items
            .iter()
            .find(|item| item.name == "readme.md")
            .unwrap();
        assert_eq!(readme.zone, "docs");
        assert_eq!(readme.ext, "md");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn collect_applies_manual_override_but_keeps_auto_zone() {
        let dir = TempDir::new();
        let root = dir.0.join("Desktop");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("readme.md"), "hello").unwrap();
        let file = root.join("readme.md");
        let mut overrides = HashMap::new();
        overrides.insert(normalize_path_key(&file.to_string_lossy()), "inbox".to_string());
        let result = collect_with_overrides(Some(root), None, &overrides);
        let item = result.items.iter().find(|item| item.name == "readme.md").unwrap();
        assert_eq!(item.auto_zone, "docs");
        assert_eq!(item.zone, "inbox");
        assert_eq!(result.zone_overrides.len(), 1);
    }

    #[test]
    fn collect_applies_item_order_and_keeps_unlisted_after_ordered() {
        let dir = TempDir::new();
        let root = dir.0.join("Desktop");
        std::fs::create_dir_all(&root).unwrap();
        for name in ["a.md", "b.md", "c.md"] {
            std::fs::write(root.join(name), "hello").unwrap();
        }
        let c = root.join("c.md");
        let a = root.join("a.md");
        let order = vec![normalize_path_key(&c.to_string_lossy()), normalize_path_key(&a.to_string_lossy())];
        let result = collect_with_layout(
            Some(root),
            None,
            &HashMap::new(),
            &order,
            DesktopViewPrefs::default(),
        );
        let names: Vec<_> = result.items.iter().map(|item| item.name.as_str()).collect();
        assert_eq!(names, vec!["c.md", "a.md", "b.md"]);
        assert_eq!(result.item_order, order);
    }
}

#[cfg(test)]
mod partition_listing_tests {
    use super::*;

    #[test]
    fn desktop_partition_catalog_drives_real_file_view_and_deleted_targets_reject() {
        let root = std::env::temp_dir().join(format!("taskdock-partition-view-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let file = root.join("main.rs");
        std::fs::write(&file,b"synthetic").unwrap();
        let key = normalize_path_key(&file.to_string_lossy());
        let db = crate::db::Db::open_in_memory().unwrap();
        let before = desktop_layout_store::read_layout(&db).unwrap();
        let created = desktop_layout_store::mutate_partition(&db,
            before.revisions.zone_overrides.as_deref().unwrap(),
            DesktopPartitionMutation::Create { name: "测试区".into() }).unwrap();
        let id = created.created_id.unwrap();
        assert!(validate_live_partition(&db,&id).is_ok());
        let assigned = desktop_layout_store::replace_zone_assignments(&db,
            created.receipt.layout.revisions.zone_overrides.as_deref(),Some(2),
            [(key.clone(),id.clone())].into_iter().collect()).unwrap().layout;
        let listing = collect_with_catalog_layout(Some(root.clone()),None,&assigned.overrides,&assigned.order,
            assigned.view_prefs,&assigned.partition_catalog);
        let listing = attach_layout_receipt(listing,assigned,0);
        assert_eq!(listing.items.len(),1);
        assert_eq!(listing.items[0].auto_zone,"dev");
        assert_eq!(listing.items[0].zone,id);
        assert!(listing.supports_partition_mutation);
        assert_eq!(listing.zone_schema_version,Some(2));
        let deleted = desktop_layout_store::mutate_partition(&db,
            listing.layout_revisions.as_ref().unwrap().zone_overrides.as_deref().unwrap(),
            DesktopPartitionMutation::Delete { id:id.clone() }).unwrap();
        assert!(validate_live_partition(&db,&id).is_err());
        assert!(validate_live_partition(&db,"inbox").is_ok());
        assert!(validate_live_partition(&db,"shelf").is_err());
        let live = deleted.receipt.layout;
        let listing = collect_with_catalog_layout(Some(root),None,&live.overrides,&live.order,live.view_prefs,&live.partition_catalog);
        assert_eq!(listing.items[0].auto_zone,"dev");
        assert_eq!(listing.items[0].zone,"inbox");
        assert_eq!(std::fs::read(file).unwrap(),b"synthetic");
    }
}
