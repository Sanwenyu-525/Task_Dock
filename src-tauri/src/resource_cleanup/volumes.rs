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

/// 采集所有卷。非 Windows 返回空列表（界面显示「暂无可读取的卷」）。
pub(super) fn collect(data_root: &Path) -> Vec<DiskSnapshot> {
    #[cfg(windows)]
    {
        let primary = primary_volume(data_root);
        let catalog = crate::file_workspace::volume_catalog::catalog(false);
        let mut volumes: Vec<DiskSnapshot> = catalog
            .into_iter()
            .filter_map(|volume| {
                // 资源清理/回收站只按盘符工作：无盘符挂载卷不参与删除范围。
                // 一个卷有多个盘符时优先选数据目录所在盘符，保证主卷排序可命中。
                let letter = volume
                    .drive_letters
                    .iter()
                    .find(|item| item.eq_ignore_ascii_case(&primary))
                    .cloned()
                    .or_else(|| volume.drive_letters.first().cloned())?;
                // 无媒体的光驱：只有确实读到容量才展示，避免常驻一个空条目。
                if volume.drive_type == "optical" && volume.total_bytes.is_none() {
                    return None;
                }
                Some(DiskSnapshot {
                    volume: letter,
                    kind: volume.drive_type.to_string(),
                    total_bytes: volume.total_bytes,
                    available_bytes: volume.available_bytes,
                })
            })
            .collect();
        sort_volumes(&mut volumes, &primary);
        volumes
    }

    #[cfg(not(windows))]
    {
        let _ = data_root;
        Vec::new()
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

    #[cfg(windows)]
    #[test]
    fn live_collect_uses_drive_letters_and_never_fakes_zero_capacity() {
        let root = std::env::temp_dir();
        let disks = collect(&root);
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
