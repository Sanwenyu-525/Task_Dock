//! 桌面舱系统状态：CPU 占用 + 物理内存 / 系统盘占用的轻量采样。
//!
//! 只在舱打开时由前端按 ≥2 秒间隔调用；首次 CPU 采样没有前值返回 `None`。
//! 不写系统设置、不轮询；蓝牙 / WLAN 等较重枚举不在本模块范围内。

use std::sync::Mutex;

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
pub struct CabinMetrics {
    pub cpu_percent: Option<u8>,
    pub memory_percent: u8,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
    pub disk_percent: Option<u8>,
    pub disk_label: Option<String>,
    pub disk_used_bytes: u64,
    pub disk_total_bytes: u64,
}

/// 从累计空闲/内核/用户时间计算 CPU 占用（0–100）。内核时间包含空闲时间。
pub fn cpu_percent_from_times(previous: (u64, u64, u64), current: (u64, u64, u64)) -> Option<u8> {
    let idle = current.0.checked_sub(previous.0)?;
    let kernel = current.1.checked_sub(previous.1)?;
    let user = current.2.checked_sub(previous.2)?;
    let total = kernel.saturating_add(user);
    if total == 0 {
        return None;
    }
    let busy = total.saturating_sub(idle);
    Some(
        ((busy as f64) * 100.0 / (total as f64))
            .round()
            .clamp(0.0, 100.0) as u8,
    )
}

/// 纯函数：占用百分比（总量为 0 时返回 None）。
pub fn usage_percent(used: u64, total: u64) -> Option<u8> {
    if total == 0 {
        return None;
    }
    Some(
        ((used as f64) * 100.0 / (total as f64))
            .round()
            .clamp(0.0, 100.0) as u8,
    )
}

#[cfg(windows)]
fn sample_cpu_times() -> Option<(u64, u64, u64)> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::GetSystemTimes;

    fn to_u64(time: &FILETIME) -> u64 {
        ((time.dwHighDateTime as u64) << 32) | time.dwLowDateTime as u64
    }

    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
    (ok != 0).then(|| (to_u64(&idle), to_u64(&kernel), to_u64(&user)))
}

#[cfg(not(windows))]
fn sample_cpu_times() -> Option<(u64, u64, u64)> {
    None
}

static LAST_CPU: Mutex<Option<(u64, u64, u64)>> = Mutex::new(None);

fn cpu_percent() -> Option<u8> {
    let current = sample_cpu_times()?;
    let mut guard = LAST_CPU.lock().ok()?;
    let result = guard.and_then(|previous| cpu_percent_from_times(previous, current));
    *guard = Some(current);
    result
}

#[cfg(windows)]
fn memory_and_disk() -> (u64, u64, Option<(String, u64, u64)>) {
    use std::mem::size_of;
    use windows_sys::Win32::Storage::FileSystem::{
        GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDriveStringsW,
    };
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let (mut mem_total, mut mem_used) = (0u64, 0u64);
    unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) != 0 {
            mem_total = status.ullTotalPhys;
            mem_used = status.ullTotalPhys.saturating_sub(status.ullAvailPhys);
        }
    }

    let mut disk: Option<(String, u64, u64)> = None;
    let mut buffer = [0u16; 512];
    let len = unsafe { GetLogicalDriveStringsW(buffer.len() as u32, buffer.as_mut_ptr()) } as usize;
    let mut cursor = 0usize;
    while cursor < len && cursor < buffer.len() {
        let start = cursor;
        while cursor < buffer.len() && buffer[cursor] != 0 {
            cursor += 1;
        }
        if cursor == start {
            break;
        }
        let root = &buffer[start..cursor];
        let mut terminated = root.to_vec();
        terminated.push(0);
        let fixed = unsafe { GetDriveTypeW(terminated.as_ptr()) } == 3; // DRIVE_FIXED
        if fixed {
            let mut free_to_caller = 0u64;
            let mut total = 0u64;
            let mut total_free = 0u64;
            let ok = unsafe {
                GetDiskFreeSpaceExW(
                    terminated.as_ptr(),
                    &mut free_to_caller,
                    &mut total,
                    &mut total_free,
                )
            };
            if ok != 0 && total > 0 {
                let letter = char::from_u32(root[0] as u32)
                    .map(|ch| format!("{}:", ch.to_ascii_uppercase()))
                    .unwrap_or_else(|| "C:".into());
                let candidate = (letter, total.saturating_sub(total_free), total);
                let prefer_c = candidate.0.eq_ignore_ascii_case("C:");
                let replace = match &disk {
                    None => true,
                    Some((current, _, _)) => prefer_c && !current.eq_ignore_ascii_case("C:"),
                };
                if replace {
                    disk = Some(candidate);
                }
            }
        }
        cursor += 1; // 跳过终止 NUL
    }
    (mem_used, mem_total, disk)
}

#[cfg(not(windows))]
fn memory_and_disk() -> (u64, u64, Option<(String, u64, u64)>) {
    (0, 0, None)
}

pub fn collect() -> CabinMetrics {
    let (memory_used_bytes, memory_total_bytes, disk) = memory_and_disk();
    let disk_percent = disk
        .as_ref()
        .and_then(|(_, used, total)| usage_percent(*used, *total));
    CabinMetrics {
        cpu_percent: cpu_percent(),
        memory_percent: usage_percent(memory_used_bytes, memory_total_bytes).unwrap_or(0),
        memory_used_bytes,
        memory_total_bytes,
        disk_percent,
        disk_label: disk.as_ref().map(|(label, _, _)| label.clone()),
        disk_used_bytes: disk.as_ref().map(|(_, used, _)| *used).unwrap_or(0),
        disk_total_bytes: disk.as_ref().map(|(_, _, total)| *total).unwrap_or(0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_percent_uses_busy_share_of_total() {
        // 前值后经过 100 idle + (100 kernel 含 80 idle + 20 busy) + 80 user = 200 total，100 busy。
        let previous = (1_000, 2_000, 500);
        let current = (1_100, 2_120, 580);
        assert_eq!(cpu_percent_from_times(previous, current), Some(50));
    }

    #[test]
    fn cpu_percent_handles_idle_and_invalid_samples() {
        assert_eq!(cpu_percent_from_times((0, 0, 0), (200, 100, 100)), Some(0));
        assert_eq!(cpu_percent_from_times((0, 0, 0), (0, 200, 0)), Some(100));
        assert_eq!(cpu_percent_from_times((0, 0, 0), (0, 0, 0)), None);
        assert_eq!(cpu_percent_from_times((10, 10, 10), (9, 20, 20)), None);
    }

    #[test]
    fn usage_percent_rounds_and_guards_zero() {
        assert_eq!(usage_percent(25, 100), Some(25));
        assert_eq!(usage_percent(1, 3), Some(33));
        assert_eq!(usage_percent(5, 0), None);
        assert_eq!(usage_percent(120, 100), Some(100));
    }
}
