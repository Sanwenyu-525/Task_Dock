//! 桌面层文件枚举：只读遍历「用户桌面」与「公共桌面」，按类型规则归入分区视图。
//!
//! 边界（ADR-0048）：只读、不移动/不写磁盘文件、不建表；分区只是视图。
//! 图标由前端按文件路径向既有 `fs_thumbnail` 懒取（`iconFallback=true`：缩略图优先，无处理器时取 Shell 真实类型图标），本模块只给元数据。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::error::{AppError, AppResult};

/// 手动归类 override 存于既有 `application_settings`（不建表）。
pub const ZONE_OVERRIDES_KEY: &str = "desktop_layer_zone_overrides";
/// 手动归类最多保存条目数。
pub const MAX_ZONE_OVERRIDES: usize = 500;
const ZONES: &[&str] = &["dev", "docs", "apps", "inbox"];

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

fn read_dir_items(root: &Path, out: &mut Vec<DesktopFileItem>) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_ITEMS {
            return;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if is_skipped_name(&name) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::metadata(&path) else {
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
}

/// 路径键规范化：反斜杠、去尾分隔符、ASCII 小写（与 Windows 文件系统口径一致）。
pub fn normalize_path_key(raw: &str) -> String {
    raw.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn path_under_root(normalized_path: &str, root: &Path) -> bool {
    let root_key = normalize_path_key(&root.to_string_lossy());
    if root_key.is_empty() {
        return false;
    }
    normalized_path == root_key
        || normalized_path.starts_with(&format!("{root_key}\\"))
}

/// 校验前端提交的完整 override map：分区枚举合法、路径位于桌面目录内、总数上限；
/// 任一项失败整体拒绝，不做部分写入。
pub fn validate_zone_overrides(
    input: &HashMap<String, String>,
    roots: &[PathBuf],
) -> AppResult<HashMap<String, String>> {
    if input.len() > MAX_ZONE_OVERRIDES {
        return Err(AppError::Validation(format!(
            "手动归类最多保存 {MAX_ZONE_OVERRIDES} 项"
        )));
    }
    let mut out = HashMap::with_capacity(input.len());
    for (raw_path, zone) in input {
        if !ZONES.contains(&zone.as_str()) {
            return Err(AppError::Validation(format!("未知的桌面分区：{zone}")));
        }
        let validated = crate::file_workspace::validate_abs_path(raw_path)?;
        let key = normalize_path_key(&validated.to_string_lossy());
        if !roots.iter().any(|root| path_under_root(&key, root)) {
            return Err(AppError::Validation(format!(
                "路径不在桌面目录内：{raw_path}"
            )));
        }
        if out.insert(key, zone.clone()).is_some() {
            return Err(AppError::Validation("手动归类包含重复路径".into()));
        }
    }
    Ok(out)
}

/// 读取持久化的 override JSON：`{ version: 1, zones: { path: zone } }`；
/// 损坏、未知分区或非对象一律忽略（不阻塞桌面文件读取）。
pub fn decode_zone_overrides(value: Option<&serde_json::Value>) -> HashMap<String, String> {
    let Some(zones) = value
        .and_then(|value| value.get("zones"))
        .and_then(|zones| zones.as_object())
    else {
        return HashMap::new();
    };
    let mut out = HashMap::new();
    for (path, zone) in zones {
        let Some(zone) = zone.as_str() else {
            continue;
        };
        if !ZONES.contains(&zone) || path.trim().is_empty() {
            continue;
        }
        if out.len() >= MAX_ZONE_OVERRIDES {
            break;
        }
        out.insert(normalize_path_key(path), zone.to_string());
    }
    out
}

/// 持久化格式：保留版本号，便于后续兼容扩展。
pub fn encode_zone_overrides(overrides: &HashMap<String, String>) -> serde_json::Value {
    serde_json::json!({ "version": 1, "zones": overrides })
}

/// 公共桌面目录：优先 `PUBLIC` 环境变量，退回 `C:\Users\Public\Desktop`。
fn public_desktop_dir() -> Option<PathBuf> {
    let base = std::env::var_os("PUBLIC")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Users\Public"));
    let dir = base.join("Desktop");
    dir.is_dir().then_some(dir)
}

/// 只读枚举桌面文件（阻塞文件 IO，调用方放阻塞线程上执行）。
pub fn collect(user_desktop: Option<PathBuf>, public_desktop: Option<PathBuf>) -> DesktopFiles {
    collect_with_overrides(user_desktop, public_desktop, &HashMap::new())
}

/// 枚举桌面文件并叠加手动归类 override（仅改变视图分区，不移动磁盘文件）。
pub fn collect_with_overrides(
    user_desktop: Option<PathBuf>,
    public_desktop: Option<PathBuf>,
    overrides: &HashMap<String, String>,
) -> DesktopFiles {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for dir in [user_desktop.as_deref(), public_desktop.as_deref()]
        .into_iter()
        .flatten()
    {
        let mut current = Vec::new();
        read_dir_items(dir, &mut current);
        // 公共桌面有时与用户桌面重定向到同一目录：按规范化路径去重。
        for item in current {
            let key = item.path.to_ascii_lowercase();
            if seen.insert(key) && items.len() < MAX_ITEMS {
                items.push(item);
            }
        }
    }
    for item in &mut items {
        let key = normalize_path_key(&item.path);
        if let Some(zone) = overrides.get(&key) {
            if ZONES.contains(&zone.as_str()) {
                item.zone = zone.clone();
            }
        }
    }
    items.sort_by(|left, right| {
        right
            .modified_ms
            .cmp(&left.modified_ms)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    DesktopFiles {
        items,
        user_desktop: user_desktop.map(|path| path.to_string_lossy().to_string()),
        public_desktop: public_desktop.map(|path| path.to_string_lossy().to_string()),
        zone_overrides: overrides.clone(),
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

/// 命令入口：读取持久化 override 并枚举桌面文件。
pub async fn collect_desktop_files(db: &crate::db::Db) -> DesktopFiles {
    let stored = db.get_setting(ZONE_OVERRIDES_KEY).ok().flatten();
    let overrides = decode_zone_overrides(stored.as_ref());
    let (user_desktop, public_desktop) = resolve_desktop_roots().await;
    tauri::async_runtime::spawn_blocking(move || {
        collect_with_overrides(user_desktop, public_desktop, &overrides)
    })
    .await
    .unwrap_or_default()
}

/// 替换手动归类 override：整体校验通过后写入设置表，再返回应用后的桌面文件。
pub async fn replace_zone_overrides(
    db: &crate::db::Db,
    input: HashMap<String, String>,
) -> AppResult<DesktopFiles> {
    let (user_desktop, public_desktop) = resolve_desktop_roots().await;
    let roots: Vec<PathBuf> = [user_desktop.as_ref(), public_desktop.as_ref()]
        .into_iter()
        .flatten()
        .cloned()
        .collect();
    let validated = validate_zone_overrides(&input, &roots)?;
    db.set_setting(ZONE_OVERRIDES_KEY, encode_zone_overrides(&validated))?;
    let overrides_for_collect = validated.clone();
    let collected = tauri::async_runtime::spawn_blocking(move || {
        collect_with_overrides(user_desktop, public_desktop, &overrides_for_collect)
    })
    .await
    .map_err(|_| AppError::Agent("读取桌面文件失败".into()))?;
    Ok(collected)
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
    fn zone_overrides_validate_paths_zones_and_cap() {
        let dir = TempDir::new();
        let desktop = dir.0.join("Desktop");
        std::fs::create_dir_all(&desktop).unwrap();
        let file = desktop.join("readme.md");
        std::fs::write(&file, "hello").unwrap();
        let roots = vec![desktop.clone()];

        let mut ok = HashMap::new();
        ok.insert(file.to_string_lossy().to_string(), "dev".to_string());
        let normalized = validate_zone_overrides(&ok, &roots).expect("合法 override");
        let key = normalize_path_key(&file.to_string_lossy());
        assert_eq!(normalized.get(&key).map(String::as_str), Some("dev"));

        let mut bad_zone = HashMap::new();
        bad_zone.insert(file.to_string_lossy().to_string(), "unknown".to_string());
        assert!(validate_zone_overrides(&bad_zone, &roots).is_err());

        let outside = dir.0.join("elsewhere.txt");
        let mut outside_map = HashMap::new();
        outside_map.insert(outside.to_string_lossy().to_string(), "docs".to_string());
        assert!(validate_zone_overrides(&outside_map, &roots).is_err());

        let too_many: HashMap<String, String> = (0..=MAX_ZONE_OVERRIDES)
            .map(|index| (format!("{}\\f{index}.txt", desktop.display()), "docs".into()))
            .collect();
        assert!(validate_zone_overrides(&too_many, &roots).is_err());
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
    fn decode_zone_overrides_ignores_corrupt_values() {
        let decoded = decode_zone_overrides(Some(&serde_json::json!({
            "version": 1,
            "zones": {
                "C:\\Users\\Demo\\Desktop\\readme.md": "docs",
                "C:\\Users\\Demo\\Desktop\\bad.md": "nope",
                "C:\\x": 12
            }
        })));
        assert_eq!(decoded.len(), 1);
        assert_eq!(
            decoded.get("c:\\users\\demo\\desktop\\readme.md").map(String::as_str),
            Some("docs")
        );
        assert!(decode_zone_overrides(Some(&serde_json::json!("bad"))).is_empty());
    }
}
