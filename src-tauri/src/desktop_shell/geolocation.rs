//! 桌面壳层 v3：Windows 定位服务（WinRT Geolocator）。
//!
//! 授权状态与坐标读取分开：未授权/拒绝/未打包时返回真实错误，由天气模块
//! 回退到设置里的手动城市；不写日志、不落盘保存原始坐标。

use serde::Serialize;
use std::sync::Mutex;

use super::identity::PermissionState;

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub struct GeoFix {
    pub latitude: f64,
    pub longitude: f64,
}

static ACCESS: Mutex<Option<PermissionState>> = Mutex::new(None);
static LAST_FIX: Mutex<Option<GeoFix>> = Mutex::new(None);

fn cache_access(state: PermissionState) {
    if let Ok(mut guard) = ACCESS.lock() {
        *guard = Some(state);
    }
}

fn cached_access() -> Option<PermissionState> {
    ACCESS.lock().ok().and_then(|guard| *guard)
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::Devices::Geolocation::{GeolocationAccessStatus, Geolocator};

    fn request_once() -> PermissionState {
        match Geolocator::RequestAccessAsync() {
            Ok(operation) => match operation.join() {
                Ok(status) if status == GeolocationAccessStatus::Allowed => PermissionState::Allowed,
                Ok(status) if status == GeolocationAccessStatus::Denied => PermissionState::Denied,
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
        let state = request_once();
        if state != PermissionState::Unspecified {
            cache_access(state);
        }
        state
    }

    pub fn request_access() -> PermissionState {
        let state = request_once();
        cache_access(state);
        state
    }

    pub fn current_location() -> Result<GeoFix, String> {
        match access_status() {
            PermissionState::Allowed => {}
            PermissionState::Denied => return Err("系统定位权限已被拒绝，请在 Windows 隐私设置中允许定位".into()),
            PermissionState::Unspecified => return Err("尚未获得系统定位权限".into()),
            PermissionState::Unavailable => return Err("当前运行方式无法使用 Windows 定位服务".into()),
        }
        let locator = Geolocator::new().map_err(|error| format!("创建定位器失败：{error}"))?;
        let position = locator
            .GetGeopositionAsync()
            .map_err(|error| format!("请求定位失败：{error}"))?
            .join()
            .map_err(|error| format!("获取定位坐标失败：{error}"))?;
        let coordinate = position
            .Coordinate()
            .map_err(|error| format!("读取定位坐标失败：{error}"))?;
        let latitude = coordinate
            .Latitude()
            .map_err(|error| format!("读取纬度失败：{error}"))?;
        let longitude = coordinate
            .Longitude()
            .map_err(|error| format!("读取经度失败：{error}"))?;
        if !(-90.0..=90.0).contains(&latitude) || !(-180.0..=180.0).contains(&longitude) {
            return Err("定位服务返回了无效坐标".into());
        }
        let fix = GeoFix {
            latitude,
            longitude,
        };
        if let Ok(mut guard) = LAST_FIX.lock() {
            *guard = Some(fix);
        }
        Ok(fix)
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

    pub fn current_location() -> Result<GeoFix, String> {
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

/// 已缓存的定位授权状态（不触发系统授权弹窗；供设置页读取状态时使用）。
pub fn cached_status() -> Option<PermissionState> {
    cached_access()
}

/// 读取当前定位坐标；失败返回可读原因（不缓存失败结果）。
pub fn current_location() -> Result<GeoFix, String> {
    super::winrt::ensure_com();
    imp::current_location()
}

/// 上次成功定位坐标（供同一次天气刷新内复用，避免重复等待定位）。
pub fn last_known() -> Option<GeoFix> {
    LAST_FIX.lock().ok().and_then(|guard| *guard)
}