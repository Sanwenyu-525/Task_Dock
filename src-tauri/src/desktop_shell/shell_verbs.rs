//! Windows Shell 应用动作：在独立 STA 线程上通过 `IContextMenu` 查找并执行
//! Windows 自己的动词（固定/取消固定任务栏、卸载），不伪造菜单项。
//!
//! Windows 11 不再为普通 exe 暴露「固定到任务栏」Shell 动词时，经 Explorer
//! `TaskbandPin`（`IPinnedList3::Modify`）提交系统请求，调用方统一可信回读确认；卸载在无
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

/// 只有明确尚未调用原生变更入口，才可标记未提交。线程退出或调用错误皆可能已执行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum RequestError {
    NotSubmitted(String),
    OutcomeUnknown(String),
}
impl RequestError {
    fn reason(self) -> String {
        match self {
            Self::NotSubmitted(reason) | Self::OutcomeUnknown(reason) => reason,
        }
    }
}

/// 普通 Shell 动作仍维持原来的错误语义（卸载不走固定项核验）。
pub fn invoke_verb(name: &str, verb: ShellVerb) -> Result<bool, String> {
    invoke_request(name, verb).map_err(RequestError::reason)
}

/// Ok(false) 仅表示没有对应动词，允许单次回退。调用失败不能自动重复变更。
#[cfg(windows)]
pub(super) fn invoke_request(name: &str, verb: ShellVerb) -> Result<bool, RequestError> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Ok(false);
    }
    let handle = std::thread::Builder::new()
        .name("ds-shell-verb".into())
        .spawn(move || imp::invoke_on_sta(&name, verb))
        .map_err(|error| RequestError::NotSubmitted(format!("启动 Shell 动作线程失败：{error}")))?;
    handle
        .join()
        .map_err(|_| RequestError::OutcomeUnknown("执行 Shell 动作失败".into()))?
}

#[cfg(not(windows))]
pub(super) fn invoke_request(_name: &str, _verb: ShellVerb) -> Result<bool, RequestError> {
    Ok(false)
}

/// 仅提交系统固定请求；不在此处使用弱匹配或不可确认的列表清理暂存件。
/// 部分 Windows 11 版本可能接受请求而不生效；仍由调用方确认，不借此绕过系统授权。
#[cfg(windows)]
pub(super) fn pin_via_pinned_list(
    display_name: &str,
    exe_path: &str,
    app_user_model_id: &str,
) -> Result<(), RequestError> {
    let display_name = display_name.trim().to_string();
    let exe_path = exe_path.trim().to_string();
    let aumid = app_user_model_id.trim().to_string();
    let handle = std::thread::Builder::new()
        .name("ds-pin-list".into())
        .spawn(move || imp::pin_on_sta(&display_name, &exe_path, &aumid))
        .map_err(|error| RequestError::NotSubmitted(format!("启动任务栏固定线程失败：{error}")))?;
    handle
        .join()
        .map_err(|_| RequestError::OutcomeUnknown("固定到任务栏结果未知".into()))?
}

#[cfg(not(windows))]
pub(super) fn pin_via_pinned_list(
    _display_name: &str,
    _exe_path: &str,
    _app_user_model_id: &str,
) -> Result<(), RequestError> {
    Err(RequestError::NotSubmitted(
        "固定到任务栏仅支持 Windows".into(),
    ))
}

/// 取消固定回退只提交指定快捷方式或指定打包应用，不替换为其他同名/同 exe 目标。
#[cfg(windows)]
pub(super) fn unpin_via_pinned_list(
    shortcut_path: &str,
    app_user_model_id: &str,
) -> Result<(), RequestError> {
    let shortcut_path = shortcut_path.trim().to_string();
    let aumid = app_user_model_id.trim().to_string();
    let handle = std::thread::Builder::new()
        .name("ds-unpin-list".into())
        .spawn(move || imp::unpin_on_sta(&shortcut_path, &aumid))
        .map_err(|error| RequestError::NotSubmitted(format!("启动取消固定线程失败：{error}")))?;
    handle
        .join()
        .map_err(|_| RequestError::OutcomeUnknown("取消固定结果未知".into()))?
}

#[cfg(not(windows))]
pub(super) fn unpin_via_pinned_list(
    _shortcut_path: &str,
    _app_user_model_id: &str,
) -> Result<(), RequestError> {
    Err(RequestError::NotSubmitted("取消固定仅支持 Windows".into()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct StrictShortcutLaunch {
    pub exe: String,
    pub args: String,
    pub cwd: String,
}

fn complete_utf16(succeeded: bool, data: &[u16]) -> Option<String> {
    if !succeeded {
        return None;
    }
    let nul = data.iter().position(|unit| *unit == 0)?;
    if nul >= data.len().saturating_sub(1) {
        return None;
    }
    let value = String::from_utf16(&data[..nul]).ok()?;
    (!value.chars().any(|ch| ch.is_control())).then_some(value)
}

fn strict_launch_fields(
    path: (bool, &[u16]),
    args: (bool, &[u16]),
    cwd: (bool, &[u16]),
) -> Option<StrictShortcutLaunch> {
    let exe = complete_utf16(path.0, path.1)?;
    let args = complete_utf16(args.0, args.1)?;
    let cwd = complete_utf16(cwd.0, cwd.1)?;
    let path = std::path::Path::new(&exe);
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        || exe.starts_with(r"\\.\")
        || exe.contains('%')
        || (!cwd.is_empty()
            && (!std::path::Path::new(&cwd).is_absolute() || cwd.starts_with(r"\\.\")))
    {
        return None;
    }
    Some(StrictShortcutLaunch { exe, args, cwd })
}

/// 仅用于固定项动作，输入必须为调用方已校验的用户固定目录内快捷方式。
/// 一个批次只启动一个只读 STA；不使用展示层合成 exe、丢失参数或不存在 cwd 的容错规则。
#[cfg(windows)]
pub(super) fn read_pin_launches(paths: Vec<Option<String>>) -> Vec<Option<StrictShortcutLaunch>> {
    let count = paths.len();
    std::thread::Builder::new()
        .name("ds-pin-identity".into())
        .spawn(move || imp::read_pin_launches_on_sta(paths))
        .ok()
        .and_then(|thread| thread.join().ok())
        .unwrap_or_else(|| vec![None; count])
}
#[cfg(not(windows))]
pub(super) fn read_pin_launches(paths: Vec<Option<String>>) -> Vec<Option<StrictShortcutLaunch>> {
    vec![None; paths.len()]
}

/// 只在明确没有调用过变更入口时允许清理本次独占暂存件。
fn stage_can_cleanup(result: &Result<(), RequestError>) -> bool {
    matches!(result, Err(RequestError::NotSubmitted(_)))
}

#[cfg(any(windows, test))]
mod uninstall_policy;

/// 测试入口与真实选择器使用同一个严格的身份规则，不保留旧名称匹配捷径。
#[cfg(test)]
pub fn uninstall_entry_matches(
    app_name: &str,
    exe_path: &str,
    install_location: &str,
    display_icon: &str,
    display_name: &str,
) -> bool {
    uninstall_policy::matches_identity(app_name, exe_path, install_location, display_icon, display_name)
}

/// 从系统卸载注册表查找匹配应用的 `UninstallString`（只读，不执行）。
#[cfg(windows)]
pub fn find_uninstall_command(app_name: &str, exe_path: &str) -> Option<String> {
    use std::io::ErrorKind;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::{RegKey, HKEY};

    let roots: [(HKEY, &str); 3] = [
        (HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (HKEY_LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        (HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
    ];
    let mut candidates = uninstall_policy::Candidates::default();
    for (root, path) in roots {
        let key = match RegKey::predef(root).open_subkey_with_flags(path, KEY_READ) {
            Ok(key) => key,
            // 没有这个 hive 是正常情况；拒绝访问则无法证明候选唯一。
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(_) => return None,
        };
        for sub_name in key.enum_keys() {
            let sub_name = sub_name.ok()?;
            let sub = key.open_subkey_with_flags(&sub_name, KEY_READ).ok()?;
            match sub.get_value::<u32, _>("SystemComponent") {
                Ok(1) => continue,
                Ok(_) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(_) => return None,
            }
            let text = |name: &str| match sub.get_value::<String, _>(name) {
                Ok(value) => Some(value),
                Err(error) if error.kind() == ErrorKind::NotFound => Some(String::new()),
                Err(_) => None,
            };
            let display_name = text("DisplayName")?;
            let install_location = text("InstallLocation")?;
            let display_icon = text("DisplayIcon")?;
            // 缺少普通卸载命令的最强候选也必须参与排序，不能晋升次级产品。
            // 只读标准入口，不读取 QuietUninstallString。
            let interactive = text("UninstallString")?;
            candidates.consider(
                app_name, exe_path, &install_location, &display_icon, &display_name,
                Some(interactive),
            );
        }
    }
    candidates.finish()
}

#[cfg(not(windows))]
pub fn find_uninstall_command(_app_name: &str, _exe_path: &str) -> Option<String> {
    None
}

/// 启动唯一匹配且通过保守交互检查的登记入口；只提交直接启动请求，不证明卸载已完成。
#[cfg(windows)]
pub fn launch_uninstall_command(command: &str) -> Result<(), String> {
    // 仅消费唯一可信登记项的普通卸载入口；没有前端任意命令入口。
    let plan = uninstall_policy::interactive_launch(command)
        .ok_or_else(|| "登记的卸载入口可能为静默或脚本操作，无法安全确认；请通过 Windows 设置手动卸载".to_string())?;
    let system_root = || {
        std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .filter(|root| root.is_absolute())
            .ok_or_else(|| "无法确认 Windows 系统目录；请通过系统设置手动卸载".to_string())
    };
    let program = match plan.program {
        uninstall_policy::Program::SystemMsi => system_root()?.join("System32").join("msiexec.exe"),
        uninstall_policy::Program::Absolute(path) => {
            let program = std::path::PathBuf::from(path);
            if program.file_name().is_some_and(|name| name.eq_ignore_ascii_case("msiexec.exe")) {
                let root = system_root()?;
                let system32 = root.join("System32").join("msiexec.exe");
                let syswow64 = root.join("SysWOW64").join("msiexec.exe");
                let lower = program.to_string_lossy().to_lowercase();
                if lower.replace('/', "\\") != system32.to_string_lossy().to_lowercase().replace('/', "\\")
                    && lower.replace('/', "\\") != syswow64.to_string_lossy().to_lowercase().replace('/', "\\") {
                    return Err("无法确认 Windows Installer 来源；请通过系统设置手动卸载".into());
                }
            }
            program
        }
    };
    // Windows 参数解析复用现有启动解析器；直接创建进程，不经 cmd 或脚本解释器。
    // 标准 UninstallString 也不保证供应商一定展示确认；已知静默/免交互参数已拒绝。
    std::process::Command::new(program)
        .args(plan.args)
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
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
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

    use super::{RequestError, ShellVerb, StrictShortcutLaunch};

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

    pub(super) fn invoke_on_sta(name: &str, verb: ShellVerb) -> Result<bool, RequestError> {
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let _apartment = Apartment(initialized);
        if !initialized {
            return Err(RequestError::NotSubmitted(
                "初始化 Shell 动作线程失败".into(),
            ));
        }
        let menu = open_context_menu(name).map_err(RequestError::NotSubmitted)?;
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
        unsafe { menu.handler.InvokeCommand(&command) }.map_err(|error| {
            RequestError::OutcomeUnknown(format!("执行 Windows 应用命令失败：{error}"))
        })?;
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
    ) -> Result<(), RequestError> {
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
            return Err(RequestError::NotSubmitted(format!(
                "创建任务栏固定对象失败：0x{hr:08X}"
            )));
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
            return Err(RequestError::OutcomeUnknown(format!(
                "Windows 任务栏固定列表操作结果未知：0x{result:08X}"
            )));
        }
        Ok(())
    }

    pub(super) fn read_pin_launches_on_sta(
        paths: Vec<Option<String>>,
    ) -> Vec<Option<StrictShortcutLaunch>> {
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let _apartment = Apartment(initialized);
        if !initialized {
            return vec![None; paths.len()];
        }
        paths
            .into_iter()
            .map(|path| read_pin_launch(path.as_deref()?))
            .collect()
    }

    fn read_pin_launch(path: &str) -> Option<StrictShortcutLaunch> {
        let clsid = windows::core::GUID::from_u128(0x0002_1401_0000_0000_c000_0000_0000_0046);
        let link: IShellLinkW = unsafe {
            CoCreateInstance(
                &clsid,
                None::<&windows::core::IUnknown>,
                CLSCTX_INPROC_SERVER,
            )
        }
        .ok()?;
        let file: IPersistFile = link.cast().ok()?;
        let name = wide(path);
        unsafe { file.Load(PCWSTR(name.as_ptr()), STGM_READ) }.ok()?;
        // Sentinel guards detect missing terminator/truncation; no lossy decode or getter failure-as-empty.
        const CAPACITY: usize = 32768;
        let mut target = vec![0xffffu16; CAPACITY];
        let mut args = vec![0xffffu16; CAPACITY];
        let mut cwd = vec![0xffffu16; CAPACITY];
        let target_ok = unsafe { link.GetPath(&mut target, std::ptr::null_mut(), 0) }.is_ok();
        let args_ok = unsafe { link.GetArguments(&mut args) }.is_ok();
        let cwd_ok = unsafe { link.GetWorkingDirectory(&mut cwd) }.is_ok();
        super::strict_launch_fields((target_ok, &target), (args_ok, &args), (cwd_ok, &cwd))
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
        // IPinnedList3 可能保留外部快捷方式引用，尝试提交后的暂存目录不自动清理。
        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        Ok(local.join("TaskDock").join("pin-staging"))
    }

    pub(super) fn pin_on_sta(
        display_name: &str,
        exe_path: &str,
        aumid: &str,
    ) -> Result<(), RequestError> {
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let _apartment = Apartment(initialized);
        if !initialized {
            return Err(RequestError::NotSubmitted("初始化固定线程失败".into()));
        }
        let root = staging_dir().map_err(RequestError::NotSubmitted)?;
        std::fs::create_dir_all(&root)
            .map_err(|e| RequestError::NotSubmitted(format!("创建固定暂存目录失败：{e}")))?;
        // 原子创建独占目录，不覆盖以前可能仍被 Explorer 引用的 .lnk。
        let dir = root.join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir)
            .map_err(|e| RequestError::NotSubmitted(format!("创建独占暂存目录失败：{e}")))?;
        let lnk_path = dir.join(super::shortcut_file_name(display_name, &[]));
        let cleanup = || {
            let _ = std::fs::remove_file(&lnk_path);
            let _ = std::fs::remove_dir(&dir);
        };
        if let Err(error) = write_shortcut_file(&lnk_path, display_name, exe_path, aumid) {
            cleanup();
            return Err(RequestError::NotSubmitted(error));
        }
        let pidl = match parse_pidl(&lnk_path.to_string_lossy()) {
            Ok(pidl) => pidl,
            Err(error) => {
                cleanup();
                return Err(RequestError::NotSubmitted(error));
            }
        };
        let result = taskband_pin_modify(None, Some(pidl.0));
        drop(pidl);
        // 即使完整列表看起来已复制，也不能排除系统仍引用外部暂存件。
        // 已尝试、已接受、结果未知均保留；仅可证明没有提交时释放本次独占件。
        if super::stage_can_cleanup(&result) {
            cleanup();
        }
        result
    }

    pub(super) fn unpin_on_sta(shortcut_path: &str, aumid: &str) -> Result<(), RequestError> {
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let _apartment = Apartment(initialized);
        if !initialized {
            return Err(RequestError::NotSubmitted("初始化取消固定线程失败".into()));
        }
        let shortcut = shortcut_path.trim();
        let aumid = aumid.trim();
        let target = if !shortcut.is_empty() {
            if !std::path::Path::new(shortcut).is_file() {
                return Err(RequestError::NotSubmitted(
                    "找不到该任务栏固定项的目标快捷方式".into(),
                ));
            }
            shortcut.to_string()
        } else if !aumid.is_empty() {
            format!("shell:AppsFolder\\{aumid}")
        } else {
            return Err(RequestError::NotSubmitted(
                "找不到该任务栏固定项的目标快捷方式".into(),
            ));
        };
        let pidl = parse_pidl(&target).map_err(RequestError::NotSubmitted)?;
        taskband_pin_modify(Some(pidl.0), None)
    }
}

#[cfg(test)]
mod pin_mutation_tests {
    use super::*;
    fn buf(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0, 0xffff, 0xffff]).collect()
    }
    #[test]
    fn strict_failed_getter_does_not_become_empty() {
        let path = buf(r"C:\Fixture\Browser.exe");
        let empty = buf("");
        assert_eq!(
            strict_launch_fields((true, &path), (false, &empty), (true, &empty)),
            None
        );
        assert_eq!(
            strict_launch_fields((true, &path), (true, &empty), (false, &empty)),
            None
        );
    }
    #[test]
    fn strict_explicit_cwd_and_long_args_preserved() {
        let path = buf(r"C:\Fixture\Browser.exe");
        let cwd = buf(r"C:\Fixture\not-existing");
        let args = format!("--profile={}", "甲".repeat(1024));
        let identity =
            strict_launch_fields((true, &path), (true, &buf(&args)), (true, &cwd)).unwrap();
        assert_eq!(identity.args, args);
        assert_eq!(identity.cwd, r"C:\Fixture\not-existing");
    }
    #[test]
    fn strict_missing_terminator_invalid_utf16_and_relative_rejected() {
        assert_eq!(complete_utf16(true, &[65, 66]), None);
        assert_eq!(complete_utf16(true, &[65, 66, 0]), None);
        assert_eq!(complete_utf16(true, &[0xd800, 0, 0xffff]), None);
        assert_eq!(complete_utf16(true, &[10, 0, 0xffff]), None);
        let empty = buf("");
        for path in [
            buf(""),
            buf("Example.exe"),
            buf("shell:AppsFolder\\foo!App"),
        ] {
            assert_eq!(
                strict_launch_fields((true, &path), (true, &empty), (true, &empty)),
                None
            );
        }
    }
    #[test]
    fn stage_cleanup_only_proven_not_submitted() {
        assert!(stage_can_cleanup(&Err(RequestError::NotSubmitted(
            "prep".into()
        ))));
        assert!(!stage_can_cleanup(&Ok(())));
        assert!(!stage_can_cleanup(&Err(RequestError::OutcomeUnknown(
            "attempt".into()
        ))));
    }
}
