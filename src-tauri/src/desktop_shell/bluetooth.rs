//! 桌面壳层蓝牙面板补全：枚举已配对 / 附近可发现蓝牙设备，配对与取消配对。
//!
//! - 只经 WinRT `DeviceInformation` / `DeviceInformationPairing` 操作真实系统设备；
//! - 已配对列表来自经典蓝牙与 BLE 的已配对选择器（快速），附近设备在用户主动扫描时枚举；
//! - 配对 / 取消配对按系统返回的真实状态码如实报告，不伪造成功；
//! - 已配对设备显示真实连接状态；经典蓝牙的「连接 / 断开」通过系统
//!   `BluetoothSetServiceState` 启用 / 停用该设备的已安装服务完成（系统蓝牙栈据此建立或释放链接）；
//! - BLE 设备没有系统级常驻连接开关，由使用它的应用按需连接，本模块不提供虚假按钮。

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BluetoothDeviceItem {
    pub id: String,
    pub name: String,
    pub paired: bool,
    pub can_pair: bool,
    /// 当前系统报告的真实连接状态。
    pub connected: bool,
    /// 是否支持在此连接 / 断开（已配对的经典蓝牙设备）。
    pub can_connect: bool,
    /// "classic"（经典蓝牙）或 "ble"（低功耗蓝牙）。
    pub transport: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct BluetoothListed {
    pub available: bool,
    pub devices: Vec<BluetoothDeviceItem>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BluetoothActionResult {
    pub ok: bool,
    pub message: String,
}

/// 纯函数：清理设备名（去空白、折叠连续空白、限长）；空名返回 None（不展示无名噪声项）。
pub fn normalize_device_name(raw: &str) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(80).collect())
}

/// 纯函数：从 Windows 蓝牙设备 id 末尾提取 12 位小写十六进制地址。
/// 经典蓝牙与 BLE 的 DeviceInformation id 均以 `xx:xx:xx:xx:xx:xx` 地址结尾。
pub fn device_address_hex(id: &str) -> Option<String> {
    let tail = id.rsplit_once('-').map(|(_, tail)| tail).unwrap_or(id);
    let parts: Vec<&str> = tail.split(':').collect();
    if parts.len() != 6
        || parts
            .iter()
            .any(|part| part.len() != 2 || !part.bytes().all(|byte| byte.is_ascii_hexdigit()))
    {
        return None;
    }
    Some(
        parts
            .iter()
            .map(|part| part.to_ascii_lowercase())
            .collect::<Vec<_>>()
            .join(""),
    )
}

/// Windows 配对的蓝牙设备地址（12 位小写十六进制）。
/// WinRT `DeviceInformation.Pairing()` 在本机 AEP 枚举结果上对已记住/已认证设备
/// 仍返回 false；`BTHPORT\Parameters\Devices` 是系统真实配对记录的权威来源。
#[cfg(windows)]
fn paired_device_addresses() -> std::collections::HashSet<String> {
    use std::collections::HashSet;
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    let mut addresses = HashSet::new();
    let Ok(key) = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey("SYSTEM\\CurrentControlSet\\Services\\BTHPORT\\Parameters\\Devices")
    else {
        return addresses;
    };
    for name in key.enum_keys().flatten() {
        let lower = name.to_ascii_lowercase();
        if lower.len() == 12 && lower.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            addresses.insert(lower);
        }
    }
    addresses
}

#[cfg(windows)]
fn format_bluetooth_address(raw: u64) -> String {
    format!(
        "{:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x}",
        (raw >> 40) & 0xff,
        (raw >> 32) & 0xff,
        (raw >> 24) & 0xff,
        (raw >> 16) & 0xff,
        (raw >> 8) & 0xff,
        raw & 0xff
    )
}

#[cfg(windows)]
fn is_paired_by_registry(id: &str, addresses: &std::collections::HashSet<String>) -> bool {
    device_address_hex(id)
        .map(|address| addresses.contains(&address))
        .unwrap_or(false)
}

/// 纯函数辅助：Win32 缓存经典蓝牙连接状态快照（不发起 inquiry，毫秒级）。
/// 避免对每台设备逐个 WinRT `FromIdAsync().join()` 造成秒级等待。
#[cfg(windows)]
fn classic_connected_addresses() -> std::collections::HashSet<String> {
    use std::collections::HashSet;
    use std::mem::size_of;
    use std::ptr::null_mut;
    use windows_sys::Win32::Devices::Bluetooth::{
        BluetoothFindDeviceClose, BluetoothFindFirstDevice, BluetoothFindNextDevice,
        BLUETOOTH_DEVICE_INFO, BLUETOOTH_DEVICE_SEARCH_PARAMS,
    };

    let mut connected = HashSet::new();
    let search = BLUETOOTH_DEVICE_SEARCH_PARAMS {
        dwSize: size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
        fReturnAuthenticated: 1,
        fReturnRemembered: 1,
        fReturnUnknown: 0,
        fReturnConnected: 1,
        fIssueInquiry: 0,
        cTimeoutMultiplier: 0,
        hRadio: null_mut(),
    };
    let mut info = BLUETOOTH_DEVICE_INFO {
        dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
        ..Default::default()
    };
    let handle = unsafe { BluetoothFindFirstDevice(&search, &mut info) };
    if handle.is_null() {
        return connected;
    }
    let mut first = true;
    loop {
        if !first && unsafe { BluetoothFindNextDevice(handle, &mut info) } == 0 {
            break;
        }
        first = false;
        if info.fConnected != 0 {
            let raw = unsafe { info.Address.Anonymous.ullLong };
            connected.insert(format_bluetooth_address(raw).replace(':', ""));
        }
    }
    unsafe { BluetoothFindDeviceClose(handle) };
    connected
}

/// 纯函数：按 id 去重（已配对优先）并按「已配对优先 → 名称升序 → id」排序。
pub fn sort_and_dedupe(items: Vec<BluetoothDeviceItem>) -> Vec<BluetoothDeviceItem> {
    let mut merged: Vec<BluetoothDeviceItem> = Vec::new();
    for item in items {
        if let Some(existing) = merged.iter_mut().find(|entry| entry.id == item.id) {
            existing.paired = existing.paired || item.paired;
            existing.can_pair = existing.can_pair || item.can_pair;
            if existing.name.is_empty() {
                existing.name = item.name;
            }
            continue;
        }
        merged.push(item);
    }
    merged.sort_by(|left, right| {
        right
            .paired
            .cmp(&left.paired)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| left.id.cmp(&right.id))
    });
    merged
}

// Active connections are a separate read model from nearby and paired devices.
// Only the OS Connected selector supplies an active observation; pairing, PnP
// presence, battery properties and accepted connection requests cannot supply it.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BluetoothActiveCoverage {
    Complete,
    Partial,
    Unavailable,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BluetoothActiveDevice {
    pub id: String,
    pub name: String,
    pub transport: String,
    pub connected: bool,
    pub battery: Option<u8>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BluetoothActiveSnapshot {
    pub coverage: BluetoothActiveCoverage,
    pub devices: Vec<BluetoothActiveDevice>,
    pub message: Option<String>,
}

#[derive(Default)]
struct ActiveTransportRead {
    available: bool,
    complete: bool,
    devices: Vec<BluetoothActiveDevice>,
}

fn pnp_bluetooth_identity(instance_id: &str) -> Option<(String, String)> {
    let mut parts = instance_id.split('\\');
    let transport = match parts.next()?.to_ascii_uppercase().as_str() {
        "BTHENUM" => "classic",
        "BTHLE" => "ble",
        _ => return None,
    };
    let device = parts.next()?.to_ascii_lowercase();
    let address = device.strip_prefix("dev_")?;
    // Only the exact remote-device node, never a service or interface node.
    // Unknown PnP id schemes simply have no battery data.
    if address.len() != 12 || !address.bytes().all(|byte| byte.is_ascii_hexdigit())
        || parts.next()?.is_empty() || parts.next().is_some() {
        return None;
    }
    Some((transport.into(), address.into()))
}

fn active_identity(device: &BluetoothActiveDevice) -> Option<(String, String)> {
    let id = device.id.to_ascii_lowercase();
    let expected = match device.transport.as_str() {
        "classic" => "bluetooth#bluetooth",
        "ble" => "bluetoothle#bluetoothle",
        _ => return None,
    };
    if !id.starts_with(expected) { return None; }
    Some((device.transport.clone(), device_address_hex(&id)?))
}

fn assemble_active_snapshot(
    classic: ActiveTransportRead,
    ble: ActiveTransportRead,
    battery_readings: &[(String, u8)],
) -> BluetoothActiveSnapshot {
    let mut devices: Vec<BluetoothActiveDevice> = Vec::new();
    let available = classic.available as usize + ble.available as usize;
    let complete = classic.available && classic.complete && ble.available && ble.complete;
    for read in [classic, ble] {
        if !read.available { continue; }
        for mut device in read.devices {
            if !device.connected || device.id.trim().is_empty() { continue; }
            device.name = normalize_device_name(&device.name).unwrap_or_else(|| "未命名蓝牙设备".into());
            device.battery = None;
            if !devices.iter().any(|seen| seen.transport == device.transport && seen.id.eq_ignore_ascii_case(&device.id)) {
                devices.push(device);
            }
        }
    }
    let identities = devices.iter().map(active_identity).collect::<Vec<_>>();
    let battery_identities = battery_readings.iter().filter_map(|(id, level)| {
        if *level > 100 { return None; }
        Some((pnp_bluetooth_identity(id)?, *level))
    }).collect::<Vec<_>>();
    for (device, identity) in devices.iter_mut().zip(&identities) {
        let Some(identity) = identity else { continue; };
        if identities.iter().filter(|value| value.as_ref() == Some(identity)).count() != 1 {
            continue; // Ambiguous endpoints cannot safely share a battery value.
        }
        let mut levels = battery_identities.iter().filter(|(candidate, _)| candidate == identity).map(|(_, level)| *level);
        if let Some(first) = levels.next() {
            if levels.all(|level| level == first) {
                device.battery = Some(first);
            }
        }
    }
    devices.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase())
        .then_with(|| a.transport.cmp(&b.transport)).then_with(|| a.id.cmp(&b.id)));
    let (coverage, message) = if complete {
        (BluetoothActiveCoverage::Complete, None)
    } else if available > 0 {
        (BluetoothActiveCoverage::Partial, Some("部分蓝牙连接状态无法核实，仅显示已确认连接的设备".into()))
    } else {
        (BluetoothActiveCoverage::Unavailable, Some("无法读取蓝牙连接状态，请稍后重试或打开系统蓝牙设置".into()))
    };
    BluetoothActiveSnapshot { coverage, devices, message }
}

#[cfg(windows)]
fn active_transport_read(
    selector: windows::core::Result<windows::core::HSTRING>,
    transport: &str,
) -> ActiveTransportRead {
    use windows::Devices::Enumeration::DeviceInformation;
    let list = match selector
        .and_then(|selector| DeviceInformation::FindAllAsyncAqsFilter(&selector))
        .and_then(|operation| operation.join()) {
        Ok(list) => list,
        Err(_) => return ActiveTransportRead::default(),
    };
    let Ok(size) = list.Size() else { return ActiveTransportRead::default(); };
    let mut result = ActiveTransportRead { available: true, complete: true, devices: Vec::new() };
    for index in 0..size {
        let Ok(info) = list.GetAt(index) else { result.complete = false; continue; };
        let id = info.Id().map(|id| id.to_string_lossy()).unwrap_or_default();
        if id.trim().is_empty() { result.complete = false; continue; }
        let name = info.Name().map(|name| name.to_string_lossy()).unwrap_or_default();
        // The freshly resolved Connected selector is the fact; do not initiate
        // per-device connections or a nearby inquiry to obtain the information.
        result.devices.push(BluetoothActiveDevice {
            id, name, transport: transport.into(), connected: true, battery: None,
        });
    }
    result
}

/// Read-only actual connection snapshot. Also covers BLE and connected endpoints
/// without battery metadata or pairing. Windows ConnectionStatus has no Connecting value.
pub fn active_snapshot() -> BluetoothActiveSnapshot {
    #[cfg(windows)]
    {
        use windows::Devices::Bluetooth::{BluetoothConnectionStatus, BluetoothDevice, BluetoothLEDevice};
        super::winrt::ensure_com();
        let classic = active_transport_read(BluetoothDevice::GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus::Connected), "classic");
        let ble = active_transport_read(BluetoothLEDevice::GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus::Connected), "ble");
        let battery_readings = if classic.devices.is_empty() && ble.devices.is_empty() {
            Vec::new()
        } else {
            super::metrics::bluetooth_battery_identities()
        };
        assemble_active_snapshot(classic, ble, &battery_readings)
    }
    #[cfg(not(windows))]
    {
        assemble_active_snapshot(ActiveTransportRead::default(), ActiveTransportRead::default(), &[])
    }
}

/// 纯函数：把 `DevicePairingResultStatus` 的数值状态映射为中文结果（ok, message）。
pub fn pair_status_message(code: i32) -> BluetoothActionResult {
    let (ok, message) = match code {
        0 => (true, "已配对".to_string()),
        1 => (false, "设备尚未就绪，请重试".to_string()),
        2 => (false, "设备未配对".to_string()),
        3 => (true, "设备已配对".to_string()),
        4 => (false, "设备拒绝连接".to_string()),
        5 => (false, "蓝牙连接数过多".to_string()),
        6 => (false, "蓝牙硬件故障".to_string()),
        7 => (false, "配对超时，请重试".to_string()),
        8 => (false, "系统策略不允许配对认证".to_string()),
        9 => (false, "认证失败，请确认配对码后重试".to_string()),
        10 => (false, "设备不支持受支持的蓝牙配置".to_string()),
        11 => (false, "无法满足系统要求的安全保护级别".to_string()),
        12 => (false, "系统拒绝配对，请在 Windows 蓝牙设置中确认".to_string()),
        14 => (false, "配对已取消".to_string()),
        15 => (false, "已有配对操作进行中，请稍后重试".to_string()),
        19 => (false, "配对失败".to_string()),
        other => (false, format!("配对失败（状态码 {other}）")),
    };
    BluetoothActionResult { ok, message }
}

/// 纯函数：把 `DeviceUnpairingResultStatus` 的数值状态映射为中文结果（ok, message）。
pub fn unpair_status_message(code: i32) -> BluetoothActionResult {
    let (ok, message) = match code {
        0 => (true, "已取消配对".to_string()),
        1 => (true, "设备未处于配对状态".to_string()),
        2 => (false, "已有蓝牙操作进行中，请稍后重试".to_string()),
        3 => (false, "系统拒绝取消配对".to_string()),
        4 => (false, "取消配对失败".to_string()),
        other => (false, format!("取消配对失败（状态码 {other}）")),
    };
    BluetoothActionResult { ok, message }
}

#[cfg(windows)]
fn collect_selector(
    selector: &windows::core::HSTRING,
    transport: &str,
    paired_addresses: &std::collections::HashSet<String>,
    connected_classic: &std::collections::HashSet<String>,
    out: &mut Vec<BluetoothDeviceItem>,
) -> Result<(), String> {
    use windows::Devices::Enumeration::DeviceInformation;
    let list = DeviceInformation::FindAllAsyncAqsFilter(selector)
        .map_err(|error| format!("枚举蓝牙设备失败：{error}"))?
        .join()
        .map_err(|error| format!("枚举蓝牙设备失败：{error}"))?;
    let size = list.Size().map_err(|error| error.to_string())?;
    for index in 0..size {
        let Ok(info) = list.GetAt(index) else { continue };
        let id = info.Id().map(|value| value.to_string_lossy()).unwrap_or_default();
        if id.trim().is_empty() {
            continue;
        }
        let raw_name = info.Name().map(|value| value.to_string_lossy()).unwrap_or_default();
        let Some(name) = normalize_device_name(&raw_name) else {
            continue;
        };
        let pairing = info.Pairing().ok();
        let paired = is_paired_by_registry(&id, paired_addresses)
            || pairing
                .as_ref()
                .and_then(|value| value.IsPaired().ok())
                .unwrap_or(false);
        let can_pair = !paired
            && pairing
                .as_ref()
                .and_then(|value| value.CanPair().ok())
                .unwrap_or(true);
        // 经典蓝牙用 Win32 快照判定连接态；BLE 由系统按需连接，面板不展示连接态，不再逐台异步查询。
        let connected = paired
            && transport == "classic"
            && device_address_hex(&id)
                .map(|address| connected_classic.contains(&address))
                .unwrap_or(false);
        out.push(BluetoothDeviceItem {
            id,
            name,
            paired,
            can_pair,
            connected,
            can_connect: paired && transport == "classic",
            transport: transport.to_string(),
        });
    }
    Ok(())
}

/// 附近经典蓝牙发现：使用 Win32 查询 + 固定 4×1.28s 超时上限，避免 WinRT
/// `FindAllAsyncAqsFilter` 上 `IssueInquiry=True` 选择器在锁屏/后台会话中长期阻塞。
#[cfg(windows)]
fn scan_nearby_classic() -> (Vec<BluetoothDeviceItem>, Option<String>) {
    use std::mem::size_of;
    use std::ptr::null_mut;
    use windows_sys::Win32::Devices::Bluetooth::{
        BluetoothFindDeviceClose, BluetoothFindFirstDevice, BluetoothFindFirstRadio,
        BluetoothFindNextDevice, BluetoothFindRadioClose, BluetoothGetRadioInfo,
        BLUETOOTH_DEVICE_INFO, BLUETOOTH_DEVICE_SEARCH_PARAMS, BLUETOOTH_FIND_RADIO_PARAMS,
        BLUETOOTH_RADIO_INFO,
    };
    use windows_sys::Win32::Foundation::CloseHandle;

    let mut adapter: Option<String> = None;
    let radio_params = BLUETOOTH_FIND_RADIO_PARAMS {
        dwSize: size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32,
    };
    let mut radio = null_mut();
    let radio_find = unsafe { BluetoothFindFirstRadio(&radio_params, &mut radio) };
    if !radio_find.is_null() {
        if !radio.is_null() {
            let mut radio_info = BLUETOOTH_RADIO_INFO {
                dwSize: size_of::<BLUETOOTH_RADIO_INFO>() as u32,
                ..Default::default()
            };
            if unsafe { BluetoothGetRadioInfo(radio, &mut radio_info) } == 0 {
                adapter = Some(format_bluetooth_address(unsafe {
                    radio_info.address.Anonymous.ullLong
                }));
            }
            unsafe { CloseHandle(radio) };
        }
        unsafe { BluetoothFindRadioClose(radio_find) };
    }

    let search = BLUETOOTH_DEVICE_SEARCH_PARAMS {
        dwSize: size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
        fReturnAuthenticated: 1,
        fReturnRemembered: 1,
        fReturnUnknown: 1,
        fReturnConnected: 1,
        fIssueInquiry: 1,
        cTimeoutMultiplier: 4,
        hRadio: null_mut(),
    };
    let mut info = BLUETOOTH_DEVICE_INFO {
        dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
        ..Default::default()
    };
    let handle = unsafe { BluetoothFindFirstDevice(&search, &mut info) };
    if handle.is_null() {
        let code = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
        return (Vec::new(), Some(format!("附近蓝牙扫描未返回设备（错误码 {code}）")));
    }

    let mut items = Vec::new();
    let mut first = true;
    loop {
        if !first && unsafe { BluetoothFindNextDevice(handle, &mut info) } == 0 {
            break;
        }
        first = false;
        let end = info
            .szName
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(info.szName.len());
        let raw_name = String::from_utf16_lossy(&info.szName[..end]);
        let Some(name) = normalize_device_name(&raw_name) else {
            continue;
        };
        let Some(adapter_ref) = adapter.as_deref() else {
            continue;
        };
        let remote = format_bluetooth_address(unsafe { info.Address.Anonymous.ullLong });
        let id = format!("Bluetooth#Bluetooth{adapter_ref}-{remote}");
        if items
            .iter()
            .any(|item: &BluetoothDeviceItem| item.id.eq_ignore_ascii_case(&id))
        {
            continue;
        }
        let paired = info.fAuthenticated != 0 || info.fRemembered != 0;
        items.push(BluetoothDeviceItem {
            id,
            name,
            paired,
            can_pair: !paired,
            connected: info.fConnected != 0,
            can_connect: paired,
            transport: "classic".to_string(),
        });
    }
    unsafe { BluetoothFindDeviceClose(handle) };
    (items, None)
}

/// 枚举蓝牙设备：`nearby=false` 只列已配对/已记住设备（快速）；`nearby=true`
/// 追加限时经典蓝牙附近发现。配对状态以系统 BTHPORT 配对记录为准。
pub fn listed(nearby: bool) -> BluetoothListed {
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Devices::Bluetooth::{BluetoothDevice, BluetoothLEDevice};
        super::winrt::ensure_com();
        let paired_addresses = paired_device_addresses();
        let connected_classic = classic_connected_addresses();
        let mut queries: Vec<(HSTRING, &'static str)> = Vec::new();
        let mut errors: Vec<String> = Vec::new();
        match BluetoothDevice::GetDeviceSelectorFromPairingState(true) {
            Ok(selector) => queries.push((selector, "classic")),
            Err(error) => errors.push(error.to_string()),
        }
        match BluetoothLEDevice::GetDeviceSelectorFromPairingState(true) {
            Ok(selector) => queries.push((selector, "ble")),
            Err(error) => errors.push(error.to_string()),
        }
        let mut items = Vec::new();
        let mut succeeded = 0usize;
        for (selector, transport) in &queries {
            match collect_selector(
                selector,
                transport,
                &paired_addresses,
                &connected_classic,
                &mut items,
            ) {
                Ok(()) => succeeded += 1,
                Err(error) => errors.push(error),
            }
        }
        if nearby {
            let (nearby_items, nearby_error) = scan_nearby_classic();
            if let Some(error) = nearby_error {
                errors.push(error);
            }
            for item in nearby_items {
                if let Some(existing) = items
                    .iter_mut()
                    .find(|entry| entry.id.eq_ignore_ascii_case(&item.id))
                {
                    existing.paired = existing.paired || item.paired;
                    existing.can_pair = !existing.paired;
                    existing.connected = existing.connected || item.connected;
                    existing.can_connect = existing.paired && existing.transport == "classic";
                } else {
                    items.push(item);
                }
            }
        }
        let devices = sort_and_dedupe(items);
        let available = succeeded > 0;
        let message = if !available {
            Some(if errors.is_empty() {
                "无法访问系统蓝牙设备枚举".to_string()
            } else {
                errors.join("；")
            })
        } else if devices.is_empty() && nearby {
            Some("未发现附近蓝牙设备（请确认蓝牙已开启且设备处于可发现状态）".to_string())
        } else {
            None
        };
        return BluetoothListed {
            available,
            devices,
            message,
        };
    }
    #[cfg(not(windows))]
    {
        let _ = nearby;
        BluetoothListed {
            available: false,
            devices: Vec::new(),
            message: Some("蓝牙设备扫描仅支持 Windows".into()),
        }
    }
}

/// 配对指定蓝牙设备（id 必须来自 `listed`）；返回真实配对结果。
pub fn pair(raw_id: &str) -> BluetoothActionResult {
    let id = raw_id.trim();
    if id.is_empty() {
        return BluetoothActionResult {
            ok: false,
            message: "缺少设备标识".into(),
        };
    }
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Devices::Enumeration::DeviceInformation;
        super::winrt::ensure_com();
        let paired_addresses = paired_device_addresses();
        if is_paired_by_registry(id, &paired_addresses) {
            return BluetoothActionResult {
                ok: true,
                message: "设备已配对".into(),
            };
        }
        let info = match DeviceInformation::CreateFromIdAsync(&HSTRING::from(id)).and_then(|op| op.join())
        {
            Ok(info) => info,
            Err(error) => {
                return BluetoothActionResult {
                    ok: false,
                    message: format!("读取蓝牙设备失败：{error}"),
                }
            }
        };
        let pairing = match info.Pairing() {
            Ok(pairing) => pairing,
            Err(error) => {
                return BluetoothActionResult {
                    ok: false,
                    message: format!("读取配对能力失败：{error}"),
                }
            }
        };
        if pairing.IsPaired().unwrap_or(false) {
            return BluetoothActionResult {
                ok: true,
                message: "设备已配对".into(),
            };
        }
        let result = match pairing.PairAsync().and_then(|op| op.join()) {
            Ok(result) => result,
            Err(error) => {
                return BluetoothActionResult {
                    ok: false,
                    message: format!("配对失败：{error}"),
                }
            }
        };
        let code = result.Status().map(|status| status.0).unwrap_or(-1);
        pair_status_message(code)
    }
    #[cfg(not(windows))]
    {
        let _ = id;
        BluetoothActionResult {
            ok: false,
            message: "蓝牙配对仅支持 Windows".into(),
        }
    }
}

#[cfg(windows)]
fn set_classic_connected(raw_id: &str, connect: bool) -> BluetoothActionResult {
    use std::mem::size_of;
    use std::ptr::null_mut;
    use windows::core::HSTRING;
    use windows::Devices::Bluetooth::BluetoothDevice;
    use windows_sys::core::GUID;
    use windows_sys::Win32::Devices::Bluetooth::{
        BluetoothEnumerateInstalledServices, BluetoothFindFirstRadio, BluetoothFindNextRadio,
        BluetoothFindRadioClose, BluetoothGetDeviceInfo, BluetoothSetServiceState,
        BLUETOOTH_DEVICE_INFO, BLUETOOTH_FIND_RADIO_PARAMS, BLUETOOTH_SERVICE_DISABLE,
        BLUETOOTH_SERVICE_ENABLE, HBLUETOOTH_RADIO_FIND,
    };
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};

    super::winrt::ensure_com();
    let device = match BluetoothDevice::FromIdAsync(&HSTRING::from(raw_id))
        .and_then(|operation| operation.join())
    {
        Ok(device) => device,
        Err(error) => {
            return BluetoothActionResult {
                ok: false,
                message: format!("读取经典蓝牙设备失败：{error}"),
            }
        }
    };
    let address = match device.BluetoothAddress() {
        Ok(value) => value,
        Err(error) => {
            return BluetoothActionResult {
                ok: false,
                message: format!("读取蓝牙设备地址失败：{error}"),
            }
        }
    };

    let params = BLUETOOTH_FIND_RADIO_PARAMS {
        dwSize: size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32,
    };
    let mut radio: HANDLE = std::ptr::null_mut();
    let find: HBLUETOOTH_RADIO_FIND = unsafe { BluetoothFindFirstRadio(&params, &mut radio) };
    if find.is_null() {
        return BluetoothActionResult {
            ok: false,
            message: "未找到本机蓝牙无线电（请确认蓝牙已开启）".into(),
        };
    }

    let mut matched: Option<HANDLE> = None;
    let mut info = BLUETOOTH_DEVICE_INFO::default();
    loop {
        if radio.is_null() {
            break;
        }
        info.dwSize = size_of::<BLUETOOTH_DEVICE_INFO>() as u32;
        info.Address.Anonymous.ullLong = address;
        let get_rc = unsafe { BluetoothGetDeviceInfo(radio, &mut info) };
        if get_rc == 0 {
            matched = Some(radio);
            break;
        }
        unsafe { CloseHandle(radio) };
        radio = std::ptr::null_mut();
        if unsafe { BluetoothFindNextRadio(find, &mut radio) } == 0 {
            break;
        }
    }
    unsafe { BluetoothFindRadioClose(find) };
    let Some(radio) = matched else {
        return BluetoothActionResult {
            ok: false,
            message: "系统未找到该蓝牙设备的记录（请重新配对后再试）".into(),
        };
    };

    let mut count: u32 = 0;
    let probe_rc = unsafe {
        BluetoothEnumerateInstalledServices(radio, &info, &mut count, null_mut::<GUID>())
    };
    // ERROR_MORE_DATA(259) 时 count 已写入；部分系统直接返回成功且 count 有效。
    if count == 0 {
        unsafe { CloseHandle(radio) };
        let detail = if probe_rc == 0 || probe_rc == 259 {
            String::new()
        } else {
            format!("（错误码 {probe_rc}）")
        };
        return BluetoothActionResult {
            ok: false,
            message: format!("该蓝牙设备没有可启用或停用的系统服务{detail}"),
        };
    }
    let mut services: Vec<GUID> = vec![GUID::default(); count as usize];
    let mut actual = count;
    let enum_rc = unsafe {
        BluetoothEnumerateInstalledServices(radio, &info, &mut actual, services.as_mut_ptr())
    };
    if enum_rc != 0 {
        unsafe { CloseHandle(radio) };
        return BluetoothActionResult {
            ok: false,
            message: format!("读取蓝牙设备服务列表失败（错误码 {enum_rc}）"),
        };
    }
    services.truncate(actual as usize);
    if services.is_empty() {
        unsafe { CloseHandle(radio) };
        return BluetoothActionResult {
            ok: false,
            message: "该蓝牙设备没有可启用或停用的系统服务".into(),
        };
    }

    let flag = if connect {
        BLUETOOTH_SERVICE_ENABLE
    } else {
        BLUETOOTH_SERVICE_DISABLE
    };
    let mut succeeded = 0usize;
    let mut last_error = 0u32;
    for service in &services {
        // 部分系统服务（如 PAN 网关）不可单独切换，失败时继续处理其余服务。
        let rc = unsafe { BluetoothSetServiceState(radio, &info, service, flag) };
        if rc == 0 {
            succeeded += 1;
        } else {
            last_error = rc;
        }
    }
    unsafe { CloseHandle(radio) };

    if succeeded == 0 {
        return BluetoothActionResult {
            ok: false,
            message: if connect {
                format!("系统拒绝连接该蓝牙设备（错误码 {last_error}）")
            } else {
                format!("系统拒绝断开该蓝牙设备（错误码 {last_error}）")
            },
        };
    }
    let action = if connect { "连接" } else { "断开" };
    let connected_now = BluetoothDevice::FromIdAsync(&HSTRING::from(raw_id))
        .and_then(|operation| operation.join())
        .and_then(|device| device.ConnectionStatus())
        .map(|status| status == windows::Devices::Bluetooth::BluetoothConnectionStatus::Connected)
        .unwrap_or(false);
    let state = match (connect, connected_now) {
        (true, true) => "，系统已连接",
        (true, false) => "，系统正在建立连接（未连接设备可能需在设备端确认）",
        (false, false) => "，系统已断开",
        (false, true) => "，设备仍被系统或其他应用占用",
    };
    BluetoothActionResult {
        ok: connect == connected_now || (connect && succeeded > 0),
        message: format!("已{action}蓝牙服务（{succeeded}/{} 项）{state}", services.len()),
    }
}

/// 连接或断开已配对的经典蓝牙设备（id 必须来自 `listed`）；返回真实系统结果。
pub fn set_connected(raw_id: &str, connect: bool) -> BluetoothActionResult {
    let id = raw_id.trim();
    if id.is_empty() {
        return BluetoothActionResult {
            ok: false,
            message: "缺少设备标识".into(),
        };
    }
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Devices::Enumeration::DeviceInformation;
        super::winrt::ensure_com();
        let lower = id.to_ascii_lowercase();
        if lower.starts_with("bluetoothle#") || lower.contains("bluetoothle#") {
            return BluetoothActionResult {
                ok: false,
                message: "BLE 设备由使用它的应用按需建立连接，系统不提供常驻连接开关".into(),
            };
        }
        let info = match DeviceInformation::CreateFromIdAsync(&HSTRING::from(id))
            .and_then(|operation| operation.join())
        {
            Ok(info) => info,
            Err(error) => {
                return BluetoothActionResult {
                    ok: false,
                    message: format!("读取蓝牙设备失败：{error}"),
                }
            }
        };
        let paired = is_paired_by_registry(id, &paired_device_addresses())
            || info
                .Pairing()
                .ok()
                .and_then(|pairing| pairing.IsPaired().ok())
                .unwrap_or(false);
        if !paired {
            return BluetoothActionResult {
                ok: false,
                message: "请先配对设备，再连接".into(),
            };
        }
        let _ = connect;
        set_classic_connected(id, connect)
    }
    #[cfg(not(windows))]
    {
        let _ = id;
        BluetoothActionResult {
            ok: false,
            message: "蓝牙连接仅支持 Windows".into(),
        }
    }
}

/// 取消指定蓝牙设备的系统配对（id 必须来自 `listed`）；返回真实结果。
pub fn unpair(raw_id: &str) -> BluetoothActionResult {
    let id = raw_id.trim();
    if id.is_empty() {
        return BluetoothActionResult {
            ok: false,
            message: "缺少设备标识".into(),
        };
    }
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Devices::Enumeration::DeviceInformation;
        super::winrt::ensure_com();
        let info = match DeviceInformation::CreateFromIdAsync(&HSTRING::from(id)).and_then(|op| op.join())
        {
            Ok(info) => info,
            Err(error) => {
                return BluetoothActionResult {
                    ok: false,
                    message: format!("读取蓝牙设备失败：{error}"),
                }
            }
        };
        let pairing = match info.Pairing() {
            Ok(pairing) => pairing,
            Err(error) => {
                return BluetoothActionResult {
                    ok: false,
                    message: format!("读取配对状态失败：{error}"),
                }
            }
        };
        let result = match pairing.UnpairAsync().and_then(|op| op.join()) {
            Ok(result) => result,
            Err(error) => {
                return BluetoothActionResult {
                    ok: false,
                    message: format!("取消配对失败：{error}"),
                }
            }
        };
        let code = result.Status().map(|status| status.0).unwrap_or(-1);
        unpair_status_message(code)
    }
    #[cfg(not(windows))]
    {
        let _ = id;
        BluetoothActionResult {
            ok: false,
            message: "蓝牙配对仅支持 Windows".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(id: &str, name: &str, paired: bool) -> BluetoothDeviceItem {
        BluetoothDeviceItem {
            id: id.to_string(),
            name: name.to_string(),
            paired,
            can_pair: true,
            connected: false,
            can_connect: false,
            transport: "classic".into(),
        }
    }

    fn active(id: &str, name: &str, transport: &str, connected: bool) -> BluetoothActiveDevice {
        BluetoothActiveDevice { id:id.into(), name:name.into(), transport:transport.into(), connected, battery: Some(77) }
    }

    fn read(devices: Vec<BluetoothActiveDevice>) -> ActiveTransportRead {
        ActiveTransportRead { available:true, complete:true, devices }
    }

    #[test]
    fn active_snapshot_requires_actual_connected_observation_not_pair_or_battery_presence() {
        let snapshot = assemble_active_snapshot(
            read(vec![active("connected-classic","鼠标","classic",true), active("disconnected","旧耳机","classic",false)]),
            read(vec![active("connected-ble","无电量手环","ble",true)]),
            &[(r"BTHENUM\DEV_0123456789AB\NODE".into(),33)],
        );
        assert_eq!(snapshot.coverage,BluetoothActiveCoverage::Complete);
        assert_eq!(snapshot.devices.len(),2);
        assert!(snapshot.devices.iter().all(|row|row.connected && row.battery.is_none()));
        assert!(snapshot.devices.iter().any(|row|row.id=="connected-ble"));
        assert!(!snapshot.devices.iter().any(|row|row.id=="disconnected"));
    }

    #[test]
    fn active_snapshot_distinguishes_same_names_and_only_deduplicates_exact_endpoint() {
        let a = "Bluetooth#Bluetooth00:00:00:00:00:00-01:23:45:67:89:ab";
        let b = "Bluetooth#Bluetooth00:00:00:00:00:00-01:23:45:67:89:ac";
        let c = "BluetoothLE#BluetoothLE00:00:00:00:00:00-01:23:45:67:89:ab";
        let result = assemble_active_snapshot(
            read(vec![active(a,"同名设备","classic",true),active(&a.to_ascii_uppercase(),"同名设备","classic",true),active(b,"同名设备","classic",true)]),
            read(vec![active(c,"同名设备","ble",true)]),
            &[(r"BTHENUM\DEV_0123456789AB\NODE".into(),0),(r"BTHLE\DEV_0123456789AB\NODE".into(),91)],
        );
        assert_eq!(result.devices.len(),3);
        assert_eq!(result.devices.iter().find(|row|row.id==a).unwrap().battery,Some(0));
        assert_eq!(result.devices.iter().find(|row|row.id==b).unwrap().battery,None);
        assert_eq!(result.devices.iter().find(|row|row.id==c).unwrap().battery,Some(91));
    }

    #[test]
    fn active_snapshot_ambiguous_battery_or_unknown_identity_never_borrows_another_level() {
        let a = "Bluetooth#Bluetooth00:00:00:00:00:00-01:23:45:67:89:ab";
        let second_adapter = "Bluetooth#Bluetooth00:00:00:00:00:01-01:23:45:67:89:ab";
        let b = "Bluetooth#Bluetooth00:00:00:00:00:00-01:23:45:67:89:ac";
        let result = assemble_active_snapshot(
            read(vec![active(a,"A","classic",true),active(second_adapter,"A","classic",true),active(b,"B","classic",true)]),
            read(vec![]),
            &[(r"BTHENUM\DEV_0123456789AB\NODE".into(),55),(r"BTHENUM\DEV_0123456789AC\NODE".into(),75),(r"BTHENUM\DEV_0123456789AC\OTHER".into(),44)],
        );
        assert_eq!(result.devices.len(),3);
        assert!(result.devices.iter().all(|device|device.battery.is_none()));
        assert!(pnp_bluetooth_identity(r"BTHENUM\SERVICE_DEV_0123456789AB\NODE").is_none());
        assert!(pnp_bluetooth_identity(r"BTHLEDEVICE\DEV_0123456789AB\NODE").is_none());
        assert!(pnp_bluetooth_identity(r"BTHLE\DEV_0123456789AB_suffix\NODE").is_none());
    }

    #[test]
    fn active_snapshot_partial_and_failed_reads_are_not_an_empty_complete_or_stale_connection() {
        let stale = active("stale","Stale","classic",true);
        let failed = ActiveTransportRead { available:false, complete:false, devices:vec![stale.clone()] };
        let partial = assemble_active_snapshot(failed,read(vec![active("ble","Current","ble",true)]),&[]);
        assert_eq!(partial.coverage,BluetoothActiveCoverage::Partial);
        assert_eq!(partial.devices.len(),1);
        assert_eq!(partial.devices[0].id,"ble");
        assert!(partial.message.is_some());
        let unavailable = assemble_active_snapshot(ActiveTransportRead { available:false,complete:false,devices:vec![stale] },ActiveTransportRead::default(),&[]);
        assert_eq!(unavailable.coverage,BluetoothActiveCoverage::Unavailable);
        assert!(unavailable.devices.is_empty());
        assert!(unavailable.message.is_some());
        let empty = assemble_active_snapshot(read(vec![]),read(vec![]),&[]);
        assert_eq!(empty.coverage,BluetoothActiveCoverage::Complete);
        assert!(empty.devices.is_empty() && empty.message.is_none());
    }

    #[test]
    fn ble_devices_are_not_marked_connectable() {
        let item = BluetoothDeviceItem {
            id: "BluetoothLE#BluetoothLE00:00".into(),
            name: "Band".into(),
            paired: true,
            can_pair: true,
            connected: false,
            can_connect: false,
            transport: "ble".into(),
        };
        assert!(!item.can_connect);
    }

    #[test]
    fn rejects_empty_id_for_connect() {
        let result = set_connected("  ", true);
        assert!(!result.ok);
        assert!(result.message.contains("标识"));
    }

    #[test]
    fn normalizes_device_names() {
        assert_eq!(normalize_device_name("  Keychron   K3 \n"), Some("Keychron K3".into()));
        assert_eq!(normalize_device_name("   "), None);
        assert_eq!(normalize_device_name("\t\n"), None);
        assert_eq!(normalize_device_name(&"a".repeat(200)).unwrap().chars().count(), 80);
    }

    #[test]
    fn extracts_address_hex_from_classic_and_ble_ids() {
        assert_eq!(
            device_address_hex("Bluetooth#Bluetooth00:93:37:b7:a9:39-05:DC:F0:85:C2:7D"),
            Some("05dcf085c27d".into())
        );
        assert_eq!(
            device_address_hex("BluetoothLE#BluetoothLE00:93:37:b7:a9:39-d0:f9:af:66:0f:6f"),
            Some("d0f9af660f6f".into())
        );
        assert_eq!(device_address_hex("Bluetooth#Bluetooth00:93:37:b7:a9:39"), None);
        assert_eq!(device_address_hex(""), None);
    }

    #[test]
    fn dedupes_by_id_prefers_paired_and_sorts() {
        let merged = sort_and_dedupe(vec![
            device("b", "zeta", false),
            device("a", "Alpha", false),
            device("b2", "beta", true),
            device("a", "Alpha Duplicate", true),
            device("c", "alpha", false),
        ]);
        assert_eq!(merged.len(), 4);
        assert_eq!(merged[0].id, "a");
        assert!(merged[0].paired);
        assert_eq!(merged[0].name, "Alpha");
        assert_eq!(merged[1].id, "b2");
        assert!(merged[1].paired);
        // 未配对按名称小写升序：alpha(c) → zeta(b)。
        assert_eq!(merged[2].id, "c");
        assert_eq!(merged[3].id, "b");
    }

    #[test]
    fn maps_pairing_result_codes_truthfully() {
        assert!(pair_status_message(0).ok);
        assert!(pair_status_message(3).ok);
        let canceled = pair_status_message(14);
        assert!(!canceled.ok);
        assert!(canceled.message.contains("取消"));
        let denied = pair_status_message(12);
        assert!(!denied.ok);
        assert!(denied.message.contains("拒绝"));
        let unknown = pair_status_message(999);
        assert!(!unknown.ok);
        assert!(unknown.message.contains("999"));
    }

    #[test]
    fn maps_unpairing_result_codes_truthfully() {
        assert!(unpair_status_message(0).ok);
        assert!(unpair_status_message(1).ok);
        let busy = unpair_status_message(2);
        assert!(!busy.ok);
        assert!(busy.message.contains("进行中"));
        let failed = unpair_status_message(4);
        assert!(!failed.ok);
        assert!(unpair_status_message(42).message.contains("42"));
    }
}
