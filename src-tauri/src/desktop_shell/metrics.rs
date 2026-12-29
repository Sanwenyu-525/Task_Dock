//! 桌面壳层 v2 系统指标：电池、内存、固定磁盘、蓝牙设备电量、Wi‑Fi 连接与音频/亮度控制值。
//!
//! 全部走真实 Win32 / WLAN / SetupAPI 读取；非 Windows 平台返回空结构（`supported=false` 时
//! 前端不会启用壳层，单测只测纯函数）。任何单一项失败都独立降级为 null/空数组，不阻塞其他项。

use serde::Serialize;

use super::controls;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BatteryInfo {
    pub percent: Option<u8>,
    pub charging: bool,
    pub on_ac: bool,
    /// 预计剩余放电分钟数（系统未知时为 None）。
    pub minutes_remaining: Option<u32>,
}

/// Decode GetSystemPowerStatus without interpreting AC presence as charging.
#[cfg(any(windows, test))]
fn decode_battery_info(flag: u8, percent: u8, ac: u8, seconds: u32) -> Option<BatteryInfo> {
    // 255 is unknown; bit 128 means no system battery.
    if flag == 255 || flag & 128 != 0 {
        return None;
    }
    Some(BatteryInfo {
        percent: (percent <= 100).then_some(percent),
        charging: flag & 8 != 0,
        on_ac: ac == 1,
        minutes_remaining: (seconds > 0 && seconds != u32::MAX).then_some(seconds / 60),
    })
}

#[cfg(test)]
mod battery_decode_tests {
    use super::*;

    #[test]
    fn battery_charging_uses_native_flag_not_ac_or_percentage() {
        for percent in [0, 60, 100] {
            let plugged = decode_battery_info(1, percent, 1, u32::MAX).unwrap();
            assert_eq!(plugged.percent, Some(percent));
            assert!(plugged.on_ac);
            assert!(!plugged.charging);
            let charging = decode_battery_info(1 | 8, percent, 1, u32::MAX).unwrap();
            assert!(charging.charging);
            assert!(charging.on_ac);
        }
        let discharging = decode_battery_info(2, 60, 0, 3600).unwrap();
        assert!(!discharging.charging);
        assert!(!discharging.on_ac);
        assert_eq!(discharging.minutes_remaining, Some(60));
    }

    #[test]
    fn unknown_or_absent_battery_is_not_fabricated() {
        assert!(decode_battery_info(255, 60, 1, 3600).is_none());
        assert!(decode_battery_info(128, 60, 1, 3600).is_none());
        let unknown = decode_battery_info(0, 255, 255, u32::MAX).unwrap();
        assert_eq!(unknown.percent, None);
        assert_eq!(unknown.minutes_remaining, None);
        assert!(!unknown.charging);
        assert!(!unknown.on_ac);
        assert_eq!(decode_battery_info(0, 0, 0, 0).unwrap().percent, Some(0));
        assert_eq!(decode_battery_info(0, 0, 0, 0).unwrap().minutes_remaining, None);
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct MemoryInfo {
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DiskInfo {
    pub letter: String,
    pub label: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
    pub used_bytes: u64,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BluetoothDevice {
    pub id: String,
    pub name: String,
    /// 0–100；设备不支持上报时为 None（UI 显示「不支持电量读取」）。
    pub battery: Option<u8>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct NetworkInfo {
    pub connected: bool,
    pub wifi_ssid: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShellMetrics {
    pub battery: Option<BatteryInfo>,
    pub memory: MemoryInfo,
    pub disks: Vec<DiskInfo>,
    pub bluetooth: Vec<BluetoothDevice>,
    pub network: NetworkInfo,
    pub volume: Option<u8>,
    pub brightness: Option<u8>,
    pub user_name: String,
    /// 当前前台窗口键盘布局的简写（中 / 英）。
    pub ime: String,
    /// 未读通知数量（Task Dock 通知历史）。
    pub unread_notifications: u32,
    /// v3：系统无线电真实状态（Wi‑Fi / 蓝牙 / 飞行模式）；不可用时 available=false。
    pub radios: super::radios::RadiosState,
}

/// 纯函数：按总量/可用量计算占用百分比（四舍五入，容量为 0 返回 0）。
pub fn usage_percent(used: u64, total: u64) -> u8 {
    if total == 0 {
        return 0;
    }
    (((used as f64) * 100.0 / (total as f64)).round() as u32).min(100) as u8
}

/// 纯函数：字节转 GB（一位小数）。
pub fn bytes_to_gb(bytes: u64) -> f64 {
    ((bytes as f64 / (1024.0 * 1024.0 * 1024.0)) * 10.0).round() / 10.0
}

/// 纯函数：组装内存占用信息。
pub fn memory_info(total: u64, available: u64) -> MemoryInfo {
    let used = total.saturating_sub(available);
    MemoryInfo {
        total_bytes: total,
        used_bytes: used,
        percent: usage_percent(used, total),
    }
}

/// 纯函数：设备列表主电量（取电量最高的已连接设备，便于托盘芯片展示最直观的数字）。
pub fn primary_bluetooth_battery(devices: &[BluetoothDevice]) -> Option<u8> {
    devices.iter().filter_map(|device| device.battery).max()
}

/// Battery telemetry is never connection evidence. This optional instance id is
/// used only to enrich an independently confirmed active endpoint.
#[cfg(windows)]
pub(super) fn bluetooth_battery_identities() -> Vec<(String, u8)> {
    imp::bluetooth_battery_readings(true).into_iter().filter_map(|(device, id)| Some((id?, device.battery?))).collect()
}

pub fn collect() -> ShellMetrics {
    #[cfg(windows)]
    {
        let mut metrics = imp::collect();
        metrics.volume = controls::get_volume();
        metrics.brightness = controls::get_brightness();
        metrics.user_name = current_user_name();
        metrics.ime = imp::ime_language();
        metrics.unread_notifications = 0;
        metrics.radios = super::radios::state_cached();
        metrics
    }
    #[cfg(not(windows))]
    {
        ShellMetrics {
            battery: None,
            memory: MemoryInfo::default(),
            disks: Vec::new(),
            bluetooth: Vec::new(),
            network: NetworkInfo::default(),
            volume: None,
            brightness: None,
            user_name: current_user_name(),
            ime: "英".into(),
            unread_notifications: 0,
            radios: super::radios::state_cached(),
        }
    }
}

pub fn current_user_name() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .ok()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "本地账户".into())
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::mem::size_of;

    use windows_sys::core::GUID;
    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
        SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
        SetupDiGetDeviceInstanceIdW, SetupDiGetDevicePropertyW, SetupDiGetDeviceRegistryPropertyW, DIGCF_PRESENT,
        GUID_DEVCLASS_BLUETOOTH, SPDRP_FRIENDLYNAME, SP_DEVINFO_DATA,
    };
    use windows_sys::Win32::Foundation::DEVPROPKEY;
    use windows_sys::Win32::NetworkManagement::WiFi::{
        wlan_interface_state_connected, wlan_intf_opcode_current_connection, WlanCloseHandle,
        WlanEnumInterfaces, WlanFreeMemory, WlanOpenHandle, WlanQueryInterface,
        WLAN_CONNECTION_ATTRIBUTES, WLAN_INTERFACE_INFO_LIST,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDriveStringsW, GetVolumeInformationW,
    };
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    use super::{
        memory_info, BluetoothDevice, DiskInfo, MemoryInfo, NetworkInfo, ShellMetrics,
    };

    const DRIVE_FIXED: u32 = 3;
    /// 设备电池百分比属性（Windows 11 设置/设备页读取的同一属性）。
    const BATTERY_PKEY: DEVPROPKEY = DEVPROPKEY {
        fmtid: GUID::from_u128(0x104EA319_6EE2_4701_BD47_8DDBF425BBE5),
        pid: 2,
    };

    pub fn collect() -> ShellMetrics {
        ShellMetrics {
            battery: battery_info(),
            memory: memory_info_win(),
            disks: disk_infos(),
            bluetooth: bluetooth_battery_devices(),
            network: network_info(),
            volume: None,
            brightness: None,
            user_name: String::new(),
            ime: "英".into(),
            unread_notifications: 0,
            radios: Default::default(),
        }
    }

    /// 当前前台窗口键盘布局：中文语言 ID（zh-CN/TW/HK/SG）返回「中」，其余返回「英」。
    pub fn ime_language() -> String {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId,
        };
        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_null() {
                return "英".into();
            }
            let tid = GetWindowThreadProcessId(fg, std::ptr::null_mut());
            let layout = GetKeyboardLayout(tid);
            let lang_id = (layout as usize) & 0xFFFF;
            match lang_id {
                0x0804 | 0x0404 | 0x0C04 | 0x1004 | 0x1404 => "中".into(),
                _ => "英".into(),
            }
        }
    }

    fn battery_info() -> Option<super::BatteryInfo> {
        let mut status: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
        let ok = unsafe { GetSystemPowerStatus(&mut status) };
        if ok == 0 {
            return None;
        }
        super::decode_battery_info(
            status.BatteryFlag,
            status.BatteryLifePercent,
            status.ACLineStatus,
            status.BatteryLifeTime,
        )
    }

    fn memory_info_win() -> MemoryInfo {
        let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        status.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 {
            return MemoryInfo::default();
        }
        memory_info(status.ullTotalPhys, status.ullAvailPhys)
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn disk_infos() -> Vec<DiskInfo> {
        let mut buf = [0u16; 260];
        let len = unsafe { GetLogicalDriveStringsW(buf.len() as u32, buf.as_mut_ptr()) } as usize;
        if len == 0 {
            return Vec::new();
        }
        let mut disks = Vec::new();
        let mut start = 0usize;
        while start < len.min(buf.len()) {
            let mut end = start;
            while end < len && buf[end] != 0 {
                end += 1;
            }
            if end > start {
                let root = &buf[start..=end];
                let drive_type = unsafe { GetDriveTypeW(root.as_ptr()) };
                if drive_type == DRIVE_FIXED {
                    if let Some(info) = disk_info(root) {
                        disks.push(info);
                    }
                }
                start = end + 1;
            } else {
                break;
            }
        }
        disks.sort_by(|a, b| a.letter.cmp(&b.letter));
        disks
    }

    fn disk_info(root: &[u16]) -> Option<DiskInfo> {
        let mut free_available = 0u64;
        let mut total = 0u64;
        let mut free_total = 0u64;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                root.as_ptr(),
                &mut free_available,
                &mut total,
                &mut free_total,
            )
        };
        if ok == 0 || total == 0 {
            return None;
        }
        let letter = char::from_u32(root.first().copied()? as u32)
            .map(|c| c.to_string())
            .unwrap_or_default();
        let mut label_buf = [0u16; 128];
        let label_ok = unsafe {
            GetVolumeInformationW(
                root.as_ptr(),
                label_buf.as_mut_ptr(),
                label_buf.len() as u32,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                0,
            )
        };
        let label = if label_ok != 0 {
            let end = label_buf.iter().position(|&c| c == 0).unwrap_or(0);
            String::from_utf16_lossy(&label_buf[..end]).trim().to_string()
        } else {
            String::new()
        };
        let used = total.saturating_sub(free_total);
        Some(DiskInfo {
            letter,
            label,
            total_bytes: total,
            free_bytes: free_total,
            used_bytes: used,
            percent: super::usage_percent(used, total),
        })
    }

    fn read_friendly_name(set: isize, info: &SP_DEVINFO_DATA) -> String {
        let mut buf = [0u8; 512];
        let mut required = 0u32;
        let mut reg_type = 0u32;
        let ok = unsafe {
            SetupDiGetDeviceRegistryPropertyW(
                set,
                info,
                SPDRP_FRIENDLYNAME,
                &mut reg_type,
                buf.as_mut_ptr(),
                buf.len() as u32,
                &mut required,
            )
        };
        if ok == 0 || required < 2 {
            return String::new();
        }
        let units = (required as usize / 2).min(buf.len() / 2);
        let slice: Vec<u16> = buf[..units * 2]
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        String::from_utf16_lossy(&slice[..end]).trim().to_string()
    }

    fn read_battery_property(set: isize, info: &SP_DEVINFO_DATA) -> Option<u8> {
        let mut prop_type = 0u32;
        let mut buf = [0u8; 8];
        let mut required = 0u32;
        let ok = unsafe {
            SetupDiGetDevicePropertyW(
                set,
                info,
                &BATTERY_PKEY,
                &mut prop_type,
                buf.as_mut_ptr(),
                buf.len() as u32,
                &mut required,
                0,
            )
        };
        if ok == 0 || required == 0 {
            return None;
        }
        let value = match required {
            1 => buf[0] as u32,
            2 => u16::from_le_bytes([buf[0], buf[1]]) as u32,
            4 => u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]),
            _ => return None,
        };
        if value <= 100 {
            Some(value as u8)
        } else {
            None
        }
    }

    fn read_device_instance_id(set: isize, info: &SP_DEVINFO_DATA) -> Option<String> {
        let mut required = 0u32;
        unsafe { SetupDiGetDeviceInstanceIdW(set, info, std::ptr::null_mut(), 0, &mut required) };
        if required < 2 || required > 4096 { return None; }
        let mut buf = vec![0u16; required as usize];
        let ok = unsafe { SetupDiGetDeviceInstanceIdW(set, info, buf.as_mut_ptr(), buf.len() as u32, &mut required) };
        if ok == 0 || required as usize > buf.len() { return None; }
        let end = buf.iter().position(|unit| *unit == 0)?;
        String::from_utf16(&buf[..end]).ok().filter(|value| !value.is_empty())
    }

    /// PnP presence suffices for battery telemetry; never for an active connection.
    fn bluetooth_battery_devices() -> Vec<BluetoothDevice> {
        bluetooth_battery_readings(false).into_iter().map(|(device, _)| device).collect()
    }

    pub(super) fn bluetooth_battery_readings(include_identity: bool) -> Vec<(BluetoothDevice, Option<String>)> {
        let set = unsafe {
            SetupDiGetClassDevsW(
                &GUID_DEVCLASS_BLUETOOTH,
                std::ptr::null(),
                std::ptr::null_mut(),
                DIGCF_PRESENT,
            )
        };
        if set == 0 || set == -1 {
            return Vec::new();
        }
        let mut devices = Vec::new();
        let mut index = 0u32;
        loop {
            let mut info: SP_DEVINFO_DATA = unsafe { std::mem::zeroed() };
            info.cbSize = size_of::<SP_DEVINFO_DATA>() as u32;
            let ok = unsafe { SetupDiEnumDeviceInfo(set, index, &mut info) };
            if ok == 0 {
                break;
            }
            index += 1;
            let Some(battery) = read_battery_property(set, &info) else {
                continue;
            };
            let name = read_friendly_name(set, &info);
            if name.is_empty() && !include_identity {
                continue;
            }
            let instance_id = if include_identity { read_device_instance_id(set, &info) } else { None };
            devices.push((BluetoothDevice {
                id: format!("bt-{index}-{:08x}", info.DevInst),
                name,
                battery: Some(battery),
            }, instance_id));
        }
        unsafe {
            SetupDiDestroyDeviceInfoList(set);
        }
        devices.sort_by(|(a, _), (b, _)| b.battery.cmp(&a.battery).then_with(|| a.name.cmp(&b.name)));
        devices
    }

    fn network_info() -> NetworkInfo {
        let mut connected = false;
        let mut wifi_ssid: Option<String> = None;
        unsafe {
            let mut handle = std::ptr::null_mut();
            let mut negotiated = 0u32;
            if WlanOpenHandle(2, std::ptr::null(), &mut negotiated, &mut handle) == 0 {
                let mut list_ptr: *mut WLAN_INTERFACE_INFO_LIST = std::ptr::null_mut();
                if WlanEnumInterfaces(handle, std::ptr::null(), &mut list_ptr) == 0
                    && !list_ptr.is_null()
                {
                    let count = (*list_ptr).dwNumberOfItems as usize;
                    let first = (*list_ptr).InterfaceInfo.as_ptr();
                    for i in 0..count {
                        let interface = &*first.add(i);
                        let mut data_size = 0u32;
                        let mut data_ptr: *mut c_void = std::ptr::null_mut();
                        let mut opcode_type = 0i32;
                        let res = WlanQueryInterface(
                            handle,
                            &interface.InterfaceGuid,
                            wlan_intf_opcode_current_connection,
                            std::ptr::null(),
                            &mut data_size,
                            &mut data_ptr,
                            &mut opcode_type,
                        );
                        if res == 0 && !data_ptr.is_null() && data_size as usize >= size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
                            let attrs = &*(data_ptr as *const WLAN_CONNECTION_ATTRIBUTES);
                            if attrs.isState == wlan_interface_state_connected {
                                connected = true;
                                let ssid = &attrs.wlanAssociationAttributes.dot11Ssid;
                                let len = (ssid.uSSIDLength as usize).min(32);
                                let name = String::from_utf8_lossy(&ssid.ucSSID[..len]).trim().to_string();
                                if wifi_ssid.is_none() && !name.is_empty() {
                                    wifi_ssid = Some(name);
                                }
                            }
                            WlanFreeMemory(data_ptr);
                        }
                    }
                    WlanFreeMemory(list_ptr as *const c_void);
                }
                WlanCloseHandle(handle, std::ptr::null());
            }
        }
        NetworkInfo { connected, wifi_ssid }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usage_percent_rounds_and_guards_zero() {
        assert_eq!(usage_percent(0, 0), 0);
        assert_eq!(usage_percent(1, 3), 33);
        assert_eq!(usage_percent(2, 3), 67);
        assert_eq!(usage_percent(100, 50), 100);
    }

    #[test]
    fn memory_info_subtracts_available() {
        let info = memory_info(32 * 1024 * 1024 * 1024, 8 * 1024 * 1024 * 1024);
        assert_eq!(info.used_bytes, 24 * 1024 * 1024 * 1024);
        assert_eq!(info.percent, 75);
        assert_eq!(bytes_to_gb(32 * 1024 * 1024 * 1024), 32.0);
    }

    #[test]
    fn primary_bluetooth_battery_picks_highest_known() {
        let devices = vec![
            BluetoothDevice { id: "a".into(), name: "鼠".into(), battery: Some(45) },
            BluetoothDevice { id: "b".into(), name: "键盘".into(), battery: Some(94) },
            BluetoothDevice { id: "c".into(), name: "耳机".into(), battery: None },
        ];
        assert_eq!(primary_bluetooth_battery(&devices), Some(94));
        assert_eq!(primary_bluetooth_battery(&[]), None);
    }
}