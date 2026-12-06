//! 跨进程变更提示：只唤醒桌面重新读库，不传操作、身份或业务载荷。
//! Windows 使用会话内、按真实数据库路径隔离的自动重置事件；闲置时阻塞等待。
//! 提示可合并/丢失，既有游标同步仍负责补漏，通知失败不得影响 CLI 结果。

use super::{set_emitter, AgentOperation, OPERATION_EVENT};
use crate::db::Db;
use std::sync::Arc;

#[cfg(windows)]
const DIRTY_EVENT: &str = "agent-operations-dirty";

pub fn init_event_emitter(app: &tauri::AppHandle, db: &Db) {
    let emitter_app = app.clone();
    set_emitter(Arc::new(move |operation: AgentOperation| {
        let _ = tauri::Emitter::emit(&emitter_app, OPERATION_EVENT, &operation);
    }));
    #[cfg(windows)]
    if let Some(path) = db.path() {
        use tauri::Manager;
        let signal_app = app.clone();
        match windows::Listener::start(path, move || {
            let _ = tauri::Emitter::emit(&signal_app, DIRTY_EVENT, ());
        }) {
            Ok(listener) => {
                app.manage(listener);
            }
            Err(error) => tracing::warn!(%error, "Agent 跨进程提示不可用，沿用游标补漏"),
        }
    }
    #[cfg(not(windows))]
    let _ = db;
}

pub fn shutdown_event_emitter(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        use tauri::Manager;
        if let Some(listener) = app.try_state::<windows::Listener>() {
            listener.stop();
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

pub(super) fn notify(db: &Db) {
    #[cfg(windows)]
    if let Some(path) = db.path() {
        windows::notify(path);
    }
    #[cfg(not(windows))]
    let _ = db;
}

#[cfg(all(test, windows))]
#[path = "dirty_signal_tests.rs"]
mod tests;

#[cfg(windows)]
mod windows {
    use sha2::{Digest, Sha256};
    use std::io;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::Path;
    use std::ptr;
    use std::sync::{Arc, Mutex};
    use std::thread::{self, JoinHandle};
    use windows_sys::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{
        CreateEventW, OpenEventW, SetEvent, WaitForMultipleObjects, EVENT_MODIFY_STATE, INFINITE,
    };

    fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
        if handle.is_null() {
            Err(io::Error::last_os_error())
        } else {
            Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
        }
    }

    pub(super) fn name(path: &Path) -> io::Result<Vec<u16>> {
        // canonicalize 解析相对路径、..、junction 与扩展路径前缀；大小写按 Windows 合并。
        let path = std::fs::canonicalize(path)?;
        let path = path.to_string_lossy().to_lowercase().replace('/', "\\");
        let digest = Sha256::digest(path.as_bytes());
        Ok(format!("Local\\TaskDock.AgentOperations.{digest:x}")
            .encode_utf16()
            .chain(Some(0))
            .collect())
    }

    // 使用桌面进程令牌的默认 DACL，不继承句柄。具名对象只传无载荷的唤醒信号。
    fn create(name: *const u16, manual_reset: bool) -> io::Result<OwnedHandle> {
        owned(unsafe { CreateEventW(ptr::null(), manual_reset.into(), 0, name) })
    }

    pub(super) fn notify(path: &Path) {
        let Ok(name) = name(path) else {
            return;
        };
        // CLI 只打开现有对象：桌面未运行时不创建对象、不起线程、不重试。
        let handle = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
        if let Ok(event) = owned(handle) {
            unsafe { SetEvent(event.as_raw_handle()) };
        }
    }

    pub(super) struct Listener {
        stop: Arc<OwnedHandle>,
        worker: Mutex<Option<JoinHandle<()>>>,
    }

    impl Listener {
        pub(super) fn start(path: &Path, dirty: impl Fn() + Send + 'static) -> io::Result<Self> {
            let wait_event = create(name(path)?.as_ptr(), false)?;
            // 每个监听器独享退出事件，不能让同库的另一等待者吃掉退出唤醒。
            let stop = Arc::new(create(ptr::null(), true)?);
            let wait_stop = stop.clone();
            let worker = thread::Builder::new()
                .name("agent-operation-dirty".into())
                .spawn(move || {
                    let handles = [wait_stop.as_raw_handle(), wait_event.as_raw_handle()];
                    // stop 排在首位：两个对象同时就绪也先退出，不再广播。
                    while unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) }
                        == WAIT_OBJECT_0 + 1
                    {
                        dirty();
                    }
                })?;
            Ok(Self {
                stop,
                worker: Mutex::new(Some(worker)),
            })
        }

        pub(super) fn stop(&self) {
            unsafe { SetEvent(self.stop.as_raw_handle()) };
            if let Some(worker) = self.worker.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = worker.join();
            }
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            self.stop();
        }
    }
}
