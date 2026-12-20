//! 任务/项目/快照关联与目标窗口（自 commands/clipboard.rs 948–1134 行拆分）。

use super::*;

#[tauri::command]
pub fn clipboard_link_task(
    state: State<'_, Arc<ClipboardRuntime>>,
    task_id: String,
    target_type: String,
    target_id: String,
) -> AppResult<ClipboardTaskLink> {
    let rt = runtime(&state);
    let link = store::link_task(&rt.db, &task_id, &target_type, &target_id)?;
    rt.emit_changed("link-task");
    Ok(link)
}

#[tauri::command]
pub fn clipboard_unlink_task(
    state: State<'_, Arc<ClipboardRuntime>>,
    link_id: String,
) -> AppResult<()> {
    let rt = runtime(&state);
    store::unlink_task(&rt.db, &link_id)?;
    rt.emit_changed("unlink-task");
    Ok(())
}

#[tauri::command]
pub fn clipboard_task_links(
    state: State<'_, Arc<ClipboardRuntime>>,
    task_id: String,
) -> AppResult<Vec<ClipboardTaskLink>> {
    store::task_links(&runtime(&state).db, &task_id)
}

#[tauri::command]
pub fn clipboard_link_project(
    state: State<'_, Arc<ClipboardRuntime>>,
    project_id: String,
    target_type: String,
    target_id: String,
) -> AppResult<store::ClipboardProjectLink> {
    let rt = runtime(&state);
    let link = store::link_project(&rt.db, &project_id, &target_type, &target_id)?;
    rt.emit_changed("link-project");
    Ok(link)
}

#[tauri::command]
pub fn clipboard_unlink_project(
    state: State<'_, Arc<ClipboardRuntime>>,
    project_id: String,
    target_type: String,
    target_id: String,
) -> AppResult<()> {
    let rt = runtime(&state);
    store::unlink_project(&rt.db, &project_id, &target_type, &target_id)?;
    rt.emit_changed("unlink-project");
    Ok(())
}

#[tauri::command]
pub fn clipboard_project_links(
    state: State<'_, Arc<ClipboardRuntime>>,
    target_type: String,
    target_id: String,
) -> AppResult<Vec<store::ClipboardProjectLink>> {
    store::project_links(&runtime(&state).db, &target_type, &target_id)
}

#[tauri::command]
pub fn clipboard_link_snapshot(
    state: State<'_, Arc<ClipboardRuntime>>,
    snapshot_id: String,
    target_type: String,
    target_id: String,
) -> AppResult<store::ClipboardSnapshotLink> {
    let rt = runtime(&state);
    let link = store::link_snapshot(&rt.db, &snapshot_id, &target_type, &target_id)?;
    rt.emit_changed("link-snapshot");
    Ok(link)
}

#[tauri::command]
pub fn clipboard_unlink_snapshot(
    state: State<'_, Arc<ClipboardRuntime>>,
    link_id: String,
) -> AppResult<()> {
    let rt = runtime(&state);
    store::unlink_snapshot(&rt.db, &link_id)?;
    rt.emit_changed("unlink-snapshot");
    Ok(())
}

#[tauri::command]
pub fn clipboard_snapshot_links(
    state: State<'_, Arc<ClipboardRuntime>>,
    snapshot_id: String,
) -> AppResult<Vec<store::ClipboardSnapshotLink>> {
    store::snapshot_links(&runtime(&state).db, &snapshot_id)
}

#[tauri::command]
pub fn clipboard_visible_targets() -> Vec<TargetWindow> {
    platform::visible_targets()
}

/// 目标窗口图标提取：轻量但会读盘，限制同时解码的数量，避免多窗口刷新时堆积。
const MAX_CONCURRENT_ICON_EXTRACTS: usize = 2;
static ACTIVE_ICON_EXTRACTS: AtomicUsize = AtomicUsize::new(0);
static ICON_QUOTA: Quota = Quota {
    active: &ACTIVE_ICON_EXTRACTS,
    limit: MAX_CONCURRENT_ICON_EXTRACTS,
    busy: "图标提取任务过多，请稍后重试",
};

/// 目标窗口的真实应用图标：按当前窗口身份重新解析可执行路径（PID 必须与选中时
/// 一致，防止 HWND/PID 复用后显示成别的应用），在阻塞线程池中按 exe 路径提取。
/// 返回 `None` 表示无图标或任务被限流，前端统一回退到通用窗口图标。
#[tauri::command]
pub async fn clipboard_target_icon(hwnd: isize, expected_pid: Option<u32>) -> Option<String> {
    let slot = ICON_QUOTA.acquire().ok()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        let target = platform::window_target(hwnd)?;
        if let Some(pid) = expected_pid {
            if pid != target.pid {
                return None;
            }
        }
        if target.pid == std::process::id() {
            return None;
        }
        crate::navigation::app_icons::extract_icon_for_exe(&target.exe_path)
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub fn clipboard_foreground_target() -> Option<TargetWindow> {
    platform::foreground_target()
}

#[tauri::command]
pub fn clipboard_paste_precheck(hwnd: isize, expected_pid: Option<u32>) -> AppResult<TargetWindow> {
    paste::precheck_target(hwnd, expected_pid)
}

/// 跳转到目标窗口：只激活并核实前台，不写入剪贴板、不发送按键。
///
/// 校验顺序：窗口存在 → PID 与选中时一致（防 HWND 复用）→ 非本应用 → 权限 →
/// `focus_window` 激活 → 再次核实身份与前台。任何一步失败都返回具体原因，
/// 绝不把「已请求切换」当成成功。
#[tauri::command]
pub fn clipboard_focus_target(hwnd: isize, expected_pid: Option<u32>) -> AppResult<TargetWindow> {
    use crate::navigation::window_manager::{focus_window, FocusError};

    let target = paste::precheck_target(hwnd, expected_pid)?;
    match focus_window(hwnd) {
        Ok(_) => {}
        Err(FocusError::WindowVanished) => {
            return Err(AppError::Validation(
                "目标窗口已关闭（句柄失效），请刷新后重新选择".into(),
            ))
        }
        Err(e) => {
            return Err(AppError::Validation(format!(
                "未能切换到目标窗口：{}",
                e.reason_cn()
            )))
        }
    }
    // 切换动画期间窗口可能关闭或句柄被复用：以最终身份与前台状态为准。
    let after = platform::window_target(hwnd)
        .ok_or_else(|| AppError::Validation("目标窗口已关闭".into()))?;
    if after.pid != target.pid {
        return Err(AppError::Validation(
            "目标窗口已被其他窗口复用，请刷新后重新选择".into(),
        ));
    }
    if !platform::is_foreground(hwnd) {
        return Err(AppError::Validation(
            "已请求切换，但目标窗口未确认位于前台".into(),
        ));
    }
    Ok(after)
}

