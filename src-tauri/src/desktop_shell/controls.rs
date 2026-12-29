//! 桌面壳层 v2 系统操作与音量/亮度控制。
//!
//! - 电源：锁定 / 睡眠 / 关机 / 重启（关机与重启前按需启用 SeShutdownPrivilege）；
//! - 系统界面：任务视图（Win+Tab）、显示桌面（Win+D）、打开 Windows 设置页（ms-settings URI）；
//! - 音量：当前 Core Audio 默认播放端点主音量（eRender / eConsole）；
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
#[cfg(test)]
pub fn stereo_to_percent(raw: u32) -> u8 {
    let left = raw & 0xFFFF;
    let right = (raw >> 16) & 0xFFFF;
    let avg = (left + right) / 2;
    (((avg as f64) * 100.0 / 65535.0).round() as u32).min(100) as u8
}

/// 纯函数：0–100 → 16 位立体声双声道值。
#[cfg(test)]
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

/// Native boundary: zero is valid; malformed device output is not a brightness.
fn validated_brightness_to_percent(min: u32, current: u32, max: u32) -> Option<u8> {
    (max > min && current >= min && current <= max)
        .then(|| brightness_to_percent(min, current, max))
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

/// 虚拟桌面动作（任务视图底部桌面条）：仅转发 Windows 系统快捷键，
/// 不枚举/伪造桌面数量与当前索引（Windows 无公开只读接口）。
pub const VIRTUAL_DESKTOP_ACTIONS: &[&str] = &["prev", "next", "new", "close_current"];

/// 纯函数：根据系统注册表的桌面 ID 列表与当前桌面 ID，求出「下一个桌面」的 GUID 原始字节。
/// 输入必须是 16 字节 GUID 的整数倍；只有一个桌面或当前桌面不在列表时返回 None。
pub fn next_virtual_desktop_id(current: &[u8], desktop_ids: &[u8]) -> Option<[u8; 16]> {
    if current.len() < 16 || desktop_ids.is_empty() || desktop_ids.len() % 16 != 0 {
        return None;
    }
    let count = desktop_ids.len() / 16;
    if count < 2 {
        return None;
    }
    let current = &current[..16];
    let index = (0..count).find(|i| &desktop_ids[i * 16..(i + 1) * 16] == current)?;
    let next = (index + 1) % count;
    let slice = &desktop_ids[next * 16..(next + 1) * 16];
    let mut out = [0u8; 16];
    out.copy_from_slice(slice);
    Some(out)
}

/// 把窗口移动到下一个虚拟桌面（循环）。
/// 虚拟桌面 GUID 来自 `HKCU\...\Explorer\VirtualDesktops`，移动调用公开 COM
/// `IVirtualDesktopManager::MoveWindowToDesktop`。
/// 公开接口只允许移动调用进程自己的窗口；其他应用窗口返回 `E_ACCESSDENIED`，
/// 因此跨进程窗口直接返回可执行指引（请在系统任务视图 Win+Tab 中拖动），不再假装成功。
pub fn move_window_to_next_desktop(hwnd: isize) -> Result<(), String> {
    #[cfg(windows)]
    {
        imp::move_window_to_next_desktop(hwnd)
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
        Err("虚拟桌面移动仅支持 Windows".into())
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

pub fn virtual_desktop_action(action: &str) -> Result<(), String> {
    if !VIRTUAL_DESKTOP_ACTIONS.contains(&action) {
        return Err(format!("不支持的虚拟桌面动作：{action}"));
    }
    #[cfg(windows)]
    {
        imp::virtual_desktop_action(action)
    }
    #[cfg(not(windows))]
    {
        Err("虚拟桌面操作仅支持 Windows".into())
    }
}

#[cfg(windows)]
mod imp {
    use std::mem::size_of;

    use windows_sys::core::BOOL;
    use windows_sys::Win32::Devices::Display::PHYSICAL_MONITOR;
    use windows_sys::Win32::Foundation::{CloseHandle, FreeLibrary, GetLastError, HANDLE, HMODULE, LUID, POINT};
    use windows_sys::Win32::Graphics::Gdi::{MonitorFromPoint, HMONITOR, MONITOR_DEFAULTTOPRIMARY};
    use windows_sys::Win32::Security::{
        AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
        SE_SHUTDOWN_NAME, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};
    use windows_sys::Win32::System::Power::SetSuspendState;
    use windows_sys::Win32::System::Shutdown::{
        ExitWindowsEx, LockWorkStation, EWX_FORCEIFHUNG, EWX_POWEROFF, EWX_REBOOT,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, OpenProcessToken,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY,
        KEYEVENTF_KEYUP, VK_LWIN,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowThreadProcessId, SW_SHOWNORMAL,
    };

    use super::{
        brightness_to_percent, next_virtual_desktop_id, percent_to_brightness, settings_uri,
        validated_brightness_to_percent,
    };

    const VK_TAB: u16 = 0x09;
    const VK_D: u16 = 0x44;
    const VK_CONTROL: u16 = 0x11;
    const VK_LEFT: u16 = 0x25;
    const VK_RIGHT: u16 = 0x27;
    const VK_F4: u16 = 0x73;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn get_volume() -> Option<u8> {
        super::super::audio::master_volume()
    }

    pub fn set_volume(percent: u8) -> Result<(), String> {
        super::super::audio::set_master_volume(percent)
    }

    type GetMonitorBrightnessFn =
        unsafe extern "system" fn(HANDLE, *mut u32, *mut u32, *mut u32) -> BOOL;
    type SetMonitorBrightnessFn = unsafe extern "system" fn(HANDLE, u32) -> BOOL;
    type CountPhysicalMonitorsFn = unsafe extern "system" fn(HMONITOR, *mut u32) -> BOOL;
    type GetPhysicalMonitorsFn =
        unsafe extern "system" fn(HMONITOR, u32, *mut PHYSICAL_MONITOR) -> BOOL;
    type DestroyPhysicalMonitorFn = unsafe extern "system" fn(HANDLE) -> BOOL;

    // DDC/CI reads and writes can overlap with metrics polling. Serialize the
    // read/compare/set/readback transaction; never let a poll race its readback.
    static BRIGHTNESS_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    struct DxvaLibrary(HMODULE);

    impl Drop for DxvaLibrary {
        fn drop(&mut self) {
            if !self.0.is_null() && unsafe { FreeLibrary(self.0) } == 0 {
                tracing::warn!("释放显示器控制系统库失败");
            }
        }
    }

    /// Use SDK-compatible physical HANDLEs and PHYSICAL_MONITOR (packed binding).
    struct Dxva2 {
        _library: DxvaLibrary,
        count: CountPhysicalMonitorsFn,
        enumerate: GetPhysicalMonitorsFn,
        destroy: DestroyPhysicalMonitorFn,
        get: GetMonitorBrightnessFn,
        set: SetMonitorBrightnessFn,
    }

    impl Dxva2 {
        fn load() -> Option<Self> {
            // Only a system DLL may be used, never a project/current-directory copy.
            let module = unsafe {
                LoadLibraryExW(wide("dxva2.dll").as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32)
            };
            if module.is_null() {
                return None;
            }
            let library = DxvaLibrary(module);
            let count = unsafe { GetProcAddress(module, b"GetNumberOfPhysicalMonitorsFromHMONITOR\0".as_ptr()) }?;
            let enumerate = unsafe { GetProcAddress(module, b"GetPhysicalMonitorsFromHMONITOR\0".as_ptr()) }?;
            let destroy = unsafe { GetProcAddress(module, b"DestroyPhysicalMonitor\0".as_ptr()) }?;
            let get = unsafe { GetProcAddress(module, b"GetMonitorBrightness\0".as_ptr()) }?;
            let set = unsafe { GetProcAddress(module, b"SetMonitorBrightness\0".as_ptr()) }?;
            Some(Self {
                _library: library,
                count: unsafe { std::mem::transmute::<_, CountPhysicalMonitorsFn>(count) },
                enumerate: unsafe { std::mem::transmute::<_, GetPhysicalMonitorsFn>(enumerate) },
                destroy: unsafe { std::mem::transmute::<_, DestroyPhysicalMonitorFn>(destroy) },
                get: unsafe { std::mem::transmute::<_, GetMonitorBrightnessFn>(get) },
                set: unsafe { std::mem::transmute::<_, SetMonitorBrightnessFn>(set) },
            })
        }

        fn primary_physical(&self, logical: HMONITOR) -> Result<PhysicalMonitor<'_>, String> {
            let mut count = 0u32;
            if unsafe { (self.count)(logical, &mut count) } == 0 {
                return Err("无法获取主显示器的物理设备".into());
            }
            if count != 1 {
                return Err("主显示器没有唯一可确认的物理设备，不支持安全亮度控制".into());
            }
            let mut raw = PHYSICAL_MONITOR::default(); // SDK packed structure, initially all zero.
            let ok = unsafe { (self.enumerate)(logical, 1, &mut raw) };
            // Copy this packed field by value. Never form an unaligned reference.
            let handle = raw.hPhysicalMonitor;
            let monitor = PhysicalMonitor { dxva: self, handle };
            if ok == 0 || handle.is_null() {
                // A failed enumeration may still have populated an owned handle.
                let cleanup = monitor.close();
                return Err(match cleanup {
                    Ok(()) => "无法获取主显示器的物理控制句柄".into(),
                    Err(error) => format!("无法确认物理控制句柄；{error}"),
                });
            }
            Ok(monitor)
        }
    }

    struct PhysicalMonitor<'a> {
        dxva: &'a Dxva2,
        handle: HANDLE,
    }

    impl PhysicalMonitor<'_> {
        fn release(&mut self) -> Result<(), String> {
            // Consume ownership before closing: a failed release is uncertain,
            // not a license to blindly close the same native handle twice.
            let handle = std::mem::replace(&mut self.handle, std::ptr::null_mut());
            if handle.is_null() {
                return Ok(());
            }
            if unsafe { (self.dxva.destroy)(handle) } != 0 {
                Ok(())
            } else {
                let error = format!("释放物理显示器句柄失败（Windows 错误码 {}）", unsafe { GetLastError() });
                tracing::warn!("{error}");
                Err(error)
            }
        }

        fn close(mut self) -> Result<(), String> {
            self.release()
        }
    }

    impl Drop for PhysicalMonitor<'_> {
        fn drop(&mut self) {
            let _ = self.release();
        }
    }

    fn primary_monitor() -> HMONITOR {
        // The primary monitor contains the virtual-screen origin, even when
        // secondary monitors have negative coordinates or a larger desktop rect.
        unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) }
    }

    fn with_primary_physical<T>(
        action: impl FnOnce(&Dxva2, HANDLE) -> Result<T, String>,
    ) -> Result<T, String> {
        let _serial = BRIGHTNESS_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let logical = primary_monitor();
        if logical.is_null() {
            return Err("无法获取主显示器".into());
        }
        let dxva = Dxva2::load().ok_or_else(|| "系统亮度控制不可用".to_string())?;
        let monitor = dxva.primary_physical(logical)?;
        let result = action(&dxva, monitor.handle);
        match (result, monitor.close()) {
            (Ok(value), Ok(())) => Ok(value),
            (Err(error), Ok(())) => Err(error),
            (Ok(_), Err(cleanup)) => Err(format!("亮度操作已返回成功，但{cleanup}")),
            (Err(error), Err(cleanup)) => Err(format!("{error}；{cleanup}")),
        }
    }

    fn read_brightness_range(dxva: &Dxva2, handle: HANDLE) -> Result<(u32, u32, u32), String> {
        let mut min = 0u32;
        let mut current = 0u32;
        let mut max = 0u32;
        let ok = unsafe { (dxva.get)(handle, &mut min, &mut current, &mut max) };
        if ok == 0 {
            return Err("当前显示器不支持系统亮度读取".into());
        }
        if validated_brightness_to_percent(min, current, max).is_none() {
            return Err("显示器返回的亮度范围无效".into());
        }
        Ok((min, current, max))
    }

    pub fn get_brightness() -> Option<u8> {
        with_primary_physical(|dxva, handle| {
            let (min, current, max) = read_brightness_range(dxva, handle)?;
            validated_brightness_to_percent(min, current, max)
                .ok_or_else(|| "显示器返回的亮度范围无效".to_string())
        }).ok()
    }

    pub fn set_brightness(percent: u8) -> Result<(), String> {
        if percent > 100 {
            return Err("显示器亮度必须在 0 到 100 之间".into());
        }
        with_primary_physical(|dxva, handle| {
            let (min, current, max) = read_brightness_range(dxva, handle)?;
            let target = percent_to_brightness(min, max, percent);
            // PointerUp/Blur/KeyUp can repeat the same committed target.
            if current == target {
                return Ok(());
            }
            if unsafe { (dxva.set)(handle, target) } == 0 {
                return Err(format!("设置显示器亮度失败（Windows 错误码 {}）", unsafe { GetLastError() }));
            }
            let (read_min, read_current, read_max) = read_brightness_range(dxva, handle)
                .map_err(|error| format!("亮度设置请求已发送，但无法确认回读：{error}"))?;
            if (read_min, read_current, read_max) != (min, target, max) {
                let observed = brightness_to_percent(read_min, read_current, read_max);
                return Err(format!("亮度设置请求已发送，但未确认目标值；当前读回 {observed}%"));
            }
            Ok(())
        })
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

    fn send_chord(modifier_vk: u16, key_vk: u16) -> Result<(), String> {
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

    pub fn virtual_desktop_action(action: &str) -> Result<(), String> {
        let (key_vk, key_extended) = match action {
            "prev" => (VK_LEFT, true),
            "next" => (VK_RIGHT, true),
            "new" => (VK_D, false),
            "close_current" => (VK_F4, false),
            _ => return Err(format!("不支持的虚拟桌面动作：{action}")),
        };
        let key_down_flags = if key_extended { KEYEVENTF_EXTENDEDKEY } else { 0 };
        let mut inputs = [
            key_event(VK_LWIN, KEYEVENTF_EXTENDEDKEY),
            key_event(VK_CONTROL, 0),
            key_event(key_vk, key_down_flags),
            key_event(key_vk, key_down_flags | KEYEVENTF_KEYUP),
            key_event(VK_CONTROL, KEYEVENTF_KEYUP),
            key_event(VK_LWIN, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP),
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
            Err("发送虚拟桌面快捷键失败".into())
        }
    }

    /// 读取系统虚拟桌面注册表：返回（当前桌面 GUID 原始字节，按顺序排列的桌面 GUID 列表）。
    fn virtual_desktop_registry_ids() -> Result<(Vec<u8>, Vec<u8>), String> {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let key = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops")
            .map_err(|error| format!("读取虚拟桌面注册表失败：{error}"))?;
        let current = key
            .get_raw_value("CurrentVirtualDesktop")
            .map(|value| value.bytes)
            .map_err(|error| format!("读取当前虚拟桌面标识失败：{error}"))?;
        let ids = key
            .get_raw_value("VirtualDesktopIDs")
            .map(|value| value.bytes)
            .map_err(|error| format!("读取虚拟桌面列表失败：{error}"))?;
        Ok((current, ids))
    }

    /// 公开 COM `IVirtualDesktopManager::MoveWindowToDesktop`（CLSID/IID 由 Windows SDK 固定定义）。
    fn move_window_to_desktop_com(hwnd: isize, desktop: &[u8; 16]) -> Result<(), String> {
        use std::ffi::c_void;
        use windows_sys::core::GUID;
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};

        const CLSID_VIRTUAL_DESKTOP_MANAGER: u128 =
            0xAA50_9086_5CA9_4C25_8F95_589D_3C07_B48A;
        const IID_IVIRTUAL_DESKTOP_MANAGER: u128 =
            0xA5CD_92FF_29BE_454C_8D04_D828_79FB_3F1B;
        const MOVE_WINDOW_SLOT: usize = 5;
        const RELEASE_SLOT: usize = 2;

        type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
        type MoveWindowToDesktopFn =
            unsafe extern "system" fn(*mut c_void, HWND, *const GUID) -> i32;

        let guid = GUID {
            data1: u32::from_le_bytes([desktop[0], desktop[1], desktop[2], desktop[3]]),
            data2: u16::from_le_bytes([desktop[4], desktop[5]]),
            data3: u16::from_le_bytes([desktop[6], desktop[7]]),
            data4: [
                desktop[8], desktop[9], desktop[10], desktop[11], desktop[12], desktop[13],
                desktop[14], desktop[15],
            ],
        };
        let clsid = GUID::from_u128(CLSID_VIRTUAL_DESKTOP_MANAGER);
        let iid = GUID::from_u128(IID_IVIRTUAL_DESKTOP_MANAGER);
        let mut manager: *mut c_void = std::ptr::null_mut();
        let hr = unsafe {
            CoCreateInstance(&clsid, std::ptr::null_mut(), CLSCTX_ALL, &iid, &mut manager)
        };
        if hr < 0 || manager.is_null() {
            return Err(format!("系统虚拟桌面管理接口不可用（HRESULT 0x{:08X}）", hr as u32));
        }
        let release: ReleaseFn = unsafe {
            let table = *(manager as *const *const *const c_void);
            std::mem::transmute(*table.add(RELEASE_SLOT))
        };
        let move_window: MoveWindowToDesktopFn = unsafe {
            let table = *(manager as *const *const *const c_void);
            std::mem::transmute(*table.add(MOVE_WINDOW_SLOT))
        };
        let move_hr = unsafe { move_window(manager, hwnd as HWND, &guid) };
        unsafe { release(manager) };
        if move_hr < 0 {
            return Err(format!(
                "移动窗口到下一虚拟桌面失败（HRESULT 0x{:08X}）",
                move_hr as u32
            ));
        }
        Ok(())
    }

    pub fn move_window_to_next_desktop(hwnd: isize) -> Result<(), String> {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{IsWindow, IsWindowVisible};
        if hwnd == 0 || unsafe { IsWindow(hwnd as HWND) } == 0 {
            return Err("窗口已关闭或已切换，请重试".into());
        }
        if unsafe { IsWindowVisible(hwnd as HWND) } == 0 {
            return Err("最小化或隐藏的窗口不能移动虚拟桌面".into());
        }
        let (current, ids) = virtual_desktop_registry_ids()?;
        let next = next_virtual_desktop_id(&current, &ids)
            .ok_or_else(|| "当前只有一个虚拟桌面，或无法识别当前桌面".to_string())?;
        // 公开 IVirtualDesktopManager::MoveWindowToDesktop 对其他进程窗口必定返回
        // E_ACCESSDENIED（本机 Win11 23H2 实测，同桌面目标也一样）；任务视图列出的
        // 都是其他进程窗口，提前给出系统支持的操作路径，避免无意义的激活失败。
        let mut pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd as HWND, &mut pid) };
        if pid == 0 {
            return Err("窗口已关闭或已切换，请重试".into());
        }
        if pid != unsafe { GetCurrentProcessId() } {
            return Err(
                "Windows 仅允许应用移动自己的窗口；请在系统任务视图（Win+Tab）中拖动该窗口到目标桌面"
                    .into(),
            );
        }
        super::super::winrt::ensure_com();
        move_window_to_desktop_com(hwnd, &next)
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
    fn virtual_desktop_actions_are_whitelisted() {
        assert!(VIRTUAL_DESKTOP_ACTIONS.contains(&"prev"));
        assert!(VIRTUAL_DESKTOP_ACTIONS.contains(&"next"));
        assert!(VIRTUAL_DESKTOP_ACTIONS.contains(&"new"));
        assert!(VIRTUAL_DESKTOP_ACTIONS.contains(&"close_current"));
        assert!(!VIRTUAL_DESKTOP_ACTIONS.contains(&"move_window"));
        assert!(!VIRTUAL_DESKTOP_ACTIONS.contains(&"delete"));
    }

    #[test]
    fn next_virtual_desktop_id_wraps_and_rejects_degenerate_inputs() {
        let mut ids = Vec::new();
        for index in 0u8..3 {
            ids.extend_from_slice(&[index; 16]);
        }
        let second = [1u8; 16];
        let third = [2u8; 16];
        assert_eq!(next_virtual_desktop_id(&[0u8; 16], &ids), Some(second));
        assert_eq!(next_virtual_desktop_id(&second, &ids), Some(third));
        assert_eq!(next_virtual_desktop_id(&third, &ids), Some([0u8; 16]));
        assert_eq!(next_virtual_desktop_id(&[9u8; 16], &ids), None);
        assert_eq!(next_virtual_desktop_id(&[0u8; 16], &ids[..16]), None);
        assert_eq!(next_virtual_desktop_id(&[0u8; 15], &ids), None);
        assert_eq!(next_virtual_desktop_id(&[0u8; 16], &ids[..17]), None);
    }

    #[test]
    fn stereo_volume_round_trips() {
        assert_eq!(stereo_to_percent(0), 0);
        assert_eq!(percent_to_stereo(0), 0);
        let raw = percent_to_stereo(62);
        assert_eq!(stereo_to_percent(raw), 62);
        assert_eq!(stereo_to_percent(0xFFFF_FFFF), 100);
    }

    #[test]
    fn brightness_native_range_distinguishes_valid_zero_from_unknown() {
        assert_eq!(validated_brightness_to_percent(0, 0, 100), Some(0));
        assert_eq!(validated_brightness_to_percent(10, 10, 110), Some(0));
        assert_eq!(validated_brightness_to_percent(10, 9, 110), None);
        assert_eq!(validated_brightness_to_percent(10, 111, 110), None);
        assert_eq!(validated_brightness_to_percent(10, 10, 10), None);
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