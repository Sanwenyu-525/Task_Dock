//! 桌面层 IPC 命令层：按调用窗口白名单校验，业务逻辑在 `desktop_layer` 模块。
//! 启停只走本文件的专用命令；通用设置写入只允许保存期望值。
//!
//! 桌面舱数据全部读现有模块：桌面文件只读枚举（本模块）、系统状态轻量采样、
//! 待办复用既有任务列表查询、工作台跳转复用统一导航队列。

use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::db::Db;
use crate::desktop_layer::agenda::{self, CabinAgenda};
use crate::desktop_layer::desktop_files::{self, DesktopFiles};
use crate::desktop_layer::metrics::CabinMetrics;
use crate::desktop_layer::prompt::{self, PromptInitial};
use crate::desktop_layer::shell_menu::{self, ShellMenuListing};
use crate::desktop_layer::{
    self, close_cabin, open_cabin, DesktopLayerStatus, Scene, CABIN_LABEL, LAYER_LABEL, PROMPT_LABEL,
};
use crate::error::{AppError, AppResult};
use crate::project_workspace_window::{
    normalize_workbench_target, open_or_focus_workbench, OpenReveal, WorkbenchNavTarget,
    WorkbenchOpenResult,
};

pub mod desktop_clipboard;
pub mod desktop_view;

/// 设置页所属窗口：可读状态、启停、隐身、切场景。
const SETTINGS_WINDOWS: &[&str] = &["workspace", "main"];
/// 桌面层窗口：可读状态、隐身/恢复、切场景、开舱。
const LAYER_WINDOWS: &[&str] = &[LAYER_LABEL];
/// 桌面舱窗口：可读状态、切场景、收起舱、读取舱数据与打开工作台。
const CABIN_WINDOWS: &[&str] = &[CABIN_LABEL];
/// 允许打开/聚焦工作台并投递导航的窗口：桌面舱，以及需要跳转搜索结果的桌面壳层开始菜单。
const WORKBENCH_OPEN_WINDOWS: &[&str] = &[CABIN_LABEL, crate::desktop_shell::windows::MENU_LABEL];
/// 临时重命名输入窗口：只允许读取初始数据、提交与取消自己的请求。
const PROMPT_WINDOWS: &[&str] = &[PROMPT_LABEL];

fn assert_allowed(window: &tauri::Window, allowed: &[&str], action: &str) -> AppResult<()> {
    let label = window.label();
    if allowed.contains(&label) {
        Ok(())
    } else {
        Err(AppError::Forbidden(format!("窗口 {label} 无权{action}")))
    }
}

#[tauri::command]
pub async fn desktop_layer_status(
    app: AppHandle,
    window: tauri::Window,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[SETTINGS_WINDOWS, LAYER_WINDOWS, CABIN_WINDOWS].concat(),
        "读取桌面层状态",
    )?;
    Ok(desktop_layer::status(&app))
}

#[tauri::command]
pub async fn desktop_layer_set_enabled(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    enabled: bool,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(&window, SETTINGS_WINDOWS, "启停桌面层")?;
    desktop_layer::set_enabled(app, db.inner().clone(), enabled).await
}

#[tauri::command]
pub async fn desktop_layer_set_take_over_icons(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    enabled: bool,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(&window, SETTINGS_WINDOWS, "接管桌面图标")?;
    desktop_layer::set_take_over_icons(app, db.inner().clone(), enabled).await
}

#[tauri::command]
pub async fn desktop_layer_set_hidden(
    app: AppHandle,
    window: tauri::Window,
    hidden: bool,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[SETTINGS_WINDOWS, LAYER_WINDOWS].concat(),
        "隐身或恢复桌面层",
    )?;
    desktop_layer::set_hidden(app, hidden).await
}

/// 切换桌面层场景（daily / coding / writing / focus）：只改布局与主题。
#[tauri::command]
pub fn desktop_layer_set_scene(
    app: AppHandle,
    window: tauri::Window,
    scene: String,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[SETTINGS_WINDOWS, LAYER_WINDOWS, CABIN_WINDOWS].concat(),
        "切换桌面层场景",
    )?;
    let parsed = Scene::parse(&scene)
        .ok_or_else(|| AppError::Validation(format!("未知的桌面层场景：{scene}")))?;
    desktop_layer::set_scene(&app, parsed)
}

/// 打开桌面舱（桌面层窗口：拉手 / 搜索入口；设置页窗口：挂载失败退化形态入口）。
#[tauri::command]
pub fn desktop_layer_open_cabin(
    app: AppHandle,
    window: tauri::Window,
    focus_search: Option<bool>,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[SETTINGS_WINDOWS, LAYER_WINDOWS].concat(),
        "打开桌面舱",
    )?;
    let reason = if window.label() == LAYER_LABEL {
        "layer"
    } else {
        "settings"
    };
    open_cabin(&app, focus_search.unwrap_or(false), reason).map_err(AppError::Unavailable)?;
    Ok(desktop_layer::status(&app))
}

/// 收起桌面舱（舱内关闭按钮 / Esc / 失焦兜底）。
#[tauri::command]
pub fn desktop_layer_close_cabin(
    app: AppHandle,
    window: tauri::Window,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[LAYER_WINDOWS, CABIN_WINDOWS].concat(),
        "收起桌面舱",
    )?;
    close_cabin(&app, "ui").map_err(AppError::Unavailable)?;
    Ok(desktop_layer::status(&app))
}

/// 只读枚举用户桌面与公共桌面（按类型分区 + 手动归类 override，不移动磁盘文件）。
/// 桌面舱与桌面层窗口都可读：接管原生图标时桌面层直接渲染图标视图。
#[tauri::command]
pub async fn desktop_layer_desktop_files(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<DesktopFiles> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "读取桌面文件",
    )?;
    Ok(desktop_files::collect_desktop_files(db.inner()).await)
}

/// 替换桌面分区手动归类 override（整表校验通过才写入；传空 map 即清除全部）。
#[tauri::command]
pub async fn desktop_layer_zone_overrides_replace(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    overrides: std::collections::HashMap<String, String>,
) -> AppResult<DesktopFiles> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "修改桌面分区归类",
    )?;
    desktop_files::replace_zone_overrides(db.inner(), overrides).await
}

/// 替换桌面图标手动排序（整表校验通过才写入；传空数组即恢复默认顺序）。
#[tauri::command]
pub async fn desktop_layer_item_order_replace(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    order: Vec<String>,
) -> AppResult<DesktopFiles> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "修改桌面图标顺序",
    )?;
    desktop_files::replace_item_order(db.inner(), order).await
}

/// 原生 Windows Shell 右键菜单：解析所选桌面项目的 `IContextMenu` 条目（含第三方扩展项）。
#[tauri::command]
pub async fn desktop_layer_shell_menu_prepare(
    app: AppHandle,
    window: tauri::Window,
    paths: Vec<String>,
) -> AppResult<ShellMenuListing> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "读取桌面原生右键菜单",
    )?;
    if paths.is_empty() {
        return Err(AppError::Validation("没有可操作的桌面项目".into()));
    }
    let owner = window.hwnd()?.0 as isize;
    let validated = paths
        .iter()
        .map(|path| crate::file_workspace::validate_abs_path(path))
        .collect::<AppResult<Vec<_>>>()?;
    shell_menu::prepare(
        window.label().to_owned(),
        owner,
        validated,
        crate::commands::file_workspace::protected_dirs(&app),
    )
    .await
}

/// 执行原生 Windows Shell 菜单项（在持有菜单的 STA 线程执行，IPC 不等待可能弹出的模态窗口）。
#[tauri::command]
pub async fn desktop_layer_shell_menu_invoke(
    window: tauri::Window,
    session: String,
    id: u32,
) -> AppResult<()> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "执行桌面原生右键菜单",
    )?;
    shell_menu::activate(window.label().to_owned(), session, id).await
}

/// 收起/放弃原生右键菜单会话。
#[tauri::command]
pub fn desktop_layer_shell_menu_dismiss(window: tauri::Window, session: String) {
    if CABIN_WINDOWS.contains(&window.label()) || LAYER_WINDOWS.contains(&window.label()) {
        shell_menu::dismiss(window.label(), &session);
    }
}

/// 打开临时重命名窗口（仅桌面层窗口可触发）。
#[tauri::command]
pub async fn desktop_layer_prompt_open(
    app: AppHandle,
    window: tauri::Window,
    path: String,
) -> AppResult<PromptInitial> {
    assert_allowed(&window, LAYER_WINDOWS, "打开重命名窗口")?;
    prompt::open(&app, path)
}

/// 重命名窗口读取自己的初始数据。
#[tauri::command]
pub fn desktop_layer_prompt_state(window: tauri::Window) -> AppResult<Option<PromptInitial>> {
    assert_allowed(&window, PROMPT_WINDOWS, "读取重命名数据")?;
    Ok(prompt::initial())
}

/// 重命名窗口提交新名称；成功后广播结果事件并销毁窗口。
#[tauri::command]
pub async fn desktop_layer_prompt_submit(
    app: AppHandle,
    window: tauri::Window,
    request_id: String,
    new_name: String,
) -> AppResult<String> {
    assert_allowed(&window, PROMPT_WINDOWS, "提交重命名")?;
    prompt::submit(app, request_id, new_name).await
}

/// 重命名窗口取消（Esc / 取消按钮）。
#[tauri::command]
pub fn desktop_layer_prompt_cancel(
    app: AppHandle,
    window: tauri::Window,
    request_id: String,
) -> AppResult<()> {
    assert_allowed(&window, PROMPT_WINDOWS, "取消重命名")?;
    prompt::cancel(&app, &request_id);
    Ok(())
}

/// 桌面层文件剪贴板写入：`cut=false` 走既有复制导出；`cut=true` 额外写
/// `Preferred DropEffect = DROPEFFECT_MOVE`，剪切标记失败整体回退。
#[tauri::command]
pub async fn desktop_layer_clipboard_write(
    app: AppHandle,
    window: tauri::Window,
    paths: Vec<String>,
    cut: bool,
) -> AppResult<crate::file_workspace::clipboard_export::ClipboardExport> {
    use std::sync::{Arc, OnceLock};
    use crate::clipboard::{platform, ClipboardRuntime};
    use crate::file_workspace::clipboard_export::{
        dispatch, export_paths, export_paths_cut, ClipboardExport, ExportSlot, EXPORT_DEADLINE,
    };

    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "写入桌面文件剪贴板",
    )?;
    static SLOT: OnceLock<Arc<ExportSlot>> = OnceLock::new();
    if !platform::supports_file_export() {
        return Ok(ClipboardExport::Unsupported);
    }
    let Some(runtime) = app.try_state::<Arc<ClipboardRuntime>>() else {
        return Ok(ClipboardExport::WriteFailed);
    };
    let runtime = Arc::clone(&runtime);
    let protected = crate::commands::file_workspace::protected_dirs(&app);
    let before = platform::current_sequence();
    let slot = Arc::clone(SLOT.get_or_init(|| Arc::new(ExportSlot::default())));
    Ok(tauri::async_runtime::spawn_blocking(move || {
        dispatch(&slot, EXPORT_DEADLINE, move || {
            let write = |payload: &crate::clipboard::platform::ClipboardPayload| {
                platform::write_files_guarded_notifying(
                    payload,
                    platform::WriteGuard::Sequence(before),
                    &runtime.self_write,
                    cut,
                )
            };
            if cut {
                export_paths_cut(&paths, &protected, write)
            } else {
                export_paths(&paths, &protected, write)
            }
        })
    })
    .await
    .map_err(|_| AppError::Unavailable("桌面文件剪贴板写入任务失败".into()))?)
}

/// 桌面舱系统状态（CPU / 内存 / 系统盘占用）；只在舱打开时由页面按 ≥2 秒调用。
#[tauri::command]
pub fn desktop_layer_metrics(window: tauri::Window) -> AppResult<CabinMetrics> {
    assert_allowed(&window, CABIN_WINDOWS, "读取系统状态")?;
    Ok(desktop_layer::metrics::collect())
}

/// 当月到期任务（复用既有任务查询，不新增数据表）。
#[tauri::command]
pub fn desktop_layer_agenda(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    month: Option<String>,
) -> AppResult<CabinAgenda> {
    assert_allowed(&window, CABIN_WINDOWS, "读取待办")?;
    agenda::cabin_agenda(db.inner(), month.as_deref())
}

/// 从桌面舱或桌面壳层开始菜单打开/聚焦工作台并投递结构化导航（复用统一导航队列与回执协议）。
#[tauri::command]
pub async fn desktop_layer_open_in_workbench(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    target: WorkbenchNavTarget,
    request_id: Option<i64>,
) -> AppResult<WorkbenchOpenResult> {
    assert_allowed(&window, WORKBENCH_OPEN_WINDOWS, "打开工作台")?;
    let target = normalize_workbench_target(Some(target))?;
    let (created, request_id) = open_or_focus_workbench(
        &app,
        db.inner(),
        None,
        Some(target),
        request_id,
        OpenReveal::Immediate,
    )?;
    Ok(WorkbenchOpenResult {
        request_id: request_id.unwrap_or(0),
        created,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_settings_and_layer_windows_are_whitelisted() {
        let all = [SETTINGS_WINDOWS, LAYER_WINDOWS, CABIN_WINDOWS, PROMPT_WINDOWS].concat();
        for label in ["workspace", "main", LAYER_LABEL, CABIN_LABEL, PROMPT_LABEL] {
            assert!(all.contains(&label));
        }
        assert!(SETTINGS_WINDOWS.contains(&"workspace"));
        assert!(!SETTINGS_WINDOWS.contains(&LAYER_LABEL));
        assert!(!SETTINGS_WINDOWS.contains(&CABIN_LABEL));
        assert!(!all.contains(&"desktop-layer-unknown"));
    }

    #[test]
    fn layer_and_cabin_privileges_stay_separate() {
        // 启停与接管只归设置页；开舱归桌面层与设置页（挂载失败退化入口）；
        // 桌面文件只读枚举归桌面舱与桌面层（接管后层内渲染图标）。
        assert!(SETTINGS_WINDOWS.contains(&"workspace"));
        assert!(SETTINGS_WINDOWS.contains(&"main"));
        assert!(LAYER_WINDOWS.contains(&LAYER_LABEL));
        assert!(!LAYER_WINDOWS.contains(&CABIN_LABEL));
        assert!(CABIN_WINDOWS.contains(&CABIN_LABEL));
        assert!(!CABIN_WINDOWS.contains(&LAYER_LABEL));
        let openers = [SETTINGS_WINDOWS, LAYER_WINDOWS].concat();
        assert!(openers.contains(&"main"));
        assert!(openers.contains(&LAYER_LABEL));
        assert!(!openers.contains(&CABIN_LABEL));
        let desktop_readers = [CABIN_WINDOWS, LAYER_WINDOWS].concat();
        assert!(desktop_readers.contains(&CABIN_LABEL));
        assert!(desktop_readers.contains(&LAYER_LABEL));
        assert!(!desktop_readers.contains(&"main"));
        // 重命名输入窗口只归自己：桌面层不能替它提交，它也不能直接开新窗口。
        assert!(PROMPT_WINDOWS.contains(&PROMPT_LABEL));
        assert!(!PROMPT_WINDOWS.contains(&LAYER_LABEL));
        assert!(!LAYER_WINDOWS.contains(&PROMPT_LABEL));
    }

    #[test]
    fn only_workbench_open_command_whitelists_shell_menu() {
        // 开始菜单只获得「打开工作台」权限，桌面层其余命令仍只允许桌面层窗口。
        let menu = crate::desktop_shell::windows::MENU_LABEL;
        assert!(WORKBENCH_OPEN_WINDOWS.contains(&CABIN_LABEL));
        assert!(WORKBENCH_OPEN_WINDOWS.contains(&menu));
        assert!(!CABIN_WINDOWS.contains(&menu));
        assert!(!LAYER_WINDOWS.contains(&menu));
        assert!(!SETTINGS_WINDOWS.contains(&menu));
        assert!(!PROMPT_WINDOWS.contains(&menu));
    }

    #[test]
    fn scene_parse_rejects_unknown_values() {
        for value in ["daily", "coding", "writing", "focus"] {
            assert!(Scene::parse(value).is_some());
        }
        assert!(Scene::parse("dark").is_none());
        assert!(Scene::parse("").is_none());
    }
}
