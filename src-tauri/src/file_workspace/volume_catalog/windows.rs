use ::windows::core::PCWSTR;
use ::windows::Win32::Storage::FileSystem::{
    FindFirstVolumeW, FindNextVolumeW, FindVolumeClose, GetDiskFreeSpaceExW, GetDriveTypeW,
    GetLogicalDrives, GetVolumeInformationW, GetVolumeNameForVolumeMountPointW,
};
use std::collections::HashSet;
use windows_sys::Win32::System::Diagnostics::Debug::{
    GetThreadErrorMode, SetThreadErrorMode, SEM_FAILCRITICALERRORS,
};

use super::*;

struct NoCriticalErrorDialog(Option<u32>);

impl NoCriticalErrorDialog {
    fn enter() -> Self {
        // Do not change this process's shell/modal behavior; empty optical drives and unready
        // media must not open a modal error dialog from any thread doing the Win32 probes.
        let mut previous = 0;
        let ok = unsafe {
            SetThreadErrorMode(GetThreadErrorMode() | SEM_FAILCRITICALERRORS, &mut previous)
        };
        Self((ok != 0).then_some(previous))
    }
}

impl Drop for NoCriticalErrorDialog {
    fn drop(&mut self) {
        if let Some(previous) = self.0 {
            unsafe { SetThreadErrorMode(previous, std::ptr::null_mut()) };
        }
    }
}

pub(super) fn catalog() -> CatalogBuild {
    let _error_mode = NoCriticalErrorDialog::enter();
    let (entries, error_code) =
        enumerate_inventory(read_guid_entries, read_logical_drives, dos_drive_type);
    let sampled_at = now_ms();
    let probes = probe::probe_entries(
        &entries,
        probe_volume,
        probe::budget(),
        probe::WaitLimits::default(),
    );
    let mut items = Vec::new();
    for (mut entry, result) in entries.into_iter().zip(probes) {
        if let Some(kind) = result.drive_type {
            entry.drive_type = kind;
        }
        // The two internal queue hints are not drive types in the external contract.
        if matches!(entry.drive_type, "local" | "unclassified") {
            entry.drive_type = "unknown";
        }
        if entry.drive_type == "remote" {
            (entry.id, entry.identity_kind) =
                remote_id(&entry.probe_path, result.identity_path.as_deref());
        } else if let Some(guid) = result
            .identity_path
            .filter(|path| path.starts_with(r"\\?\Volume{"))
        {
            entry.id = guid;
            entry.identity_kind = "volume_guid";
        }
        merge_mounts(&mut items, snapshot_from(entry, result.probe, sampled_at));
    }

    CatalogBuild { items, error_code }
}

const ERROR_NO_MORE_FILES: u32 = 18;

/// Separate the two native inventory sources so fault-injected discovery still follows
/// the same array/partial contract, including entries yielded before FindNext failed.
fn enumerate_inventory(
    walk_guids: impl FnOnce(&mut Vec<VolumeEntry>, &mut Vec<String>),
    logical_drives: impl FnOnce() -> Result<u32, u32>,
    dos_type: impl Fn(&str) -> Option<&'static str>,
) -> (Vec<VolumeEntry>, Option<String>) {
    let mut entries = Vec::new();
    let mut errors = Vec::new();
    walk_guids(&mut entries, &mut errors);
    let mask = match logical_drives() {
        Ok(mask) => mask,
        Err(code) => {
            errors.push(format!("GET_LOGICAL_DRIVES:{code}"));
            0
        }
    };
    for index in 0..26u8 {
        if mask & (1u32 << index) == 0 {
            continue;
        }
        let letter = format!("{}:", (b'A' + index) as char);
        if entries
            .iter()
            .any(|entry| entry.drive_letters.contains(&letter))
        {
            continue;
        }
        let root = format!("{letter}\\");
        let kind = dos_type(&letter).unwrap_or("unclassified");
        let (id, identity_kind) = if kind == "remote" {
            remote_id(&root, None)
        } else {
            (format!("mount:{root}"), "temporary")
        };
        entries.push(VolumeEntry {
            id,
            identity_kind,
            mount_paths: vec![root.clone()],
            mount_paths_error_code: None,
            drive_letters: vec![letter],
            drive_type: kind,
            probe_path: root,
        });
    }
    let error_code =
        (!errors.is_empty()).then(|| format!("FS_VOLUME_ENUMERATION_FAILED:{}", errors.join(",")));
    (entries, error_code)
}

fn read_logical_drives() -> Result<u32, u32> {
    let mask = unsafe { GetLogicalDrives() };
    if mask != 0 {
        return Ok(mask);
    }
    Err(unsafe { windows_sys::Win32::Foundation::GetLastError() })
}

fn walk_guids<H>(
    first: Result<(H, String), u32>,
    mut next: impl FnMut(&H) -> Result<String, u32>,
    close: impl FnOnce(H),
    mut visit: impl FnMut(String),
) -> Result<(), String> {
    let (handle, mut current) = first.map_err(|code| format!("FIND_FIRST:{code}"))?;
    let result = loop {
        if current.is_empty() {
            break Err("EMPTY_GUID".to_string());
        }
        visit(current);
        match next(&handle) {
            Ok(name) => current = name,
            Err(ERROR_NO_MORE_FILES) => break Ok(()),
            Err(code) => break Err(format!("FIND_NEXT:{code}")),
        }
    };
    close(handle);
    result
}

fn read_guid_entries(entries: &mut Vec<VolumeEntry>, errors: &mut Vec<String>) {
    let mut buffer = [0u16; 1024];
    let mut seen = HashSet::new();
    let first = unsafe { FindFirstVolumeW(&mut buffer) }
        .map(|handle| (handle, wide_to_string(&buffer)))
        .map_err(|error| win32_code(&error));
    let result = walk_guids(
        first,
        |handle| {
            unsafe { FindNextVolumeW(*handle, &mut buffer) }
                .map(|()| wide_to_string(&buffer))
                .map_err(|error| win32_code(&error))
        },
        |handle| {
            let _ = unsafe { FindVolumeClose(handle) };
        },
        |volume_name| {
            if !seen.insert(volume_name.to_ascii_lowercase()) {
                return;
            }
            let (mount_paths, mount_paths_error_code) = match volume_mount_paths(&volume_name) {
                Ok(paths) => (paths, None),
                Err(code) => {
                    let diagnostic = format!("MOUNT_PATHS:{code}");
                    errors.push(diagnostic.clone());
                    (Vec::new(), Some(diagnostic))
                }
            };
            let drive_letters = drive_letters_from_mounts(&mount_paths);
            let drive_type = drive_letters
                .iter()
                .filter_map(|letter| dos_drive_type(letter))
                .find(|kind| *kind != "remote")
                .unwrap_or("local");
            entries.push(VolumeEntry {
                id: volume_name.clone(),
                identity_kind: "volume_guid",
                mount_paths,
                mount_paths_error_code,
                drive_letters,
                drive_type,
                probe_path: volume_name,
            });
        },
    );
    if let Err(error) = result {
        errors.push(error);
    }
}

/// Reads the DOS-device symbolic target without touching its filesystem/provider.
fn dos_drive_type(letter: &str) -> Option<&'static str> {
    use windows_sys::Win32::Storage::FileSystem::QueryDosDeviceW;
    let mut target = [0u16; 1024];
    let name = wide(letter);
    if unsafe { QueryDosDeviceW(name.as_ptr(), target.as_mut_ptr(), target.len() as u32) } == 0 {
        return None;
    }
    let target = wide_to_string(&target).to_ascii_lowercase();
    if target.starts_with(r"\device\mup")
        || target.contains("redirector")
        || target.starts_with(r"\??\unc\")
    {
        Some("remote")
    } else if target.starts_with(r"\device\cdrom") {
        Some("optical")
    } else if target.starts_with(r"\device\harddisk")
        || target.starts_with(r"\device\floppy")
        || target.starts_with(r"\device\ramdisk")
    {
        // The backing target alone cannot distinguish fixed from removable.
        Some("local")
    } else {
        None
    }
}

fn mapped_unc(root: &str) -> (Option<String>, Option<u32>) {
    use windows_sys::Win32::Foundation::{ERROR_MORE_DATA, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::WNet::WNetGetConnectionW;
    let name = wide(root.trim_end_matches('\\'));
    let mut length = 256u32;
    for _ in 0..2 {
        let mut out = vec![0u16; length as usize];
        let code = unsafe { WNetGetConnectionW(name.as_ptr(), out.as_mut_ptr(), &mut length) };
        if code == NO_ERROR {
            let unc = wide_to_string(&out);
            return (normalize_unc(&unc).map(|_| unc), None);
        }
        if code != ERROR_MORE_DATA || length == 0 || length > 32768 {
            return (None, Some(code));
        }
    }
    (None, Some(ERROR_MORE_DATA))
}

fn wide(path: &str) -> Vec<u16> {
    path.encode_utf16().chain(std::iter::once(0)).collect()
}

fn probe_volume(
    path: &str,
    hint: &'static str,
    publish: &dyn Fn(Option<String>, &'static str),
) -> Probe {
    let _error_mode = NoCriticalErrorDialog::enter();
    let path_wide = wide(path);
    let mut kind = if hint == "remote" {
        "remote"
    } else {
        drive_type_name(unsafe { GetDriveTypeW(PCWSTR(path_wide.as_ptr())) })
    };
    if kind == "unknown" && hint == "optical" {
        kind = "optical";
    }
    // Publish a known type even when the network provider blocks resolving its identity.
    publish(None, kind);
    let (unc, mapping_error) = if kind == "remote" || (hint == "unclassified" && kind == "unknown")
    {
        mapped_unc(path)
    } else {
        (None, None)
    };
    if let Some(ref unc) = unc {
        kind = "remote";
        publish(Some(unc.clone()), kind);
    }
    if matches!(mapping_error, Some(1201 | 1222)) && unc.is_none() {
        publish(None, "remote");
        let mut no_connection = Probe::failed("FS_VOLUME_NETWORK_UNAVAILABLE");
        no_connection.status = "offline";
        return no_connection;
    }

    // Drive letters not returned by the volume mount API may still resolve to a GUID.
    let guid = (kind != "remote" && drive_letter_from_root(path).is_some())
        .then(|| guid_for_mount(&path_wide))
        .flatten();
    if let Some(ref guid) = guid {
        publish(Some(guid.clone()), kind);
    }
    // Use resolved identity instead of a mutable DOS alias. A remap during a probe
    // cannot attach data from its new target to the old target's stable identity.
    let target = unc
        .as_deref()
        .or(guid.as_deref())
        .map(|value| format!("{}\\", value.trim_end_matches('\\')));
    let target_wide = target.as_deref().map(wide).unwrap_or(path_wide);
    let target = PCWSTR(target_wide.as_ptr());
    let mut label = [0u16; 256];
    let mut file_system = [0u16; 256];
    let mut flags = 0u32;
    let info = unsafe {
        GetVolumeInformationW(
            target,
            Some(&mut label),
            None,
            None,
            Some(&mut flags),
            Some(&mut file_system),
        )
    };
    let info_ok = info.is_ok();

    let mut available = 0u64;
    let mut total = 0u64;
    let capacity =
        unsafe { GetDiskFreeSpaceExW(target, Some(&mut available), Some(&mut total), None) };
    let (status, capacity_error) = match capacity {
        Ok(()) if total > 0 => ("ready", None),
        Ok(()) => ("unknown", Some("FS_VOLUME_ZERO_CAPACITY".to_string())),
        Err(error) => {
            let code = win32_code(&error);
            (
                status_from_error_code(Some(code)),
                Some(format!("FS_VOLUME_PROBE_FAILED:{code}")),
            )
        }
    };

    Probe {
        label: info_ok
            .then(|| wide_to_string(&label))
            .filter(|value| !value.is_empty()),
        file_system: info_ok
            .then(|| wide_to_string(&file_system))
            .filter(|value| !value.is_empty()),
        total: (status == "ready").then_some(total),
        available: (status == "ready").then_some(available),
        read_only: info_ok.then_some(flags & FILE_READ_ONLY_VOLUME != 0),
        status,
        error_code: capacity_error.or_else(|| {
            info.err()
                .map(|error| format!("FS_VOLUME_INFORMATION_FAILED:{}", win32_code(&error)))
        }),
    }
}

fn guid_for_mount(path: &[u16]) -> Option<String> {
    let mut buffer = [0u16; 1024];
    unsafe { GetVolumeNameForVolumeMountPointW(PCWSTR(path.as_ptr()), &mut buffer) }
        .ok()
        .map(|()| wide_to_string(&buffer))
        .filter(|text| !text.is_empty())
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

fn win32_code(error: &::windows::core::Error) -> u32 {
    (error.code().0 as u32) & 0xFFFF
}

#[cfg(windows)]
fn volume_mount_paths(volume_name: &str) -> Result<Vec<String>, u32> {
    use ::windows::Win32::Storage::FileSystem::GetVolumePathNamesForVolumeNameW;

    let wide = wide(volume_name);
    let mut length = 0u32;
    let first =
        unsafe { GetVolumePathNamesForVolumeNameW(PCWSTR(wide.as_ptr()), None, &mut length) };
    if let Err(error) = first {
        let code = win32_code(&error);
        if code != 234 {
            return Err(code);
        } // ERROR_MORE_DATA is the buffer size probe.
    }
    read_mount_path_buffer(length, |buffer, required| {
        unsafe {
            GetVolumePathNamesForVolumeNameW(PCWSTR(wide.as_ptr()), Some(buffer), required)
        }
        .map_err(|error| win32_code(&error))
    })
}

// Mounts may change between the size probe and the read. Only retry confirmed growth.
fn read_mount_path_buffer(
    mut required: u32,
    mut read: impl FnMut(&mut [u16], &mut u32) -> Result<(), u32>,
) -> Result<Vec<String>, u32> {
    const ERROR_MORE_DATA: u32 = 234;
    const ERROR_INVALID_DATA: u32 = 13;
    if required == 0 {
        return Ok(Vec::new());
    }
    for _ in 0..3 {
        if required > 1024 * 1024 {
            return Err(ERROR_INVALID_DATA);
        }
        let mut buffer = vec![0u16; required as usize + 1];
        match read(&mut buffer, &mut required) {
            Ok(()) => return Ok(multi_string(&buffer)),
            Err(ERROR_MORE_DATA) if required as usize > buffer.len() => continue,
            Err(code) => return Err(code),
        }
    }
    Err(ERROR_MORE_DATA)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn mount_paths_retry_when_mounts_grow_after_size_probe() {
        let calls = Cell::new(0);
        let paths = read_mount_path_buffer(4, |buffer, required| {
            calls.set(calls.get() + 1);
            if calls.get() == 1 {
                *required = 16;
                return Err(234);
            }
            assert!(buffer.len() >= 16);
            let data: Vec<u16> = "C:\\mount\\\0\0".encode_utf16().collect();
            buffer[..data.len()].copy_from_slice(&data);
            Ok(())
        });
        assert_eq!(calls.get(), 2);
        assert_eq!(paths.unwrap(), [r"C:\mount\"]);
    }

    #[test]
    fn mount_path_buffer_stops_on_no_growth_or_repeated_growth() {
        assert_eq!(read_mount_path_buffer(4, |_, _| Err(234)), Err(234));
        assert_eq!(read_mount_path_buffer(4, |_, _| Err(5)), Err(5));
        let calls = Cell::new(0);
        assert_eq!(
            read_mount_path_buffer(4, |buffer, required| {
                calls.set(calls.get() + 1);
                *required = buffer.len() as u32 + 1;
                Err(234)
            }),
            Err(234)
        );
        assert_eq!(calls.get(), 3);
        assert_eq!(
            read_mount_path_buffer(4, |_, required| {
                *required = 1024 * 1024 + 1;
                Err(234)
            }),
            Err(13)
        );
    }

    #[test]
    fn find_first_failure_does_not_skip_logical_drive_inventory() {
        let (items, code) = enumerate_inventory(
            |_, errors| {
                let fault = walk_guids::<()>(
                    Err(5),
                    |_| unreachable!(),
                    |_| unreachable!(),
                    |_| unreachable!(),
                )
                .unwrap_err();
                errors.push(fault);
            },
            || Ok(1 << 2),
            |_| Some("local"),
        );
        assert_eq!(items[0].drive_letters, ["C:"]);
        assert_eq!(
            code.as_deref(),
            Some("FS_VOLUME_ENUMERATION_FAILED:FIND_FIRST:5")
        );
    }

    #[test]
    fn find_next_failure_keeps_discovered_guids_and_closes_native_handle() {
        let closed = Cell::new(false);
        let (items, code) = enumerate_inventory(
            |items, errors| {
                let fault = walk_guids(
                    Ok((42, "first-guid".to_string())),
                    |_| Err(5),
                    |handle| {
                        assert_eq!(handle, 42);
                        closed.set(true);
                    },
                    |id| {
                        items.push(VolumeEntry {
                            probe_path: id.clone(),
                            id,
                            identity_kind: "volume_guid",
                            mount_paths: vec![],
                            mount_paths_error_code: None,
                            drive_letters: vec![],
                            drive_type: "local",
                        })
                    },
                )
                .unwrap_err();
                errors.push(fault);
            },
            || Ok(1 << 2),
            |_| Some("local"),
        );
        assert!(closed.get());
        assert_eq!(items[0].id, "first-guid");
        assert_eq!(items[1].drive_letters, ["C:"]);
        assert_eq!(
            code.as_deref(),
            Some("FS_VOLUME_ENUMERATION_FAILED:FIND_NEXT:5")
        );
    }

    #[test]
    fn get_logical_drives_failure_preserves_guid_inventory() {
        let (items, code) = enumerate_inventory(
            |items, _| {
                items.push(VolumeEntry {
                    id: "first-guid".into(),
                    probe_path: "first-guid".into(),
                    identity_kind: "volume_guid",
                    mount_paths: vec![],
                    mount_paths_error_code: None,
                    drive_letters: vec![],
                    drive_type: "local",
                })
            },
            || Err(5),
            |_| unreachable!(),
        );
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "first-guid");
        assert_eq!(
            code.as_deref(),
            Some("FS_VOLUME_ENUMERATION_FAILED:GET_LOGICAL_DRIVES:5")
        );
    }
}
