//! 开始菜单固定项右键动作：打开文件位置、以管理员身份运行。
//!
//! 安全边界：只接受来自壳层应用清单 / Windows 任务栏固定目录中真实存在的
//! `target_id`，路径由后端解析，禁止前端传入任意命令或参数。

use crate::db::Db;

use super::apps;
use super::taskbar_pins;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppContextAction {
    OpenLocation,
    RunAsAdmin,
}

/// 解析右键动作标识（仅允许白名单字符串，不接受前端自定义动作）。
pub fn parse_action(action: &str) -> Result<AppContextAction, String> {
    match action.trim() {
        "open_location" => Ok(AppContextAction::OpenLocation),
        "run_as_admin" => Ok(AppContextAction::RunAsAdmin),
        _ => Err("不支持的应用操作".into()),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedAppTarget {
    pub path: String,
    /// 路径是否来自未解析出 exe 的任务栏快捷方式（.lnk）。
    pub is_shortcut: bool,
}

/// 将壳层 `target_id` 解析为后端可信的应用路径。
pub fn resolve_target_path(db: &Db, target_id: &str) -> Result<ResolvedAppTarget, String> {
    let target_id = target_id.trim();
    if target_id.is_empty() {
        return Err("缺少应用目标".into());
    }
    if let Some(key) = taskbar_pins::pin_key_from_target_id(target_id) {
        let pins = taskbar_pins::list_taskbar_pins()
            .ok_or_else(|| "找不到 Windows 任务栏固定目录".to_string())?;
        let pin = pins
            .into_iter()
            .find(|pin| pin.key == key)
            .ok_or_else(|| "该应用已不在 Windows 任务栏固定列表中".to_string())?;
        let exe = pin.exe_path.trim();
        if !exe.is_empty() {
            return Ok(ResolvedAppTarget {
                path: exe.to_string(),
                is_shortcut: false,
            });
        }
        let shortcut = pin.shortcut_path.trim();
        if shortcut.is_empty() {
            return Err("无法解析该固定应用的启动路径".into());
        }
        return Ok(ResolvedAppTarget {
            path: shortcut.to_string(),
            is_shortcut: true,
        });
    }
    let shell = apps::shell_apps(db).map_err(|error| error.to_string())?;
    let app = shell
        .pinned
        .iter()
        .chain(shell.all.iter())
        .find(|app| app.target_id == target_id)
        .ok_or_else(|| "找不到该应用".to_string())?;
    let path = app.exe_path.trim();
    if path.is_empty() {
        return Err("该应用没有可用的可执行文件路径".into());
    }
    Ok(ResolvedAppTarget {
        path: path.to_string(),
        is_shortcut: false,
    })
}

/// 执行右键动作：返回 true 表示请求已发起（管理员启动会由系统弹出 UAC）。
pub fn run_action(db: &Db, target_id: &str, action: &str) -> Result<bool, String> {
    let action = parse_action(action)?;
    let target = resolve_target_path(db, target_id)?;
    match action {
        AppContextAction::OpenLocation => reveal_location(&target.path)?,
        AppContextAction::RunAsAdmin => run_as_admin(&target.path)?,
    }
    Ok(true)
}

#[cfg(windows)]
fn reveal_location(path: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    if path.contains('"') {
        return Err("应用路径包含非法字符".into());
    }
    std::process::Command::new("explorer.exe")
        .raw_arg(format!("/select,\"{path}\""))
        .spawn()
        .map_err(|error| format!("打开文件位置失败：{error}"))?;
    Ok(())
}

#[cfg(not(windows))]
fn reveal_location(_path: &str) -> Result<(), String> {
    Err("仅 Windows 支持打开文件位置".into())
}

#[cfg(windows)]
fn run_as_admin(path: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let wide = |value: &str| -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    };
    let operation = wide("runas");
    let target = wide(path);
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
        Err(format!(
            "以管理员身份启动失败（ShellExecute={}），可能已取消管理员授权",
            result as isize
        ))
    }
}

#[cfg(not(windows))]
fn run_as_admin(_path: &str) -> Result<(), String> {
    Err("仅 Windows 支持以管理员身份运行".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_supported_actions() {
        assert_eq!(parse_action("open_location"), Ok(AppContextAction::OpenLocation));
        assert_eq!(parse_action(" run_as_admin "), Ok(AppContextAction::RunAsAdmin));
        assert!(parse_action("pin").is_err());
        assert!(parse_action("").is_err());
        assert!(parse_action("open_location --all").is_err());
    }
}