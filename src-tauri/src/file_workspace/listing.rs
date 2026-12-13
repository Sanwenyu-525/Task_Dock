//! 目录枚举与快速位置。

use super::*;

// ── 目录列举 ─────────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub name: String,
    /// dir | file | link
    pub kind: &'static str,
    /// 小写扩展名（不含点）；目录为空串。
    pub ext: String,
    /// 字节；目录/不可得时为 null。
    pub size: Option<u64>,
    /// 修改时间（Unix 毫秒）；不可得时为 null。
    pub modified_ms: Option<i64>,
    pub hidden: bool,
    /// 展示类别（前端映射图标与 --file-tone-* 配色）：folder/image/video/audio/
    /// doc/sheet/slide/archive/code/data/program/text/link/other
    pub category: &'static str,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub path: String,
    pub entries: Vec<FsEntry>,
    /// 本轮结束时从目录开头累计的已消费磁盘位置（磁盘原始序，含隐藏过滤项与
    /// 元数据失败项）；恒 `>= offset`（offset 超界时等于目录条目总数且
    /// `has_more=false`）。翻页不要用本字段自行累加，见 `next_offset`。
    pub scanned: usize,
    /// 下一页的**绝对偏移**，显式等于 `scanned`；前端翻页一律用本字段，
    /// 禁止再 `offset + scanned` 自行累加。`has_more=true` 时必 `> offset`。
    pub next_offset: usize,
    /// 目录里还有更多未返回的条目：仅因返回条数上限或扫描预算停止、且目录尚有
    /// 未读条目时为 true；遍历到末尾必为 false。
    pub has_more: bool,
    /// 本页已消费但无法读取的条目数；与是否还有下一页无关。
    pub skipped_unreadable: usize,
}

/// 按扩展名的展示类别映射（与前端 `--file-tone-*` Token 对齐）。
pub fn category_of(is_dir: bool, is_link: bool, ext: &str) -> &'static str {
    if is_dir {
        return "folder";
    }
    if is_link {
        return "link";
    }
    match ext {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "ico" | "tif" | "tiff" => "image",
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "wmv" | "flv" | "m4v" => "video",
        "mp3" | "wav" | "flac" | "ogg" | "m4a" | "aac" | "wma" => "audio",
        "md" | "txt" | "log" | "rst" => "text",
        "doc" | "dot" | "docx" | "docm" | "dotx" | "dotm" | "pdf" | "rtf" | "odt" | "ott" => "doc",
        "xls" | "xlt" | "xlsx" | "xlsm" | "xltx" | "xltm" | "csv" | "ods" | "ots" | "tsv" => "sheet",
        "ppt" | "pot" | "pps" | "pptx" | "pptm" | "potx" | "potm" | "ppsx" | "ppsm" | "odp" | "otp" | "key" => "slide",
        "zip" | "7z" | "rar" | "tar" | "gz" | "bz2" | "xz" | "cab" | "iso" => "archive",
        "rs" | "ts" | "tsx" | "jsx" | "js" | "mjs" | "cjs" | "py" | "cs" | "cpp" | "cc" | "c"
        | "h" | "hpp" | "java" | "kt" | "swift" | "go" | "lua" | "php" | "rb" | "vue"
        | "svelte" | "html" | "htm" | "css" | "scss" | "less" => "code",
        "json" | "toml" | "yaml" | "yml" | "xml" | "ini" | "cfg" | "conf" | "env" | "sql"
        | "db" | "sqlite" | "sqlite3" | "bin" | "dll" | "so" | "dylib" | "pdb" => "data",
        "exe" | "msi" | "bat" | "cmd" | "ps1" | "com" | "scr" | "apk" => "program",
        _ => "other",
    }
}

/// 列目录：逐项容错（单项元数据失败跳过，不整体失败）。
///
/// 分页契约（前端一律按 `nextOffset` 翻页，禁止 `offset + scanned` 自行累加）：
/// 1. `offset` 为**绝对磁盘序偏移**，指向本页第一个候选条目（read_dir 原始序，
///    含隐藏项与元数据失败项）；
/// 2. `scanned` 为本轮结束时从目录开头累计的已消费位置，恒 `>= offset`
///    （offset 超界时等于目录条目总数且 `has_more=false`）；
/// 3. `next_offset` 显式等于 `scanned`；`has_more=true` 时保证 `next_offset > offset`；
/// 4. `has_more` 仅表示「因返回条数上限或扫描预算停止、且目录尚有未读条目」，
///    遍历到末尾必为 false；
/// 5. 隐藏项与元数据失败项都消耗偏移（不阻塞翻页）。
pub fn list_dir(path: &Path, show_hidden: bool, offset: usize) -> AppResult<DirListing> {
    list_dir_with_limits(
        path,
        show_hidden,
        offset,
        MAX_LIST_ENTRIES,
        MAX_SCAN_PER_PAGE,
    )
}

/// 内部可注入上限版本：公开 IPC 契约不变；仅测试用更小的页/扫描预算真实跨多页
/// 遍历边界，避免为 7999/8000/…/32000 量级用例真造数万文件。
pub(crate) fn list_dir_with_limits(
    path: &Path,
    show_hidden: bool,
    offset: usize,
    max_entries: usize,
    max_scan: usize,
) -> AppResult<DirListing> {
    let dir = validate_dir(path)?;
    let read = fs::read_dir(&dir)
        .map_err(|e| AppError::Validation(format!("读取目录失败: {}（{e}）", dir.display())))?;
    Ok(list_entries(
        read,
        &dir,
        show_hidden,
        offset,
        max_entries,
        max_scan,
    ))
}

/// 核心列举逻辑：迭代器可注入（测试可混入读取失败项）；`dir` 仅用于回填路径字段。
pub(crate) fn list_entries(
    read: impl Iterator<Item = std::io::Result<fs::DirEntry>>,
    dir: &Path,
    show_hidden: bool,
    offset: usize,
    max_entries: usize,
    max_scan: usize,
) -> DirListing {
    let mut entries: Vec<FsEntry> = Vec::new();
    let mut scanned: usize = 0;
    let mut has_more = false;
    let mut skipped_unreadable = 0;
    let scan_budget = offset.saturating_add(max_scan);
    for item in read {
        // 扫描预算：先判上限再消费；本条未消费，scanned 保持已消费位置。
        if scanned >= scan_budget {
            has_more = true;
            break;
        }
        scanned += 1;
        if scanned <= offset {
            continue;
        }
        // 返回条数上限：本条未消费，scanned 回退一条，下一页从它开始。
        if entries.len() >= max_entries {
            has_more = true;
            scanned -= 1;
            break;
        }
        let Ok(item) = item else {
            skipped_unreadable += 1;
            continue;
        };
        let Ok(file_type) = item.file_type() else {
            skipped_unreadable += 1;
            continue;
        };
        // 元数据取「不跟随」版本：符号链接显示链接本身的信息，不读目标。
        let meta = item.metadata().ok();
        let is_link = file_type.is_symlink();
        let is_dir = file_type.is_dir();
        let name = item.file_name().to_string_lossy().into_owned();
        let hidden = meta
            .as_ref()
            .map(|m| m.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
            .unwrap_or(false);
        if hidden && !show_hidden {
            continue;
        }
        let ext = if is_dir {
            String::new()
        } else {
            Path::new(&name)
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default()
        };
        entries.push(FsEntry {
            category: category_of(is_dir, is_link, &ext),
            ext,
            kind: if is_dir {
                "dir"
            } else if is_link {
                "link"
            } else {
                "file"
            },
            size: meta.as_ref().map(|m| m.len()),
            modified_ms: meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .map(|t| unix_ms(t)),
            hidden,
            name,
        });
    }
    DirListing {
        path: dir.to_string_lossy().into_owned(),
        entries,
        scanned,
        next_offset: scanned,
        has_more,
        skipped_unreadable,
    }
}

/// 轻量目录签名（轮询刷新用）：只做一次 metadata，不读内容。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DirSignature {
    pub exists: bool,
    pub is_dir: bool,
    pub modified_ms: Option<i64>,
}

pub fn dir_signature(path: &Path) -> DirSignature {
    match fs::metadata(path) {
        Ok(meta) => DirSignature {
            exists: true,
            is_dir: meta.is_dir(),
            modified_ms: meta.modified().ok().map(|t| unix_ms(t)),
        },
        Err(_) => DirSignature {
            exists: false,
            is_dir: false,
            modified_ms: None,
        },
    }
}

// ── 常用位置 ─────────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub name: String,
    pub path: String,
    /// fixed | removable | network | optical | ram | unknown
    pub drive_kind: &'static str,
    /// folder = 系统目录；volume = 磁盘卷
    pub entry_kind: &'static str,
    /// 卷稳定身份（Volume GUID / 合成 ID）；目录不在卷目录中时为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume_id: Option<String>,
    /// ready | not_ready | offline | access_denied | unknown
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume_status: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub available_bytes: Option<u64>,
    /// 卷标、文件系统和缓存态；目录项若归属某卷也一并携带。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume_file_system: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume_stale: Option<bool>,
    /// 当前快照能否打开；目录项恒为 true。
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    /// Legacy Vec endpoint preserves catalog completeness alongside each usable row.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalog_partial: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalog_error_code: Option<String>,
}

/// 把卷目录的 driveType 映射为前端既有 `driveKind` 词表：
/// `remote` → `network`，`ramdisk` → `ram`，其余同名。
fn place_drive_kind(
    volume: Option<&crate::file_workspace::volume_catalog::VolumeSnapshot>,
) -> &'static str {
    match volume.map(|item| item.drive_type) {
        Some("remote") => "network",
        Some("ramdisk") => "ram",
        Some(kind) => kind,
        None => "unknown",
    }
}

/// 快速位置：系统 Known Folders；不可用项不展示，路径与状态来自统一卷目录。
fn quick_places_from(
    folders: Vec<crate::file_workspace::known_folders::KnownFolder>,
    catalog: &[crate::file_workspace::volume_catalog::VolumeSnapshot],
) -> Vec<Place> {
    folders
        .into_iter()
        .filter(|folder| folder.available)
        .filter_map(|folder| {
            let path = folder.path?;
            let volume = crate::file_workspace::volume_catalog::find_by_path(&path, catalog);
            Some(Place {
                name: folder.display_name.to_string(),
                path,
                drive_kind: place_drive_kind(volume),
                entry_kind: "folder",
                volume_id: volume.map(|item| item.id.clone()),
                volume_status: volume.map(|item| item.status),
                total_bytes: volume.and_then(|item| item.total_bytes),
                available_bytes: volume.and_then(|item| item.available_bytes),
                volume_label: volume.and_then(|item| item.label.clone()),
                volume_file_system: volume.and_then(|item| item.file_system.clone()),
                volume_stale: volume.map(|item| item.stale),
                available: true,
                error_code: None,
                catalog_partial: None,
                catalog_error_code: None,
            })
        })
        .collect()
}

/// 卷列表：消费统一 Volume Catalog，不再自行枚举盘符；无盘符的目录挂载卷
/// 以第一个挂载点为打开路径，网络卷/光驱保留状态但不可用时置 `available=false`。
fn drives_from(catalog: &[crate::file_workspace::volume_catalog::VolumeSnapshot]) -> Vec<Place> {
    catalog
        .iter()
        .filter_map(|volume| {
            let path = volume.open_path()?;
            let name = volume
                .drive_letters
                .first()
                .cloned()
                .or_else(|| volume.label.clone())
                .unwrap_or_else(|| path.clone());
            Some(Place {
                name,
                path,
                drive_kind: place_drive_kind(Some(volume)),
                entry_kind: "volume",
                volume_id: Some(volume.id.clone()),
                volume_status: Some(volume.status),
                total_bytes: volume.total_bytes,
                available_bytes: volume.available_bytes,
                volume_label: volume.label.clone(),
                volume_file_system: volume.file_system.clone(),
                volume_stale: Some(volume.stale),
                available: volume.status == "ready",
                error_code: volume.error_code.clone(),
                catalog_partial: None,
                catalog_error_code: None,
            })
        })
        .collect()
}

/// 导航入口合并：系统目录 + 卷。命令层只调用这一个入口，避免两次独立枚举。
pub async fn places() -> AppResult<Vec<Place>> {
    let (catalog, folders) = tokio::join!(
        crate::file_workspace::volume_catalog::catalog(false),
        crate::file_workspace::known_folders::list(),
    );
    compose_places(catalog, folders)
}

fn compose_places(
    catalog: Result<crate::file_workspace::volume_catalog::VolumeCatalogResult, String>,
    folders: Vec<crate::file_workspace::known_folders::KnownFolder>,
) -> AppResult<Vec<Place>> {
    let catalog = catalog.map_err(AppError::Agent)?;
    let mut places = quick_places_from(folders, &catalog.items);
    places.extend(drives_from(&catalog.items));
    if catalog.partial {
        let code = catalog
            .error_code
            .unwrap_or_else(|| "FS_VOLUME_PROBE_PARTIAL".into());
        if places.is_empty() {
            return Err(AppError::Agent(code));
        }
        for place in &mut places {
            place.catalog_partial = Some(true);
            place.catalog_error_code = Some(code.clone());
        }
    }
    Ok(places)
}

#[cfg(test)]
#[test]
fn pagination_failed_entry_consumes_offset_without_blocking() {
    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            for name in ["a.txt", "b.txt", "c.txt"] {
                let _ = fs::remove_file(self.0.join(name));
            }
            let _ = fs::remove_dir(&self.0);
        }
    }

    let root = std::env::temp_dir().join(format!("taskdock-listing-unreadable-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let fixture = Fixture(root);
    for name in ["a.txt", "b.txt", "c.txt"] {
        fs::write(fixture.0.join(name), b"fixture").unwrap();
    }
    let mut items: Vec<_> = fs::read_dir(&fixture.0).unwrap().collect();
    assert_eq!(items.len(), 3);
    let last_name = items[2].as_ref().unwrap().file_name();
    items[1] = Err(std::io::ErrorKind::Other.into());

    let listing = list_entries(items.into_iter(), &fixture.0, true, 0, 10, 10);
    assert_eq!(listing.entries.len(), 2);
    assert_eq!(listing.entries[1].name, last_name.to_string_lossy());
    assert_eq!(listing.skipped_unreadable, 1);
    assert_eq!(listing.scanned, 3);
    assert_eq!(listing.next_offset, listing.scanned);
    assert!(!listing.has_more);
}

#[cfg(test)]
mod places_contract {
    use super::*;
    use crate::file_workspace::volume_catalog::{
        test_inventory, VolumeCapabilities, VolumeSnapshot,
    };
    use serde_json::Value;

    const ENUM_ERROR: &str = "FS_VOLUME_ENUMERATION_FAILED:FIND_NEXT:5";

    fn disk(id: &str, letter: &str) -> VolumeSnapshot {
        VolumeSnapshot {
            id: id.into(),
            identity_kind: "volume_guid",
            label: Some(format!("Disk {id}")),
            file_system: Some("NTFS".into()),
            drive_type: "fixed",
            status: "ready",
            drive_letters: vec![letter.into()],
            mount_paths: vec![format!("{letter}\\")],
            mount_paths_error_code: None,
            total_bytes: Some(100),
            available_bytes: Some(42),
            capabilities: VolumeCapabilities {
                can_read: Some(true),
                can_write: Some(true),
                can_eject: None,
                is_removable: false,
                is_remote: false,
            },
            captured_at: 1,
            stale: false,
            error_code: None,
        }
    }

    fn folder() -> crate::file_workspace::known_folders::KnownFolder {
        crate::file_workspace::known_folders::KnownFolder {
            id: "known-folder.desktop",
            kind: "desktop",
            display_name: "Desktop",
            path: Some(r"C:\Users\Example\Desktop".into()),
            exists: true,
            available: true,
            source: crate::file_workspace::known_folders::SOURCE,
            stale: false,
            captured_at: 1,
            error_code: None,
        }
    }

    fn json(rows: Vec<Place>) -> Vec<Value> {
        serde_json::to_value(rows)
            .unwrap()
            .as_array()
            .unwrap()
            .clone()
    }

    fn partial(rows: &[Value], code: &str) {
        assert!(!rows.is_empty());
        for row in rows {
            assert_eq!(row["catalogPartial"], true);
            assert_eq!(row["catalogErrorCode"], code);
        }
    }

    #[test]
    fn complete_inventory_omits_partial_fields_on_folder_and_volume() {
        let rows = json(
            compose_places(
                test_inventory(vec![disk("current", "C:")], None, &[]),
                vec![folder()],
            )
            .unwrap(),
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["entryKind"], "folder");
        assert_eq!(rows[1]["entryKind"], "volume");
        for row in rows {
            assert_eq!(row["volumeId"], "current");
            assert_eq!(row["availableBytes"], 42);
            assert!(row.get("catalogPartial").is_none());
            assert!(row.get("catalogErrorCode").is_none());
        }
    }

    #[test]
    fn partial_inventory_flags_every_usable_row() {
        let rows = json(
            compose_places(
                test_inventory(vec![disk("current", "C:")], Some(ENUM_ERROR), &[]),
                vec![folder()],
            )
            .unwrap(),
        );
        assert_eq!(rows.len(), 2);
        partial(&rows, ENUM_ERROR);
        assert_eq!(rows[1]["volumeStale"], false);
    }

    #[test]
    fn total_failure_without_history_is_error_even_if_folder_is_available() {
        let error = compose_places(
            test_inventory(vec![], Some(ENUM_ERROR), &[]),
            vec![folder()],
        )
        .err()
        .unwrap();
        assert!(matches!(error, AppError::Agent(code) if code == ENUM_ERROR));
    }

    #[test]
    fn total_failure_with_history_preserves_stale_volume_but_not_availability() {
        let rows = json(
            compose_places(
                test_inventory(vec![], Some(ENUM_ERROR), &[disk("old", "C:")]),
                vec![],
            )
            .unwrap(),
        );
        partial(&rows, ENUM_ERROR);
        assert_eq!(rows[0]["volumeId"], "old");
        assert_eq!(rows[0]["volumeStale"], true);
        assert_eq!(rows[0]["available"], false);
        assert_eq!(rows[0]["availableBytes"], 42);
    }

    #[test]
    fn complete_empty_inventory_is_a_success_and_does_not_resurrect_history() {
        let rows =
            compose_places(test_inventory(vec![], None, &[disk("old", "C:")]), vec![]).unwrap();
        assert!(rows.is_empty());
    }

    #[test]
    fn partial_failure_preserves_fresh_and_stale_rows_without_duplicates() {
        let rows = json(
            compose_places(
                test_inventory(
                    vec![disk("fresh", "C:")],
                    Some(ENUM_ERROR),
                    &[disk("fresh", "C:"), disk("old", "D:")],
                ),
                vec![],
            )
            .unwrap(),
        );
        partial(&rows, ENUM_ERROR);
        assert_eq!(rows.len(), 2);
        assert!(rows
            .iter()
            .any(|row| row["volumeId"] == "fresh" && row["volumeStale"] == false));
        assert!(rows
            .iter()
            .any(|row| row["volumeId"] == "old" && row["volumeStale"] == true));
    }

    #[test]
    fn partial_inventory_without_projectable_rows_does_not_silently_succeed() {
        let mut unmounted = disk("unmounted", "D:");
        unmounted.drive_letters.clear();
        unmounted.mount_paths.clear();
        let result = compose_places(
            test_inventory(vec![unmounted], Some(ENUM_ERROR), &[]),
            vec![],
        );
        assert!(matches!(result, Err(AppError::Agent(code)) if code == ENUM_ERROR));
    }
}
