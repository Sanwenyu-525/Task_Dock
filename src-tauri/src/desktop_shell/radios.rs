//! 桌面壳层 v3：Wi‑Fi / 蓝牙 / 飞行模式真实开关（WinRT Radio API）。
//!
//! - 读写都经系统 Radio 对象，写入后**回读**确认；失败返回错误由前端回滚；
//! - 飞行模式没有独立 Radio 时：开启 = 关闭 Wi‑Fi + 蓝牙并记住原状态，
//!   关闭 = 恢复原状态（无记录时默认打开两者）；
//! - 未打包 / 无权限 / 无网卡时如实返回不可用，不伪造开关状态。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::identity::PermissionState;

const CACHE_TTL: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RadiosState {
    /// Radio API 可用且至少检测到一块 Wi‑Fi/蓝牙网卡。
    pub available: bool,
    pub wifi: bool,
    pub bluetooth: bool,
    pub airplane: bool,
    pub wifi_supported: bool,
    pub bluetooth_supported: bool,
    pub message: Option<String>,
}

impl Default for RadiosState {
    fn default() -> Self {
        Self {
            available: false,
            wifi: false,
            bluetooth: false,
            airplane: false,
            wifi_supported: false,
            bluetooth_supported: false,
            message: None,
        }
    }
}

fn unavailable(message: impl Into<String>) -> RadiosState {
    RadiosState {
        message: Some(message.into()),
        ..RadiosState::default()
    }
}

/// 飞行模式开启前记住的 (Wi‑Fi, 蓝牙) 状态，用于关闭飞行模式时恢复。
static AIRPLANE_RESTORE: Mutex<Option<(bool, bool)>> = Mutex::new(None);

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};

    static ACCESS: Mutex<Option<PermissionState>> = Mutex::new(None);
    static STATE_CACHE: Mutex<Option<(Instant, RadiosState)>> = Mutex::new(None);

    fn store_access(state: PermissionState) {
        if let Ok(mut guard) = ACCESS.lock() {
            *guard = Some(state);
        }
    }

    fn cached_access() -> Option<PermissionState> {
        ACCESS.lock().ok().and_then(|guard| *guard)
    }

    fn request_access_once() -> PermissionState {
        match Radio::RequestAccessAsync() {
            Ok(operation) => match operation.join() {
                Ok(status) if status == RadioAccessStatus::Allowed => PermissionState::Allowed,
                Ok(status)
                    if status == RadioAccessStatus::DeniedByUser
                        || status == RadioAccessStatus::DeniedBySystem =>
                {
                    PermissionState::Denied
                }
                Ok(_) => PermissionState::Unspecified,
                Err(_) => PermissionState::Unavailable,
            },
            Err(_) => PermissionState::Unavailable,
        }
    }

    pub fn access_status() -> PermissionState {
        if let Some(state) = cached_access() {
            return state;
        }
        let state = request_access_once();
        if state != PermissionState::Unspecified {
            store_access(state);
        }
        state
    }

    pub fn request_access() -> PermissionState {
        let state = request_access_once();
        store_access(state);
        state
    }

    fn ensure_allowed() -> Result<(), String> {
        match access_status() {
            PermissionState::Allowed => Ok(()),
            PermissionState::Denied => Err("系统已拒绝 Radio 访问权限，请在 Windows 设置中允许通知/无线电访问".into()),
            PermissionState::Unspecified => Err("尚未获得 Radio 访问权限".into()),
            PermissionState::Unavailable => Err("当前运行方式无法访问系统无线电开关（需要 MSIX/稀疏包身份）".into()),
        }
    }

    fn is_on(radio: &Radio) -> bool {
        radio
            .State()
            .map(|state| state == RadioState::On)
            .unwrap_or(false)
    }

    fn is_disabled(radio: &Radio) -> bool {
        radio
            .State()
            .map(|state| state == RadioState::Disabled)
            .unwrap_or(false)
    }

    fn read_uncached() -> RadiosState {
        if let Err(message) = ensure_allowed() {
            return unavailable(message);
        }
        let list = match Radio::GetRadiosAsync() {
            Ok(operation) => match operation.join() {
                Ok(list) => list,
                Err(error) => return unavailable(format!("枚举系统无线电设备失败：{error}")),
            },
            Err(error) => return unavailable(format!("读取系统无线电设备失败：{error}")),
        };
        let mut wifi_radio: Option<Radio> = None;
        let mut bluetooth_radio: Option<Radio> = None;
        for radio in &list {
            let kind = radio.Kind().ok();
            if kind == Some(RadioKind::WiFi) && wifi_radio.is_none() {
                wifi_radio = Some(radio.clone());
            } else if kind == Some(RadioKind::Bluetooth) && bluetooth_radio.is_none() {
                bluetooth_radio = Some(radio.clone());
            }
        }
        let wifi_supported = wifi_radio.is_some();
        let bluetooth_supported = bluetooth_radio.is_some();
        let wifi = wifi_radio.as_ref().map(is_on).unwrap_or(false);
        let bluetooth = bluetooth_radio.as_ref().map(is_on).unwrap_or(false);
        let disabled_hint = wifi_radio
            .as_ref()
            .map(is_disabled)
            .unwrap_or(false)
            || bluetooth_radio
                .as_ref()
                .map(is_disabled)
                .unwrap_or(false);
        let airplane = wifi_supported && bluetooth_supported && !wifi && !bluetooth;
        let available = wifi_supported || bluetooth_supported;
        RadiosState {
            available,
            wifi,
            bluetooth,
            airplane,
            wifi_supported,
            bluetooth_supported,
            message: if !available {
                Some("未检测到 Wi‑Fi / 蓝牙无线电设备".into())
            } else if disabled_hint {
                Some("部分无线电设备已被硬件开关或系统策略禁用".into())
            } else {
                None
            },
        }
    }

    fn clear_cache() {
        if let Ok(mut guard) = STATE_CACHE.lock() {
            *guard = None;
        }
    }

    pub fn state_cached() -> RadiosState {
        if let Ok(guard) = STATE_CACHE.lock() {
            if let Some((at, cached)) = guard.as_ref() {
                if at.elapsed() < CACHE_TTL {
                    return cached.clone();
                }
            }
        }
        let fresh = read_uncached();
        if let Ok(mut guard) = STATE_CACHE.lock() {
            *guard = Some((Instant::now(), fresh.clone()));
        }
        fresh
    }

    fn set_one(radio: &Radio, enabled: bool, label: &str) -> Result<(), String> {
        let target = if enabled { RadioState::On } else { RadioState::Off };
        let result = radio
            .SetStateAsync(target)
            .map_err(|error| format!("切换{label}失败：{error}"))?
            .join()
            .map_err(|error| format!("切换{label}超时或失败：{error}"))?;
        if result != RadioAccessStatus::Allowed {
            return Err(format!("系统拒绝切换{label}（权限不足）"));
        }
        let actual = radio
            .State()
            .map_err(|error| format!("回读{label}状态失败：{error}"))?;
        let actual_on = actual == RadioState::On;
        if actual_on != enabled {
            return Err(format!(
                "{label}状态未生效（期望{}，实际{}）",
                if enabled { "开启" } else { "关闭" },
                if actual_on { "开启" } else { "关闭" }
            ));
        }
        Ok(())
    }

    fn set_airplane(enabled: bool) -> Result<RadiosState, String> {
        let state = read_uncached();
        if !state.available {
            return Err(state
                .message
                .unwrap_or_else(|| "未检测到可用的无线电设备".into()));
        }
        let list = match Radio::GetRadiosAsync() {
            Ok(operation) => operation
                .join()
                .map_err(|error| format!("枚举系统无线电设备失败：{error}"))?,
            Err(error) => return Err(format!("读取系统无线电设备失败：{error}")),
        };
        let wifi = (&list)
            .into_iter()
            .find(|radio| radio.Kind().ok() == Some(RadioKind::WiFi));
        let bluetooth = (&list)
            .into_iter()
            .find(|radio| radio.Kind().ok() == Some(RadioKind::Bluetooth));
        if enabled {
            let previous = (state.wifi, state.bluetooth);
            if let Ok(mut guard) = AIRPLANE_RESTORE.lock() {
                *guard = Some(previous);
            }
            if let Some(radio) = wifi.as_ref() {
                if state.wifi {
                    set_one(radio, false, "Wi‑Fi")?;
                }
            }
            if let Some(radio) = bluetooth.as_ref() {
                if state.bluetooth {
                    set_one(radio, false, "蓝牙")?;
                }
            }
        } else {
            let (restore_wifi, restore_bluetooth) = AIRPLANE_RESTORE
                .lock()
                .ok()
                .and_then(|mut guard| guard.take())
                .unwrap_or((true, true));
            if let Some(radio) = wifi.as_ref() {
                if restore_wifi && !state.wifi {
                    set_one(radio, true, "Wi‑Fi")?;
                }
            }
            if let Some(radio) = bluetooth.as_ref() {
                if restore_bluetooth && !state.bluetooth {
                    set_one(radio, true, "蓝牙")?;
                }
            }
        }
        clear_cache();
        Ok(read_uncached())
    }

    pub fn set_radio(kind: &str, enabled: bool) -> Result<RadiosState, String> {
        ensure_allowed()?;
        if kind == "airplane" {
            let next = set_airplane(enabled)?;
            return Ok(next);
        }
        let (target_kind, label) = match kind {
            "wifi" => (RadioKind::WiFi, "Wi‑Fi"),
            "bluetooth" => (RadioKind::Bluetooth, "蓝牙"),
            other => return Err(format!("未知的无线电类型：{other}")),
        };
        let list = match Radio::GetRadiosAsync() {
            Ok(operation) => operation
                .join()
                .map_err(|error| format!("枚举系统无线电设备失败：{error}"))?,
            Err(error) => return Err(format!("读取系统无线电设备失败：{error}")),
        };
        let Some(radio) = (&list).into_iter().find(|radio| radio.Kind().ok() == Some(target_kind)) else {
            return Err(format!("未检测到 {label} 无线电设备"));
        };
        set_one(&radio, enabled, label)?;
        clear_cache();
        Ok(read_uncached())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn access_status() -> PermissionState {
        PermissionState::Unavailable
    }

    pub fn request_access() -> PermissionState {
        PermissionState::Unavailable
    }

    pub fn state_cached() -> RadiosState {
        unavailable("桌面壳层仅支持 Windows")
    }

    pub fn set_radio(_kind: &str, _enabled: bool) -> Result<RadiosState, String> {
        Err("桌面壳层仅支持 Windows".into())
    }
}

pub fn access_status() -> PermissionState {
    super::winrt::ensure_com();
    imp::access_status()
}

pub fn request_access() -> PermissionState {
    super::winrt::ensure_com();
    imp::request_access()
}

/// 读取当前无线电状态（带 1.5 秒缓存，供系统指标轮询复用）。
pub fn state_cached() -> RadiosState {
    super::winrt::ensure_com();
    imp::state_cached()
}

/// 切换 Wi‑Fi / 蓝牙 / 飞行模式；成功后返回回读到的真实状态。
pub fn set_radio(kind: &str, enabled: bool) -> Result<RadiosState, String> {
    super::winrt::ensure_com();
    imp::set_radio(kind, enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unavailable_state_is_honest() {
        let state = unavailable("需要打包身份");
        assert!(!state.available);
        assert!(!state.wifi);
        assert_eq!(state.message.as_deref(), Some("需要打包身份"));
    }
}