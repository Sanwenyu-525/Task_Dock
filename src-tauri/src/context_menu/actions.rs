//! 右键菜单动作：菜单项业务分支、极简标签动作转发与回执、最新设置快照。
//!
//! 与原托盘 `on_menu_event` 一一对应，复用同一批 inner 函数
//! （`apply_mode_inner` / `set_autostart_inner` / `request_exit`），不创建第二份
//! 状态源；**失败保留菜单并返回可读原因，成功才收菜单**（不静默失败、不虚假成功）。
//! 极简标签的动作只转发给主窗，等待**真实事务结果**，不复制吸附状态机。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::{hide, TAB_ACTION_EVENT};
use crate::db::Db;
use crate::project_workspace_window;

/// 等待主窗事务结果的上限。
///
/// 覆盖：引擎忙等（1s）+ Edge Tab 恢复过渡（300ms）+ 拖动终态收口（≤2s）+
/// 尺寸/区域回读与稳定性复核。超时即明确失败（菜单保留并提示），
/// 不把「仍在执行」提前当成成功。
const TAB_ACTION_TIMEOUT: Duration = Duration::from_secs(8);
/// 在途标签菜单动作计数：期间抑制失焦自动关闭，否则失败反馈会被藏进
/// 已隐藏的菜单窗口（用户视角就是「点了没反应」）。成功后仍由动作路径隐藏。
static TAB_ACTION_IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);
/// 菜单动作请求 id（单调，用于把主窗结果对回等待中的命令）。
static NEXT_TAB_ACTION_ID: AtomicU64 = AtomicU64::new(1);

/// 下发给主窗的动作请求：`id` 必须随结果原样带回。
#[derive(Clone, Debug, Serialize)]
struct TabActionRequest {
    id: u64,
    action: String,
}

/// 主窗回传的事务结果。
#[derive(Debug)]
struct TabActionOutcome {
    ok: bool,
    error: Option<String>,
}

/// 等待中的动作请求。oneshot 一对一：结果只能兑现一次，重复回执被忽略。
fn pending_tab_actions(
) -> &'static Mutex<HashMap<u64, tokio::sync::oneshot::Sender<TabActionOutcome>>> {
    static PENDING: OnceLock<Mutex<HashMap<u64, tokio::sync::oneshot::Sender<TabActionOutcome>>>> =
        OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

fn take_pending_tab_action(id: u64) -> Option<tokio::sync::oneshot::Sender<TabActionOutcome>> {
    pending_tab_actions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
}

/// 兑现一条等待中的动作结果；返回 false 表示 id 不存在/已兑现（重复回执）。
fn complete_tab_action(id: u64, ok: bool, error: Option<String>) -> bool {
    let Some(tx) = take_pending_tab_action(id) else {
        return false;
    };
    tx.send(TabActionOutcome {
        error: error.filter(|e| !e.trim().is_empty()),
        ok,
    })
    .is_ok()
}

/// 在途守卫：Drop 时递减，任何提前返回都不会漏减。
struct TabActionInflight;

impl TabActionInflight {
    fn new() -> Self {
        TAB_ACTION_IN_FLIGHT.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for TabActionInflight {
    fn drop(&mut self) {
        TAB_ACTION_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
    }
}

/// 当前在途的标签菜单动作数（失焦延迟关闭据此跳过，避免把失败反馈藏进不可见窗口）。
pub(super) fn tab_actions_in_flight() -> usize {
    TAB_ACTION_IN_FLIGHT.load(Ordering::SeqCst)
}

/// 转发一次标签菜单动作并等待主窗事务结果。
///
/// - 主窗不存在/emit 失败 → 立即失败，不假装成功；
/// - 主窗收到但不回执（入口缺失、事件丢失）→ 8s 超时后明确失败；
/// - 主窗回传 ok → 只有事务真正提交才可能得到该结果（主窗侧 `restoreTab` /
///   `formSwitch` / `undock` 都解析真实返回）。
async fn run_tab_action(app: &AppHandle, action: String) -> Result<(), String> {
    if app.get_webview_window("main").is_none() {
        return Err("主窗口未就绪，操作未执行".to_string());
    }
    let id = NEXT_TAB_ACTION_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = tokio::sync::oneshot::channel();
    pending_tab_actions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, tx);
    let _inflight = TabActionInflight::new();
    if let Err(e) = app.emit_to("main", TAB_ACTION_EVENT, TabActionRequest { id, action }) {
        take_pending_tab_action(id);
        tracing::warn!("转发极简标签菜单动作失败: {e}");
        return Err("主窗口未就绪，操作未执行".to_string());
    }
    match tokio::time::timeout(TAB_ACTION_TIMEOUT, rx).await {
        Ok(Ok(outcome)) if outcome.ok => Ok(()),
        Ok(Ok(outcome)) => Err(outcome
            .error
            .unwrap_or_else(|| "操作未完成，请重试".to_string())),
        Ok(Err(_)) => Err("主窗口未响应，操作结果未知".to_string()),
        Err(_) => {
            take_pending_tab_action(id);
            tracing::warn!("极简标签菜单动作等待主窗结果超时: id={id}");
            Err("操作超时，窗口可能未完成切换".to_string())
        }
    }
}

/// 动作执行结果（v0.6 整改）：成功回传**最新设置快照**（菜单据此渲染勾选态，
/// 不做乐观更新）并隐藏菜单；失败返回可读原因并保留菜单展示行内反馈 ——
/// 主题/自启动失败时不会广播成功状态，也不会显示虚假成功。
#[derive(Debug, Serialize)]
pub struct MenuActionResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<MenuSnapshot>,
}

/// 菜单勾选态所需的最小设置快照（与前端 items.ts 的 MenuSnapshot 对应）。
#[derive(Debug, Serialize)]
pub struct MenuSnapshot {
    pub mode: String,
    pub theme: String,
    pub autostart: bool,
    pub visual_preset: String,
    /// 边缘吸附展示形态：capsule | full
    pub snap_display_mode: String,
}

fn read_snapshot(db: &Db) -> Option<MenuSnapshot> {
    crate::db::Settings::load(db).ok().map(|s| MenuSnapshot {
        mode: s.mode,
        theme: s.theme,
        autostart: s.autostart,
        visual_preset: s.visual_preset,
        snap_display_mode: s.snap_display_mode,
    })
}

fn ok_result(db: &Db) -> MenuActionResult {
    MenuActionResult {
        ok: true,
        error: None,
        snapshot: read_snapshot(db),
    }
}

fn err_result(db: &Db, message: String) -> MenuActionResult {
    // 失败也回传**当前真实快照**：菜单不得显示虚假的勾选状态
    MenuActionResult {
        ok: false,
        error: Some(message),
        snapshot: read_snapshot(db),
    }
}

/// 菜单项动作：与前端 items.ts 的 action 字符串一一对应（命令入口在 `mod.rs`）。
/// **成功才隐藏菜单**：失败保留菜单展示行内反馈（前端 role=alert）——
/// 若先隐藏，反馈就渲染在不可见窗口里，用户视角是「按了没反应」的静默失败。
pub(super) async fn perform_menu_action(app: &AppHandle, action: String) -> MenuActionResult {
    // async command 的 future 必须是 'static：`State<'_, T>` 是借用参数，
    // 不能出现在命令签名里。命令层从 AppHandle 取一次并立即克隆 Arc，
    // 守卫在任何 await 之前释放。
    let db = std::sync::Arc::clone(app.state::<std::sync::Arc<Db>>().inner());
    let result = match action.as_str() {
        "show" => {
            crate::toggle_main(app);
            ok_result(&db)
        }
        "show-capsule" => match crate::commands::system::show_capsule_inner(app) {
            Ok(()) => ok_result(&db),
            Err(error) => err_result(&db, error.to_string()),
        },
        "quick-add" => {
            let target = project_workspace_window::WorkbenchNavTarget {
                tab: "tasks".to_string(),
                sub: Some("new-task".to_string()),
                ..Default::default()
            };
            match project_workspace_window::open_workbench_target_with_result(app, Some(target))
                .await
            {
                Ok(()) => ok_result(&db),
                Err(error) => err_result(&db, error),
            }
        }
        // 托盘右键入口：热键被占用/不可用时仍能打开快速捕获窗口（不创建新窗口实例）。
        "quick-capture" => {
            crate::quick_capture::toggle(app);
            ok_result(&db)
        }
        // 桌面舱入口：桌面层未挂载（退化形态）时也能从托盘呼出。
        "desktop-cabin" => match crate::desktop_layer::toggle_cabin(app, "tray") {
            Ok(()) => ok_result(&db),
            Err(error) => err_result(&db, error),
        },
        "mode:minimal" | "mode:compact" | "mode:full" | "snap-form:full" => {
            match project_workspace_window::open_or_focus_workbench_with_result(app).await {
                Ok(()) => ok_result(&db),
                Err(e) => {
                    tracing::warn!("切换显示模式失败: {e}");
                    err_result(&db, format!("切换显示模式失败：{e}"))
                }
            }
        }
        "theme:light" | "theme:dark" | "theme:system" => {
            let theme = action.trim_start_matches("theme:").to_string();
            // 只有持久化成功才广播 theme-changed（主窗与弹窗才应用新主题）
            match db.set_setting("theme", serde_json::json!(theme)) {
                Ok(()) => {
                    let _ = app.emit("theme-changed", theme);
                    ok_result(&db)
                }
                Err(e) => {
                    tracing::warn!("切换主题失败（不广播 theme-changed）: {e}");
                    err_result(&db, format!("切换主题失败：{e}"))
                }
            }
        }
        // 边缘吸附方式：只持久化偏好并广播；主窗口引擎负责原地切换（浮动窗口不移动）。
        "snap-form:capsule" => {
            let form = "capsule".to_string();
            match crate::commands::settings::validate_setting(
                "snap_display_mode",
                &serde_json::json!(form),
            ) {
                Ok(()) => match db.set_setting("snap_display_mode", serde_json::json!(form)) {
                    Ok(()) => {
                        let _ = app.emit("snap-form-changed", form);
                        ok_result(&db)
                    }
                    Err(e) => {
                        tracing::warn!("切换边缘吸附方式失败: {e}");
                        err_result(&db, format!("切换边缘吸附方式失败：{e}"))
                    }
                },
                Err(e) => err_result(&db, e.to_string()),
            }
        }
        "autostart" => {
            let current = db
                .get_setting("autostart")
                .ok()
                .flatten()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            match crate::commands::system::set_autostart_inner(app, &db, !current) {
                Ok(_) => ok_result(&db),
                Err(e) => {
                    tracing::warn!("切换开机自启动失败: {e}");
                    err_result(&db, format!("切换开机自启动失败：{e}"))
                }
            }
        }
        "quit" => {
            tracing::info!("TRAY_RIGHT_QUIT");
            crate::request_exit(app);
            ok_result(&db)
        }
        // 打开完整工作台（2026-11-22）：直接走与启动/第二实例同一条统一创建
        // 入口（`open_or_focus_workbench_with_result`），不再绕道主窗转发——
        // 旧实现要求主窗口存在，主窗未就绪时托盘菜单会误报失败。等待真实
        // 事务结果，成功才收菜单；失败保留菜单展示行内原因。
        "open-workbench" => {
            match project_workspace_window::open_or_focus_workbench_with_result(app).await {
                Ok(()) => ok_result(&db),
                Err(message) => {
                    tracing::warn!(%message, "打开完整工作台未完成");
                    err_result(&db, format!("打开完整工作台失败：{message}"))
                }
            }
        }
        // 极简标签三项：菜单只转发命令，吸附状态机与窗口几何全部留在主窗引擎
        // （`useEdgeSnap` 拥有唯一的恢复/展开/解除事务），这里不复制第二套业务逻辑。
        // **等待主窗事务的真实结果**：emit 成功只代表请求已送达，不代表窗口已切换。
        "tab:expand" | "tab:full" => {
            match project_workspace_window::open_or_focus_workbench_with_result(app).await {
                Ok(()) => ok_result(&db),
                Err(message) => err_result(&db, message),
            }
        }
        "tab:undock" => {
            let forwarded = action.trim_start_matches("tab:").to_string();
            match run_tab_action(app, forwarded).await {
                Ok(()) => ok_result(&db),
                Err(message) => {
                    tracing::warn!(%message, "极简标签菜单动作未完成");
                    err_result(&db, message)
                }
            }
        }
        other => {
            tracing::warn!("未知菜单动作: {other}");
            err_result(&db, format!("未知菜单动作：{other}"))
        }
    };
    // 失败路径必须保持菜单可见（行内反馈），成功才收起
    if result.ok {
        hide(app);
    }
    result
}

/// 主窗回传标签菜单动作的**真实事务结果**（与 `TAB_ACTION_EVENT` 的 id 对应）。
///
/// 只兑现一次：重复/迟到回执返回 false 被忽略；等待方已超时也不影响。
/// 不在这里隐藏菜单——结果会返回给 `perform_menu_action`，由它统一决定
/// 成功收起 / 失败保留并显示行内原因。
pub(super) fn complete_tab_action_result(id: u64, ok: bool, error: Option<String>) -> bool {
    complete_tab_action(id, ok, error)
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── 标签菜单动作结果回执（P2-2）──────────────────────────────

    #[test]
    fn tab_action_result_is_correlated_and_consumed_once() {
        // 主窗回执必须精确对回请求 id，且只能兑现一次：重复/迟到回执不得
        // 再唤醒等待方（否则同一动作可能被当成两次执行结果）。
        let id = 9_876_543_210;
        let (tx, mut rx) = tokio::sync::oneshot::channel();
        pending_tab_actions()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, tx);

        assert!(complete_tab_action(id, true, None));
        match rx.try_recv() {
            Ok(TabActionOutcome { ok, error }) => {
                assert!(ok);
                assert!(error.is_none());
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
        assert!(
            !complete_tab_action(id, false, Some("late".to_string())),
            "重复回执必须被忽略"
        );
    }

    #[test]
    fn tab_action_result_for_unknown_id_is_ignored() {
        assert!(!complete_tab_action(1_234_567_891, false, None));
    }

    #[test]
    fn tab_action_in_flight_counts_are_guarded() {
        // 在途守卫：进入 +1、Drop -1；失败路径提前返回也不会漏减，
        // 否则失焦关闭会被永久抑制（菜单永远不自动收起）。
        let before = tab_actions_in_flight();
        {
            let _guard = TabActionInflight::new();
            assert_eq!(tab_actions_in_flight(), before + 1);
        }
        assert_eq!(tab_actions_in_flight(), before);
    }
}
