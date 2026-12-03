//! Windows OLE 拖入接收桥：**接替** wry 那个只认 `CF_HDROP` 的 `IDropTarget`。
//!
//! 为什么必须接管而不是叠加：OLE 的 `DoDragDrop` 对每个窗口只认一个已注册的
//! drop target（`RegisterDragDrop` 后注册者生效），且目标在拖拽会话开始时
//! 就定下来了，中途无法旁路。wry 在窗口**及全部子窗口**上注册了它的处理器
//! （只读 `CF_HDROP`，非文件来源直接 `DROPEFFECT_NONE`），因此想拿到
//! `text/html`、图片字节、虚拟文件流，只能接管。
//!
//! 生命周期与线程模型（本模块最容易出错的地方）：
//! - 安装在主线程（tao 已 `OleInitialize`），WebView 创建完成后；
//!   OLE 每个窗口只允许一个 drop target，接管必须先 `RevokeDragDrop` 再
//!   `RegisterDragDrop`，因此**注册失败的窗口无法自动恢复 wry 的处理器**：
//!   这是平台限制（OLE 没有取回旧处理器的 API），不是 fail-safe。实现会重试一次、
//!   如实计数、写 `DRAG_NATIVE_BRIDGE_PARTIAL`/`DRAG_NATIVE_BRIDGE_FAILED` 诊断，
//!   并保留撤销失败的接口对象不释放；
//! - `IDropTarget` 回调由 COM 编组到 STA（主线程），回调里只做**廉价操作**：
//!   枚举格式 + 有界读 HGLOBAL（文本/HTML/URL/PNG/DIB 头）；
//! - `GetData` 必须在 `Drop` 返回前完成（OLE 契约：数据对象只在拖放调用内有效）。
//!   因此虚拟文件的 `IStream` 在 `Drop` 内 `GetData` 取出后立即注册进全局
//!   接口表（GIT）换一个 cookie，再把 cookie 交给后台 MTA 线程读取；
//!   主线程不读流，大附件不会卡住 UI；
//! - 每个 `STGMEDIUM` 成对 `ReleaseStgMedium`；GIT cookie 用完立刻
//!   `RevokeInterfaceFromGlobal`，不留悬空接口。

pub(crate) use std::cell::RefCell;
pub(crate) use std::path::{Path, PathBuf};
pub(crate) use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
pub(crate) use std::sync::mpsc::Sender;
pub(crate) use std::sync::{Arc, LazyLock, Mutex};
pub(crate) use std::time::Instant;

pub(crate) use serde::Serialize;
pub(crate) use tauri::{AppHandle, Emitter, EventTarget};
pub(crate) use windows::core::{implement, Interface, Ref, BOOL, GUID, PCWSTR};
pub(crate) use windows::Win32::Foundation::{
    DV_E_FORMATETC, DV_E_LINDEX, HWND, LPARAM, POINT, POINTL,
};
pub(crate) use windows::Win32::Graphics::Gdi::ScreenToClient;
pub(crate) use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IDataObject, IGlobalInterfaceTable, IStream,
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, DATADIR_GET, DVASPECT_CONTENT, FORMATETC,
    TYMED_HGLOBAL, TYMED_ISTREAM,
};
pub(crate) use windows::Win32::System::DataExchange::{
    GetClipboardFormatNameW, RegisterClipboardFormatW,
};
pub(crate) use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
pub(crate) use windows::Win32::System::Ole::{
    IDropTarget, IDropTarget_Impl, RegisterDragDrop, ReleaseStgMedium, RevokeDragDrop, CF_HDROP,
    DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_NONE,
};
pub(crate) use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
pub(crate) use windows::Win32::UI::Shell::DROPFILES;
pub(crate) use windows::Win32::UI::WindowsAndMessaging::EnumChildWindows;

pub(crate) use crate::clipboard::image::{
    decode_png_rgba, dib_to_rgba, encode_png, within_image_limits,
};
pub(crate) use crate::dragdrop::classify::{classify, Classification, DragFacts, ImageSource};
pub(crate) use crate::dragdrop::codes;
pub(crate) use crate::dragdrop::names::sanitize_file_name;
pub(crate) use crate::dragdrop::payload::{DragPayloadView, DragProbe, PayloadFailure};
pub(crate) use crate::dragdrop::stage;
pub(crate) use crate::dragdrop::virtual_files::{
    parse_file_group_descriptor_w, DescError, FILEDESCRIPTORW_LEN,
};
pub(crate) use crate::dragdrop::{
    DragDropState, StagedItem, StagedKind, EVENT_ACCEPTED, EVENT_PAYLOAD, EVENT_PROBE,
    MAX_HTML_BYTES, MAX_IMAGE_BYTES, MAX_ITEMS, MAX_LOCAL_PATHS, MAX_MEMORY_CONTENT_BYTES,
    MAX_MEMORY_TOTAL_BYTES, MAX_TEXT_BYTES, MAX_VIRTUAL_FILE_BYTES, MAX_VIRTUAL_TOTAL_BYTES,
    OVER_THROTTLE,
};

/// 本地路径按 `MAX_LOCAL_PATHS` 截断，返回（保留项, 被丢弃数量）。
/// 纯函数：真机 OLE 时序不可单测，但「拖 100 个只处理 32 个」这类数量错误必须能被低价单测钉住。
pub(crate) fn cap_local_paths(paths: &[String]) -> (Vec<StagedItem>, usize) {
    let kept = paths.len().min(MAX_LOCAL_PATHS);
    let items = paths
        .iter()
        .take(kept)
        .cloned()
        .map(|path| StagedItem::LocalPath { path })
        .collect();
    (items, paths.len() - kept)
}

// ── 全局状态 ───────────────────────────────────────────────
/// 登记成功注册的窗口数（>0 表示原生桥生效）。
static INSTALLED: AtomicUsize = AtomicUsize::new(0);
/// 注册失败的窗口数（顶层与子窗口合计）。
///
/// 单独计数而不并入 `INSTALLED`：顶层成功、WebView 子窗口失败时桥仍然
/// `active`，但鼠标下命中的窗口可能仍由 wry 的路径处理器接管——必须让
/// 状态与诊断如实暴露「部分接管」。
static FAILED: AtomicUsize = AtomicUsize::new(0);

// 已注册的 `IDropTarget` 必须活到卸载/进程退出：COM 只持有裸接口指针。
// 用 thread_local 而不是 static：安装/卸载只发生在主线程，也避免把
// 非 Send 的 COM 指针放进全局表。
//
// 句柄与接口成对保存：撤销成功才释放接口；撤销失败（窗口已销毁/句柄异常）
// 时保留对象，绝不制造悬空指针。
thread_local! {
    static TARGETS: RefCell<Vec<(HWND, IDropTarget)>> = const { RefCell::new(Vec::new()) };
}

mod install;
mod read;
mod target;
mod worker;

pub(crate) use install::{
    bridge, collect_targets, install_slots, point_of, uninstall_registered, Bridge, Session,
    TargetSlot, BRIDGE, SESSION,
};
pub use install::{
    bridge_active, failed_windows, install, installed_windows, uninstall, InstallReport,
};
pub(crate) use read::*;
pub(crate) use target::*;
pub use worker::report_install_failure;
pub(crate) use worker::{
    enqueue, read_stream_to_file, report_install_partial, run_job, stage_pending, Pending,
    WorkerJob, WORKER,
};

#[cfg(test)]
mod tests;
