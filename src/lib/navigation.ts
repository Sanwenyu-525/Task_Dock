//! 统一导航桥接层：与 Rust navigation 模块的类型化 invoke 封装。
//!
//! 语义对齐后端：前端只传目标 ID 与行为偏好，不透传可执行路径/参数；
//! 所有结果如实携带 verification_level / fallback_used，UI 不得夸大成功。

import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invokeCommand as invoke, sanitizeForUser } from "./errors";
import type {
  BrowserAssignReport,
  BrowserGroup,
  NavigationTargetType,
  NavTarget,
  TaskNavLink,
} from "./contracts/navigation";
export type {
  NavigationTargetType,
  NavTarget,
  WindowMemory,
  TaskNavLink,
  BrowserGroup,
  BrowserAssignReport,
} from "./contracts/navigation";


export interface NavigationResult {
  success: boolean;
  requested_action: string;
  actual_action: string | null;
  fallback_used: boolean;
  target_id: string;
  reason?: string;
  verification_level: string;
}


export interface TargetInput {
  target_type: NavigationTargetType;
  display_name: string;
  exe_path?: string;
  launch_args?: string;
  working_dir?: string;
  app_user_model_id?: string;
  url?: string;
  path?: string;
  agent_source_id?: string;
  agent_session_id?: string;
  window_title_hint?: string;
  icon?: string;
  category?: string;
  overwrite_name?: boolean;
  /**
   * 显式覆盖已有目标的自定义配置（启动参数/工作目录/标题/图标/分类）。
   * 扫描建议默认 false：重复关联同一软件时只复用现有目标，不静默覆盖。
   */
  overwrite_config?: boolean;
  /** 仅 url 目标：指定浏览器（application 目标 id）；空字符串 = 清除覆盖 */
  browser_target_id?: string;
}

export interface TargetPatch {
  display_name?: string;
  icon?: string;
  favorite?: boolean;
  hidden?: boolean;
  window_title_hint?: string;
  category?: string;
  /** 显式修改启动参数（唯一覆盖入口；空字符串清空） */
  launch_args?: string;
  /** 显式修改工作目录（空字符串清空） */
  working_dir?: string;
  /** 仅 url 目标：指定浏览器（application 目标 id；空字符串清除覆盖） */
  browser_target_id?: string;
}

/** 任务关联行（含目标明细 + 实时运行状态）。 */

export interface DiscoveredApp {
  app_key: string;
  display_name: string;
  category: string;
  exe_path: string;
  launch_args: string;
  working_dir: string;
  app_user_model_id: string;
  window_title_hint: string;
  source: string;
  /** 后端扫描分层：normal 默认展示；advanced 默认折叠、可「显示高级项」；
   * invalid 不应出现在结果中（旧缓存可能没有该字段，按 normal 处理）。 */
  tier?: "normal" | "advanced" | "invalid";
}

export interface AppScanResult {
  apps: DiscoveredApp[];
  scanned_at: string;
  duration_ms: number;
  counts: Record<string, number>;
  /** 来源级诊断：startmenu_truncated / uwp_scan_failed / uwp_scan_timeout 等
   * （区分「没有匹配」与「发现不完整」） */
  diagnostics?: Record<string, number>;
  /** 本次扫描被取消：apps 只含取消前已发现的部分结果，不能当作完整扫描 */
  cancelled?: boolean;
}

export interface WindowInfo {
  hwnd: number;
  pid: number;
  title: string;
  class_name: string;
  is_minimized: boolean;
  exe_path: string | null;
}


export interface NavLogRow {
  id: string;
  target_id: string;
  target_name: string;
  requested_action: string;
  actual_action: string | null;
  success: boolean;
  fallback_used: boolean;
  reason: string;
  verification_level: string;
  created_at: string;
}

export interface AgentNavCapabilities {
  source_id: string;
  can_launch: CapabilityStatus;
  can_focus_window: CapabilityStatus;
  can_open_workspace: CapabilityStatus;
  can_resume_session: CapabilityStatus;
}

export interface CapabilityStatus {
  supported: boolean;
  evidence: string;
  note: string;
}

export interface NavigateOptions {
  action?: string;
  fallback?: boolean;
  window_hwnd?: number;
  task_link_id?: string;
}

/** 渐进扫描批次（后端按来源推送；`scan_id` 用于隔离过期请求）。 */
export interface AppScanBatch {
  scan_id: string;
  /** startmenu | known | app_paths | registry | uwp */
  source: string;
  /** 本批新增（app_key 已去重） */
  apps: DiscoveredApp[];
  /** 含本批在内的累计发现数 */
  discovered: number;
  sources_done: number;
  sources_total: number;
}

// ── 扫描与目标 ──
export const navScanApps = (force = false, scanId?: string) =>
  invoke<AppScanResult>("nav_scan_apps", { force, scanId: scanId ?? null });

/**
 * 取消一次在途扫描（按 scan_id）。只置后端取消标志，立即返回；
 * 返回 false = 该请求已结束或不存在，调用方不得据此声称「已取消」，
 * 必须以后续 `navScanApps` 的真实返回（`cancelled`）为准。
 */
export const navCancelScan = (scanId: string) =>
  invoke<boolean>("nav_cancel_scan", { scanId });

/** 订阅渐进扫描批次；调用方必须在扫描结束后注销，避免重复监听。 */
export const onNavScanBatch = (handler: (batch: AppScanBatch) => void): Promise<UnlistenFn> =>
  listen<AppScanBatch>("nav-scan-batch", (event) => handler(event.payload));

/**
 * 真实应用图标（无图标返回 null）。
 * `light` 表示近白/浅色图标：浅色主题下需要克制的自适应底衬与轮廓保障对比度。
 * 只传「已保存目标 id」「扫描发现的 app_key」或窗口选择页的真实 exe 路径；
 * 后端对 exe 路径做绝对路径/.exe/存在/非解释器校验。
 */
export interface AppIconData {
  url: string;
  light: boolean;
}
export const navAppIcon = (identity: {
  targetId?: string;
  appKey?: string;
  exePath?: string;
}) =>
  invoke<AppIconData | null>("nav_app_icon", {
    targetId: identity.targetId ?? null,
    appKey: identity.appKey ?? null,
    exePath: identity.exePath ?? null,
  });
export const navListWindows = () => invoke<WindowInfo[]>("nav_list_windows");

// ── 网站图标（真实 Favicon）──
export interface WebsiteFaviconData {
  /** data:image/...;base64,...，由后端安全抓取并缓存 */
  data_url: string;
  mime: string;
  source_url: string;
  fetched_at: string;
  /** true = 命中 7 天本地缓存，本次未发起网络请求 */
  cached: boolean;
}
/**
 * 获取网站图标。后端只接受 http/https，私有/回环地址直接拒绝；
 * `force=true` 跳过缓存（卡片菜单「刷新图标」）。
 */
export const navWebsiteFavicon = (url: string, force = false) =>
  invoke<WebsiteFaviconData>("nav_website_favicon", { url, force });

// ── 浏览器书签导入（Chrome / Edge 本地 Bookmarks 文件）──
export interface BookmarkSource {
  /** `chrome` / `edge` */
  browser: string;
  /** 展示名：Chrome / Edge */
  label: string;
  /** 配置目录名：Default / Profile 1 … */
  profile: string;
  path: string;
}

export interface BookmarkImportReport {
  total: number;
  imported: number;
  created: number;
  existing: number;
  groupsCreated: number;
  skippedInvalid: number;
  truncated: boolean;
}

/** 列出本机存在的书签来源（不含解析计数，打开菜单时才查）。 */
export const navBookmarkSources = () => invoke<BookmarkSource[]>("nav_bookmark_sources");

/** 从指定书签文件导入网址；`createGroups` 为真时把第一层书签文件夹建成浏览器分区。 */
export const navImportBookmarks = (path: string, createGroups = true) =>
  invoke<BookmarkImportReport>("nav_import_bookmarks", { path, createGroups });

/** 某应用目标的候选窗口（后端按进程身份过滤，含微信/QQ 等多进程宿主的子窗口） */
export const navListTargetWindows = (targetId: string) =>
  invoke<WindowInfo[]>("nav_list_target_windows", { targetId });
export const navListTargets = (includeHidden = false) =>
  invoke<NavTarget[]>("nav_list_targets", { includeHidden });
/** 已保存应用目标的实时运行状态（按需查询一次，不做轮询；非 application 目标不返回）。 */
export const navTargetRunningStates = (ids: string[]) =>
  invoke<Record<string, string>>("nav_target_running_states", { ids });
/** 优雅关闭窗口结果：closed = 已消失数；stillOpen 非空表示应用可能在等「是否保存」确认。 */
export interface TargetWindowCloseReport {
  requested: number;
  closed: number;
  stillOpen: string[];
}
/** 按目标身份优雅关闭其全部顶层窗口（WM_CLOSE，不结束进程、不抢焦点；窗口每次现查现关）。 */
export const navCloseTargetWindows = (targetId: string) =>
  invoke<TargetWindowCloseReport>("nav_close_target_windows", { targetId });
/** 强制结束进程结果：matched = 匹配进程数（含子进程），failedPids = 结束失败（权限/竞争）。 */
export interface TargetProcessKillReport {
  matched: number;
  killed: number;
  failedPids: number[];
}
/** 按目标身份强制结束其全部相关进程（TerminateProcess，破坏性动作）。
    前端必须先经确认弹窗取得用户同意才可调用；后端不做二次确认。 */
export const navKillTargetProcesses = (targetId: string) =>
  invoke<TargetProcessKillReport>("nav_kill_target_processes", { targetId });
/** 请求退出结果：processTotal = 参与进程数，processExited = 有界等待内确认退出的数，
    postedThreads = 成功投递 WM_QUIT 的线程数（无消息队列的线程投不到，属正常）。 */
export interface TargetProcessQuitReport {
  processTotal: number;
  processExited: number;
  postedThreads: number;
}
/** 请求目标身份的全部进程自行退出（向其线程投递 WM_QUIT，等价应用自己的「退出」
    命令：保存配置、移除托盘图标后正常结束）。不是强杀；不配合的应用如实报未
    完全退出，前端引导改用「结束进程」。 */
export const navQuitTargetProcesses = (targetId: string) =>
  invoke<TargetProcessQuitReport>("nav_quit_target_processes", { targetId });
export const navSaveTarget = (input: TargetInput) =>
  invoke<NavTarget>("nav_save_target", { input });
/** 由真实窗口保存「指定窗口快捷方式」：后端即时解析稳定身份，HWND 不落库、不聚焦当前窗口。 */
export const navSaveWindowTarget = (hwnd: number, displayName?: string) =>
  invoke<NavTarget>("nav_save_window_target", {
    hwnd,
    displayName: displayName ?? null,
  });
export const navUpdateTarget = (id: string, patch: TargetPatch) =>
  invoke<void>("nav_update_target", { id, patch });
export const navDeleteTarget = (id: string) =>
  invoke<void>("nav_delete_target", { id });

// ── 浏览器分区（navigation 领域自己的实体）────────────────────────

export const navBrowserGroupsList = () =>
  invoke<BrowserGroup[]>("nav_browser_groups_list");

export const navBrowserGroupCreate = (name: string) =>
  invoke<BrowserGroup>("nav_browser_group_create", { name });

export const navBrowserGroupRename = (id: string, name: string) =>
  invoke<void>("nav_browser_group_rename", { id, name });

export const navBrowserGroupUpdateAppearance = (
  id: string,
  iconKey: BrowserGroup["icon_key"],
  colorToken: BrowserGroup["color_token"],
) =>
  invoke<void>("nav_browser_group_update_appearance", {
    id,
    iconKey,
    colorToken,
  });

/** 删除分区：分区内网址回到未分组，不删除网址。 */
export const navBrowserGroupDelete = (id: string) =>
  invoke<void>("nav_browser_group_delete", { id });

export const navBrowserGroupsReorder = (orderedIds: string[]) =>
  invoke<void>("nav_browser_groups_reorder", { orderedIds });

/** 批量归组：group_id=null 表示未分组；严格事务，任一成员非法整批回滚。 */
export const navBrowserUrlsAssign = (targetIds: string[], groupId: string | null) =>
  invoke<BrowserAssignReport>("nav_browser_urls_assign", { targetIds, groupId });

/** 分区内网址排序；不接受跨分区移动。 */
export const navBrowserUrlsReorder = (
  groupId: string | null,
  orderedIds: string[],
) => invoke<void>("nav_browser_urls_reorder", { groupId, orderedIds });

/** 修改网址身份：保留 id、分区、收藏、历史记录与任务关联。 */
export const navUpdateUrl = (id: string, url: string) =>
  invoke<NavTarget>("nav_update_url", { id, url });
/** 把真实存在的 Agent 会话登记为可信目标（后端核验会话身份，前端不自造路径）。 */
export const navSaveAgentSessionTarget = (
  sourceId: string,
  sessionId: string,
  displayName?: string,
  workingDir?: string,
) =>
  invoke<NavTarget>("nav_save_agent_session_target", {
    sourceId,
    sessionId,
    displayName: displayName ?? null,
    workingDir: workingDir ?? null,
  });
/** 用户显式指定窗口身份（后端由 hwnd 即时解析为 类名+标题 稳定身份并落库；hwnd 不持久化） */
export const navPickWindowIdentity = (targetId: string, hwnd: number) =>
  invoke<{ class_name: string; title: string }>("nav_pick_window_identity", { targetId, hwnd });
/** 记住的窗口身份（类名+标题，不含 HWND）；无记忆为 null。 */
export const navWindowMemory = (targetId: string) =>
  invoke<{ class_name: string; title: string } | null>("nav_window_memory", { targetId });
export const navForgetWindow = (targetId: string) =>
  invoke<void>("nav_forget_window", { targetId });
export const navPickTaskWindow = (linkId: string, hwnd: number) =>
  invoke<void>("nav_pick_task_window", { linkId, hwnd });
export const navLinkTaskWindow = (taskId: string, targetId: string, hwnd: number) =>
  invoke<string>("nav_link_task_window", { taskId, targetId, hwnd });
export const navForgetTaskWindow = (linkId: string) =>
  invoke<void>("nav_forget_task_window", { linkId });
export const navSetTaskWindowFallback = (linkId: string, fallback: string) =>
  invoke<void>("nav_set_task_window_fallback", { linkId, fallback });
export const navRecentLogs = (limit = 50) =>
  invoke<NavLogRow[]>("nav_recent_logs", { limit });
export const navPruneLogs = (keep = 200) =>
  invoke<number>("nav_prune_logs", { keep });

// ── 任务关联 ──
export const navLinkTask = (
  taskId: string,
  targetId: string,
  isDefault = false,
  launchBehavior = "default",
) =>
  invoke<string>("nav_link_task", {
    taskId,
    targetId,
    isDefault,
    launchBehavior,
  });
export const navUnlinkTask = (linkId: string) =>
  invoke<void>("nav_unlink_task", { linkId });
export const navUpdateTaskLink = (
  linkId: string,
  patch: { displayOrder?: number; isDefault?: boolean; launchBehavior?: string },
) =>
  invoke<void>("nav_update_task_link", {
    linkId,
    displayOrder: patch.displayOrder,
    isDefault: patch.isDefault,
    launchBehavior: patch.launchBehavior,
  });
export const navTaskTargets = (taskId: string) =>
  invoke<TaskNavLink[]>("nav_task_targets", { taskId });
export const navAllTaskLinks = () => invoke<TaskNavLink[]>("nav_all_task_links");

// ── 跳转 ──
export const navNavigate = (targetId: string, options?: NavigateOptions) =>
  invoke<NavigationResult>("nav_navigate", { targetId, options: options ?? null });

// ── Agent 导航 ──
export const navAgentCapabilities = (sourceId: string) =>
  invoke<AgentNavCapabilities>("nav_agent_capabilities", { sourceId });
export const navAgentAction = (sourceId: string, action: "open_app" | "focus_window") =>
  invoke<NavigationResult>("nav_agent_action", { sourceId, action });
export const navAgentOpenWorkspace = (sourceId: string, dir: string) =>
  invoke<NavigationResult>("nav_agent_open_workspace", { sourceId, dir });

// ── 展示辅助（纯函数，可测试）──

export const TARGET_TYPE_LABELS: Record<NavigationTargetType, string> = {
  application: "应用",
  url: "网址",
  file: "文件",
  directory: "目录",
  agent_session: "Agent 会话",
};

export const CATEGORY_LABELS: Record<string, string> = {
  browser: "浏览器",
  im: "通讯",
  music: "音乐",
  dev: "开发",
  file: "文件管理",
  uwp: "应用商店",
  other: "其他",
};

/** 目标/应用的首字母头像色（无真实图标时的稳定视觉身份）。 */
export function avatarHue(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) {
    h = (h * 31 + key.charCodeAt(i)) % 360;
  }
  return h;
}

/**
 * 「运行中」统一口径：有窗口或仅后台进程（托盘驻留）都算运行中。
 * 完整应用中心与胶囊应用面板共用，避免一边显示绿点、一边不置顶的分裂。
 */
export const RUNNING_TARGET_STATES: ReadonlySet<string> = new Set(["has_window", "process_only"]);

/** 按目标 id 判断运行中；`unavailable`（配置失效）不算运行中。 */
export function isTargetRunning(
  states: Readonly<Record<string, string>>,
  id: string,
): boolean {
  return RUNNING_TARGET_STATES.has(states[id] ?? "");
}

/** 运行状态 → 徽标语义（不可用/运行中/未运行）。 */
export function stateBadge(state: string): { label: string; tone: "ok" | "idle" | "bad" } {
  switch (state) {
    case "has_window":
      return { label: "窗口已打开", tone: "ok" };
    case "process_only":
      return { label: "后台运行", tone: "idle" };
    case "always":
      return { label: "可用", tone: "ok" };
    case "agent":
      return { label: "Agent", tone: "idle" };
    case "unavailable":
      return { label: "已失效", tone: "bad" };
    default:
      return { label: "未运行", tone: "idle" };
  }
}

/** 验证级别 → 用户可读说明（如实反馈，不夸大）。 */
export function verificationLabel(level: string): string {
  switch (level) {
    case "window-confirmed":
      return "已确认窗口";
    case "window-visible":
      // 窗口出现了，但没能置前：不等于"已确认"，也不该说"失败"
      return "窗口已出现（未置前）";
    case "process-spawned":
      return "进程已启动";
    case "launch-requested":
      return "已请求启动";
    case "delegated":
      return "已交系统处理";
    case "requested-unverified":
      return "已请求，未核实";
    default:
      return "未执行";
  }
}

/** 结果 → Toast 文案（含降级与验证级别提示；原因统一脱敏，不展示本地路径）。 */
export function resultMessage(r: NavigationResult, name: string): string {
  const reason = r.reason ? sanitizeForUser(r.reason) : "";
  if (!r.success) {
    return `「${name}」跳转失败：${reason || "未知原因"}`;
  }
  const v = verificationLabel(r.verification_level);
  if (r.fallback_used) {
    return `「${name}」${v}${reason ? `（${reason}）` : ""}`;
  }
  return `「${name}」${v}`;
}

/** 目标菜单条目（索引必须与 DOM 顺序一致，键盘导航才不错位）。 */
export interface TargetMenuItem {
  key: string;
  kind: "workspace" | "target";
  link?: TaskNavLink;
}

/**
 * 构建目标菜单条目列表。
 *
 * 工作区入口（若有）永远排在第 0 位，普通目标依次后移。
 * 旧实现的键盘索引只指向 links，导致工作区入口既拿不到焦点也无法用 Enter 触发。
 */
export function buildTargetMenuItems(
  links: TaskNavLink[],
  hasWorkspace: boolean,
): TargetMenuItem[] {
  const items: TargetMenuItem[] = [];
  if (hasWorkspace) items.push({ key: "__workspace__", kind: "workspace" });
  for (const l of links) items.push({ key: l.id, kind: "target", link: l });
  return items;
}

/** 方向键移动（循环），越界自动回绕；空列表返回 0。 */
export function moveMenuIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  return ((current + delta) % length + length) % length;
}
