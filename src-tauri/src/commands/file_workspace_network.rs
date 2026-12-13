//! 用户主动发起的网络驱动器操作；凭据只交由 Windows 原生映射对话框处理。
//! 断开由前端确认，并在执行前重新核对映射身份，绝不强制关闭打开的文件。

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkDriveOutcome {
    Completed,
    Cancelled,
}

/// 与前端 normalizeError 的结构化错误契约一致，不包含 UNC、用户名或凭据。
#[derive(Debug, Serialize)]
pub struct NetworkDriveError {
    code: &'static str,
    category: &'static str,
    severity: &'static str,
    retryable: bool,
    message: &'static str,
    detail: &'static str,
}

type NetworkResult = Result<NetworkDriveOutcome, NetworkDriveError>;

fn error(detail: &'static str, category: &'static str, message: &'static str) -> NetworkDriveError {
    NetworkDriveError {
        code: match category {
            "validation" => "VALIDATION_ERROR",
            "conflict" => "CONFLICT",
            "timeout" => "TIMEOUT",
            "permission" => "PERMISSION_DENIED",
            "unsupported" => "UNSUPPORTED",
            _ => "SERVICE_UNAVAILABLE",
        },
        category,
        severity: "warning",
        retryable: false,
        message,
        detail,
    }
}

fn drive_name(root: &str) -> Result<String, NetworkDriveError> {
    let bytes = root.as_bytes();
    if bytes.len() != 3
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || !matches!(bytes[2], b'\\' | b'/')
    {
        return Err(error(
            "FS_NETWORK_INVALID_DRIVE_ROOT",
            "validation",
            "只能断开已映射到本地盘符的网络驱动器。",
        ));
    }
    Ok(format!("{}:", (bytes[0] as char).to_ascii_uppercase()))
}

fn native_outcome(code: u32, disconnect: bool) -> NetworkResult {
    if code == 0 {
        return Ok(NetworkDriveOutcome::Completed);
    }
    // WNetConnectionDialog1 返回 DWORD(-1)，提供程序也可能返回 ERROR_CANCELLED。
    if matches!(code, u32::MAX | 1223) {
        return Ok(NetworkDriveOutcome::Cancelled);
    }
    let (stable_code, category, message) = match code {
        5 => (
            "FS_NETWORK_ACCESS_DENIED",
            "permission",
            "Windows 拒绝了该网络驱动器操作。",
        ),
        85 | 1202 => (
            "FS_NETWORK_DRIVE_IN_USE",
            "conflict",
            "该盘符已被使用，请选择其他盘符。",
        ),
        86 | 1326 => (
            "FS_NETWORK_AUTHENTICATION_FAILED",
            "permission",
            "网络身份验证失败，请在 Windows 对话框中检查凭据。",
        ),
        1219 => (
            "FS_NETWORK_CREDENTIAL_CONFLICT",
            "conflict",
            "当前 Windows 会话已使用其他凭据连接到该服务器。",
        ),
        170 => (
            "FS_NETWORK_PROVIDER_BUSY",
            "service",
            "Windows 网络提供程序正忙，请稍后重试。",
        ),
        2401 | 2404 => (
            "FS_NETWORK_DRIVE_BUSY",
            "conflict",
            "网络驱动器正在使用中；请关闭相关文件后重试。",
        ),
        1200 | 1201 | 2250 => (
            "FS_NETWORK_NOT_MAPPED",
            "conflict",
            "该盘符当前没有可确认的网络映射，请刷新磁盘。",
        ),
        53 | 67 | 1222 | 1231 => (
            "FS_NETWORK_UNAVAILABLE",
            "service",
            "网络或共享位置当前不可用。",
        ),
        _ if disconnect => (
            "FS_NETWORK_UNMAP_FAILED",
            "service",
            "Windows 未能断开该网络驱动器。",
        ),
        _ => (
            "FS_NETWORK_MAP_FAILED",
            "service",
            "Windows 未能打开或完成网络驱动器映射。",
        ),
    };
    Err(error(stable_code, category, message))
}

#[cfg(any(windows, test))]
fn verify_identity(root: &str, unc: &str, volume_id: &str) -> Result<(), NetworkDriveError> {
    let (current_id, kind) = crate::file_workspace::volume_catalog::remote_id(root, Some(unc));
    if kind != "remote_unc" || current_id != volume_id {
        return Err(error(
            "FS_NETWORK_IDENTITY_CHANGED",
            "conflict",
            "该盘符的网络映射已经变化，请刷新磁盘后重新确认。",
        ));
    }
    Ok(())
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows_sys::Win32::NetworkManagement::WNet::{
        WNetCancelConnection2W, WNetConnectionDialog1W, WNetGetConnectionW, CONNDLG_USE_MRU,
        CONNECTDLGSTRUCTW, CONNECT_UPDATE_PROFILE, NETRESOURCEW, RESOURCETYPE_DISK,
    };

    static RUNNING: AtomicBool = AtomicBool::new(false);

    /// 保留到原生调用真正退出；IPC 等待超时/取消不能释放额度并堆积不可取消的任务。
    pub(super) struct Operation;

    impl Operation {
        pub(super) fn acquire() -> Result<Self, NetworkDriveError> {
            RUNNING
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .map(|_| Self)
                .map_err(|_| {
                    error(
                        "FS_NETWORK_OPERATION_BUSY",
                        "conflict",
                        "已有网络驱动器操作进行中，请先完成或关闭系统对话框。",
                    )
                })
        }
    }

    impl Drop for Operation {
        fn drop(&mut self) {
            RUNNING.store(false, Ordering::Release);
        }
    }

    pub(super) fn map(owner: isize) -> NetworkResult {
        use windows::Win32::System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetWindowThreadProcessId, IsWindow, PeekMessageW, MSG, PM_NOREMOVE,
        };

        let owner = owner as windows_sys::Win32::Foundation::HWND;
        let mut process_id = 0;
        // 只允许调用本命令的 Tauri 窗口作为 owner，不借用其他应用的前台窗口。
        if unsafe { IsWindow(owner) } == 0
            || unsafe { GetWindowThreadProcessId(owner, &mut process_id) } == 0
            || process_id != std::process::id()
        {
            return Err(error(
                "FS_NETWORK_OWNER_UNAVAILABLE",
                "service",
                "发起操作的窗口已关闭，请重新打开文件工作区。",
            ));
        }
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if initialized.is_err() {
            return Err(error(
                "FS_NETWORK_DIALOG_UNAVAILABLE",
                "service",
                "无法初始化 Windows 网络映射对话框。",
            ));
        }
        struct ComGuard;
        impl Drop for ComGuard {
            fn drop(&mut self) {
                unsafe { CoUninitialize() };
            }
        }
        let _com = ComGuard;
        // 建立 STA 消息队列；WNet 的系统模态循环负责对话框存活期间的消息处理。
        let mut message = MSG::default();
        unsafe { PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_NOREMOVE) };
        let mut resource = NETRESOURCEW {
            dwType: RESOURCETYPE_DISK,
            ..Default::default()
        };
        let mut dialog = CONNECTDLGSTRUCTW {
            cbStructure: std::mem::size_of::<CONNECTDLGSTRUCTW>() as u32,
            hwndOwner: owner,
            lpConnRes: &mut resource,
            dwFlags: CONNDLG_USE_MRU,
            ..Default::default()
        };
        // 无用户名/密码 IPC 参数：盘符、共享路径、凭据及持久化选项都由系统收集。
        native_outcome(unsafe { WNetConnectionDialog1W(&mut dialog) }, false)
    }

    pub(super) fn disconnect(root: &str, volume_id: &str) -> NetworkResult {
        let name = drive_name(root)?;
        let name: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        // WNetGetConnection 只查询本地盘符映射，不通过 exists/canonicalize 访问共享。
        let mut target = vec![0u16; 32768];
        let mut capacity = target.len() as u32;
        let code = unsafe { WNetGetConnectionW(name.as_ptr(), target.as_mut_ptr(), &mut capacity) };
        if code != 0 {
            return native_outcome(code, true);
        }
        let end = target
            .iter()
            .position(|value| *value == 0)
            .unwrap_or(target.len());
        let unc = String::from_utf16(&target[..end]).map_err(|_| {
            error(
                "FS_NETWORK_IDENTITY_CHANGED",
                "conflict",
                "无法确认当前网络映射，请刷新磁盘后重试。",
            )
        })?;
        verify_identity(root, &unc, volume_id)?;
        // 使用本地盘符，不以 UNC 断开所有连接；force=false 不允许关闭打开的文件。
        native_outcome(
            unsafe { WNetCancelConnection2W(name.as_ptr(), CONNECT_UPDATE_PROFILE, 0) },
            true,
        )
    }
}

/// 独立、一次性 STA 线程承载系统模态对话框；不阻塞 IPC 或 WebView 主线程。
#[tauri::command]
pub async fn fs_map_network_drive(window: tauri::Window) -> NetworkResult {
    #[cfg(windows)]
    {
        let owner = window
            .hwnd()
            .map_err(|_| {
                error(
                    "FS_NETWORK_OWNER_UNAVAILABLE",
                    "service",
                    "无法获取发起操作的窗口。",
                )
            })?
            .0 as isize;
        let operation = native::Operation::acquire()?;
        let (sender, receiver) = tokio::sync::oneshot::channel();
        std::thread::Builder::new()
            .name("fw-network-dialog-sta".into())
            .spawn(move || {
                let _operation = operation;
                let _ = sender.send(native::map(owner));
            })
            .map_err(|_| {
                error(
                    "FS_NETWORK_DIALOG_UNAVAILABLE",
                    "service",
                    "无法启动 Windows 网络映射对话框。",
                )
            })?;
        // 用户交互没有固定截止时间；额度一直保留到对话框关闭，不提前伪报取消。
        receiver.await.map_err(|_| {
            error(
                "FS_NETWORK_DIALOG_UNAVAILABLE",
                "service",
                "Windows 网络映射对话框未能正常结束。",
            )
        })?
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err(error(
            "FS_NETWORK_UNSUPPORTED",
            "unsupported",
            "此操作仅支持 Windows。",
        ))
    }
}

/// 调用方先确认 root + volumeId；后端临执行前重新核对，拒绝盘符重绑。
#[tauri::command]
pub async fn fs_disconnect_network_drive(root: String, volume_id: String) -> NetworkResult {
    drive_name(&root)?;
    if !volume_id.starts_with("remote:unc:") || volume_id.len() > 128 * 1024 {
        return Err(error(
            "FS_NETWORK_IDENTITY_REQUIRED",
            "validation",
            "请刷新磁盘并选择身份明确的网络驱动器。",
        ));
    }
    #[cfg(windows)]
    {
        let operation = native::Operation::acquire()?;
        let task = tauri::async_runtime::spawn_blocking(move || {
            let _operation = operation;
            native::disconnect(&root, &volume_id)
        });
        match tokio::time::timeout(std::time::Duration::from_secs(10), task).await {
            Ok(result) => result.map_err(|_| {
                error(
                    "FS_NETWORK_UNMAP_FAILED",
                    "service",
                    "网络驱动器断开任务未能正常结束。",
                )
            })?,
            Err(_) => Err(error(
                "FS_NETWORK_OPERATION_PENDING",
                "timeout",
                "网络提供程序仍在处理断开请求，请稍后刷新磁盘查看结果。",
            )),
        }
    }
    #[cfg(not(windows))]
    Err(error(
        "FS_NETWORK_UNSUPPORTED",
        "unsupported",
        "此操作仅支持 Windows。",
    ))
}

#[cfg(test)]
#[path = "file_workspace_network_tests.rs"]
mod tests;
