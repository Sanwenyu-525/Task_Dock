//! 全局键盘钩子（`WH_KEYBOARD_LL`）：Win 键 / Ctrl+Esc 唤起开始菜单、
//! Ctrl+Win+T 应急恢复原生任务栏。
//!
//! 钩子回调只做轻量判定：决定吞键/放行/注入 Win 键/投递动作消息；真正的
//! 窗口与任务栏操作由动作消息在钩子线程消息循环里执行（`on_hook_action`）。
//! 设计为可选能力：安装失败或用户关闭 `desktop_shell_win_key` 时壳层照常工作，
//! 只保留按钮唤起；忽略注入事件（`LLKHF_INJECTED`），避免与 `SendInput` 递归。

/// 钩子触发的动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HookAction {
    ToggleMenu,
    RestoreNative,
}

/// 一次按键的判定结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KeyDecision {
    /// true = 放行给系统；false = 吞掉该按键。
    pub pass: bool,
    /// 在放行当前按键前注入一次 Win 按下（组合键中途补发）。
    pub inject_win_down: bool,
    /// 吞掉当前 Win 抬起并注入一次 Win 抬起。
    pub inject_win_up: bool,
    pub action: Option<HookAction>,
}

impl KeyDecision {
    fn pass() -> Self {
        Self {
            pass: true,
            ..Default::default()
        }
    }
    fn swallow() -> Self {
        Self::default()
    }
    fn action(action: HookAction) -> Self {
        Self {
            action: Some(action),
            ..Default::default()
        }
    }
}

/// 纯状态机：把按键流转换为吞/放/注入/动作（可单测，不依赖 Win32）。
#[derive(Debug, Default)]
pub struct WinKeyFilter {
    /// 我们吞掉了 Win 按下，系统当前不知道 Win 处于按下状态。
    win_swallowed_down: bool,
    /// 吞键期间用户按了其它键（组合键），需要在 Win 抬起时补齐释放。
    chord_active: bool,
    /// 已向系统补发了 Win 按下。
    injected_win_down: bool,
    ctrl_down: bool,
    esc_swallowed: bool,
}

pub const VK_CONTROL: u32 = 0x11;
pub const VK_LCONTROL: u32 = 0xA2;
pub const VK_RCONTROL: u32 = 0xA3;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_LWIN: u32 = 0x5B;
pub const VK_RWIN: u32 = 0x5C;
pub const VK_T: u32 = 0x54;

impl WinKeyFilter {
    pub fn on_event(&mut self, vk: u32, down: bool, injected: bool) -> KeyDecision {
        if injected {
            return KeyDecision::pass();
        }
        match vk {
            VK_CONTROL | VK_LCONTROL | VK_RCONTROL => {
                self.ctrl_down = down;
                KeyDecision::pass()
            }
            VK_LWIN | VK_RWIN => self.on_win(down),
            VK_ESCAPE if self.ctrl_down && down => {
                self.esc_swallowed = true;
                KeyDecision::action(HookAction::ToggleMenu)
            }
            VK_ESCAPE if self.esc_swallowed && !down => {
                self.esc_swallowed = false;
                KeyDecision::swallow()
            }
            _ => self.on_other(vk, down),
        }
    }

    fn on_win(&mut self, down: bool) -> KeyDecision {
        if down {
            if !self.win_swallowed_down && !self.injected_win_down {
                self.win_swallowed_down = true;
                self.chord_active = false;
                return KeyDecision::swallow();
            }
            return KeyDecision::pass();
        }
        if self.win_swallowed_down {
            self.win_swallowed_down = false;
            if self.chord_active {
                self.chord_active = false;
                if self.injected_win_down {
                    self.injected_win_down = false;
                    return KeyDecision {
                        pass: false,
                        inject_win_up: true,
                        ..Default::default()
                    };
                }
                return KeyDecision::pass();
            }
            self.injected_win_down = false;
            return KeyDecision::action(HookAction::ToggleMenu);
        }
        KeyDecision::pass()
    }

    fn on_other(&mut self, vk: u32, down: bool) -> KeyDecision {
        if !down || !self.win_swallowed_down {
            return KeyDecision::pass();
        }
        if self.ctrl_down && vk == VK_T {
            self.chord_active = true;
            return KeyDecision::action(HookAction::RestoreNative);
        }
        self.chord_active = true;
        if !self.injected_win_down {
            self.injected_win_down = true;
            return KeyDecision {
                pass: true,
                inject_win_down: true,
                ..Default::default()
            };
        }
        KeyDecision::pass()
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::cell::RefCell;
    use std::mem::size_of;
    use std::sync::mpsc;
    use std::thread::JoinHandle;
    use std::time::Duration;

    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY,
        KEYEVENTF_KEYUP, VK_LWIN,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetMessageW, PeekMessageW, PostThreadMessageW,
        SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, KBDLLHOOKSTRUCT, LLKHF_INJECTED,
        MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN,
        WM_SYSKEYUP,
    };

    const MSG_TOGGLE_MENU: u32 = 0x8001;
    const MSG_RESTORE_NATIVE: u32 = 0x8002;

    // 回调在线程安装的低级钩子线程执行。只有握手确认后才开始拦截。
    thread_local! {
        static FILTER: RefCell<Option<WinKeyFilter>> = RefCell::new(None);
    }

    fn wait_for_startup(
        rx: mpsc::Receiver<Result<u32, String>>,
        join: JoinHandle<()>,
        timeout: Duration,
    ) -> Result<(u32, JoinHandle<()>), String> {
        match rx.recv_timeout(timeout) {
            Ok(Ok(thread_id)) => Ok((thread_id, join)),
            Ok(Err(error)) => {
                let _ = join.join();
                Err(error)
            }
            Err(_) => {
                drop(rx);
                drop(join);
                Err("键盘钩子线程启动超时".into())
            }
        }
    }

    pub struct KeyHook {
        thread_id: u32,
        join: Option<JoinHandle<()>>,
    }

    impl KeyHook {
        pub fn start(app: AppHandle) -> Result<Self, String> {
            let (tx, rx) = mpsc::sync_channel::<Result<u32, String>>(0);
            let join = std::thread::Builder::new()
                .name("taskdock-shell-hook".into())
                .spawn(move || hook_thread(app, tx))
                .map_err(|error| format!("启动键盘钩子线程失败：{error}"))?;
            let (thread_id, join) = wait_for_startup(rx, join, Duration::from_secs(4))?;
            Ok(KeyHook {
                thread_id,
                join: Some(join),
            })
        }

        pub fn stop(mut self) {
            unsafe {
                PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0);
            }
            if let Some(join) = self.join.take() {
                // 防止后续调用方误在动作线程同步停止自己。WM_QUIT 已投递。
                if should_join_hook_thread(self.thread_id, unsafe { GetCurrentThreadId() }) {
                    let _ = join.join();
                }
            }
        }
    }

    fn should_join_hook_thread(owner: u32, caller: u32) -> bool {
        owner != caller
    }

    #[cfg(test)]
    #[test]
    fn hook_thread_never_joins_itself() {
        assert!(!should_join_hook_thread(47, 47));
        assert!(should_join_hook_thread(47, 49));
    }

    fn send_win_key(down: bool) {
        let flags = if down {
            KEYEVENTF_EXTENDEDKEY
        } else {
            KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP
        };
        let mut input = INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_LWIN,
                    wScan: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        unsafe {
            SendInput(1, &mut input, size_of::<INPUT>() as i32);
        }
    }

    unsafe extern "system" fn ll_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code < 0 {
            return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
        }
        let kb = &*(lparam as *const KBDLLHOOKSTRUCT);
        let injected = (kb.flags & LLKHF_INJECTED) != 0;
        let down = matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
        let _ = matches!(wparam as u32, WM_KEYUP | WM_SYSKEYUP);
        let decision = FILTER.with(|filter| {
            filter
                .borrow_mut()
                .as_mut()
                .map(|filter| filter.on_event(kb.vkCode, down, injected))
                .unwrap_or_else(KeyDecision::pass)
        });
        if decision.inject_win_down {
            send_win_key(true);
        }
        if decision.inject_win_up {
            send_win_key(false);
        }
        if let Some(action) = decision.action {
            let message = match action {
                HookAction::ToggleMenu => MSG_TOGGLE_MENU,
                HookAction::RestoreNative => MSG_RESTORE_NATIVE,
            };
            let _ = PostThreadMessageW(GetCurrentThreadId(), message, 0, 0);
        }
        if !decision.pass {
            return 1;
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    #[cfg(test)]
    #[test]
    fn late_hook_start_is_rejected_without_installing_active_filter() {
        let (tx, rx) = mpsc::sync_channel(0);
        let (release, wait) = mpsc::channel();
        let (completed, result) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            if wait.recv_timeout(Duration::from_secs(2)).is_err() {
                return;
            }
            completed.send(tx.send(Ok(123)).is_err()).unwrap();
        });
        assert!(wait_for_startup(rx, worker, Duration::ZERO).is_err());
        release.send(()).unwrap();
        assert!(result.recv_timeout(Duration::from_secs(1)).unwrap());
    }

    fn hook_thread(app: AppHandle, tx: mpsc::SyncSender<Result<u32, String>>) {
        unsafe {
            let hook = SetWindowsHookExW(
                WH_KEYBOARD_LL,
                Some(ll_proc),
                GetModuleHandleW(std::ptr::null()),
                0,
            );
            if hook.is_null() {
                let error = std::io::Error::last_os_error();
                let _ = tx.send(Err(format!("安装键盘钩子失败：{error}")));
                return;
            }
            let mut msg = MSG::default();
            // 确认就绪前确保 PostThreadMessage(WM_QUIT) 已经有消息队列可以接收。
            PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
            if tx.send(Ok(GetCurrentThreadId())).is_err() {
                UnhookWindowsHookEx(hook);
                return;
            }
            FILTER.with(|filter| *filter.borrow_mut() = Some(WinKeyFilter::default()));
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                if msg.hwnd.is_null()
                    && (msg.message == MSG_TOGGLE_MENU || msg.message == MSG_RESTORE_NATIVE)
                {
                    let action = if msg.message == MSG_TOGGLE_MENU {
                        HookAction::ToggleMenu
                    } else {
                        HookAction::RestoreNative
                    };
                    crate::desktop_shell::on_hook_action(&app, action);
                    continue;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            UnhookWindowsHookEx(hook);
            FILTER.with(|filter| *filter.borrow_mut() = None);
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    use tauri::AppHandle;

    pub struct KeyHook;

    impl KeyHook {
        pub fn start(_app: AppHandle) -> Result<Self, String> {
            Err("桌面壳层仅支持 Windows".into())
        }
        pub fn stop(self) {}
    }
}

pub use imp::KeyHook;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_win_tap_toggles_menu_and_is_swallowed() {
        let mut f = WinKeyFilter::default();
        let down = f.on_event(VK_LWIN, true, false);
        assert!(!down.pass);
        let up = f.on_event(VK_LWIN, false, false);
        assert!(!up.pass);
        assert_eq!(up.action, Some(HookAction::ToggleMenu));
    }

    #[test]
    fn win_chord_passes_through_with_replayed_win() {
        let mut f = WinKeyFilter::default();
        assert!(!f.on_event(VK_LWIN, true, false).pass);
        let e = f.on_event(0x45, true, false); // Win+E
        assert!(e.pass);
        assert!(e.inject_win_down);
        let e_up = f.on_event(0x45, false, false);
        assert!(e_up.pass);
        let win_up = f.on_event(VK_LWIN, false, false);
        assert!(!win_up.pass);
        assert!(win_up.inject_win_up);
        assert_eq!(win_up.action, None);
    }

    #[test]
    fn ctrl_esc_opens_menu_and_swallows_esc() {
        let mut f = WinKeyFilter::default();
        assert!(f.on_event(VK_CONTROL, true, false).pass);
        let esc = f.on_event(VK_ESCAPE, true, false);
        assert!(!esc.pass);
        assert_eq!(esc.action, Some(HookAction::ToggleMenu));
        assert!(!f.on_event(VK_ESCAPE, false, false).pass);
        assert!(f.on_event(VK_ESCAPE, false, false).pass);
    }

    #[test]
    fn ctrl_win_t_requests_restore() {
        let mut f = WinKeyFilter::default();
        assert!(!f.on_event(VK_LWIN, true, false).pass);
        assert!(f.on_event(VK_CONTROL, true, false).pass);
        let t = f.on_event(VK_T, true, false);
        assert_eq!(t.action, Some(HookAction::RestoreNative));
    }

    #[test]
    fn injected_events_are_always_passed() {
        let mut f = WinKeyFilter::default();
        let d = f.on_event(VK_LWIN, true, true);
        assert!(d.pass);
        assert_eq!(d.action, None);
        let d2 = f.on_event(VK_LWIN, false, true);
        assert!(d2.pass);
    }
}