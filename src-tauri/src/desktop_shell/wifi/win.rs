//! Windows WLAN API 实现：网络枚举、当前连接读取、配置创建与连接等待。

use super::*;
use std::ffi::c_void;
use std::time::{Duration, Instant};

use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::NetworkManagement::WiFi::{
    wlan_connection_mode_profile, wlan_interface_state_connected,
    wlan_intf_opcode_current_connection, WlanCloseHandle, WlanConnect, WlanEnumInterfaces,
    WlanFreeMemory, WlanGetAvailableNetworkList, WlanOpenHandle, WlanQueryInterface, WlanScan,
    WlanSetProfile, DOT11_SSID, WLAN_AVAILABLE_NETWORK, WLAN_AVAILABLE_NETWORK_CONNECTED,
    WLAN_AVAILABLE_NETWORK_HAS_PROFILE, WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_ADHOC_PROFILES,
    WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_MANUAL_HIDDEN_PROFILES, WLAN_AVAILABLE_NETWORK_LIST,
    WLAN_CONNECTION_ATTRIBUTES, WLAN_CONNECTION_PARAMETERS, WLAN_INTERFACE_INFO_LIST,
    WLAN_PROFILE_USER,
};

struct WlanClient(HANDLE);

impl Drop for WlanClient {
    fn drop(&mut self) {
        unsafe {
            WlanCloseHandle(self.0, std::ptr::null());
        }
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn wlan_error(action: &str, code: u32) -> String {
    let hint = match code {
        5 => "系统拒绝访问 WLAN 服务",
        50 => "系统不支持该操作",
        87 => "参数无效",
        1062 => "WLAN AutoConfig 服务未运行",
        1168 => "未找到无线网络接口",
        _ => "",
    };
    if hint.is_empty() {
        format!("{action}失败（WLAN 错误码 {code}）")
    } else {
        format!("{action}失败：{hint}（错误码 {code}）")
    }
}

fn open_client() -> Result<WlanClient, String> {
    let mut handle: HANDLE = std::ptr::null_mut();
    let mut negotiated = 0u32;
    let code = unsafe {
        WlanOpenHandle(2, std::ptr::null(), &mut negotiated, &mut handle)
    };
    if code != 0 || handle.is_null() {
        return Err(wlan_error("打开 WLAN 服务", code));
    }
    Ok(WlanClient(handle))
}

fn interfaces(client: &WlanClient) -> Result<Vec<(GUID, i32)>, String> {
    let mut list_ptr: *mut WLAN_INTERFACE_INFO_LIST = std::ptr::null_mut();
    let code = unsafe {
        WlanEnumInterfaces(client.0, std::ptr::null(), &mut list_ptr)
    };
    if code != 0 || list_ptr.is_null() {
        return Err(wlan_error("枚举无线网卡", code));
    }
    let mut out = Vec::new();
    unsafe {
        let count = (*list_ptr).dwNumberOfItems as usize;
        let first = (*list_ptr).InterfaceInfo.as_ptr();
        for index in 0..count {
            let info = &*first.add(index);
            out.push((info.InterfaceGuid, info.isState));
        }
        WlanFreeMemory(list_ptr as *const c_void);
    }
    Ok(out)
}

fn decode_utf16(buffer: &[u16]) -> String {
    let len = buffer.iter().position(|unit| *unit == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..len])
}

fn guid_eq(a: &GUID, b: &GUID) -> bool {
    a.data1 == b.data1 && a.data2 == b.data2 && a.data3 == b.data3 && a.data4 == b.data4
}

fn decode_ssid(ssid: &DOT11_SSID) -> String {
    let len = (ssid.uSSIDLength as usize).min(32);
    String::from_utf8_lossy(&ssid.ucSSID[..len]).to_string()
}

fn current_ssid(client: &WlanClient, guid: &GUID) -> Option<String> {
    unsafe {
        let mut size = 0u32;
        let mut data_ptr: *mut c_void = std::ptr::null_mut();
        let mut value_type = 0i32;
        let code = WlanQueryInterface(
            client.0,
            guid,
            wlan_intf_opcode_current_connection,
            std::ptr::null(),
            &mut size,
            &mut data_ptr,
            &mut value_type,
        );
        if code != 0 || data_ptr.is_null() || (size as usize) < std::mem::size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
            return None;
        }
        let attrs = &*(data_ptr as *const WLAN_CONNECTION_ATTRIBUTES);
        let result = if attrs.isState == wlan_interface_state_connected {
            let ssid = decode_ssid(&attrs.wlanAssociationAttributes.dot11Ssid);
            if ssid.is_empty() { None } else { Some(ssid) }
        } else {
            None
        };
        WlanFreeMemory(data_ptr);
        result
    }
}

fn available_networks(client: &WlanClient, guid: &GUID) -> Result<Vec<RawWifiNetwork>, String> {
    let flags = WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_ADHOC_PROFILES
        | WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_MANUAL_HIDDEN_PROFILES;
    let mut list_ptr: *mut WLAN_AVAILABLE_NETWORK_LIST = std::ptr::null_mut();
    let code = unsafe {
        WlanGetAvailableNetworkList(client.0, guid, flags, std::ptr::null(), &mut list_ptr)
    };
    if code != 0 || list_ptr.is_null() {
        return Err(wlan_error("读取可用 Wi‑Fi 网络", code));
    }
    let mut out = Vec::new();
    unsafe {
        let count = (*list_ptr).dwNumberOfItems as usize;
        let first = std::ptr::addr_of!((*list_ptr).Network) as *const WLAN_AVAILABLE_NETWORK;
        for index in 0..count {
            let network = &*first.add(index);
            let profile_name = decode_utf16(&network.strProfileName);
            let ssid = decode_ssid(&network.dot11Ssid);
            out.push(RawWifiNetwork {
                ssid,
                profile_name,
                secured: network.bSecurityEnabled != 0,
                connected: (network.dwFlags & WLAN_AVAILABLE_NETWORK_CONNECTED) != 0,
                has_profile: (network.dwFlags & WLAN_AVAILABLE_NETWORK_HAS_PROFILE) != 0,
                connectable: network.bNetworkConnectable != 0,
                signal: network.wlanSignalQuality,
                auth: network.dot11DefaultAuthAlgorithm,
                cipher: network.dot11DefaultCipherAlgorithm,
                bss_type: network.dot11BssType,
            });
        }
        WlanFreeMemory(list_ptr as *const c_void);
    }
    Ok(out)
}

fn preferred_interface(list: &[(GUID, i32)]) -> Result<GUID, String> {
    if let Some((guid, _)) = list.iter().find(|(_, state)| *state == wlan_interface_state_connected) {
        return Ok(*guid);
    }
    list.first().map(|(guid, _)| *guid).ok_or_else(|| "未检测到无线网卡".into())
}

pub fn networks(scan: bool) -> WifiNetworksState {
    let client = match open_client() {
        Ok(client) => client,
        Err(message) => return WifiNetworksState::unavailable(message),
    };
    let list = match interfaces(&client) {
        Ok(list) => list,
        Err(message) => return WifiNetworksState::unavailable(message),
    };
    let mut guid = match preferred_interface(&list) {
        Ok(guid) => guid,
        Err(message) => return WifiNetworksState::unavailable(message),
    };
    if scan {
        let scan_code = unsafe {
            WlanScan(client.0, &guid, std::ptr::null(), std::ptr::null(), std::ptr::null())
        };
        if scan_code == 0 {
            std::thread::sleep(Duration::from_millis(900));
        }
    }
    let mut raw = match available_networks(&client, &guid) {
        Ok(raw) => raw,
        Err(message) => return WifiNetworksState::unavailable(message),
    };
    if raw.is_empty() {
        for (candidate, _) in &list {
            if guid_eq(candidate, &guid) {
                continue;
            }
            if let Ok(other) = available_networks(&client, candidate) {
                if !other.is_empty() {
                    guid = *candidate;
                    raw = other;
                    break;
                }
            }
        }
    }
    let current = current_ssid(&client, &guid);
    let networks = build_networks(raw, current.as_deref());
    WifiNetworksState {
        available: true,
        current_ssid: current,
        networks,
        message: None,
    }
}

fn set_profile(client: &WlanClient, guid: &GUID, ssid: &str, xml: &str) -> Result<(), String> {
    let xml_wide = wide(xml);
    let mut reason = 0u32;
    let code = unsafe {
        WlanSetProfile(
            client.0,
            guid,
            WLAN_PROFILE_USER,
            xml_wide.as_ptr(),
            std::ptr::null(),
            1,
            std::ptr::null(),
            &mut reason,
        )
    };
    if code == 0 {
        return Ok(());
    }
    // 部分系统策略下 per-user 标记不可用，回退为默认（all-user）配置再试一次。
    let mut fallback_reason = 0u32;
    let fallback = unsafe {
        WlanSetProfile(
            client.0,
            guid,
            0,
            xml_wide.as_ptr(),
            std::ptr::null(),
            1,
            std::ptr::null(),
            &mut fallback_reason,
        )
    };
    if fallback == 0 {
        return Ok(());
    }
    let reason_code = if fallback_reason != 0 { fallback_reason } else { reason };
    Err(format!(
        "为「{ssid}」创建 Wi‑Fi 配置失败（错误码 {code}/{fallback}，原因码 {reason_code}）"
    ))
}

pub fn connect(ssid: &str, password: Option<&str>) -> Result<String, String> {
    let ssid = ssid.trim();
    if ssid.is_empty() {
        return Err("Wi‑Fi 名称不能为空".into());
    }
    let client = open_client()?;
    let list = interfaces(&client)?;
    let mut target: Option<(GUID, RawWifiNetwork)> = None;
    for (guid, _) in &list {
        if current_ssid(&client, guid).as_deref() == Some(ssid) {
            // 已连接目标网络：幂等返回，不触发 WlanConnect 导致短暂断网。
            return Ok(ssid.to_string());
        }
        if let Ok(raw) = available_networks(&client, guid) {
            let entry = raw
                .iter()
                .find(|network| network.ssid.trim() == ssid && network.has_profile)
                .or_else(|| raw.iter().find(|network| network.ssid.trim() == ssid))
                .cloned();
            if let Some(entry) = entry {
                target = Some((*guid, entry));
                break;
            }
        }
    }
    let (guid, entry) = target.ok_or_else(|| {
        format!("未找到名为「{ssid}」的可用 Wi‑Fi 网络，请刷新后重试")
    })?;
    if !entry.connectable {
        return Err(format!("网络「{ssid}」当前不可连接"));
    }
    let profile_name = if entry.has_profile && !entry.profile_name.is_empty() {
        entry.profile_name.clone()
    } else {
        let kind = profile_kind(entry.secured, entry.auth, entry.cipher)?;
        let xml = build_profile_xml(ssid, kind, entry.cipher, password)?;
        set_profile(&client, &guid, ssid, &xml)?;
        ssid.to_string()
    };
    let profile_wide = wide(&profile_name);
    let params = WLAN_CONNECTION_PARAMETERS {
        wlanConnectionMode: wlan_connection_mode_profile,
        strProfile: profile_wide.as_ptr(),
        pDot11Ssid: std::ptr::null_mut(),
        pDesiredBssidList: std::ptr::null_mut(),
        dot11BssType: entry.bss_type,
        dwFlags: 0,
    };
    let code = unsafe {
        WlanConnect(client.0, &guid, &params, std::ptr::null())
    };
    if code != 0 {
        return Err(wlan_error(&format!("连接「{ssid}」"), code));
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if current_ssid(&client, &guid).as_deref() == Some(ssid) {
            return Ok(ssid.to_string());
        }
        if Instant::now() >= deadline {
            return Err(format!("连接「{ssid}」超时，请检查密码或信号后重试"));
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}
