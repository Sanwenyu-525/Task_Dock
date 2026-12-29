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
    self, close_cabin_for_intent, open_cabin, DesktopLayerStatus, Scene, CABIN_LABEL, LAYER_LABEL, PROMPT_LABEL,
};
use crate::error::{AppError, AppResult};
use crate::project_workspace_window::{
    normalize_workbench_target, open_or_focus_workbench, OpenReveal, WorkbenchNavTarget,
    WorkbenchOpenResult,
};

pub mod desktop_clipboard;
pub mod desktop_drawer;
pub mod desktop_note;
pub mod desktop_view;

/// 设置页所属窗口：可读状态、启停、隐身、切场景。
const SETTINGS_WINDOWS: &[&str] = &["workspace", "main"];
/// 桌面层窗口：可读状态、隐身/恢复、切场景、切换接管图标、开舱。
const LAYER_WINDOWS: &[&str] = &[LAYER_LABEL];
/// 桌面壳层 Dock 窗口：可读状态、开合桌面舱（桌面舱入口并入任务栏 Dock）。
const DOCK_WINDOWS: &[&str] = &[crate::desktop_shell::windows::DOCK_LABEL];
/// 桌面舱窗口：可读状态、切场景、收起舱、读取舱数据与打开工作台。
const CABIN_WINDOWS: &[&str] = &[CABIN_LABEL];
/// 允许打开/聚焦工作台并投递导航的窗口：桌面舱、桌面层状态面板（待办标题跳转），
/// 以及需要跳转搜索结果的桌面壳层开始菜单。
const WORKBENCH_OPEN_WINDOWS: &[&str] = &[
    CABIN_LABEL,
    LAYER_LABEL,
    crate::desktop_shell::windows::MENU_LABEL,
];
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

/// 分区白名单解析：非法值按 None 忽略（不报错），保持旧调用方行为不变。
pub fn parse_zone(raw: Option<String>) -> Option<String> {
    let value = raw?.trim().to_string();
    match value.as_str() {
        "dev" | "docs" | "apps" | "inbox" => Some(value),
        _ => None,
    }
}

/// 直达面板白名单解析：允许 `note` 与 `shelf`（暂存托盘）；其余按 None 忽略。
pub fn parse_panel(raw: Option<String>) -> Option<String> {
    match raw.as_deref().map(str::trim) {
        Some("note") => Some("note".to_string()),
        Some("shelf") => Some("shelf".to_string()),
        _ => None,
    }
}

#[tauri::command]
pub async fn desktop_layer_status(
    app: AppHandle,
    window: tauri::Window,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[SETTINGS_WINDOWS, LAYER_WINDOWS, CABIN_WINDOWS, DOCK_WINDOWS].concat(),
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

// Same strict packaged/dev application origin boundary as the lifecycle
// receipt query. Labels alone do not establish the trusted document origin.
fn trusted_legacy_origin(actual: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    if !actual.username().is_empty() || actual.password().is_some() { return false; }
    if actual.port().is_none() && matches!((actual.scheme(), actual.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))) { return true; }
    dev_url.is_some_and(|dev| matches!(actual.scheme(), "http" | "https")
        && matches!(dev.scheme(), "http" | "https") && dev.username().is_empty() && dev.password().is_none()
        && actual.origin() == dev.origin())
}

fn require_legacy_webview(webview: &tauri::Webview) -> AppResult<()> {
    if !SETTINGS_WINDOWS.contains(&webview.label()) { return Err(AppError::Forbidden("旧图标恢复确认仅允许工作台".into())); }
    let actual = webview.url().map_err(|_| AppError::Forbidden("无法核实工作台来源".into()))?;
    let config = webview.app_handle().config();
    let dev = if tauri::is_dev() { config.build.dev_url.as_ref() } else { None };
    if !trusted_legacy_origin(&actual, dev) { return Err(AppError::Forbidden("旧图标恢复确认仅允许可信工作台来源".into())); }
    Ok(())
}

#[tauri::command]
pub async fn desktop_layer_set_take_over_icons(
    app: AppHandle,
    window: tauri::Window,
    webview: tauri::Webview,
    db: State<'_, Arc<Db>>,
    enabled: bool,
    legacy_acknowledgement: Option<String>,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[SETTINGS_WINDOWS, LAYER_WINDOWS].concat(),
        "接管桌面图标",
    )?;
    if legacy_acknowledgement.is_some() {
        assert_allowed(&window, SETTINGS_WINDOWS, "确认旧图标恢复记录")?;
        require_legacy_webview(&webview)?;
    }
    desktop_layer::set_take_over_icons(app, db.inner().clone(), enabled, legacy_acknowledgement).await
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

/// 打开桌面舱（桌面层窗口：搜索入口 / 分区胶囊；任务栏 Dock 窗口：桌面舱入口；
/// 设置页窗口：挂载失败退化形态入口）。`zone` 定位分区，`panel` 直达面板；
/// 非法值忽略，不传时保持旧行为。
#[tauri::command]
pub fn desktop_layer_open_cabin(
    app: AppHandle,
    window: tauri::Window,
    focus_search: Option<bool>,
    zone: Option<String>,
    panel: Option<String>,
    db: State<'_, Arc<Db>>,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[SETTINGS_WINDOWS, LAYER_WINDOWS, DOCK_WINDOWS].concat(),
        "打开桌面舱",
    )?;
    let reason = if window.label() == LAYER_LABEL {
        "layer"
    } else if window.label() == crate::desktop_shell::windows::DOCK_LABEL {
        "dock"
    } else {
        "settings"
    };
    let target = if zone.as_ref().is_some_and(|id| id.trim().starts_with("custom-")) {
        let id = zone.unwrap().trim().to_owned();
        desktop_files::validate_live_partition(db.inner(), &id)?;
        Some(id)
    } else { parse_zone(zone) };
    open_cabin(
        &app,
        focus_search.unwrap_or(false),
        reason,
        target,
        parse_panel(panel),
    )
    .map_err(AppError::Unavailable)?;
    Ok(desktop_layer::status(&app))
}

/// 收起桌面舱（舱内关闭按钮 / Esc / 失焦兜底）。
#[tauri::command]
pub fn desktop_layer_close_cabin(
    app: AppHandle,
    window: tauri::Window,
    expected_intent_revision: Option<String>,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[LAYER_WINDOWS, CABIN_WINDOWS, DOCK_WINDOWS].concat(),
        "收起桌面舱",
    )?;
    close_cabin_for_intent(&app, "ui", expected_intent_revision.as_deref()).map_err(AppError::Unavailable)?;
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
        // 快速抽屉是只读预览窗口，打开时自行拉取分区图标预览，需与舱/层同口径只读。
        &[CABIN_WINDOWS, LAYER_WINDOWS, &[super::drawer::DRAWER_LABEL]].concat(),
        "读取桌面文件",
    )?;
    desktop_files::collect_desktop_files(db.inner()).await
}

/// 替换桌面分区手动归类 override（整表校验通过才写入；传空 map 即清除全部）。
#[tauri::command]
pub async fn desktop_layer_zone_overrides_replace(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    overrides: std::collections::HashMap<String, String>,
    expected_revision: Option<String>,
    contract_version: Option<u8>,
) -> AppResult<DesktopFiles> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "修改桌面分区归类",
    )?;
    let result = desktop_files::replace_zone_overrides(db.inner(), overrides, expected_revision.as_deref(), contract_version).await?;
    if result.changed { desktop_layer::emit_settings_changed(&app, &[desktop_files::ZONE_OVERRIDES_KEY]); }
    Ok(result.files)
}

/// Create/rename/delete a view partition under its exact catalog+assignment CAS.
/// No physical file is moved or removed.
#[tauri::command]
pub async fn desktop_layer_partition_mutate(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    expected_revision: String,
    operation: desktop_files::DesktopPartitionMutation,
) -> AppResult<desktop_files::DesktopPartitionWrite> {
    assert_allowed(&window, &[CABIN_WINDOWS, LAYER_WINDOWS].concat(), "管理桌面分区")?;
    let deleted = match &operation {
        desktop_files::DesktopPartitionMutation::Delete { id } => Some(id.clone()),
        _ => None,
    };
    let result = desktop_files::mutate_partition(db.inner(), &expected_revision, operation).await?;
    if result.changed {
        desktop_layer::emit_settings_changed(&app, &[desktop_files::ZONE_OVERRIDES_KEY]);
        if deleted.as_deref().is_some_and(|id| super::drawer::current_state().zone.as_deref() == Some(id)) {
            // Native UI lifecycle is outside the SQLite transaction. A read-back will
            // also reject an obsolete drawer target; do not report a failed write.
            let _ = super::drawer::hide_drawer(&app, "partition_deleted");
        }
    }
    Ok(result)
}

/// 替换桌面图标手动排序（整表校验通过才写入；传空数组即恢复默认顺序）。
#[tauri::command]
pub async fn desktop_layer_item_order_replace(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    order: Vec<String>,
    expected_revision: Option<String>,
    intent: Option<desktop_files::DesktopOrderIntent>,
    expected_zone_revision: Option<String>,
    contract_version: Option<u8>,
) -> AppResult<DesktopFiles> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "修改桌面图标顺序",
    )?;
    let result = desktop_files::replace_item_order(db.inner(), order, expected_revision.as_deref(), intent,
        expected_zone_revision.as_deref(), contract_version).await?;
    if result.changed { desktop_layer::emit_settings_changed(&app, &[desktop_files::ITEM_ORDER_KEY]); }
    Ok(result.files)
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

/// 桌面舱 / 桌面层状态面板的系统状态（CPU / 内存 / 系统盘占用）；只在面板可见且桌面前台时由页面按 ≥2.5 秒调用。
#[tauri::command]
pub fn desktop_layer_metrics(window: tauri::Window) -> AppResult<CabinMetrics> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "读取系统状态",
    )?;
    Ok(desktop_layer::metrics::collect())
}

/// 当月到期任务（复用既有任务查询，不新增数据表）；桌面层状态面板读取今日待办同样放行。
#[tauri::command]
pub fn desktop_layer_agenda(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    month: Option<String>,
) -> AppResult<CabinAgenda> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "读取待办",
    )?;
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
    fn legacy_confirmation_origin_rejects_remote_custom_scheme_and_wrong_dev_port() {
        let url=|value:&str| tauri::Url::parse(value).unwrap();
        assert!(trusted_legacy_origin(&url("http://tauri.localhost/settings"),None));
        assert!(trusted_legacy_origin(&url("tauri://localhost"),None));
        assert!(!trusted_legacy_origin(&url("https://tauri.localhost.evil.test"),None));
        assert!(!trusted_legacy_origin(&url("taskdock://localhost"),None));
        assert!(!trusted_legacy_origin(&url("http://user@tauri.localhost"),None));
        assert!(!trusted_legacy_origin(&url("http://tauri.localhost:5555"),None));
        let dev=url("http://localhost:1420");
        assert!(trusted_legacy_origin(&url("http://localhost:1420/settings"),Some(&dev)));
        assert!(!trusted_legacy_origin(&url("http://localhost:1421"),Some(&dev)));
        assert!(!trusted_legacy_origin(&url("http://localhost:1420"),None));
    }

    #[test]
    fn only_settings_and_layer_windows_are_whitelisted() {
        let all = [
            SETTINGS_WINDOWS,
            LAYER_WINDOWS,
            CABIN_WINDOWS,
            DOCK_WINDOWS,
            PROMPT_WINDOWS,
        ]
        .concat();
        for label in [
            "workspace",
            "main",
            LAYER_LABEL,
            CABIN_LABEL,
            crate::desktop_shell::windows::DOCK_LABEL,
            PROMPT_LABEL,
        ] {
            assert!(all.contains(&label));
        }
        assert!(SETTINGS_WINDOWS.contains(&"workspace"));
        assert!(!SETTINGS_WINDOWS.contains(&LAYER_LABEL));
        assert!(!SETTINGS_WINDOWS.contains(&CABIN_LABEL));
        assert!(!all.contains(&"desktop-layer-unknown"));
    }

    #[test]
    fn layer_cabin_and_dock_privileges_stay_separate() {
        // 启停桌面层只归设置页；接管图标可由设置页与桌面层顶栏切换（两处都经确认/显式动作）；
        // 开舱归桌面层、任务栏 Dock 与设置页（挂载失败退化入口）；
        // 桌面文件只读枚举归桌面舱与桌面层（接管后层内渲染图标）。
        assert!(SETTINGS_WINDOWS.contains(&"workspace"));
        assert!(SETTINGS_WINDOWS.contains(&"main"));
        assert!(LAYER_WINDOWS.contains(&LAYER_LABEL));
        let takeover_switchers = [SETTINGS_WINDOWS, LAYER_WINDOWS].concat();
        assert!(takeover_switchers.contains(&"workspace"));
        assert!(takeover_switchers.contains(&LAYER_LABEL));
        assert!(!SETTINGS_WINDOWS.contains(&LAYER_LABEL));
        let enable_only = SETTINGS_WINDOWS;
        assert!(enable_only.contains(&"workspace"));
        assert!(!enable_only.contains(&LAYER_LABEL));
        assert!(!LAYER_WINDOWS.contains(&CABIN_LABEL));
        assert!(CABIN_WINDOWS.contains(&CABIN_LABEL));
        assert!(!CABIN_WINDOWS.contains(&LAYER_LABEL));
        let dock_label = crate::desktop_shell::windows::DOCK_LABEL;
        assert!(DOCK_WINDOWS.contains(&dock_label));
        assert!(!SETTINGS_WINDOWS.contains(&dock_label));
        assert!(!LAYER_WINDOWS.contains(&dock_label));
        assert!(!CABIN_WINDOWS.contains(&dock_label));
        let openers = [SETTINGS_WINDOWS, LAYER_WINDOWS, DOCK_WINDOWS].concat();
        assert!(openers.contains(&"main"));
        assert!(openers.contains(&LAYER_LABEL));
        assert!(openers.contains(&dock_label));
        assert!(!openers.contains(&CABIN_LABEL));
        let closers = [LAYER_WINDOWS, CABIN_WINDOWS, DOCK_WINDOWS].concat();
        assert!(closers.contains(&LAYER_LABEL));
        assert!(closers.contains(&dock_label));
        assert!(!closers.contains(&"main"));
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
    fn layer_window_can_read_metrics_agenda_and_open_workbench() {
        // 桌面层状态面板：今日待办、系统状态、待办标题跳转工作台，均放行桌面层窗口。
        let metrics_readers = [CABIN_WINDOWS, LAYER_WINDOWS].concat();
        assert!(metrics_readers.contains(&LAYER_LABEL));
        let agenda_readers = [CABIN_WINDOWS, LAYER_WINDOWS].concat();
        assert!(agenda_readers.contains(&LAYER_LABEL));
        assert!(WORKBENCH_OPEN_WINDOWS.contains(&LAYER_LABEL));
        // 桌面舱不获得设置页启停权限。
        assert!(!SETTINGS_WINDOWS.contains(&LAYER_LABEL));
    }

    #[test]
    fn zone_and_panel_parse_keep_whitelist() {
        for value in ["dev", "docs", "apps", "inbox"] {
            assert_eq!(parse_zone(Some(value.to_string())), Some(value.to_string()));
        }
        for value in ["", "desk", "DEV", "todo", "note"] {
            assert!(parse_zone(Some(value.to_string())).is_none());
        }
        assert!(parse_zone(None).is_none());
        assert_eq!(parse_panel(Some("note".into())), Some("note".into()));
        assert_eq!(parse_panel(Some("shelf".into())), Some("shelf".into()));
        for value in ["", "cabin", "NOTE", "zone"] {
            assert!(parse_panel(Some(value.to_string())).is_none());
        }
        assert!(parse_panel(None).is_none());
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
