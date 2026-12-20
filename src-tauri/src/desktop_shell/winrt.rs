//! WinRT 线程公寓初始化助手。
//!
//! WinRT API 在未初始化 COM 的线程上会返回 `CO_E_NOTINITIALIZED`（0x800401F0）；
//! Tauri 的 `spawn_blocking` 工作线程默认没有公寓。这里按线程惰性初始化一次
//! MTA（若线程已在 STA 中则忽略 `RPC_E_CHANGED_MODE`，沿用现有公寓）。

#[cfg(windows)]
pub fn ensure_com() {
    use std::cell::Cell;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    thread_local! {
        static INITIALIZED: Cell<bool> = const { Cell::new(false) };
    }
    let already = INITIALIZED.with(|flag| flag.replace(true));
    if !already {
        // 返回 S_OK / S_FALSE / RPC_E_CHANGED_MODE 均可继续使用当前公寓；
        // 不调用 CoUninitialize（线程结束时系统回收，避免与 Tauri 主线程 STA 冲突）。
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }
}

#[cfg(not(windows))]
pub fn ensure_com() {}