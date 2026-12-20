//! 桌面壳层 v3：打包身份与系统集成授权状态。
//!
//! 通知镜像、本地日历、Radio 真实开关与定位依赖 MSIX/稀疏包身份及用户授权；
//! 本模块只如实探测与请求授权，不伪造「已授权」状态。

use serde::Serialize;

use super::{geolocation, local_calendar, notifications, radios};

/// 各系统能力的授权/可用状态（与前端 `PermissionState` 对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionState {
    /// 尚未请求过授权（或系统尚未决定）。
    Unspecified,
    /// 已允许。
    Allowed,
    /// 用户或系统已拒绝。
    Denied,
    /// 当前运行方式/系统版本不可用（例如未打包）。
    Unavailable,
}

impl PermissionState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unspecified => "unspecified",
            Self::Allowed => "allowed",
            Self::Denied => "denied",
            Self::Unavailable => "unavailable",
        }
    }
}

/// 设置页 / 面板展示的系统集成状态。
#[derive(Debug, Clone, Serialize)]
pub struct IntegrationsStatus {
    pub packaged: bool,
    pub package_name: Option<String>,
    pub notifications: PermissionState,
    pub calendar: PermissionState,
    pub location: PermissionState,
    pub radios: PermissionState,
}

/// 当前进程是否具有 MSIX/稀疏包身份（无身份时返回 false，不报错）。
pub fn is_packaged() -> bool {
    #[cfg(windows)]
    {
        super::winrt::ensure_com();
        windows::ApplicationModel::Package::Current().is_ok()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn package_name() -> Option<String> {
    #[cfg(windows)]
    {
        super::winrt::ensure_com();
        windows::ApplicationModel::Package::Current()
            .ok()
            .and_then(|package| package.Id().ok())
            .and_then(|id| id.FullName().ok())
            .map(|name| name.to_string())
            .filter(|name| !name.is_empty())
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// 已知授权状态（不主动弹系统授权框）。
pub fn integrations_status() -> IntegrationsStatus {
    let packaged = is_packaged();
    let notifications = if packaged {
        notifications::access_status()
    } else {
        PermissionState::Unavailable
    };
    let calendar = if packaged {
        local_calendar::access_status()
    } else {
        PermissionState::Unavailable
    };
    let location = if packaged {
        geolocation::access_status()
    } else {
        PermissionState::Unavailable
    };
    let radios = if packaged {
        radios::access_status()
    } else {
        PermissionState::Unavailable
    };
    IntegrationsStatus {
        packaged,
        package_name: package_name(),
        notifications,
        calendar,
        location,
        radios,
    }
}

/// 主动请求某项能力的授权（必要时触发系统弹窗）。
pub fn request_permission(kind: &str) -> Result<PermissionState, String> {
    if !is_packaged() {
        return Ok(PermissionState::Unavailable);
    }
    match kind {
        "notifications" => Ok(notifications::request_access()),
        "calendar" => Ok(local_calendar::request_access()),
        "location" => Ok(geolocation::request_access()),
        "radios" => Ok(radios::request_access()),
        other => Err(format!("未知的系统能力：{other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_states_serialize_lowercase() {
        assert_eq!(
            serde_json::to_string(&PermissionState::Unavailable).unwrap(),
            "\"unavailable\""
        );
        assert_eq!(PermissionState::Allowed.as_str(), "allowed");
    }
}