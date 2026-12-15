//! `Settings` 的 serde 默认值与小范围归一化函数。
//!
//! 默认值只服务反序列化缺失键；写侧枚举校验仍由 `commands/settings.rs` 负责。
pub(super) fn default_window_close_behavior() -> String {
    "close_window".into()
}

/// 关闭行为读侧归一化（与 `validate_setting` 的写侧枚举同一规则）：
/// 缺失由 serde 默认补齐；历史备份/手工改库带来的非法值一律回退 `close_window`。
pub fn normalized_window_close_behavior(value: &str) -> &'static str {
    match value {
        "quit_app" => "quit_app",
        _ => "close_window",
    }
}

pub(super) fn default_theme() -> String {
    "system".into()
}
pub(super) fn default_mode() -> String {
    "full".into()
}
pub(super) fn default_material() -> String {
    "glass".into()
}
pub(super) fn default_visual_preset() -> String {
    "frosted".into()
}

/// 视觉预设读侧归一化（与前端 `resolveVisualPreset` 同一规则）：
/// - `frosted` / `dream-gradient` 原样返回；
/// - 历史值 `liquid-glass` / `clear` → `frosted`；
/// - 缺失/损坏/非法 → `frosted`。
pub fn normalized_visual_preset(value: &str) -> &'static str {
    match value {
        "dream-gradient" => "dream-gradient",
        "frosted" => "frosted",
        "liquid-glass" | "clear" => "frosted",
        _ => "frosted",
    }
}

/// 显示模式读侧归一化（与前端 `resolveWindowMode` 同一规则）：
/// - `minimal` / `compact` / `full` 原样返回；
/// - 缺失/损坏/非法 → `full`（外壳始终存在一个有效视图槽）。
pub fn normalized_mode(value: &str) -> &'static str {
    match value {
        "minimal" => "minimal",
        "compact" => "compact",
        _ => "full",
    }
}
pub(super) fn default_clear_foreground() -> String {
    "auto".into()
}
pub(super) fn default_snap_display_mode() -> String {
    "capsule".into()
}
/// 工具面板默认宽度（与前端 `PANEL_WIDTH_CSS` / window_shape 常量一致）。
pub(super) fn default_capsule_panel_width() -> u32 {
    340
}
pub(super) fn default_true() -> bool {
    true
}
pub(super) fn default_http_port() -> u16 {
    47821
}
pub(super) fn default_mobile_sync_port() -> u16 {
    47822
}
/// Agent REST API 默认端口：与 http(47821)、手机接入(47822) 明确分段。
pub(super) fn default_agent_api_port() -> u16 {
    47911
}
pub(super) fn default_grace() -> u32 {
    24
}
pub(super) fn default_stale() -> u32 {
    15
}
pub(super) fn default_notify_burst() -> u32 {
    3
}
pub(super) fn default_notify_window() -> u32 {
    60
}
pub(super) fn default_retain() -> u32 {
    7
}
pub(super) fn default_ingest_capacity() -> usize {
    1024
}
pub(super) fn default_ingest_batch() -> usize {
    100
}
pub(super) fn default_ingest_coalesce() -> u64 {
    250
}
pub(super) fn default_event_retention() -> u32 {
    30
}
pub(super) fn default_event_max_rows() -> u64 {
    200_000
}
pub(super) fn default_inbox_max_file() -> u64 {
    4 * 1024 * 1024
}
pub(super) fn default_inbox_max_files() -> usize {
    200
}
pub(super) fn default_workspace_max() -> u32 {
    8
}
pub(super) fn default_clip_group_window() -> u32 {
    45
}
pub(super) fn default_clip_retention() -> u32 {
    30
}
pub(super) fn default_clip_export_retention() -> u32 {
    7
}
pub(super) fn default_clip_max_items() -> u32 {
    1000
}
pub(super) fn default_clip_max_storage() -> u32 {
    512
}
pub(super) fn default_clip_exclude() -> String {
    "keepass.exe,keepassxc.exe,1password.exe,bitwarden.exe,lastpass.exe,dashlane.exe,enpass.exe"
        .into()
}
pub(super) fn default_clip_paste_interval() -> u32 {
    350
}
pub(super) fn default_clip_paste_image_interval() -> u32 {
    1200
}
pub(super) fn default_clip_paste_html_interval() -> u32 {
    600
}
pub(super) fn default_clip_paste_files_interval() -> u32 {
    900
}
pub(super) fn default_capture_last_type() -> String {
    "task".into()
}
pub(super) fn default_sound_volume() -> u32 {
    70
}
pub(super) fn default_tts_gender() -> String {
    "auto".into()
}
pub(super) fn default_tts_voice_route() -> String {
    "auto".into()
}
pub(super) fn default_tts_volume() -> u32 {
    80
}
pub(super) fn default_tts_rate() -> u32 {
    100
}
pub(super) fn default_tts_cache_max_mb() -> u32 {
    50
}
/// 工作台透视（2026-12）：默认关闭，窗口保持原样不透明。
pub(super) fn default_workbench_see_through_enabled() -> bool {
    false
}
/// 透视档位默认值：`medium`（55% 不透明度），与前端档位表同一取值。
pub(super) fn default_workbench_see_through_level() -> String {
    "medium".into()
}

/// 透视档位读侧归一化（与前端 `SEE_THROUGH_LEVELS` 写侧枚举同一规则）：
/// - `soft` / `medium` / `deep` 原样返回；
/// - 缺失/损坏/手工改库的非法值 → `medium`（绝不把未知档位带进运行时）。
pub fn normalized_workbench_see_through_level(value: &str) -> &'static str {
    match value {
        "soft" => "soft",
        "deep" => "deep",
        _ => "medium",
    }
}
pub(super) fn default_shelf_retention() -> u32 {
    30
}
pub(super) fn default_shelf_max_storage() -> u32 {
    2048
}
