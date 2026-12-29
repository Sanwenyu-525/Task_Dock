//! 原生 Windows Shell 文件右键菜单（`IContextMenu` / `IContextMenu3`）。
//!
//! 桌面层接管图标后，右键菜单把 Windows Shell 自己的命令（打开方式 / 发送到 / 第三方
//! 扩展项 / 属性等）枚举出来交给前端渲染，并在同一 STA 线程执行所选命令；任务自有的
//! 「暂存到 Task Dock」等便捷项仍由前端菜单提供。只读查询菜单，不写磁盘、不改设置。

use std::collections::{HashMap, HashSet};
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::path::PathBuf;
use std::sync::{mpsc, LazyLock, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::{oneshot, Semaphore};
use windows::core::{Interface, PCSTR, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, IBindCtx, COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    Common::ITEMIDLIST, IContextMenu, IContextMenu3, IShellFolder, SHBindToParent,
    SHParseDisplayName, CMF_NORMAL, CMINVOKECOMMANDINFO,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, DestroyMenu, GetMenuItemCount, GetMenuItemInfoW, GetMenuStringW, GetSubMenu,
    HMENU, MENUITEMINFOW, MFS_DISABLED, MFT_SEPARATOR, MF_BYPOSITION, MIIM_FTYPE, MIIM_ID,
    MIIM_STATE, MIIM_SUBMENU, SW_SHOWNORMAL, WM_INITMENUPOPUP,
};

use crate::error::{AppError, AppResult};

const FIRST_COMMAND: u32 = 1;
const LAST_COMMAND: u32 = 4095;
const PREPARE_TIMEOUT: Duration = Duration::from_secs(5);
const MENU_LIFETIME: Duration = Duration::from_secs(60);
const MAX_PATHS: usize = 64;
const MAX_DEPTH: u32 = 3;
static WORKERS: Semaphore = Semaphore::const_new(2);
static PENDING: LazyLock<Mutex<HashMap<String, PendingMenu>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellMenuItem {
    /// 无命令 ID 的事项：分隔线（label 为空）或带 children 的子菜单。
    id: Option<u32>,
    label: String,
    disabled: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    children: Vec<ShellMenuItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellMenuListing {
    session: String,
    items: Vec<ShellMenuItem>,
}

struct PendingMenu {
    session: String,
    selection: mpsc::SyncSender<u32>,
    allowed_ids: Option<HashSet<u32>>,
}

struct PendingLease {
    window: String,
    session: String,
}

impl Drop for PendingLease {
    fn drop(&mut self) {
        dismiss(&self.window, &self.session);
    }
}

struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { windows::Win32::System::Com::CoUninitialize() };
    }
}

struct FolderId(*mut ITEMIDLIST);

impl Drop for FolderId {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0.cast())) };
    }
}

struct Popup(HMENU);

impl Drop for Popup {
    fn drop(&mut self) {
        // 销毁根菜单会一并释放其子菜单。
        let _ = unsafe { DestroyMenu(self.0) };
    }
}

struct ShellFileMenu {
    handler: IContextMenu,
    _handler3: Option<IContextMenu3>,
    _popup: Popup,
    _ids: Vec<FolderId>,
    _folder: IShellFolder,
    items: Vec<ShellMenuItem>,
    allowed_ids: HashSet<u32>,
}

fn shell_failure(error: windows::core::Error) -> AppError {
    AppError::Unavailable(format!("Windows 右键菜单: {error}"))
}

/// 去掉菜单快捷键标记 `(&F)` 与 `&&` 转义，保留真实文案。
fn display_label(raw: &str) -> String {
    let label = raw.split('\t').next().unwrap_or_default().trim();
    let label = label
        .rsplit_once("(&")
        .filter(|(_, tail)| {
            tail.strip_suffix(')')
                .is_some_and(|key| key.chars().count() == 1)
        })
        .map_or(label, |(label, _)| label.trim_end());
    let mut chars = label.chars().peekable();
    let mut result = String::with_capacity(label.len());
    while let Some(ch) = chars.next() {
        if ch == '&' {
            if chars.next_if_eq(&'&').is_some() {
                result.push('&');
            }
        } else {
            result.push(ch);
        }
    }
    result
}

fn same_parent(paths: &[PathBuf]) -> bool {
    let Some(first) = paths.first().and_then(|path| path.parent()) else {
        return false;
    };
    let normalized = first.to_string_lossy().to_lowercase();
    paths.iter().all(|path| {
        path.parent()
            .is_some_and(|parent| parent.to_string_lossy().to_lowercase() == normalized)
    })
}

fn collect_items(
    handler3: Option<&IContextMenu3>,
    menu: HMENU,
    depth: u32,
    init_index: usize,
    ancestor_disabled: bool,
) -> AppResult<Vec<ShellMenuItem>> {
    let count = unsafe { GetMenuItemCount(Some(menu)) };
    if !(0..=LAST_COMMAND as i32).contains(&count) {
        return Err(AppError::Unavailable("无法读取 Windows 右键菜单项目".into()));
    }
    let mut items = Vec::new();
    for index in 0..count as u32 {
        let mut info = MENUITEMINFOW {
            cbSize: size_of::<MENUITEMINFOW>() as u32,
            fMask: MIIM_ID | MIIM_STATE | MIIM_FTYPE | MIIM_SUBMENU,
            ..Default::default()
        };
        unsafe { GetMenuItemInfoW(menu, index, true, &mut info) }.map_err(shell_failure)?;
        if info.fType.0 & MFT_SEPARATOR.0 != 0 {
            items.push(ShellMenuItem {
                id: None,
                label: String::new(),
                disabled: true,
                children: Vec::new(),
            });
            continue;
        }
        let mut name = [0u16; 512];
        let length = unsafe { GetMenuStringW(menu, index, Some(&mut name), MF_BYPOSITION) };
        let length = (length.max(0) as usize).min(name.len());
        let label = display_label(&String::from_utf16_lossy(&name[..length]));
        let disabled = ancestor_disabled || info.fState.0 & MFS_DISABLED.0 != 0;
        if !info.hSubMenu.0.is_null() {
            if depth >= MAX_DEPTH {
                continue;
            }
            if let Some(handler3) = handler3 {
                let mut message_result = LRESULT(0);
                let _ = unsafe {
                    handler3.HandleMenuMsg2(
                        WM_INITMENUPOPUP,
                        WPARAM(info.hSubMenu.0 as usize),
                        LPARAM(init_index as isize),
                        Some(&mut message_result),
                    )
                };
            }
            let children = collect_items(
                handler3,
                info.hSubMenu,
                depth + 1,
                init_index + index as usize + 1,
                disabled,
            )
            .unwrap_or_default();
            if !label.is_empty() || !children.is_empty() {
                items.push(ShellMenuItem {
                    id: None,
                    label,
                    disabled,
                    children,
                });
            }
            continue;
        }
        if !(FIRST_COMMAND..=LAST_COMMAND).contains(&info.wID) || label.is_empty() {
            continue;
        }
        items.push(ShellMenuItem {
            id: Some(info.wID),
            label,
            disabled,
            children: Vec::new(),
        });
    }
    Ok(items)
}

fn enabled_command_ids(items: &[ShellMenuItem]) -> HashSet<u32> {
    fn visit(items: &[ShellMenuItem], ids: &mut HashSet<u32>) {
        for item in items {
            if item.disabled {
                continue;
            }
            if item.children.is_empty() {
                if let Some(id) = item
                    .id
                    .filter(|id| (FIRST_COMMAND..=LAST_COMMAND).contains(id))
                {
                    ids.insert(id);
                }
            } else {
                visit(&item.children, ids);
            }
        }
    }
    let mut ids = HashSet::new();
    visit(items, &mut ids);
    ids
}

impl ShellFileMenu {
    fn open(paths: &[PathBuf]) -> AppResult<Self> {
        if paths.is_empty() {
            return Err(AppError::Validation("没有可操作的桌面项目".into()));
        }
        if paths.len() > MAX_PATHS {
            return Err(AppError::Validation(format!(
                "一次最多打开 {MAX_PATHS} 项的原生菜单"
            )));
        }
        if !same_parent(paths) {
            return Err(AppError::Validation(
                "所选项目不在同一目录，暂不支持合并的原生右键菜单".into(),
            ));
        }
        for path in paths {
            if !path.exists() {
                return Err(AppError::Validation(format!(
                    "项目不存在：{}",
                    path.display()
                )));
            }
        }
        let mut ids = Vec::with_capacity(paths.len());
        let mut children = Vec::with_capacity(paths.len());
        let mut folder: Option<IShellFolder> = None;
        for path in paths {
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
            let mut pidl = std::ptr::null_mut();
            unsafe {
                SHParseDisplayName(
                    PCWSTR(wide.as_ptr()),
                    None::<&IBindCtx>,
                    &mut pidl,
                    0,
                    None,
                )
            }
            .map_err(shell_failure)?;
            let id = FolderId(pidl);
            let mut child: *mut ITEMIDLIST = std::ptr::null_mut();
            let parent_folder: IShellFolder = unsafe {
                SHBindToParent(id.0 as *const ITEMIDLIST, Some(&mut child as *mut *mut ITEMIDLIST))
            }
            .map_err(shell_failure)?;
            if folder.is_none() {
                folder = Some(parent_folder);
            }
            children.push(child as *const ITEMIDLIST);
            ids.push(id);
        }
        let folder = folder.ok_or_else(|| AppError::Unavailable("无法解析桌面项目所在目录".into()))?;
        let handler: IContextMenu = unsafe {
            folder
                .GetUIObjectOf(HWND::default(), &children, None)
                .map_err(shell_failure)?
        };
        let handler3: Option<IContextMenu3> = handler.cast().ok();
        let popup = Popup(unsafe { CreatePopupMenu() }.map_err(shell_failure)?);
        unsafe {
            handler.QueryContextMenu(popup.0, 0, FIRST_COMMAND, LAST_COMMAND, CMF_NORMAL)
        }
        .ok()
        .map_err(shell_failure)?;
        if let Some(handler3) = handler3.as_ref() {
            let mut message_result = LRESULT(0);
            let _ = unsafe {
                handler3.HandleMenuMsg2(
                    WM_INITMENUPOPUP,
                    WPARAM(popup.0.0 as usize),
                    LPARAM(0),
                    Some(&mut message_result),
                )
            };
        }
        let items = collect_items(handler3.as_ref(), popup.0, 0, 0, false)?;
        let allowed_ids = enabled_command_ids(&items);
        Ok(Self {
            handler,
            _handler3: handler3,
            _popup: popup,
            _ids: ids,
            _folder: folder,
            items,
            allowed_ids,
        })
    }

    fn invoke(&self, owner: isize, id: u32) -> AppResult<()> {
        if !self.allowed_ids.contains(&id) {
            return Err(AppError::Validation("该 Windows 右键菜单项不可用".into()));
        }
        let command = CMINVOKECOMMANDINFO {
            cbSize: size_of::<CMINVOKECOMMANDINFO>() as u32,
            hwnd: HWND(owner as _),
            lpVerb: PCSTR((id - FIRST_COMMAND) as usize as *const u8),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        unsafe { self.handler.InvokeCommand(&command) }.map_err(shell_failure)
    }
}

fn lock_pending() -> std::sync::MutexGuard<'static, HashMap<String, PendingMenu>> {
    PENDING.lock().unwrap_or_else(|error| error.into_inner())
}

pub fn dismiss(window: &str, session: &str) {
    let mut pending = lock_pending();
    if pending
        .get(window)
        .is_some_and(|menu| menu.session == session)
    {
        pending.remove(window);
    }
}

/// 准备原生右键菜单：解析所选路径、在 STA 线程枚举菜单项并等待前端选择。
pub async fn prepare(
    window: String,
    owner: isize,
    paths: Vec<PathBuf>,
    protected: Vec<PathBuf>,
) -> AppResult<ShellMenuListing> {
    for path in &paths {
        crate::file_workspace::ensure_not_protected(path, &protected)?;
    }
    let session = uuid::Uuid::new_v4().to_string();
    let (selection_tx, selection_rx) = mpsc::sync_channel(1);
    let permit = {
        let mut pending = lock_pending();
        pending.remove(&window);
        let permit = WORKERS
            .try_acquire()
            .map_err(|_| AppError::Overloaded("Windows 右键菜单繁忙".into()))?;
        pending.insert(
            window.clone(),
            PendingMenu {
                session: session.clone(),
                selection: selection_tx,
                allowed_ids: None,
            },
        );
        permit
    };
    let (ready_tx, ready_rx) = oneshot::channel();
    let lease = PendingLease {
        window: window.clone(),
        session: session.clone(),
    };
    std::thread::Builder::new()
        .name("dl-shell-menu".into())
        .spawn(move || {
            let _permit = permit;
            let _lease = lease;
            let opened = (|| {
                let parent = paths
                    .first()
                    .and_then(|path| path.parent())
                    .ok_or_else(|| AppError::Validation("桌面项目缺少所在目录".into()))?;
                if !same_parent(&paths) {
                    return Err(AppError::Validation(
                        "所选项目不在同一目录，暂不支持合并的原生右键菜单".into(),
                    ));
                }
                let destination = parent.canonicalize().map_err(|error| {
                    AppError::Validation(format!("无法读取项目所在目录：{error}"))
                })?;
                unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
                    .ok()
                    .map_err(shell_failure)?;
                let apartment = Apartment;
                let menu = ShellFileMenu::open(&paths)?;
                Ok((apartment, menu, destination))
            })();
            let (_apartment, menu, destination) = match opened {
                Ok(opened) => opened,
                Err(error) => {
                    let _ = ready_tx.send(Err(error));
                    return;
                }
            };
            if ready_tx
                .send(Ok((menu.items.clone(), menu.allowed_ids.clone())))
                .is_err()
            {
                return;
            }
            if let Ok(choice) = selection_rx.recv_timeout(MENU_LIFETIME) {
                let result = (|| {
                    let current = paths
                        .first()
                        .and_then(|path| path.parent())
                        .ok_or_else(|| AppError::Validation("桌面项目缺少所在目录".into()))?
                        .canonicalize()
                        .map_err(|error| AppError::Validation(format!("无法读取项目所在目录：{error}")))?;
                    if current != destination {
                        return Err(AppError::Conflict("项目所在目录已变更，请重新打开右键菜单".into()));
                    }
                    menu.invoke(owner, choice)
                })();
                if let Err(error) = result {
                    tracing::warn!("执行 Windows 右键菜单命令失败: {error}");
                }
            }
            // Shell 接口和菜单需在 COM apartment 结束前释放。
            drop(menu);
        })?;
    match tokio::time::timeout(PREPARE_TIMEOUT, ready_rx).await {
        Ok(Ok(Ok((items, allowed_ids)))) => {
            let mut pending = lock_pending();
            let menu = pending
                .get_mut(&window)
                .filter(|menu| menu.session == session)
                .ok_or_else(|| AppError::Conflict("Windows 右键菜单已关闭，请重新打开".into()))?;
            menu.allowed_ids = Some(allowed_ids);
            Ok(ShellMenuListing { session, items })
        }
        Ok(Ok(Err(error))) => Err(error),
        _ => {
            dismiss(&window, &session);
            Err(AppError::Unavailable("读取 Windows 右键菜单超时".into()))
        }
    }
}

fn take_pending_selection(
    menus: &mut HashMap<String, PendingMenu>,
    window: &str,
    session: &str,
    id: u32,
) -> AppResult<PendingMenu> {
    let menu = menus
        .get(window)
        .filter(|menu| menu.session == session)
        .ok_or_else(|| AppError::Conflict("Windows 右键菜单已关闭，请重新打开".into()))?;
    let allowed = menu
        .allowed_ids
        .as_ref()
        .ok_or_else(|| AppError::Conflict("Windows 右键菜单尚未准备好".into()))?;
    if !allowed.contains(&id) {
        return Err(AppError::Validation("该 Windows 右键菜单项不可用".into()));
    }
    menus
        .remove(window)
        .ok_or_else(|| AppError::Conflict("Windows 右键菜单已关闭，请重新打开".into()))
}

pub async fn activate(window: String, session: String, id: u32) -> AppResult<()> {
    let pending = {
        let mut menus = lock_pending();
        take_pending_selection(&mut menus, &window, &session, id)?
    };
    // 不在 IPC 线程等待 Shell 命令：属性/打开方式等可能弹出模态窗口。
    pending
        .selection
        .try_send(id)
        .map_err(|_| AppError::Unavailable("Windows 右键菜单已失效".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_windows_access_keys_and_keeps_literal_ampersands() {
        assert_eq!(display_label("打开(&O)"), "打开");
        assert_eq!(display_label("发送到(&N)"), "发送到");
        assert_eq!(display_label("A && B\tCtrl+X"), "A & B");
        assert_eq!(display_label("压缩(zipped)文件夹"), "压缩(zipped)文件夹");
    }

    #[test]
    fn only_enabled_commands_are_accepted() {
        let items = vec![
            ShellMenuItem {
                id: Some(3),
                label: "打开".into(),
                disabled: false,
                children: vec![],
            },
            ShellMenuItem {
                id: Some(4),
                label: "已禁用".into(),
                disabled: true,
                children: vec![],
            },
        ];
        let allowed = enabled_command_ids(&items);
        assert!(allowed.contains(&3));
        assert!(!allowed.contains(&4));
        assert!(!allowed.contains(&9));
    }

    #[test]
    fn disabled_parent_blocks_all_descendants_even_if_child_is_enabled() {
        let leaf = |id| ShellMenuItem {
            id: Some(id),
            label: "child".into(),
            disabled: false,
            children: vec![],
        };
        let group = |disabled, children| ShellMenuItem {
            id: None,
            label: "group".into(),
            disabled,
            children,
        };
        let items = vec![
            group(true, vec![leaf(7), group(false, vec![leaf(8)])]),
            group(false, vec![leaf(3)]),
            leaf(LAST_COMMAND + 1),
        ];
        assert_eq!(enabled_command_ids(&items), HashSet::from([3]));
    }

    #[test]
    fn session_selection_requires_ready_allowlist_and_consumes_only_valid_choice() {
        let (selection, receiver) = mpsc::sync_channel(1);
        let mut menus = HashMap::from([(
            "layer".into(),
            PendingMenu {
                session: "current".into(),
                selection,
                allowed_ids: None,
            },
        )]);
        assert!(take_pending_selection(&mut menus, "layer", "current", 3).is_err());
        menus.get_mut("layer").unwrap().allowed_ids = Some(HashSet::from([3]));
        assert!(take_pending_selection(&mut menus, "layer", "old", 3).is_err());
        assert!(take_pending_selection(&mut menus, "layer", "current", 7).is_err());
        assert!(menus.contains_key("layer"));
        let pending = take_pending_selection(&mut menus, "layer", "current", 3).unwrap();
        pending.selection.try_send(3).unwrap();
        assert_eq!(receiver.try_recv().unwrap(), 3);
        assert!(take_pending_selection(&mut menus, "layer", "current", 3).is_err());
    }

    /// 真实 Shell COM 枚举回归：创建一个临时文本文件，确认能解析并列出菜单项（不执行任何命令）。
    #[test]
    #[ignore = "需要真实 Windows Shell COM，手动运行以验证 IContextMenu 枚举"]
    fn live_shell_menu_lists_items_for_temp_file() {
        let root = std::env::temp_dir().join(format!(
            "taskdock-dl-shell-menu-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("demo.txt");
        std::fs::write(&file, "hello").unwrap();
        let result = (|| -> AppResult<usize> {
            unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
                .ok()
                .map_err(shell_failure)?;
            let _apartment = Apartment;
            let menu = ShellFileMenu::open(std::slice::from_ref(&file))?;
            let count = menu.items.iter().filter(|item| item.id.is_some()).count();
            assert!(count > 0, "Shell 菜单应有可执行项");
            Ok(count)
        })();
        let _ = std::fs::remove_dir_all(&root);
        result.unwrap();
    }
}