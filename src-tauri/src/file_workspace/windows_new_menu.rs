//! 托管 Explorer 的 New 菜单处理程序。命令与生成它的 COM 实例绑定在同一 STA。

use std::collections::HashMap;
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, LazyLock, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use tokio::sync::{oneshot, Semaphore};
use windows::core::{IUnknown, Interface, PCSTR, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::HBITMAP;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IBindCtx, IDataObject,
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    CLSID_NewMenu, Common::ITEMIDLIST, IContextMenu3, IShellExtInit, SHParseDisplayName,
    CMF_NORMAL, CMINVOKECOMMANDINFO,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, DestroyMenu, GetMenuItemCount, GetMenuItemInfoW, GetMenuStringW, GetSubMenu,
    HMENU, MENUITEMINFOW, MFS_DISABLED, MFT_SEPARATOR, MF_BYPOSITION, MIIM_BITMAP, MIIM_FTYPE,
    MIIM_ID, MIIM_STATE, SW_SHOWNORMAL, WM_INITMENUPOPUP,
};

use super::thumbnail::{encode_png, read_hbitmap_rgba};
use crate::error::{AppError, AppResult};

const FIRST_COMMAND: u32 = 1;
const LAST_COMMAND: u32 = 4095;
const PREPARE_TIMEOUT: Duration = Duration::from_secs(5);
const MENU_LIFETIME: Duration = Duration::from_secs(90);
static WORKERS: Semaphore = Semaphore::const_new(3);
static PENDING: LazyLock<Mutex<HashMap<String, PendingMenu>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMenuItem {
    /// 无命令 ID 的一项是系统分隔线。
    id: Option<u32>,
    label: String,
    disabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon_data_url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMenuListing {
    session: String,
    items: Vec<NewMenuItem>,
}

struct Selection {
    id: u32,
    result: oneshot::Sender<AppResult<()>>,
}

struct PendingMenu {
    session: String,
    selection: mpsc::SyncSender<Selection>,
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
        unsafe { CoUninitialize() };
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

struct ShellNewMenu {
    handler: IContextMenu3,
    _popup: Popup,
    _folder: FolderId,
    items: Vec<NewMenuItem>,
}

fn shell_failure(error: windows::core::Error) -> AppError {
    AppError::Unavailable(format!("Windows 新建菜单: {error}"))
}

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

fn menu_icon_data_url(bitmap: HBITMAP) -> Option<String> {
    // 小整数和 -1 是菜单预定义位图值，只有实际 GDI 位图可以读取。
    if (-1..=11).contains(&(bitmap.0 as isize)) {
        return None;
    }
    // 菜单只需要小图标。位图归 Shell 菜单所有，读取后由原所有者释放。
    let (w, h, mut rgba) = read_hbitmap_rgba(bitmap, 64, 64 * 64)?;
    if !rgba.chunks_exact(4).any(|pixel| pixel[3] != 0) {
        return None;
    }
    // Windows 菜单位图使用预乘 alpha，PNG 需要还原 RGB 以保留透明边缘。
    for pixel in rgba.chunks_exact_mut(4) {
        let alpha = u16::from(pixel[3]);
        if (1..255).contains(&alpha) {
            for channel in &mut pixel[..3] {
                *channel = ((u16::from(*channel) * 255 + alpha / 2) / alpha).min(255) as u8;
            }
        }
    }
    let png = encode_png(&rgba, w, h)?;
    Some(format!("data:image/png;base64,{}", STANDARD.encode(png)))
}

impl ShellNewMenu {
    fn open(parent: &Path) -> AppResult<Self> {
        let path: Vec<u16> = parent.as_os_str().encode_wide().chain([0]).collect();
        let mut pidl = std::ptr::null_mut();
        unsafe { SHParseDisplayName(PCWSTR(path.as_ptr()), None::<&IBindCtx>, &mut pidl, 0, None) }
            .map_err(shell_failure)?;
        let folder = FolderId(pidl);
        let extension: IShellExtInit =
            unsafe { CoCreateInstance(&CLSID_NewMenu, None::<&IUnknown>, CLSCTX_INPROC_SERVER) }
                .map_err(shell_failure)?;
        unsafe { extension.Initialize(Some(folder.0), None::<&IDataObject>, None) }
            .map_err(shell_failure)?;
        let handler: IContextMenu3 = extension.cast().map_err(shell_failure)?;
        let popup = Popup(unsafe { CreatePopupMenu() }.map_err(shell_failure)?);
        unsafe { handler.QueryContextMenu(popup.0, 0, FIRST_COMMAND, LAST_COMMAND, CMF_NORMAL) }
            .ok()
            .map_err(shell_failure)?;
        let submenu = unsafe { GetSubMenu(popup.0, 0) };
        if submenu.0.is_null() {
            return Err(AppError::Unavailable("Windows 未返回新建子菜单".into()));
        }
        // Explorer 在子菜单展开时通知处理程序填充本机模板。
        let mut message_result = LRESULT(0);
        unsafe {
            handler.HandleMenuMsg2(
                WM_INITMENUPOPUP,
                WPARAM(submenu.0 as usize),
                LPARAM(0),
                Some(&mut message_result),
            )
        }
        .map_err(shell_failure)?;
        let items = Self::items(submenu)?;
        Ok(Self {
            handler,
            _popup: popup,
            _folder: folder,
            items,
        })
    }

    fn items(menu: HMENU) -> AppResult<Vec<NewMenuItem>> {
        let count = unsafe { GetMenuItemCount(Some(menu)) };
        if !(0..=LAST_COMMAND as i32).contains(&count) {
            return Err(AppError::Unavailable(
                "无法读取 Windows 新建菜单项目".into(),
            ));
        }
        let mut items = Vec::new();
        for index in 0..count as u32 {
            let mut info = MENUITEMINFOW {
                cbSize: size_of::<MENUITEMINFOW>() as u32,
                fMask: MIIM_ID | MIIM_STATE | MIIM_FTYPE | MIIM_BITMAP,
                ..Default::default()
            };
            unsafe { GetMenuItemInfoW(menu, index, true, &mut info) }.map_err(shell_failure)?;
            if info.fType.0 & MFT_SEPARATOR.0 != 0 {
                items.push(NewMenuItem {
                    id: None,
                    label: String::new(),
                    disabled: true,
                    icon_data_url: None,
                });
                continue;
            }
            if !(FIRST_COMMAND..=LAST_COMMAND).contains(&info.wID) {
                continue;
            }
            let mut name = [0u16; 512];
            let length = unsafe { GetMenuStringW(menu, index, Some(&mut name), MF_BYPOSITION) };
            let length = (length.max(0) as usize).min(name.len());
            let label = display_label(&String::from_utf16_lossy(&name[..length]));
            if !label.is_empty() {
                items.push(NewMenuItem {
                    id: Some(info.wID),
                    label,
                    disabled: info.fState.0 & MFS_DISABLED.0 != 0,
                    icon_data_url: menu_icon_data_url(info.hbmpItem),
                });
            }
        }
        Ok(items)
    }

    fn invoke(&self, owner: isize, id: u32) -> AppResult<()> {
        if !self
            .items
            .iter()
            .any(|item| item.id == Some(id) && !item.disabled)
        {
            return Err(AppError::Validation("该 Windows 新建项目不可用".into()));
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

pub async fn prepare(
    window: String,
    owner: isize,
    parent: PathBuf,
    protected: Vec<PathBuf>,
) -> AppResult<NewMenuListing> {
    let session = uuid::Uuid::new_v4().to_string();
    let (selection_tx, selection_rx) = mpsc::sync_channel(1);
    let permit = {
        let mut pending = lock_pending();
        pending.remove(&window);
        let permit = WORKERS
            .try_acquire()
            .map_err(|_| AppError::Overloaded("Windows 新建菜单繁忙".into()))?;
        pending.insert(
            window.clone(),
            PendingMenu {
                session: session.clone(),
                selection: selection_tx,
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
        .name("fw-windows-new-menu".into())
        .spawn(move || {
            let _permit = permit;
            let _lease = lease;
            let opened = (|| {
                super::ensure_not_protected(&parent, &protected)?;
                super::validate_dir(&parent)?;
                let destination = parent.canonicalize()?;
                unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
                    .ok()
                    .map_err(shell_failure)?;
                let apartment = Apartment;
                let menu = ShellNewMenu::open(&parent)?;
                Ok((apartment, menu, destination))
            })();
            let (_apartment, menu, destination) = match opened {
                Ok(opened) => opened,
                Err(error) => {
                    let _ = ready_tx.send(Err(error));
                    return;
                }
            };
            if ready_tx.send(Ok(menu.items.clone())).is_err() {
                return;
            }
            if let Ok(choice) = selection_rx.recv_timeout(MENU_LIFETIME) {
                let result = (|| {
                    super::ensure_not_protected(&parent, &protected)?;
                    if parent.canonicalize()? != destination {
                        return Err(AppError::Conflict(
                            "目标目录已变更，请重新打开新建菜单".into(),
                        ));
                    }
                    menu.invoke(owner, choice.id)
                })();
                let _ = choice.result.send(result);
            }
            // Shell 接口和菜单需在 COM apartment 结束前释放。
            drop(menu);
        })?;
    match tokio::time::timeout(PREPARE_TIMEOUT, ready_rx).await {
        Ok(Ok(Ok(items))) => Ok(NewMenuListing { session, items }),
        Ok(Ok(Err(error))) => Err(error),
        _ => {
            dismiss(&window, &session);
            Err(AppError::Unavailable("读取 Windows 新建菜单超时".into()))
        }
    }
}

pub async fn activate(window: String, session: String, id: u32) -> AppResult<()> {
    let pending = {
        let mut menus = lock_pending();
        if !menus
            .get(&window)
            .is_some_and(|menu| menu.session == session)
        {
            return Err(AppError::Conflict(
                "Windows 新建菜单已关闭，请重新打开".into(),
            ));
        }
        menus.remove(&window).unwrap()
    };
    let (result, response) = oneshot::channel();
    pending
        .selection
        .try_send(Selection { id, result })
        .map_err(|_| AppError::Unavailable("Windows 新建菜单已失效".into()))?;
    response
        .await
        .map_err(|_| AppError::Unavailable("Windows 未返回创建结果".into()))?
}

#[cfg(test)]
mod tests {
    use super::{activate, display_label, lock_pending, PendingMenu};

    #[test]
    fn removes_windows_access_keys_and_keeps_literal_ampersands() {
        assert_eq!(display_label("文件夹(&F)"), "文件夹");
        assert_eq!(display_label("A && B\tCtrl+X"), "A & B");
        assert_eq!(display_label("压缩(zipped)文件夹"), "压缩(zipped)文件夹");
    }

    #[tokio::test]
    async fn menu_choice_belongs_to_one_window_and_can_only_be_sent_once() {
        let window = uuid::Uuid::new_v4().to_string();
        let session = "current".to_string();
        let (selection, request) = std::sync::mpsc::sync_channel(1);
        lock_pending().insert(
            window.clone(),
            PendingMenu {
                session: session.clone(),
                selection,
            },
        );
        assert!(activate("another-window".into(), session.clone(), 7)
            .await
            .is_err());
        assert!(activate(window.clone(), "expired".into(), 7).await.is_err());

        let worker = std::thread::spawn(move || {
            let request = request.recv().unwrap();
            assert_eq!(request.id, 7);
            request.result.send(Ok(())).unwrap();
        });
        activate(window.clone(), session.clone(), 7).await.unwrap();
        assert!(activate(window, session, 7).await.is_err());
        worker.join().unwrap();
    }
}
