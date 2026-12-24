//! Windows 任务栏固定项：以 Explorer 的任务栏固定列表（`CLSID_TaskbandPin` →
//! `IPinnedList3::EnumObjects`）为唯一来源，顺序即原生任务栏从左到右的顺序。
//!
//! - 枚举结果覆盖原生任务栏真实显示的全部固定项：
//!   1. `%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\*.lnk`
//!      （经典应用快捷方式）；
//!   2. `...\User Pinned\ImplicitAppShortcuts\<hash>\*.lnk`（Edge / PWA 等隐式快捷方式）；
//!   3. UWP / MSIX 打包应用（解析名为 AppUserModelID，如 `Microsoft.WindowsStore_8wekyb3d8bbwe!App`）。
//! - 旧实现只扫描 `TaskBar\*.lnk` 并按文件创建时间排序：打包应用与隐式快捷方式没有 .lnk
//!   文件，会整体缺席；重排固定项也不会改变 .lnk 的创建时间，顺序与原生任务栏不一致。
//! - `IPinnedList3` 是 Explorer 内部的只读枚举接口（与 AppSwitcherBar 等任务栏工具同一用法），
//!   本模块只调用 `EnumObjects`，不调用任何修改固定项的方法；对象为 Apartment 线程模型，
//!   枚举在独立 STA 线程上完成。COM 不可用时回退到旧的目录扫描（仅 .lnk）。
//! - 目标 exe 解析优先复用 `app_icons::resolve_shortcut`（IShellLinkW），失败时回退
//!   `lnk` 解析库；仍无法解析的快捷方式保留为「仅快捷方式」项（点击用 ShellExecute
//!   打开 .lnk）；打包应用用 `explorer.exe shell:AppsFolder\<AUMID>` 启动。

use std::path::Path;

/// 任务栏固定项 target id 前缀（未匹配到 Task Dock 应用库目标时使用）。
pub const WINPIN_TARGET_PREFIX: &str = "winpin:";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarPin {
    /// 稳定 key（同时用于拼接 `winpin:` target_id）：
    /// - TaskBar 目录快捷方式：.lnk 文件名（与旧版顺序数据兼容）；
    /// - ImplicitAppShortcuts 快捷方式：相对 `User Pinned` 的路径；
    /// - 打包应用：AppUserModelID。
    pub key: String,
    /// 快捷方式完整路径（打包应用为空字符串）。
    pub shortcut_path: String,
    pub display_name: String,
    /// 解析出的真实 exe；空字符串表示只能通过快捷方式本身或 AUMID 启动。
    pub exe_path: String,
    pub launch_args: String,
    pub working_dir: String,
    /// UWP / MSIX 打包应用的 AppUserModelID；经典快捷方式为空字符串。
    pub app_user_model_id: String,
}

impl TaskbarPin {
    /// 是否为 UWP / MSIX 打包应用固定项（没有 .lnk，只能按 AUMID 启动）。
    pub fn is_packaged_app(&self) -> bool {
        !self.app_user_model_id.trim().is_empty()
    }
}

/// 生成未匹配应用库目标的壳层 target_id。
pub fn pin_target_id(key: &str) -> String {
    format!("{WINPIN_TARGET_PREFIX}{key}")
}

/// 从 target_id 提取任务栏固定项 key。
pub fn pin_key_from_target_id(target_id: &str) -> Option<&str> {
    target_id
        .strip_prefix(WINPIN_TARGET_PREFIX)
        .map(str::trim)
        .filter(|key| !key.is_empty())
}

#[cfg(windows)]
fn user_pinned_dir() -> Option<std::path::PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(
        std::path::PathBuf::from(appdata)
            .join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned"),
    )
}

#[cfg(windows)]
fn taskbar_pin_dir() -> Option<std::path::PathBuf> {
    user_pinned_dir().map(|dir| dir.join("TaskBar"))
}

#[cfg(windows)]
fn windir_explorer() -> String {
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".to_string());
    format!(
        r"{}\explorer.exe",
        windir.trim_end_matches(|c| c == '\\' || c == '/')
    )
}

/// 目录签名：快捷方式文件名 + 创建/修改时间；用于缓存命中与变更检测。
#[cfg(windows)]
fn dir_signature(dir: &Path) -> Option<u64> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let entries = std::fs::read_dir(dir).ok()?;
    let mut rows: Vec<(String, u64, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let is_lnk = path
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false);
        if !is_lnk {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let created = meta
            .created()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        rows.push((name.to_string(), created, modified));
    }
    rows.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    let mut hasher = DefaultHasher::new();
    rows.hash(&mut hasher);
    Some(hasher.finish())
}

/// ImplicitAppShortcuts 目录签名（两级：`<hash>\*.lnk` 文件名 + 创建/修改时间）。
#[cfg(windows)]
fn implicit_dir_signature(dir: &Path) -> Option<u64> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let subs = std::fs::read_dir(dir).ok()?;
    let mut rows: Vec<(String, u64, u64)> = Vec::new();
    for sub in subs.flatten() {
        let sub_path = sub.path();
        if !sub_path.is_dir() {
            continue;
        }
        let sub_name = sub.file_name().to_string_lossy().to_string();
        let Ok(entries) = std::fs::read_dir(&sub_path) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let is_lnk = path
                .extension()
                .map(|ext| ext.eq_ignore_ascii_case("lnk"))
                .unwrap_or(false);
            if !is_lnk {
                continue;
            }
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let created = meta
                .created()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(0);
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(0);
            rows.push((format!("{sub_name}\\{name}"), created, modified));
        }
    }
    rows.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    let mut hasher = DefaultHasher::new();
    rows.hash(&mut hasher);
    Some(hasher.finish())
}

/// Explorer 原生任务栏固定列表（增删 / 重排）保存在 `Taskband\Favorites` 二进制值里；
/// 这里只读取原始字节参与缓存签名，不解析内容。
#[cfg(windows)]
fn taskband_favorites() -> Option<Vec<u8>> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\Taskband")
        .ok()?;
    key.get_raw_value("Favorites")
        .ok()
        .map(|value| value.bytes)
}

/// 固定项缓存签名：TaskBar 目录、ImplicitAppShortcuts 目录与原生固定列表任一变化即失效。
#[cfg(windows)]
fn pin_signature(taskbar_dir: &Path) -> Option<u64> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let mut hasher = DefaultHasher::new();
    dir_signature(taskbar_dir)?.hash(&mut hasher);
    implicit_dir_signature(&taskbar_dir.with_file_name("ImplicitAppShortcuts")).hash(&mut hasher);
    taskband_favorites().hash(&mut hasher);
    Some(hasher.finish())
}

/// 进程内缓存：签名未变化时复用上次解析结果，供 Dock 定时刷新低成本调用。
#[cfg(windows)]
static PIN_CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(u64, Vec<TaskbarPin>)>>> =
    std::sync::OnceLock::new();

/// 读取当前用户的 Windows 任务栏固定项（顺序与原生任务栏一致）。
/// 返回 `None` 表示目录不可用（非 Windows / 无 APPDATA / 读取失败），调用方应回退旧逻辑；
/// 返回 `Some(vec![])` 表示当前没有任何固定项。
#[cfg(windows)]
pub fn list_taskbar_pins() -> Option<Vec<TaskbarPin>> {
    let dir = taskbar_pin_dir()?;
    if !dir.is_dir() {
        return None;
    }
    let signature = pin_signature(&dir)?;
    let cache = PIN_CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((cached_signature, pins)) = guard.as_ref() {
            if *cached_signature == signature {
                return Some(pins.clone());
            }
        }
    }
    let pins = read_pins_live(&dir)?;
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((signature, pins.clone()));
    }
    Some(pins)
}

/// 优先读取 Explorer 真实固定列表；COM 枚举不可用时回退到 TaskBar 目录扫描（仅 .lnk）。
#[cfg(windows)]
fn read_pins_live(dir: &Path) -> Option<Vec<TaskbarPin>> {
    let root = dir.parent()?;
    if let Some(pins) = read_pins_from_shell(root) {
        return Some(pins);
    }
    read_pins_from_dir(dir)
}

#[cfg(windows)]
fn read_pins_from_shell(pinned_root: &Path) -> Option<Vec<TaskbarPin>> {
    let items = win::enumerate_pinned_items()?;
    let canonical_root = std::fs::canonicalize(pinned_root).ok()?;
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let Some(pin) = pin_from_shell_item(item, &canonical_root) else {
            continue;
        };
        if seen.insert(pin.key.to_lowercase()) {
            out.push(pin);
        }
    }
    Some(out)
}

/// 去掉 `canonicalize` 产生的 `\\?\` 扩展长度前缀，供 ShellExecute / explorer /select 使用。
#[cfg(windows)]
fn strip_verbatim_prefix(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

/// 把 Explorer 固定列表中的一项转换为 `TaskbarPin`。
/// `pinned_root` 为已 canonicalize 的 `User Pinned` 目录。
#[cfg(windows)]
fn pin_from_shell_item(item: win::RawPinnedItem, pinned_root: &Path) -> Option<TaskbarPin> {
    let display_name = item.display_name.trim().to_string();
    let parsing = item.parsing_name.trim();

    // 打包应用（UWP / MSIX）：解析名是 AppUserModelID，没有 .lnk 快捷方式文件。
    if !parsing.to_ascii_lowercase().ends_with(".lnk") {
        return packaged_pin(parsing, display_name);
    }

    // 普通 / 隐式快捷方式：必须真实位于当前用户 User Pinned 目录（TaskBar 或
    // ImplicitAppShortcuts）内，避免把解析名里的任意路径当作固定项。
    let canonical_path = std::fs::canonicalize(parsing).ok()?;
    let relative = canonical_path.strip_prefix(pinned_root).ok()?;
    let key = shortcut_pin_key(relative)?;
    let shortcut_path = strip_verbatim_prefix(&canonical_path);
    let mut pin = read_pin(Path::new(&shortcut_path), &key)?;
    if !display_name.is_empty() {
        // Explorer 给出的显示名是本地化后的名字（如「文件资源管理器」「微信开发者工具」）。
        pin.display_name = display_name;
    }
    Some(pin)
}

/// 快捷方式固定项 key（入参为相对 `User Pinned` 的路径）：
/// - `TaskBar\<name>.lnk` 沿用文件名（兼容旧版 `winpin:` target_id 与顺序数据）；
/// - `ImplicitAppShortcuts\<hash>\<name>.lnk` 用相对路径本身；
/// - 其余位置一律不接受。
#[cfg(windows)]
fn shortcut_pin_key(relative_to_pinned: &Path) -> Option<String> {
    let mut names: Vec<String> = Vec::new();
    for component in relative_to_pinned.components() {
        match component {
            std::path::Component::Normal(text) => names.push(text.to_string_lossy().to_string()),
            _ => return None,
        }
    }
    if names.len() == 2 && names[0].eq_ignore_ascii_case("TaskBar") {
        let name = names[1].trim();
        return (!name.is_empty()).then(|| name.to_string());
    }
    if names.len() >= 2 && names[0].eq_ignore_ascii_case("ImplicitAppShortcuts") {
        return Some(names.join("\\"));
    }
    None
}

/// 打包应用固定项：只接受合法 AppUserModelID（白名单字符，无路径分隔符）。
#[cfg(windows)]
fn packaged_pin(aumid: &str, display_name: String) -> Option<TaskbarPin> {
    let aumid = aumid.trim();
    if crate::navigation::validate_aumid(aumid).is_err() {
        return None;
    }
    Some(TaskbarPin {
        key: aumid.to_string(),
        shortcut_path: String::new(),
        display_name: if display_name.is_empty() {
            aumid.to_string()
        } else {
            display_name
        },
        exe_path: String::new(),
        launch_args: String::new(),
        working_dir: String::new(),
        app_user_model_id: aumid.to_string(),
    })
}

/// 回退路径：直接读取 TaskBar 目录 .lnk（按创建时间升序近似固定顺序，不含打包应用）。
#[cfg(windows)]
fn read_pins_from_dir(dir: &Path) -> Option<Vec<TaskbarPin>> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut links: Vec<(Option<std::time::SystemTime>, String, std::path::PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let is_lnk = path
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false);
        if !is_lnk {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if file_name.trim().is_empty() {
            continue;
        }
        let created = entry.metadata().ok().and_then(|meta| meta.created().ok());
        links.push((created, file_name.to_string(), path));
    }
    // 创建时间升序近似 Windows 任务栏固定顺序；同时间按文件名稳定排序。
    links.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase()))
    });
    Some(
        links
            .into_iter()
            .filter_map(|(_, key, path)| read_pin(&path, &key))
            .collect(),
    )
}

#[cfg(windows)]
fn read_pin(path: &Path, key: &str) -> Option<TaskbarPin> {
    let lnk_str = path.to_string_lossy().to_string();
    let mut target = String::new();
    let mut launch_args = String::new();
    let mut working_dir = String::new();

    if let Some((resolved_target, args, cwd)) =
        crate::navigation::app_icons::resolve_shortcut(&lnk_str)
    {
        target = resolved_target.trim().to_string();
        launch_args = args.trim().to_string();
        working_dir = cwd.trim().to_string();
    }

    if target.is_empty() {
        let fallback = std::panic::catch_unwind(|| lnk::ShellLink::open(path).ok()).ok().flatten();
        if let Some(sl) = fallback {
            if let Some(li) = sl.link_info().as_ref() {
                if let Some(local) = li.local_base_path().as_ref() {
                    target = local.trim().to_string();
                }
            }
            if target.is_empty() {
                if let Some(relative) = sl.relative_path().as_ref() {
                    target = relative.trim().to_string();
                }
            }
            launch_args = sl
                .arguments()
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            working_dir = sl
                .working_dir()
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
        }
    }

    let display_name = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| key.trim_end_matches(".lnk").trim().to_string());

    // 文件资源管理器是 shell 命名空间链接，IShellLinkW 的 GetPath 可能为空；
    // 用系统 explorer.exe 作为图标/运行态身份，实际启动仍走快捷方式本身。
    if target.is_empty()
        && (key.eq_ignore_ascii_case("File Explorer.lnk") || display_name == "文件资源管理器")
    {
        target = windir_explorer();
    }

    if target.is_empty() && launch_args.is_empty() && !path.is_file() {
        return None;
    }

    let working_dir = if !working_dir.is_empty() && Path::new(&working_dir).is_dir() {
        working_dir
    } else {
        String::new()
    };

    Some(TaskbarPin {
        key: key.to_string(),
        shortcut_path: lnk_str,
        display_name,
        exe_path: target,
        launch_args,
        working_dir,
        app_user_model_id: String::new(),
    })
}

/// Explorer 任务栏固定列表的只读 COM 枚举（`IPinnedList3::EnumObjects`）。
#[cfg(windows)]
mod win {
    use std::ffi::c_void;

    use windows::Win32::System::Com::{
        CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        ILFree, IShellItem, SHCreateItemFromIDList, SIGDN_DESKTOPABSOLUTEPARSING,
        SIGDN_NORMALDISPLAY,
    };
    use windows::core::PWSTR;

    /// `CLSID_TaskbandPin`：Explorer 的任务栏固定列表对象。
    const CLSID_TASKBAND_PIN: u128 = 0x90aa_3a4e_1cba_4233_b8bb_5357_73d4_8449;
    /// `IID_IPinnedList3`。
    const IID_IPINNEDLIST3: u128 = 0x0dd7_9ae2_d156_45d4_9eeb_3b54_9769_e940;
    /// IUnknown::Release。
    const RELEASE_SLOT: usize = 2;
    /// `IPinnedList3` 虚表：IUnknown(0..2) 之后第 1 个方法 `EnumObjects(IEnumFullIDList **)`。
    const ENUM_OBJECTS_SLOT: usize = 3;
    /// `IEnumFullIDList` 虚表：IUnknown(0..2) 之后第 1 个方法 `Next(celt, PIDL *, ULONG *)`。
    const ENUM_NEXT_SLOT: usize = 3;

    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
    type EnumObjectsFn = unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32;
    type EnumNextFn = unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void, *mut u32) -> i32;

    /// Explorer 固定列表原始项：本地化显示名 + 解析名（.lnk 路径或 AppUserModelID）。
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub(super) struct RawPinnedItem {
        pub display_name: String,
        pub parsing_name: String,
    }

    struct ComRelease(*mut c_void);

    impl Drop for ComRelease {
        fn drop(&mut self) {
            let slot = unsafe { vtable_slot(self.0, RELEASE_SLOT) };
            if let Some(slot) = slot {
                let release: ReleaseFn = unsafe { std::mem::transmute(slot) };
                unsafe {
                    release(self.0);
                }
            }
        }
    }

    unsafe fn vtable_slot(obj: *mut c_void, slot: usize) -> Option<*const c_void> {
        if obj.is_null() {
            return None;
        }
        let table = *(obj as *const *const *const c_void);
        if table.is_null() {
            return None;
        }
        Some(*table.add(slot))
    }

    /// 在独立 STA 线程上枚举（TaskbandPin 的 ThreadingModel=Apartment）。
    /// 返回 `None` 表示 COM 不可用或枚举失败，调用方回退目录扫描。
    pub(super) fn enumerate_pinned_items() -> Option<Vec<RawPinnedItem>> {
        std::thread::spawn(enumerate_on_sta_thread)
            .join()
            .ok()
            .flatten()
    }

    fn enumerate_on_sta_thread() -> Option<Vec<RawPinnedItem>> {
        let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let initialized = init.is_ok();
        let items = if initialized {
            unsafe { enumerate_com() }
        } else {
            None
        };
        if initialized {
            unsafe { CoUninitialize() };
        }
        items
    }

    unsafe fn enumerate_com() -> Option<Vec<RawPinnedItem>> {
        let clsid = windows_sys::core::GUID::from_u128(CLSID_TASKBAND_PIN);
        let iid = windows_sys::core::GUID::from_u128(IID_IPINNEDLIST3);
        let mut pinned: *mut c_void = std::ptr::null_mut();
        let hr = windows_sys::Win32::System::Com::CoCreateInstance(
            &clsid,
            std::ptr::null_mut(),
            windows_sys::Win32::System::Com::CLSCTX_INPROC_SERVER,
            &iid,
            &mut pinned,
        );
        if hr < 0 || pinned.is_null() {
            return None;
        }
        let _pinned_guard = ComRelease(pinned);

        let enum_objects: EnumObjectsFn =
            std::mem::transmute(vtable_slot(pinned, ENUM_OBJECTS_SLOT)?);
        let mut enumerator: *mut c_void = std::ptr::null_mut();
        let hr = enum_objects(pinned, &mut enumerator);
        if hr < 0 || enumerator.is_null() {
            return None;
        }
        let _enumerator_guard = ComRelease(enumerator);
        let next: EnumNextFn = std::mem::transmute(vtable_slot(enumerator, ENUM_NEXT_SLOT)?);

        let mut items = Vec::new();
        loop {
            let mut pidl: *mut c_void = std::ptr::null_mut();
            let mut fetched: u32 = 0;
            let hr = next(enumerator, 1, &mut pidl, &mut fetched);
            if hr < 0 || fetched == 0 || pidl.is_null() {
                break;
            }
            if let Some(item) = shell_item_names(pidl as *const ITEMIDLIST) {
                items.push(item);
            }
            ILFree(Some(pidl as *const ITEMIDLIST));
        }
        Some(items)
    }

    unsafe fn shell_item_names(pidl: *const ITEMIDLIST) -> Option<RawPinnedItem> {
        let item: IShellItem = SHCreateItemFromIDList(pidl).ok()?;
        let display_name = item
            .GetDisplayName(SIGDN_NORMALDISPLAY)
            .ok()
            .and_then(|raw| unsafe { take_pwstr(raw) })
            .unwrap_or_default();
        let parsing_name = item
            .GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING)
            .ok()
            .and_then(|raw| unsafe { take_pwstr(raw) })
            .unwrap_or_default();
        if display_name.is_empty() && parsing_name.is_empty() {
            return None;
        }
        Some(RawPinnedItem {
            display_name,
            parsing_name,
        })
    }

    unsafe fn take_pwstr(raw: PWSTR) -> Option<String> {
        let text = unsafe { raw.to_string() }.ok();
        CoTaskMemFree(Some(raw.0 as *const c_void));
        text.map(|value| value.trim().trim_matches('\0').to_string())
            .filter(|value| !value.is_empty())
    }
}

#[cfg(not(windows))]
pub fn list_taskbar_pins() -> Option<Vec<TaskbarPin>> {
    None
}

/// 按固定项 key 启动 Windows 任务栏固定项：
/// - 普通 / 隐式快捷方式：ShellExecuteW 打开当前用户 User Pinned 目录内真实存在的 .lnk；
/// - 打包应用：`explorer.exe shell:AppsFolder\<AUMID>`。
/// key 必须命中当前 Explorer 固定列表，只允许打开固定目录内的 .lnk 或合法 AUMID，
/// 避免把任意路径当命令执行。
#[cfg(windows)]
pub fn launch_pin_by_key(key: &str) -> Result<(), String> {
    let pin = list_taskbar_pins()
        .ok_or_else(|| "找不到 Windows 任务栏固定目录".to_string())?
        .into_iter()
        .find(|pin| pin.key == key)
        .ok_or_else(|| "该应用已不在 Windows 任务栏固定列表中".to_string())?;
    if pin.is_packaged_app() {
        crate::navigation::validate_aumid(&pin.app_user_model_id)
            .map_err(|error| error.to_string())?;
        let arg = format!("shell:AppsFolder\\{}", pin.app_user_model_id.trim());
        return std::process::Command::new("explorer.exe")
            .arg(arg)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("启动固定应用失败：{error}"));
    }
    launch_pinned_shortcut(&pin.shortcut_path)
}

/// 只允许打开当前用户 User Pinned 目录内真实存在的 .lnk。
#[cfg(windows)]
fn launch_pinned_shortcut(shortcut_path: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let root = user_pinned_dir()
        .and_then(|dir| std::fs::canonicalize(dir).ok())
        .ok_or_else(|| "找不到 Windows 任务栏固定目录".to_string())?;
    let path = std::fs::canonicalize(shortcut_path.trim())
        .map_err(|_| "该应用已不在 Windows 任务栏固定列表中".to_string())?;
    let is_lnk = path
        .extension()
        .map(|ext| ext.eq_ignore_ascii_case("lnk"))
        .unwrap_or(false);
    if !is_lnk || !path.starts_with(&root) {
        return Err("无效的固定项快捷方式".into());
    }
    let launch_path = strip_verbatim_prefix(&path);
    let operation: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let target: Vec<u16> = launch_path
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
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
        Err(format!("启动固定应用失败（ShellExecute={}）", result as isize))
    }
}

#[cfg(not(windows))]
pub fn launch_pin_by_key(_key: &str) -> Result<(), String> {
    Err("仅 Windows 支持启动任务栏固定应用".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winpin_prefix_roundtrip_and_validation() {
        assert_eq!(pin_target_id("微信.lnk"), "winpin:微信.lnk");
        assert_eq!(pin_key_from_target_id("winpin:微信.lnk"), Some("微信.lnk"));
        assert_eq!(pin_key_from_target_id("winpin:  "), None);
        assert_eq!(pin_key_from_target_id("wechat"), None);
    }

    #[cfg(windows)]
    #[test]
    fn packaged_pin_accepts_only_valid_aumid() {
        let pin = packaged_pin(
            "Microsoft.WindowsStore_8wekyb3d8bbwe!App",
            "Microsoft Store".into(),
        )
        .expect("合法 AUMID 应生成固定项");
        assert_eq!(pin.key, "Microsoft.WindowsStore_8wekyb3d8bbwe!App");
        assert_eq!(
            pin_target_id(&pin.key),
            "winpin:Microsoft.WindowsStore_8wekyb3d8bbwe!App"
        );
        assert!(pin.is_packaged_app());
        assert!(pin.shortcut_path.is_empty());
        assert!(pin.exe_path.is_empty());
        assert!(packaged_pin("C:\\Windows\\System32\\cmd.exe", "bad".into()).is_none());
        assert!(packaged_pin("", "empty".into()).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn shortcut_pin_keys_cover_taskbar_and_implicit_shortcuts() {
        assert_eq!(
            shortcut_pin_key(Path::new(r"TaskBar\Google Chrome.lnk")).as_deref(),
            Some("Google Chrome.lnk")
        );
        assert_eq!(
            shortcut_pin_key(Path::new(
                r"ImplicitAppShortcuts\e4ed22b324357c2e\Microsoft Edge.lnk"
            ))
            .as_deref(),
            Some(r"ImplicitAppShortcuts\e4ed22b324357c2e\Microsoft Edge.lnk")
        );
        // 不在两个已知固定目录下的项不接受。
        assert_eq!(shortcut_pin_key(Path::new(r"StartMenu\Other.lnk")), None);
        assert_eq!(shortcut_pin_key(Path::new(r"other.lnk")), None);
        assert_eq!(shortcut_pin_key(Path::new(r"TaskBar\..\evil.lnk")), None);
    }

    #[cfg(windows)]
    #[test]
    fn pin_from_shell_item_reads_taskbar_and_implicit_shortcuts() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!(
            "task-dock-pins-test-{}-{stamp}",
            std::process::id()
        ));
        let taskbar = root.join("TaskBar");
        let implicit = root.join("ImplicitAppShortcuts").join("abc123");
        std::fs::create_dir_all(&taskbar).unwrap();
        std::fs::create_dir_all(&implicit).unwrap();
        let chrome = taskbar.join("Google Chrome.lnk");
        let edge = implicit.join("Microsoft Edge.lnk");
        std::fs::write(&chrome, b"not a real lnk").unwrap();
        std::fs::write(&edge, b"not a real lnk").unwrap();

        let canonical_root = std::fs::canonicalize(&root).unwrap();

        let chrome_item = win::RawPinnedItem {
            display_name: "Google Chrome".into(),
            parsing_name: chrome.to_string_lossy().to_string(),
        };
        let pin = pin_from_shell_item(chrome_item, &canonical_root).expect("TaskBar 快捷方式应保留");
        assert_eq!(pin.key, "Google Chrome.lnk");
        assert_eq!(pin.display_name, "Google Chrome");
        assert!(!pin.is_packaged_app());

        let edge_item = win::RawPinnedItem {
            display_name: "Microsoft Edge".into(),
            parsing_name: edge.to_string_lossy().to_string(),
        };
        let pin = pin_from_shell_item(edge_item, &canonical_root)
            .expect("ImplicitAppShortcuts 快捷方式应保留");
        assert_eq!(
            pin.key,
            r"ImplicitAppShortcuts\abc123\Microsoft Edge.lnk"
        );
        assert_eq!(pin.display_name, "Microsoft Edge");

        let store_item = win::RawPinnedItem {
            display_name: "Microsoft Store".into(),
            parsing_name: "Microsoft.WindowsStore_8wekyb3d8bbwe!App".into(),
        };
        let pin = pin_from_shell_item(store_item, &canonical_root).expect("打包应用应保留");
        assert_eq!(pin.key, "Microsoft.WindowsStore_8wekyb3d8bbwe!App");
        assert!(pin.is_packaged_app());

        // 目录外的解析名一律拒绝（防御被篡改的 shell 项）。
        let outside_item = win::RawPinnedItem {
            display_name: "Outside".into(),
            parsing_name: r"C:\Windows\System32\cmd.exe".into(),
        };
        assert!(pin_from_shell_item(outside_item, &canonical_root).is_none());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn real_taskbar_pins_match_shell_list() {
        if let Some(pins) = list_taskbar_pins() {
            println!("taskbar_pins count={}", pins.len());
            for pin in &pins {
                assert!(!pin.key.is_empty());
                assert!(!pin.display_name.is_empty());
                if pin.is_packaged_app() {
                    assert!(pin.shortcut_path.is_empty());
                    assert!(crate::navigation::validate_aumid(&pin.app_user_model_id).is_ok());
                } else {
                    assert!(pin.key.to_ascii_lowercase().ends_with(".lnk"));
                    assert!(Path::new(&pin.shortcut_path).is_file());
                }
                println!(
                    "  pin {:?} name={:?} aumid={:?} => exe {:?}",
                    pin.key, pin.display_name, pin.app_user_model_id, pin.exe_path
                );
            }
            // 原生固定项里通常同时包含 TaskBar\*.lnk 与打包应用 / 隐式快捷方式；
            // 有 TaskBar 目录时固定列表不能为空。
            if let Some(dir) = taskbar_pin_dir() {
                let has_lnk = std::fs::read_dir(&dir)
                    .map(|entries| {
                        entries.flatten().any(|entry| {
                            entry
                                .path()
                                .extension()
                                .map(|ext| ext.eq_ignore_ascii_case("lnk"))
                                .unwrap_or(false)
                        })
                    })
                    .unwrap_or(false);
                if has_lnk {
                    assert!(!pins.is_empty(), "TaskBar 目录有快捷方式时固定列表不应为空");
                }
            }
        }
    }
}