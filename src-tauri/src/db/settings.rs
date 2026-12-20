//! 前端设置快照（与 `application_settings` 键一一对应，缺失走默认值）。
//!
//! 只负责结构、反序列化与读取/规范化；剪贴板配置的 fail-closed 校验与修复
//! 分别在 `db/clipboard.rs`、`db/repair.rs`。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::clipboard::{
    clipboard_u32, clipboard_value, clipboard_value_valid, salvage_invalid_settings,
    ClipboardConfig, ClipboardConfigError, ClipboardConfigErrorKind, CLIPBOARD_ORIGIN_KEY,
    CLIPBOARD_SETTING_KEYS,
};
use super::settings_defaults::*;
use super::Db;
use crate::error::AppResult;
/// 前端设置对象（与 application_settings 键一一对应，缺失走默认值）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_mode")]
    pub mode: String,
    /// 窗口材质：solid（不透明）| glass（毛玻璃，不支持时自动回退 solid）
    #[serde(default = "default_material")]
    pub material: String,
    /// 视觉预设（2026-11 收口）：frosted（默认）| dream-gradient。
    /// 与 theme（明暗）/ material（材质）正交；历史值 liquid-glass / clear
    /// 以及缺失/非法值统一归一为 frosted（见 `normalized_visual_preset`）。
    #[serde(default = "default_visual_preset")]
    pub visual_preset: String,
    /// 已废弃（2026-11）：清透预设下线后不再读取，仅保留键与默认值以兼容旧库/旧备份。
    /// 不做破坏性迁移，旧值原样保留；前端不再写入 `html[data-clear-fg]`。
    #[serde(default = "default_clear_foreground")]
    pub clear_foreground: String,
    #[serde(default = "default_true")]
    pub snap_enabled: bool,
    /// 边缘吸附展示形态：`capsule`（默认，老库缺键自动兼容）| `full`。
    #[serde(default = "default_snap_display_mode")]
    pub snap_display_mode: String,
    /// 桌面层：是否希望在桌面壁纸层显示边缘胶囊；默认关闭。这里只保存用户期望状态
    /// （下次启动按此恢复），运行态（是否已挂载）以 `desktop_layer_status` 为准。
    #[serde(default)]
    pub desktop_layer_enabled: bool,
    /// 桌面层：是否接管原生桌面图标视图（默认关闭）；与总开关分开，关闭桌面层时同步复位。
    #[serde(default)]
    pub desktop_layer_take_over_icons: bool,
    /// 工具面板宽度（CSS px，280–480）：停靠期拖拽面板内侧边调整并持久化。
    /// 前端拖拽即设置入口；旧库缺键按默认 340，不做迁移。
    #[serde(default = "default_capsule_panel_width")]
    pub capsule_panel_width: u32,
    /// 桌面壳层（实验）：是否希望由 Task Dock 接管主屏底边（Dock + 开始菜单）。
    /// 默认关闭；这里只保存用户期望状态（下次启动按此恢复），运行态以
    /// `desktop_shell_status` 为准。
    #[serde(default)]
    pub desktop_shell_enabled: bool,
    /// 桌面壳层：是否由低层键盘钩子接管 Win 键 / Ctrl+Esc 唤起开始菜单（默认开启）。
    #[serde(default = "default_true")]
    pub desktop_shell_win_key: bool,
    #[serde(default)]
    pub autostart: bool,
    #[serde(default = "default_true")]
    pub hotkey_enabled: bool,
    #[serde(default = "default_true")]
    pub http_enabled: bool,
    #[serde(default = "default_http_port")]
    pub http_port: u16,
    #[serde(default)]
    pub http_token: String,
    /// Agent MCP Server（v37）：loopback bridge 开关，默认关闭；
    /// 启用后 stdio MCP 子命令才能经 mcp-transport.json 连入。
    #[serde(default)]
    pub mcp_server_enabled: bool,
    /// Agent 共享工作空间根目录（空 = 数据目录下 `TaskDock-Agent-Workspace`）。
    /// 由用户显式选择，代码不扫描磁盘猜测；与 Git 仓库无绑定。
    #[serde(default)]
    pub agent_workspace_path: String,
    /// 文件监听（默认关闭）：开启后按 20s 轮询受控导入目录。
    #[serde(default)]
    pub agent_workspace_watch_enabled: bool,
    /// 本地 REST API（默认关闭，只监听 127.0.0.1；远程访问本轮不实现）。
    #[serde(default)]
    pub agent_api_enabled: bool,
    #[serde(default = "default_agent_api_port")]
    pub agent_api_port: u16,
    /// 手机接入（v0.16）：允许手机在同一局域网内配对与连接。默认关闭；
    /// 只有显式开启时才监听局域网端口，关闭后立即停止监听并作废配对会话。
    #[serde(default)]
    pub mobile_sync_enabled: bool,
    /// 手机接入监听端口（仅监听局域网 IPv4；默认 47822，需与 Agent 接入端口区分）。
    #[serde(default = "default_mobile_sync_port")]
    pub mobile_sync_port: u16,
    #[serde(default = "default_true")]
    pub mock_enabled: bool,
    #[serde(default = "default_true")]
    pub notify_reminder: bool,
    #[serde(default = "default_true")]
    pub notify_agent: bool,
    #[serde(default)]
    pub notify_muted: bool,
    /// 通知风暴治理：窗口内最多独立弹窗数（1~20）
    #[serde(default = "default_notify_burst")]
    pub notify_burst_max: u32,
    /// 通知风暴治理：限流窗口（秒，10~3600）
    #[serde(default = "default_notify_window")]
    pub notify_rate_window_secs: u32,
    /// 高频完成合并为一条摘要（关闭后逐个弹出，仍受频率上限约束）
    #[serde(default = "default_true")]
    pub notify_done_aggregate: bool,
    /// Agent 异常（waiting/failed）时隐藏态胶囊脉动 + 提示音（v0.6 异常变响）
    #[serde(default = "default_true")]
    pub agent_alert_sound: bool,
    #[serde(default = "default_grace")]
    pub overdue_grace_hours: u32,
    #[serde(default = "default_stale")]
    pub stale_run_minutes: u32,
    #[serde(default = "default_true")]
    pub auto_backup: bool,
    #[serde(default = "default_retain")]
    pub backup_retain_days: u32,
    // ── 事件接入管线 / 保留 / 诊断（v0.5 性能专项；带默认值，旧库无需迁移键）──
    /// 有界队列容量（事件数）
    #[serde(default = "default_ingest_capacity")]
    pub ingest_queue_capacity: usize,
    /// 单事务最大事件数
    #[serde(default = "default_ingest_batch")]
    pub ingest_batch_size: usize,
    /// 合并窗口（毫秒，200~500）
    #[serde(default = "default_ingest_coalesce")]
    pub ingest_coalesce_ms: u64,
    /// agent_events 保留天数（0 = 不按时间清理）
    #[serde(default = "default_event_retention")]
    pub agent_event_retention_days: u32,
    /// agent_events 最大行数（0 = 不按行数清理）
    #[serde(default = "default_event_max_rows")]
    pub agent_event_max_rows: u64,
    /// 清理前是否先归档为 JSONL（默认开启；不静默丢弃历史）
    #[serde(default = "default_true")]
    pub agent_event_archive: bool,
    /// 文件投递单文件上限（字节）
    #[serde(default = "default_inbox_max_file")]
    pub agent_inbox_max_file_bytes: u64,
    /// 文件投递每轮最多处理的文件数
    #[serde(default = "default_inbox_max_files")]
    pub agent_inbox_max_files: usize,
    /// 性能诊断采集开关（关闭后仅保留最小计数，不采样延迟分位）
    #[serde(default = "default_true")]
    pub perf_diagnostics_enabled: bool,
    // ── 导航偏好（v0.4；全部带默认值，旧库无键也能反序列化）──
    /// 优先唤醒现有窗口（而非重复启动）
    #[serde(default = "default_true")]
    pub nav_prefer_focus: bool,
    /// 允许启动未运行的程序（关闭后仅唤醒已有窗口）
    #[serde(default = "default_true")]
    pub nav_allow_launch: bool,
    /// 精准跳转失败时按层级降级（关闭则直接报错）
    #[serde(default = "default_true")]
    pub nav_fallback: bool,
    /// 记住上次选择的窗口（多窗口应用）
    #[serde(default = "default_true")]
    pub nav_remember_window: bool,
    /// 默认浏览器 app_key（空 = 系统默认浏览器）
    #[serde(default)]
    pub nav_default_browser: String,
    /// 生活记录默认货币（ISO 4217 三位代码；空 = 未配置）。
    ///
    /// 只用于「金额已填写但用户没选货币」时补齐；空值时必须让用户显式选择，
    /// 绝不默认假设人民币（任务书 5.1）。
    #[serde(default)]
    pub life_default_currency: String,
    /// 工作区批量启动数量上限
    #[serde(default = "default_workspace_max")]
    pub nav_workspace_max: u32,
    // ── 开发工作台（2026-11）──
    /// 当前关注的开发任务 ID（tasks.id 的字符串形式；空 = 未设置）。
    /// 只由用户显式设置/切换，不自动推断——关联必须有可靠身份依据。
    /// 任务被删除后保留原值，由前端读侧校验并如实展示失效状态，
    /// 不在删除路径联动清理设置（避免给 delete_task 增加隐藏副作用）。
    #[serde(default)]
    pub workbench_current_task: String,
    /// 当前关注的开发项目 ID（dev_projects.id；空 = 未设置）。
    /// 与 workbench_current_task 同一语义：只由用户显式设置/切换，不自动推断；
    /// 项目被删除后保留原值，由前端读侧校验并如实展示失效状态。
    #[serde(default)]
    pub workbench_current_project: String,
    // ── 模块独立启停（v0.5.2；关闭只停本模块的后台动作，Agent 接入不受影响）──
    /// 工作现场：关闭后停止捕获与后台恢复，历史数据保留
    #[serde(default = "default_true")]
    pub workspace_enabled: bool,
    /// 行动中心：长期停用。关闭后 `actions::feed` 返回空 Feed、徽标归零，
    /// 原始 Agent 事件仍照常入库；与临时暂停（`actions_paused`）语义分离。
    #[serde(default = "default_true")]
    pub actions_enabled: bool,
    /// 行动中心临时暂停：只停止自动聚合刷新与徽标更新；历史/通知仍可手动查看，
    /// 原始 Agent 事件继续入库。不得用它替代 `actions_enabled` 的长期停用语义。
    #[serde(default)]
    pub actions_paused: bool,
    /// 提醒调度暂停：暂停期间到期提醒**保持未触发**（不写 fired、不推进重复任务），
    /// 恢复后由既有过期补偿语义补触发。任务、提醒数据与通知历史都不删除。
    #[serde(default)]
    pub reminders_paused: bool,
    // ── 智能剪贴板（v0.5；全部带默认值，旧库无键也能反序列化）──
    /// 全局监听开关（关闭后不再记录任何新的剪贴板内容）
    #[serde(default = "default_true")]
    pub clipboard_enabled: bool,
    /// 临时暂停（与 enabled 区分：恢复时保留用户的总开关偏好）
    #[serde(default)]
    pub clipboard_paused: bool,
    #[serde(default = "default_true")]
    pub clipboard_capture_images: bool,
    #[serde(default = "default_true")]
    pub clipboard_capture_files: bool,
    #[serde(default = "default_true")]
    pub clipboard_capture_html: bool,
    /// 连续截图自动分组
    #[serde(default = "default_true")]
    pub clipboard_auto_group: bool,
    /// 连续截图分组窗口（秒）
    #[serde(default = "default_clip_group_window")]
    pub clipboard_group_window_secs: u32,
    /// 非收藏条目的保留天数
    #[serde(default = "default_clip_retention")]
    pub clipboard_retention_days: u32,
    /// Agent 导出目录保留天数（手动清理与自动清理共用）
    #[serde(default = "default_clip_export_retention")]
    pub clipboard_export_retention_days: u32,
    /// 启动时自动清理过期 Agent 导出（默认关闭，避免静默删除用户文件）
    #[serde(default)]
    pub clipboard_export_auto_purge: bool,
    /// 最大条目数（非收藏、非置顶）
    #[serde(default = "default_clip_max_items")]
    pub clipboard_max_items: u32,
    /// 资产最大占用（MB）
    #[serde(default = "default_clip_max_storage")]
    pub clipboard_max_storage_mb: u32,
    /// 应用排除名单（小写 exe 名，逗号/换行分隔）
    #[serde(default = "default_clip_exclude")]
    pub clipboard_exclude_apps: String,
    /// 逐项粘贴的步骤间隔（毫秒）；文本/链接基准值
    #[serde(default = "default_clip_paste_interval")]
    pub clipboard_paste_interval_ms: u32,
    /// 图片粘贴间隔：目标应用解码大图更慢，默认更保守
    #[serde(default = "default_clip_paste_image_interval")]
    pub clipboard_paste_interval_image_ms: u32,
    /// 富文本粘贴间隔
    #[serde(default = "default_clip_paste_html_interval")]
    pub clipboard_paste_interval_html_ms: u32,
    /// 文件列表粘贴间隔
    #[serde(default = "default_clip_paste_files_interval")]
    pub clipboard_paste_interval_files_ms: u32,
    /// 高置信敏感内容过滤（如 PEM 私钥）；不宣称能识别全部密码/令牌
    #[serde(default = "default_true")]
    pub clipboard_sensitive_filter: bool,
    /// 历史静态加密（ADR-0012）：开启后新采集的正文/HTML 落库前经剪贴板 CEK 加密。
    /// 默认关闭：升级用户保持现状，必须由用户显式开启并配合迁移工具批量加密旧记录；
    /// 未开启时读取路径仍兼容已加密记录（密文前缀驱动，不依赖本开关）。
    #[serde(default)]
    pub clipboard_encrypt_history: bool,
    /// 自动识别图片文字（默认关闭；第一阶段仅保存设置，不接入采集热路径）
    #[serde(default)]
    pub clipboard_ocr_auto: bool,
    /// 全局快速捕获上次选择的类型（task/idea/text/todo/link）
    #[serde(default = "default_capture_last_type")]
    pub quick_capture_last_type: String,
    // ── 文件暂存架（v0.8；全部带默认值，旧库无键也能反序列化）──
    /// 过期自动清理开关（默认关闭：只有用户主动启用才生效）
    #[serde(default)]
    pub shelf_auto_cleanup_enabled: bool,
    /// 无显式过期时间的条目按 created_at + 此天数参与自动清理
    #[serde(default = "default_shelf_retention")]
    pub shelf_retention_days: u32,
    /// 托管副本总配额（MB）；引用模式不计入配额
    #[serde(default = "default_shelf_max_storage")]
    pub shelf_max_storage_mb: u32,
    /// 暂存架可选收集规则（版本化 JSON）。默认空 = 无规则；规则默认关闭，
    /// 只支持「加标签 / 归组」两类可逆动作，不自动移动或删除文件。
    #[serde(default)]
    pub shelf_collect_rules: serde_json::Value,
    // ── 导航入口布局（v0.12；缺失时前端回退注册中心默认值）──
    /// 版本化 JSON：`{ version, left: [], capsule: [], known: {...} }`。
    /// 完整面板与停靠胶囊各自保存显隐与排序；后端只做结构校验，不参与语义合并。
    #[serde(default)]
    pub navigation_layout: serde_json::Value,
    // ── 统一工作台布局（U0；缺失时前端回退默认值）──
    /// 版本化 JSON：`{ version, route, projectId, detailOpen, navWidth, detailWidth }`。
    /// 与 `navigation_layout`（入口显隐/排序）正交：本键只保存工作台外壳自身的
    /// 上次路由、右栏显隐与分栏宽度；后端只做结构校验，不参与语义合并。
    #[serde(default)]
    pub workbench_layout: serde_json::Value,
    // ── 统一提示音 / 语音播报 / 本地语音缓存（v0.13；全部带默认值，旧库无键可反序列化）──
    /// 提示音总开关（与 TTS 总开关、系统通知显示开关相互独立）
    #[serde(default = "default_true")]
    pub audio_sound_enabled: bool,
    /// 提示音音量（0~100）
    #[serde(default = "default_sound_volume")]
    pub audio_sound_volume: u32,
    #[serde(default)]
    pub audio_sound_agent_started: bool,
    #[serde(default = "default_true")]
    pub audio_sound_agent_done: bool,
    #[serde(default = "default_true")]
    pub audio_sound_agent_waiting: bool,
    #[serde(default = "default_true")]
    pub audio_sound_agent_failed: bool,
    #[serde(default)]
    pub audio_sound_agent_disconnected: bool,
    #[serde(default = "default_true")]
    pub audio_sound_task_due: bool,
    #[serde(default = "default_true")]
    pub audio_sound_reminder: bool,
    /// 语音播报总开关（默认关闭；关闭时不初始化 WinRT 引擎）
    #[serde(default)]
    pub tts_enabled: bool,
    /// 自定义语音包功能总开关；默认停用以保持旧版播报行为。
    #[serde(default)]
    pub tts_voice_pack_enabled: bool,
    /// 当前语音包 ID；空值表示未选择。
    #[serde(default)]
    pub tts_voice_pack_id: String,
    /// 固定语音路由：auto | system | custom。
    #[serde(default = "default_tts_voice_route")]
    pub tts_voice_route: String,
    /// 用户选择的语音唯一 ID（空 = 按性别偏好自动选择中文语音）
    #[serde(default)]
    pub tts_voice_id: String,
    /// 性别偏好：auto | female | male（仅用于自动选择，不伪造缺省语音）
    #[serde(default = "default_tts_gender")]
    pub tts_voice_gender: String,
    /// 播报音量（0~100；仅影响播放，不参与合成缓存 Key）
    #[serde(default = "default_tts_volume")]
    pub tts_volume: u32,
    /// 语速百分比（50~200；由合成阶段决定，参与缓存 Key）
    #[serde(default = "default_tts_rate")]
    pub tts_rate: u32,
    #[serde(default = "default_true")]
    pub tts_speak_source: bool,
    #[serde(default)]
    pub tts_speak_title: bool,
    #[serde(default)]
    pub tts_agent_started: bool,
    #[serde(default = "default_true")]
    pub tts_agent_done: bool,
    #[serde(default = "default_true")]
    pub tts_agent_waiting: bool,
    #[serde(default = "default_true")]
    pub tts_agent_failed: bool,
    #[serde(default)]
    pub tts_agent_disconnected: bool,
    #[serde(default = "default_true")]
    pub tts_task_due: bool,
    #[serde(default = "default_true")]
    pub tts_reminder: bool,
    /// 固定语音持久化缓存开关（动态文本始终不落盘）
    #[serde(default = "default_true")]
    pub tts_cache_enabled: bool,
    /// 本地语音缓存容量上限（MB，1~2048，默认 50）
    #[serde(default = "default_tts_cache_max_mb")]
    pub tts_cache_max_mb: u32,
    // ── 项目工作空间（v49）──
    /// 当前打开/关注的工作空间项目 ID（workspace_projects.id；空 = 未设置）。
    /// 只由用户显式选择；项目删除后保留原值，由读侧校验并如实展示失效状态。
    /// 窗口几何 `workspace_window_rect` 属于窗口自管内部状态，不进入前端 Settings 快照。
    #[serde(default)]
    pub workspace_active_project: String,
    // ── 文件工作区布局（U2；缺失时前端回退默认布局）──
    /// 版本化 JSON：`{ version, states: {global|project:<id>}, templates, recentTemplates }`。
    /// 与 `workbench_layout`（工作台外壳）/`navigation_layout`（入口显隐排序）正交；
    /// 结构边界校验在 `commands/settings.rs`，后端只透传，不参与语义合并。
    #[serde(default)]
    pub file_workspace_layouts: serde_json::Value,
    /// 主界面关闭行为（2026-11-22 关闭策略）：`close_window`（默认，工作台关窗驻留
    /// 托盘）| `quit_app`（关闭入口统一走 request_exit 退出整个应用）。
    /// 旧库缺键按默认 `close_window`，不做破坏性迁移；读侧归一化见
    /// `normalized_window_close_behavior`。
    #[serde(default = "default_window_close_behavior")]
    pub window_close_behavior: String,
    /// 工作台透视（2026-12）：开启后工作台窗口内容整层半透明，置顶遮住
    /// IDE / 浏览器时能直接看到下层界面。默认关闭；旧库缺键按关闭处理。
    #[serde(default = "default_workbench_see_through_enabled")]
    pub workbench_see_through_enabled: bool,
    /// 透视档位：`soft`（80% 不透明）| `medium`（55%，默认）| `deep`（30%）。
    /// 读侧归一化见 `normalized_workbench_see_through_level`，写侧枚举校验在
    /// `commands/settings.rs`；一档一个语义值，前端只做档位→CSS 变量映射。
    #[serde(default = "default_workbench_see_through_level")]
    pub workbench_see_through_level: String,
}

impl Default for Settings {
    fn default() -> Self {
        serde_json::from_value(serde_json::json!({})).expect("Settings 默认值可反序列化")
    }
}

impl Settings {
    pub fn load(db: &Db) -> AppResult<Self> {
        let raw = db.all_settings()?;
        // 单个损坏的剪贴板键不能让整套设置回退默认（会连带影响任务/Agent 的
        // 端口、主题、通知等）。这里先剔除不可靠的剪贴板字段，剪贴板的
        // fail-closed 由 `load_clipboard` 单独负责。
        let mut obj = match raw {
            serde_json::Value::Object(obj) => obj,
            _ => serde_json::Map::new(),
        };
        for key in CLIPBOARD_SETTING_KEYS {
            if obj
                .get(*key)
                .map(|v| !clipboard_value_valid(key, v))
                .unwrap_or(false)
            {
                obj.remove(*key);
            }
        }
        // 显示模式是外壳唯一视图判据：反序列化前先剔除非法值（字符串但不在
        // 枚举内 / null / 数字），缺失时由 serde 默认补 "full"。
        // 这样单个损坏的 mode 只影响它自己，不会触发整套设置回退（连带主题、
        // 材质、布局等被重置），也不会把非法值送进前端让三个视图槽全部失活。
        let mode_invalid = obj
            .get("mode")
            .map(|v| !matches!(v.as_str(), Some("minimal" | "compact" | "full")))
            .unwrap_or(false);
        if mode_invalid {
            tracing::warn!("设置中的显示模式非法，已按默认 full 运行");
            obj.remove("mode");
        }
        // v0.13 旧配置兼容：v0.6 的 `agent_alert_sound=false` 只关闭等待/失败提示音；
        // 新库已有独立事件键时不再套用，避免覆盖用户此后在新设置页的选择。
        let legacy_alert_sound_off = obj.get("agent_alert_sound").and_then(|v| v.as_bool())
            == Some(false)
            && obj.get("audio_sound_agent_waiting").is_none()
            && obj.get("audio_sound_agent_failed").is_none();
        let mut s = match serde_json::from_value::<Settings>(serde_json::Value::Object(obj.clone()))
        {
            Ok(s) => s,
            Err(_) => {
                // 单个非关键字段类型损坏（如 theme 写成数字、http_port 写成字符串）
                // 不得让整套设置回退默认值：逐键剔除类型不匹配的字段，只让这些
                // 字段各自回退默认值，主题/导航/窗口等无关偏好保持原值。
                let dropped = salvage_invalid_settings(&mut obj);
                if !dropped.is_empty() {
                    // 只记录键名，不打印值（避免泄露 http_token 等敏感内容）；也不写库，
                    // 数据库原始值保留，供用户在设置页重新保存或人工排查。
                    tracing::warn!(keys = %dropped.join(","), "设置字段类型损坏，仅这些字段回退默认值");
                }
                match serde_json::from_value::<Settings>(serde_json::Value::Object(obj)) {
                    Ok(s) => s,
                    Err(e) => {
                        // 兜底（正常不会到达）：如实记录序列化错误，便于定位残余损坏键。
                        tracing::warn!("设置反序列化失败，本次按默认值运行：{e}");
                        Settings::default()
                    }
                }
            }
        };
        // 预设读侧归一化：旧库/旧备份里的 liquid-glass / clear / 损坏值都不会
        // 进入运行时；只改内存值，不在此写库（持久化回写由 v29 迁移负责）。
        s.visual_preset = normalized_visual_preset(&s.visual_preset).to_string();
        // 显示模式是外壳唯一视图判据：非法值会让前端三个视图槽全部失活
        // （只剩标题栏与背景）。与前端 `resolveWindowMode` 同一规则，读侧收敛。
        if s.mode != normalized_mode(&s.mode) {
            tracing::warn!(mode = %s.mode, "非法显示模式已回退为 full");
            s.mode = normalized_mode(&s.mode).to_string();
        }
        // 关闭行为读侧归一化：旧库缺键由 serde 默认补 close_window；非法值
        // （备份恢复/手工改库）回退默认，绝不把未知策略带进关闭生命周期。
        if s.window_close_behavior != normalized_window_close_behavior(&s.window_close_behavior) {
            tracing::warn!(
                value = %s.window_close_behavior,
                "非法关闭行为设置已回退为 close_window"
            );
            s.window_close_behavior =
                normalized_window_close_behavior(&s.window_close_behavior).to_string();
        }
        // 透视档位读侧归一化：缺键由 serde 默认补 medium；备份恢复/手工改库
        // 带来的未知档位回退 medium，不把无法映射的档位带进运行时。
        if s.workbench_see_through_level
            != normalized_workbench_see_through_level(&s.workbench_see_through_level)
        {
            tracing::warn!(
                value = %s.workbench_see_through_level,
                "非法透视档位已回退为 medium"
            );
            s.workbench_see_through_level =
                normalized_workbench_see_through_level(&s.workbench_see_through_level).to_string();
        }
        if legacy_alert_sound_off {
            // 只映射旧开关实际控制的两类事件，不清空其他默认可播事件。
            s.audio_sound_agent_waiting = false;
            s.audio_sound_agent_failed = false;
        }
        Ok(s)
    }

    /// 剪贴板字段的 fail-closed 解析：缺失键沿用默认（兼容旧库），
    /// 损坏/类型错误/越界/数据库失败都返回错误，调用方必须停止自动采集。
    pub fn reload_clipboard(&mut self, db: &Db) -> Option<ClipboardConfigError> {
        match db.all_settings_raw() {
            Ok(rows) => {
                let raw: HashMap<String, String> = rows.into_iter().collect();
                self.reload_clipboard_raw(&raw)
            }
            Err(_) => Some(ClipboardConfigError {
                kind: ClipboardConfigErrorKind::Database,
                keys: CLIPBOARD_SETTING_KEYS
                    .iter()
                    .map(|k| k.to_string())
                    .collect(),
            }),
        }
    }

    /// 从原始键值解析剪贴板字段；已初始化配置缺少键即 fail-closed。
    pub(super) fn reload_clipboard_raw(
        &mut self,
        raw: &HashMap<String, String>,
    ) -> Option<ClipboardConfigError> {
        let missing: Vec<String> = CLIPBOARD_SETTING_KEYS
            .iter()
            .filter(|key| !raw.contains_key(**key))
            .map(|key| (*key).to_string())
            .collect();
        let mut json_keys = Vec::new();
        let mut type_keys = Vec::new();
        let mut range_keys = Vec::new();

        macro_rules! boolean {
            ($field:ident, $key:literal) => {
                if let Some(v) = clipboard_value::<bool>(&raw, $key, &mut json_keys, &mut type_keys)
                {
                    self.$field = v;
                }
            };
        }
        macro_rules! ranged {
            ($field:ident, $key:literal, $min:expr, $max:expr) => {
                if let Some(v) = clipboard_u32(
                    &raw,
                    $key,
                    $min,
                    $max,
                    &mut json_keys,
                    &mut type_keys,
                    &mut range_keys,
                ) {
                    self.$field = v;
                }
            };
        }

        boolean!(clipboard_enabled, "clipboard_enabled");
        boolean!(clipboard_paused, "clipboard_paused");
        boolean!(clipboard_capture_images, "clipboard_capture_images");
        boolean!(clipboard_capture_files, "clipboard_capture_files");
        boolean!(clipboard_capture_html, "clipboard_capture_html");
        boolean!(clipboard_auto_group, "clipboard_auto_group");
        boolean!(clipboard_sensitive_filter, "clipboard_sensitive_filter");
        boolean!(clipboard_encrypt_history, "clipboard_encrypt_history");
        boolean!(clipboard_export_auto_purge, "clipboard_export_auto_purge");
        boolean!(clipboard_ocr_auto, "clipboard_ocr_auto");
        ranged!(
            clipboard_group_window_secs,
            "clipboard_group_window_secs",
            5,
            600
        );
        ranged!(
            clipboard_retention_days,
            "clipboard_retention_days",
            1,
            3650
        );
        ranged!(
            clipboard_export_retention_days,
            "clipboard_export_retention_days",
            1,
            365
        );
        ranged!(clipboard_max_items, "clipboard_max_items", 20, 50_000);
        ranged!(
            clipboard_max_storage_mb,
            "clipboard_max_storage_mb",
            16,
            102_400
        );
        ranged!(
            clipboard_paste_interval_ms,
            "clipboard_paste_interval_ms",
            100,
            5_000
        );
        ranged!(
            clipboard_paste_interval_image_ms,
            "clipboard_paste_interval_image_ms",
            100,
            5_000
        );
        ranged!(
            clipboard_paste_interval_html_ms,
            "clipboard_paste_interval_html_ms",
            100,
            5_000
        );
        ranged!(
            clipboard_paste_interval_files_ms,
            "clipboard_paste_interval_files_ms",
            100,
            5_000
        );

        if let Some(v) = clipboard_value::<String>(
            raw,
            "clipboard_exclude_apps",
            &mut json_keys,
            &mut type_keys,
        ) {
            let illegal = v.chars().count() > 4096
                || v.chars()
                    .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t');
            if illegal {
                range_keys.push("clipboard_exclude_apps".into());
            } else {
                self.clipboard_exclude_apps = v;
            }
        }

        let had_missing = !missing.is_empty();
        let mut invalid: Vec<String> = missing;
        for key in json_keys.iter().chain(&type_keys).chain(&range_keys) {
            if !invalid.contains(key) {
                invalid.push(key.clone());
            }
        }
        if invalid.is_empty() {
            return None;
        }
        let kind = if had_missing {
            ClipboardConfigErrorKind::Missing
        } else if !json_keys.is_empty() {
            ClipboardConfigErrorKind::Json
        } else if !type_keys.is_empty() {
            ClipboardConfigErrorKind::Type
        } else {
            ClipboardConfigErrorKind::Range
        };
        Some(ClipboardConfigError {
            kind,
            keys: invalid,
        })
    }

    /// 只面向剪贴板调用方：非剪贴板字段为默认值，不能用于任务/Agent 设置。
    pub fn load_clipboard(db: &Db) -> ClipboardConfig {
        match db.all_settings_raw() {
            Ok(rows) => {
                let raw: HashMap<String, String> = rows.into_iter().collect();
                Self::clipboard_config_from_raw(&raw)
            }
            Err(_) => ClipboardConfig {
                settings: Settings::default(),
                error: Some(ClipboardConfigError {
                    kind: ClipboardConfigErrorKind::Database,
                    keys: CLIPBOARD_SETTING_KEYS
                        .iter()
                        .map(|k| k.to_string())
                        .collect(),
                }),
                origin: None,
                // 数据库不可读时授权状态同样未知：按未授权 fail-closed。
                consent: None,
            },
        }
    }

    pub(super) fn clipboard_config_from_raw(raw: &HashMap<String, String>) -> ClipboardConfig {
        let mut settings = Settings::default();
        let settings_error = settings.reload_clipboard_raw(raw);
        let origin = raw
            .get(CLIPBOARD_ORIGIN_KEY)
            .and_then(|s| serde_json::from_str::<String>(s).ok());
        // 授权记录独立解析：缺失/损坏/版本不认识都按未授权处理（fail-closed）。
        let consent = match crate::clipboard::consent::parse_record(
            raw.get(crate::clipboard::consent::CONSENT_KEY)
                .map(|s| s.as_str()),
        ) {
            Ok(record) => record,
            Err(e) => {
                tracing::warn!("剪贴板授权记录不可用，按未授权处理：{e}");
                None
            }
        };
        let consent_error = if consent.is_none() {
            Some(ClipboardConfigError {
                kind: ClipboardConfigErrorKind::Consent,
                keys: vec![crate::clipboard::consent::CONSENT_KEY.to_string()],
            })
        } else {
            None
        };
        ClipboardConfig {
            settings,
            // 设置结构错误优先报告（更具体）；授权异常在其后补齐。
            error: settings_error.or(consent_error),
            origin,
            consent,
        }
    }

    /// 设置界面读取：配置异常时把剪贴板字段展示为「已停用 + 已暂停」，
    /// 其他模块设置保持原值（绝不因剪贴板损坏影响任务/Agent）。
    pub fn load_display(db: &Db) -> AppResult<Self> {
        let mut settings = Self::load(db)?;
        if settings.reload_clipboard(db).is_some() {
            settings.clipboard_enabled = false;
            settings.clipboard_paused = true;
        }
        Ok(settings)
    }

    pub fn clipboard_setting_default(key: &str) -> Option<serde_json::Value> {
        let d = Settings::default();
        Some(match key {
            "clipboard_enabled" => serde_json::json!(d.clipboard_enabled),
            "clipboard_paused" => serde_json::json!(d.clipboard_paused),
            "clipboard_capture_images" => serde_json::json!(d.clipboard_capture_images),
            "clipboard_capture_files" => serde_json::json!(d.clipboard_capture_files),
            "clipboard_capture_html" => serde_json::json!(d.clipboard_capture_html),
            "clipboard_auto_group" => serde_json::json!(d.clipboard_auto_group),
            "clipboard_group_window_secs" => serde_json::json!(d.clipboard_group_window_secs),
            "clipboard_retention_days" => serde_json::json!(d.clipboard_retention_days),
            "clipboard_export_retention_days" => {
                serde_json::json!(d.clipboard_export_retention_days)
            }
            "clipboard_export_auto_purge" => serde_json::json!(d.clipboard_export_auto_purge),
            "clipboard_max_items" => serde_json::json!(d.clipboard_max_items),
            "clipboard_max_storage_mb" => serde_json::json!(d.clipboard_max_storage_mb),
            "clipboard_exclude_apps" => serde_json::json!(d.clipboard_exclude_apps),
            "clipboard_paste_interval_ms" => serde_json::json!(d.clipboard_paste_interval_ms),
            "clipboard_paste_interval_image_ms" => {
                serde_json::json!(d.clipboard_paste_interval_image_ms)
            }
            "clipboard_paste_interval_html_ms" => {
                serde_json::json!(d.clipboard_paste_interval_html_ms)
            }
            "clipboard_paste_interval_files_ms" => {
                serde_json::json!(d.clipboard_paste_interval_files_ms)
            }
            "clipboard_sensitive_filter" => serde_json::json!(d.clipboard_sensitive_filter),
            "clipboard_encrypt_history" => serde_json::json!(d.clipboard_encrypt_history),
            "clipboard_ocr_auto" => serde_json::json!(d.clipboard_ocr_auto),
            _ => return None,
        })
    }
}
