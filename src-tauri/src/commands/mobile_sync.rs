//! 手机接入命令：设置页状态、配对会话、设备管理与文件互传。
//!
//! 命令层不直接操作 SQLite 之外的状态；配对/令牌逻辑在 `mobile_sync` 模块，
//! HTTP 监听在 `mobile_sync::server`。所有返回值均为 snake_case，与既有设置命令一致。

use std::sync::Arc;

use base64::Engine as _;
use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::file_workspace as fw;
use crate::mobile_sync::cast::CastStatus;
use crate::mobile_sync::control::protocol::ControlInput;
use crate::mobile_sync::control::{ControlSendResult, ControlSnapshot};
use crate::mobile_sync::files::MobileFile;
use crate::mobile_sync::{self, MobileDevice, MobileSyncState, MobileSyncStatus, PairingOffer};
use crate::shelf::ShelfState;

/// 状态快照：设置页打开时读取，配对弹层打开期间轮询（1s，组件卸载即停止）。
#[tauri::command]
pub fn mobile_sync_status(
    db: State<'_, Arc<Db>>,
    state: State<'_, MobileSyncState>,
) -> AppResult<MobileSyncStatus> {
    Ok(mobile_sync::status(&db, &state))
}

/// 生成一次性配对码与二维码内容。重复调用会作废旧码。
#[tauri::command]
pub fn mobile_sync_start_pairing(
    db: State<'_, Arc<Db>>,
    state: State<'_, MobileSyncState>,
) -> AppResult<PairingOffer> {
    mobile_sync::start_pairing(&db, &state)
}

/// 取消配对（关闭弹层、点击取消、切换设置分区时调用）。
#[tauri::command]
pub fn mobile_sync_cancel_pairing(state: State<'_, MobileSyncState>) -> AppResult<()> {
    mobile_sync::cancel_pairing(&state);
    Ok(())
}

/// 已配对设备列表（只返回未撤销记录）。
#[tauri::command]
pub fn mobile_sync_list_devices(db: State<'_, Arc<Db>>) -> AppResult<Vec<MobileDevice>> {
    mobile_sync::list_active_devices(&db)
}

/// 撤销设备令牌。记录保留（revoked_at）用于审计，令牌立即失效。
#[tauri::command]
pub fn mobile_sync_revoke_device(db: State<'_, Arc<Db>>, device_id: String) -> AppResult<bool> {
    mobile_sync::revoke_device(&db, &device_id)
}

/// 手机投屏状态：监听是否就绪、端口、会话统计。面板打开时读取并订阅事件。
///
/// `fingerprint` 取 TLS 身份（尚未加载时为空串），供排查「手机端指纹不符」。
#[tauri::command]
pub fn mobile_cast_status(
    db: State<'_, Arc<Db>>,
    state: State<'_, MobileSyncState>,
) -> AppResult<CastStatus> {
    let settings = crate::db::Settings::load(&db).unwrap_or_default();
    let fingerprint = state
        .tls_identity()
        .map(|identity| identity.fingerprint().to_string())
        .unwrap_or_default();
    Ok(state
        .cast_state()
        .status(settings.mobile_sync_enabled, fingerprint))
}

/// 停止当前投屏会话（用户点「停止」）。没有会话时返回 false，不报错。
#[tauri::command]
pub fn mobile_cast_stop(state: State<'_, MobileSyncState>) -> AppResult<bool> {
    Ok(state.cast_state().request_stop())
}

/// 手机被控（3B）会话状态快照：`idle` / `waiting_auth` / `authorized` / `active` / `ended`。
#[tauri::command]
pub fn mobile_control_status(state: State<'_, MobileSyncState>) -> AppResult<ControlSnapshot> {
    Ok(state.control_state().snapshot())
}

/// 发送一条控制输入（坐标归一化 0..1）；会话与递增 `seq` 由桌面状态填入。
#[tauri::command]
pub fn mobile_control_send(
    state: State<'_, MobileSyncState>,
    input: ControlInput,
) -> AppResult<ControlSendResult> {
    state
        .control_state()
        .send_input(input)
        .map_err(|error| AppError::Validation(error.message().to_string()))
}

/// 断开受控会话（桌面控制条「断开」）。
///
/// 活动会话优先走投屏停止路径，让投屏监听先向手机发送 `stop` 帧再收尾；
/// 待认证 / 已授权阶段直接结束控制状态。返回是否确实结束了会话。
#[tauri::command]
pub fn mobile_control_stop(
    state: State<'_, MobileSyncState>,
    session_id: Option<String>,
) -> AppResult<bool> {
    let control = state.control_state();
    let snapshot = control.snapshot();
    let matches_target = match session_id.as_deref() {
        Some(target) => snapshot.session_id.as_deref() == Some(target),
        None => true,
    };
    let target = session_id.or(snapshot.session_id.clone());
    if snapshot.phase == "active" && matches_target {
        if state.cast_state().request_stop() {
            return Ok(true);
        }
    }
    let Some(target) = target else {
        return Ok(false);
    };
    Ok(control.end_session(&target, "stopped").is_some())
}

/// 文件互传记录（最近 100 条，桌面端设置页展示）。
#[tauri::command]
pub fn mobile_file_list(db: State<'_, Arc<Db>>) -> AppResult<Vec<MobileFile>> {
    mobile_sync::files::list_all(&db)
}

/// 选择文件后复制到 outbox，供已配对手机下载。
/// 复制可能较慢（单文件上限 200MB），放后台线程，不阻塞 IPC。
#[tauri::command]
pub async fn mobile_file_offer(
    db: State<'_, Arc<Db>>,
    state: State<'_, MobileSyncState>,
    paths: Vec<String>,
) -> AppResult<Vec<MobileFile>> {
    let db = db.inner().clone();
    let root = state.files_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        mobile_sync::files::create_offers(&db, &root, &paths)
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("发送文件任务失败: {error}")))?
}

/// 删除一条传输记录与对应磁盘副本（outbox/inbox/tmp 三处之一）。
#[tauri::command]
pub async fn mobile_file_delete(
    db: State<'_, Arc<Db>>,
    state: State<'_, MobileSyncState>,
    id: String,
) -> AppResult<bool> {
    let db = db.inner().clone();
    let root = state.files_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        mobile_sync::files::delete_file(&db, &root, None, &id)
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("删除文件任务失败: {error}")))?
}

/// 在资源管理器中定位文件（不向前端暴露本机绝对路径）。
#[tauri::command]
pub fn mobile_file_reveal(
    db: State<'_, Arc<Db>>,
    state: State<'_, MobileSyncState>,
    id: String,
) -> AppResult<()> {
    use std::os::windows::process::CommandExt;
    let path = mobile_sync::files::resolve_stored_file(&db, state.files_root(), &id)?;
    let target = path.to_string_lossy().to_string();
    std::process::Command::new("explorer.exe")
        .raw_arg(format!("/select,\"{target}\""))
        .spawn()
        .map_err(|error| AppError::Validation(format!("定位失败: {error}")))?;
    Ok(())
}

/// 打开手机上传的接收目录。
#[tauri::command]
pub fn mobile_file_open_inbox(state: State<'_, MobileSyncState>) -> AppResult<()> {
    let dir = mobile_sync::files::inbox_dir(state.files_root());
    std::fs::create_dir_all(&dir)?;
    std::process::Command::new("explorer.exe")
        .arg(dir.as_os_str())
        .spawn()
        .map_err(|error| AppError::Validation(format!("打开接收目录失败: {error}")))?;
    Ok(())
}

/// 把已接收的手机文件加入桌面暂存架（托管副本）。
///
/// 与手机端「导入暂存架」共用 `files::import_to_shelf_local`：只按传输记录 ID 取文件，
/// 复制走 `shelf::add_managed_from_with_id` 的配额/磁盘余量/原子改名，重试幂等；
/// 本机 UI 调用不校验设备归属。
#[tauri::command]
pub async fn mobile_file_import_shelf(
    db: State<'_, Arc<Db>>,
    state: State<'_, MobileSyncState>,
    shelf: State<'_, Arc<ShelfState>>,
    id: String,
    group_id: Option<String>,
) -> AppResult<MobileFile> {
    let db = db.inner().clone();
    let root = state.files_root().to_path_buf();
    let shelf_root = shelf.root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        mobile_sync::files::import_to_shelf_local(&db, &root, &shelf_root, &id, group_id.as_deref())
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("加入暂存架任务失败: {error}")))?
}

/// 手机互传列表的图片缩略图（PNG data URL；无处理器/失败返回 None）。
///
/// 路径只由 `files::resolve_stored_file` 解析，前端不传路径；复用系统缩略图管线
/// （`fw::thumbnail::thumbnail_png`，已支持 JPEG），不新增解码依赖。
#[tauri::command]
pub async fn mobile_file_thumbnail(
    db: State<'_, Arc<Db>>,
    state: State<'_, MobileSyncState>,
    id: String,
    max_px: u32,
) -> AppResult<Option<String>> {
    let path = mobile_sync::files::resolve_stored_file(&db, state.files_root(), &id)?;
    match fw::thumbnail::thumbnail_png(path, max_px).await {
        Some(bytes) => Ok(Some(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ))),
        None => Ok(None),
    }
}
