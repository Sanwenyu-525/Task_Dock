//! 桌面前台监听：`EVENT_SYSTEM_FOREGROUND` 事件钩子（进程外），只回答一个问题——
//! 「桌面现在是否在前台」。前台窗口的根为 Progman / WorkerW 即桌面前台，与插件
//! 判定是否转发鼠标用的是同一条规则。
//!
//! 变化时发 [`super::EVENT_VISIBILITY`]，由事件驱动，不做定时轮询。钩子回调只做
//! 判定与线程消息投递，真正发事件在监听线程的消息循环里执行。

use tauri::Emitter;

/// 根窗口类名是否属于桌面（WorkerW 在不同 Windows 版本里层级不同，按类名兼容）。
pub fn is_desktop_root_class(class: &str) -> bool {
    class == "Progman" || class == "WorkerW"
}

/// 去闸：只在取值变化时产出，避免前台切换抖动时重复发事件。
#[derive(Debug, Default)]
pub struct VisibilityGate {
    current: Option<bool>,
}

impl VisibilityGate {
    pub fn next(&mut self, value: bool) -> Option<bool> {
        if self.current == Some(value) {
            return None;
        }
        self.current = Some(value);
        Some(value)
    }
}

fn publish(app: &tauri::AppHandle, desktop_foreground: bool) {
    super::set_desktop_foreground(desktop_foreground);
    let _ = app.emit(
        super::EVENT_VISIBILITY,
        serde_json::json!({ "desktop_foreground": desktop_foreground }),
    );
}

#[cfg(windows)]
mod imp {
    use std::sync::mpsc;
    use std::sync::Mutex;
    use std::thread::JoinHandle;
    use std::time::Duration;

    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetAncestor, GetClassNameW, GetForegroundWindow, GetMessageW,
        PeekMessageW, PostThreadMessageW, TranslateMessage, UnhookWindowsHookEx,
        EVENT_SYSTEM_FOREGROUND, GA_ROOT, MSG, PM_NOREMOVE, WINEVENT_OUTOFCONTEXT, WM_QUIT,
    };

    use super::{is_desktop_root_class, publish, VisibilityGate};

    const MSG_VISIBILITY: u32 = 0x8001;

    static GATE: Mutex<VisibilityGate> = Mutex::new(VisibilityGate { current: None });
    static APP: Mutex<Option<AppHandle>> = Mutex::new(None);

    pub struct ForegroundWatcher {
        thread_id: u32,
        join: Option<JoinHandle<()>>,
    }

    impl ForegroundWatcher {
        pub fn start(app: AppHandle) -> Result<Self, String> {
            let (tx, rx) = mpsc::channel::<Result<u32, String>>();
            let join = std::thread::Builder::new()
                .name("taskdock-layer-visibility".into())
                .spawn(move || watcher_thread(app, tx))
                .map_err(|error| format!("启动前台监听线程失败：{error}"))?;
            match rx.recv_timeout(Duration::from_secs(4)) {
                Ok(Ok(thread_id)) => Ok(ForegroundWatcher {
                    thread_id,
                    join: Some(join),
                }),
                Ok(Err(error)) => {
                    let _ = join.join();
                    Err(error)
                }
                Err(_) => {
                    let _ = join.join();
                    Err("前台监听线程启动超时".into())
                }
            }
        }

        pub fn stop(mut self) {
            unsafe {
                PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0);
            }
            if let Some(join) = self.join.take() {
                let _ = join.join();
            }
        }
    }

    unsafe fn root_is_desktop(hwnd: HWND) -> bool {
        if hwnd.is_null() {
            return false;
        }
        let root = GetAncestor(hwnd, GA_ROOT);
        let target = if root.is_null() { hwnd } else { root };
        let mut buffer = [0u16; 32];
        let len = GetClassNameW(target, buffer.as_mut_ptr(), buffer.len() as i32) as usize;
        is_desktop_root_class(&String::from_utf16_lossy(&buffer[..len.min(buffer.len())]))
    }

    unsafe extern "system" fn event_proc(
        _: HWINEVENTHOOK,
        _: u32,
        _: HWND,
        _: i32,
        _: i32,
        _: u32,
        _: u32,
    ) -> () {
        let value = root_is_desktop(GetForegroundWindow());
        let changed = GATE.lock().ok().and_then(|mut gate| gate.next(value));
        if let Some(value) = changed {
            let _ = PostThreadMessageW(GetCurrentThreadId(), MSG_VISIBILITY, value as usize, 0);
        }
    }

    fn watcher_thread(app: AppHandle, tx: mpsc::Sender<Result<u32, String>>) {
        unsafe {
            let hook = SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                std::ptr::null_mut(),
                Some(event_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );
            if hook.is_null() {
                let error = std::io::Error::last_os_error();
                let _ = tx.send(Err(format!("安装前台事件钩子失败：{error}")));
                return;
            }
            if let Ok(mut guard) = APP.lock() {
                *guard = Some(app.clone());
            }
            // 先建好本线程的消息队列再报告就绪，否则之后投递的退出消息会丢，线程停不下来。
            let mut msg = MSG::default();
            PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
            let _ = tx.send(Ok(GetCurrentThreadId()));
            // 初值不走钩子回调：先发布一次当前状态，页面据此决定是否运行定时器。
            let initial = root_is_desktop(GetForegroundWindow());
            GATE.lock().ok().and_then(|mut gate| gate.next(initial));
            publish(&app, initial);

            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                if msg.hwnd.is_null() && msg.message == MSG_VISIBILITY {
                    let value = msg.wParam != 0;
                    if let Some(app) = APP.lock().ok().and_then(|guard| guard.clone()) {
                        publish(&app, value);
                    }
                    continue;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            UnhookWindowsHookEx(hook);
        }
    }
}

#[cfg(windows)]
pub use imp::ForegroundWatcher;

#[cfg(not(windows))]
pub struct ForegroundWatcher;

#[cfg(not(windows))]
impl ForegroundWatcher {
    pub fn start(_: tauri::AppHandle) -> Result<Self, String> {
        Err("桌面层仅支持 Windows".into())
    }

    pub fn stop(self) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_root_classes_are_recognized_by_name() {
        assert!(is_desktop_root_class("Progman"));
        assert!(is_desktop_root_class("WorkerW"));
        assert!(!is_desktop_root_class("Shell_TrayWnd"));
        assert!(!is_desktop_root_class("WorkerWx"));
        assert!(!is_desktop_root_class(""));
    }

    #[test]
    fn gate_emits_only_on_change() {
        let mut gate = VisibilityGate::default();
        assert_eq!(gate.next(true), Some(true));
        assert_eq!(gate.next(true), None);
        assert_eq!(gate.next(false), Some(false));
        assert_eq!(gate.next(false), None);
        assert_eq!(gate.next(true), Some(true));
    }
}
