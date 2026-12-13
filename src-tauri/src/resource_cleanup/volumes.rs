//! 只读卷容量采样：资源清理侧的统一卷目录适配器。
//!
//! 设计边界：
//! - 卷枚举、GUID、挂载点、类型、容量和在线状态统一由
//!   `file_workspace::volume_catalog` 提供，本模块不再自行探测盘符；
//! - 资源清理只消费有盘符的卷（回收站按盘符处理），不把无盘符挂载卷
//!   纳入删除范围；
//! - 容量读不到返回 `None`，不伪造 0；
//! - 光驱没有媒体时直接跳过，不长期占位；
//! - `local_drive_roots()` 保持原语义：仅固定/可移动盘，供回收站复用。

use super::DiskSnapshot;
use std::path::Path;

// GetDriveTypeW 的返回值（Win32 稳定常量；windows-sys 将它们放在
// Win32_System_WindowsProgramming，为不新增依赖 feature 在此按官方数值定义）。
const DRIVE_REMOVABLE: u32 = 2;
const DRIVE_FIXED: u32 = 3;

fn kind_rank(kind: &str) -> u8 {
    match kind {
        "fixed" => 0,
        "removable" => 1,
        "remote" => 2,
        "ramdisk" => 3,
        "optical" => 4,
        _ => 5,
    }
}

/// 数据目录所在卷（`C:` 或 UNC 前缀）；用于把它排在列表首位，而不是另造一份状态。
fn primary_volume(path: &Path) -> String {
    path.components()
        .next()
        .map(|component| component.as_os_str().to_string_lossy().to_string())
        .unwrap_or_default()
}

/// `GetLogicalDrives` 的位图 → `["A:", "C:", ...]`（大写、稳定顺序）。
fn drive_roots_from_mask(mask: u32) -> Vec<String> {
    (0..26u8)
        .filter(|index| mask & (1u32 << index) != 0)
        .map(|index| format!("{}:", (b'A' + index) as char))
        .collect()
}

/// 稳定排序：数据目录所在卷优先，其次固定盘 → 可移动 → 网络 → 内存盘 → 光驱 → 未知，
/// 同类型按盘符。界面因此可以稳定地把 `disks[0]` 当作「主数据卷」。
fn sort_volumes(items: &mut [DiskSnapshot], primary: &str) {
    items.sort_by(|left, right| {
        let left_primary = !primary.is_empty() && left.volume.eq_ignore_ascii_case(primary);
        let right_primary = !primary.is_empty() && right.volume.eq_ignore_ascii_case(primary);
        right_primary
            .cmp(&left_primary)
            .then_with(|| kind_rank(&left.kind).cmp(&kind_rank(&right.kind)))
            .then_with(|| {
                left.volume
                    .to_ascii_uppercase()
                    .cmp(&right.volume.to_ascii_uppercase())
            })
    });
}

pub(super) struct DiskCollection {
    pub(super) disks: Vec<DiskSnapshot>,
    pub(super) status: &'static str,
    pub(super) error_code: Option<String>,
}

/// Consume the shared catalog, while preserving the resource snapshot's other measurements.
pub(super) fn collect(
    data_root: &Path,
    catalog: Result<crate::file_workspace::volume_catalog::VolumeCatalogResult, String>,
) -> DiskCollection {
    project(catalog, &primary_volume(data_root))
}

fn project(
    result: Result<crate::file_workspace::volume_catalog::VolumeCatalogResult, String>,
    primary: &str,
) -> DiskCollection {
    let catalog = match result {
        Ok(catalog) => catalog,
        Err(error) => {
            tracing::warn!(code = %error, "resource disk inventory unavailable");
            return DiskCollection {
                disks: Vec::new(),
                status: "unavailable",
                error_code: Some(error),
            };
        }
    };
    if catalog.partial {
        tracing::warn!(code = ?catalog.error_code, "resource disk inventory partial");
    }
    let mut disks: Vec<DiskSnapshot> = catalog
        .items
        .into_iter()
        .filter_map(|volume| {
            let letter = volume
                .drive_letters
                .iter()
                .find(|letter| letter.eq_ignore_ascii_case(primary))
                .cloned()
                .or_else(|| volume.drive_letters.first().cloned())?;
            if volume.drive_type == "optical" && volume.total_bytes.is_none() {
                return None;
            }
            Some(DiskSnapshot {
                volume: letter,
                kind: volume.drive_type.to_string(),
                total_bytes: volume.total_bytes,
                available_bytes: volume.available_bytes,
                stale: volume.stale,
            })
        })
        .collect();
    sort_volumes(&mut disks, primary);
    DiskCollection {
        disks,
        status: if catalog.partial { "partial" } else { "ready" },
        error_code: catalog.error_code,
    }
}

/// 本地固定/可移动盘的盘符列表（`["C:", "D:"]`）。光驱、网络盘、内存盘不参与。
/// 供回收站等「按卷处理」的功能复用，避免重复定义 GetDriveTypeW 的类型常量。
pub(crate) fn local_drive_roots() -> Vec<String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};

        let mask = unsafe { GetLogicalDrives() };
        drive_roots_from_mask(mask)
            .into_iter()
            .filter(|volume| {
                let root = format!("{volume}\\");
                let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
                matches!(
                    unsafe { GetDriveTypeW(wide.as_ptr()) },
                    DRIVE_FIXED | DRIVE_REMOVABLE
                )
            })
            .collect()
    }

    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn disk(volume: &str, kind: &str) -> DiskSnapshot {
        DiskSnapshot {
            volume: volume.into(),
            kind: kind.into(),
            total_bytes: Some(100),
            available_bytes: Some(50),
            stale: false,
        }
    }

    #[test]
    fn drive_mask_maps_to_uppercase_roots() {
        assert_eq!(drive_roots_from_mask(0b101), vec!["A:", "C:"]);
        assert_eq!(drive_roots_from_mask(1 << 3), vec!["D:"]);
        assert!(drive_roots_from_mask(0).is_empty());
    }

    #[test]
    fn sorting_prefers_primary_then_kind_then_letter() {
        let mut disks = vec![
            disk("E:", "remote"),
            disk("D:", "fixed"),
            disk("C:", "fixed"),
            disk("F:", "removable"),
        ];
        sort_volumes(&mut disks, "D:");
        assert_eq!(
            disks
                .iter()
                .map(|item| item.volume.as_str())
                .collect::<Vec<_>>(),
            vec!["D:", "C:", "F:", "E:"]
        );
    }

    #[test]
    fn failed_inventory_has_unavailable_status_not_successful_empty_rows() {
        use crate::file_workspace::volume_catalog::VolumeCatalogResult;
        let result = project(Err("FS_VOLUME_ENUMERATION_FAILED".to_string()), "C:");
        assert!(result.disks.is_empty());
        assert_eq!(result.status, "unavailable");
        assert_eq!(
            result.error_code.as_deref(),
            Some("FS_VOLUME_ENUMERATION_FAILED")
        );
        let genuinely_empty = project(
            Ok(VolumeCatalogResult {
                items: vec![],
                partial: false,
                error_code: None,
                captured_at: 1,
            }),
            "C:",
        );
        assert!(genuinely_empty.disks.is_empty());
        assert_eq!(genuinely_empty.status, "ready");
        assert!(genuinely_empty.error_code.is_none());
    }

    #[test]
    fn partial_inventory_keeps_capacity_and_stale_on_visible_drives() {
        use crate::file_workspace::volume_catalog::{
            VolumeCapabilities, VolumeCatalogResult, VolumeSnapshot,
        };
        let result = project(
            Ok(VolumeCatalogResult {
                items: vec![VolumeSnapshot {
                    id: "guid".into(),
                    identity_kind: "volume_guid",
                    label: None,
                    file_system: None,
                    drive_type: "fixed",
                    status: "unknown",
                    drive_letters: vec!["C:".into()],
                    mount_paths: vec!["C:\\".into()],
                    mount_paths_error_code: None,
                    total_bytes: Some(100),
                    available_bytes: Some(42),
                    capabilities: VolumeCapabilities {
                        can_read: None,
                        can_write: None,
                        can_eject: None,
                        is_removable: false,
                        is_remote: false,
                    },
                    captured_at: 8,
                    stale: true,
                    error_code: Some("FS_VOLUME_TIMEOUT".into()),
                }],
                partial: true,
                error_code: Some("FS_VOLUME_PROBE_PARTIAL".into()),
                captured_at: 10,
            }),
            "C:",
        );
        assert_eq!(result.status, "partial");
        assert_eq!(
            result.error_code.as_deref(),
            Some("FS_VOLUME_PROBE_PARTIAL")
        );
        assert!(result.disks[0].stale);
        assert_eq!(result.disks[0].total_bytes, Some(100));
        assert_eq!(result.disks[0].available_bytes, Some(42));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn live_collect_uses_drive_letters_and_never_fakes_zero_capacity() {
        let root = std::env::temp_dir();
        let catalog = crate::file_workspace::volume_catalog::catalog(false).await;
        let disks = collect(&root, catalog).disks;
        assert!(!disks.is_empty(), "至少应读到数据目录所在卷");
        for item in &disks {
            assert_eq!(item.volume.len(), 2, "卷名应为盘符: {}", item.volume);
            assert!(item.volume.ends_with(':'));
            assert!(
                matches!(
                    item.kind.as_str(),
                    "fixed" | "removable" | "remote" | "ramdisk" | "optical" | "unknown"
                ),
                "未知卷类型 {}",
                item.kind
            );
            if let Some(total) = item.total_bytes {
                assert!(total > 0, "容量不可读时必须是 None，不能伪造 0");
            }
        }
        let primary = primary_volume(&root);
        assert!(
            disks
                .iter()
                .any(|item| item.volume.eq_ignore_ascii_case(&primary)),
            "主数据卷 {} 应在列表中",
            primary
        );
    }
}
