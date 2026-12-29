//! 小说来源目录监听：Windows `ReadDirectoryChangesW`，只把可能相关的变化通知调度线程。
//!
//! 独立于 `file_workspace::watch`，避免改变文件工作区的共享监听行为；
//! 监听线程不读正文、不做扫描，只向自动扫描协调线程发送 root_id。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;

use super::super::scan::is_excluded;

#[derive(Debug, Clone)]
pub(super) struct WatchSpec {
    pub root_id: String,
    pub folder_path: PathBuf,
    pub recursive: bool,
    pub max_depth: i64,
    pub include_extensions: Vec<String>,
    pub include_hidden: bool,
    pub exclude_patterns: Vec<String>,
}

/// 启动单个来源根的监听线程；平台不支持或线程创建失败返回 false，调用方退化为打开时扫描。
pub(super) fn spawn(spec: WatchSpec, tx: Sender<String>, stop: std::sync::Arc<AtomicBool>) -> bool {
    if !cfg!(windows) {
        return false;
    }
    std::thread::Builder::new()
        .name("novel-source-watch".into())
        .spawn(move || run_watch(spec, tx, stop))
        .is_ok()
}

fn path_is_relevant(relative_path: &str, spec: &WatchSpec) -> bool {
    let normalized = relative_path.replace('\\', "/");
    let segments: Vec<&str> = normalized
        .trim_matches('/')
        .split('/')
        .filter(|segment| !segment.is_empty())
        .collect();
    if segments.is_empty() {
        return true;
    }
    if !spec.include_hidden && segments.iter().any(|segment| segment.starts_with('.')) {
        return false;
    }
    if segments.len() > (spec.max_depth as usize).saturating_add(1) {
        return false;
    }
    let file_name = segments.last().copied().unwrap_or_default();
    if is_excluded(&spec.exclude_patterns, file_name, &normalized) {
        return false;
    }
    match file_name.rsplit_once('.') {
        Some((_, ext)) if !ext.is_empty() => spec
            .include_extensions
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(ext)),
        // 目录没有扩展名；目录新增/改名可能带入若干文本文件，必须触发一次扫描。
        _ => true,
    }
}

fn parse_notifications(buffer: &[u8], transferred: usize) -> Vec<(u32, String)> {
    let bytes = &buffer[..transferred.min(buffer.len())];
    let mut out = Vec::new();
    let mut offset = 0usize;
    while offset + 12 <= bytes.len() {
        let next = u32::from_ne_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
        let action = u32::from_ne_bytes(bytes[offset + 4..offset + 8].try_into().unwrap());
        let name_len =
            u32::from_ne_bytes(bytes[offset + 8..offset + 12].try_into().unwrap()) as usize;
        let name_start = offset + 12;
        if name_len % 2 != 0 || name_start + name_len > bytes.len() {
            break;
        }
        let units: Vec<u16> = bytes[name_start..name_start + name_len]
            .chunks_exact(2)
            .map(|chunk| u16::from_ne_bytes([chunk[0], chunk[1]]))
            .collect();
        let name = String::from_utf16_lossy(&units)
            .trim_end_matches('\0')
            .to_string();
        out.push((action, name));
        if next == 0 || offset + next >= bytes.len() {
            break;
        }
        offset += next;
    }
    out
}

fn buffer_is_relevant(buffer: &[u8], transferred: usize, spec: &WatchSpec) -> bool {
    let notifications = parse_notifications(buffer, transferred);
    // 0 字节或缓冲区溢出已在调用方视为整体失效；解析不到记录也保守触发。
    notifications.is_empty()
        || notifications
            .iter()
            .any(|(_, path)| path_is_relevant(path, spec))
}

#[cfg(windows)]
fn run_watch(spec: WatchSpec, tx: Sender<String>, stop: std::sync::Arc<AtomicBool>) {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_NOTIFY_ENUM_DIR, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
        WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
        FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_CREATION, FILE_NOTIFY_CHANGE_DIR_NAME,
        FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Threading::{CreateEventW, ResetEvent, WaitForSingleObject};
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

    const BUFFER_BYTES: usize = 16 * 1024;
    const FILTER: u32 = FILE_NOTIFY_CHANGE_FILE_NAME
        | FILE_NOTIFY_CHANGE_DIR_NAME
        | FILE_NOTIFY_CHANGE_LAST_WRITE
        | FILE_NOTIFY_CHANGE_SIZE
        | FILE_NOTIFY_CHANGE_CREATION;

    let wide = |path: &std::path::Path| -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let dir_wide = wide(&spec.folder_path);
    let handle = unsafe {
        CreateFileW(
            dir_wide.as_ptr(),
            FILE_LIST_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return;
    }
    let event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
    if event.is_null() {
        unsafe { CloseHandle(handle) };
        return;
    }
    let mut buffer = vec![0u8; BUFFER_BYTES];
    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    overlapped.hEvent = event;

    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        unsafe { ResetEvent(event) };
        let started = unsafe {
            ReadDirectoryChangesW(
                handle,
                buffer.as_mut_ptr().cast::<c_void>(),
                buffer.len() as u32,
                i32::from(spec.recursive),
                FILTER,
                std::ptr::null_mut(),
                &mut overlapped,
                None,
            )
        };
        if started == 0 {
            break;
        }
        let mut stopping = false;
        loop {
            match unsafe { WaitForSingleObject(event, 200) } {
                WAIT_OBJECT_0 => break,
                WAIT_TIMEOUT => {
                    if stop.load(Ordering::Relaxed) {
                        stopping = true;
                        break;
                    }
                }
                _ => {
                    stopping = true;
                    break;
                }
            }
        }
        if stopping {
            unsafe { CancelIoEx(handle, &overlapped) };
        }
        let mut transferred = 0u32;
        let ok = unsafe { GetOverlappedResult(handle, &overlapped, &mut transferred, 1) };
        if stopping {
            break;
        }
        if ok == 0 {
            let error = unsafe { GetLastError() };
            if error == ERROR_NOTIFY_ENUM_DIR {
                let _ = tx.send(spec.root_id.clone());
            }
            break;
        }
        if transferred == 0 || buffer_is_relevant(&buffer, transferred as usize, &spec) {
            let _ = tx.send(spec.root_id.clone());
        }
    }

    unsafe {
        CloseHandle(event);
        CloseHandle(handle);
    }
}

#[cfg(not(windows))]
fn run_watch(_spec: WatchSpec, _tx: Sender<String>, _stop: std::sync::Arc<AtomicBool>) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> WatchSpec {
        WatchSpec {
            root_id: "r".into(),
            folder_path: PathBuf::from(r"D:\book"),
            recursive: true,
            max_depth: 8,
            include_extensions: vec!["txt".into(), "md".into()],
            include_hidden: false,
            exclude_patterns: vec!["*.bak".into()],
        }
    }

    fn notification(name: &str, next: u32) -> Vec<u8> {
        let units: Vec<u16> = name.encode_utf16().collect();
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&next.to_ne_bytes());
        bytes.extend_from_slice(&1u32.to_ne_bytes());
        bytes.extend_from_slice(&((units.len() * 2) as u32).to_ne_bytes());
        for unit in units {
            bytes.extend_from_slice(&unit.to_ne_bytes());
        }
        bytes
    }

    #[test]
    fn relevant_paths_include_text_and_directories_only() {
        let spec = spec();
        assert!(path_is_relevant("chapter.txt", &spec));
        assert!(path_is_relevant("卷一/新目录", &spec));
        assert!(path_is_relevant("notes/outline.md", &spec));
        assert!(!path_is_relevant("skip.pdf", &spec));
        assert!(!path_is_relevant(".hidden/chapter.txt", &spec));
        assert!(!path_is_relevant("draft.bak", &spec));
        assert!(!path_is_relevant("a/b/c/d/e/f/g/h/i/j/chapter.txt", &spec));
    }

    #[test]
    fn notification_buffer_filters_irrelevant_records() {
        let spec = spec();
        let relevant = notification("chapter.txt", 0);
        let irrelevant = notification("cover.png", 0);
        assert!(buffer_is_relevant(&relevant, relevant.len(), &spec));
        assert!(!buffer_is_relevant(&irrelevant, irrelevant.len(), &spec));

        let first = notification("cover.png", 0);
        let second = notification("chapter.txt", 0);
        let mut chained = notification("cover.png", first.len() as u32);
        chained.extend_from_slice(&second);
        assert!(buffer_is_relevant(&chained, chained.len(), &spec));
        assert!(buffer_is_relevant(&[], 0, &spec));
    }
}
