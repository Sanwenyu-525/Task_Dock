//! 开始菜单应用右键动作：打开文件位置、以管理员身份运行、
//! 固定 / 取消固定到 Windows 任务栏、卸载（调用系统 Shell 动词或卸载注册表）。
//!
//! 安全边界：只接受来自壳层应用清单 / Windows 任务栏固定目录中真实存在的
//! `target_id`，路径由后端解析，禁止前端传入任意命令或参数。

use crate::db::Db;

use super::apps;
use super::shell_verbs::{self, ShellVerb};
use super::taskbar_pins;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppContextAction {
    OpenLocation,
    RunAsAdmin,
    PinTaskbar,
    UnpinTaskbar,
    Uninstall,
}

/// 解析右键动作标识（仅允许白名单字符串，不接受前端自定义动作）。
pub fn parse_action(action: &str) -> Result<AppContextAction, String> {
    match action.trim() {
        "open_location" => Ok(AppContextAction::OpenLocation),
        "run_as_admin" => Ok(AppContextAction::RunAsAdmin),
        "pin_taskbar" => Ok(AppContextAction::PinTaskbar),
        "unpin_taskbar" => Ok(AppContextAction::UnpinTaskbar),
        "uninstall" => Ok(AppContextAction::Uninstall),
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
            return Err(if pin.is_packaged_app() {
                "Windows 打包应用不支持打开文件位置或以管理员身份运行".into()
            } else {
                "无法解析该固定应用的启动路径".into()
            });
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

/// 固定 / 取消固定 / 卸载所需的完整目标信息（支持快捷方式、exe 与打包应用 AUMID）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppActionTarget {
    pub display_name: String,
    pub exe_path: String,
    pub shortcut_path: String,
    pub app_user_model_id: String,
    pub is_pinned: bool,
}

/// 从壳层 target_id 解析动作目标；只接受真实存在的应用库目标或 `winpin:` 固定项。
pub fn resolve_action_target(db: &Db, target_id: &str) -> Result<AppActionTarget, String> {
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
        return Ok(AppActionTarget {
            display_name: pin.display_name,
            exe_path: pin.exe_path,
            shortcut_path: pin.shortcut_path,
            app_user_model_id: pin.app_user_model_id,
            is_pinned: true,
        });
    }
    let shell = apps::shell_apps(db).map_err(|error| error.to_string())?;
    let app = shell
        .pinned
        .iter()
        .chain(shell.all.iter())
        .find(|app| app.target_id == target_id)
        .ok_or_else(|| "找不到该应用".to_string())?;
    Ok(AppActionTarget {
        display_name: app.display_name.clone(),
        exe_path: app.exe_path.clone(),
        shortcut_path: String::new(),
        app_user_model_id: app.app_user_model_id.clone(),
        is_pinned: app.is_pinned,
    })
}

/// 判断当前 Windows 任务栏固定列表中是否仍存在与该目标匹配的固定项。
pub fn pins_contain_target(
    pins: Option<&[taskbar_pins::TaskbarPin]>,
    target: &AppActionTarget,
) -> bool {
    let Some(pins) = pins else {
        return false;
    };
    let aumid = target.app_user_model_id.trim().to_lowercase();
    let shortcut = target.shortcut_path.trim().to_lowercase();
    let exe = target.exe_path.trim().to_lowercase();
    pins.iter().any(|pin| {
        (!aumid.is_empty() && pin.app_user_model_id.trim().to_lowercase() == aumid)
            || (!shortcut.is_empty() && pin.shortcut_path.trim().to_lowercase() == shortcut)
            || (!exe.is_empty()
                && pin.exe_path.trim().to_lowercase() == exe
                && pin.display_name.trim() == target.display_name.trim())
    })
}

fn shell_names_for(target: &AppActionTarget, include_shortcut: bool) -> Vec<String> {
    let mut names = Vec::new();
    if include_shortcut && !target.shortcut_path.trim().is_empty() {
        names.push(target.shortcut_path.trim().to_string());
    }
    if !target.exe_path.trim().is_empty() {
        names.push(target.exe_path.trim().to_string());
    }
    if !target.app_user_model_id.trim().is_empty() {
        names.push(format!(
            "shell:AppsFolder\\{}",
            target.app_user_model_id.trim()
        ));
    }
    if names.is_empty() && !target.shortcut_path.trim().is_empty() {
        names.push(target.shortcut_path.trim().to_string());
    }
    names
}

/// 执行右键动作：返回 true 表示请求已发起（管理员启动 / 卸载会由系统弹出确认）。
pub fn run_action(db: &Db, target_id: &str, action: &str) -> Result<bool, String> {
    let action = parse_action(action)?;
    match action {
        AppContextAction::OpenLocation => {
            let target = resolve_target_path(db, target_id)?;
            reveal_location(&target.path)?;
            Ok(true)
        }
        AppContextAction::RunAsAdmin => {
            let target = resolve_target_path(db, target_id)?;
            run_as_admin(&target.path)?;
            Ok(true)
        }
        AppContextAction::PinTaskbar => {
            let target = resolve_action_target(db, target_id)?;
            if target.is_pinned {
                return Err("该应用已固定在 Windows 任务栏".into());
            }
            for name in shell_names_for(&target, false) {
                if shell_verbs::invoke_verb(&name, ShellVerb::PinTaskbar)? {
                    return Ok(true);
                }
            }
            shell_verbs::pin_via_pinned_list(
                &target.display_name,
                &target.exe_path,
                &target.app_user_model_id,
            )?;
            Ok(true)
        }
        AppContextAction::UnpinTaskbar => {
            let target = resolve_action_target(db, target_id)?;
            if !target.is_pinned {
                return Err("该应用当前未固定在 Windows 任务栏".into());
            }
            for name in shell_names_for(&target, true) {
                if shell_verbs::invoke_verb(&name, ShellVerb::UnpinTaskbar)? {
                    return Ok(true);
                }
            }
            shell_verbs::unpin_via_pinned_list(&target.shortcut_path, &target.app_user_model_id)?;
            // IPinnedList3 在较新 Windows 11 上会返回 S_OK 但不生效，必须回读固定列表，
            // 不能把驱动层成功当作系统已完成取消固定。
            for attempt in 0..4 {
                if !pins_contain_target(taskbar_pins::list_taskbar_pins().as_deref(), &target) {
                    return Ok(true);
                }
                if attempt < 3 {
                    std::thread::sleep(std::time::Duration::from_millis(250));
                }
            }
            Err(
                "当前 Windows 版本限制了程序发起的任务栏取消固定；请在系统任务栏中右键该应用选择「从任务栏取消固定」"
                    .into(),
            )
        }
        AppContextAction::Uninstall => {
            let target = resolve_action_target(db, target_id)?;
            for name in shell_names_for(&target, true) {
                if shell_verbs::invoke_verb(&name, ShellVerb::Uninstall)? {
                    return Ok(true);
                }
            }
            if let Some(command) =
                shell_verbs::find_uninstall_command(&target.display_name, &target.exe_path)
            {
                shell_verbs::launch_uninstall_command(&command)?;
                return Ok(true);
            }
            Err("未找到该应用的卸载入口（系统自带应用可能不允许卸载）".into())
        }
    }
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
    fn matches_taskbar_pins_after_unpin_fallback() {
        let pin = taskbar_pins::TaskbarPin {
            key: "Demo.lnk".into(),
            shortcut_path: r"C:\Users\Demo\AppData\Roaming\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Demo.lnk".into(),
            display_name: "演示应用".into(),
            exe_path: r"C:\Apps\demo.exe".into(),
            launch_args: String::new(),
            working_dir: String::new(),
            app_user_model_id: String::new(),
        };
        let target_by_shortcut = AppActionTarget {
            display_name: "演示应用".into(),
            exe_path: String::new(),
            shortcut_path: pin.shortcut_path.clone(),
            app_user_model_id: String::new(),
            is_pinned: true,
        };
        assert!(pins_contain_target(Some(std::slice::from_ref(&pin)), &target_by_shortcut));
        let target_by_exe = AppActionTarget {
            display_name: "演示应用".into(),
            exe_path: r"C:\apps\demo.exe".into(),
            shortcut_path: String::new(),
            app_user_model_id: String::new(),
            is_pinned: true,
        };
        assert!(pins_contain_target(Some(std::slice::from_ref(&pin)), &target_by_exe));
        let target_missing = AppActionTarget {
            display_name: "另一个应用".into(),
            exe_path: r"C:\Apps\other.exe".into(),
            shortcut_path: String::new(),
            app_user_model_id: String::new(),
            is_pinned: true,
        };
        assert!(!pins_contain_target(Some(std::slice::from_ref(&pin)), &target_missing));
        assert!(!pins_contain_target(None, &target_by_exe));
    }

    #[test]
    fn parses_only_supported_actions() {
        assert_eq!(parse_action("open_location"), Ok(AppContextAction::OpenLocation));
        assert_eq!(parse_action(" run_as_admin "), Ok(AppContextAction::RunAsAdmin));
        assert_eq!(parse_action("pin_taskbar"), Ok(AppContextAction::PinTaskbar));
        assert_eq!(parse_action("unpin_taskbar"), Ok(AppContextAction::UnpinTaskbar));
        assert_eq!(parse_action("uninstall"), Ok(AppContextAction::Uninstall));
        assert!(parse_action("pin").is_err());
        assert!(parse_action("").is_err());
        assert!(parse_action("open_location --all").is_err());
    }

    #[test]
    fn matches_shell_verbs_by_canonical_or_localized_label() {
        assert!(shell_verbs::verb_matches(ShellVerb::PinTaskbar, "taskbarpin", ""));
        assert!(shell_verbs::verb_matches(ShellVerb::PinTaskbar, "", "固定到任务栏(&K)"));
        assert!(!shell_verbs::verb_matches(ShellVerb::PinTaskbar, "", "固定到“开始”(&P)"));
        assert!(shell_verbs::verb_matches(ShellVerb::UnpinTaskbar, "taskbarunpin", ""));
        assert!(shell_verbs::verb_matches(ShellVerb::UnpinTaskbar, "", "从任务栏取消固定(&K)"));
        assert!(!shell_verbs::verb_matches(ShellVerb::UnpinTaskbar, "", "从“开始”菜单取消固定(&N)"));
        assert!(shell_verbs::verb_matches(ShellVerb::Uninstall, "uninstall", "卸载"));
        assert!(shell_verbs::verb_matches(ShellVerb::Uninstall, "", "卸载(&U)"));
        assert!(!shell_verbs::verb_matches(ShellVerb::Uninstall, "", "卸载更新"));
    }

    #[test]
    fn builds_safe_unique_shortcut_names() {
        assert_eq!(shell_verbs::shortcut_file_name("微信", &[]), "微信.lnk");
        assert_eq!(shell_verbs::shortcut_file_name("a/b:c", &[]), "a_b_c.lnk");
        assert_eq!(
            shell_verbs::shortcut_file_name("微信", &["微信.lnk".into()]),
            "微信 (2).lnk"
        );
        assert_eq!(shell_verbs::shortcut_file_name("   ", &[]), "应用.lnk");
    }

    #[test]
    fn matches_uninstall_registry_entries_by_location_or_name() {
        assert!(shell_verbs::uninstall_entry_matches(
            "Demo",
            r"C:\Program Files\Demo\demo.exe",
            r"C:\Program Files\Demo",
            "",
            "Demo App"
        ));
        assert!(shell_verbs::uninstall_entry_matches(
            "Demo",
            r"C:\Apps\demo.exe",
            "",
            r"C:\Apps\demo.exe,0",
            "Other"
        ));
        assert!(shell_verbs::uninstall_entry_matches("演示应用", "", "", "", "演示应用"));
        assert!(!shell_verbs::uninstall_entry_matches(
            "Demo",
            r"C:\Program Files\Demo2\demo.exe",
            r"C:\Program Files\Demo",
            "",
            "Other"
        ));
    }
}