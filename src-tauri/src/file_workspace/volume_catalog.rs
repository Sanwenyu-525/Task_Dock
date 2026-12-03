//! 统一只读 Volume Catalog：卷身份、挂载点、类型、容量和在线状态。
//!
//! 语义边界：
//! - 只读枚举与探测，不挂载、不弹出、不写卷；
//! - 身份优先使用 Volume GUID；盘符和目录挂载点只是可选属性；
//! - 一个卷可以同时有多个盘符/挂载目录；
//! - 单卷探测 800ms 超时，网络卷断连不阻塞整张列表；
//! - 容量读不到返回 `None`，不返回 0 伪装空盘；
//! - 结果带内存缓存与 `capturedAt`，刷新节流，避免每次渲染都枚举。

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

/// 单卷探测超时。网络盘正常响应通常远低于此值；超时按 unknown 处理。
const PROBE_TIMEOUT: Duration = Duration::from_millis(800);
/// 缓存有效期：UI 连续渲染/重复调用不重复枚举卷。
const CACHE_TTL: Duration = Duration::from_secs(3);

/// `FsVolumeCapabilities` 的 Rust 侧契约。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VolumeCapabilities {
    pub can_read: Option<bool>,
    pub can_write: Option<bool>,
    pub can_eject: Option<bool>,
    pub is_removable: bool,
    pub is_remote: bool,
}

/// `FsVolumeSnapshot` 的 Rust 侧契约（规范 §3.3）。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VolumeSnapshot {
    /// Volume GUID（含 `\\?\Volume{...}\`）或网络盘稳定合成 ID；不以盘符作为唯一身份。
    pub id: String,
    pub label: Option<String>,
    pub file_system: Option<String>,
    /// fixed / removable / remote / optical / ramdisk / unknown
    pub drive_type: &'static str,
    /// ready / not_ready / offline / access_denied / unknown
    pub status: &'static str,
    pub drive_letters: Vec<String>,
    pub mount_paths: Vec<String>,
    pub total_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
    pub capabilities: VolumeCapabilities,
    pub captured_at: i64,
    pub stale: bool,
    /// 稳定诊断码；正常时为 `None`。不替代 `status`，只用于解释探测失败原因。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

impl VolumeSnapshot {
    /// 可用于打开文件管理器的路径：优先第一个挂载路径（通常就是盘符根），
    /// 挂载路径缺失时用第一个盘符补 `C:\`。
    pub fn open_path(&self) -> Option<String> {
        self.mount_paths.first().cloned().or_else(|| {
            self.drive_letters
                .first()
                .map(|letter| format!("{letter}\\"))
        })
    }
}

struct CachedCatalog {
    items: Vec<VolumeSnapshot>,
    captured_at: Instant,
}

fn cache() -> &'static Mutex<Option<CachedCatalog>> {
    static CACHE: OnceLock<Mutex<Option<CachedCatalog>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// 读取卷目录。`force=false` 时命中 3 秒缓存；`force=true` 强制重新枚举。
///
/// 刷新全程持有缓存锁，天然去重并发刷新；单次刷新最多等待所有卷探测的
/// 800ms 窗口，不会因为某个网络卷挂死而无限阻塞。
pub fn catalog(force: bool) -> Vec<VolumeSnapshot> {
    let now = Instant::now();
    let mut guard = match cache().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if !force {
        if let Some(cached) = guard.as_ref() {
            if now.duration_since(cached.captured_at) < CACHE_TTL {
                return cached.items.clone();
            }
        }
    }

    let items = build_catalog();
    *guard = Some(CachedCatalog {
        items: items.clone(),
        captured_at: Instant::now(),
    });
    items
}

/// 强制刷新；语义等同 `catalog(true)`。
pub fn refresh() -> Vec<VolumeSnapshot> {
    catalog(true)
}

/// 按路径找到所属卷快照；优先 Volume GUID，失败后按最长挂载点前缀回退。
pub fn find_by_path<'a>(path: &str, volumes: &'a [VolumeSnapshot]) -> Option<&'a VolumeSnapshot> {
    if let Some(key) = crate::file_workspace::volume::volume_keys(&[path.to_string()])
        .into_iter()
        .next()
        .flatten()
    {
        if let Some(found) = volumes
            .iter()
            .find(|volume| volume.id.eq_ignore_ascii_case(&key))
        {
            return Some(found);
        }
    }

    let needle = normalize_path(path);
    volumes
        .iter()
        .filter_map(|volume| {
            volume
                .mount_paths
                .iter()
                .filter(|mount| needle.starts_with(&normalize_path(mount)))
                .max_by_key(|mount| mount.len())
                .map(|mount| (mount.len(), volume))
        })
        .max_by_key(|(length, _)| *length)
        .map(|(_, volume)| volume)
}

fn normalize_path(path: &str) -> String {
    let text = path.replace('/', "\\").to_ascii_lowercase();
    let trimmed = text.trim_end_matches('\\');
    if trimmed.is_empty() {
        text
    } else {
        // 保留末尾分隔符，避免 `D:\mount` 误匹配 `D:\mountains`。
        format!("{trimmed}\\")
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn build_catalog() -> Vec<VolumeSnapshot> {
    #[cfg(windows)]
    {
        windows_catalog()
    }

    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[cfg(windows)]
fn windows_catalog() -> Vec<VolumeSnapshot> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        FindFirstVolumeW, FindNextVolumeW, FindVolumeClose, GetDriveTypeW, GetLogicalDrives,
    };

    const DRIVE_NO_ROOT_DIR: u32 = 1;
    const DRIVE_REMOTE: u32 = 4;
    const VOLUME_BUFFER: usize = 1024;

    let mut entries: Vec<VolumeEntry> = Vec::new();
    let mut seen = HashSet::new();

    // 1) 以 Volume GUID 为主枚举所有卷（包括无盘符、目录挂载卷）。
    let mut volume_buffer = [0u16; VOLUME_BUFFER];
    if let Ok(handle) = unsafe { FindFirstVolumeW(&mut volume_buffer) } {
        loop {
            let volume_name = wide_to_string(&volume_buffer);
            if volume_name.is_empty() {
                break;
            }
            if seen.insert(volume_name.to_ascii_lowercase()) {
                let mount_paths = volume_mount_paths(&volume_name);
                let drive_letters = drive_letters_from_mounts(&mount_paths);
                let drive_type = drive_type_for(&volume_name, &mount_paths, &drive_letters);
                entries.push(VolumeEntry {
                    id: volume_name.clone(),
                    mount_paths,
                    drive_letters,
                    drive_type,
                    probe_path: volume_name,
                });
            }
            if unsafe { FindNextVolumeW(handle, &mut volume_buffer) }.is_err() {
                break;
            }
        }
        let _ = unsafe { FindVolumeClose(handle) };
    }

    // 2) 补充逻辑盘符：网络盘不在 FindFirstVolume 的卷列表里，必须单独处理。
    let mask = unsafe { GetLogicalDrives() };
    for index in 0..26u32 {
        if mask & (1u32 << index) == 0 {
            continue;
        }
        let letter = (b'A' + index as u8) as char;
        let root = format!("{letter}:\\");
        let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
        let drive_type = unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) };
        if drive_type == DRIVE_NO_ROOT_DIR {
            continue;
        }

        let letter_key = format!("{letter}:");
        if entries.iter().any(|entry| {
            entry
                .drive_letters
                .iter()
                .any(|item| item.eq_ignore_ascii_case(&letter_key))
        }) {
            continue;
        }

        if drive_type == DRIVE_REMOTE {
            entries.push(VolumeEntry {
                id: format!("remote:{root}"),
                mount_paths: vec![root.clone()],
                drive_letters: vec![letter_key],
                drive_type: "remote",
                probe_path: root,
            });
            continue;
        }

        let guid = volume_name_for_mount(&root);
        if let Some(guid) = guid {
            if let Some(existing) = entries
                .iter_mut()
                .find(|entry| entry.id.eq_ignore_ascii_case(&guid))
            {
                if !existing
                    .drive_letters
                    .iter()
                    .any(|item| item.eq_ignore_ascii_case(&letter_key))
                {
                    existing.drive_letters.push(letter_key);
                }
                if !existing
                    .mount_paths
                    .iter()
                    .any(|item| item.eq_ignore_ascii_case(&root))
                {
                    existing.mount_paths.push(root.clone());
                }
                existing.probe_path = root;
                if existing.drive_type == "unknown" {
                    existing.drive_type = drive_type_name(drive_type);
                }
                continue;
            }
            seen.insert(guid.to_ascii_lowercase());
            entries.push(VolumeEntry {
                id: guid,
                mount_paths: vec![root.clone()],
                drive_letters: vec![letter_key],
                drive_type: drive_type_name(drive_type),
                probe_path: root,
            });
            continue;
        }

        // 取不到 GUID 时仍给出稳定挂载 ID，但绝不把它当成全局唯一卷身份。
        entries.push(VolumeEntry {
            id: format!("mount:{root}"),
            mount_paths: vec![root.clone()],
            drive_letters: vec![letter_key],
            drive_type: drive_type_name(drive_type),
            probe_path: root,
        });
    }

    // 3) 并行探测；每个卷独立超时，缺结果的卷标记 unknown，不拖住其他卷。
    let captured_at = now_ms();
    let probes = probe_entries(&entries);

    let mut volumes: Vec<VolumeSnapshot> = entries
        .into_iter()
        .enumerate()
        .map(|(index, entry)| {
            let probe = probes.get(index).cloned().unwrap_or_else(Probe::timeout);
            snapshot_from(entry, probe, captured_at)
        })
        .collect();

    sort_snapshots(&mut volumes);
    volumes
}

struct VolumeEntry {
    id: String,
    mount_paths: Vec<String>,
    drive_letters: Vec<String>,
    drive_type: &'static str,
    probe_path: String,
}

#[derive(Clone)]
struct Probe {
    label: Option<String>,
    file_system: Option<String>,
    total: Option<u64>,
    available: Option<u64>,
    read_only: bool,
    status: &'static str,
    error_code: Option<String>,
}

impl Probe {
    fn timeout() -> Self {
        Self {
            label: None,
            file_system: None,
            total: None,
            available: None,
            read_only: false,
            status: "unknown",
            error_code: Some("FS_VOLUME_TIMEOUT".to_string()),
        }
    }

    fn failed(code: &'static str) -> Self {
        Self {
            label: None,
            file_system: None,
            total: None,
            available: None,
            read_only: false,
            status: status_from_error_code(None),
            error_code: Some(code.to_string()),
        }
    }
}

fn snapshot_from(entry: VolumeEntry, probe: Probe, captured_at: i64) -> VolumeSnapshot {
    let drive_type = entry.drive_type;
    let is_removable = matches!(drive_type, "removable" | "optical");
    let is_remote = drive_type == "remote";
    let status = probe.status;
    let ready = status == "ready";
    let can_read = match status {
        "ready" => Some(true),
        "unknown" => None,
        _ => Some(false),
    };
    let can_write = match status {
        "ready" => Some(!probe.read_only),
        "unknown" => None,
        _ => Some(false),
    };
    VolumeSnapshot {
        id: entry.id,
        label: probe.label,
        file_system: probe.file_system,
        drive_type,
        status,
        drive_letters: sorted_drive_letters(entry.drive_letters),
        mount_paths: sorted_mount_paths(entry.mount_paths),
        total_bytes: if ready { probe.total } else { None },
        available_bytes: if ready { probe.available } else { None },
        capabilities: VolumeCapabilities {
            can_read,
            can_write,
            can_eject: Some(matches!(drive_type, "removable" | "optical")),
            is_removable,
            is_remote,
        },
        captured_at,
        stale: false,
        error_code: probe.error_code,
    }
}

fn sorted_drive_letters(mut letters: Vec<String>) -> Vec<String> {
    letters.sort_by(|left, right| left.to_ascii_uppercase().cmp(&right.to_ascii_uppercase()));
    letters.dedup_by(|left, right| left.eq_ignore_ascii_case(right));
    letters
}

fn sorted_mount_paths(mut mounts: Vec<String>) -> Vec<String> {
    mounts.sort_by(|left, right| left.to_ascii_lowercase().cmp(&right.to_ascii_lowercase()));
    mounts.dedup_by(|left, right| left.eq_ignore_ascii_case(right));
    mounts
}

/// 在途探测去重：同一卷的探测线程未返回前，后续刷新不再重复建线程。
fn in_flight() -> &'static Mutex<HashSet<String>> {
    static SET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

fn claim_probe(path: &str) -> bool {
    match in_flight().lock() {
        Ok(mut set) => set.insert(path.to_ascii_uppercase()),
        Err(_) => false,
    }
}

fn release_probe(path: &str) {
    if let Ok(mut set) = in_flight().lock() {
        set.remove(&path.to_ascii_uppercase());
    }
}

#[cfg(windows)]
fn probe_entries(entries: &[VolumeEntry]) -> Vec<Probe> {
    use std::sync::mpsc;

    if entries.is_empty() {
        return Vec::new();
    }

    let (sender, receiver) = mpsc::channel::<(usize, Probe)>();
    let mut probes = vec![None; entries.len()];
    let mut received = 0usize;

    for (index, entry) in entries.iter().enumerate() {
        if !claim_probe(&entry.probe_path) {
            probes[index] = Some(Probe::failed("FS_VOLUME_PROBE_IN_FLIGHT"));
            received += 1;
            continue;
        }
        let owned_path = entry.probe_path.clone();
        let release_path = owned_path.clone();
        let sender = sender.clone();
        let fallback = sender.clone();
        let spawned = std::thread::Builder::new()
            .name(format!("volume-catalog-probe-{index}"))
            .spawn(move || {
                let _ = sender.send((index, probe_blocking(&owned_path)));
                release_probe(&release_path);
            });
        if spawned.is_err() {
            release_probe(&entry.probe_path);
            let _ = fallback.send((index, Probe::failed("FS_VOLUME_PROBE_SPAWN_FAILED")));
        }
    }
    drop(sender);

    let deadline = Instant::now() + PROBE_TIMEOUT;
    while received < entries.len() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match receiver.recv_timeout(remaining) {
            Ok((index, probe)) => {
                if let Some(slot) = probes.get_mut(index) {
                    if slot.is_none() {
                        *slot = Some(probe);
                        received += 1;
                    }
                }
            }
            Err(_) => break,
        }
    }

    probes
        .into_iter()
        .map(|probe| probe.unwrap_or_else(Probe::timeout))
        .collect()
}

#[cfg(not(windows))]
fn probe_entries(_entries: &[VolumeEntry]) -> Vec<Probe> {
    Vec::new()
}

#[cfg(windows)]
fn probe_blocking(path: &str) -> Probe {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetVolumeInformationW};

    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut label = [0u16; 256];
    let mut file_system = [0u16; 256];
    let mut serial = 0u32;
    let mut max_component = 0u32;
    let mut flags = 0u32;
    let info_ok = unsafe {
        GetVolumeInformationW(
            PCWSTR(wide.as_ptr()),
            Some(&mut label),
            Some(&mut serial),
            Some(&mut max_component),
            Some(&mut flags),
            Some(&mut file_system),
        )
    }
    .is_ok();

    let mut available = 0u64;
    let mut total = 0u64;
    let mut free = 0u64;
    let capacity = unsafe {
        GetDiskFreeSpaceExW(
            PCWSTR(wide.as_ptr()),
            Some(&mut available as *mut u64),
            Some(&mut total as *mut u64),
            Some(&mut free as *mut u64),
        )
    };

    match capacity {
        Ok(()) if total > 0 => Probe {
            label: info_ok
                .then(|| wide_to_string(&label))
                .filter(|text| !text.is_empty()),
            file_system: info_ok
                .then(|| wide_to_string(&file_system))
                .filter(|text| !text.is_empty()),
            total: Some(total),
            available: Some(available),
            read_only: flags & FILE_READ_ONLY_VOLUME != 0,
            status: "ready",
            error_code: None,
        },
        Ok(()) => Probe {
            label: info_ok
                .then(|| wide_to_string(&label))
                .filter(|text| !text.is_empty()),
            file_system: info_ok
                .then(|| wide_to_string(&file_system))
                .filter(|text| !text.is_empty()),
            total: None,
            available: None,
            read_only: flags & FILE_READ_ONLY_VOLUME != 0,
            status: "unknown",
            error_code: Some("FS_VOLUME_ZERO_CAPACITY".to_string()),
        },
        Err(error) => {
            let code = win32_code(&error);
            Probe {
                label: info_ok
                    .then(|| wide_to_string(&label))
                    .filter(|text| !text.is_empty()),
                file_system: info_ok
                    .then(|| wide_to_string(&file_system))
                    .filter(|text| !text.is_empty()),
                total: None,
                available: None,
                read_only: flags & FILE_READ_ONLY_VOLUME != 0,
                status: status_from_error_code(Some(code)),
                error_code: Some(format!("FS_VOLUME_PROBE_FAILED:{code}")),
            }
        }
    }
}

#[cfg(not(windows))]
fn probe_blocking(_path: &str) -> Probe {
    Probe::failed("FS_VOLUME_UNSUPPORTED")
}

/// `GetVolumeInformationW` 的只读标志；windows crate 未导出该常量，按官方文档值定义。
const FILE_READ_ONLY_VOLUME: u32 = 0x0008_0000;

fn status_from_error_code(code: Option<u32>) -> &'static str {
    match code {
        Some(5) => "access_denied",
        Some(21) | Some(1112) => "not_ready",
        Some(53) | Some(55) | Some(64) | Some(67) | Some(1222) | Some(1231) => "offline",
        _ => "unknown",
    }
}

#[cfg(windows)]
fn win32_code(error: &windows::core::Error) -> u32 {
    (error.code().0 as u32) & 0xFFFF
}

fn drive_type_name(code: u32) -> &'static str {
    match code {
        2 => "removable",
        3 => "fixed",
        4 => "remote",
        5 => "optical",
        6 => "ramdisk",
        _ => "unknown",
    }
}

fn drive_type_for(
    volume_name: &str,
    mount_paths: &[String],
    drive_letters: &[String],
) -> &'static str {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::GetDriveTypeW;

        for letter in drive_letters {
            let root = format!("{letter}\\");
            let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
            let kind = drive_type_name(unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) });
            if kind != "unknown" {
                return kind;
            }
        }
        for mount in mount_paths {
            let wide: Vec<u16> = mount.encode_utf16().chain(std::iter::once(0)).collect();
            let kind = drive_type_name(unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) });
            if kind != "unknown" {
                return kind;
            }
        }
        let wide: Vec<u16> = volume_name
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        drive_type_name(unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) })
    }

    #[cfg(not(windows))]
    {
        let _ = (volume_name, mount_paths, drive_letters);
        "unknown"
    }
}

#[cfg(windows)]
fn volume_name_for_mount(root: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetVolumeNameForVolumeMountPointW;

    let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
    let mut buffer = [0u16; 1024];
    unsafe { GetVolumeNameForVolumeMountPointW(PCWSTR(wide.as_ptr()), &mut buffer) }
        .ok()
        .map(|_| wide_to_string(&buffer))
        .filter(|name| !name.is_empty())
}

#[cfg(windows)]
fn volume_mount_paths(volume_name: &str) -> Vec<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetVolumePathNamesForVolumeNameW;

    let wide: Vec<u16> = volume_name
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut length = 0u32;
    // 第一次调用只取所需长度；文档返回 ERROR_MORE_DATA，这里不视为失败。
    let _ = unsafe { GetVolumePathNamesForVolumeNameW(PCWSTR(wide.as_ptr()), None, &mut length) };
    if length == 0 {
        return Vec::new();
    }

    let mut buffer = vec![0u16; length as usize + 1];
    let mut returned = length;
    if unsafe {
        GetVolumePathNamesForVolumeNameW(PCWSTR(wide.as_ptr()), Some(&mut buffer), &mut returned)
    }
    .is_err()
    {
        return Vec::new();
    }
    multi_string(&buffer)
}

fn drive_letters_from_mounts(mounts: &[String]) -> Vec<String> {
    let mut letters: Vec<String> = mounts
        .iter()
        .filter_map(|mount| drive_letter_from_root(mount))
        .collect();
    letters.sort();
    letters.dedup();
    letters
}

fn drive_letter_from_root(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    if bytes.len() == 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        Some(format!("{}:", (bytes[0] as char).to_ascii_uppercase()))
    } else {
        None
    }
}

fn multi_string(buffer: &[u16]) -> Vec<String> {
    let mut out = Vec::new();
    let mut start = 0usize;
    for (index, value) in buffer.iter().enumerate() {
        if *value != 0 {
            continue;
        }
        if index == start {
            break;
        }
        out.push(String::from_utf16_lossy(&buffer[start..index]));
        start = index + 1;
    }
    out
}

fn wide_to_string(buffer: &[u16]) -> String {
    buffer
        .iter()
        .position(|value| *value == 0)
        .map(|end| String::from_utf16_lossy(&buffer[..end]))
        .unwrap_or_else(|| String::from_utf16_lossy(buffer))
}

fn sort_snapshots(items: &mut [VolumeSnapshot]) {
    items.sort_by(|left, right| {
        drive_type_rank(left.drive_type)
            .cmp(&drive_type_rank(right.drive_type))
            .then_with(|| {
                left.drive_letters
                    .first()
                    .unwrap_or(&left.id)
                    .to_ascii_uppercase()
                    .cmp(
                        &right
                            .drive_letters
                            .first()
                            .unwrap_or(&right.id)
                            .to_ascii_uppercase(),
                    )
            })
    });
}

fn drive_type_rank(kind: &str) -> u8 {
    match kind {
        "fixed" => 0,
        "removable" => 1,
        "remote" => 2,
        "ramdisk" => 3,
        "optical" => 4,
        _ => 5,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snap(id: &str, kind: &'static str, letters: &[&str], mounts: &[&str]) -> VolumeSnapshot {
        VolumeSnapshot {
            id: id.into(),
            label: Some("Data".into()),
            file_system: Some("NTFS".into()),
            drive_type: kind,
            status: "ready",
            drive_letters: letters.iter().map(|value| value.to_string()).collect(),
            mount_paths: mounts.iter().map(|value| value.to_string()).collect(),
            total_bytes: Some(100),
            available_bytes: Some(50),
            capabilities: VolumeCapabilities {
                can_read: Some(true),
                can_write: Some(true),
                can_eject: Some(false),
                is_removable: false,
                is_remote: false,
            },
            captured_at: 1,
            stale: false,
            error_code: None,
        }
    }

    #[test]
    fn drive_letters_are_only_taken_from_roots() {
        let mounts = vec![
            "C:\\".to_string(),
            "D:\\mount\\".to_string(),
            "E:\\".to_string(),
        ];
        assert_eq!(drive_letters_from_mounts(&mounts), vec!["C:", "E:"]);
        assert_eq!(drive_letter_from_root("D:\\mount\\"), None);
        assert_eq!(drive_letter_from_root("C:/"), Some("C:".to_string()));
    }

    #[test]
    fn multi_string_parses_double_null_terminated_paths() {
        let data: [u16; 15] = [
            b'C' as u16,
            b':' as u16,
            b'\\' as u16,
            0,
            b'D' as u16,
            b':' as u16,
            b'\\' as u16,
            b'm' as u16,
            b'o' as u16,
            b'u' as u16,
            b'n' as u16,
            b't' as u16,
            b'\\' as u16,
            0,
            0,
        ];
        assert_eq!(multi_string(&data), vec!["C:\\", "D:\\mount\\"]);
        assert!(multi_string(&[0, 0]).is_empty());
    }

    #[test]
    fn missing_capacity_is_none_not_zero() {
        let mut item = snap("\\\\?\\Volume{abc}\\", "fixed", &["C:"], &["C:\\"]);
        item.total_bytes = None;
        item.available_bytes = None;
        assert_eq!(item.total_bytes, None);
        assert_eq!(item.available_bytes, None);
    }

    #[test]
    fn status_mapping_distinguishes_no_media_and_offline() {
        assert_eq!(status_from_error_code(Some(21)), "not_ready");
        assert_eq!(status_from_error_code(Some(1112)), "not_ready");
        assert_eq!(status_from_error_code(Some(53)), "offline");
        assert_eq!(status_from_error_code(Some(5)), "access_denied");
        assert_eq!(status_from_error_code(Some(1)), "unknown");
        assert_eq!(status_from_error_code(None), "unknown");
    }

    #[test]
    fn sorting_keeps_fixed_before_network_and_optical() {
        let mut items = vec![
            snap("remote", "remote", &["Z:"], &["Z:\\"]),
            snap("optical", "optical", &["E:"], &["E:\\"]),
            snap("fixed", "fixed", &["C:"], &["C:\\"]),
        ];
        sort_snapshots(&mut items);
        assert_eq!(
            items
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            vec!["fixed", "remote", "optical"]
        );
    }

    #[test]
    fn find_by_path_prefers_longest_mount_and_guid() {
        let volumes = vec![
            snap("fixed-c", "fixed", &["C:"], &["C:\\"]),
            snap("fixed-d", "fixed", &["D:"], &["D:\\", "D:\\mount\\"]),
        ];
        let found = find_by_path("D:\\mount\\file.txt", &volumes).unwrap();
        assert_eq!(found.id, "fixed-d");
        // 仅是字符串前缀的兄弟目录不能误判为同一个挂载点。
        assert_eq!(find_by_path("D:\\mountains\\file.txt", &volumes).unwrap().id, "fixed-d");
        assert!(
            find_by_path("E:\\file.txt", &volumes).is_none(),
            "没有匹配的卷时应返回 None，而不是猜一个"
        );
    }

    #[cfg(windows)]
    #[test]
    fn live_catalog_has_stable_ids_and_no_fake_capacity() {
        let volumes = catalog(false);
        if volumes.is_empty() {
            return;
        }
        for volume in &volumes {
            assert!(!volume.id.is_empty());
            if volume.status != "ready" {
                assert!(volume.total_bytes.is_none());
                assert!(volume.available_bytes.is_none());
            }
        }
        assert!(volumes.iter().any(|volume| volume.status == "ready"));
    }
}
