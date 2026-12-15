//! system 域的 IPC 封装：应用壳、窗口几何、设置、诊断、备份与场景。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { Settings, MaterialResult, PhraseResolution, SnapDisplayInfo, SnapStateExtra, BackupEntry, BackupMeta, EncryptedBackupResult, UserWidgetPreference, UserPreferencesView, RestoreOutcome, TestDataAudit, AppExitRequest, CapsuleRegionMode, PerformanceDiagnostics, AppBuildInfo, AppRuntimeGitInfo, ScenarioSummary, ScenarioDetail, ScenarioSaveInput, ScenarioEnterResult, DiagnosticQuery, DiagnosticPage, DiagnosticSummary, DiagnosticsStatus, DiagnosticExportResult, DiagnosticClearResult, DiagnosticsExportPreview, DiagnosticsMetricsSummary, SecurityAuditFilter, SecurityAuditPage, SecurityAuditPruneOptions, SecurityAuditPruneReport, ModuleRuntimeStatus, NoteSummary } from "../contracts/models";
/** 帧表命中才返回解析结果；未命中/时间不可解析/整句标题冲突均返回 null（回退普通搜索）。 */
export const resolveCommandPhrase = (input: string) =>
  invoke<PhraseResolution | null>("resolve_command_phrase", { input });

export const setSourceEnabled = (id: string, enabled: boolean) =>
  invoke<void>("set_source_enabled", { id, enabled });

export const mockStartScenario = (sessionTitle: string, outcome: string) =>
  invoke<void>("mock_start_scenario", { sessionTitle, outcome });

/** 跳转 Agent 会话（v0.4 走统一导航：证据化能力 + 诚实降级；返回结构化结果）。
 * `traceId` 可选诊断链路标识，只用于诊断关联，不参与鉴权；不传行为不变。 */
export const openAgentSession = (
  sourceId: string,
  sessionId: string,
  traceId?: string | null,
) =>
  invoke<import("../navigation").NavigationResult>("open_agent_session", {
    sourceId,
    sessionId,
    traceId: traceId ?? null,
  });

export const clearNotifications = () => invoke<void>("clear_notifications");

// ── 设置 ──
export const getSettings = () => invoke<Settings>("get_settings");

export const updateSettings = (patch: Partial<Settings>) =>
  invoke<Settings>("update_settings", { patch });

/**
 * 设置写入广播（跨窗口同步）：只携带**变更键名**，不携带值。
 * 收到后各窗口按需重新读取权威设置（两个 WebView 不共享内存 store）。
 */
export const onSettingsChanged = (
  cb: (payload: { keys: string[]; origin?: string; revision?: number }) => void,
) =>
  listen<{ keys: string[]; origin?: string; revision?: number }>("settings-changed", (e) => {
    const keys = Array.isArray(e.payload?.keys)
      ? e.payload.keys.filter((key): key is string => typeof key === "string")
      : [];
    const origin = typeof e.payload?.origin === "string" ? e.payload.origin : undefined;
    const revision =
      typeof e.payload?.revision === "number" && Number.isFinite(e.payload.revision)
        ? e.payload.revision
        : undefined;
    cb({ keys, origin, revision });
  });

export const saveWindowRect = (rect: { x: number; y: number; w: number; h: number }) =>
  invoke<void>("save_window_rect", { rect });

export const getWindowRect = () =>
  invoke<{ x: number; y: number; w: number; h: number } | null>("get_window_rect");

export const saveSnapState = (
  edge: string,
  hidden: boolean,
  center: number | null = null,
  extra: SnapStateExtra = {},
) =>
  invoke<void>("save_snap_state", {
    state: {
      edge,
      hidden,
      center,
      centerRatio: extra.centerRatio ?? null,
      display: extra.display ?? null,
      form: extra.form ?? null,
    },
  });

export const getSnapState = () =>
  invoke<
    | {
        edge: string;
        hidden: boolean;
        center?: number | null;
        centerRatio?: number | null;
        display?: SnapDisplayInfo | null;
        form?: "capsule" | "tab" | null;
      }
    | null
  >("get_snap_state");

export const exportData = (path: string) => invoke<string>("export_data", { path });

/** `passphrase`：填入时对备份的剪贴板段加密（≥8 字符），恢复需同一口令；留空保持原明文格式。
 *  `recoveryCode`：口令不可用时改用创建备份时展示的一次性恢复密钥。 */
export const importData = (
  path: string,
  allowPartial = false,
  passphrase?: string,
  recoveryCode?: string,
) =>
  invoke<RestoreOutcome>("import_data", {
    path,
    allowPartial,
    passphrase: passphrase ?? null,
    recoveryCode: recoveryCode ?? null,
  });

export const inspectBackup = (path: string) => invoke<BackupMeta>("inspect_backup", { path });

export const backupNow = (full = false, passphrase?: string) =>
  invoke<string>("backup_now", { full, passphrase: passphrase ?? null });

/** 口令加密剪贴板段备份；`withRecovery` 为真时返回一次性恢复密钥。 */
export const backupNowEncrypted = (
  full: boolean,
  passphrase: string,
  withRecovery: boolean,
) =>
  invoke<EncryptedBackupResult>("backup_now_encrypted", {
    full,
    passphrase,
    withRecovery,
  });

export const listBackups = () => invoke<BackupEntry[]>("list_backups");

// ── 用户偏好镜像（语言 / 桌面微件布局）──
// 运行时权威仍是 localStorage；这里只做文件镜像与恢复标记对账。
export const getUserPreferences = () =>
  invoke<UserPreferencesView>("get_user_preferences");

export const setUserPreferences = (
  locale: string | null,
  widgets: UserWidgetPreference[] | null,
  appliedRestoreId: string | null = null,
  appGridOrder: string[] | null = null,
) =>
  invoke<UserPreferencesView>("set_user_preferences", {
    locale,
    widgets,
    appGridOrder,
    appliedRestoreId,
  });

/** 历史压测/自测数据审计：apply=false 只预览，true 会先备份再删除可证明数据。 */
export const auditTestData = (apply = false) =>
  invoke<TestDataAudit>("audit_test_data", { apply });

export const quitApp = () => invoke<void>("quit_app");

/**
 * 主窗口统一关闭入口（自绘 X）：Rust 读取 `window_close_behavior` 后执行
 * 隐藏到托盘或 `request_exit`。前端不再自行决定关闭策略。
 */
export const requestMainWindowClose = () => invoke<void>("request_main_window_close");

export const onAppBeforeExit = (cb: (request: AppExitRequest) => void): Promise<UnlistenFn> =>
  listen<AppExitRequest>("app-before-exit", (event) => cb(event.payload));

/** 回执：true=草稿已落盘或无需落盘；false=保存失败/无守卫，Rust 取消本次退出。 */
export const appExitAck = (requestId: number, ok: boolean) =>
  invoke<boolean>("app_exit_ack", { requestId, ok });

export const onAppExitBlocked = (cb: (reason: string) => void): Promise<UnlistenFn> =>
  listen<{ reason: string }>("app-exit-blocked", (event) => cb(event.payload.reason));

export const setAutostart = (enabled: boolean) => invoke<boolean>("set_autostart", { enabled });

export const applyMode = (mode: string) => invoke<void>("apply_mode", { mode });

/** 显示贴边胶囊；无历史停靠时由主窗吸附引擎选择可用边缘。 */
export const showCapsule = () => invoke<void>("show_capsule");

export const takeCapsuleShowRequest = () => invoke<boolean>("take_capsule_show_request");

/**
 * 领取「本次启动为露出胶囊而显示、但没有停靠记录」的一次性信号。
 *
 * 启动策略在 Rust 判定，落位几何在前端引擎。前端不能用「读取不到 snap_state」
 * 推断该不该自动落位：用户主动解除停靠后同样没有可用记录（edge = "none"），
 * 但那时主窗应当保持隐藏、由工作台作为首屏。
 */
export const takeStartupAutodock = () => invoke<boolean>("take_startup_autodock");

export const onCapsuleShow = (handler: () => void) =>
  listen("capsule-show", () => handler());

/** 胶囊显示失败反馈给当前唯一可见的完整宿主。 */
export const reportCapsuleShowFailure = (message: string) =>
  emitTo("workspace", "capsule-show-failed", { message });

export const onCapsuleShowFailed = (handler: (message: string) => void) =>
  listen<{ message: string }>("capsule-show-failed", (event) => handler(event.payload.message));

// ── 液态玻璃右键菜单（v0.6）──
export const hideContextMenu = () => invoke<void>("hide_context_menu");

/**
 * 下发窗口材质。`preset` 用于隔离清透玻璃：该预设必须保持「无原生模糊」，
 * 后端据此强制 CSS 通道，避免 Win10 Acrylic 把窗口后的桌面糊掉。
 */
export const applyWindowMaterial = (material: string, preset?: string) =>
  invoke<MaterialResult>("apply_window_material", { material, preset });

/**
 * 下发窗口圆角半径（逻辑像素）给 Win32 区域裁剪。
 * 返回 false 表示原生裁剪不可用（CSS 圆角仍在，四角可能露出原生背景直角）。
 */
export const applyWindowRadius = (radius: number) =>
  invoke<boolean>("apply_window_radius", { radius });

/**
 * 透视模式的背景磨砂（2026-12-15）：给**当前窗口**挂/摘原生 Acrylic。
 * CSS 的 `backdrop-filter` 模糊不到窗口后面的其他应用，只有 DWM 的 Acrylic 能。
 * 返回 true 表示原生模糊真的生效；false（非 Windows / 系统不支持 / 调用失败）
 * 时前端退到「把面做实」的 CSS 兜底。
 */
export const applySeeThroughBackdrop = (enabled: boolean, theme: "light" | "dark") =>
  invoke<boolean>("apply_see_through_backdrop", { enabled, theme }).catch(() => false);

export const setHotkeysEnabled = (enabled: boolean) =>
  invoke<void>("set_hotkeys_enabled", { enabled });

/**
 * 分类胶囊区域（Smart Dock Capsule）：把主窗口的 Win32 区域裁成
 * 轨道（折叠态）或「轨道 ∪ 面板」（展开态），区域外不绘制、不命中鼠标。
 * **窗口位置与尺寸不变**——这是命中区稳定的前提。
 * `seq` 为前端单调序号：原生侧据此丢弃迟到的旧请求，保证最终区域由最新状态决定。
 * `panelWidthCss` 是工具面板当前宽度（280–480）：拖拽改变宽度时窗口不动，
 * 只按新宽度重写面板矩形；缺省时由后端按默认 340 处理。
 * 返回 false 表示应用失败或被乱序保护丢弃（前端按可见性兜底，不得假设胶囊形态生效）。
 */
export const applyWindowCapsule = (
  mode: CapsuleRegionMode,
  edge: string,
  seq: number,
  panelWidthCss?: number,
) => invoke<boolean>("apply_window_capsule", { mode, edge, seq, panelWidthCss });

/**
 * 拖拽磁力参数（CSS px）：吸引范围 / 最大额外位移 / 脱离拖动距离。
 *
 * 原生侧在 `WM_MOVING` 里按这组参数修正移动矩形，前端不参与逐帧移动。
 * `enabled=false` 时吸引与阻力同时失效（`snap_enabled` 关闭必须彻底停用）。
 * 返回值表示子类化是否已安装（false = 退化为纯阈值吸附，不影响停靠正确性）。
 */
export const setMagneticDragConfig = (
  enabled: boolean,
  range: number,
  maxLead: number,
  release: number,
) => invoke<boolean>("set_magnetic_drag_config", { enabled, range, maxLead, release });

/**
 * 停靠位（物理像素，齐平位置）：`edge=null` 表示未停靠（阻力失效）。
 * 前端只在停靠事务**提交成功后**下发，解除/关闭吸附/卸载时清除。
 */
export const setMagneticDock = (edge: string | null, x = 0, y = 0) =>
  invoke<boolean>("set_magnetic_dock", { edge, x, y });

/**
 * 拖离解除的鼠标锚定：请求原生在**拖拽循环内**把窗口恢复为 `mode` 的尺寸，
 * 并以「标题栏中心 = 光标」对齐（含工作区钳制，见 `magnetic::undock_anchor_rect`）。
 *
 * **只有用户拖离胶囊的解除路径调用**：按钮解除 / 打开完整页 / 托盘唤回等
 * 路径保持各自原有的定位策略。返回 false = 原生磁力层未安装，
 * 解除流程照常，由调用方按实际恢复后的窗口尺寸回退定位。
 */
export const setUndockAnchor = (mode: string, titlebarCss: number) =>
  invoke<boolean>("set_undock_anchor", { mode, titlebarCss });

/** 锚定请求是否已在拖拽循环内应用（取后复位）；false 时调用方需自行定位。 */
export const takeUndockAnchorApplied = () => invoke<boolean>("take_undock_anchor_applied");

/** 作废尚未应用的锚定请求（解除中止 / 回滚时防残留到下一次拖拽）。 */
export const cancelUndockAnchor = () => invoke<void>("cancel_undock_anchor");

/** 唤回事件：托盘/快捷键等入口发现主窗口"可见但大部分在屏外"时下发，
 *  前端吸附引擎据此安全展开（物理位置在屏外时仅 show/focus 找不回窗口）。 */
export const onSnapRecall = (cb: () => void): Promise<UnlistenFn> =>
  listen("snap-recall", () => cb());

export const performanceDiagnostics = () =>
  invoke<PerformanceDiagnostics>("performance_diagnostics");

export const appBuildInfo = () => invoke<AppBuildInfo>("app_build_info");

export const appRuntimeGitInfo = () => invoke<AppRuntimeGitInfo>("app_runtime_git_info");

export const onModeChanged = (cb: (mode: string) => void): Promise<UnlistenFn> =>
  listen<string>("mode-changed", (e) => cb(e.payload));

export const onThemeChanged = (cb: (theme: string) => void): Promise<UnlistenFn> =>
  listen<string>("theme-changed", (e) => cb(e.payload));

/** 右键菜单切换「边缘吸附方式」后广播：capsule | full（主窗口据此原地切换形态）。 */
export const onSnapFormChanged = (cb: (form: string) => void): Promise<UnlistenFn> =>
  listen<string>("snap-form-changed", (e) => cb(e.payload));

export const onAppReady = (cb: () => void): Promise<UnlistenFn> =>
  listen("app-ready", () => cb());

export const scenarioList = () => invoke<ScenarioSummary[]>("scenario_list", {});

export const scenarioGet = (id: string) => invoke<ScenarioDetail>("scenario_get", { id });

export const scenarioSave = (input: ScenarioSaveInput) =>
  invoke<{ id: string }>("scenario_save", { input });

export const scenarioDelete = (id: string) => invoke<void>("scenario_delete", { id });

export const scenarioDuplicate = (id: string) =>
  invoke<{ id: string }>("scenario_duplicate", { id });

export const scenarioEnter = (id: string) => invoke<ScenarioEnterResult>("scenario_enter", { id });

/** 请求取消在途进入：幂等，未在途返回 false；取消只在项间生效。 */
export const scenarioEnterCancel = (id: string) =>
  invoke<boolean>("scenario_enter_cancel", { id });

export const diagnosticsStatus = () => invoke<DiagnosticsStatus>("diagnostics_status");

export const diagnosticsSetMode = (mode: "normal" | "verbose", minutes?: number) =>
  invoke<DiagnosticsStatus>("diagnostics_set_mode", { mode, minutes });

export const diagnosticsQuery = (filter: DiagnosticQuery = {}) =>
  invoke<DiagnosticPage>("diagnostics_query", { filter });

export const diagnosticsSummary = (filter: DiagnosticQuery = {}) =>
  invoke<DiagnosticSummary>("diagnostics_summary", { filter });

/**
 * 导出脱敏诊断报告（本机文件，不上传、不发送）。
 * `includeSecurityAudit` 默认 false：安全审计事件必须由用户显式授权后才并入导出。
 */
export const diagnosticsExport = (
  filter: DiagnosticQuery = {},
  includeSecurityAudit = false,
) =>
  invoke<DiagnosticExportResult>("diagnostics_export", { filter, includeSecurityAudit });

/** 导出前预览：只读统计，不生成文件、不落盘。 */
export const diagnosticsExportPreview = (
  filter: DiagnosticQuery = {},
  includeSecurityAudit = false,
) =>
  invoke<DiagnosticsExportPreview>("diagnostics_export_preview", {
    filter,
    includeSecurityAudit,
  });

/** 性能指标快照（进程累计窗口；有界聚合，不读历史日志）。 */
export const diagnosticsMetricsSummary = () =>
  invoke<DiagnosticsMetricsSummary>("diagnostics_metrics_summary");

// ── 安全审计（多源统一查询 + 用户显式清理）──────────────────
/** 分页查询安全审计事件（新 → 旧）。未接入的来源通过 `sources` 覆盖状态显式返回。 */
export const securityAuditQuery = (filter: SecurityAuditFilter = {}) =>
  invoke<SecurityAuditPage>("security_audit_query", { filter });

/**
 * 用户显式触发两段式保留清理。**启动路径不得调用**；
 * 未传参数时后端使用默认（元数据 90 天 / 明细 30 天）。
 */
export const securityAuditPrune = (options: SecurityAuditPruneOptions = {}) =>
  invoke<SecurityAuditPruneReport>("security_audit_prune", {
    metadataDays: options.metadataDays,
    detailDays: options.detailDays,
  });

export const diagnosticsClear = () =>
  invoke<DiagnosticClearResult>("diagnostics_clear");

export const diagnosticsOpenDir = () => invoke<void>("diagnostics_open_dir");

export const lifecycleStatus = () =>
  invoke<ModuleRuntimeStatus[]>("lifecycle_status");

export const notesList = (opts?: {
  query?: string | null;
  pinnedOnly?: boolean;
  favoriteOnly?: boolean;
  taskId?: string | null;
  workspaceId?: string | null;
  categoryId?: string | null;
  tag?: string | null;
  limit?: number;
  offset?: number;
}) =>
  invoke<NoteSummary[]>("notes_list", {
    query: opts?.query ?? null,
    pinnedOnly: opts?.pinnedOnly ?? false,
    favoriteOnly: opts?.favoriteOnly ?? false,
    taskId: opts?.taskId ?? null,
    workspaceId: opts?.workspaceId ?? null,
    categoryId: opts?.categoryId ?? null,
    tag: opts?.tag ?? null,
    limit: opts?.limit ?? null,
    offset: opts?.offset ?? null,
  });
