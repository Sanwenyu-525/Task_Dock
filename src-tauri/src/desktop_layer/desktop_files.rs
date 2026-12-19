//! 桌面层文件枚举：只读遍历「用户桌面」与「公共桌面」，按类型规则归入分区视图。
//!
//! 边界（ADR-0048）：只读、不移动/不写磁盘文件、不建表；分区只是视图。
//! 图标由前端按文件路径向既有 `fs_thumbnail` 懒取（`iconFallback=true`：缩略图优先，无处理器时取 Shell 真实类型图标），本模块只给元数据。

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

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
    /// 自动归类：`dev` | `docs` | `apps` | `inbox`。
    pub zone: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
pub struct DesktopFiles {
    pub items: Vec<DesktopFileItem>,
    pub user_desktop: Option<String>,
    pub public_desktop: Option<String>,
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
        let zone = classify_entry(&name, is_dir, is_dir && has_dev_markers(&path));
        let ext = if is_dir { String::new() } else { ext_of(&name) };
        out.push(DesktopFileItem {
            id: path_string.clone(),
            name,
            path: path_string,
            is_dir,
            ext,
            size: if is_dir { 0 } else { meta.len() },
            modified_ms,
            zone: zone.to_string(),
        });
    }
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
    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();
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
    }
}

/// 命令入口：用户桌面走现有 Known Folder 解析（支持 OneDrive/重定向），公共桌面独立枚举。
pub async fn collect_desktop_files() -> DesktopFiles {
    let folders = crate::file_workspace::known_folders::list().await;
    let user_desktop = folders
        .into_iter()
        .find(|folder| folder.kind == "desktop")
        .filter(|folder| folder.available)
        .and_then(|folder| folder.path)
        .map(PathBuf::from);
    let public_desktop = public_desktop_dir();
    tauri::async_runtime::spawn_blocking(move || collect(user_desktop, public_desktop))
        .await
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
