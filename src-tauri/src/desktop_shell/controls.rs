//! 桌面壳层 v2 系统操作与音量/亮度控制。
//!
//! - 电源：锁定 / 睡眠 / 关机 / 重启（关机与重启前按需启用 SeShutdownPrivilege）；
//! - 系统界面：任务视图（Win+Tab）、显示桌面（Win+D）、打开 Windows 设置页（ms-settings URI）；
//! - 音量：WinMM 默认输出设备（`waveOutGetVolume` / `waveOutSetVolume`）；
//! - 亮度：Dxva2 主显示器亮度（`GetMonitorBrightness` / `SetMonitorBrightness`，动态加载，
//!   不支持时返回 None，前端禁用滑杆）。
//!
//! 所有操作仅允许壳层窗口调用（命令层白名单），非 Windows 平台统一返回不可用。

/// 允许的动作白名单（与前端 `desktopShellSystemAction` 对齐）。
pub const ACTIONS: &[&str] = &[
    "lock",
    "sleep",
    "shutdown",
    "restart",
    "task_view",
    "show_desktop",
    "open_account",
    "open_wifi_settings",
    "open_bluetooth_settings",
    "open_airplane_settings",
    "open_battery_settings",
    "open_display_settings",
    "open_sound_settings",
    "open_personalization_settings",
    "open_language_settings",
    "open_all_settings",
    "open_taskbar_settings",
    "open_datetime_settings",
    "open_notification_settings",
    "open_task_manager",
];

/// 纯函数：动作名对应的系统设置 URI（仅 `open_*` 动作）。
pub fn settings_uri(action: &str) -> Option<&'static str> {
    match action {
        "open_account" => Some("ms-settings:yourinfo"),
        "open_wifi_settings" => Some("ms-settings:network-wifi"),
        "open_bluetooth_settings" => Some("ms-settings:bluetooth"),
        "open_airplane_settings" => Some("ms-settings:network-airplanemode"),
        "open_battery_settings" => Some("ms-settings:batterysaver"),
        "open_display_settings" => Some("ms-settings:display"),
        "open_sound_settings" => Some("ms-settings:sound"),
        "open_personalization_settings" => Some("ms-settings:personalization"),
        "open_language_settings" => Some("ms-settings:regionlanguage"),
        "open_all_settings" => Some("ms-settings:"),
        "open_taskbar_settings" => Some("ms-settings:taskbar"),
        "open_datetime_settings" => Some("ms-settings:dateandtime"),
        "open_notification_settings" => Some("ms-settings:notifications"),
        _ => None,
    }
}

/// 纯函数：16 位立体声音量（低 16 左声道、高 16 右声道）→ 0–100。
pub fn stereo_to_percent(raw: u32) -> u8 {
    let left = raw & 0xFFFF;
    let right = (raw >> 16) & 0xFFFF;
    let avg = (left + right) / 2;
    (((avg as f64) * 100.0 / 65535.0).round() as u32).min(100) as u8
}

/// 纯函数：0–100 → 16 位立体声双声道值。
pub fn percent_to_stereo(percent: u8) -> u32 {
    let clamped = percent.min(100) as u32;
    let channel = ((clamped as f64) * 65535.0 / 100.0).round() as u32;
    channel | (channel << 16)
}

/// 纯函数：亮度原始值（min..=max）→ 0–100。
pub fn brightness_to_percent(min: u32, current: u32, max: u32) -> u8 {
    if max <= min {
        return 100;
    }
    let span = (max - min) as f64;
    (((current.saturating_sub(min) as f64) * 100.0 / span).round() as u32).min(100) as u8
}

/// 纯函数：0–100 → 亮度原始值（min..=max）。
pub fn percent_to_brightness(min: u32, max: u32, percent: u8) -> u32 {
    if max <= min {
        return min;
    }
    let target = min as f64 + (percent.min(100) as f64) * ((max - min) as f64) / 100.0;
    (target.round() as u32).clamp(min, max)
}

pub fn get_volume() -> Option<u8> {
    #[cfg(windows)]
    {
        imp::get_volume()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn set_volume(percent: u8) -> Result<(), String> {
    #[cfg(windows)]
    {
        imp::set_volume(percent)
    }
    #[cfg(not(windows))]
    {
        let _ = percent;
        Err("音量控制仅支持 Windows".into())
    }
}

pub fn get_brightness() -> Option<u8> {
    #[cfg(windows)]
    {
        imp::get_brightness()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn set_brightness(percent: u8) -> Result<(), String> {
    #[cfg(windows)]
    {
        imp::set_brightness(percent)
    }
    #[cfg(not(windows))]
    {
        let _ = percent;
        Err("亮度控制仅支持 Windows".into())
    }
}

/// 执行系统动作（`ACTIONS` 白名单内）；成功返回 Ok，失败返回可展示的中文原因。
pub fn run_action(action: &str) -> Result<(), String> {
    if !ACTIONS.contains(&action) {
        return Err(format!("不支持的桌面壳层动作：{action}"));
    }
    #[cfg(windows)]
    {
        imp::run_action(action)
    }
    #[cfg(not(windows))]
    {
        Err("系统操作仅支持 Windows".into())
    }
}

#[cfg(windows)]
mod imp {
    use std::mem::size_of;

    use windows_sys::Win32::Foundation::{CloseHandle, FreeLibrary, GetLastError, HANDLE, HMODULE, LUID};
    use windows_sys::Win32::Graphics::Gdi::{MonitorFromWindow, HMONITOR, MONITOR_DEFAULTTOPRIMARY};
    use windows_sys::Win32::Security::{
        AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
        SE_SHUTDOWN_NAME, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows_sys::Win32::System::Power::SetSuspendState;
    use windows_sys::Win32::System::Shutdown::{
        ExitWindowsEx, LockWorkStation, EWX_FORCEIFHUNG, EWX_POWEROFF, EWX_REBOOT,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY,
        KEYEVENTF_KEYUP, VK_LWIN,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetDesktopWindow, SW_SHOWNORMAL};

    use super::{
        brightness_to_percent, percent_to_brightness, percent_to_stereo, settings_uri,
        stereo_to_percent,
    };

    const WAVE_MAPPER: u32 = 0xFFFF_FFFF;
    const VK_TAB: u16 = 0x09;
    const VK_D: u16 = 0x44;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    #[link(name = "winmm")]
    extern "system" {
        fn waveOutGetVolume(device: u32, volume: *mut u32) -> u32;
        fn waveOutSetVolume(device: u32, volume: u32) -> u32;
    }

    pub fn get_volume() -> Option<u8> {
        let mut raw = 0u32;
        let res = unsafe { waveOutGetVolume(WAVE_MAPPER, &mut raw) };
        if res != 0 {
            return None;
        }
        Some(stereo_to_percent(raw))
    }

    pub fn set_volume(percent: u8) -> Result<(), String> {
        let value = percent_to_stereo(percent);
        let res = unsafe { waveOutSetVolume(WAVE_MAPPER, value) };
        if res == 0 {
            Ok(())
        } else {
            Err(format!("设置系统音量失败（WinMM 错误码 {res}）"))
        }
    }

    type GetMonitorBrightnessFn =
        unsafe extern "system" fn(HMONITOR, *mut u32, *mut u32, *mut u32) -> i32;
    type SetMonitorBrightnessFn = unsafe extern "system" fn(HMONITOR, u32) -> i32;

    /// 动态加载的 dxva2 模块与函数指针；Drop 时释放模块，避免泄漏。
    struct Dxva2 {
        module: HMODULE,
        get: GetMonitorBrightnessFn,
        set: SetMonitorBrightnessFn,
    }

    impl Drop for Dxva2 {
        fn drop(&mut self) {
            if !self.module.is_null() {
                unsafe { FreeLibrary(self.module) };
            }
        }
    }

    impl Dxva2 {
        fn load() -> Option<Self> {
            let module = unsafe { LoadLibraryW(wide("dxva2.dll").as_ptr()) };
            if module.is_null() {
                return None;
            }
            let Some(get_proc) =
                (unsafe { GetProcAddress(module, b"GetMonitorBrightness\0".as_ptr()) })
            else {
                unsafe { FreeLibrary(module) };
                return None;
            };
            let Some(set_proc) =
                (unsafe { GetProcAddress(module, b"SetMonitorBrightness\0".as_ptr()) })
            else {
                unsafe { FreeLibrary(module) };
                return None;
            };
            let get: GetMonitorBrightnessFn = unsafe { std::mem::transmute(get_proc) };
            let set: SetMonitorBrightnessFn = unsafe { std::mem::transmute(set_proc) };
            Some(Self { module, get, set })
        }
    }

    fn primary_monitor() -> HMONITOR {
        unsafe { MonitorFromWindow(GetDesktopWindow(), MONITOR_DEFAULTTOPRIMARY) }
    }

    pub fn get_brightness() -> Option<u8> {
        let monitor = primary_monitor();
        if monitor.is_null() {
            return None;
        }
        let dxva = Dxva2::load()?;
        let mut min = 0u32;
        let mut current = 0u32;
        let mut max = 0u32;
        let ok = unsafe { (dxva.get)(monitor, &mut min, &mut current, &mut max) };
        if ok == 0 || max <= min {
            return None;
        }
        Some(brightness_to_percent(min, current, max))
    }

    pub fn set_brightness(percent: u8) -> Result<(), String> {
        let monitor = primary_monitor();
        if monitor.is_null() {
            return Err("未找到主显示器".into());
        }
        let Some(dxva) = Dxva2::load() else {
            return Err("当前显示器不支持系统亮度控制".into());
        };
        let mut min = 0u32;
        let mut current = 0u32;
        let mut max = 0u32;
        let ok = unsafe { (dxva.get)(monitor, &mut min, &mut current, &mut max) };
        if ok == 0 || max <= min {
            return Err("当前显示器不支持系统亮度控制".into());
        }
        let target = percent_to_brightness(min, max, percent);
        let res = unsafe { (dxva.set)(monitor, target) };
        if res == 0 {
            Ok(())
        } else {
            Err(format!("设置显示器亮度失败（Dxva2 错误码 {res}）"))
        }
    }

    fn enable_shutdown_privilege() -> Result<(), String> {
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(
                GetCurrentProcess(),
                TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
                &mut token,
            ) == 0
            {
                return Err(format!("打开进程令牌失败：{}", std::io::Error::last_os_error()));
            }
            let mut luid = LUID { LowPart: 0, HighPart: 0 };
            if LookupPrivilegeValueW(std::ptr::null(), SE_SHUTDOWN_NAME, &mut luid) == 0 {
                CloseHandle(token);
                return Err(format!("查询关机特权失败：{}", std::io::Error::last_os_error()));
            }
            let mut privileges: TOKEN_PRIVILEGES = std::mem::zeroed();
            privileges.PrivilegeCount = 1;
            privileges.Privileges[0] = LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: SE_PRIVILEGE_ENABLED,
            };
            let ok = AdjustTokenPrivileges(
                token,
                0,
                &privileges,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            let err = GetLastError();
            CloseHandle(token);
            if ok == 0 || err == 1300 {
                Err(format!(
                    "启用关机特权失败：{}",
                    std::io::Error::from_raw_os_error(err as i32)
                ))
            } else {
                Ok(())
            }
        }
    }

    fn send_chord(modifier_vk: u16, key_vk: u16) -> Result<(), String> {
        fn key_event(vk: u16, flags: u32) -> INPUT {
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: vk,
                        wScan: 0,
                        dwFlags: flags,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            }
        }
        let mut inputs = [
            key_event(modifier_vk, KEYEVENTF_EXTENDEDKEY),
            key_event(key_vk, 0),
            key_event(key_vk, KEYEVENTF_KEYUP),
            key_event(modifier_vk, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP),
        ];
        let sent = unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_mut_ptr(),
                size_of::<INPUT>() as i32,
            )
        };
        if sent == inputs.len() as u32 {
            Ok(())
        } else {
            Err("发送系统快捷键失败".into())
        }
    }

    fn open_uri(uri: &str) -> Result<(), String> {
        let operation = wide("open");
        let target = wide(uri);
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                operation.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize > 32 {
            Ok(())
        } else {
            Err(format!("打开系统设置页失败（{uri}）"))
        }
    }

    pub fn run_action(action: &str) -> Result<(), String> {
        if let Some(uri) = settings_uri(action) {
            return open_uri(uri);
        }
        match action {
            "lock" => {
                if unsafe { LockWorkStation() } != 0 {
                    Ok(())
                } else {
                    Err("锁定工作站失败".into())
                }
            }
            "sleep" => {
                if unsafe { SetSuspendState(false, false, false) } {
                    Ok(())
                } else {
                    Err("进入睡眠失败".into())
                }
            }
            "shutdown" => {
                enable_shutdown_privilege()?;
                if unsafe { ExitWindowsEx(EWX_POWEROFF | EWX_FORCEIFHUNG, 0) } != 0 {
                    Ok(())
                } else {
                    Err("发起关机失败".into())
                }
            }
            "restart" => {
                enable_shutdown_privilege()?;
                if unsafe { ExitWindowsEx(EWX_REBOOT | EWX_FORCEIFHUNG, 0) } != 0 {
                    Ok(())
                } else {
                    Err("发起重启失败".into())
                }
            }
            "task_view" => send_chord(VK_LWIN, VK_TAB),
            "show_desktop" => send_chord(VK_LWIN, VK_D),
            "open_task_manager" => std::process::Command::new("taskmgr.exe")
                .spawn()
                .map(|_| ())
                .map_err(|error| format!("打开任务管理器失败：{error}")),
            _ => Err(format!("不支持的桌面壳层动作：{action}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stereo_volume_round_trips() {
        assert_eq!(stereo_to_percent(0), 0);
        assert_eq!(percent_to_stereo(0), 0);
        let raw = percent_to_stereo(62);
        assert_eq!(stereo_to_percent(raw), 62);
        assert_eq!(stereo_to_percent(0xFFFF_FFFF), 100);
    }

    #[test]
    fn brightness_maps_between_raw_and_percent() {
        assert_eq!(brightness_to_percent(10, 60, 110), 50);
        assert_eq!(percent_to_brightness(10, 110, 50), 60);
        assert_eq!(brightness_to_percent(0, 50, 0), 100);
        assert_eq!(percent_to_brightness(20, 20, 80), 20);
    }

    #[test]
    fn settings_uris_cover_known_actions_and_reject_unknown() {
        assert_eq!(settings_uri("open_wifi_settings"), Some("ms-settings:network-wifi"));
        assert_eq!(settings_uri("open_taskbar_settings"), Some("ms-settings:taskbar"));
        assert_eq!(settings_uri("open_datetime_settings"), Some("ms-settings:dateandtime"));
        assert_eq!(settings_uri("open_notification_settings"), Some("ms-settings:notifications"));
        assert_eq!(settings_uri("open_task_manager"), None);
        assert_eq!(settings_uri("lock"), None);
        assert!(ACTIONS.contains(&"task_view"));
        assert!(ACTIONS.contains(&"show_desktop"));
        assert!(ACTIONS.contains(&"open_task_manager"));
    }
}