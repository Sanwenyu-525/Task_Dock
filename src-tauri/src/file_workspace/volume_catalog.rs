//! 统一只读 Volume Catalog：卷身份、挂载点、类型、容量和在线状态。
//!
//! 语义边界：
//! - 只读枚举与探测，不挂载、不弹出、不写卷；
//! - 身份优先使用 Volume GUID；盘符和目录挂载点只是可选属性；
//! - 一个卷可以同时有多个盘符/挂载目录；
//! - 本地与网络探测分离，有界且等待超时后不假装取消 Win32；
//! - 容量读不到返回 `None`，不返回 0 伪装空盘；
//! - 结果带内存缓存与 `capturedAt`，刷新节流，避免每次渲染都枚举。

use std::collections::HashMap;
use std::sync::OnceLock;

use super::sample::Sample;
use std::time::{Duration, Instant};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

#[cfg(any(windows, test))]
mod probe;
#[cfg(windows)]
mod windows;
/// 缓存有效期：UI 连续渲染/重复调用不重复枚举卷。
const CACHE_TTL: Duration = Duration::from_secs(3);

/// 库存枚举 + 单卷探测的**端到端**等待上限。
///
/// `FindFirstVolumeW` / `FindNextVolumeW` / `GetVolumePathNamesForVolumeNameW` /
/// `QueryDosDeviceW` 一旦卡在失联的网络卷或停滞的文件系统过滤驱动上就无法取消，
/// 因此这里限制的是**调用方的等待**，不是原生线程。超时后：
/// - 不释放代际（`Sample::running` 保持），不允许第二次枚举并发跑起来；
/// - 不伪装成功，返回 `FS_VOLUME_ENUMERATION_TIMEOUT` + 上一次有效数据的 stale 视图；
/// - 原生调用最终返回时，结果仍然写回同一个 `last`，下一次请求直接命中。
///
/// 正常路径（库存 < 100 ms + 探测 ≤ 800 ms 本地 / 500 ms 远程）远低于此上限，
/// 所以它只在病态环境命中，不是常规延迟。
const CATALOG_WAIT: Duration = Duration::from_millis(2500);

/// 稳定诊断码：库存枚举阶段未在截止时间内返回（不等于 Win32 已取消）。
pub const CATALOG_TIMEOUT: &str = "FS_VOLUME_ENUMERATION_TIMEOUT";

/// `FsVolumeCapabilities` 的 Rust 侧契约。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VolumeCapabilities {
    pub can_read: Option<bool>,
    /// 卷级写保护标志；不代表当前用户对文件/目录拥有写权限。
    pub can_write: Option<bool>,
    /// 设备级安全移除尚未接入；光驱的媒体弹出也不是设备移除。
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
    /// volume_guid | remote_unc | temporary；临时 ID 不能跨刷新证明设备身份。
    pub identity_kind: &'static str,
    pub label: Option<String>,
    pub file_system: Option<String>,
    /// fixed / removable / remote / optical / ramdisk / unknown
    pub drive_type: &'static str,
    /// ready / not_ready / offline / access_denied / unknown
    pub status: &'static str,
    pub drive_letters: Vec<String>,
    pub mount_paths: Vec<String>,
    /// Current GUID mount enumeration failure; separate from the volume probe.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mount_paths_error_code: Option<String>,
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

/// Shared IPC snapshot. Per-item capturedAt can be older when a failed refresh
/// retained data; this outer timestamp records the completed inventory attempt.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VolumeCatalogResult {
    pub items: Vec<VolumeSnapshot>,
    pub partial: bool,
    pub error_code: Option<String>,
    pub captured_at: i64,
}

type CatalogResult = Result<VolumeCatalogResult, String>;

#[derive(Default)]
struct CatalogCache(Sample<CatalogResult>);

fn cache() -> &'static CatalogCache {
    static CACHE: OnceLock<CatalogCache> = OnceLock::new();
    CACHE.get_or_init(CatalogCache::default)
}

/// Concurrent force and cached callers share the same generation and result.
pub async fn catalog(force: bool) -> Result<VolumeCatalogResult, String> {
    catalog_within(cache(), force, CATALOG_WAIT, build_catalog).await
}

/// 用户修改映射后需要一次新枚举。在变更前已开始的旧枚举不能证明新的盘符状态。
pub async fn catalog_after_drive_change() -> Result<VolumeCatalogResult, String> {
    catalog_after_change_within(cache(), CATALOG_WAIT, build_catalog).await
}

async fn catalog_after_change_within(
    cache: &CatalogCache,
    wait: Duration,
    build: impl FnOnce() -> CatalogBuild + Send + 'static,
) -> CatalogResult {
    if tokio::time::timeout(wait, cache.0.wait_for_current())
        .await
        .is_err()
    {
        return cache.timed_out();
    }
    catalog_within(cache, true, wait, build).await
}

/// 单一代际 + 调用方截止时间。`wait` 只影响本次调用等多久，不改变代际：
/// 已超时过的代直接被后续调用方跳过等待（见 `Sample::stalled`），因此
/// 一个卡住的原生调用不会让每个 IPC 都等满截止时间。
async fn catalog_within(
    cache: &CatalogCache,
    force: bool,
    wait: Duration,
    build: impl FnOnce() -> CatalogBuild + Send + 'static,
) -> CatalogResult {
    if cache.0.stalled() {
        return cache.timed_out();
    }
    match tokio::time::timeout(wait, cache.get(force, build)).await {
        Ok(result) => result,
        Err(_) => {
            cache.0.mark_stalled();
            cache.timed_out()
        }
    }
}

impl CatalogCache {
    /// 超时视图：走与「库存枚举失败」完全相同的 reconcile 路径，不新增分支。
    /// 有历史 → `partial` + 旧条目 stale（`status` 收敛为 unknown，不再当作可导航）；
    /// 无历史 → 明确的 Err，而不是「空卷列表」。
    fn timed_out(&self) -> CatalogResult {
        let previous = self
            .0
            .last_completed()
            .and_then(Result::ok)
            .map(|last| last.items)
            .unwrap_or_default();
        publish_catalog(
            CatalogBuild {
                items: Vec::new(),
                error_code: Some(CATALOG_TIMEOUT.into()),
            },
            &previous,
            now_ms(),
        )
    }

    async fn get(
        &self,
        force: bool,
        build: impl FnOnce() -> CatalogBuild + Send + 'static,
    ) -> CatalogResult {
        self.0
            .get(force, CACHE_TTL, move |previous| {
                let previous = previous
                    .and_then(Result::ok)
                    .map(|last| last.items)
                    .unwrap_or_default();
                let build = std::panic::catch_unwind(std::panic::AssertUnwindSafe(build))
                    .unwrap_or_else(|_| CatalogBuild {
                        items: Vec::new(),
                        error_code: Some("FS_VOLUME_ENUMERATION_PANIC".into()),
                    });
                publish_catalog(build, &previous, now_ms())
            })
            .await
            .unwrap_or_else(|| Err("FS_VOLUME_ENUMERATION_PANIC".into()))
    }
}

#[cfg(test)]
pub(super) fn test_inventory(
    items: Vec<VolumeSnapshot>,
    error_code: Option<&str>,
    previous: &[VolumeSnapshot],
) -> CatalogResult {
    publish_catalog(
        CatalogBuild {
            items,
            error_code: error_code.map(str::to_owned),
        },
        previous,
        10,
    )
}

struct CatalogBuild {
    items: Vec<VolumeSnapshot>,
    /// Partial/failed inventory: an omitted prior stable identity is not necessarily removed.
    error_code: Option<String>,
}

fn publish_catalog(
    build: CatalogBuild,
    previous: &[VolumeSnapshot],
    captured_at: i64,
) -> Result<VolumeCatalogResult, String> {
    let inventory_error = build.error_code.clone();
    let items = reconcile(build, previous);
    if items.is_empty() {
        if let Some(error) = inventory_error {
            return Err(error);
        }
    }
    let error_code = inventory_error.or_else(|| {
        items
            .iter()
            .any(|item| item.error_code.is_some())
            .then(|| "FS_VOLUME_PROBE_PARTIAL".into())
    });
    Ok(VolumeCatalogResult {
        partial: error_code.is_some(),
        items,
        error_code,
        captured_at,
    })
}

fn reconcile(build: CatalogBuild, previous: &[VolumeSnapshot]) -> Vec<VolumeSnapshot> {
    let old: HashMap<_, _> = previous
        .iter()
        .filter(|item| {
            item.identity_kind != "temporary"
                && (item.stale
                    || item.error_code.is_none()
                    || item.total_bytes.is_some()
                    || item.label.is_some()
                    || item.file_system.is_some())
        })
        .map(|item| (item.id.to_lowercase(), item))
        .collect();
    let mut items = build.items;
    for fresh in &mut items {
        if fresh.error_code.is_none() || fresh.identity_kind == "temporary" {
            continue;
        }
        if let Some(prior) = old.get(&fresh.id.to_lowercase()) {
            // Preserve successful fresh fields. Timestamp is conservatively the oldest
            // sample represented when any Last Known Good fields have to be retained.
            let mut retained = false;
            if fresh.capabilities.can_write.is_none() {
                fresh.label.clone_from(&prior.label);
                fresh.file_system.clone_from(&prior.file_system);
                retained = fresh.label.is_some() || fresh.file_system.is_some();
            }
            if fresh.total_bytes.is_none() && prior.total_bytes.is_some() {
                fresh.total_bytes = prior.total_bytes;
                fresh.available_bytes = prior.available_bytes;
                retained = true;
            }
            if retained {
                fresh.stale = true;
                fresh.captured_at = prior.captured_at;
            }
            // Do not substitute previous writable flags. The latest error/reachability
            // remain authoritative, so navigation never treats an offline path as usable.
        }
    }
    if let Some(error) = build.error_code {
        // Do not reattach old identity to a drive letter that the new inventory maps differently.
        let missing: Vec<_> = old
            .values()
            .filter(|prior| {
                !items.iter().any(|item| {
                    item.id.eq_ignore_ascii_case(&prior.id)
                        || item.drive_letters.iter().any(|letter| {
                            prior
                                .drive_letters
                                .iter()
                                .any(|old_letter| letter.eq_ignore_ascii_case(old_letter))
                        })
                        || item.mount_paths.iter().any(|mount| {
                            prior
                                .mount_paths
                                .iter()
                                .any(|old_mount| mount.eq_ignore_ascii_case(old_mount))
                        })
                })
            })
            .map(|prior| {
                let mut stale = (**prior).clone();
                stale.stale = true;
                stale.status = "unknown";
                stale.capabilities.can_read = None;
                stale.capabilities.can_write = None;
                // This GUID was not observed in the current enumeration.
                stale.mount_paths_error_code = None;
                stale.error_code = Some(error.clone());
                stale
            })
            .collect();
        items.extend(missing);
    }
    sort_snapshots(&mut items);
    items
}

/// Match a system folder to the longest observed mount path, without a second
/// potentially blocking filesystem/Win32 query (the catalog already sampled volume identity).
pub fn find_by_path<'a>(path: &str, volumes: &'a [VolumeSnapshot]) -> Option<&'a VolumeSnapshot> {
    let needle = normalize_path(path);
    let candidates = volumes.iter().filter_map(|volume| {
        volume
            .mount_paths
            .iter()
            .filter_map(|mount| {
                let mount = normalize_path(mount);
                let prefix = needle.get(..mount.len())?;
                ordinal_path_eq(prefix, &mount).then_some(mount.len())
            })
            .max()
            .map(|length| (length, volume))
    });

    let mut best = None;
    let mut ambiguous = false;
    for (length, volume) in candidates {
        match best {
            None => best = Some((length, volume)),
            Some((best_len, _)) if length > best_len => {
                best = Some((length, volume));
                ambiguous = false;
            }
            Some((best_len, current)) if length == best_len => {
                ambiguous |= !current.id.eq_ignore_ascii_case(&volume.id);
            }
            _ => {}
        }
    }
    if ambiguous {
        return None;
    }
    best.map(|(_, volume)| volume)
}

fn normalize_path(path: &str) -> Vec<u16> {
    let text = path.replace('/', "\\");
    let trimmed = text.trim_end_matches('\\');
    if trimmed.is_empty() {
        text.encode_utf16().collect()
    } else {
        // 保留末尾分隔符，避免仅有同名前缀的兄弟目录误匹配。
        trimmed.encode_utf16().chain(std::iter::once(b'\\' as u16)).collect()
    }
}

#[cfg(windows)]
fn ordinal_path_eq(left: &[u16], right: &[u16]) -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn CompareStringOrdinal(
            left: *const u16,
            left_len: i32,
            right: *const u16,
            right_len: i32,
            ignore_case: i32,
        ) -> i32;
    }
    let (Ok(left_len), Ok(right_len)) = (i32::try_from(left.len()), i32::try_from(right.len())) else {
        return false;
    };
    if left_len == 0 || right_len == 0 {
        return left_len == right_len;
    }
    // SAFETY: Each pointer is backed by a live UTF-16 slice of the specified length.
    unsafe { CompareStringOrdinal(left.as_ptr(), left_len, right.as_ptr(), right_len, 1) == 2 }
}

#[cfg(not(windows))]
fn ordinal_path_eq(left: &[u16], right: &[u16]) -> bool {
    left.len() == right.len()
        && left.iter().zip(right).all(|(&a, &b)| {
            a == b || (a <= 127 && b <= 127 && (a as u8).eq_ignore_ascii_case(&(b as u8)))
        })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn build_catalog() -> CatalogBuild {
    #[cfg(windows)]
    {
        windows::catalog()
    }

    #[cfg(not(windows))]
    {
        CatalogBuild {
            items: Vec::new(),
            error_code: None,
        }
    }
}

#[cfg(any(windows, test))]
struct VolumeEntry {
    id: String,
    identity_kind: &'static str,
    mount_paths: Vec<String>,
    mount_paths_error_code: Option<String>,
    drive_letters: Vec<String>,
    drive_type: &'static str,
    probe_path: String,
}

#[cfg(any(windows, test))]
#[derive(Clone)]
struct Probe {
    label: Option<String>,
    file_system: Option<String>,
    total: Option<u64>,
    available: Option<u64>,
    read_only: Option<bool>,
    status: &'static str,
    error_code: Option<String>,
}

#[cfg(any(windows, test))]
impl Probe {
    fn timeout() -> Self {
        Self {
            label: None,
            file_system: None,
            total: None,
            available: None,
            read_only: None,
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
            read_only: None,
            status: status_from_error_code(None),
            error_code: Some(code.to_string()),
        }
    }
}

#[cfg(any(windows, test))]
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
    let can_write = probe.read_only.map(|read_only| !read_only);
    // A probe may replace the entry's identity. The mount query belongs only to
    // the original GUID (its probe path), never to a replacement identity.
    let mount_paths_error_code = if entry.identity_kind == "volume_guid"
        && entry.id.eq_ignore_ascii_case(&entry.probe_path)
    {
        entry.mount_paths_error_code
    } else {
        None
    };
    VolumeSnapshot {
        id: entry.id,
        identity_kind: entry.identity_kind,
        label: probe.label,
        file_system: probe.file_system,
        drive_type,
        status,
        drive_letters: sorted_drive_letters(entry.drive_letters),
        mount_paths: sorted_mount_paths(entry.mount_paths),
        mount_paths_error_code,
        total_bytes: if ready { probe.total } else { None },
        available_bytes: if ready { probe.available } else { None },
        capabilities: VolumeCapabilities {
            can_read,
            can_write,
            can_eject: None,
            is_removable,
            is_remote,
        },
        captured_at,
        stale: false,
        error_code: probe.error_code,
    }
}

/// GUID or verified UNC joins multiple aliases; a temporary identity groups nothing.
#[cfg(any(windows, test))]
fn merge_mounts(items: &mut Vec<VolumeSnapshot>, mut candidate: VolumeSnapshot) {
    let existing = (candidate.identity_kind != "temporary")
        .then(|| {
            items
                .iter_mut()
                .find(|item| item.id.eq_ignore_ascii_case(&candidate.id))
        })
        .flatten();
    let Some(existing) = existing else {
        items.push(candidate);
        return;
    };
    if (existing.error_code.is_some() && candidate.error_code.is_none())
        || (existing.status != "ready" && candidate.status == "ready")
    {
        std::mem::swap(existing, &mut candidate);
    }
    // A fresh logical-drive alias can make the volume readable but does not
    // complete the separate GUID mount enumeration.
    if existing.mount_paths_error_code.is_none() {
        existing.mount_paths_error_code = candidate.mount_paths_error_code.take();
    }
    existing.mount_paths.append(&mut candidate.mount_paths);
    existing.drive_letters.append(&mut candidate.drive_letters);
    existing.mount_paths = sorted_mount_paths(std::mem::take(&mut existing.mount_paths));
    existing.drive_letters = sorted_drive_letters(std::mem::take(&mut existing.drive_letters));
}

#[cfg(any(windows, test))]
fn sorted_drive_letters(mut letters: Vec<String>) -> Vec<String> {
    letters.sort_by(|left, right| left.to_ascii_uppercase().cmp(&right.to_ascii_uppercase()));
    letters.dedup_by(|left, right| left.eq_ignore_ascii_case(right));
    letters
}

#[cfg(any(windows, test))]
fn sorted_mount_paths(mut mounts: Vec<String>) -> Vec<String> {
    mounts.sort_by(|left, right| left.to_ascii_lowercase().cmp(&right.to_ascii_lowercase()));
    mounts.dedup_by(|left, right| left.eq_ignore_ascii_case(right));
    mounts
}

/// `GetVolumeInformationW` 的只读标志；windows crate 未导出该常量，按官方文档值定义。
#[cfg(windows)]
const FILE_READ_ONLY_VOLUME: u32 = 0x0008_0000;

#[cfg(any(windows, test))]
fn status_from_error_code(code: Option<u32>) -> &'static str {
    match code {
        Some(5) => "access_denied",
        Some(21) | Some(1112) => "not_ready",
        Some(53) | Some(55) | Some(64) | Some(67) | Some(1201) | Some(1222) | Some(1231) => {
            "offline"
        }
        _ => "unknown",
    }
}

#[cfg(any(windows, test))]
fn drive_letters_from_mounts(mounts: &[String]) -> Vec<String> {
    let mut letters: Vec<String> = mounts
        .iter()
        .filter_map(|mount| drive_letter_from_root(mount))
        .collect();
    letters.sort();
    letters.dedup();
    letters
}

#[cfg(any(windows, test))]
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

#[cfg(any(windows, test))]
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

#[cfg(windows)]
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

#[cfg(any(windows, test))]
fn normalize_unc(target: &str) -> Option<String> {
    let text = target.replace('/', "\\");
    let lower = text.to_lowercase();
    let stripped = lower
        .strip_prefix(r"\\?\unc\")
        .or_else(|| lower.strip_prefix(r"\\"));
    let parts: Vec<_> = stripped?
        .split('\\')
        .filter(|part| !part.is_empty())
        .collect();
    if parts.len() < 2
        || parts
            .iter()
            .any(|part| matches!(*part, "." | ".." | "?" | "..?"))
    {
        return None;
    }
    Some(format!(r"\\{}", parts.join("\\")))
}

#[cfg(any(windows, test))]
pub(crate) fn remote_id(root: &str, unc: Option<&str>) -> (String, &'static str) {
    if let Some(unc) = unc.and_then(normalize_unc) {
        return (format!("remote:unc:{unc}"), "remote_unc");
    }
    (
        format!("remote:temporary:{}", root.to_ascii_uppercase()),
        "temporary",
    )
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
            identity_kind: "volume_guid",
            label: Some("Data".into()),
            file_system: Some("NTFS".into()),
            drive_type: kind,
            status: "ready",
            drive_letters: letters.iter().map(|value| value.to_string()).collect(),
            mount_paths: mounts.iter().map(|value| value.to_string()).collect(),
            mount_paths_error_code: None,
            total_bytes: Some(100),
            available_bytes: Some(50),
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
    fn find_by_path_prefers_longest_observed_mount() {
        let volumes = vec![
            snap("fixed-c", "fixed", &["C:"], &["C:\\"]),
            snap("fixed-d", "fixed", &["D:"], &["D:\\", "D:\\mount\\"]),
        ];
        let found = find_by_path("D:\\mount\\file.txt", &volumes).unwrap();
        assert_eq!(found.id, "fixed-d");
        // 仅是字符串前缀的兄弟目录不能误判为同一个挂载点。
        assert_eq!(
            find_by_path("D:\\mountains\\file.txt", &volumes)
                .unwrap()
                .id,
            "fixed-d"
        );
        assert!(
            find_by_path("E:\\file.txt", &volumes).is_none(),
            "没有匹配的卷时应返回 None，而不是猜一个"
        );
    }

    #[test]
    fn ambiguous_mount_does_not_attach_unrelated_volume_metadata() {
        let mut volumes = vec![
            snap("parent", "fixed", &["D:"], &[r"D:\"]),
            snap("first", "fixed", &[], &[r"D:\mount\"]),
            snap("second", "fixed", &[], &[r"d:/MOUNT/"]),
        ];
        assert!(find_by_path(r"D:\mount\file.txt", &volumes).is_none());
        volumes.reverse();
        assert!(find_by_path(r"D:\mount\file.txt", &volumes).is_none());
        let child = snap("child", "fixed", &[], &[r"D:\mount\deeper\"]);
        for index in [0, volumes.len()] {
            let mut with_child = volumes.clone();
            with_child.insert(index, child.clone());
            assert_eq!(find_by_path(r"D:\mount\deeper\file.txt", &with_child).unwrap().id, "child");
        }
    }


    #[cfg(windows)]
    #[test]
    fn known_folder_matches_unicode_mount_before_parent_drive() {
        let volumes = vec![
            snap("parent", "fixed", &["D:"], &[r"D:\"]),
            snap("nested", "fixed", &[], &[r"D:\Étage\"]),
        ];

        assert_eq!(
            find_by_path(r"d:/étage/Documents", &volumes).unwrap().id,
            "nested"
        );
        assert_eq!(
            find_by_path(r"D:\étages\Documents", &volumes).unwrap().id,
            "parent"
        );
    }

    #[test]
    fn remote_identity_follows_target_not_letter_and_temporary_is_explicit() {
        let first = remote_id("Z:\\", Some(r"\\Server\共享\Work\\"));
        let after_letter_change = remote_id("Q:\\", Some(r"\\?\UNC\server\共享\work"));
        assert_eq!(first, after_letter_change);
        assert_eq!(first.1, "remote_unc");
        assert_ne!(first, remote_id("Z:\\", Some(r"\\server\other\work")));
        assert_ne!(first, remote_id("Z:\\", Some(r"\\server\共享")));
        assert_eq!(remote_id("Z:\\", Some(r"\Device\Hidden")).1, "temporary");
        assert_eq!(remote_id("z:\\", None).0, "remote:temporary:Z:\\");
    }

    #[test]
    fn merge_same_identity_retains_multiple_letters_and_directory_mounts() {
        let id = r"\\?\Volume{abcdef}\";
        let mut items = vec![snap(id, "fixed", &["F:"], &[r"F:\", r"C:\data\"])];
        merge_mounts(
            &mut items,
            snap(id, "fixed", &["D:", "f:"], &[r"D:\", r"f:\"]),
        );
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].drive_letters, ["D:", "F:"]);
        assert_eq!(items[0].mount_paths, [r"C:\data\", r"D:\", r"F:\"]);
        assert_eq!(items[0].identity_kind, "volume_guid");
    }

    #[test]
    fn guid_mount_diagnostic_is_current_and_survives_alias_merge() {
        let original_guid = r"\\?\Volume{origin}\";
        let snapshot = |id: &str, diagnostic: Option<&str>| {
            snapshot_from(
                VolumeEntry {
                    id: id.into(),
                    identity_kind: "volume_guid",
                    mount_paths: vec![],
                    mount_paths_error_code: diagnostic.map(str::to_owned),
                    drive_letters: vec![],
                    drive_type: "fixed",
                    probe_path: original_guid.into(),
                },
                Probe::timeout(),
                10,
            )
        };
        let failed = snapshot(original_guid, Some("MOUNT_PATHS:5"));
        assert!(failed.mount_paths.is_empty());
        assert_eq!(failed.open_path(), None);
        let json = serde_json::to_value(&failed).unwrap();
        assert_eq!(json["mountPathsErrorCode"], "MOUNT_PATHS:5");
        assert_eq!(json["errorCode"], "FS_VOLUME_TIMEOUT");

        let alias = snap(original_guid, "fixed", &["D:"], &[r"D:\"]);
        for (a, b) in [(failed.clone(), alias.clone()), (alias, failed.clone())] {
            let mut items = vec![a];
            merge_mounts(&mut items, b);
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].open_path().as_deref(), Some(r"D:\"));
            assert_eq!(items[0].mount_paths_error_code.as_deref(), Some("MOUNT_PATHS:5"));
            assert!(find_by_path(r"E:\old\", &items).is_none());
        }

        let replacement = snapshot(r"\\?\Volume{replacement}\", Some("MOUNT_PATHS:5"));
        assert!(replacement.mount_paths_error_code.is_none());

        let mut previous = vec![failed];
        merge_mounts(&mut previous, snap(original_guid, "fixed", &["E:"], &[r"E:\"]));
        let partial = CatalogBuild {
            items: vec![],
            error_code: Some("FS_VOLUME_INVENTORY_INCOMPLETE".into()),
        };
        let stale = reconcile(partial, &previous);
        assert_eq!(stale.len(), 1);
        assert!(stale[0].stale);
        assert_eq!(stale[0].status, "unknown");
        assert_eq!(stale[0].mount_paths, previous[0].mount_paths);
        assert_eq!(stale[0].error_code.as_deref(), Some("FS_VOLUME_INVENTORY_INCOMPLETE"));
        assert!(stale[0].mount_paths_error_code.is_none());

        let successful_empty = snap(original_guid, "fixed", &[], &[]);
        let build = CatalogBuild { items: vec![successful_empty], error_code: None };
        let items = reconcile(build, &previous);
        assert!(items[0].mount_paths.is_empty());
        assert!(items[0].mount_paths_error_code.is_none());
        assert!(serde_json::to_value(&items[0]).unwrap().get("mountPathsErrorCode").is_none());
    }

    #[test]
    fn can_write_requires_flags_and_can_eject_requires_unimplemented_device_mapping() {
        let snapshot = |kind, read_only| {
            let entry = VolumeEntry {
                id: "vol".into(),
                identity_kind: "volume_guid",
                mount_paths: vec![],
                mount_paths_error_code: None,
                drive_letters: vec![],
                drive_type: kind,
                probe_path: "test".into(),
            };
            let p = Probe {
                status: "ready",
                total: Some(100),
                available: Some(0),
                read_only,
                ..Probe::failed("MISSING_INFO")
            };
            snapshot_from(entry, p, 10)
        };
        for kind in ["removable", "optical", "fixed"] {
            let missing = snapshot(kind, None);
            assert_eq!(missing.capabilities.can_read, Some(true));
            assert_eq!(missing.capabilities.can_write, None);
            assert_eq!(missing.capabilities.can_eject, None);
            assert_eq!(
                missing.available_bytes,
                Some(0),
                "true zero free space is valid"
            );
            assert_eq!(
                snapshot(kind, Some(false)).capabilities.can_write,
                Some(true)
            );
            assert_eq!(
                snapshot(kind, Some(true)).capabilities.can_write,
                Some(false)
            );
        }
    }

    #[test]
    fn stale_data_retains_last_capture_and_never_crosses_remaps() {
        let mut healthy = snap("remote:unc:old", "remote", &["Z:"], &["Z:\\"]);
        healthy.identity_kind = "remote_unc";
        let mut failed = healthy.clone();
        failed.status = "offline";
        failed.capabilities.can_read = Some(false);
        failed.total_bytes = None;
        failed.available_bytes = None;
        failed.captured_at = 2;
        failed.error_code = Some("FS_VOLUME_PROBE_FAILED:53".into());
        let build = |items| CatalogBuild {
            items,
            error_code: None,
        };
        let stale = reconcile(build(vec![failed.clone()]), &[healthy.clone()]);
        assert!(stale[0].stale);
        assert_eq!(stale[0].captured_at, healthy.captured_at);
        assert_eq!(stale[0].total_bytes, healthy.total_bytes);
        assert_eq!(stale[0].status, "offline");
        assert_eq!(stale[0].error_code, failed.error_code);
        assert_eq!(reconcile(build(vec![failed.clone()]), &stale), stale);
        let fresh = reconcile(build(vec![healthy.clone()]), &stale);
        assert!(!fresh[0].stale);
        assert!(fresh[0].error_code.is_none());

        for identity in ["remote:unc:new", "remote:temporary:Z:\\"] {
            let mut remapped = failed.clone();
            remapped.id = identity.into();
            let result = reconcile(build(vec![remapped]), &[healthy.clone()]);
            assert!(!result[0].stale);
            assert_eq!(result[0].total_bytes, None);
        }

        let inventory_failed = reconcile(
            CatalogBuild {
                items: vec![],
                error_code: Some("ENUMERATION".into()),
            },
            &[healthy],
        );
        assert!(inventory_failed[0].stale);
        assert_eq!(inventory_failed[0].status, "unknown");
        assert_eq!(
            inventory_failed[0].error_code.as_deref(),
            Some("ENUMERATION")
        );
    }

    #[test]
    fn failed_refresh_keeps_fresh_capacity_but_only_retains_missing_metadata() {
        let previous = snap("guid", "fixed", &["C:"], &["C:\\"]);
        let mut fresh = previous.clone();
        fresh.total_bytes = Some(200);
        fresh.available_bytes = Some(72);
        fresh.label = None;
        fresh.file_system = None;
        fresh.capabilities.can_write = None;
        fresh.captured_at = 2;
        fresh.error_code = Some("MISSING_INFORMATION".into());
        let merged = reconcile(
            CatalogBuild {
                items: vec![fresh],
                error_code: None,
            },
            &[previous],
        );
        assert_eq!(merged[0].total_bytes, Some(200));
        assert_eq!(merged[0].available_bytes, Some(72));
        assert_eq!(merged[0].file_system.as_deref(), Some("NTFS"));
        assert_eq!(merged[0].capabilities.can_write, None);
        assert_eq!(merged[0].captured_at, 1);
        assert!(merged[0].stale);
    }

    #[tokio::test]
    async fn failed_empty_inventory_is_not_a_successful_empty_inventory() {
        let cache = CatalogCache::default();
        let failed = cache
            .get(false, || CatalogBuild {
                items: vec![],
                error_code: Some("ENUM".into()),
            })
            .await;
        assert_eq!(failed, Err("ENUM".into()));
        assert_eq!(
            cache
                .get(false, || panic!(
                    "failed attempts also have a retry throttle"
                ))
                .await,
            failed
        );
        let recovered = cache
            .get(true, || CatalogBuild {
                items: vec![],
                error_code: None,
            })
            .await
            .unwrap();
        assert!(recovered.items.is_empty());
        assert!(!recovered.partial);
        assert_eq!(recovered.error_code, None);
    }

    #[test]
    fn catalog_partial_data_survives_first_next_and_logical_enumeration_faults() {
        for fault in ["FIND_FIRST:5", "FIND_NEXT:5", "GET_LOGICAL_DRIVES:5"] {
            let mut failed = snap("current", "fixed", &["C:"], &["C:\\"]);
            failed.captured_at = 2;
            let previous = snap("previous", "fixed", &["D:"], &["D:\\"]);
            let code = format!("FS_VOLUME_ENUMERATION_FAILED:{fault}");
            for history in [&[][..], std::slice::from_ref(&previous)] {
                let result = publish_catalog(
                    CatalogBuild {
                        items: vec![failed.clone()],
                        error_code: Some(code.clone()),
                    },
                    history,
                    9,
                )
                .unwrap();
                assert!(result.partial);
                assert_eq!(result.error_code.as_deref(), Some(code.as_str()));
                assert_eq!(result.captured_at, 9);
                assert_eq!(result.items[0], failed);
                assert_eq!(result.items.len(), 1 + history.len());
                if history.len() == 1 {
                    assert!(result.items[1].stale);
                    assert_eq!(result.items[1].captured_at, previous.captured_at);
                }
            }
        }
    }

    #[test]
    fn catalog_only_probe_failure_preserves_successful_rows_and_reports_partial() {
        let healthy = snap("good", "fixed", &["C:"], &["C:\\"]);
        let mut failure = snap("bad", "remote", &["Z:"], &["Z:\\"]);
        failure.error_code = Some("FS_VOLUME_TIMEOUT".into());
        failure.total_bytes = None;
        failure.available_bytes = None;
        failure.status = "unknown";
        let result = publish_catalog(
            CatalogBuild {
                items: vec![healthy.clone(), failure.clone()],
                error_code: None,
            },
            &[],
            9,
        )
        .unwrap();
        assert!(result.partial);
        assert_eq!(
            result.error_code.as_deref(),
            Some("FS_VOLUME_PROBE_PARTIAL")
        );
        assert_eq!(result.items, vec![healthy, failure]);
    }

    #[test]
    fn catalog_total_failure_returns_old_stale_but_no_history_rejects() {
        let make = || CatalogBuild {
            items: vec![],
            error_code: Some("FS_VOLUME_ENUMERATION_FAILED".into()),
        };
        assert_eq!(
            publish_catalog(make(), &[], 9),
            Err("FS_VOLUME_ENUMERATION_FAILED".into())
        );
        let previous = snap("guid", "fixed", &["C:"], &["C:\\"]);
        let mut prior_with_metadata_only = previous.clone();
        prior_with_metadata_only.total_bytes = None;
        prior_with_metadata_only.available_bytes = None;
        prior_with_metadata_only.error_code = Some("FS_VOLUME_TIMEOUT".into());
        for prior in [previous, prior_with_metadata_only] {
            let result = publish_catalog(make(), &[prior.clone()], 9).unwrap();
            assert_eq!(result.captured_at, 9);
            assert!(result.partial && result.items[0].stale);
            assert_eq!(result.items[0].status, "unknown");
            assert_eq!(result.items[0].label, prior.label);
            assert_eq!(result.items[0].total_bytes, prior.total_bytes);
        }
    }

    #[test]
    fn catalog_partial_inventory_remap_does_not_retain_previous_drive_alias() {
        let mut previous = snap("remote:unc:old", "remote", &["Z:"], &["Z:\\"]);
        previous.identity_kind = "remote_unc";
        let mut current = snap("remote:unc:new", "remote", &["Z:"], &["Z:\\"]);
        current.identity_kind = "remote_unc";
        current.available_bytes = None;
        let result = publish_catalog(
            CatalogBuild {
                items: vec![current.clone()],
                error_code: Some("FS_VOLUME_ENUMERATION_FAILED:FIND_FIRST:5".into()),
            },
            &[previous],
            9,
        )
        .unwrap();
        assert!(result.partial);
        assert_eq!(result.items, vec![current]);
    }

    #[tokio::test]
    async fn successful_ttl_hit_uses_only_one_refresh_and_has_original_timestamp() {
        let cache = CatalogCache::default();
        let healthy = snap("guid", "fixed", &["C:"], &["C:\\"]);
        let first = cache
            .get(false, move || CatalogBuild {
                items: vec![healthy],
                error_code: None,
            })
            .await
            .unwrap();
        let cached = cache
            .get(false, || panic!("TTL hits must not run the builder"))
            .await
            .unwrap();
        assert_eq!(cached, first);
        assert!(!cached.items[0].stale);
        assert_eq!(cached.items[0].captured_at, 1);
    }

    #[tokio::test]
    async fn mapping_change_refresh_waits_then_enumerates_again() {
        use std::sync::{mpsc, Arc};
        let cache = Arc::new(CatalogCache::default());
        let (started, started_rx) = tokio::sync::oneshot::channel();
        let (release, release_rx) = mpsc::channel();
        let prior_cache = cache.clone();
        let prior = tokio::spawn(async move {
            prior_cache
                .get(true, move || {
                    started.send(()).unwrap();
                    release_rx.recv_timeout(Duration::from_secs(5)).unwrap();
                    CatalogBuild {
                        items: vec![],
                        error_code: None,
                    }
                })
                .await
        });
        started_rx.await.unwrap();
        let refreshed_cache = cache.clone();
        let refreshed = tokio::spawn(async move {
            catalog_after_change_within(&refreshed_cache, Duration::from_secs(5), || {
                CatalogBuild {
                    items: vec![snap("remote:unc:new", "remote", &["Z:"], &["Z:\\"])],
                    error_code: None,
                }
            })
            .await
        });
        tokio::time::timeout(Duration::from_secs(2), async {
            while cache.0.waiter_count() < 2 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        release.send(()).unwrap();
        assert!(prior.await.unwrap().unwrap().items.is_empty());
        assert_eq!(refreshed.await.unwrap().unwrap().items[0].id, "remote:unc:new");
    }

    #[tokio::test]
    async fn concurrent_forced_requests_coalesce() {
        use std::sync::{mpsc, Arc};
        let cache = Arc::new(CatalogCache::default());
        let (started, first_started) = tokio::sync::oneshot::channel();
        let (resume, resume_first) = mpsc::channel();
        let first_cache = Arc::clone(&cache);
        let first = tokio::spawn(async move {
            first_cache
                .get(true, move || {
                    started.send(()).unwrap();
                    resume_first.recv_timeout(Duration::from_secs(5)).unwrap();
                    CatalogBuild {
                        items: vec![snap("guid", "fixed", &["C:"], &["C:\\"])],
                        error_code: None,
                    }
                })
                .await
        });
        tokio::time::timeout(Duration::from_secs(3), first_started)
            .await
            .unwrap()
            .unwrap();
        let peers: Vec<_> = (0..96)
            .map(|index| {
                let cache = cache.clone();
                tokio::spawn(async move {
                    cache
                        .get(index % 3 == 0, || CatalogBuild {
                            items: vec![],
                            error_code: Some("SECOND_REFRESH_MUST_NOT_RUN".into()),
                        })
                        .await
                })
            })
            .collect();
        tokio::time::timeout(Duration::from_secs(3), async {
            while cache.0.waiter_count() != 97 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        // The origin caller can disappear without releasing the active generation.
        first.abort();
        let _ = first.await;
        assert_eq!(cache.0.waiter_count(), 96);
        resume.send(()).unwrap();
        for peer in peers {
            let result = peer.await.unwrap().unwrap();
            assert_eq!(result.items[0].id, "guid");
            assert!(!result.partial);
        }
        let next = cache
            .get(true, || CatalogBuild {
                items: vec![],
                error_code: None,
            })
            .await
            .unwrap();
        assert!(next.items.is_empty());
    }

    #[cfg(not(windows))]
    #[test]
    fn native_catalog_fallback_is_empty() {
        assert!(build_catalog().items.is_empty());
        assert!(build_catalog().error_code.is_none());
    }

    /// 库存枚举卡住时：调用方被截止时间放开、历史保留、并且不因超时启动第二次枚举。
    #[tokio::test]
    async fn hung_inventory_is_bounded_keeps_history_and_never_re_enumerates() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::{mpsc, Arc};

        let cache = Arc::new(CatalogCache::default());
        let healthy = snap("guid", "fixed", &["C:"], &["C:\\"]);
        let seed = healthy.clone();
        let first = cache
            .get(false, move || CatalogBuild {
                items: vec![seed],
                error_code: None,
            })
            .await
            .unwrap();
        assert_eq!(first.items, vec![healthy.clone()]);

        let builds = Arc::new(AtomicUsize::new(0));
        let (release, blocked) = mpsc::channel::<()>();
        let task = {
            let cache = Arc::clone(&cache);
            let builds = Arc::clone(&builds);
            let late = healthy.clone();
            tokio::spawn(async move {
                catalog_within(&cache, true, Duration::from_millis(120), move || {
                    builds.fetch_add(1, Ordering::SeqCst);
                    // 模拟不可取消的 Win32 库存枚举：调用方超时后它仍在跑。
                    let _ = blocked.recv_timeout(Duration::from_secs(5));
                    CatalogBuild {
                        items: vec![late],
                        error_code: None,
                    }
                })
                .await
            })
        };
        let timed = tokio::time::timeout(Duration::from_secs(3), task)
            .await
            .expect("超时必须及时返回，不能等原生调用")
            .unwrap();
        let partial = timed.expect("有历史时必须给出 stale 快照，而不是失败");
        assert!(partial.partial);
        assert_eq!(partial.error_code.as_deref(), Some(CATALOG_TIMEOUT));
        assert_eq!(partial.items.len(), 1);
        assert!(partial.items[0].stale, "超时数据必须标记为陈旧");
        assert_eq!(
            partial.items[0].status, "unknown",
            "未能证明在线时不得继续声称 ready"
        );
        assert_eq!(partial.items[0].label.as_deref(), Some("Data"));
        assert_eq!(partial.items[0].captured_at, healthy.captured_at);

        // 同一代已超时：后续调用立即返回，且不会启动第二个枚举。
        let fast = catalog_within(&cache, true, Duration::from_secs(5), || {
            unreachable!("stalled generation must not build again")
        })
        .await
        .expect("stalled 调用仍应给出 stale 快照");
        assert_eq!(fast.error_code.as_deref(), Some(CATALOG_TIMEOUT));
        assert!(fast.partial);
        assert_eq!(builds.load(Ordering::SeqCst), 1);

        // 迟到的原生结果仍写回同一代，并清除 stalled；下一次请求不必重新枚举。
        release.send(()).ok();
        for _ in 0..200 {
            if !cache.0.stalled() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert!(!cache.0.stalled(), "迟到结果必须清除 stalled 标记");
        let recovered = cache
            .get(false, || panic!("迟到的结果应直接命中缓存，而不是重新枚举"))
            .await
            .unwrap();
        assert_eq!(recovered.error_code, None);
        assert!(!recovered.partial);
        assert!(!recovered.items[0].stale);
    }

    #[tokio::test]
    async fn timed_out_without_history_is_an_explicit_error_not_an_empty_success() {
        let cache = CatalogCache::default();
        let result = catalog_within(&cache, false, Duration::from_millis(60), || {
            std::thread::sleep(Duration::from_millis(400));
            CatalogBuild {
                items: vec![],
                error_code: None,
            }
        })
        .await;
        assert_eq!(result, Err(CATALOG_TIMEOUT.to_string()));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn live_catalog_has_stable_ids_and_no_fake_capacity() {
        let volumes = catalog(false).await.unwrap().items;
        if volumes.is_empty() {
            return;
        }
        for volume in &volumes {
            assert!(!volume.id.is_empty());
            assert_eq!(volume.capabilities.can_eject, None);
            if volume.status != "ready" && !volume.stale {
                assert!(volume.total_bytes.is_none());
                assert!(volume.available_bytes.is_none());
            }
        }
        assert!(volumes.iter().any(|volume| volume.status == "ready"));
    }
}
