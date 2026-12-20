//! 桌面壳层：Windows 原生 WLAN API Wi‑Fi 可用网络枚举与连接。
//!
//! - 列表：WlanEnumInterfaces → WlanGetAvailableNetworkList / WlanQueryInterface；
//!   按 SSID 去重（已连接优先、已保存优先、信号从高到低）。
//! - 连接：已有配置直接 WlanConnect（profile 模式）；开放网络或 WPA/WPA2-Personal
//!   新网络用 WlanSetProfile 创建配置后连接；WPA3 首次连接与企业 802.1X 明确降级到 Windows 设置。
//! - 所有失败返回真实 WLAN 错误码/说明，不伪造连接状态；非 Windows 返回 unavailable。

use serde::{Deserialize, Serialize};

const AUTH_SHARED_KEY: i32 = 2;
const AUTH_WPA: i32 = 3;
const AUTH_WPA_PSK: i32 = 4;
const AUTH_RSNA: i32 = 6;
const AUTH_RSNA_PSK: i32 = 7;
const AUTH_WPA3: i32 = 8;
const AUTH_WPA3_SAE: i32 = 9;
const AUTH_OWE: i32 = 10;
const AUTH_WPA3_ENT: i32 = 11;
const CIPHER_NONE: i32 = 0;
const CIPHER_TKIP: i32 = 2;
const CIPHER_WEP: [i32; 3] = [1, 5, 257];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WifiNetwork {
    pub ssid: String,
    pub signal: u32,
    pub security: String,
    pub secured: bool,
    pub connected: bool,
    pub has_profile: bool,
    pub connectable: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WifiNetworksState {
    pub available: bool,
    pub current_ssid: Option<String>,
    pub networks: Vec<WifiNetwork>,
    pub message: Option<String>,
}

impl WifiNetworksState {
    fn unavailable(message: impl Into<String>) -> Self {
        Self {
            available: false,
            current_ssid: None,
            networks: Vec::new(),
            message: Some(message.into()),
        }
    }
}

#[derive(Debug, Clone)]
struct RawWifiNetwork {
    ssid: String,
    profile_name: String,
    secured: bool,
    connected: bool,
    has_profile: bool,
    connectable: bool,
    signal: u32,
    auth: i32,
    cipher: i32,
    bss_type: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProfileKind {
    Open,
    Wpa2Psk,
    WpaPsk,
}

impl ProfileKind {
    fn xml_auth(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Wpa2Psk => "WPA2PSK",
            Self::WpaPsk => "WPAPSK",
        }
    }
}

fn security_label(secured: bool, auth: i32, cipher: i32) -> String {
    if !secured {
        return "开放".into();
    }
    let label = match auth {
        AUTH_WPA3_SAE => "WPA3‑Personal",
        AUTH_WPA3 | AUTH_WPA3_ENT => "WPA3‑企业",
        AUTH_RSNA_PSK => "WPA2‑Personal",
        AUTH_WPA_PSK => "WPA‑Personal",
        AUTH_RSNA => "WPA2‑企业",
        AUTH_WPA => "WPA‑企业",
        AUTH_SHARED_KEY => "WEP",
        AUTH_OWE => "OWE",
        _ if CIPHER_WEP.contains(&cipher) => "WEP",
        _ => "加密网络",
    };
    label.to_string()
}

/// 纯函数：决定新配置能否由本应用创建（已有配置的网络直接连接，不受限于此）。
fn profile_kind(secured: bool, auth: i32, cipher: i32) -> Result<ProfileKind, String> {
    if !secured && cipher == CIPHER_NONE {
        return Ok(ProfileKind::Open);
    }
    match auth {
        AUTH_RSNA_PSK => Ok(ProfileKind::Wpa2Psk),
        AUTH_WPA_PSK => Ok(ProfileKind::WpaPsk),
        AUTH_WPA3_SAE => Err("WPA3 网络首次连接请在 Windows Wi‑Fi 设置中完成".into()),
        AUTH_WPA | AUTH_RSNA | AUTH_WPA3 | AUTH_WPA3_ENT => {
            Err("该网络需要企业/802.1X 认证，请在 Windows Wi‑Fi 设置中连接".into())
        }
        AUTH_SHARED_KEY | AUTH_OWE => {
            Err("该网络的加密方式暂不支持在此连接，请在 Windows Wi‑Fi 设置中连接".into())
        }
        _ if CIPHER_WEP.contains(&cipher) => {
            Err("该网络使用旧式 WEP 加密，请在 Windows Wi‑Fi 设置中连接".into())
        }
        _ => Err("该网络的加密方式暂不支持在此连接，请在 Windows Wi‑Fi 设置中连接".into()),
    }
}

fn validate_psk(password: &str) -> Result<(), String> {
    let bytes = password.as_bytes();
    if !(8..=63).contains(&bytes.len()) {
        return Err("Wi‑Fi 密码长度需为 8–63 个字符".into());
    }
    if bytes.iter().any(|byte| !(0x20..=0x7e).contains(byte)) {
        return Err("Wi‑Fi 密码需为可见 ASCII 字符；其他字符请改用系统设置连接".into());
    }
    Ok(())
}

fn xml_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// 纯函数：构造 Windows WLAN 配置 XML（SSID / 密码做 XML 转义）。
fn build_profile_xml(
    ssid: &str,
    kind: ProfileKind,
    cipher: i32,
    password: Option<&str>,
) -> Result<String, String> {
    if ssid.is_empty() || ssid.as_bytes().len() > 32 {
        return Err("Wi‑Fi 名称（SSID）无效".into());
    }
    let mut shared_key = String::new();
    if kind != ProfileKind::Open {
        let password = password.unwrap_or("");
        validate_psk(password)?;
        shared_key = format!(
            "<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>{}</keyMaterial></sharedKey>",
            xml_escape(password)
        );
    }
    let encryption = match kind {
        ProfileKind::Open => "none",
        ProfileKind::Wpa2Psk => if cipher == CIPHER_TKIP { "TKIP" } else { "AES" },
        ProfileKind::WpaPsk => if cipher == CIPHER_TKIP { "TKIP" } else { "AES" },
    };
    let escaped_ssid = xml_escape(ssid);
    Ok(format!(
        "<WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\">\
         <name>{escaped_ssid}</name>\
         <SSIDConfig><SSID><name>{escaped_ssid}</name></SSID></SSIDConfig>\
         <connectionType>ESS</connectionType><connectionMode>auto</connectionMode>\
         <MSM><security><authEncryption><authentication>{}</authentication><encryption>{encryption}</encryption><useOneX>false</useOneX></authEncryption>{shared_key}</security></MSM>\
         </WLANProfile>",
        kind.xml_auth()
    ))
}

fn build_networks(raw: Vec<RawWifiNetwork>, current_ssid: Option<&str>) -> Vec<WifiNetwork> {
    let mut list: Vec<WifiNetwork> = Vec::new();
    for item in raw {
        let ssid = item.ssid.trim().to_string();
        if ssid.is_empty() {
            continue;
        }
        let connected = item.connected || current_ssid == Some(ssid.as_str());
        let candidate = WifiNetwork {
            ssid: ssid.clone(),
            signal: item.signal.min(100),
            security: security_label(item.secured, item.auth, item.cipher),
            secured: item.secured,
            connected,
            has_profile: item.has_profile,
            connectable: item.connectable,
        };
        if let Some(existing) = list.iter_mut().find(|network| network.ssid == ssid) {
            existing.signal = existing.signal.max(candidate.signal);
            existing.connected |= candidate.connected;
            existing.has_profile |= candidate.has_profile;
            existing.connectable |= candidate.connectable;
        } else {
            list.push(candidate);
        }
    }
    list.sort_by(|a, b| {
        b.connected
            .cmp(&a.connected)
            .then_with(|| b.has_profile.cmp(&a.has_profile))
            .then_with(|| b.signal.cmp(&a.signal))
            .then_with(|| a.ssid.cmp(&b.ssid))
    });
    list
}

pub fn networks(scan: bool) -> WifiNetworksState {
    #[cfg(windows)]
    {
        win::networks(scan)
    }
    #[cfg(not(windows))]
    {
        let _ = scan;
        WifiNetworksState::unavailable("Wi‑Fi 网络列表仅支持 Windows")
    }
}

pub fn connect(ssid: &str, password: Option<&str>) -> Result<String, String> {
    #[cfg(windows)]
    {
        win::connect(ssid, password)
    }
    #[cfg(not(windows))]
    {
        let _ = (ssid, password);
        Err("Wi‑Fi 连接仅支持 Windows".into())
    }
}

#[cfg(windows)]
mod win;

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(ssid: &str, signal: u32, secured: bool, auth: i32, cipher: i32) -> RawWifiNetwork {
        RawWifiNetwork {
            ssid: ssid.into(),
            profile_name: ssid.into(),
            secured,
            connected: false,
            has_profile: false,
            connectable: true,
            signal,
            auth,
            cipher,
            bss_type: 1,
        }
    }

    #[test]
    fn security_labels_cover_modern_and_legacy_networks() {
        assert_eq!(security_label(false, 1, CIPHER_NONE), "开放");
        assert_eq!(security_label(true, AUTH_WPA3_SAE, 0), "WPA3‑Personal");
        assert_eq!(security_label(true, AUTH_RSNA_PSK, 0), "WPA2‑Personal");
        assert_eq!(security_label(true, AUTH_WPA_PSK, 0), "WPA‑Personal");
        assert_eq!(security_label(true, AUTH_RSNA, 0), "WPA2‑企业");
        assert_eq!(security_label(true, AUTH_SHARED_KEY, 1), "WEP");
    }

    #[test]
    fn profile_kind_accepts_open_wpa2_and_rejects_unsupported() {
        assert_eq!(profile_kind(false, 1, CIPHER_NONE), Ok(ProfileKind::Open));
        assert_eq!(profile_kind(true, AUTH_RSNA_PSK, 4), Ok(ProfileKind::Wpa2Psk));
        assert_eq!(profile_kind(true, AUTH_WPA_PSK, 2), Ok(ProfileKind::WpaPsk));
        assert!(profile_kind(true, AUTH_WPA3_SAE, 4).is_err());
        assert!(profile_kind(true, AUTH_RSNA, 4).is_err());
        assert!(profile_kind(true, AUTH_SHARED_KEY, 257).is_err());
    }

    #[test]
    fn psk_password_rules_and_profile_xml_escape() {
        assert!(validate_psk("1234567").is_err());
        assert!(validate_psk("12345678").is_ok());
        assert!(validate_psk(&"a".repeat(64)).is_err());
        assert!(validate_psk("密码12345678").is_err());
        let xml = build_profile_xml("A&B<\"C\">", ProfileKind::Wpa2Psk, 4, Some("p<&>\"ss1234")).unwrap();
        assert!(xml.contains("<name>A&amp;B&lt;&quot;C&quot;&gt;</name>"));
        assert!(xml.contains("<keyMaterial>p&lt;&amp;&gt;&quot;ss1234</keyMaterial>"));
        assert!(xml.contains("<authentication>WPA2PSK</authentication><encryption>AES</encryption>"));
        let open = build_profile_xml("Guest", ProfileKind::Open, CIPHER_NONE, None).unwrap();
        assert!(open.contains("<authentication>open</authentication><encryption>none</encryption>"));
        assert!(!open.contains("<sharedKey>"));
        assert!(build_profile_xml("", ProfileKind::Open, CIPHER_NONE, None).is_err());
        assert!(build_profile_xml("Home", ProfileKind::Wpa2Psk, 4, Some("short")).is_err());
    }

    #[test]
    fn networks_are_deduplicated_and_sorted_connected_saved_then_signal() {
        let mut connected = raw("Home", 60, true, AUTH_RSNA_PSK, 4);
        connected.connected = true;
        connected.has_profile = true;
        let mut saved = raw("Saved", 40, true, AUTH_RSNA_PSK, 4);
        saved.has_profile = true;
        let dup = raw("Guest", 75, false, 1, CIPHER_NONE);
        let list = build_networks(
            vec![
                raw("Guest", 40, false, 1, CIPHER_NONE),
                dup,
                saved,
                raw(" High ", 90, true, AUTH_WPA3_SAE, 4),
                connected,
                raw("", 99, false, 1, CIPHER_NONE),
            ],
            Some("Home"),
        );
        let ssids: Vec<&str> = list.iter().map(|network| network.ssid.as_str()).collect();
        assert_eq!(ssids, vec!["Home", "Saved", "High", "Guest"]);
        assert!(list[0].connected && list[0].has_profile);
        assert_eq!(list.iter().find(|n| n.ssid == "Guest").unwrap().signal, 75);
        assert!(list.iter().all(|n| !n.ssid.is_empty()));
    }

    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "真实桌面 WLAN 探针：枚举可用 Wi‑Fi 网络并验证已连接网络幂等连接"]
    fn windows_wlan_probe_reads_current_machine_networks() {
        let state = networks(true);
        println!("wifi probe: {state:?}");
        assert!(state.available, "WLAN 服务不可用：{:?}", state.message);
        if let Some(current) = state.current_ssid.as_deref() {
            let result = connect(current, None).expect("已连接网络的幂等连接应成功");
            assert_eq!(result, current);
        }
    }
}
