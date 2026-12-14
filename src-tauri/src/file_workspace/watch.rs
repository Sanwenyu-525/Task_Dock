//! 目录变更监听（Windows `ReadDirectoryChangesW`）。
//!
//! 为什么需要它：`dir_signature` 只读目录自身的 `mtime`，**外部程序原地改写文件内容
//! 不会改变父目录的 mtime**（大小、修改时间都只落在文件上），前端轮询因此看不到变化。
//! 目录条目新增/删除/改名才会动父目录时间戳，这正好是「外部应用保存/覆盖」场景的盲区。
//!
//! 设计约束（与 P1 要求逐条对应）：
//! - **不按 Tab 起线程**：注册表按规范化路径去重，同一目录多个分栏共用一个监听线程；
//! - **有并发上限**：超过 `MAX_WATCHERS` 时 `touch` 返回 false，前端退回轮询（不排队、
//!   不阻塞调用方）；
//! - **生命周期随「有人还在问」**：每轮 `fs_dir_signature`（可见分栏的轮询入口）刷新
//!   `last_touch`；`IDLE_TTL_MS` 内无人问就自行退出并释放句柄与事件；
//! - **统一退订**：只有一个退出路径（线程自己收尾），不依赖调用方成对调用；
//! - **失败不放大**：打开目录失败、API 失败只退化为「没有事件」，轮询仍在工作。
//!
//! 事件只表示「这个目录可能变了」，前端收到后整体重载目录；不做增量、不猜测具体条目。

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use tauri::{AppHandle, Emitter};

use crate::util::time::now_ms;

/// 目录内容变化事件（前端 `dirCache` 唯一订阅点）。
pub const EVENT_DIR_CHANGED: &str = "fs-dir-changed";
/// 同时存活的最大监听数：超出后由轮询兜底（每分栏一个监听在 6 分栏时可轻易破百）。
pub const MAX_WATCHERS: usize = 48;
/// 超过这个时间没有 `touch` 就退出：可见分栏每 4s 轮询一次，90s 足够容忍短暂卡顿。
pub const IDLE_TTL_MS: u64 = 90_000;

struct Watcher {
    last_touch: Arc<AtomicU64>,
}

fn registry() -> &'static Mutex<HashMap<String, Watcher>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Watcher>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 本模块的 `last_touch` 用 `AtomicU64`，`now_ms` 返回 `i64`：统一在这里转一次，
/// 避免每个调用点各写一个 `as u64`。
fn now_ms_u64() -> u64 {
    now_ms() as u64
}

/// 注册表键：小写 + 去掉尾部路径分隔符（Windows 路径大小写不敏感）。
pub(crate) fn normalize_key(path: &str) -> String {
    let trimmed = path.trim_end_matches(['\\', '/']);
    if trimmed.is_empty() {
        path.to_lowercase()
    } else {
        trimmed.to_lowercase()
    }
}

/// 还能不能再开一个监听（纯函数，便于单测覆盖上限语义）。
pub(crate) fn watcher_budget_available(current: usize) -> bool {
    current < MAX_WATCHERS
}

/// 是否已经闲置超过 TTL（纯函数）。
pub(crate) fn is_idle(last_touch_ms: u64, now_ms: u64) -> bool {
    now_ms.saturating_sub(last_touch_ms) >= IDLE_TTL_MS
}

#[cfg(any(windows, test))]
#[derive(Default)]
struct ChangeThrottle {
    next_emit_ms: u64,
    pending: bool,
}

#[cfg(any(windows, test))]
impl ChangeThrottle {
    fn wait_ms(&self, now: u64, idle_slice_ms: u32) -> u32 {
        if self.pending {
            self.next_emit_ms
                .saturating_sub(now)
                .min(u64::from(idle_slice_ms)) as u32
        } else {
            idle_slice_ms
        }
    }

    fn should_emit(&mut self, now: u64, changed: bool) -> bool {
        self.pending |= changed;
        if !self.pending || now < self.next_emit_ms {
            return false;
        }
        self.pending = false;
        self.next_emit_ms = now.saturating_add(200);
        true
    }
}

/// 让某个目录的监听继续存活（不存在则在预算内新建）。
///
/// 返回 `true` 表示当前有监听在工作；`false` 表示退回轮询（预算用尽或平台不支持）。
pub fn touch(app: &AppHandle, path: &Path) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let display = path.to_string_lossy().into_owned();
    let key = normalize_key(&display);
    if key.is_empty() {
        return false;
    }
    // 只监听目录：文件路径直接退回轮询，不为打不开的句柄起线程。
    if !path.is_dir() {
        return false;
    }
    let now = now_ms_u64();
    // 新建线程所需的数据在锁内准备好；线程启动放到锁外，避免持锁做系统调用。
    let spawn = {
        let mut map = match registry().lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(existing) = map.get(&key) {
            existing.last_touch.store(now, Ordering::Relaxed);
            return true;
        }
        if !watcher_budget_available(map.len()) {
            return false;
        }
        let last_touch = Arc::new(AtomicU64::new(now));
        map.insert(
            key.clone(),
            Watcher {
                last_touch: Arc::clone(&last_touch),
            },
        );
        (last_touch, display)
    };
    let (last_touch, display) = spawn;
    let app = app.clone();
    let dir = path.to_path_buf();
    let thread_key = key.clone();
    let fallback_key = key.clone();
    let fallback_touch = Arc::clone(&last_touch);
    std::thread::Builder::new()
        .name("fw-dir-watch".to_string())
        .spawn(move || {
            run(&app, &display, &dir, &last_touch);
            release(&thread_key, &last_touch);
        })
        .map(|_| true)
        .unwrap_or_else(|_| {
            // 线程都建不出来：撤掉登记，退回轮询（不能让注册表留下永不更新的僵尸项）。
            release(&fallback_key, &fallback_touch);
            false
        })
}

fn release(key: &str, last_touch: &Arc<AtomicU64>) {
    let mut map = match registry().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    // 只删自己那一份：同一路径可能已经被新一轮 touch 重新登记（旧线程收尾很慢时）。
    let same = map
        .get(key)
        .map(|entry| Arc::ptr_eq(&entry.last_touch, last_touch))
        .unwrap_or(false);
    if same {
        map.remove(key);
    }
}

/// 诊断用：当前存活监听数。
pub fn active_watchers() -> usize {
    registry()
        .lock()
        .map(|map| map.len())
        .unwrap_or_else(|poisoned| poisoned.into_inner().len())
}

#[cfg(windows)]
fn run(app: &AppHandle, display: &str, dir: &Path, last_touch: &AtomicU64) {
    run_worker(
        dir,
        last_touch,
        || {
            let _ = app.emit(
                EVENT_DIR_CHANGED,
                serde_json::json!({ "path": display, "at": now_ms_u64() }),
            );
        },
        || {},
    );
}

#[cfg(windows)]
fn watch_completion_invalidates(stopping: bool, completion: Result<u32, u32>) -> bool {
    use windows_sys::Win32::Foundation::ERROR_NOTIFY_ENUM_DIR;

    // Success includes zero bytes when Windows drops individual change records.
    !stopping && matches!(completion, Ok(_) | Err(ERROR_NOTIFY_ENUM_DIR))
}

#[cfg(windows)]
fn run_worker(dir: &Path, last_touch: &AtomicU64, emit_change: impl Fn(), on_armed: impl Fn()) {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
        FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_ATTRIBUTES, FILE_NOTIFY_CHANGE_CREATION,
        FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE,
        FILE_NOTIFY_CHANGE_SIZE, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Threading::{CreateEventW, ResetEvent, WaitForSingleObject};
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

    const BUFFER_BYTES: usize = 16 * 1024;
    const FILTER: u32 = FILE_NOTIFY_CHANGE_FILE_NAME
        | FILE_NOTIFY_CHANGE_DIR_NAME
        | FILE_NOTIFY_CHANGE_LAST_WRITE
        | FILE_NOTIFY_CHANGE_SIZE
        | FILE_NOTIFY_CHANGE_CREATION
        | FILE_NOTIFY_CHANGE_ATTRIBUTES;
    /// 等待窗口：到期只用来复查 TTL，不会取消已挂起的读。
    const WAIT_SLICE_MS: u32 = 2_000;

    let wide = |path: &Path| -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let dir_wide = wide(dir);
    // 目录句柄必须带 FILE_FLAG_BACKUP_SEMANTICS 才能打开目录。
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
    let watch_started = std::time::Instant::now();
    let elapsed_ms = || watch_started.elapsed().as_millis() as u64;
    let mut throttle = ChangeThrottle::default();

    loop {
        if is_idle(last_touch.load(Ordering::Relaxed), now_ms_u64()) {
            break;
        }
        unsafe { ResetEvent(event) };
        let started = unsafe {
            ReadDirectoryChangesW(
                handle,
                buffer.as_mut_ptr().cast::<c_void>(),
                buffer.len() as u32,
                0,
                FILTER,
                std::ptr::null_mut(),
                &mut overlapped,
                None,
            )
        };
        if started == 0 {
            // 句柄失效（目录被删/卷卸载）：退出，前端轮询会发现 DIR_MISSING。
            break;
        }
        on_armed();
        let stopping = loop {
            // 已有被合并的变更时在窗口到期即醒来，不等下一次写入。
            let wait_ms = throttle.wait_ms(elapsed_ms(), WAIT_SLICE_MS);
            match unsafe { WaitForSingleObject(event, wait_ms) } {
                WAIT_OBJECT_0 => break false,
                WAIT_TIMEOUT => {
                    if is_idle(last_touch.load(Ordering::Relaxed), now_ms_u64()) {
                        break true;
                    }
                    if throttle.should_emit(elapsed_ms(), false) {
                        emit_change();
                    }
                }
                _ => break true,
            }
        };
        if stopping {
            // Requesting cancellation does not complete the read, and a normal
            // completion can win the race. Collect its result in either case.
            unsafe { CancelIoEx(handle, &overlapped) };
        }
        let mut transferred = 0u32;
        // The event is manual-reset and both handles remain live here. Wait on
        // this dedicated watcher thread before reusing or dropping the buffer.
        let ok = unsafe { GetOverlappedResult(handle, &overlapped, &mut transferred, 1) };
        let completion = if ok == 0 {
            Err(unsafe { GetLastError() })
        } else {
            Ok(transferred)
        };
        if !watch_completion_invalidates(stopping, completion) {
            // 已停止或目录读失败：退出，交给轮询的 DIR_MISSING 判定。
            break;
        }
        // Windows reports lost change details as ERROR_NOTIFY_ENUM_DIR or a
        // successful zero-byte completion. Both still invalidate the listing.
        // The consumer re-lists the directory; it does not need individual records.
        if throttle.should_emit(elapsed_ms(), true) {
            emit_change();
        }
    }

    unsafe {
        CloseHandle(event);
        CloseHandle(handle);
    }
}

#[cfg(not(windows))]
fn run(_app: &AppHandle, _display: &str, _dir: &Path, _last_touch: &AtomicU64) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_is_case_insensitive_and_trailing_separator_free() {
        assert_eq!(normalize_key(r"D:\Work\Docs\"), r"d:\work\docs");
        assert_eq!(normalize_key(r"d:\work\docs"), r"d:\work\docs");
        assert_eq!(normalize_key(r"\\server\share\"), r"\\server\share");
    }

    #[cfg(windows)]
    #[test]
    fn lost_watch_details_invalidate_without_resurrecting_a_stopping_watcher() {
        use windows_sys::Win32::Foundation::{
            ERROR_ACCESS_DENIED, ERROR_NOTIFY_ENUM_DIR, ERROR_OPERATION_ABORTED,
        };

        for completion in [Ok(34), Ok(0), Err(ERROR_NOTIFY_ENUM_DIR)] {
            assert!(watch_completion_invalidates(false, completion));
            assert!(!watch_completion_invalidates(true, completion));
        }
        for error in [ERROR_ACCESS_DENIED, ERROR_OPERATION_ABORTED] {
            assert!(!watch_completion_invalidates(false, Err(error)));
            assert!(!watch_completion_invalidates(true, Err(error)));
        }
    }

    #[test]
    fn final_change_is_emitted_at_window_end_without_a_new_write() {
        let mut gate = ChangeThrottle::default();
        assert_eq!(gate.wait_ms(0, 2_000), 2_000);
        assert!(gate.should_emit(0, true));
        assert!(!gate.should_emit(30, true));
        assert!(!gate.should_emit(150, true));
        assert_eq!(gate.wait_ms(150, 2_000), 50);
        assert!(!gate.should_emit(199, false));
        assert!(gate.should_emit(200, false));
        assert_eq!(gate.wait_ms(200, 2_000), 2_000);
        assert!(!gate.should_emit(400, false));
        assert!(gate.should_emit(401, true));
    }

    #[test]
    fn budget_refuses_after_cap() {
        assert!(watcher_budget_available(0));
        assert!(watcher_budget_available(MAX_WATCHERS - 1));
        assert!(!watcher_budget_available(MAX_WATCHERS));
        assert!(!watcher_budget_available(MAX_WATCHERS + 3));
    }

    #[test]
    fn idle_is_strictly_ttl_based() {
        let now = 1_000_000u64;
        assert!(!is_idle(now - IDLE_TTL_MS + 1, now));
        assert!(is_idle(now - IDLE_TTL_MS, now));
        assert!(is_idle(0, now));
    }

    #[cfg(windows)]
    #[test]
    fn worker_notifies_for_file_creation_then_exits_after_idle() {
        use std::sync::mpsc::sync_channel;
        use std::time::Duration;

        struct Fixture {
            dir: std::path::PathBuf,
            file: std::path::PathBuf,
        }
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(&self.file);
                let _ = std::fs::remove_dir(&self.dir);
            }
        }

        let dir = std::env::temp_dir().join(format!("taskdock-watch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).expect("create isolated watcher directory");
        let fixture = Fixture {
            file: dir.join("change.txt"),
            dir,
        };
        let last_touch = Arc::new(AtomicU64::new(now_ms_u64()));
        let worker_touch = Arc::clone(&last_touch);
        let worker_dir = fixture.dir.clone();
        let (armed_tx, armed_rx) = sync_channel(1);
        let (change_tx, change_rx) = sync_channel(1);
        let (done_tx, done_rx) = sync_channel(1);
        let worker = std::thread::spawn(move || {
            run_worker(
                &worker_dir,
                &worker_touch,
                || {
                    let _ = change_tx.try_send(());
                },
                || {
                    let _ = armed_tx.try_send(());
                },
            );
            let _ = done_tx.send(());
        });
        let wait = Duration::from_secs(10);
        let notification = (|| {
            armed_rx
                .recv_timeout(wait)
                .map_err(|err| format!("initial arm: {err}"))?;
            std::fs::write(&fixture.file, b"watcher fixture")
                .map_err(|err| format!("fixture write: {err}"))?;
            change_rx
                .recv_timeout(wait)
                .map_err(|err| format!("change notification: {err}"))?;
            armed_rx
                .recv_timeout(wait)
                .map_err(|err| format!("rearm after notification: {err}"))
        })();

        last_touch.store(now_ms_u64().saturating_sub(IDLE_TTL_MS), Ordering::Relaxed);
        done_rx
            .recv_timeout(wait)
            .expect("idle worker must exit without another write");
        worker.join().expect("watcher worker must not panic");
        notification.expect("real directory change must notify before idle shutdown");
    }
}
