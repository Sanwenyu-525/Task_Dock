//! Windows Shell 应用动作：在独立 STA 线程上通过 `IContextMenu` 查找并执行
//! Windows 自己的动词（固定/取消固定任务栏、卸载），不伪造菜单项。
//!
//! Windows 11 不再为普通 exe 暴露「固定到任务栏」Shell 动词时，经 Explorer
//! `TaskbandPin`（`IPinnedList3::Modify`）提交系统固定列表并回读确认；卸载在无
//! Shell 动词时回退到卸载注册表记录的 `UninstallString`。

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellVerb {
    PinTaskbar,
    UnpinTaskbar,
    Uninstall,
}

/// 纯函数：按 Shell 规范动词或本地化菜单文案匹配目标动作。
/// 只匹配任务栏固定/取消固定，绝不把「取消固定开始菜单」误判为取消固定任务栏。
pub fn verb_matches(verb: ShellVerb, canonical: &str, label: &str) -> bool {
    let canonical = canonical.trim().to_ascii_lowercase();
    let label = label.trim().to_lowercase();
    match verb {
        ShellVerb::PinTaskbar => {
            matches!(canonical.as_str(), "taskbarpin" | "pintotaskbar" | "pin_to_taskbar")
                || (label.contains("固定到任务栏") && !label.contains("开始"))
                || (label.contains("pin to taskbar") && !label.contains("start"))
        }
        ShellVerb::UnpinTaskbar => {
            matches!(
                canonical.as_str(),
                "taskbarunpin" | "unpintaskbar" | "unpin_from_taskbar"
            ) || (label.contains("任务栏") && label.contains("取消固定"))
                || (label.contains("unpin") && label.contains("taskbar"))
        }
        ShellVerb::Uninstall => {
            matches!(canonical.as_str(), "uninstall" | "uninstallapp" | "uninstall_app")
                || label == "卸载"
                || label.starts_with("卸载(")
                || label.starts_with("卸载（")
                || label == "uninstall"
                || label.starts_with("uninstall ")
        }
    }
}

/// 纯函数：过滤 Windows 文件名非法字符，生成任务栏固定快捷方式文件名。
pub fn shortcut_file_name(display_name: &str, existing: &[String]) -> String {
    let cleaned: String = display_name
        .trim()
        .chars()
        .map(|ch| {
            if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let base = if cleaned.trim_matches(' ').is_empty() {
        "应用".to_string()
    } else {
        cleaned.trim().to_string()
    };
    let lower_existing: Vec<String> = existing.iter().map(|name| name.to_lowercase()).collect();
    let candidate = format!("{base}.lnk");
    if !lower_existing.contains(&candidate.to_lowercase()) {
        return candidate;
    }
    for index in 2..1000 {
        let candidate = format!("{base} ({index}).lnk");
        if !lower_existing.contains(&candidate.to_lowercase()) {
            return candidate;
        }
    }
    format!("{base} (copy).lnk")
}

/// 只读枚举 Windows 为某个 Shell 目标公开的动词（规范动词 + 本地化菜单文案）。
/// 不弹菜单、不执行任何操作，用于核对本机系统实际支持的入口。
#[cfg(windows)]
pub fn list_shell_verbs(name: &str) -> Result<Vec<(String, String)>, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Ok(Vec::new());
    }
    let handle = std::thread::Builder::new()
        .name("ds-shell-verb-list".into())
        .spawn(move || imp::list_on_sta(&name))
        .map_err(|error| format!("启动 Shell 动词枚举线程失败：{error}"))?;
    handle
        .join()
        .map_err(|_| "枚举 Shell 动词失败".to_string())?
}

#[cfg(not(windows))]
pub fn list_shell_verbs(_name: &str) -> Result<Vec<(String, String)>, String> {
    Ok(Vec::new())
}

/// 在系统 Shell 中查找并执行目标动词。`Ok(true)` 表示已执行，`Ok(false)` 表示
/// Windows 未为该目标提供对应动词（由调用方决定降级或报错）。
#[cfg(windows)]
pub fn invoke_verb(name: &str, verb: ShellVerb) -> Result<bool, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Ok(false);
    }
    let handle = std::thread::Builder::new()
        .name("ds-shell-verb".into())
        .spawn(move || imp::invoke_on_sta(&name, verb))
        .map_err(|error| format!("启动 Shell 动作线程失败：{error}"))?;
    handle
        .join()
        .map_err(|_| "执行 Shell 动作失败".to_string())?
}

#[cfg(not(windows))]
pub fn invoke_verb(_name: &str, _verb: ShellVerb) -> Result<bool, String> {
    Ok(false)
}

/// 固定到任务栏（Windows 未暴露 `taskbarpin` 动词时的回退）：
/// 生成临时快捷方式，经 Explorer 的 `TaskbandPin`（`IPinnedList3::Modify`，槽位 16）
/// 提交系统固定列表，并回读系统固定列表确认结果。
/// 注意：Windows 11 24H2 及较新补丁版本上该未公开接口会返回 S_OK 但不再实际固定，
/// 由调用方在确认失败后返回真实限制提示；WinRT `TaskbarManager` 在未去除 LAF 限制的
/// 版本上需要微软签发的 Limited Access Feature 授权，不作为无授权回退。
#[cfg(windows)]
pub fn pin_via_pinned_list(
    display_name: &str,
    exe_path: &str,
    app_user_model_id: &str,
) -> Result<(), String> {
    let display_name = display_name.trim().to_string();
    let exe_path = exe_path.trim().to_string();
    let aumid = app_user_model_id.trim().to_string();
    let handle = std::thread::Builder::new()
        .name("ds-pin-list".into())
        .spawn(move || imp::pin_on_sta(&display_name, &exe_path, &aumid))
        .map_err(|error| format!("启动任务栏固定线程失败：{error}"))?;
    handle
        .join()
        .map_err(|_| "固定到任务栏失败".to_string())?
}

#[cfg(not(windows))]
pub fn pin_via_pinned_list(
    _display_name: &str,
    _exe_path: &str,
    _app_user_model_id: &str,
) -> Result<(), String> {
    Err("固定到任务栏仅支持 Windows".into())
}

/// 取消固定（Windows 未暴露 `taskbarunpin` 动词时的回退）：经 `IPinnedList3::Modify`
/// 从系统固定列表移除目标快捷方式 / 打包应用。
#[cfg(windows)]
pub fn unpin_via_pinned_list(shortcut_path: &str, app_user_model_id: &str) -> Result<(), String> {
    let shortcut_path = shortcut_path.trim().to_string();
    let aumid = app_user_model_id.trim().to_string();
    let handle = std::thread::Builder::new()
        .name("ds-unpin-list".into())
        .spawn(move || imp::unpin_on_sta(&shortcut_path, &aumid))
        .map_err(|error| format!("启动取消固定线程失败：{error}"))?;
    handle
        .join()
        .map_err(|_| "取消固定失败".to_string())?
}

#[cfg(not(windows))]
pub fn unpin_via_pinned_list(_shortcut_path: &str, _app_user_model_id: &str) -> Result<(), String> {
    Err("取消固定仅支持 Windows".into())
}

/// 纯函数：registry 卸载命令行是否匹配该应用（按安装目录 / 图标路径 / 显示名）。
pub fn uninstall_entry_matches(
    app_name: &str,
    exe_path: &str,
    install_location: &str,
    display_icon: &str,
    display_name: &str,
) -> bool {
    let exe = exe_path.trim().replace('/', "\\").to_lowercase();
    let install = install_location.trim().trim_matches('"').replace('/', "\\").to_lowercase();
    if !exe.is_empty() && !install.is_empty() {
        let prefix = format!("{install}\\");
        if exe.starts_with(&prefix) || exe == install {
            return true;
        }
    }
    let icon = display_icon
        .trim()
        .split(',')
        .next()
        .unwrap_or_default()
        .trim_matches('"')
        .replace('/', "\\")
        .to_lowercase();
    if !exe.is_empty() && !icon.is_empty() && icon == exe {
        return true;
    }
    let app = app_name.trim().to_lowercase();
    !app.is_empty() && !display_name.trim().is_empty() && display_name.trim().to_lowercase() == app
}

/// 从系统卸载注册表查找匹配应用的 `UninstallString`（只读，不执行）。
#[cfg(windows)]
pub fn find_uninstall_command(app_name: &str, exe_path: &str) -> Option<String> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::{RegKey, HKEY};

    let roots: [(HKEY, &str); 3] = [
        (HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (HKEY_LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        (HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
    ];
    for (root, path) in roots {
        let Ok(key) = RegKey::predef(root).open_subkey_with_flags(path, KEY_READ) else {
            continue;
        };
        for sub_name in key.enum_keys().flatten() {
            let Ok(sub) = key.open_subkey_with_flags(&sub_name, KEY_READ) else {
                continue;
            };
            if sub.get_value::<u32, _>("SystemComponent").unwrap_or(0) == 1 {
                continue;
            }
            let display_name = sub.get_value::<String, _>("DisplayName").unwrap_or_default();
            let install_location = sub.get_value::<String, _>("InstallLocation").unwrap_or_default();
            let display_icon = sub.get_value::<String, _>("DisplayIcon").unwrap_or_default();
            if !uninstall_entry_matches(
                app_name,
                exe_path,
                &install_location,
                &display_icon,
                &display_name,
            ) {
                continue;
            }
            let command = sub
                .get_value::<String, _>("QuietUninstallString")
                .ok()
                .filter(|value| !value.trim().is_empty())
                .or_else(|| {
                    sub.get_value::<String, _>("UninstallString")
                        .ok()
                        .filter(|value| !value.trim().is_empty())
                });
            if let Some(command) = command {
                return Some(command);
            }
        }
    }
    None
}

#[cfg(not(windows))]
pub fn find_uninstall_command(_app_name: &str, _exe_path: &str) -> Option<String> {
    None
}

/// 启动注册表记录的卸载命令（cmd /C，等待其自行拉起系统卸载程序）。
#[cfg(windows)]
pub fn launch_uninstall_command(command: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    if command.trim().is_empty() {
        return Err("卸载命令为空".into());
    }
    std::process::Command::new("cmd.exe")
        .raw_arg("/C")
        .raw_arg(command)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("启动卸载程序失败：{error}"))
}

#[cfg(not(windows))]
pub fn launch_uninstall_command(_command: &str) -> Result<(), String> {
    Err("卸载仅支持 Windows".into())
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::path::PathBuf;

    use windows::core::{Interface, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
    use windows::Win32::System::Com::StructuredStorage::{
        PropVariantClear, PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IBindCtx, IPersistFile,
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::System::Variant::VT_LPWSTR;
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{
        IContextMenu, IShellFolder, SHBindToParent, SHParseDisplayName, SHStrDupW,
        CMINVOKECOMMANDINFO, CMF_NORMAL, GCS_VERBW, ILCreateFromPathW, IShellLinkW,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreatePopupMenu, DestroyMenu, GetMenuItemCount, GetMenuItemInfoW, GetMenuStringW, HMENU,
        MENUITEMINFOW, MIIM_ID, MF_BYPOSITION, SW_SHOWNORMAL,
    };

    use super::ShellVerb;

    const FIRST_COMMAND: u32 = 1;
    const LAST_COMMAND: u32 = 0x7FFF;

    struct FolderId(*mut ITEMIDLIST);

    impl Drop for FolderId {
        fn drop(&mut self) {
            unsafe { CoTaskMemFree(Some(self.0.cast())) };
        }
    }

    struct Popup(HMENU);

    impl Drop for Popup {
        fn drop(&mut self) {
            let _ = unsafe { DestroyMenu(self.0) };
        }
    }

    struct Apartment(bool);

    impl Drop for Apartment {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct OpenedMenu {
        handler: IContextMenu,
        _full: FolderId,
        _folder: IShellFolder,
        _popup: Popup,
        entries: Vec<(u32, String, String)>,
    }

    fn open_context_menu(name: &str) -> Result<OpenedMenu, String> {
        let parsed = wide(name);
        let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        unsafe {
            SHParseDisplayName(
                PCWSTR(parsed.as_ptr()),
                None::<&IBindCtx>,
                &mut pidl,
                0,
                None,
            )
        }
        .map_err(|error| format!("解析应用目标失败：{error}"))?;
        let full = FolderId(pidl);
        let mut child: *mut ITEMIDLIST = std::ptr::null_mut();
        let folder: IShellFolder = unsafe {
            SHBindToParent(full.0 as *const ITEMIDLIST, Some(&mut child as *mut *mut ITEMIDLIST))
        }
        .map_err(|error| format!("打开应用所在 Shell 文件夹失败：{error}"))?;
        let children = [child as *const ITEMIDLIST];
        let handler: IContextMenu = unsafe {
            folder
                .GetUIObjectOf(HWND::default(), &children, None)
                .map_err(|error| format!("获取应用 Shell 菜单失败：{error}"))?
        };
        let popup = Popup(unsafe { CreatePopupMenu() }.map_err(|error| format!("{error}"))?);
        let _ = unsafe {
            handler.QueryContextMenu(popup.0, 0, FIRST_COMMAND, LAST_COMMAND, CMF_NORMAL)
        };
        let count = unsafe { GetMenuItemCount(Some(popup.0)) };
        let mut entries = Vec::new();
        for index in 0..count.max(0) as u32 {
            let mut info = MENUITEMINFOW {
                cbSize: size_of::<MENUITEMINFOW>() as u32,
                fMask: MIIM_ID,
                ..Default::default()
            };
            if unsafe { GetMenuItemInfoW(popup.0, index, true, &mut info) }.is_err() {
                continue;
            }
            if info.wID < FIRST_COMMAND || info.wID > LAST_COMMAND {
                continue;
            }
            let mut label_buf = [0u16; 512];
            let label_len =
                unsafe { GetMenuStringW(popup.0, index, Some(&mut label_buf), MF_BYPOSITION) };
            let label_len = (label_len.max(0) as usize).min(label_buf.len());
            let label = String::from_utf16_lossy(&label_buf[..label_len])
                .split('\t')
                .next()
                .unwrap_or_default()
                .to_string();
            let mut verb_buf = [0u16; 128];
            let canonical = unsafe {
                handler.GetCommandString(
                    (info.wID - FIRST_COMMAND) as usize,
                    GCS_VERBW,
                    None,
                    windows::core::PSTR(verb_buf.as_mut_ptr() as *mut u8),
                    verb_buf.len() as u32,
                )
            }
            .ok()
            .map(|()| {
                let len = verb_buf.iter().position(|&unit| unit == 0).unwrap_or(verb_buf.len());
                String::from_utf16_lossy(&verb_buf[..len])
            })
            .unwrap_or_default();
            entries.push((info.wID, canonical, label));
        }
        Ok(OpenedMenu {
            handler,
            _full: full,
            _folder: folder,
            _popup: popup,
            entries,
        })
    }

    pub(super) fn list_on_sta(name: &str) -> Result<Vec<(String, String)>, String> {
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let _apartment = Apartment(initialized);
        let menu = open_context_menu(name)?;
        Ok(menu
            .entries
            .into_iter()
            .map(|(_, canonical, label)| (canonical, label))
            .collect())
    }

    pub(super) fn invoke_on_sta(name: &str, verb: ShellVerb) -> Result<bool, String> {
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let _apartment = Apartment(initialized);
        let menu = open_context_menu(name)?;
        let Some((id, _, _)) = menu
            .entries
            .iter()
            .find(|(_, canonical, label)| super::verb_matches(verb, canonical, label))
        else {
            return Ok(false);
        };
        let command = CMINVOKECOMMANDINFO {
            cbSize: size_of::<CMINVOKECOMMANDINFO>() as u32,
            hwnd: HWND::default(),
            lpVerb: windows::core::PCSTR((*id - FIRST_COMMAND) as usize as *const u8),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        unsafe { menu.handler.InvokeCommand(&command) }
            .map_err(|error| format!("执行 Windows 应用命令失败：{error}"))?;
        Ok(true)
    }

    const PLMC_EXPLORER: i32 = i32::MAX;
    const RELEASE_SLOT: usize = 2;
    /// `IPinnedList3` 虚表 `Modify(unpin, pin, caller)`：IUnknown(0..2) 后第 14 个方法。
    const MODIFY_SLOT: usize = 16;

    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
    type ModifyFn = unsafe extern "system" fn(
        *mut c_void,
        *const ITEMIDLIST,
        *const ITEMIDLIST,
        i32,
    ) -> i32;

    #[link(name = "ole32")]
    unsafe extern "system" {
        #[link_name = "CoCreateInstance"]
        fn CoCreateInstanceRaw(
            rclsid: *const windows::core::GUID,
            punkouter: *mut c_void,
            dwclscontext: u32,
            riid: *const windows::core::GUID,
            ppv: *mut *mut c_void,
        ) -> i32;
    }

    fn parse_pidl(name: &str) -> Result<FolderId, String> {
        let parsed = wide(name);
        // 文件系统路径用 ILCreateFromPathW 得到标准绝对 PIDL（与 Explorer/Edge 固定任务栏的
        // 调用一致）；`shell:AppsFolder\...` 等命名空间项走 SHParseDisplayName。
        let pidl: *mut ITEMIDLIST = if name.starts_with("shell:") || name.contains("::") {
            let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
            unsafe {
                SHParseDisplayName(
                    PCWSTR(parsed.as_ptr()),
                    None::<&IBindCtx>,
                    &mut pidl,
                    0,
                    None,
                )
            }
            .map_err(|error| format!("解析任务栏目标失败：{error}"))?;
            pidl
        } else {
            unsafe { ILCreateFromPathW(PCWSTR(parsed.as_ptr())) }
        };
        if pidl.is_null() {
            return Err("解析任务栏目标失败：空 PIDL".into());
        }
        Ok(FolderId(pidl))
    }

    fn taskband_pin_modify(
        unpin: Option<*const ITEMIDLIST>,
        pin: Option<*const ITEMIDLIST>,
    ) -> Result<(), String> {
        let clsid = windows::core::GUID::from_u128(0x90aa_3a4e_1cba_4233_b8bb_5357_73d4_8449);
        let iid = windows::core::GUID::from_u128(0x0dd7_9ae2_d156_45d4_9eeb_3b54_9769_e940);
        let mut raw: *mut c_void = std::ptr::null_mut();
        let hr = unsafe {
            CoCreateInstanceRaw(
                &clsid,
                std::ptr::null_mut(),
                CLSCTX_INPROC_SERVER.0, // 与 Firefox / Explorer 固定任务栏调用一致
                &iid,
                &mut raw,
            )
        };
        if hr < 0 || raw.is_null() {
            return Err(format!("创建任务栏固定对象失败：0x{hr:08X}"));
        }
        let table = unsafe { *(raw as *const *const *const c_void) };
        let modify: ModifyFn = unsafe { std::mem::transmute(*table.add(MODIFY_SLOT)) };
        let result = unsafe {
            modify(
                raw,
                unpin.unwrap_or(std::ptr::null()),
                pin.unwrap_or(std::ptr::null()),
                PLMC_EXPLORER,
            )
        };
        let release: ReleaseFn = unsafe { std::mem::transmute(*table.add(RELEASE_SLOT)) };
        unsafe { release(raw) };
        if result != 0 {
            return Err(format!("Windows 任务栏固定列表拒绝了操作：0x{result:08X}"));
        }
        Ok(())
    }

    fn is_pinned_matching(display_name: &str, exe_path: &str, aumid: &str, staging: &str) -> bool {
        let staging = staging.to_lowercase();
        let exe = exe_path.to_lowercase();
        let aumid = aumid.to_lowercase();
        let Some(pins) = super::super::taskbar_pins::list_taskbar_pins() else {
            return false;
        };
        pins.iter().any(|pin| {
            let path_hit = pin.shortcut_path.to_lowercase() == staging;
            let aumid_hit = !aumid.is_empty() && pin.app_user_model_id.to_lowercase() == aumid;
            let exe_hit = !exe.is_empty()
                && pin.exe_path.to_lowercase() == exe
                && pin.display_name.trim() == display_name.trim();
            path_hit || aumid_hit || exe_hit
        })
    }

    fn write_shortcut_file(
        lnk_path: &std::path::Path,
        display_name: &str,
        exe_path: &str,
        app_user_model_id: &str,
    ) -> Result<(), String> {
        let clsid = windows::core::GUID::from_u128(0x0002_1401_0000_0000_c000_0000_0000_0046);
        let link: IShellLinkW = unsafe {
            CoCreateInstance(&clsid, None::<&windows::core::IUnknown>, CLSCTX_INPROC_SERVER)
        }
        .map_err(|error| format!("创建快捷方式对象失败：{error}"))?;

        let aumid = app_user_model_id.trim();
        if !aumid.is_empty() {
            let explorer = std::env::var("WINDIR")
                .map(|windir| PathBuf::from(windir).join("explorer.exe"))
                .unwrap_or_else(|_| PathBuf::from(r"C:\Windows\explorer.exe"));
            unsafe {
                link.SetPath(&windows::core::BSTR::from(explorer.to_string_lossy().as_ref()))
                    .map_err(|error| format!("设置快捷方式目标失败：{error}"))?;
                link.SetArguments(&windows::core::BSTR::from(format!(
                    "shell:AppsFolder\\{aumid}"
                )))
                .map_err(|error| format!("设置快捷方式参数失败：{error}"))?;
            }
            let store: IPropertyStore = link
                .cast()
                .map_err(|error| format!("打开快捷方式属性失败：{error}"))?;
            let memory = unsafe { SHStrDupW(windows::core::PCWSTR(wide(aumid).as_ptr())) }
                .map_err(|error| format!("写入 AUMID 失败：{error}"))?;
            let inner = PROPVARIANT_0_0 {
                vt: VT_LPWSTR,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 { pwszVal: memory },
            };
            let mut variant = PROPVARIANT {
                Anonymous: PROPVARIANT_0 {
                    Anonymous: std::mem::ManuallyDrop::new(inner),
                },
            };
            let result = unsafe { store.SetValue(&PKEY_AppUserModel_ID, &variant) }
                .and_then(|()| unsafe { store.Commit() });
            let _ = unsafe { PropVariantClear(&mut variant) };
            result.map_err(|error| format!("写入应用标识失败：{error}"))?;
        } else {
            let exe = exe_path.trim();
            if exe.is_empty() || !std::path::Path::new(exe).exists() {
                return Err("该应用没有可定位的可执行文件，无法固定到任务栏".into());
            }
            unsafe {
                link.SetPath(&windows::core::BSTR::from(exe))
                    .map_err(|error| format!("设置快捷方式目标失败：{error}"))?;
                if let Some(parent) = std::path::Path::new(exe).parent() {
                    link.SetWorkingDirectory(&windows::core::BSTR::from(parent.to_string_lossy().as_ref()))
                        .map_err(|error| format!("设置快捷方式工作目录失败：{error}"))?;
                }
            }
        }
        if !display_name.trim().is_empty() {
            let _ = unsafe { link.SetDescription(&windows::core::BSTR::from(display_name.trim())) };
        }
        let file: IPersistFile = link
            .cast()
            .map_err(|error| format!("保存快捷方式失败：{error}"))?;
        let path_wide = wide(lnk_path.to_string_lossy().as_ref());
        unsafe { file.Save(PCWSTR(path_wide.as_ptr()), true) }
            .map_err(|error| format!("写入快捷方式失败：{error}"))?;
        Ok(())
    }

    fn staging_dir() -> Result<PathBuf, String> {
        // 暂存快捷方式放在 Task Dock 自有目录，不写入开始菜单；旧版 Windows 的
        // IPinnedList3 接受任意文件系统快捷方式路径，失败时直接删除不留残留。
        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        Ok(local.join("TaskDock").join("pin-staging"))
    }

    pub(super) fn pin_on_sta(display_name: &str, exe_path: &str, aumid: &str) -> Result<(), String> {
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let _apartment = Apartment(initialized);
        let dir = staging_dir()?;
        std::fs::create_dir_all(&dir).map_err(|error| format!("创建固定暂存目录失败：{error}"))?;
        let existing: Vec<String> = std::fs::read_dir(&dir)
            .map(|entries| {
                entries
                    .flatten()
                    .filter_map(|entry| entry.file_name().into_string().ok())
                    .collect()
            })
            .unwrap_or_default();
        let file_name = super::shortcut_file_name(display_name, &existing);
        let lnk_path = dir.join(&file_name);
        write_shortcut_file(&lnk_path, display_name, exe_path, aumid)?;
        let staging_str = lnk_path.to_string_lossy().to_string();
        let pidl = match parse_pidl(&staging_str) {
            Ok(pidl) => pidl,
            Err(error) => {
                let _ = std::fs::remove_file(&lnk_path);
                return Err(error);
            }
        };
        let result = taskband_pin_modify(None, Some(pidl.0));
        drop(pidl);
        if let Err(error) = result {
            let _ = std::fs::remove_file(&lnk_path);
            return Err(error);
        }
        let mut pinned = false;
        for _ in 0..10 {
            std::thread::sleep(std::time::Duration::from_millis(250));
            if is_pinned_matching(display_name, exe_path, aumid, &staging_str) {
                pinned = true;
                break;
            }
        }
        if !pinned {
            let _ = std::fs::remove_file(&lnk_path);
            return Err(
                "当前 Windows 版本限制了程序发起的任务栏固定；请在开始菜单中右键该应用选择「固定到任务栏」"
                    .into(),
            );
        }
        // Explorer 把快捷方式复制进任务栏目录后，暂存文件即可清理；若仍引用暂存路径则保留。
        let still_referenced = super::super::taskbar_pins::list_taskbar_pins()
            .map(|pins| {
                pins.iter().any(|pin| {
                    pin.shortcut_path.to_lowercase() == staging_str.to_lowercase()
                })
            })
            .unwrap_or(false);
        if !still_referenced {
            let _ = std::fs::remove_file(&lnk_path);
        }
        Ok(())
    }

    pub(super) fn unpin_on_sta(shortcut_path: &str, aumid: &str) -> Result<(), String> {
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let _apartment = Apartment(initialized);
        let shortcut = shortcut_path.trim();
        let aumid = aumid.trim();
        let target = if !shortcut.is_empty() && std::path::Path::new(shortcut).exists() {
            shortcut.to_string()
        } else if !aumid.is_empty() {
            format!("shell:AppsFolder\\{aumid}")
        } else {
            return Err("找不到该任务栏固定项的目标快捷方式".into());
        };
        let pidl = parse_pidl(&target)?;
        taskband_pin_modify(Some(pidl.0), None)
    }
}