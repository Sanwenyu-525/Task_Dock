//! 文件工作区命令层：目录浏览、文件操作、缩略图。
//!
//! 与核心层的分工：命令层只做参数解析、受保护目录解析（应用数据目录）与
//! 打开/定位（opener / explorer），文件语义全部在 `file_workspace::` 核心。

use std::path::PathBuf;

use base64::Engine as _;
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::file_workspace::{self as fw, FsOpReport};

/// 受保护目录：应用数据目录（隔离实例时为 TASK_DOCK_DATA_DIR）。
/// 文件工作区绝不读写自身数据目录（暂存架托管清理等内部语义不在此展开）。
pub(crate) fn protected_dirs(app: &AppHandle) -> Vec<PathBuf> {
    std::env::var_os("TASK_DOCK_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| app.path().app_data_dir().ok())
        .into_iter()
        .collect()
}

#[tauri::command]
pub async fn fs_list_dir(
    app: AppHandle,
    path: String,
    show_hidden: bool,
    offset: Option<usize>,
) -> AppResult<fw::DirListing> {
    let path = fw::validate_abs_path(&path)?;
    // 只读命令同样要过受保护目录边界：目录列举会暴露应用数据目录里的
    // 数据库文件名、备份与 TLS 私钥目录结构，不能因为「不写文件」就放开。
    fw::ensure_not_protected(&path, &protected_dirs(&app))?;
    let offset = offset.unwrap_or(0).min(fw::MAX_LIST_OFFSET);
    // 目录 IO 可能落在慢速/网络盘上：放到阻塞线程，避免占住 IPC 线程。
    let started = std::time::Instant::now();
    let result =
        tauri::async_runtime::spawn_blocking(move || fw::list_dir(&path, show_hidden, offset))
            .await
            .map_err(|e| AppError::Agent(format!("列目录任务失败: {e}")));
    match result {
        Ok(Ok(listing)) => {
            crate::diagnostics::metrics::record_duration_async("file", "list_dir", started);
            Ok(listing)
        }
        Ok(Err(e)) | Err(e) => {
            // 失败路径同样记一次耗时，失败率分母（调用次数）才完整（§26.3）。
            crate::diagnostics::metrics::record_duration_async("file", "list_dir", started);
            crate::diagnostics::metrics::record_failure("file", "list_dir", &e);
            Err(e)
        }
    }
}

#[tauri::command]
pub async fn fs_dir_signature(app: AppHandle, path: String) -> AppResult<fw::DirSignature> {
    let path = fw::validate_abs_path(&path)?;
    fw::ensure_not_protected(&path, &protected_dirs(&app))?;
    // 轮询入口顺带续约目录监听：可见分栏每 4s 一次，隐藏/关闭后 90s 内自行释放。
    // 监听只负责「有变化就广播」，签名本身仍是轮询兜底（网络盘/API 失败时照常工作）。
    fw::watch::touch(&app, &path);
    tauri::async_runtime::spawn_blocking(move || fw::dir_signature(&path))
        .await
        .map_err(|e| AppError::Agent(format!("目录签名任务失败: {e}")))
}

#[tauri::command]
pub async fn fs_places() -> AppResult<Vec<fw::Place>> {
    fw::places().await
}

/// Windows Known Folders 列表；不可用项也返回，由前端决定是否展示与原因。
#[tauri::command]
pub async fn fs_known_folders_list() -> AppResult<Vec<fw::known_folders::KnownFolder>> {
    Ok(fw::known_folders::list().await)
}

/// 统一只读卷目录；`force=false` 命中短缓存，避免 UI 每次渲染都枚举。
#[tauri::command]
pub async fn fs_volume_catalog_get(
    force: Option<bool>,
) -> AppResult<fw::volume_catalog::VolumeCatalogResult> {
    fw::volume_catalog::catalog(force.unwrap_or(false))
        .await
        .map_err(AppError::Agent)
}

/// 强制刷新卷目录；与 `fs_volume_catalog_get(force=true)` 语义一致。
#[tauri::command]
pub async fn fs_volume_catalog_refresh(
    after_drive_change: Option<bool>,
) -> AppResult<fw::volume_catalog::VolumeCatalogResult> {
    if after_drive_change.unwrap_or(false) {
        return fw::volume_catalog::catalog_after_drive_change()
            .await
            .map_err(AppError::Agent);
    }
    fs_volume_catalog_get(Some(true)).await
}

/// 真实卷键（Volume GUID / 卷挂载根）；用于前端判断同卷默认移动、跨卷默认复制。
#[tauri::command]
pub fn fs_volume_keys(paths: Vec<String>) -> AppResult<Vec<Option<String>>> {
    if paths.len() > fw::MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单批最多 {} 项",
            fw::MAX_OP_PATHS
        )));
    }
    Ok(fw::volume::volume_keys(&paths))
}

#[tauri::command]
pub fn fs_create_dir(app: AppHandle, parent: String, name: String) -> AppResult<String> {
    let parent = fw::validate_abs_path(&parent)?;
    fw::ensure_not_protected(&parent, &protected_dirs(&app))?;
    let target = fw::create_dir(&parent, &name)?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn fs_create_file(app: AppHandle, parent: String, name: String) -> AppResult<String> {
    let parent = fw::validate_abs_path(&parent)?;
    fw::ensure_not_protected(&parent, &protected_dirs(&app))?;
    let target = fw::create_file(&parent, &name)?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn fs_windows_new_menu_list(
    app: AppHandle,
    window: tauri::Window,
    parent: String,
) -> AppResult<fw::windows_new_menu::NewMenuListing> {
    let parent = fw::validate_abs_path(&parent)?;
    let owner = window.hwnd()?.0 as isize;
    fw::windows_new_menu::prepare(
        window.label().to_owned(),
        owner,
        parent,
        protected_dirs(&app),
    )
    .await
}

#[tauri::command]
pub async fn fs_windows_new_menu_create(window: tauri::Window, session: String, id: u32) -> AppResult<()> {
    fw::windows_new_menu::activate(window.label().to_owned(), session, id).await
}

#[tauri::command]
pub fn fs_windows_new_menu_dismiss(window: tauri::Window, session: String) {
    fw::windows_new_menu::dismiss(window.label(), &session);
}

#[tauri::command]
pub fn fs_rename(app: AppHandle, path: String, new_name: String) -> AppResult<String> {
    let path = fw::validate_abs_path(&path)?;
    fw::ensure_not_protected(&path, &protected_dirs(&app))?;
    let target = fw::rename(&path, &new_name)?;
    Ok(target.to_string_lossy().into_owned())
}

/// 阻塞文件操作统一放阻塞线程（复制大目录不卡 async runtime）。
/// 宏必须定义在使用点之前；受保护目录在进入阻塞线程前解析一次。
macro_rules! fs_blocking {
    ($app:expr, $paths:expr, $body:expr) => {{
        let protected = protected_dirs(&$app);
        let paths = $paths;
        tauri::async_runtime::spawn_blocking(move || $body(paths, &protected))
            .await
            .map_err(|e| AppError::Agent(format!("文件操作任务失败: {e}")))?
    }};
}

/// 批量重命名（阻塞线程执行；逐项结果 + 真实部分失败，不静默覆盖）。
#[tauri::command]
pub async fn fs_batch_rename(
    app: AppHandle,
    items: Vec<fw::BatchRenameItem>,
    operation_id: Option<String>,
) -> AppResult<FsOpReport> {
    let started = std::time::Instant::now();
    let report = fs_blocking!(
        app,
        items,
        |items: Vec<fw::BatchRenameItem>, protected: &Vec<PathBuf>| {
            fw::batch_rename(&items, protected, operation_id.clone())
        }
    );
    emit_op_diagnostics(
        &report,
        "workspace_batch_rename",
        "rename",
        started.elapsed(),
    );
    Ok(report)
}

/// Explicit CF_HDROP export only; never mutates the internal file clipboard.
///
/// 单任务执行槽 + 调用方截止时间：超时只返回 `Timeout`，原生任务继续持槽，
/// 后续请求得到 `Busy`，不会启动第二个重复任务。
#[tauri::command]
pub async fn fs_copy_paths_to_system_clipboard(
    app: AppHandle,
    paths: Vec<String>,
) -> AppResult<fw::clipboard_export::ClipboardExport> {
    use std::sync::{Arc, OnceLock};
    use crate::clipboard::{platform, ClipboardRuntime};
    use fw::clipboard_export::{dispatch, ClipboardExport, ExportSlot, EXPORT_DEADLINE};

    static SLOT: OnceLock<Arc<ExportSlot>> = OnceLock::new();

    if !platform::supports_file_export() {
        return Ok(ClipboardExport::Unsupported);
    }
    let slot = Arc::clone(SLOT.get_or_init(|| Arc::new(ExportSlot::default())));
    let Some(runtime) = app.try_state::<Arc<ClipboardRuntime>>() else {
        return Ok(ClipboardExport::WriteFailed);
    };
    let runtime = Arc::clone(&runtime);
    let protected = protected_dirs(&app);
    let before = platform::current_sequence();
    tauri::async_runtime::spawn_blocking(move || {
        dispatch(&slot, EXPORT_DEADLINE, move || {
            fw::clipboard_export::export_paths(&paths, &protected, |payload| {
                platform::write_guarded_notifying(
                    payload,
                    platform::WriteGuard::Sequence(before),
                    &runtime.self_write,
                )
            })
        })
    })
    .await
    .map_err(|_| AppError::Unavailable("文件剪贴板导出任务失败".into()))
}

/// 只读 SHA-256（用户显式触发文件夹对比时调用；不打开目录即扫描）。
#[tauri::command]
pub async fn fs_hash_files(app: AppHandle, paths: Vec<String>) -> AppResult<Vec<fw::FsHashEntry>> {
    if paths.len() > fw::MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单批最多 {} 项",
            fw::MAX_OP_PATHS
        )));
    }
    let result = fs_blocking!(
        app,
        paths,
        |paths: Vec<String>, protected: &Vec<PathBuf>| { fw::hash_files(&paths, protected) }
    );
    Ok(result)
}

#[tauri::command]
pub async fn fs_copy_paths(
    app: AppHandle,
    paths: Vec<String>,
    target_dir: String,
    conflict: String,
    operation_id: Option<String>,
) -> AppResult<FsOpReport> {
    let target = fw::validate_abs_path(&target_dir)?;
    let conflict = fw::parse_conflict(&conflict)?;
    let started = std::time::Instant::now();
    let report = fs_blocking!(
        app,
        paths,
        |paths: Vec<String>, protected: &Vec<PathBuf>| {
            fw::copy_paths(&paths, &target, conflict, operation_id.clone(), protected)
        }
    )?;
    emit_op_diagnostics(&report, "workspace_copy", "copy", started.elapsed());
    Ok(report)
}

#[tauri::command]
pub async fn fs_move_paths(
    app: AppHandle,
    paths: Vec<String>,
    target_dir: String,
    conflict: String,
    operation_id: Option<String>,
) -> AppResult<FsOpReport> {
    let target = fw::validate_abs_path(&target_dir)?;
    let conflict = fw::parse_conflict(&conflict)?;
    let started = std::time::Instant::now();
    let report = fs_blocking!(
        app,
        paths,
        |paths: Vec<String>, protected: &Vec<PathBuf>| {
            fw::move_paths(&paths, &target, conflict, operation_id.clone(), protected)
        }
    )?;
    emit_op_diagnostics(&report, "workspace_move", "move", started.elapsed());
    Ok(report)
}

#[tauri::command]
pub async fn fs_delete_paths(
    app: AppHandle,
    paths: Vec<String>,
    permanent: bool,
    operation_id: Option<String>,
) -> AppResult<FsOpReport> {
    let started = std::time::Instant::now();
    let report = fs_blocking!(
        app,
        paths,
        |paths: Vec<String>, protected: &Vec<PathBuf>| {
            fw::delete_paths(&paths, permanent, operation_id.clone(), protected)
        }
    )?;
    emit_op_diagnostics(
        &report,
        "workspace_delete",
        if permanent { "permanent" } else { "recycle" },
        started.elapsed(),
    );
    Ok(report)
}

/// 业务层权威结果写入诊断：成功也记一条 INFO（部分失败必须在诊断中心可见，
/// 不能只靠 Toast —— `Ok(report)` 对 IPC 是成功，对业务可能是部分失败）。
///
/// 计时从进入本命令算起（含阻塞线程排队），只用于定位「慢在哪一步」。
fn emit_op_diagnostics(
    report: &FsOpReport,
    action: &str,
    mode: &str,
    elapsed: std::time::Duration,
) {
    let duration_ms = elapsed.as_millis().min(u128::from(u64::MAX)) as u64;
    for event in fw::op_diagnostic_events(report, action, mode, duration_ms) {
        crate::diagnostics::emit(event);
    }
}

/// 目录可用性只读探测（地址栏提交事务 / 目录选择器共用）。
///
/// 只做格式校验 + `metadata` + `read_dir` 打开检查；不枚举、不写、不改导航。
/// `fs_stat` 会把「权限拒绝 / 网络不可达」折叠成 `exists:false`，无法分类，
/// 因此这里单独返回稳定状态码。阻塞线程执行，慢速 UNC 不占 IPC 线程。
#[tauri::command]
pub async fn fs_probe_directory(path: String) -> AppResult<fw::DirProbe> {
    tauri::async_runtime::spawn_blocking(move || fw::probe_directory(&path))
        .await
        .map_err(|error| AppError::Unavailable(format!("目录探测任务失败:{error}")))
}

#[tauri::command]
pub async fn fs_stat(app: AppHandle, paths: Vec<String>, include_transfer_identity: Option<bool>) -> AppResult<Vec<fw::FsStat>> {    if paths.len() > fw::MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单批最多 {} 项",
            fw::MAX_OP_PATHS
        )));
    }
    let protected = protected_dirs(&app);
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Vec<fw::FsStat>> {
        let mut out = Vec::with_capacity(paths.len());
        for raw in paths {
            let path = fw::validate_abs_path(&raw)?;
            fw::ensure_not_protected(&path, &protected)?;
            let mut stat = fw::stat_path(&path.to_string_lossy());
            if include_transfer_identity.unwrap_or(false) {
                stat.transfer_decision_version = Some(1);
                if stat.kind == "file" {
                    stat.transfer_identity = fw::transfer_identity(&path);
                }
            }
            out.push(stat);
        }
        Ok(out)
    })
    .await
    .map_err(|e| AppError::Agent(format!("读取属性任务失败: {e}")))?
}

/// The Shell's actual failure is authoritative. A shortcut can have a PIDL or
/// other non-file target, so do not try to resolve/guess targets here.
fn open_path_error(target: &std::path::Path, error: impl std::fmt::Display) -> AppError {
    let detail = format!("打开失败: {error}");
    if target.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("lnk")) && target.is_file() {
        AppError::Validation(format!(
            "Windows 未能打开该快捷方式，请检查启动目标，必要时重新创建快捷方式。{detail}"
        ))
    } else {
        AppError::Validation(detail)
    }
}

/// 用系统默认程序打开文件/目录（opener 插件；路径先过本地路径校验）。
#[tauri::command]
pub fn fs_open(app: AppHandle, path: String) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let target = crate::navigation::validate_local_path(&path)?;
    fw::ensure_not_protected(&target, &protected_dirs(&app))?;
    app.opener()
        .open_path(target.to_string_lossy(), None::<&str>)
        .map_err(|e| open_path_error(&target, e))
}

/// 在资源管理器中定位（explorer /select）；目录直接打开目录本身。
#[tauri::command]
pub fn fs_reveal(app: AppHandle, path: String) -> AppResult<()> {
    use std::os::windows::process::CommandExt;
    let target = crate::navigation::validate_local_path(&path)?;
    fw::ensure_not_protected(&target, &protected_dirs(&app))?;
    if target.is_dir() {
        std::process::Command::new("explorer.exe")
            .arg(target.as_os_str())
            .spawn()
            .map_err(|e| AppError::Validation(format!("打开资源管理器失败: {e}")))?;
        return Ok(());
    }
    std::process::Command::new("explorer.exe")
        .raw_arg(format!("/select,\"{}\"", target.to_string_lossy()))
        .spawn()
        .map_err(|e| AppError::Validation(format!("定位失败: {e}")))?;
    Ok(())
}

/// 只读预演复制/移动：统计条目/字节、同名冲突、无权限源与重复源。
/// 不执行任何文件写入；目标与源都必须通过绝对路径与保护目录校验。
#[tauri::command]
pub async fn fs_preview_operation(
    app: AppHandle,
    paths: Vec<String>,
    target_dir: String,
    effect: String,
) -> AppResult<fw::OperationPreview> {
    let protected = protected_dirs(&app);
    let target = fw::validate_abs_path(&target_dir)?;
    fw::ensure_not_protected(&target, &protected)?;
    for raw in &paths {
        let source = fw::validate_abs_path(raw)?;
        fw::ensure_not_protected(&source, &protected)?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        fw::preview_transfer(&paths, &target.to_string_lossy(), &effect)
    })
    .await
    .map_err(|e| AppError::Agent(format!("操作预演任务失败: {e}")))?
}

/// Windows 属性页不能用 `ShellExecuteW` 的 `properties` 动词（系统对普通文件返回 31
/// SE_ERR_NOASSOC）；必须走 `SHObjectProperties`。该 API 要求 STA 且宿主线程可泵消息，
/// Tauri 异步命令线程不满足，因此用常驻专用 STA 线程统一执行（动态加载 shell32，
/// 不为此入口新增 Cargo 特性）。
/// 「打开方式」走官方 `SHOpenWithDialog`，同样要求 STA/消息队列；它自建模态循环并
/// 阻塞到对话框关闭，因此必须在主线程调用，不能占用属性页的常驻 STA 线程。
#[allow(non_snake_case)]
mod sta_shell {
    use std::os::windows::ffi::OsStrExt;
    use std::sync::mpsc;
    use std::sync::OnceLock;

    #[repr(C)]
    struct Msg {
        hwnd: isize,
        message: u32,
        wparam: usize,
        lparam: isize,
        time: u32,
        point: (i32, i32),
    }

    #[repr(C)]
    struct OpenAsInfo {
        pcsz_file: *const u16,
        pcsz_class: *const u16,
        oaif_in_flags: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryA(name: *const u8) -> isize;
        fn GetProcAddress(module: isize, name: *const u8) -> isize;
    }
    #[link(name = "user32")]
    extern "system" {
        fn PeekMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32, remove: u32) -> i32;
        fn TranslateMessage(msg: *const Msg) -> i32;
        fn DispatchMessageW(msg: *const Msg) -> isize;
        fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
        fn SetForegroundWindow(hwnd: isize) -> i32;
        fn GetForegroundWindow() -> isize;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    }

    /// 当前进程是否拥有前台窗口；拥有时直接拿它当 Shell 对话框的 owner。
    /// 工作台窗口常会抢回前台，固定使用命令注入的主窗口反而会失去前台资格。
    pub fn foreground_window_of_current_process() -> Option<isize> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd == 0 {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            (pid == std::process::id()).then_some(hwnd)
        }
    }

    /// 把发起窗口还原并置前；`SHOpenWithDialog` 需要调用方具备前台资格才会
    /// 激活真实选择器，否则 Shell 只会在屏幕外创建一个 dummy 宿主。
    pub fn show_and_focus_window(hwnd: isize) {
        if hwnd == 0 {
            return;
        }
        unsafe {
            ShowWindow(hwnd, 9); // SW_RESTORE
            SetForegroundWindow(hwnd);
        }
    }

    enum ShellAction {
        Properties { target: String },
    }

    struct StaJob {
        action: ShellAction,
        reply: mpsc::Sender<i32>,
    }

    const PM_REMOVE: u32 = 0x1;
    const SHOP_FILEPATH: u32 = 0x2;
    const OAIF_ALLOW_REGISTRATION: u32 = 0x1;
    const OAIF_EXEC: u32 = 0x4;

    type OleInitializeFn = unsafe extern "system" fn(*mut std::ffi::c_void) -> i32;
    type ShObjectPropertiesFn =
        unsafe extern "system" fn(isize, u32, *const u16, *const u16) -> i32;
    type ShOpenWithDialogFn = unsafe extern "system" fn(isize, *const OpenAsInfo) -> i32;

    /// 惰性启动常驻 STA 线程：初始化 COM STA 后循环消费任务并泵消息。
    fn sta_channel() -> &'static mpsc::Sender<StaJob> {
        static CHANNEL: OnceLock<mpsc::Sender<StaJob>> = OnceLock::new();
        CHANNEL.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<StaJob>();
            std::thread::Builder::new()
                .name("fw-shell-execute-sta".into())
                .spawn(move || unsafe {
                    let ole32 = LoadLibraryA(b"ole32.dll\0".as_ptr());
                    let ole_init: Option<OleInitializeFn> = if ole32 != 0 {
                        std::mem::transmute(GetProcAddress(ole32, b"OleInitialize\0".as_ptr()))
                    } else {
                        None
                    };
                    if let Some(init) = ole_init {
                        init(std::ptr::null_mut());
                    }
                    // 先创建线程消息队列：Shell 激活在无队列线程上会启动进程但不显示窗口。
                    let mut first = Msg {
                        hwnd: 0,
                        message: 0,
                        wparam: 0,
                        lparam: 0,
                        time: 0,
                        point: (0, 0),
                    };
                    let _ = PeekMessageW(&mut first, 0, 0, 0, 0);
                    loop {
                        match rx.recv_timeout(std::time::Duration::from_millis(10)) {
                            Ok(job) => {
                                let code = run_shell_action(&job.action);
                                let _ = job.reply.send(code);
                            }
                            Err(mpsc::RecvTimeoutError::Timeout) => {}
                            Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        }
                        // 常驻泵消息：属性页由本线程承载，空闲时也必须持续处理
                        // WM_PAINT/WM_CLOSE，不能停在阻塞 recv 上让窗口被抽掉。
                        let mut msg = Msg {
                            hwnd: 0,
                            message: 0,
                            wparam: 0,
                            lparam: 0,
                            time: 0,
                            point: (0, 0),
                        };
                        while PeekMessageW(&mut msg, 0, 0, 0, PM_REMOVE) != 0 {
                            TranslateMessage(&msg);
                            DispatchMessageW(&msg);
                        }
                    }
                })
                .expect("启动 Shell STA 线程失败");
            tx
        })
    }

    fn target_wide(target: &std::path::Path) -> Vec<u16> {
        target
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    unsafe fn run_shell_action(action: &ShellAction) -> i32 {
        let shell32 = LoadLibraryA(b"shell32.dll\0".as_ptr());
        if shell32 == 0 {
            return 31;
        }
        match action {
            ShellAction::Properties { target } => {
                let Some(properties): Option<ShObjectPropertiesFn> =
                    std::mem::transmute(GetProcAddress(shell32, b"SHObjectProperties\0".as_ptr()))
                else {
                    return 31;
                };
                let path = target_wide(std::path::Path::new(target));
                // SAFETY: UTF-16 路径在调用期间有效且 NUL 结尾；SHOP_FILEPATH 表示完整路径。
                if properties(0, SHOP_FILEPATH, path.as_ptr(), std::ptr::null()) != 0 {
                    0
                } else {
                    1
                }
            }
        }
    }

    fn dispatch(action: ShellAction) -> Result<i32, String> {
        let (reply_tx, reply_rx) = mpsc::channel();
        sta_channel()
            .send(StaJob {
                action,
                reply: reply_tx,
            })
            .map_err(|_| "Shell 执行线程不可用".to_string())?;
        reply_rx
            .recv_timeout(std::time::Duration::from_secs(30))
            .map_err(|_| "Shell 执行线程无响应".to_string())
    }

    pub fn properties(target: &std::path::Path) -> Result<(), String> {
        let code = dispatch(ShellAction::Properties {
            target: target.to_string_lossy().into_owned(),
        })?;
        if code == 0 {
            Ok(())
        } else {
            Err("打开 Windows 属性页失败".into())
        }
    }

    /// 在主线程调用 `SHOpenWithDialog`（UTF-16 `OPENASINFO`，
    /// `OAIF_ALLOW_REGISTRATION | OAIF_EXEC`）。调用会阻塞到对话框关闭，
    /// 期间由系统模态循环接管主线程消息。
    pub fn open_with_on_current_thread(
        target: &std::path::Path,
        owner: isize,
    ) -> Result<(), String> {
        unsafe {
            // 没有线程消息队列时 SHOpenWithDialog 会只挂起而不创建可见对话框。
            let mut first = Msg {
                hwnd: 0,
                message: 0,
                wparam: 0,
                lparam: 0,
                time: 0,
                point: (0, 0),
            };
            let _ = PeekMessageW(&mut first, 0, 0, 0, 0);
            let ole32 = LoadLibraryA(b"ole32.dll\0".as_ptr());
            let ole_init: Option<OleInitializeFn> = if ole32 != 0 {
                std::mem::transmute(GetProcAddress(ole32, b"OleInitialize\0".as_ptr()))
            } else {
                None
            };
            if let Some(init) = ole_init {
                // 已初始化时返回 S_FALSE，非错误；RPC_E_CHANGED_MODE 也不阻断调用。
                let _ = init(std::ptr::null_mut());
            }
            let shell32 = LoadLibraryA(b"shell32.dll\0".as_ptr());
            if shell32 == 0 {
                return Err("加载 shell32.dll 失败".into());
            }
            let Some(open_with): Option<ShOpenWithDialogFn> =
                std::mem::transmute(GetProcAddress(shell32, b"SHOpenWithDialog\0".as_ptr()))
            else {
                return Err("SHOpenWithDialog 不可用".into());
            };
            let path = target_wide(target);
            let info = OpenAsInfo {
                pcsz_file: path.as_ptr(),
                pcsz_class: std::ptr::null(),
                oaif_in_flags: OAIF_ALLOW_REGISTRATION | OAIF_EXEC,
            };
            // SAFETY: 路径在调用期间有效且 NUL 结尾；owner 仅作为焦点归属，不持有生命周期。
            let hr = open_with(owner, &info);
            if hr < 0 {
                Err(format!("打开 Windows 打开方式失败（HRESULT {hr:#x}）"))
            } else {
                Ok(())
            }
        }
    }
}

/// 打开 Windows「打开方式」选择器。主线程的系统模态循环会冻结 WebView 消息泵，
/// 所以先返回 IPC，再延迟投递到主线程；命令本身只做校验与调度。
#[tauri::command]
pub fn fs_open_with(app: AppHandle, window: tauri::Window, path: String) -> AppResult<()> {
    let target = crate::navigation::validate_local_path(&path)?;
    fw::ensure_not_protected(&target, &protected_dirs(&app))?;
    let owner = window.hwnd().map(|hwnd| hwnd.0 as isize).unwrap_or(0);
    let app_for_dialog = app.clone();
    std::thread::spawn(move || {
        // 让本次 invoke 的成功响应先回到前端，再进入系统模态循环。
        std::thread::sleep(std::time::Duration::from_millis(800));
        let _ = app_for_dialog.run_on_main_thread(move || {
            // SHOpenWithDialog 只在调用线程拥有可见前台窗口时激活真正的选择器。
            // 优先复用进程当前的前台窗口；只有前台不在本进程时才还原发起窗口。
            let mut dialog_owner = owner;
            if let Some(foreground) = sta_shell::foreground_window_of_current_process() {
                dialog_owner = foreground;
            } else {
                sta_shell::show_and_focus_window(owner);
                std::thread::sleep(std::time::Duration::from_millis(200));
                if let Some(foreground) = sta_shell::foreground_window_of_current_process() {
                    dialog_owner = foreground;
                }
            }
            if let Err(err) = sta_shell::open_with_on_current_thread(&target, dialog_owner) {
                eprintln!("[files] fs_open_with: {err}");
            }
        });
    });
    Ok(())
}

/// 打开 Windows 原生属性页（`SHObjectProperties`，不是 `properties` 动词）。
#[tauri::command]
pub fn fs_show_properties(app: AppHandle, path: String) -> AppResult<()> {
    let target = crate::navigation::validate_local_path(&path)?;
    fw::ensure_not_protected(&target, &protected_dirs(&app))?;
    sta_shell::properties(&target).map_err(AppError::Validation)
}

/// 可显式选择的终端。
///
/// 与前端 `FsTerminalKind` 一一对应；`None`（不传）表示默认行为：
/// Windows Terminal 优先、启动失败回退 CMD（保持既有「在终端中打开」语义）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FsTerminalKind {
    Cmd,
    Powershell,
    Pwsh,
    Wt,
}

impl FsTerminalKind {
    /// 稳定诊断/错误码后缀，同时也是前端映射文案用的标识。
    fn code(self) -> &'static str {
        match self {
            Self::Cmd => "cmd",
            Self::Powershell => "powershell",
            Self::Pwsh => "pwsh",
            Self::Wt => "wt",
        }
    }

    /// 精确可执行文件名（受信解析只查这个名字，不做通配/模糊搜索）。
    fn program_name(self) -> &'static str {
        match self {
            Self::Cmd => "cmd.exe",
            Self::Powershell => "powershell.exe",
            Self::Pwsh => "pwsh.exe",
            Self::Wt => "wt.exe",
        }
    }
}

/// 一次终端启动的计划（纯数据，可单测）。
///
/// 安全约束：参数逐项传递，绝不拼接 Shell 字符串；`fallback_to_cmd` 只在默认行为下为真，
/// 用户显式选择的终端缺失或启动失败必须报错，不能静默换成别的终端。
#[derive(Debug, PartialEq, Eq)]
struct TerminalPlan {
    args: Vec<String>,
    fallback_to_cmd: bool,
}

fn terminal_plan(dir: &std::path::Path, kind: Option<FsTerminalKind>) -> TerminalPlan {
    let dir = dir.to_string_lossy().into_owned();
    match kind {
        None => TerminalPlan {
            args: vec!["-d".into(), dir],
            fallback_to_cmd: true,
        },
        Some(FsTerminalKind::Cmd) => TerminalPlan {
            args: vec!["/K".into()],
            fallback_to_cmd: false,
        },
        Some(FsTerminalKind::Powershell) | Some(FsTerminalKind::Pwsh) => TerminalPlan {
            args: vec!["-NoLogo".into()],
            fallback_to_cmd: false,
        },
        Some(FsTerminalKind::Wt) => TerminalPlan {
            args: vec!["-d".into(), dir],
            fallback_to_cmd: false,
        },
    }
}

/// 受信根：只在这些系统/store 位置下解析终端可执行文件。
fn trusted_root(key: &str) -> Option<std::path::PathBuf> {
    std::env::var_os(key)
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute())
}

fn trusted_roots() -> Vec<std::path::PathBuf> {
    let mut roots = Vec::new();
    match trusted_root("SystemRoot") {
        Some(root) => roots.push(root),
        None => roots.push(std::path::PathBuf::from(r"C:\Windows")),
    }
    for key in ["ProgramFiles", "ProgramW6432"] {
        if let Some(root) = trusted_root(key) {
            roots.push(root);
        }
    }
    if let Some(root) = trusted_root("LOCALAPPDATA") {
        roots.push(root.join("Microsoft").join("WindowsApps"));
    }
    roots
}

/// 固定候选位置（优先于 PATH）；只接受普通的现有文件。
fn fixed_program_candidates(kind: FsTerminalKind) -> Vec<std::path::PathBuf> {
    let system_root = trusted_root("SystemRoot")
        .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows"));
    let mut candidates = Vec::new();
    match kind {
        FsTerminalKind::Cmd => {
            candidates.push(system_root.join("System32").join("cmd.exe"));
        }
        FsTerminalKind::Powershell => {
            candidates.push(
                system_root
                    .join("System32")
                    .join("WindowsPowerShell")
                    .join("v1.0")
                    .join("powershell.exe"),
            );
        }
        FsTerminalKind::Pwsh => {
            for key in ["ProgramFiles", "ProgramW6432"] {
                if let Some(root) = trusted_root(key) {
                    candidates.push(root.join("PowerShell").join("7").join("pwsh.exe"));
                    candidates.push(root.join("PowerShell").join("7-preview").join("pwsh.exe"));
                }
            }
            if let Some(root) = trusted_root("LOCALAPPDATA") {
                candidates.push(root.join("Microsoft").join("WindowsApps").join("pwsh.exe"));
            }
        }
        FsTerminalKind::Wt => {
            if let Some(root) = trusted_root("LOCALAPPDATA") {
                let windows_apps = root.join("Microsoft").join("WindowsApps");
                candidates.push(windows_apps.join("wt.exe"));
                candidates.push(
                    windows_apps
                        .join("Microsoft.WindowsTerminal_8wekyb3d8bbwe")
                        .join("wt.exe"),
                );
                candidates.push(
                    windows_apps
                        .join("Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe")
                        .join("wt.exe"),
                );
            }
        }
    }
    candidates
}

fn is_trusted_dir(dir: &std::path::Path, roots: &[std::path::PathBuf]) -> bool {
    dir.is_absolute() && roots.iter().any(|root| fw::is_under(dir, root))
}

/// 受限 PATH 回退：仅在受信根之下的目录里查精确文件名，绝不信任任意 PATH 条目。
fn trusted_program_in_path(
    name: &str,
    roots: &[std::path::PathBuf],
) -> Option<std::path::PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        if !is_trusted_dir(&dir, roots) {
            continue;
        }
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// 终端可执行文件的受信解析：固定系统/store 位置优先，再受限 PATH；
/// 不把裸程序名交给 CreateProcess 搜索（当前目录 + PATH 不受控）。
fn resolve_terminal_program(kind: FsTerminalKind) -> Option<std::path::PathBuf> {
    let roots = trusted_roots();
    for candidate in fixed_program_candidates(kind) {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    trusted_program_in_path(kind.program_name(), &roots)
}

/// UNC 工作目录判定：CMD 不支持 UNC 当前目录，必须显式拒绝而不是落到错误目录。
fn is_unc_dir(path: &std::path::Path) -> bool {
    matches!(
        path.components().next(),
        Some(std::path::Component::Prefix(prefix))
            if matches!(
                prefix.kind(),
                std::path::Prefix::UNC(_, _) | std::path::Prefix::VerbatimUNC(_, _)
            )
    )
}

/// 在给定工作目录启动一个程序（绝对路径 + 参数逐项传递，不经 Shell）。
///
/// GUI 宿主没有控制台；不指定 `CREATE_NEW_CONSOLE` 时 cmd/PowerShell 会继承
/// 应用的 stdout/stderr（实测提示符写进 app.log）且没有可见窗口，/K 也可能
/// 因 stdin 不可用立即退出。终端必须拥有自己的控制台窗口。
#[cfg(windows)]
const TERMINAL_CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

/// Windows 控制台子进程启动参数（只声明用到的字段，布局与 STARTUPINFOW 一致）。
#[cfg(windows)]
#[repr(C)]
struct TerminalStartupInfoW {
    cb: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    x: u32,
    y: u32,
    x_size: u32,
    y_size: u32,
    x_count: u32,
    y_count: u32,
    fill_attribute: u32,
    flags: u32,
    show_window: u16,
    reserved2_count: u16,
    reserved2: *mut u8,
    stdin: isize,
    stdout: isize,
    stderr: isize,
}

#[cfg(windows)]
#[repr(C)]
struct TerminalProcessInfo {
    process: isize,
    thread: isize,
    process_id: u32,
    thread_id: u32,
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn CreateProcessW(
        application_name: *const u16,
        command_line: *mut u16,
        process_attributes: *const std::ffi::c_void,
        thread_attributes: *const std::ffi::c_void,
        inherit_handles: i32,
        creation_flags: u32,
        environment: *const std::ffi::c_void,
        current_directory: *const u16,
        startup_info: *const TerminalStartupInfoW,
        process_information: *mut TerminalProcessInfo,
    ) -> i32;
    fn CloseHandle(handle: isize) -> i32;
}

/// 按 CommandLineToArgvW 的规则转义一个参数；路径本身不允许双引号。
#[cfg(windows)]
fn quote_windows_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".to_string();
    }
    if !arg.contains([' ', '\t', '"']) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.push_str(&"\\".repeat(backslashes));
                out.push(ch);
                backslashes = 0;
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

/// GUI 宿主没有控制台：用 CreateProcessW + CREATE_NEW_CONSOLE 启动控制台终端，
/// 且不设置 STARTF_USESTDHANDLES，让 cmd/PowerShell 连接新控制台的标准句柄。
/// Rust 的 `Command::spawn` 会继承应用的标准句柄，导致提示符写进 app.log、
/// cmd /K 因 stdin 不可用立即退出。
#[cfg(windows)]
fn spawn_terminal_process(
    dir: &std::path::Path,
    program: &std::path::Path,
    args: &[String],
) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    let program_wide: Vec<u16> = program
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut command_line = quote_windows_arg(&program.to_string_lossy());
    for arg in args {
        command_line.push(' ');
        command_line.push_str(&quote_windows_arg(arg));
    }
    let mut command_line_wide: Vec<u16> = command_line.encode_utf16().chain(std::iter::once(0)).collect();
    let dir_wide: Vec<u16> = dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut startup: TerminalStartupInfoW = unsafe { std::mem::zeroed() };
    startup.cb = std::mem::size_of::<TerminalStartupInfoW>() as u32;
    let mut process_info: TerminalProcessInfo = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        CreateProcessW(
            program_wide.as_ptr(),
            command_line_wide.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            TERMINAL_CREATE_NEW_CONSOLE,
            std::ptr::null(),
            dir_wide.as_ptr(),
            &startup,
            &mut process_info,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    unsafe {
        CloseHandle(process_info.process);
        CloseHandle(process_info.thread);
    }
    Ok(())
}

fn spawn_in(
    dir: &std::path::Path,
    program: &std::path::Path,
    args: &[String],
) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        return spawn_terminal_process(dir, program, args);
    }
    #[cfg(not(windows))]
    {
        let mut command = std::process::Command::new(program);
        for arg in args {
            command.arg(arg);
        }
        command.current_dir(dir).spawn().map(|_| ())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LaunchFailure {
    /// 受信位置没有该程序（不是「启动失败」）。
    NotInstalled,
    /// 程序存在但创建进程失败。
    Failed,
}

fn launch_terminal(dir: &std::path::Path, kind: FsTerminalKind) -> Result<(), LaunchFailure> {
    let program = resolve_terminal_program(kind).ok_or(LaunchFailure::NotInstalled)?;
    let plan = terminal_plan(dir, Some(kind));
    match spawn_in(dir, &program, &plan.args) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            tracing::warn!(
                kind = kind.code(),
                program = %program.display(),
                %error,
                "open terminal program disappeared before spawn"
            );
            Err(LaunchFailure::NotInstalled)
        }
        Err(error) => {
            tracing::warn!(
                kind = kind.code(),
                program = %program.display(),
                %error,
                "open terminal failed"
            );
            Err(LaunchFailure::Failed)
        }
    }
}

/// 终端工作目录：目录目标用自身，文件目标用父目录；失效目标不再静默退化。
fn terminal_working_dir(target: &std::path::Path) -> AppResult<std::path::PathBuf> {
    match std::fs::metadata(target) {
        Ok(meta) if meta.is_dir() => Ok(target.to_path_buf()),
        Ok(meta) if meta.is_file() => target
            .parent()
            .map(std::path::Path::to_path_buf)
            .ok_or_else(|| AppError::Validation("FS_TERMINAL_PATH_UNAVAILABLE:无法确定父目录".into())),
        Ok(_) => Err(AppError::Unavailable(
            "FS_TERMINAL_PATH_UNAVAILABLE:目标既不是目录也不是文件".into(),
        )),
        Err(error) => match error.kind() {
            std::io::ErrorKind::NotFound => Err(AppError::NotFound(format!(
                "FS_TERMINAL_PATH_NOT_FOUND:{error}"
            ))),
            std::io::ErrorKind::PermissionDenied => Err(AppError::Forbidden(format!(
                "FS_TERMINAL_PATH_DENIED:{error}"
            ))),
            _ => Err(AppError::Unavailable(format!(
                "FS_TERMINAL_PATH_UNAVAILABLE:{error}"
            ))),
        },
    }
}

fn terminal_error(code: &str, label: &str, detail: impl std::fmt::Display) -> AppError {
    tracing::warn!(code, label, detail = %detail, "open terminal rejected");
    AppError::Unavailable(format!("{code}:{label}:{detail}"))
}

fn open_terminal_blocking(
    path: &str,
    kind: Option<FsTerminalKind>,
    protected: &[std::path::PathBuf],
) -> AppResult<()> {
    let target = fw::validate_abs_path(path)?;
    fw::ensure_not_protected(&target, protected)?;
    let dir = terminal_working_dir(&target)?;
    let explicit = kind.is_some();
    let label = kind.map(FsTerminalKind::code).unwrap_or("wt");
    let primary = kind.unwrap_or(FsTerminalKind::Wt);

    // 显式 CMD + UNC：CreateProcess 本身能起，但 CMD 会把当前目录落到 Windows 目录。
    if primary == FsTerminalKind::Cmd && is_unc_dir(&dir) {
        return Err(AppError::Validation(
            "FS_TERMINAL_UNC_UNSUPPORTED:cmd:CMD 不支持 UNC 当前目录（未映射网络驱动器）".into(),
        ));
    }

    match launch_terminal(&dir, primary) {
        Ok(()) => Ok(()),
        Err(LaunchFailure::NotInstalled) if !explicit => {
            // 默认行为沿用历史语义：没有 Windows Terminal 时回退 cmd.exe；
            // 但 UNC 目录不能回退到 CMD，否则终端落在错误目录。
            if is_unc_dir(&dir) {
                return Err(terminal_error(
                    "FS_TERMINAL_UNC_UNSUPPORTED",
                    "cmd",
                    "Windows Terminal 不可用，CMD 不支持 UNC 当前目录",
                ));
            }
            match launch_terminal(&dir, FsTerminalKind::Cmd) {
                Ok(()) => Ok(()),
                Err(LaunchFailure::NotInstalled) => Err(terminal_error(
                    "FS_TERMINAL_LAUNCH_FAILED",
                    label,
                    "Windows Terminal 与 CMD 均不可用",
                )),
                Err(LaunchFailure::Failed) => Err(terminal_error(
                    "FS_TERMINAL_LAUNCH_FAILED",
                    label,
                    "CMD 启动失败",
                )),
            }
        }
        Err(LaunchFailure::Failed) if !explicit => {
            // Windows Terminal 存在但启动失败：保持历史回退语义（非 UNC 目录）。
            if is_unc_dir(&dir) {
                return Err(terminal_error(
                    "FS_TERMINAL_UNC_UNSUPPORTED",
                    "cmd",
                    "Windows Terminal 启动失败，CMD 不支持 UNC 当前目录",
                ));
            }
            match launch_terminal(&dir, FsTerminalKind::Cmd) {
                Ok(()) => Ok(()),
                Err(LaunchFailure::NotInstalled) => Err(terminal_error(
                    "FS_TERMINAL_LAUNCH_FAILED",
                    label,
                    "Windows Terminal 启动失败，CMD 不可用",
                )),
                Err(LaunchFailure::Failed) => Err(terminal_error(
                    "FS_TERMINAL_LAUNCH_FAILED",
                    label,
                    "Windows Terminal 与 CMD 均启动失败",
                )),
            }
        }
        Err(LaunchFailure::NotInstalled) => Err(terminal_error(
            "FS_TERMINAL_NOT_INSTALLED",
            label,
            "受信位置未找到该终端程序",
        )),
        Err(LaunchFailure::Failed) => Err(terminal_error(
            "FS_TERMINAL_LAUNCH_FAILED",
            label,
            "终端程序启动失败",
        )),
    }
}

/// 在终端中打开：目录目标直接作为工作目录；文件目标使用其父目录。
///
/// `terminal_kind` 缺省保持原行为（WT 优先、CMD 回退）；显式指定时只启动该终端，
/// 未安装返回 `FS_TERMINAL_NOT_INSTALLED:<kind>`，其他失败返回
/// `FS_TERMINAL_LAUNCH_FAILED:<kind>`，UNC + CMD 返回 `FS_TERMINAL_UNC_UNSUPPORTED:cmd`。
/// 命令为异步并在阻塞线程执行：路径探测（UNC/慢盘）与进程创建不占 IPC 线程。
#[tauri::command]
pub async fn fs_open_terminal(
    app: AppHandle,
    path: String,
    terminal_kind: Option<FsTerminalKind>,
) -> AppResult<()> {
    let protected = protected_dirs(&app);
    tauri::async_runtime::spawn_blocking(move || {
        open_terminal_blocking(&path, terminal_kind, &protected)
    })
    .await
    .map_err(|error| {
        AppError::Unavailable(format!("FS_TERMINAL_LAUNCH_FAILED:wt:任务执行失败:{error}"))
    })?
}

/// 缩略图（PNG data URL）；无处理器/失败返回 None（前端回落类型图标，不伪造占位成功）。
/// `icon_fallback=true` 时，无缩略图处理器（文档/文件夹/快捷方式等）改为取 Shell 真实类型图标。
/// 并发上限与 LRU 缓存都在核心层（信号量 4 / 缓存 256）。
#[tauri::command]
pub async fn fs_thumbnail(
    app: AppHandle,
    path: String,
    max_px: u32,
    icon_fallback: Option<bool>,
) -> AppResult<Option<String>> {
    let path = fw::validate_abs_path(&path)?;
    fw::ensure_not_protected(&path, &protected_dirs(&app))?;
    if let Some(bytes) = fw::thumbnail::thumbnail_png(path.clone(), max_px).await {
        return Ok(Some(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        )));
    }
    if icon_fallback == Some(true) {
        let icon_path = path.to_string_lossy().to_string();
        let size = max_px.clamp(32, 96) as i32;
        let url = tokio::task::spawn_blocking(move || {
            crate::navigation::app_icons::extract_file_icon_data_url(&icon_path, size)
        })
        .await
        .ok()
        .flatten();
        return Ok(url);
    }
    Ok(None)
}

/// 大图快速预览（不写 256px LRU 缓存，单张按需解码）。
#[tauri::command]
pub async fn fs_preview_image(app: AppHandle, path: String) -> AppResult<Option<String>> {
    let path = fw::validate_abs_path(&path)?;
    fw::ensure_not_protected(&path, &protected_dirs(&app))?;
    match fw::thumbnail::preview_png(path, 1400).await {
        Some(bytes) => Ok(Some(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ))),
        None => Ok(None),
    }
}

/// 文本/代码只读预览（前 512 KiB，最多 2 MiB；二进制拒绝）。
#[tauri::command]
pub fn fs_read_text(
    app: AppHandle,
    path: String,
    max_bytes: Option<usize>,
) -> AppResult<fw::FsTextPreview> {
    let path = fw::validate_abs_path(&path)?;
    fw::ensure_not_protected(&path, &protected_dirs(&app))?;
    fw::read_text_preview(&path, max_bytes.unwrap_or(512 * 1024))
}

/// 原始字节只读预览（图片原图 / PDF；默认 32 MiB，上限 64 MiB）。
/// 超限返回前缀字节并置 `truncated=true`，由前端决定是否放弃内嵌预览。
#[tauri::command]
pub fn fs_read_binary(
    app: AppHandle,
    path: String,
    max_bytes: Option<usize>,
) -> AppResult<fw::FsBinaryPreview> {
    let path = fw::validate_abs_path(&path)?;
    fw::ensure_not_protected(&path, &protected_dirs(&app))?;
    fw::read_binary_preview(&path, max_bytes.unwrap_or(32 * 1024 * 1024))
}

/// 视频/音频快速预览 URL：短期 token + 自定义协议，支持 Range；不扩大 asset 协议范围。
#[tauri::command]
pub fn fs_preview_media_url(app: AppHandle, path: String) -> AppResult<String> {
    let path = fw::validate_abs_path(&path)?;
    fw::ensure_not_protected(&path, &protected_dirs(&app))?;
    fw::preview::register_media_url(&path)
}

/// 关闭/切换预览时释放媒体 token；失败不影响关闭流程。
#[tauri::command]
pub fn fs_release_preview_url(url: String) -> AppResult<()> {
    fw::preview::release_media_url(&url)
}

#[cfg(test)]
mod terminal_tests {
    use super::*;

    fn plan(kind: Option<FsTerminalKind>) -> TerminalPlan {
        terminal_plan(std::path::Path::new("D:\\Projects\\Task Dock"), kind)
    }

    /// 默认（不传 terminalKind）保持历史语义：WT 优先，失败可回退 CMD。
    #[test]
    fn default_prefers_windows_terminal_and_allows_cmd_fallback() {
        let plan = plan(None);
        assert!(plan.fallback_to_cmd);
        assert_eq!(
            plan.args,
            vec!["-d".to_string(), "D:\\Projects\\Task Dock".to_string()]
        );
    }

    /// 显式选择：只启动该程序，绝不静默换成别的终端。
    #[test]
    fn explicit_kinds_never_fall_back() {
        for kind in [
            FsTerminalKind::Cmd,
            FsTerminalKind::Powershell,
            FsTerminalKind::Pwsh,
            FsTerminalKind::Wt,
        ] {
            let plan = plan(Some(kind));
            assert!(!plan.fallback_to_cmd, "{kind:?} 不得回退");
        }
    }

    /// 工作目录只作为独立参数/current_dir 传递，不拼进命令字符串。
    #[test]
    fn workdir_is_a_separate_argument_and_spaces_survive() {
        let wt = plan(Some(FsTerminalKind::Wt));
        assert_eq!(wt.args.len(), 2);
        assert_eq!(wt.args[0], "-d");
        assert_eq!(wt.args[1], "D:\\Projects\\Task Dock");
        // 显式终端不接受任何用户参数：cmd 只有静态 /K，PowerShell 只有 -NoLogo。
        assert_eq!(plan(Some(FsTerminalKind::Cmd)).args, vec!["/K".to_string()]);
        assert_eq!(
            plan(Some(FsTerminalKind::Powershell)).args,
            vec!["-NoLogo".to_string()]
        );
        assert_eq!(
            plan(Some(FsTerminalKind::Pwsh)).args,
            vec!["-NoLogo".to_string()]
        );
    }

    #[test]
    fn terminal_kind_deserializes_only_from_whitelist() {
        for (raw, expected) in [
            ("\"cmd\"", FsTerminalKind::Cmd),
            ("\"powershell\"", FsTerminalKind::Powershell),
            ("\"pwsh\"", FsTerminalKind::Pwsh),
            ("\"wt\"", FsTerminalKind::Wt),
        ] {
            let kind: FsTerminalKind = serde_json::from_str(raw).unwrap();
            assert_eq!(kind, expected);
        }
        assert!(serde_json::from_str::<FsTerminalKind>("\"bash\"").is_err());
        assert!(serde_json::from_str::<FsTerminalKind>("\"cmd /c dir\"").is_err());
    }

    #[test]
    fn program_names_are_exact_and_never_include_arguments() {
        for (kind, name) in [            (FsTerminalKind::Cmd, "cmd.exe"),
            (FsTerminalKind::Powershell, "powershell.exe"),
            (FsTerminalKind::Pwsh, "pwsh.exe"),
            (FsTerminalKind::Wt, "wt.exe"),
        ] {
            assert_eq!(kind.program_name(), name);
            assert!(!kind.program_name().contains(' '));
            assert!(!kind.program_name().contains('/'));
        }
    }

    /// GUI 宿主没有控制台：终端启动必须显式申请新控制台，否则提示符写进 app.log 且无窗口。
    #[cfg(windows)]
    #[test]
    fn terminal_spawn_requests_a_new_console() {
        assert_eq!(TERMINAL_CREATE_NEW_CONSOLE, 0x0000_0010);
        assert_eq!(quote_windows_arg("D:\\Projects\\Task Dock"), "\"D:\\Projects\\Task Dock\"");
        assert_eq!(quote_windows_arg("D:\\Task Dock\\"), "\"D:\\Task Dock\\\\\"");
        assert_eq!(quote_windows_arg("D:\\a&b;c`$(x)"), "D:\\a&b;c`$(x)");
    }

    /// 受信解析：存在则必须是绝对路径 + 精确文件名；CMD 在 Windows 上必然可解析。
    #[test]
    fn trusted_resolution_returns_absolute_whitelisted_program() {
        let cmd = resolve_terminal_program(FsTerminalKind::Cmd).expect("cmd.exe 必须可解析");
        assert!(cmd.is_absolute(), "{cmd:?} 必须是绝对路径");
        assert_eq!(
            cmd.file_name().and_then(|name| name.to_str()).map(str::to_ascii_lowercase),
            Some("cmd.exe".to_string())
        );
        assert_eq!(
            cmd,
            trusted_root("SystemRoot")
                .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
                .join("System32")
                .join("cmd.exe"),
            "优先使用固定系统位置，而不是 PATH 搜索结果"
        );

        for kind in [
            FsTerminalKind::Powershell,
            FsTerminalKind::Pwsh,
            FsTerminalKind::Wt,
        ] {
            if let Some(program) = resolve_terminal_program(kind) {
                assert!(program.is_absolute(), "{program:?} 必须是绝对路径");
                assert_eq!(
                    program.file_name().and_then(|name| name.to_str()).map(str::to_ascii_lowercase),
                    Some(kind.program_name().to_string()),
                    "{kind:?} 解析结果文件名必须精确匹配"
                );
            }
        }
    }

    /// 受信根过滤：任意临时目录不是受信根，系统根是受信根。
    #[test]
    fn trusted_roots_reject_arbitrary_directories() {
        let roots = trusted_roots();
        assert!(is_trusted_dir(
            &trusted_root("SystemRoot").unwrap_or_else(|| PathBuf::from(r"C:\Windows")),
            &roots
        ));
        let temp = std::env::temp_dir();
        assert!(!is_trusted_dir(&temp, &roots), "临时目录不得作为 PATH 回退根");
    }

    #[test]
    fn unc_detection_is_strict() {
        assert!(is_unc_dir(std::path::Path::new(r"\\server\share\dir")));
        assert!(!is_unc_dir(std::path::Path::new(r"C:\Projects")));
        assert!(!is_unc_dir(std::path::Path::new(r"C:\Projects\双\\server")));
    }

    #[test]
    fn file_target_uses_parent_and_directory_target_uses_itself() {
        let root = std::env::temp_dir().join(format!(
            "taskdock-terminal-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or_default()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("a.txt");
        std::fs::write(&file, "x").unwrap();

        assert_eq!(terminal_working_dir(&root).unwrap(), root);
        assert_eq!(terminal_working_dir(&file).unwrap(), root);

        std::fs::remove_dir_all(&root).unwrap();
    }

    /// 失效目标不再静默退到父目录，而是给出可分类错误码。
    #[test]
    fn missing_target_reports_path_not_found_instead_of_parent() {
        let missing = std::env::temp_dir().join(format!(
            "taskdock-terminal-missing-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or_default()
        ));
        let error = terminal_working_dir(&missing).expect_err("不存在的目标必须报错");
        assert!(
            format!("{error}").contains("FS_TERMINAL_PATH_NOT_FOUND"),
            "错误必须带稳定分类码: {error}"
        );
    }
}


#[cfg(test)]
mod shortcut_open_error_tests {
    use super::*;

    // These files are synthetic metadata-only fixtures. Never invoke Shell,
    // load their contents, open a real user shortcut or alter file associations.
    struct Fixture {
        root: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("taskdock-open-error-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&root).unwrap();
            for name in ["中文 快捷方式.LNK", "ordinary.exe", "website.url", "not-a-link.lnk.url"] {
                std::fs::write(root.join(name), b"test fixture").unwrap();
            }
            std::fs::create_dir(root.join("folder.lnk")).unwrap();
            Self { root }
        }
        fn path(&self, name: &str) -> PathBuf {
            self.root.join(name)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            for name in ["中文 快捷方式.LNK", "ordinary.exe", "website.url", "not-a-link.lnk.url"] {
                let _ = std::fs::remove_file(self.root.join(name));
            }
            let _ = std::fs::remove_dir(self.root.join("folder.lnk"));
            let _ = std::fs::remove_dir(&self.root);
        }
    }

    #[test]
    fn shortcut_real_opener_error_adds_context_without_replacing_original_code_or_claiming_damage() {
        let fixture = Fixture::new();
        let error = open_path_error(&fixture.path("中文 快捷方式.LNK"), "No association (os error 1155)");
        match error {
            AppError::Validation(message) => {
                assert!(message.contains("Windows 未能打开该快捷方式"));
                assert!(message.contains("请检查启动目标"));
                assert!(message.ends_with("打开失败: No association (os error 1155)"));
            }
            other => panic!("unexpected error category: {other}"),
        }
    }

    #[test]
    fn ordinary_files_folders_and_non_shortcut_suffixes_keep_previous_error_exactly() {
        let fixture = Fixture::new();
        for name in ["ordinary.exe", "website.url", "not-a-link.lnk.url", "folder.lnk"] {
            match open_path_error(&fixture.path(name), "Access denied (os error 5)") {
                AppError::Validation(message) => assert_eq!(message, "打开失败: Access denied (os error 5)"),
                other => panic!("unexpected error category for {name}: {other}"),
            }
        }
    }
}
