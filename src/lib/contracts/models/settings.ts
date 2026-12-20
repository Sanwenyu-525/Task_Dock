//! 从 `models.ts` 拆出的设置契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

import type { ShelfRuleSet } from "./file-ops";

export interface Settings {
  theme: "light" | "dark" | "system";
  mode: "minimal" | "compact" | "full";
  /** 窗口材质：solid 不透明 | glass 毛玻璃（系统不支持时自动回退 solid） */
  material: "solid" | "glass";
  /**
   * 视觉预设（v0.6/v0.9）：dream-gradient 梦幻渐变 | liquid-glass 液态玻璃
   * | frosted 柔光玻璃 | clear 清透玻璃。
   * 与 theme / material 正交；旧库缺失该键时后端返回默认值，前端对未知值也做回退。
   */
  visual_preset: "dream-gradient" | "liquid-glass" | "frosted" | "clear";
  /** 清透模式前景配色：auto 跟随明暗主题 | dark 深色文字 | light 浅色文字。 */
  clear_foreground: "auto" | "dark" | "light";
  snap_enabled: boolean;
  /**
   * 边缘吸附展示形态：capsule 胶囊隐藏（默认，老用户兼容）| full 完整面板。
   * 完整面板停靠不强制置顶；仅影响停靠后的展示，不改变窗口生命周期。
   */
  snap_display_mode: "capsule" | "full";
  /** 桌面层：是否在桌面壁纸层显示边缘胶囊；默认关闭。运行态（是否已挂载）以 desktop_layer_status 为准。 */
  desktop_layer_enabled?: boolean;
  /** 桌面层：是否接管原生桌面图标视图（隐藏原生图标视图，由桌面层绘制图标）；默认关闭。 */
  desktop_layer_take_over_icons?: boolean;
  /**
   * 主界面关闭行为（2026-11-22 关闭策略）：close_window 关窗驻留托盘（默认，
   * 旧库缺键由后端补默认值）| quit_app 所有主界面关闭入口统一退出整个应用
   * （走 request_exit 的 app-before-exit 保存握手与管线排空）。
   */
  window_close_behavior: "close_window" | "quit_app";
  /**
   * 工具面板宽度（CSS px，280–480）：停靠期拖拽面板内侧边调整并持久化。
   * 旧库缺键时后端返回默认 340；前端读侧仍按胶囊契约收敛。
   */
  capsule_panel_width: number;
  autostart: boolean;
  hotkey_enabled: boolean;
  http_enabled: boolean;
  http_port: number;
  http_token: string;
  mcp_server_enabled: boolean;
  /** 手机接入（v0.16）：允许局域网配对与连接，默认关闭。 */
  mobile_sync_enabled?: boolean;
  /** 手机接入监听端口（默认 47822，需与 Agent 接入端口区分）。 */
  mobile_sync_port?: number;
  mock_enabled: boolean;
  notify_reminder: boolean;
  notify_agent: boolean;
  notify_muted: boolean;
  /** 通知风暴治理：窗口内最多独立弹窗数（1~20） */
  notify_burst_max: number;
  /** 通知风暴治理：限流窗口（秒，10~3600） */
  notify_rate_window_secs: number;
  /** 高频完成合并为一条摘要 */
  notify_done_aggregate: boolean;
  /** Agent 异常（waiting/failed）时隐藏态胶囊脉动 + 提示音（v0.6 异常变响） */
  agent_alert_sound: boolean;
  // ── 统一提示音 / 语音播报 / 本地缓存（v0.13，后端缺键时有默认值）──
  audio_sound_enabled?: boolean;
  audio_sound_volume?: number;
  audio_sound_agent_started?: boolean;
  audio_sound_agent_done?: boolean;
  audio_sound_agent_waiting?: boolean;
  audio_sound_agent_failed?: boolean;
  audio_sound_agent_disconnected?: boolean;
  audio_sound_task_due?: boolean;
  audio_sound_reminder?: boolean;
  tts_enabled?: boolean;
  tts_voice_id?: string;
  tts_voice_gender?: "auto" | "female" | "male";
  tts_volume?: number;
  tts_rate?: number;
  tts_speak_source?: boolean;
  tts_speak_title?: boolean;
  tts_agent_started?: boolean;
  tts_agent_done?: boolean;
  tts_agent_waiting?: boolean;
  tts_agent_failed?: boolean;
  tts_agent_disconnected?: boolean;
  tts_task_due?: boolean;
  tts_reminder?: boolean;
  tts_cache_enabled?: boolean;
  tts_cache_max_mb?: number;
  /** 自定义固定语音片段：仅在现有 TTS 总开关开启时参与语音路由。 */
  tts_voice_pack_enabled?: boolean;
  tts_voice_pack_id?: string;
  tts_voice_route?: "auto" | "system" | "custom";
  overdue_grace_hours: number;
  stale_run_minutes: number;
  auto_backup: boolean;
  backup_retain_days: number;
  // 接入管线 / 事件保留 / 诊断（v0.5）
  ingest_queue_capacity: number;
  ingest_batch_size: number;
  ingest_coalesce_ms: number;
  agent_event_retention_days: number;
  agent_event_max_rows: number;
  agent_event_archive: boolean;
  agent_inbox_max_file_bytes: number;
  agent_inbox_max_files: number;
  perf_diagnostics_enabled: boolean;
  // 导航偏好（v0.4）
  nav_prefer_focus: boolean;
  nav_allow_launch: boolean;
  nav_fallback: boolean;
  nav_remember_window: boolean;
  nav_default_browser: string;
  /** 生活记录默认货币（空 = 未配置，填写金额时必须让用户显式选择）。 */
  life_default_currency: string;
  nav_workspace_max: number;
  /** 开发工作台（2026-11）：当前关注的开发任务 ID（tasks.id 字符串；空 = 未设置）。 */
  workbench_current_task: string;
  /**
   * 开发现场（2026-11 Round 1）：当前开发项目 ID（dev_projects.id，UUID 字符串；
   * 空 = 未设置）。旧库缺键时后端返回空串，前端读侧按可选处理。
   */
  workbench_current_project?: string;
  /** 工作空间（v49）：当前活跃的工作空间项目 ID；空/未设置 = 无活跃项目。 */
  workspace_active_project?: string;  // 模块独立启停（v0.5 整改）
  workspace_enabled: boolean;
  actions_enabled: boolean;
  /** 行动中心临时暂停：只停自动聚合刷新与徽标，历史仍可手动查看。 */
  actions_paused?: boolean;
  /**
   * 提醒调度暂停（v0.15）：暂停期间到期提醒保持未触发，恢复后按既有过期
   * 补偿语义补触发；任务/提醒数据不删除。旧库缺省为 false。
   */
  reminders_paused?: boolean;
  // 智能剪贴板（v0.5）
  clipboard_enabled: boolean;
  clipboard_paused: boolean;
  clipboard_capture_images: boolean;
  clipboard_capture_files: boolean;
  clipboard_capture_html: boolean;
  clipboard_auto_group: boolean;
  clipboard_group_window_secs: number;
  clipboard_retention_days: number;
  /** Agent 导出目录保留天数：手动清理与启动自动清理共用 */
  clipboard_export_retention_days: number;
  /** 启动时自动清理过期 Agent 导出；默认 false，避免静默删除用户文件 */
  clipboard_export_auto_purge: boolean;
  clipboard_max_items: number;
  clipboard_max_storage_mb: number;
  clipboard_exclude_apps: string;
  clipboard_paste_interval_ms: number;
  clipboard_paste_interval_image_ms: number;
  clipboard_paste_interval_html_ms: number;
  clipboard_paste_interval_files_ms: number;
  clipboard_sensitive_filter: boolean;
  /**
   * 剪贴板历史静态加密（ADR-0012）：默认 false，旧库保持明文行为；
   * 开启后新采集的正文/HTML 以 CEK 密文落库，旧记录需迁移后才变密文。
   * 读取路径兼容两种格式（密文前缀驱动），不依赖本开关。
   */
  clipboard_encrypt_history?: boolean;
  /**
   * 自动识别图片文字（v0.13）：默认 false。第一阶段只保存设置，
   * 不接入采集热路径；手动「提取文字」始终可用。
   */
  clipboard_ocr_auto?: boolean;
  /**
   * 快速捕获上次使用的类型（v0.7）：task | idea | text | todo | link。
   * 旧库缺省该键时后端补默认 "task"；前端再做一次归一兜底。
   */
  quick_capture_last_type?: string;
  // 文件暂存架（v0.8）：自动过期清理默认关闭；旧库缺省走后端默认值
  shelf_auto_cleanup_enabled?: boolean;
  shelf_retention_days?: number;
  shelf_max_storage_mb?: number;
  /** 可选收集规则（版本化 JSON）：默认空；规则默认关闭，只支持加标签/归组。 */
  shelf_collect_rules?: ShelfRuleSet;
  /**
   * 导航入口布局（v0.12）：完整面板与停靠胶囊各自的可见入口 + 排序。
   * 版本化 JSON 对象，结构见 `src/lib/navVisibility.ts`；缺失或损坏时前端回退
   * 注册中心默认值，后端只做对象级校验，不参与语义合并。
   */
  navigation_layout?: unknown;
  /**
   * 统一工作台布局（U0）：上次路由、项目、右栏显隐与分栏宽度。
   * 版本化 JSON 对象，结构见 `src/lib/workbenchLayout.ts`；缺失或损坏时前端回退
   * 默认值，后端只做结构边界校验，不参与语义合并。
   */
  workbench_layout?: unknown;
  /**
   * 工作台透视（2026-12）：开启后工作台窗口内容整层半透明（约 55% 不透明），
   * 置顶挡住 IDE / 浏览器时能直接看到下层界面；再次关闭恢复不透明。
   * 只由工作台顶栏「透视」按钮写入；旧库缺键视为关闭。主窗口不消费这两个键。
   */
  workbench_see_through_enabled?: boolean;
  /**
   * 透视档位：soft（80% 不透明）| medium（55%，默认）| deep（30%）。
   * 与 Rust `normalized_workbench_see_through_level` 同一枚举；未知值前端回退 medium。
   */
  workbench_see_through_level?: "soft" | "medium" | "deep";
  /**
   * 文件工作区布局（U2）：global/项目态布局快照 + 自定义模板 + 最近模板。
   * 版本化 JSON 对象，结构见 `src/lib/filesWorkspace/persist.ts`；缺失或损坏时
   * 前端回退默认布局，后端只做结构边界校验，不参与语义合并。
   */
  file_workspace_layouts?: unknown;
  /**
   * 桌面壳层（2026-12-18）：用 Task Dock 的 Dock + 开始菜单替换 Windows 原生
   * 任务栏与开始菜单；默认关闭，首次开启需用户确认。
   */
  desktop_shell_enabled?: boolean;
  /** 桌面壳层 Win 键 / Ctrl+Esc 唤起开始菜单（全局键盘钩子，可单独关闭）；默认开启。 */
  desktop_shell_win_key?: boolean;
}
