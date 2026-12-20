//! 设置命令：主题/模式/窗口位置/接入参数。
//!
//! P1 修复：update_settings 旧实现不校验值（theme 可写成任意字符串、端口可写 99999、
//! 布尔可写字符串），非法值静默入库破坏运行时；未知键被静默忽略（假报成功）。
//! 现在逐键校验类型/范围/枚举，未知或非法键直接报校验错误。

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{Emitter, Manager, State};

use crate::db::{normalized_visual_preset, Db, Settings};
use crate::error::{AppError, AppResult};

/// 允许前端修改的设置键（白名单，防注入任意键）。
const ALLOWED_KEYS: &[&str] = &[
    "theme",
    "mode",
    "material",
    "visual_preset",
    // 已废弃（2026-11）：清透预设下线后不再读取；保留键以兼容旧前端/旧备份，
    // 不做破坏性删除。
    "clear_foreground",
    "snap_enabled",
    "snap_display_mode",
    // 工具面板宽度（CSS px，280–480）：停靠期拖拽调整，拖拽即设置入口
    "capsule_panel_width",
    // 桌面层：是否在桌面壁纸层显示胶囊（期望状态，运行态见 desktop_layer_status）
    "desktop_layer_enabled",
    // 桌面层：是否接管原生桌面图标视图（默认关，必须总开关已挂载；运行态见 desktop_layer_status）
    "desktop_layer_take_over_icons",
    // 桌面壳层（实验）：期望状态与 Win 键钩子开关
    "desktop_shell_enabled",
    "desktop_shell_win_key",
    "autostart",
    "hotkey_enabled",
    "http_enabled",
    "http_port",
    // Agent MCP Server（v37）：外部 MCP 客户端 loopback bridge 开关，默认关闭
    "mcp_server_enabled",
    // Agent 共享工作空间（v76）：目录、文件监听、本地 REST 开关与端口
    "agent_workspace_path",
    "agent_workspace_watch_enabled",
    "agent_api_enabled",
    "agent_api_port",
    // 手机接入（v0.16）：局域网配对与连接；默认关闭
    "mobile_sync_enabled",
    "mobile_sync_port",
    "mock_enabled",
    "notify_reminder",
    "notify_agent",
    "notify_muted",
    "notify_burst_max",
    "notify_rate_window_secs",
    "notify_done_aggregate",
    // Agent 异常（waiting/failed）隐藏态胶囊提示音（v0.6 异常变响）
    "agent_alert_sound",
    "overdue_grace_hours",
    "stale_run_minutes",
    // Agent 事件保留策略与性能诊断（设置页「数据与资源 / 诊断」可直接修改；
    // 缺失时 update_settings 会报“未知设置键”，诊断中心也会记录一次失败）
    "agent_event_retention_days",
    "agent_event_max_rows",
    "agent_event_archive",
    "perf_diagnostics_enabled",
    "auto_backup",
    "backup_retain_days",
    // 导航偏好（v0.4）
    "nav_prefer_focus",
    "nav_allow_launch",
    "nav_fallback",
    "nav_remember_window",
    "nav_default_browser",
    "life_default_currency",
    "nav_workspace_max",
    // 本地结构化状态（窗口记忆：类名+标题，不含 HWND）
    "nav_window_memory",
    // 模块独立启停（v0.5.2）
    "workspace_enabled",
    "actions_enabled",
    // 行动中心临时暂停（只停自动聚合；长期停用仍是 actions_enabled）
    "actions_paused",
    // 提醒调度暂停（提醒数据与通知历史不删除；暂停期间到期提醒保持未触发）
    "reminders_paused",
    // 智能剪贴板（v0.5）
    "clipboard_enabled",
    "clipboard_paused",
    "clipboard_capture_images",
    "clipboard_capture_files",
    "clipboard_capture_html",
    "clipboard_auto_group",
    "clipboard_group_window_secs",
    "clipboard_retention_days",
    "clipboard_export_retention_days",
    "clipboard_export_auto_purge",
    "clipboard_max_items",
    "clipboard_max_storage_mb",
    "clipboard_exclude_apps",
    "clipboard_paste_interval_ms",
    "clipboard_paste_interval_image_ms",
    "clipboard_paste_interval_html_ms",
    "clipboard_paste_interval_files_ms",
    "clipboard_sensitive_filter",
    "clipboard_encrypt_history",
    "clipboard_ocr_auto",
    // 全局快速捕获（v0.7）：上次选择的捕获类型
    "quick_capture_last_type",
    // 文件暂存架（v0.8）：过期清理与配额
    "shelf_auto_cleanup_enabled",
    "shelf_retention_days",
    "shelf_max_storage_mb",
    // 暂存架可选收集规则（版本化 JSON）：默认关闭，只支持可逆动作
    "shelf_collect_rules",
    // 导航入口布局（v0.12）：完整面板 / 停靠胶囊各自的显隐与排序（版本化 JSON）
    "navigation_layout",
    // 统一工作台布局（U0）：上次路由 / 项目 / 右栏显隐 / 分栏宽度（版本化 JSON）
    "workbench_layout",
    // 文件工作区布局（多目录文件工作区）：分割树 / 标签 / 自定义模板（版本化 JSON，
    // 语义归一化由前端 filesWorkspace 持久化层负责，后端只做结构边界校验）
    "file_workspace_layouts",
    // 统一提示音 / 语音播报 / 本地语音缓存（v0.13）
    "audio_sound_enabled",
    "audio_sound_volume",
    "audio_sound_agent_started",
    "audio_sound_agent_done",
    "audio_sound_agent_waiting",
    "audio_sound_agent_failed",
    "audio_sound_agent_disconnected",
    "audio_sound_task_due",
    "audio_sound_reminder",
    "tts_enabled",
    "tts_voice_pack_enabled",
    "tts_voice_pack_id",
    "tts_voice_route",
    "tts_voice_id",
    "tts_voice_gender",
    "tts_volume",
    "tts_rate",
    "tts_speak_source",
    "tts_speak_title",
    "tts_agent_started",
    "tts_agent_done",
    "tts_agent_waiting",
    "tts_agent_failed",
    "tts_agent_disconnected",
    "tts_task_due",
    "tts_reminder",
    "tts_cache_enabled",
    "tts_cache_max_mb",
    // 开发工作台（2026-11）：当前关注的开发任务 ID（tasks.id 字符串；空 = 未设置）
    "workbench_current_task",
    // 开发工作台（2026-11）：当前关注的开发项目 ID（dev_projects.id；空 = 未设置）
    "workbench_current_project",
    // 项目工作空间（v49）：当前打开的工作空间项目 ID（workspace_projects.id；空 = 未设置）
    "workspace_active_project",
    // 全局工作篮（v79）：面板状态（可见/固定/宽度/形态/推荐开关），按窗口为键保存。
    // 只是界面偏好，不含任何工作篮正文或文件路径。
    "transfer_tray_state",
    // 主界面关闭行为（2026-11-22 关闭策略）：close_window（默认）| quit_app
    "window_close_behavior",
    // 工作台透视（2026-12）：开关 + 档位（soft | medium | deep）。纯工作台窗口
    // 的界面偏好，主窗口不消费（见 src/App.tsx 的 settings-changed 跳过名单）。
    "workbench_see_through_enabled",
    "workbench_see_through_level",
];

/// 跨窗口设置广播的修订号：单调递增，接收方可据此忽略倒序/重复的旧事件。
static SETTINGS_EVENT_REVISION: AtomicU64 = AtomicU64::new(1);

/// 广播载荷只含键名、来源与修订号，**绝不携带值**（避免令牌/语音包等泄露）。
fn settings_changed_payload(keys: Vec<String>, origin: &str, revision: u64) -> serde_json::Value {
    serde_json::json!({
        "keys": keys,
        "origin": origin,
        "revision": revision,
    })
}

fn enum_of(v: &serde_json::Value, key: &str, allowed: &[&str]) -> AppResult<()> {
    let s = v
        .as_str()
        .ok_or_else(|| AppError::Validation(format!("{} 必须是字符串", key)))?;
    if allowed.contains(&s) {
        Ok(())
    } else {
        Err(AppError::Validation(format!(
            "{} 只允许 {} 之一，收到 {:?}",
            key,
            allowed.join(" | "),
            s
        )))
    }
}

fn bool_of(v: &serde_json::Value, key: &str) -> AppResult<()> {
    v.as_bool()
        .map(|_| ())
        .ok_or_else(|| AppError::Validation(format!("{} 必须是布尔值", key)))
}

fn int_in_range(v: &serde_json::Value, key: &str, min: i64, max: i64) -> AppResult<()> {
    let n = v
        .as_i64()
        .ok_or_else(|| AppError::Validation(format!("{} 必须是整数", key)))?;
    if !(min..=max).contains(&n) {
        return Err(AppError::Validation(format!(
            "{} 必须在 {}..={} 之间，收到 {}",
            key, min, max, n
        )));
    }
    Ok(())
}

/// 主界面关闭行为是否为「退出整个应用」（quit_app）。
///
/// 关闭生命周期（主窗/工作台 CloseRequested、自绘 X）在 Rust 侧每次事件时
/// 单键读取：设置更新走同一条持久化管道，下次关闭立即生效。
/// 缺键（旧库）/读取失败/非法值一律按 `close_window` 处理，绝不猜默认以外的策略。
pub fn window_close_behavior_is_quit(db: &Db) -> bool {
    db.get_setting("window_close_behavior")
        .ok()
        .flatten()
        .and_then(|v| v.as_str().map(str::to_string))
        .map(|value| crate::db::normalized_window_close_behavior(&value) == "quit_app")
        .unwrap_or(false)
}

/// 单键校验：类型、范围、合法枚举值。
pub fn validate_setting(key: &str, v: &serde_json::Value) -> AppResult<()> {
    match key {
        "theme" => enum_of(v, key, &["system", "light", "dark"]),
        "mode" => enum_of(v, key, &["minimal", "compact", "full"]),
        "material" => enum_of(v, key, &["solid", "glass"]),
        // 2026-11 收口：只接受 frosted | dream-gradient；历史值在写入前由
        // `normalize_patch` 映射为 frosted，未知值仍直接报校验错误。
        "visual_preset" => enum_of(v, key, &["frosted", "dream-gradient"]),
        // 已废弃键：仍接受合法枚举，但前端不再读取/写入该值。
        "clear_foreground" => enum_of(v, key, &["auto", "dark", "light"]),
        // 边缘吸附展示形态：胶囊隐藏（默认）| 完整面板
        "snap_display_mode" => enum_of(v, key, &["capsule", "full"]),
        // 主界面关闭行为：关窗驻留托盘（默认）| 关闭入口统一退出整个应用
        "window_close_behavior" => enum_of(v, key, &["close_window", "quit_app"]),
        // 工作台透视档位：轻（80% 不透明）| 中（55%，默认）| 深（30%）
        "workbench_see_through_level" => enum_of(v, key, &["soft", "medium", "deep"]),
        // 工具面板宽度（CSS px）：与前端 PANEL_MIN/MAX_WIDTH_CSS、window_shape 同步
        "capsule_panel_width" => int_in_range(v, key, 280, 480),
        "snap_enabled"
        | "desktop_layer_enabled"
        | "desktop_layer_take_over_icons"
        | "desktop_shell_enabled"
        | "desktop_shell_win_key"
        | "autostart"
        | "hotkey_enabled"
        | "http_enabled"
        | "mcp_server_enabled"
        | "agent_workspace_watch_enabled"
        | "agent_api_enabled"
        | "mobile_sync_enabled"
        | "mock_enabled"
        | "notify_reminder"
        | "notify_agent"
        | "notify_muted"
        | "notify_done_aggregate"
        | "agent_alert_sound"
        | "agent_event_archive"
        | "perf_diagnostics_enabled"
        | "auto_backup"
        | "nav_prefer_focus"
        | "nav_allow_launch"
        | "nav_fallback"
        | "nav_remember_window"
        | "workspace_enabled"
        | "actions_enabled"
        | "actions_paused"
        | "reminders_paused"
        // 工作台透视开关（档位另走枚举校验）
        | "workbench_see_through_enabled"
        | "clipboard_enabled"
        | "clipboard_paused"
        | "clipboard_capture_images"
        | "clipboard_capture_files"
        | "clipboard_capture_html"
        | "clipboard_auto_group"
        | "clipboard_sensitive_filter"
        | "clipboard_encrypt_history"
        | "clipboard_export_auto_purge"
        | "clipboard_ocr_auto"
        // 统一提示音 / 语音播报 / 缓存（v0.13）
        | "audio_sound_enabled"
        | "audio_sound_agent_started"
        | "audio_sound_agent_done"
        | "audio_sound_agent_waiting"
        | "audio_sound_agent_failed"
        | "audio_sound_agent_disconnected"
        | "audio_sound_task_due"
        | "audio_sound_reminder"
        | "tts_enabled"
        | "tts_voice_pack_enabled"
        | "tts_speak_source"
        | "tts_speak_title"
        | "tts_agent_started"
        | "tts_agent_done"
        | "tts_agent_waiting"
        | "tts_agent_failed"
        | "tts_agent_disconnected"
        | "tts_task_due"
        | "tts_reminder"
        | "tts_cache_enabled" => bool_of(v, key),
        "audio_sound_volume" | "tts_volume" => int_in_range(v, key, 0, 100),
        "tts_rate" => int_in_range(v, key, 50, 200),
        "tts_cache_max_mb" => int_in_range(v, key, 1, 2048),
        "tts_voice_gender" => enum_of(v, key, &["auto", "female", "male"]),
        "tts_voice_route" => enum_of(v, key, &["auto", "system", "custom"]),
        "tts_voice_pack_id" => {
            let s = v
                .as_str()
                .ok_or_else(|| AppError::Validation("tts_voice_pack_id 必须是字符串".into()))?;
            if s.is_empty() || uuid::Uuid::parse_str(s).is_ok() {
                Ok(())
            } else {
                Err(AppError::Validation(
                    "tts_voice_pack_id 必须为空或有效语音包 ID".into(),
                ))
            }
        }
        // 系统语音唯一 ID 是自由字符串（Windows 生成的 ID），只做长度/控制字符边界校验
        "tts_voice_id" => {
            let s = v
                .as_str()
                .ok_or_else(|| AppError::Validation("tts_voice_id 必须是字符串".into()))?;
            if s.chars().count() > 256 {
                return Err(AppError::Validation("tts_voice_id 超过 256 字符".into()));
            }
            if s.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation("tts_voice_id 含非法控制字符".into()));
            }
            Ok(())
        }
        // Agent 工作空间目录：留空 = 数据目录下默认位置；否则必须是绝对路径。
        // 不做 canonicalize（目录可能尚未创建），但拒绝控制字符与超长路径。
        "agent_workspace_path" => {
            let s = v
                .as_str()
                .ok_or_else(|| AppError::Validation("agent_workspace_path 必须是字符串".into()))?;
            if s.chars().count() > 260 {
                return Err(AppError::Validation(
                    "agent_workspace_path 超过 260 字符".into(),
                ));
            }
            if s.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation(
                    "agent_workspace_path 含非法控制字符".into(),
                ));
            }
            if !s.is_empty() && !std::path::Path::new(s).is_absolute() {
                return Err(AppError::Validation(
                    "agent_workspace_path 必须是绝对路径或留空".into(),
                ));
            }
            Ok(())
        }
        // Agent REST 端口：与 http(47821)/手机接入(47822) 分段，仅本机监听。
        "agent_api_port" => int_in_range(v, key, 1024, 65535),
        "http_port" => int_in_range(v, key, 1, 65535),
        // 手机接入端口与 Agent 接入端口分开；绑定失败由状态命令如实回传。
        "mobile_sync_port" => int_in_range(v, key, 1024, 65535),
        "overdue_grace_hours" => int_in_range(v, key, 0, 24 * 60),
        "stale_run_minutes" => int_in_range(v, key, 1, 24 * 60),
        // Agent 事件保留：0 = 不按该维度清理；天数与行数上限与设置页输入范围一致。
        "agent_event_retention_days" => int_in_range(v, key, 0, 365),
        "agent_event_max_rows" => int_in_range(v, key, 0, 1_000_000_000),
        "notify_burst_max" => int_in_range(v, key, 1, 20),
        "notify_rate_window_secs" => int_in_range(v, key, 10, 3600),
        "backup_retain_days" => int_in_range(v, key, 1, 365),
        "nav_workspace_max" => int_in_range(v, key, 1, 20),
        "clipboard_group_window_secs" => int_in_range(v, key, 5, 600),
        "clipboard_retention_days" => int_in_range(v, key, 1, 3650),
        "clipboard_export_retention_days" => int_in_range(v, key, 1, 365),
        "clipboard_max_items" => int_in_range(v, key, 20, 50_000),
        "clipboard_max_storage_mb" => int_in_range(v, key, 16, 102_400),
        "clipboard_paste_interval_ms"
        | "clipboard_paste_interval_image_ms"
        | "clipboard_paste_interval_html_ms"
        | "clipboard_paste_interval_files_ms" => int_in_range(v, key, 100, 5_000),
        // 快速捕获上次选择的类型（与 store::KINDS 保持一致）
        "quick_capture_last_type" => enum_of(v, key, &["task", "idea", "text", "todo", "link"]),
        // 文件暂存架（v0.8）
        "shelf_auto_cleanup_enabled" => bool_of(v, key),
        "shelf_retention_days" => int_in_range(v, key, 1, 3650),
        "shelf_max_storage_mb" => int_in_range(v, key, 64, 102_400),
        // 排除名单：逗号/换行分隔的 exe 名或路径（长度受限、无控制字符注入）
        "clipboard_exclude_apps" => {
            let s = v.as_str().ok_or_else(|| {
                AppError::Validation("clipboard_exclude_apps 必须是字符串".into())
            })?;
            if s.chars().count() > 4096 {
                return Err(AppError::Validation(
                    "clipboard_exclude_apps 超过 4096 字符".into(),
                ));
            }
            if s.chars()
                .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t')
            {
                return Err(AppError::Validation(
                    "clipboard_exclude_apps 含非法控制字符".into(),
                ));
            }
            Ok(())
        }
        // 默认浏览器 app_key：指向 navigation_targets 的稳定身份（长度受限的自由字符串）
        "nav_default_browser" => {
            let s = v
                .as_str()
                .ok_or_else(|| AppError::Validation("nav_default_browser 必须是字符串".into()))?;
            if s.chars().count() > 512 {
                return Err(AppError::Validation("nav_default_browser 过长".into()));
            }
            Ok(())
        }
        // 生活记录默认货币：空（未配置）或三位 ISO 4217 字母代码。
        // 金额已填但货币为空时由命令层读取；空值必须让用户显式选择。
        "life_default_currency" => {
            let s = v.as_str().ok_or_else(|| {
                AppError::Validation("life_default_currency 必须是字符串".into())
            })?;
            let trimmed = s.trim();
            if !trimmed.is_empty()
                && (trimmed.len() != 3 || !trimmed.chars().all(|c| c.is_ascii_alphabetic()))
            {
                return Err(AppError::Validation(
                    "life_default_currency 必须是三位字母代码（如 CNY），或留空".into(),
                ));
            }
            Ok(())
        }
        // 开发工作台当前任务：tasks.id 的字符串形式（数字 ID 序列化，64 字符足够），
        // 空 = 未设置；不校验任务存在性（任务删除后保留原值，由前端读侧如实降级）
        "workbench_current_task" => {
            let s = v.as_str().ok_or_else(|| {
                AppError::Validation("workbench_current_task 必须是字符串".into())
            })?;
            if s.chars().count() > 64 {
                return Err(AppError::Validation(
                    "workbench_current_task 过长".into(),
                ));
            }
            if s.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation(
                    "workbench_current_task 含非法控制字符".into(),
                ));
            }
            Ok(())
        }
        // 开发工作台当前项目：dev_projects.id 的字符串形式（UUID，64 字符足够），
        // 空 = 未设置；不校验项目存在性（项目删除后保留原值，由前端读侧如实降级）
        "workbench_current_project" => {
            let s = v.as_str().ok_or_else(|| {
                AppError::Validation("workbench_current_project 必须是字符串".into())
            })?;
            if s.chars().count() > 64 {
                return Err(AppError::Validation(
                    "workbench_current_project 过长".into(),
                ));
            }
            if s.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation(
                    "workbench_current_project 含非法控制字符".into(),
                ));
            }
            Ok(())
        }
        // 项目工作空间当前项目：workspace_projects.id（UUID，64 字符足够），
        // 空 = 未设置；不校验存在性（项目删除后保留原值，由读侧如实降级）
        "workspace_active_project" => {
            let s = v.as_str().ok_or_else(|| {
                AppError::Validation("workspace_active_project 必须是字符串".into())
            })?;
            if s.chars().count() > 64 {
                return Err(AppError::Validation(
                    "workspace_active_project 过长".into(),
                ));
            }
            if s.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation(
                    "workspace_active_project 含非法控制字符".into(),
                ));
            }
            Ok(())
        }
        // 结构化本地状态（非用户偏好）：只验证是对象
        "window_rect" | "snap_state" | "nav_window_memory" => v
            .as_object()
            .map(|_| ())
            .ok_or_else(|| AppError::Validation(format!("{} 必须是 JSON 对象", key))),
        // 导航入口布局：结构边界校验（语义归一化/合并由前端注册中心负责）。
        // 拒绝超长列表与超长 ID，避免任意 JSON 灌入设置表。
        "navigation_layout" => {
            let obj = v
                .as_object()
                .ok_or_else(|| AppError::Validation("navigation_layout 必须是 JSON 对象".into()))?;
            if obj.get("version").and_then(|value| value.as_u64()).is_none() {
                return Err(AppError::Validation(
                    "navigation_layout.version 必须是正整数".into(),
                ));
            }
            for surface in ["left", "capsule"] {
                let list = obj
                    .get(surface)
                    .and_then(|value| value.as_array())
                    .ok_or_else(|| {
                        AppError::Validation(format!("navigation_layout.{} 必须是数组", surface))
                    })?;
                if list.len() > 64 {
                    return Err(AppError::Validation(format!(
                        "navigation_layout.{} 条目过多",
                        surface
                    )));
                }
                for id in list {
                    let text = id.as_str().ok_or_else(|| {
                        AppError::Validation(format!(
                            "navigation_layout.{} 只允许字符串 ID",
                            surface
                        ))
                    })?;
                    if text.chars().count() > 64 {
                        return Err(AppError::Validation(format!(
                            "navigation_layout.{} 存在超长 ID",
                            surface
                        )));
                    }
                }
            }
            Ok(())
        }
        // 统一工作台布局：只做结构边界校验（语义归一化由前端 `workbenchLayout.ts`
        // 负责）。拒绝任意 JSON 灌入设置表，也拒绝把宽度写成越界值。
        "workbench_layout" => {
            let obj = v
                .as_object()
                .ok_or_else(|| AppError::Validation("workbench_layout 必须是 JSON 对象".into()))?;
            if obj.get("version").and_then(|value| value.as_u64()).is_none() {
                return Err(AppError::Validation(
                    "workbench_layout.version 必须是正整数".into(),
                ));
            }
            if let Some(route) = obj.get("route") {
                let text = route.as_str().ok_or_else(|| {
                    AppError::Validation("workbench_layout.route 必须是字符串".into())
                })?;
                if text.chars().count() > 64 || text.chars().any(char::is_control) {
                    return Err(AppError::Validation(
                        "workbench_layout.route 非法".into(),
                    ));
                }
            }
            if let Some(project) = obj.get("projectId") {
                if !project.is_null() {
                    let text = project.as_str().ok_or_else(|| {
                        AppError::Validation(
                            "workbench_layout.projectId 必须是字符串或 null".into(),
                        )
                    })?;
                    if text.chars().count() > 64 || text.chars().any(char::is_control) {
                        return Err(AppError::Validation(
                            "workbench_layout.projectId 非法".into(),
                        ));
                    }
                }
            }
            if let Some(open) = obj.get("detailOpen") {
                if !open.is_boolean() {
                    return Err(AppError::Validation(
                        "workbench_layout.detailOpen 必须是布尔值".into(),
                    ));
                }
            }
            // 工作台呈现模式（ADR-0013，v2 新增）：字段可缺失以兼容 v1 老配置；
            // 一旦出现只接受两个枚举，避免把任意字符串灌进设置表。
            if let Some(presentation) = obj.get("workspacePresentation") {
                enum_of(
                    presentation,
                    "workbench_layout.workspacePresentation",
                    &["global", "immersive"],
                )?;
            }
            // 宽度按字段分别校验：导航栏与详情栏的合法区间不同，
            // 必须与前端 `src/lib/workbenchLayout.ts` 的常量保持一致，
            // 否则前端归一化出的合法值会被后端拒收（表现为“保存失败 + 宽度回退”）。
            // 区间：navWidth 72–320（含端点，72 = 图标轨）、detailWidth 260–480（含端点）。
            for (key, min, max) in [
                ("navWidth", 72u64, 320u64),
                ("detailWidth", 260u64, 480u64),
            ] {
                if let Some(width) = obj.get(key) {
                    // `as_u64` 对小数 / 负数 / 非数字都返回 None → 非整数直接拒绝。
                    let value = width.as_u64().ok_or_else(|| {
                        AppError::Validation(format!(
                            "workbench_layout.{key} 必须是正整数"
                        ))
                    })?;
                    if !(min..=max).contains(&value) {
                        return Err(AppError::Validation(format!(
                            "workbench_layout.{key} 超出范围（{min}–{max}）"
                        )));
                    }
                }
            }
            Ok(())
        }
        // 暂存架可选收集规则：只允许可逆动作（加标签 / 归组），规则默认关闭。
        "shelf_collect_rules" => crate::shelf::rules::validate_json(v).map(|_| ()),
        // 文件工作区布局：只做结构边界校验（分割树语义由前端归一化）。
        // 上限：状态键 ≤ 8（global + 项目 LRU）、模板 ≤ 20、整体 ≤ 256KB。
        "file_workspace_layouts" => {
            let obj = v.as_object().ok_or_else(|| {
                AppError::Validation("file_workspace_layouts 必须是 JSON 对象".into())
            })?;
            if obj.get("version").and_then(|value| value.as_u64()).is_none() {
                return Err(AppError::Validation(
                    "file_workspace_layouts.version 必须是正整数".into(),
                ));
            }
            if let Some(states) = obj.get("states") {
                let states = states.as_object().ok_or_else(|| {
                    AppError::Validation("file_workspace_layouts.states 必须是对象".into())
                })?;
                if states.len() > 8 {
                    return Err(AppError::Validation(
                        "file_workspace_layouts.states 超过 8 个".into(),
                    ));
                }
            }
            if let Some(templates) = obj.get("templates") {
                let templates = templates.as_array().ok_or_else(|| {
                    AppError::Validation("file_workspace_layouts.templates 必须是数组".into())
                })?;
                if templates.len() > 20 {
                    return Err(AppError::Validation(
                        "file_workspace_layouts.templates 超过 20 个".into(),
                    ));
                }
            }
            if v.to_string().chars().count() > 256 * 1024 {
                return Err(AppError::Validation(
                    "file_workspace_layouts 超过 256KB".into(),
                ));
            }
            Ok(())
        }
        // 全局工作篮面板状态：只做结构边界校验，拒绝未知形态与不合理宽度。
        // 结构：{ version, windows?: { main|workspace: { visible, pinned, width, mode } },
        //         suggestionsEnabled? }
        "transfer_tray_state" => {
            let obj = v.as_object().ok_or_else(|| {
                AppError::Validation("transfer_tray_state 必须是 JSON 对象".into())
            })?;
            if obj.get("version").and_then(|value| value.as_u64()).is_none() {
                return Err(AppError::Validation(
                    "transfer_tray_state.version 必须是正整数".into(),
                ));
            }
            if let Some(windows) = obj.get("windows") {
                let windows = windows.as_object().ok_or_else(|| {
                    AppError::Validation("transfer_tray_state.windows 必须是对象".into())
                })?;
                if windows.len() > 4 {
                    return Err(AppError::Validation(
                        "transfer_tray_state.windows 超过 4 个".into(),
                    ));
                }
                for (name, state) in windows {
                    let state = state.as_object().ok_or_else(|| {
                        AppError::Validation(format!(
                            "transfer_tray_state.windows.{name} 必须是对象"
                        ))
                    })?;
                    if let Some(width) = state.get("width") {
                        let width = width.as_f64().ok_or_else(|| {
                            AppError::Validation("面板宽度必须是数字".into())
                        })?;
                        if !(240.0..=900.0).contains(&width) {
                            return Err(AppError::Validation(
                                "面板宽度必须在 240–900 之间".into(),
                            ));
                        }
                    }
                    if let Some(mode) = state.get("mode") {
                        enum_of(mode, "panel mode", &["auto", "dock", "drawer"])?;
                    }
                }
            }
            if let Some(suggestions) = obj.get("suggestionsEnabled") {
                if !suggestions.is_boolean() {
                    return Err(AppError::Validation(
                        "transfer_tray_state.suggestionsEnabled 必须是布尔值".into(),
                    ));
                }
            }
            if v.to_string().chars().count() > 8 * 1024 {
                return Err(AppError::Validation(
                    "transfer_tray_state 超过 8KB".into(),
                ));
            }
            Ok(())
        }
        _ => Err(AppError::Validation(format!(
            "未知设置键: {}（允许: {}）",
            key,
            ALLOWED_KEYS.join(", ")
        ))),
    }
}

#[tauri::command]
pub fn get_settings(db: State<'_, Arc<Db>>) -> AppResult<Settings> {
    // 剪贴板配置异常时展示为已停用/已暂停，其他模块设置保持原值。
    Settings::load_display(&db)
}

/// 写侧兼容映射：历史预设值（liquid-glass / clear）在入库前统一归一为 frosted。
/// 未知值保持原样，交给 `validate_setting` 报错，避免静默吞掉真正的非法输入。
fn normalize_patch(patch: &mut serde_json::Value) {
    let Some(obj) = patch.as_object_mut() else {
        return;
    };
    if let Some(v) = obj.get_mut("visual_preset") {
        if let Some(s) = v.as_str() {
            if s == "liquid-glass" || s == "clear" {
                *v = serde_json::Value::String(normalized_visual_preset(s).into());
            }
        }
    }
}

#[tauri::command]
pub fn update_settings(
    app: tauri::AppHandle,
    // 只用来源窗口的 label 做跨窗口广播，因此必须取 `Window`：内置浏览器会用
    // `window.add_child` 给工作台窗口挂子 webview，窗口里一旦有第二个 webview，
    // `WebviewWindow` 参数提取就会直接失败（Tauri: current webview is not a WebviewWindow），
    // 连带所有设置写入（含工作台布局持久化）整体不可用。
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    mut patch: serde_json::Value,
) -> AppResult<Settings> {
    normalize_patch(&mut patch);
    let obj = patch
        .as_object()
        .ok_or_else(|| AppError::Validation("设置必须是 JSON 对象".into()))?;
    // 先整体校验再写入：不留下半应用的脏设置
    for (k, v) in obj {
        validate_setting(k, v)?;
    }
    // 隐私前置条件由后端强制（前端开关不是安全边界）：
    // 1) 采集范围不得超过授权记录；图片必须单独授权；
    // 2) 首次开启历史加密前必须完成密钥自检，且已生成恢复材料或明确确认风险。
    {
        let config = Settings::load_clipboard(&db);
        let consent_scopes = config.consent.as_ref().map(|c| c.scopes);
        let granted = config.consent_granted();
        for (key, label) in [
            ("clipboard_capture_images", "图片"),
            ("clipboard_capture_files", "文件路径"),
            ("clipboard_capture_html", "网页富文本"),
        ] {
            if obj.get(key).and_then(serde_json::Value::as_bool) != Some(true) {
                continue;
            }
            if !granted {
                return Err(AppError::Validation(format!(
                    "{label}采集需要先完成隐私授权"
                )));
            }
            let allowed = consent_scopes
                .map(|s| match key {
                    "clipboard_capture_images" => s.images,
                    "clipboard_capture_files" => s.files,
                    _ => s.html,
                })
                .unwrap_or(false);
            if !allowed {
                return Err(AppError::Validation(format!(
                    "{label}采集需要单独授权：请先在隐私授权中勾选该范围"
                )));
            }
        }
        if obj
            .get("clipboard_encrypt_history")
            .and_then(serde_json::Value::as_bool)
            == Some(true)
            && !config.settings.clipboard_encrypt_history
        {
            let report = crate::clipboard::secure::self_check(&db)?;
            if report.recovery_issued_at.is_none() && report.recovery_risk_acked_at.is_none() {
                return Err(AppError::Validation(
                    "首次开启历史加密前，请先生成可迁移恢复材料，或明确确认「仅本机 DPAPI 保护、换 Windows 用户或换机不可恢复」的风险"
                        .into(),
                ));
            }
        }
    }
    // 当前包 ID 与包删除串行化，并先拒绝不存在的 ID，避免保存悬挂引用。
    let _voice_gate = if let Some(pack_id) = obj
        .get("tts_voice_pack_id")
        .and_then(serde_json::Value::as_str)
        .filter(|id| !id.is_empty())
    {
        let gate = crate::audio::voice_packs::asset_gate_read();
        if !crate::audio::voice_packs::pack_exists(&db, pack_id)? {
            return Err(AppError::NotFound("语音包不存在".into()));
        }
        Some(gate)
    } else {
        None
    };
    for (k, v) in obj {
        db.set_setting(k, v.clone())?;
        if k == "mcp_server_enabled" {
            if let Some(runtime) = app.try_state::<Arc<crate::mcp::bridge::McpRuntimeStatus>>() {
                runtime.inner().notify_settings_changed();
            }
        }
        if k == "agent_workspace_watch_enabled" || k == "agent_workspace_path" {
            let arc: Arc<Db> = db.inner().clone();
            let enabled = Settings::load(&db)
                .map(|s| s.agent_workspace_watch_enabled)
                .unwrap_or(false);
            let _ = crate::agent_access::watch::apply(arc, enabled);
        }
        if k == "agent_api_enabled" || k == "agent_api_port" {
            let arc: Arc<Db> = db.inner().clone();
            let _ = crate::agent_access::rest::apply(arc);
        }
        if k == "desktop_shell_win_key" {
            // 运行中的壳层立即按新开关启停键盘钩子；未启用时只保存偏好。
            let enabled = v.as_bool().unwrap_or(true);
            crate::desktop_shell::apply_win_key_setting(app.clone(), enabled);
        }
    }
    // 跨窗口同步：两个 WebView 不共享前端 store。只广播**键名**（不含值，
    // 避免 http_token / 语音包等敏感内容经事件泄露）；接收窗口重新读取权威设置。
    let changed_keys: Vec<String> = obj.keys().cloned().collect();
    let revision = SETTINGS_EVENT_REVISION.fetch_add(1, Ordering::SeqCst);
    let _ = app.emit(
        "settings-changed",
        settings_changed_payload(changed_keys, window.label(), revision),
    );
    // 状态一致性校验（诊断用，不改变保存结果）：写入语句成功并不等于最终持久化正确
    // （事务回滚、并发覆盖、写入后又被旧值盖回都可能发生）。这里对本次 patch 逐键回读，
    // 只记录键名与不一致事实，**绝不记录设置值**（可能含端口/令牌等敏感内容）。
    for (k, expected) in obj {
        match db.get_setting(k) {
            Ok(Some(actual)) => {
                if &actual != expected {
                    crate::diagnostics::event(
                        crate::diagnostics::DiagLevel::Critical,
                        "settings",
                        "persist_verify",
                        "mismatch",
                    )
                    .status(crate::diagnostics::DiagStatus::Failed)
                    .error_code("DATA_INTEGRITY_ERROR")
                    .error_category("integrity")
                    .message("设置写入后回读不一致（保存命令返回成功但值与提交值不同）")
                    .metadata("key", serde_json::Value::String(k.clone()))
                    .emit();
                }
            }
            Ok(None) => {
                crate::diagnostics::event(
                    crate::diagnostics::DiagLevel::Critical,
                    "settings",
                    "persist_verify",
                    "missing",
                )
                .status(crate::diagnostics::DiagStatus::Failed)
                .error_code("DATA_INTEGRITY_ERROR")
                .error_category("integrity")
                .message("设置写入后回读为空（持久化可能未生效）")
                .metadata("key", serde_json::Value::String(k.clone()))
                .emit();
            }
            // 读取失败本身会由数据库错误路径暴露，这里不重复刷屏。
            Err(_) => {}
        }
    }
    // 主题/预设变更广播给所有窗口（通知窗口、右键菜单跟随；主窗 store 同值幂等）。
    // 与托盘/右键菜单路径（context_menu_action 单独 emit）保持同一事件契约。
    if let Some(theme) = obj.get("theme").and_then(|v| v.as_str()) {
        let _ = app.emit("theme-changed", theme.to_string());
    }
    if let Some(preset) = obj.get("visual_preset").and_then(|v| v.as_str()) {
        let _ = app.emit("visual-preset-changed", preset.to_string());
    }
    // 材质同样影响已打开的独立微件窗口（solid 回退不透明表面）。
    if let Some(material) = obj.get("material").and_then(|v| v.as_str()) {
        let _ = app.emit("material-changed", material.to_string());
    }
    let updated = Settings::load_display(&db)?;
    // 模块级生命周期：关闭工作现场时停止正在进行的恢复；剪贴板启停同步监听线程
    if obj.contains_key("workspace_enabled") && !updated.workspace_enabled {
        crate::workspace::request_cancel();
    }
    if obj.contains_key("clipboard_enabled") || obj.contains_key("clipboard_paused") {
        // 不能使用会静默默认的 Settings::load：配置损坏时它会把 enabled 读成 true，
        // 从而在用户不知情时重新开始采集。
        // 三个层次分开收敛：停用 → 停止采集+取消粘贴；暂停 → 只回收采集线程；
        // 恢复 → 必要时重建监听与维护（幂等，重复写入不会留下第二套线程）。
        let config = Settings::load_clipboard(&db);
        if config.error.is_none() {
            if let Some(rt) = app.try_state::<Arc<crate::clipboard::ClipboardRuntime>>() {
                rt.inner().apply_config(
                    config.capture_allowed(),
                    config.settings.clipboard_enabled,
                    config.settings.clipboard_paused,
                );
            }
        }
    }
    // 暂存架自动清理：开关关闭时让清理线程真正退出（不再每小时空转），
    // 重新开启后按需启动；暂停/启用都不影响手动清理与已暂存的文件。
    if obj.contains_key("shelf_auto_cleanup_enabled") {
        if let Some(state) = app.try_state::<Arc<crate::shelf::ShelfState>>() {
            state
                .inner()
                .apply_auto_cleanup(updated.shelf_auto_cleanup_enabled);
        }
    }
    // 语音缓存容量变更：立即按 LRU 收敛到新上限，不必等下一次写入才清理。
    if obj.contains_key("tts_cache_max_mb") || obj.contains_key("tts_cache_enabled") {
        if let Some(svc) = app.try_state::<Arc<crate::audio::AudioService>>() {
            svc.inner().apply_policy(updated.tts_cache_max_mb);
        }
    }
    // Hook 上报 CLI 依赖该文件读取端口/令牌/启停（失败不影响设置保存，CLI 会自动走文件回退）
    {
        let dir = crate::app_data_dir(&app);
        let _ = crate::agents::hook_cli::write_transport_config(
            &dir,
            updated.http_port,
            &updated.http_token,
            updated.http_enabled,
        );
    }
    Ok(updated)
}

/// 用户显式修复损坏的剪贴板配置。
///
/// 只重写无法解析的键；原始值备份到 `clipboard_config_corrupt_backup`，
/// 不静默删除。`resume=true` 表示用户明确要求修复后恢复自动记录。
#[tauri::command]
pub fn clipboard_repair_config(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    resume: bool,
) -> AppResult<Settings> {
    let config = Settings::repair_clipboard(&db, resume)?;
    match config.error.as_ref() {
        Some(error) => {
            tracing::warn!("剪贴板配置修复后仍不可用：{}", error.message());
        }
        None => {
            if let Some(rt) = app.try_state::<Arc<crate::clipboard::ClipboardRuntime>>() {
                rt.inner().apply_config(
                    config.capture_allowed(),
                    config.settings.clipboard_enabled,
                    config.settings.clipboard_paused,
                );
            }
        }
    }
    Settings::load_display(&db)
}

#[derive(Debug, Deserialize, Serialize)]
pub struct WindowRect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

/// window_rect 持久化的最低可见面积占比（与前端 lib/edgeSnap 口径一致）。
const WINDOW_RECT_VISIBLE_FRACTION: f64 = 0.6;

type MonitorBounds = (i32, i32, u32, u32);

/// rect 在单个显示器边界内的可见面积占比（物理像素，0.0~1.0）。
pub(crate) fn visible_fraction_on(rect: &WindowRect, m: &MonitorBounds) -> f64 {
    if rect.w == 0 || rect.h == 0 {
        return 0.0;
    }
    let ix0 = rect.x.max(m.0);
    let iy0 = rect.y.max(m.1);
    let ix1 = (rect.x + rect.w as i32).min(m.0 + m.2 as i32);
    let iy1 = (rect.y + rect.h as i32).min(m.1 + m.3 as i32);
    let iw = (ix1 - ix0).max(0) as f64;
    let ih = (iy1 - iy0).max(0) as f64;
    (iw * ih) / (rect.w as f64 * rect.h as f64)
}

/// rect 是否「大部分可见」（按全部显示器的可见总面积判定，跨屏窗口同样成立）。
/// 显示器列表为空（断连/获取失败）时保守返回 false。
/// 供 lib.rs 启动恢复与持久化命令共用（前端 lib/edgeSnap 同口径）。
pub(crate) fn is_rect_mostly_visible(rect: &WindowRect, monitors: &[MonitorBounds]) -> bool {
    if monitors.is_empty() || rect.w == 0 || rect.h == 0 {
        return false;
    }
    // visible_fraction_on 返回的是单屏占比（0.0~1.0），求和即「总可见占比」
    let visible: f64 = monitors.iter().map(|m| visible_fraction_on(rect, m)).sum();
    visible >= WINDOW_RECT_VISIBLE_FRACTION
}

#[tauri::command]
pub fn save_window_rect(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    rect: WindowRect,
) -> AppResult<()> {
    // 屏外坐标防御：贴边吸附隐藏、程序 setPosition 竞态等产生的不可见位置
    // 不得进入 window_rect（否则重启恢复会把窗口摆到屏幕外，用户找不回）。
    // 与前端持久化钩子的 isRectMostlyVisible 双保险。
    let monitors: Vec<MonitorBounds> = app
        .get_webview_window("main")
        .and_then(|w| w.available_monitors().ok())
        .map(|ms| {
            ms.iter()
                .map(|m| {
                    (
                        m.position().x,
                        m.position().y,
                        m.size().width,
                        m.size().height,
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    // 拿不到显示器信息时保持旧行为（保存），由前端校验兜底
    if !monitors.is_empty() && !is_rect_mostly_visible(&rect, &monitors) {
        tracing::debug!(
            "拒绝保存屏外 window_rect: x={} y={} w={} h={}",
            rect.x,
            rect.y,
            rect.w,
            rect.h
        );
        return Ok(());
    }
    db.set_setting("window_rect", serde_json::to_value(&rect)?)
}

#[tauri::command]
pub fn get_window_rect(db: State<'_, Arc<Db>>) -> AppResult<Option<WindowRect>> {
    let v = db.get_setting("window_rect")?;
    match v {
        Some(v) => Ok(serde_json::from_value(v).ok()),
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enums_are_enforced() {
        assert!(validate_setting("theme", &serde_json::json!("dark")).is_ok());
        assert!(validate_setting("theme", &serde_json::json!("banana")).is_err());
        assert!(validate_setting("mode", &serde_json::json!("compact")).is_ok());
        assert!(validate_setting("material", &serde_json::json!("glass")).is_ok());
        assert!(validate_setting("material", &serde_json::json!(3)).is_err());
        // 2026-11 视觉预设收口：只接受 frosted | dream-gradient
        assert!(validate_setting("visual_preset", &serde_json::json!("dream-gradient")).is_ok());
        assert!(validate_setting("visual_preset", &serde_json::json!("frosted")).is_ok());
        assert!(validate_setting("visual_preset", &serde_json::json!("liquid-glass")).is_err());
        assert!(validate_setting("visual_preset", &serde_json::json!("clear")).is_err());
        assert!(validate_setting("visual_preset", &serde_json::json!("neon")).is_err());
        // 已废弃键仍接受历史合法枚举（兼容旧前端），但前端不再读取
        assert!(validate_setting("clear_foreground", &serde_json::json!("auto")).is_ok());
        assert!(validate_setting("clear_foreground", &serde_json::json!("dark")).is_ok());
        assert!(validate_setting("clear_foreground", &serde_json::json!("light")).is_ok());
        assert!(validate_setting("clear_foreground", &serde_json::json!("system")).is_err());
        assert!(validate_setting("visual_preset", &serde_json::json!(null)).is_err());
        // 主界面关闭行为（2026-11-22）：只接受 close_window | quit_app
        assert!(
            validate_setting("window_close_behavior", &serde_json::json!("close_window")).is_ok()
        );
        assert!(validate_setting("window_close_behavior", &serde_json::json!("quit_app")).is_ok());
        assert!(validate_setting("window_close_behavior", &serde_json::json!("exit")).is_err());
        assert!(validate_setting("window_close_behavior", &serde_json::json!(true)).is_err());
        // 工作台透视（2026-12）：开关必须是布尔、档位只接受三档枚举。
        assert!(
            validate_setting("workbench_see_through_enabled", &serde_json::json!(true)).is_ok()
        );
        assert!(
            validate_setting("workbench_see_through_enabled", &serde_json::json!(false)).is_ok()
        );
        assert!(
            validate_setting("workbench_see_through_enabled", &serde_json::json!("true")).is_err()
        );
        for level in ["soft", "medium", "deep"] {
            assert!(
                validate_setting("workbench_see_through_level", &serde_json::json!(level)).is_ok()
            );
        }
        assert!(
            validate_setting("workbench_see_through_level", &serde_json::json!("none")).is_err()
        );
        assert!(validate_setting("workbench_see_through_level", &serde_json::json!(55)).is_err());
    }

    /// 透视档位读侧归一化：缺键/非法值一律回退 medium，合法值原样返回。
    #[test]
    fn see_through_level_normalizes_to_medium() {
        let db = Db::open_in_memory().unwrap();
        let settings = Settings::load(&db).unwrap();
        assert!(
            !settings.workbench_see_through_enabled,
            "旧库缺键必须默认关闭透视"
        );
        assert_eq!(settings.workbench_see_through_level, "medium");

        // set_setting 不做写侧校验，恰好可注入绕过 validate 的历史脏数据。
        db.set_setting("workbench_see_through_enabled", serde_json::json!(true))
            .unwrap();
        db.set_setting("workbench_see_through_level", serde_json::json!("ultra"))
            .unwrap();
        let settings = Settings::load(&db).unwrap();
        assert!(settings.workbench_see_through_enabled);
        assert_eq!(settings.workbench_see_through_level, "medium");

        for level in ["soft", "medium", "deep"] {
            db.set_setting("workbench_see_through_level", serde_json::json!(level))
                .unwrap();
            assert_eq!(
                Settings::load(&db).unwrap().workbench_see_through_level,
                level
            );
        }
    }

    /// 关闭行为读取 helper：缺键（旧库）/非法值一律按 close_window。
    #[test]
    fn window_close_behavior_is_quit_defaults_to_false() {
        let db = Db::open_in_memory().unwrap();
        assert!(
            !window_close_behavior_is_quit(&db),
            "旧库缺键必须按 close_window 处理"
        );
        db.set_setting("window_close_behavior", serde_json::json!("quit_app"))
            .unwrap();
        assert!(window_close_behavior_is_quit(&db));
        db.set_setting("window_close_behavior", serde_json::json!("close_window"))
            .unwrap();
        assert!(!window_close_behavior_is_quit(&db));
        // 非法值（手工改库/旧备份）fail-safe 回退 close_window。
        // set_setting 不做写侧校验，恰好可注入绕过 validate 的历史脏数据。
        db.set_setting("window_close_behavior", serde_json::json!("exit"))
            .unwrap();
        assert!(!window_close_behavior_is_quit(&db));
    }

    #[test]
    fn legacy_preset_is_mapped_before_write() {
        // 写侧映射：历史值归一为 frosted；未知值保持原样交由校验拒绝。
        for (input, expected) in [
            ("liquid-glass", "frosted"),
            ("clear", "frosted"),
            ("frosted", "frosted"),
            ("dream-gradient", "dream-gradient"),
        ] {
            let mut patch = serde_json::json!({ "visual_preset": input });
            normalize_patch(&mut patch);
            assert_eq!(patch["visual_preset"], expected);
            assert!(validate_setting("visual_preset", &patch["visual_preset"]).is_ok());
        }

        let mut patch = serde_json::json!({ "visual_preset": "neon" });
        normalize_patch(&mut patch);
        assert!(validate_setting("visual_preset", &patch["visual_preset"]).is_err());
        // 其他键不受影响
        let mut patch = serde_json::json!({ "theme": "dark", "visual_preset": "clear" });
        normalize_patch(&mut patch);
        assert_eq!(patch["theme"], "dark");
        assert_eq!(patch["visual_preset"], "frosted");
    }

    #[test]
    fn booleans_and_ranges_are_enforced() {
        assert!(validate_setting("http_enabled", &serde_json::json!(true)).is_ok());
        assert!(validate_setting("http_enabled", &serde_json::json!("true")).is_err());
        assert!(validate_setting("http_port", &serde_json::json!(47821)).is_ok());
        assert!(validate_setting("http_port", &serde_json::json!(0)).is_err());
        assert!(validate_setting("http_port", &serde_json::json!(65536)).is_err());
        assert!(validate_setting("http_port", &serde_json::json!("47821")).is_err());
        assert!(validate_setting("stale_run_minutes", &serde_json::json!(15)).is_ok());
        assert!(validate_setting("stale_run_minutes", &serde_json::json!(0)).is_err());
        assert!(validate_setting("backup_retain_days", &serde_json::json!(7)).is_ok());
        assert!(validate_setting("backup_retain_days", &serde_json::json!(366)).is_err());
        assert!(validate_setting("overdue_grace_hours", &serde_json::json!(24)).is_ok());
        // Agent 事件保留与性能诊断：0 合法（不按该维度清理），越界/错类型拒绝。
        assert!(validate_setting("agent_event_retention_days", &serde_json::json!(0)).is_ok());
        assert!(validate_setting("agent_event_retention_days", &serde_json::json!(365)).is_ok());
        assert!(validate_setting("agent_event_retention_days", &serde_json::json!(366)).is_err());
        assert!(validate_setting("agent_event_max_rows", &serde_json::json!(0)).is_ok());
        assert!(
            validate_setting("agent_event_max_rows", &serde_json::json!(1_000_000_000)).is_ok()
        );
        assert!(
            validate_setting("agent_event_max_rows", &serde_json::json!(1_000_000_001)).is_err()
        );
        assert!(validate_setting("agent_event_archive", &serde_json::json!(true)).is_ok());
        assert!(validate_setting("agent_event_archive", &serde_json::json!("true")).is_err());
        assert!(validate_setting("perf_diagnostics_enabled", &serde_json::json!(false)).is_ok());
        assert!(validate_setting("perf_diagnostics_enabled", &serde_json::json!(1)).is_err());
    }

    /// 剪贴板加密开关与导出清理设置必须可持久化；加密开关此前漏在白名单外，
    /// 设置页点击会报“未知设置键”，这里连同批次 8 的新键一起锁住。
    #[test]
    fn clipboard_encryption_and_export_cleanup_settings_are_allowlisted() {
        for key in [
            "clipboard_encrypt_history",
            "clipboard_export_auto_purge",
            "clipboard_export_retention_days",
        ] {
            assert!(ALLOWED_KEYS.contains(&key), "{key} 必须可持久化");
        }
        assert!(validate_setting("clipboard_encrypt_history", &serde_json::json!(true)).is_ok());
        assert!(validate_setting("clipboard_encrypt_history", &serde_json::json!(1)).is_err());
        assert!(validate_setting("clipboard_export_auto_purge", &serde_json::json!(false)).is_ok());
        assert!(
            validate_setting("clipboard_export_auto_purge", &serde_json::json!("false")).is_err()
        );
        assert!(validate_setting("clipboard_export_retention_days", &serde_json::json!(7)).is_ok());
        assert!(
            validate_setting("clipboard_export_retention_days", &serde_json::json!(365)).is_ok()
        );
        assert!(
            validate_setting("clipboard_export_retention_days", &serde_json::json!(0)).is_err()
        );
        assert!(
            validate_setting("clipboard_export_retention_days", &serde_json::json!(366)).is_err()
        );
    }

    /// 设置页「诊断与日志」可直接修改这四项；白名单缺失会让 update_settings 报
    /// “未知设置键”，并让诊断中心记录一次真实的 IPC 失败。
    #[test]
    fn agent_retention_and_perf_settings_are_allowlisted() {
        for key in [
            "agent_event_retention_days",
            "agent_event_max_rows",
            "agent_event_archive",
            "perf_diagnostics_enabled",
        ] {
            assert!(ALLOWED_KEYS.contains(&key), "{key} 必须可持久化");
        }
    }

    #[test]
    fn audio_settings_are_validated_and_allowlisted() {
        for key in [
            "audio_sound_enabled",
            "audio_sound_agent_started",
            "audio_sound_agent_done",
            "audio_sound_agent_waiting",
            "audio_sound_agent_failed",
            "audio_sound_agent_disconnected",
            "audio_sound_task_due",
            "audio_sound_reminder",
            "tts_enabled",
            "tts_voice_pack_enabled",
            "tts_voice_pack_id",
            "tts_voice_route",
            "tts_voice_id",
            "tts_voice_gender",
            "tts_volume",
            "tts_rate",
            "tts_speak_source",
            "tts_speak_title",
            "tts_agent_started",
            "tts_agent_done",
            "tts_agent_waiting",
            "tts_agent_failed",
            "tts_agent_disconnected",
            "tts_task_due",
            "tts_reminder",
            "tts_cache_enabled",
            "tts_cache_max_mb",
        ] {
            assert!(ALLOWED_KEYS.contains(&key), "{key} 必须可持久化");
        }
        assert!(validate_setting("audio_sound_volume", &serde_json::json!(70)).is_ok());
        assert!(validate_setting("audio_sound_volume", &serde_json::json!(101)).is_err());
        assert!(validate_setting("audio_sound_volume", &serde_json::json!("70")).is_err());
        assert!(validate_setting("tts_volume", &serde_json::json!(0)).is_ok());
        assert!(validate_setting("tts_rate", &serde_json::json!(50)).is_ok());
        assert!(validate_setting("tts_rate", &serde_json::json!(200)).is_ok());
        assert!(validate_setting("tts_rate", &serde_json::json!(201)).is_err());
        assert!(validate_setting("tts_cache_max_mb", &serde_json::json!(1)).is_ok());
        assert!(validate_setting("tts_cache_max_mb", &serde_json::json!(2048)).is_ok());
        assert!(validate_setting("tts_cache_max_mb", &serde_json::json!(0)).is_err());
        assert!(validate_setting("tts_voice_gender", &serde_json::json!("female")).is_ok());
        assert!(validate_setting("tts_voice_gender", &serde_json::json!("auto")).is_ok());
        assert!(validate_setting("tts_voice_gender", &serde_json::json!("robot")).is_err());
        assert!(validate_setting("tts_voice_pack_enabled", &serde_json::json!(true)).is_ok());
        assert!(validate_setting("tts_voice_pack_enabled", &serde_json::json!("true")).is_err());
        assert!(validate_setting("tts_voice_route", &serde_json::json!("auto")).is_ok());
        assert!(validate_setting("tts_voice_route", &serde_json::json!("custom")).is_ok());
        assert!(validate_setting("tts_voice_route", &serde_json::json!("invalid")).is_err());
        assert!(validate_setting("tts_voice_pack_id", &serde_json::json!("")).is_ok());
        assert!(validate_setting(
            "tts_voice_pack_id",
            &serde_json::json!(uuid::Uuid::new_v4().to_string())
        )
        .is_ok());
        assert!(validate_setting("tts_voice_pack_id", &serde_json::json!("../bad")).is_err());
        assert!(validate_setting("tts_voice_id", &serde_json::json!("Microsoft Huihui")).is_ok());
        assert!(validate_setting("tts_voice_id", &serde_json::json!("bad\u{0007}id")).is_err());
    }

    #[test]
    fn unknown_key_rejected() {
        let err = validate_setting("evil_key", &serde_json::json!(1)).unwrap_err();
        assert!(
            err.to_string().contains("未知设置键"),
            "未知键不得被静默忽略"
        );
    }

    /// 工具面板宽度：280–480 整数，缺键走 Settings 默认 340；越界/错误类型拒绝。
    #[test]
    fn capsule_panel_width_is_validated_and_allowlisted() {
        assert!(ALLOWED_KEYS.contains(&"capsule_panel_width"));
        for width in [280, 340, 480] {
            assert!(
                validate_setting("capsule_panel_width", &serde_json::json!(width)).is_ok(),
                "{width} 必须合法"
            );
        }
        for width in [0, 279, 481, 999] {
            assert!(
                validate_setting("capsule_panel_width", &serde_json::json!(width)).is_err(),
                "{width} 必须越界拒绝"
            );
        }
        assert!(
            validate_setting("capsule_panel_width", &serde_json::json!("340")).is_err(),
            "字符串必须拒绝"
        );
        assert_eq!(Settings::default().capsule_panel_width, 340);
    }

    /// 开发工作台当前任务：空/合法 ID 可写，超长与控制字符拒绝，非字符串拒绝。
    #[test]
    fn workbench_current_task_is_validated_and_allowlisted() {
        assert!(ALLOWED_KEYS.contains(&"workbench_current_task"));
        assert!(validate_setting("workbench_current_task", &serde_json::json!("")).is_ok());
        assert!(validate_setting("workbench_current_task", &serde_json::json!("42")).is_ok());
        let long = "9".repeat(65);
        assert!(
            validate_setting("workbench_current_task", &serde_json::json!(long)).is_err(),
            "超过 64 字符必须拒绝"
        );
        let max = "9".repeat(64);
        assert!(validate_setting("workbench_current_task", &serde_json::json!(max)).is_ok());
        assert!(
            validate_setting(
                "workbench_current_task",
                &serde_json::json!("bad\u{0007}id")
            )
            .is_err(),
            "控制字符必须拒绝"
        );
        assert!(
            validate_setting("workbench_current_task", &serde_json::json!(42)).is_err(),
            "非字符串必须拒绝"
        );
        // 默认值：空串 = 未设置当前任务
        assert_eq!(Settings::default().workbench_current_task, "");
    }

    /// 开发工作台当前项目：空/合法 ID 可写，超长与控制字符拒绝，非字符串拒绝。
    #[test]
    fn workbench_current_project_is_validated_and_allowlisted() {
        assert!(ALLOWED_KEYS.contains(&"workbench_current_project"));
        assert!(validate_setting("workbench_current_project", &serde_json::json!("")).is_ok());
        assert!(validate_setting("workbench_current_project", &serde_json::json!("42")).is_ok());
        let long = "9".repeat(65);
        assert!(
            validate_setting("workbench_current_project", &serde_json::json!(long)).is_err(),
            "超过 64 字符必须拒绝"
        );
        let max = "9".repeat(64);
        assert!(validate_setting("workbench_current_project", &serde_json::json!(max)).is_ok());
        assert!(
            validate_setting(
                "workbench_current_project",
                &serde_json::json!("bad\u{0007}id")
            )
            .is_err(),
            "控制字符必须拒绝"
        );
        assert!(
            validate_setting("workbench_current_project", &serde_json::json!(42)).is_err(),
            "非字符串必须拒绝"
        );
        // 默认值：空串 = 未设置当前项目
        assert_eq!(Settings::default().workbench_current_project, "");
    }

    /// 项目工作空间当前项目：空/合法 ID 可写，超长与控制字符拒绝，非字符串拒绝。
    #[test]
    fn workspace_active_project_is_validated_and_allowlisted() {
        assert!(ALLOWED_KEYS.contains(&"workspace_active_project"));
        assert!(validate_setting("workspace_active_project", &serde_json::json!("")).is_ok());
        assert!(validate_setting("workspace_active_project", &serde_json::json!("42")).is_ok());
        let long = "9".repeat(65);
        assert!(
            validate_setting("workspace_active_project", &serde_json::json!(long)).is_err(),
            "超过 64 字符必须拒绝"
        );
        let max = "9".repeat(64);
        assert!(validate_setting("workspace_active_project", &serde_json::json!(max)).is_ok());
        assert!(
            validate_setting(
                "workspace_active_project",
                &serde_json::json!("bad\u{0007}id")
            )
            .is_err(),
            "控制字符必须拒绝"
        );
        assert!(
            validate_setting("workspace_active_project", &serde_json::json!(42)).is_err(),
            "非字符串必须拒绝"
        );
        // 默认值：空串 = 未设置当前项目
        assert_eq!(Settings::default().workspace_active_project, "");
    }

    /// 统一工作台布局：允许键、结构校验与越界拒绝；缺失时默认空对象（前端回退默认）。
    #[test]
    fn workbench_layout_is_validated_and_allowlisted() {
        assert!(ALLOWED_KEYS.contains(&"workbench_layout"));
        let valid = serde_json::json!({
            "version": 1,
            "route": "tasks",
            "projectId": "p1",
            "detailOpen": true,
            "navWidth": 232,
            "detailWidth": 320
        });
        assert!(validate_setting("workbench_layout", &valid).is_ok());
        // projectId 允许 null（未选择项目）
        assert!(validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": "home", "projectId": null })
        )
        .is_ok());
        // 非对象 / 缺版本 / 非法路由 / 越界宽度 / 非布尔右栏 一律拒绝
        assert!(validate_setting("workbench_layout", &serde_json::json!("x")).is_err());
        assert!(
            validate_setting("workbench_layout", &serde_json::json!({ "route": "home" })).is_err()
        );
        assert!(validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": 42 })
        )
        .is_err());
        assert!(validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": "home", "detailOpen": "yes" })
        )
        .is_err());
        assert!(validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": "home", "navWidth": 50 })
        )
        .is_err());
        assert!(validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": "home", "projectId": "bad\u{0007}id" })
        )
        .is_err());
        assert_eq!(
            Settings::default().workbench_layout,
            serde_json::Value::Null
        );
    }

    /// 呈现模式（ADR-0013 / workbench_layout v2）：缺失兼容 v1，出现时只接受两个枚举。
    #[test]
    fn workbench_layout_presentation_is_enum_checked() {
        let layout = |presentation: serde_json::Value| {
            serde_json::json!({
                "version": 2,
                "route": "workspace",
                "workspacePresentation": presentation
            })
        };

        // 字段缺失：v1 老配置继续可写，不能因为新枚举缺省就拒收。
        assert!(validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": "home" })
        )
        .is_ok());
        for allowed in ["global", "immersive"] {
            assert!(
                validate_setting("workbench_layout", &layout(serde_json::json!(allowed))).is_ok()
            );
        }
        // 大小写不符 / 空串 / 数字 / 布尔 / 对象 / 数组一律拒绝，且错误信息带字段路径。
        for invalid in [
            serde_json::json!("Immersive"),
            serde_json::json!(""),
            serde_json::json!(1),
            serde_json::json!(true),
            serde_json::json!({ "mode": "immersive" }),
            serde_json::json!([]),
        ] {
            let err = validate_setting("workbench_layout", &layout(invalid))
                .expect_err("非法 workspacePresentation 必须拒绝");
            assert!(
                err.to_string().contains("workspacePresentation"),
                "错误信息必须包含字段路径，实际: {err}"
            );
        }
    }

    /// 工作台分栏宽度：navWidth 与 detailWidth 的合法区间不同，必须按字段分别校验。
    /// 契约（与前端 `src/lib/workbenchLayout.ts` 常量一一对应）：
    /// navWidth 72–320、detailWidth 260–480，两端点都必须接受。
    #[test]
    fn workbench_layout_width_ranges_are_per_field() {
        let layout = |nav: serde_json::Value, detail: serde_json::Value| serde_json::json!({ "version": 1, "route": "home", "navWidth": nav, "detailWidth": detail });

        // navWidth 端点：72（图标轨）与 320 必须通过。
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(72), serde_json::json!(304))
        )
        .is_ok());
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(320), serde_json::json!(304))
        )
        .is_ok());
        // navWidth 越界：71 / 321 必须拒绝。
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(71), serde_json::json!(304))
        )
        .is_err());
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(321), serde_json::json!(304))
        )
        .is_err());

        // detailWidth 端点：260 与 480 必须通过。
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(200), serde_json::json!(260))
        )
        .is_ok());
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(200), serde_json::json!(480))
        )
        .is_ok());
        // detailWidth 越界：259 / 481 必须拒绝。
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(200), serde_json::json!(259))
        )
        .is_err());
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(200), serde_json::json!(481))
        )
        .is_err());

        // 两个字段互不串扰：navWidth 合法但 detailWidth 越界 → 仍然拒绝。
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(96), serde_json::json!(259))
        )
        .is_err());
        assert!(validate_setting(
            "workbench_layout",
            &layout(serde_json::json!(321), serde_json::json!(480))
        )
        .is_err());
    }

    /// 工作台分栏宽度必须是非负整数：小数 / 负数 / 非数字一律拒绝。
    #[test]
    fn workbench_layout_width_must_be_integer() {
        for key in ["navWidth", "detailWidth"] {
            for bad in [
                serde_json::json!(200.5),
                serde_json::json!(-1),
                serde_json::json!("200"),
                serde_json::json!(true),
                serde_json::json!(null),
                serde_json::json!([200]),
            ] {
                let value = serde_json::json!({ "version": 1, "route": "home", key: bad });
                assert!(
                    validate_setting("workbench_layout", &value).is_err(),
                    "{key} 非法值必须被拒绝：{bad}"
                );
            }
        }
        // 缺失可选字段沿用兼容策略：`obj.get(key)` 为 None 时跳过校验。
        assert!(validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": "home" })
        )
        .is_ok());
        assert!(validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": "home", "navWidth": 96 })
        )
        .is_ok());
    }

    /// 错误信息必须写明该字段自己的范围（前端据此区分是哪一个字段被拒）。
    #[test]
    fn workbench_layout_width_error_message_names_own_range() {
        // 2026-11-25：本条断言仍停留在旧契约（navWidth 下限 96），而实现早已按
        // ADR-0013 前的一次收敛改为 72（图标轨），导致提交内自带一条红灯。
        // 这里按当前契约取 71（真正的越界值），并断言新范围 72。
        let nav_err = validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": "home", "navWidth": 71 }),
        )
        .expect_err("navWidth=71 必须被拒绝");
        let nav_msg = nav_err.to_string();
        assert!(
            nav_msg.contains("navWidth"),
            "错误信息必须点名字段：{nav_msg}"
        );
        assert!(
            nav_msg.contains("72") && nav_msg.contains("320"),
            "错误信息必须写明范围：{nav_msg}"
        );
        assert!(!nav_msg.contains("800"), "不得残留旧范围 800：{nav_msg}");

        let detail_err = validate_setting(
            "workbench_layout",
            &serde_json::json!({ "version": 1, "route": "home", "detailWidth": 259 }),
        )
        .expect_err("detailWidth=259 必须被拒绝");
        let detail_msg = detail_err.to_string();
        assert!(
            detail_msg.contains("detailWidth"),
            "错误信息必须点名字段：{detail_msg}"
        );
        assert!(
            detail_msg.contains("260") && detail_msg.contains("480"),
            "错误信息必须写明范围：{detail_msg}"
        );
        assert!(
            !detail_msg.contains("120"),
            "不得残留旧范围 120：{detail_msg}"
        );
    }

    /// 设置广播：只含键名/来源/修订号，不携带任何设置值。
    #[test]
    fn settings_changed_payload_never_contains_values() {
        let payload = settings_changed_payload(
            vec!["theme".to_string(), "http_token".to_string()],
            "workspace",
            42,
        );
        assert_eq!(payload["keys"][0], "theme");
        assert_eq!(payload["keys"][1], "http_token");
        assert_eq!(payload["origin"], "workspace");
        assert_eq!(payload["revision"], 42);
        // 值不在载荷里：没有 secret 字符串，也没有 http_token 的值字段。
        assert!(!payload.to_string().contains("secret-value"));
        assert_eq!(payload.as_object().map(|o| o.len()), Some(3));
    }

    #[test]
    fn window_rect_visibility_math() {
        let main = (0i32, 0i32, 1920u32, 1080u32);
        let left = (-1920i32, 0i32, 1920u32, 1080u32);
        // 完全在屏内
        assert!(is_rect_mostly_visible(
            &WindowRect {
                x: 100,
                y: 100,
                w: 400,
                h: 560
            },
            &[main]
        ));
        // 跨屏（主副屏各占 50%）按可见总面积判定 → 有效
        assert!(is_rect_mostly_visible(
            &WindowRect {
                x: -200,
                y: 100,
                w: 400,
                h: 560
            },
            &[main, left]
        ));
        // 贴边隐藏位（滑出左缘只留 12px）→ 拒绝
        assert!(!is_rect_mostly_visible(
            &WindowRect {
                x: -388,
                y: 300,
                w: 400,
                h: 560
            },
            &[main]
        ));
        // 显示器断连（空列表）→ 保守拒绝
        assert!(!is_rect_mostly_visible(
            &WindowRect {
                x: 100,
                y: 100,
                w: 400,
                h: 560
            },
            &[]
        ));
        // 无效矩形
        assert!(!is_rect_mostly_visible(
            &WindowRect {
                x: 0,
                y: 0,
                w: 0,
                h: 100
            },
            &[main]
        ));
        // 可见占比不足 60%
        assert!(!is_rect_mostly_visible(
            &WindowRect {
                x: 1200,
                y: 100,
                w: 1920,
                h: 560
            },
            &[main]
        ));
    }
}
