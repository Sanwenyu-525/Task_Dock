//! 统一工作台外壳布局（U0）：版本化协议 + 安全迁移 + 串行写入。
//!
//! 与既有两层布局正交：
//! 1. `navigation_layout`（入口显隐/排序）继续由 `navVisibility.ts` 管理，工作台
//!    侧栏直接复用同一份配置，**不另建第二份导航配置**；
//! 2. `workspace_instances.layout_json`（项目专业模块顺序）继续由
//!    `workspaceProfiles.ts` 管理；
//! 3. 本文件只新增第三层「工作台外壳布局」：上次路由、当前项目、右栏显隐与
//!    分栏宽度。存储键 `application_settings.workbench_layout`（后端只做结构校验）。
//!
//! 兼容与回退：缺失/损坏/未知版本都不白屏 —— 逐字段校验，非法字段各自回默认，
//! 未知字段忽略；宽度钳制到可用范围；`route` 必须是已注册功能 ID。

import { useMemo } from "react";
import type { Tab } from "./contracts/navigation";
import { useSettingsStore } from "../store/useSettingsStore";

/** SQLite 设置键（ALLOWED_KEYS 已登记；后端只校验结构）。 */
export const WORKBENCH_LAYOUT_SETTING_KEY = "workbench_layout";

/** 结构版本：合并语义或字段含义发生破坏性变化时才递增。 */
export const WORKBENCH_LAYOUT_VERSION = 2;

/**
 * 工作台呈现模式（ADR-0013）：用户级偏好，只描述「进入项目工作空间时用哪套导航」。
 *
 * - `global`：保留全局左侧导航，项目内继续用横向模块导航（v1 用户升级后的默认）；
 * - `immersive`：隐藏全局左侧导航，由当前项目 Profile 的纵向专属导航替代。
 *
 * 偏好不等于有效状态：是否真的呈现沉浸态由 `isEffectiveImmersive()` 派生，
 * 不另建 `isImmersive` state，避免偏好与当前 route/项目脱节。
 */
export const WORKBENCH_PRESENTATIONS = ["global", "immersive"] as const;

export type WorkbenchPresentation = (typeof WORKBENCH_PRESENTATIONS)[number];

/**
 * 呈现模式切换的应用内事件名（P1，ADR-0013）。
 * 快捷键运行时只派发事件，不直接持有外壳状态：工作空间外壳监听后调用
 * `togglePresentation()`；外壳未挂载时事件无人消费，不产生副作用。
 */
export const WORKBENCH_IMMERSIVE_TOGGLE_EVENT = "taskdock:workbench-immersive-toggle";

/**
 * 有效沉浸态：偏好为沉浸 **且** 当前确实停在已选项目的工作空间。
 *
 * 离开 `workspace` 路由（例如从顶栏召回全局功能）或没有项目时自动失效，
 * 但不改用户偏好——回到项目后按偏好恢复。
 */
export function isEffectiveImmersive(
  presentation: WorkbenchPresentation,
  route: WorkbenchRoute,
  hasSelectedProject: boolean,
): boolean {
  return presentation === "immersive" && route === "workspace" && hasSelectedProject;
}

/**
 * 工作台可路由功能：`home`（工作台首页）+ 全部逻辑 Tab。
 * 契约测试会核对它与导航注册中心的 `tabs` 完全一致，防止两边漂移。
 */
export const WORKBENCH_ROUTES = [
  "home",
  "workbench",
  "workspace",
  "files",
  "tasks",
  "life",
  "vault",
  "agents",
  "apps",
  "browser",
  "widgets",
  "actions",
  "clipboard",
  "mobile",
  "inbox",
  "shelf",
  "workflows",
  "history",
  "roadmap",
  "capability",
  "component-library",
  "settings",
  "help",
  "diagnostics",
  "resource",
] as const;

export type WorkbenchRoute = (typeof WORKBENCH_ROUTES)[number];

export interface WorkbenchLayout {
  version: number;
  /** 上次所在功能（无项目也可用）。 */
  route: WorkbenchRoute;
  /** 上次选择的工作空间项目；无效/删除后由外壳读侧降级。 */
  projectId: string | null;
  /** 右侧上下文栏（通用页面）是否展开。 */
  detailOpen: boolean;
  /**
   * 小说项目的右侧上下文栏是否展开（2026-12-20）。
   *
   * 小说写作页面已经有自己的章节资料/场景资料栏，通用上下文栏默认收起；
   * 与通用 `detailOpen` 分开保存，不影响其他类型项目的既有偏好。
   */
  novelDetailOpen: boolean;
  /** 左侧导航宽度（CSS px）。 */
  navWidth: number;
  /** 右侧上下文栏宽度（CSS px）。 */
  detailWidth: number;
  /** 呈现模式偏好（v2）；缺失/非法按 `global` 兜底，老用户升级不改界面。 */
  workspacePresentation: WorkbenchPresentation;
  /**
   * 项目专属导航（沉浸态）是否折叠为图标轨（2026-11-29）。
   *
   * 只是界面偏好：不影响模块、路由与项目数据。缺失时按展开处理（老配置不改变观感）。
   */
  workspaceNavCollapsed: boolean;
}

/**
 * 图标轨宽度（CSS px）：左右内边距 12 + 居中图标 20 + 两侧浮动命中区余量。
 * 名称放不下时整列收成这个宽度：只剩居中图标，手柄与 × 改为行内浮层，
 * 保留 24px 命中区、悬停/键盘聚焦才显现（见 `workbench.css` 的
 * `data-nav-compact` 规则），因此宽度不再需要为三条轨道预留 96px。
 */
export const WORKBENCH_NAV_WIDTH_RAIL = 72;
/** 最小可拖拽宽度 = 图标轨；宽态下限由实测的“名称所需宽度”决定。 */
export const WORKBENCH_NAV_WIDTH_MIN = WORKBENCH_NAV_WIDTH_RAIL;
export const WORKBENCH_NAV_WIDTH_MAX = 320;
/**
 * 兜底折叠阈值：实测不到名称所需宽度（jsdom、首次绘制前）时才按 180px 判定。
 * 正常运行由 `shouldCompactWorkbenchNavLabels` 传入实测名称宽度：宽度一旦低于
 * 名称所需宽度，名称就会被省略号遮盖，此时整列收成图标轨，不留“半个名称”的中间态。
 */
export const WORKBENCH_NAV_LABELS_COMPACT_BELOW_WIDTH = 180;

/**
 * 名称折叠余量（CSS px）：名称固有宽度之外再留几像素。
 * 只在宽态下限（名称刚好放得下）上生效，避免文字右缘与分栏边界顶死的临界抖动；
 * 图标轨本身是 72px，因此这个余量不会把折叠阈值推到 180px 兜底附近。
 */
export const WORKBENCH_NAV_LABEL_TRAILING_GAP = 4;

/** 名称折叠判据：实际宽度按整像素取整后低于名称所需宽度即进入图标轨。 */
export function shouldCompactWorkbenchNavLabels(
  width: number,
  labelFitWidth: number = WORKBENCH_NAV_LABELS_COMPACT_BELOW_WIDTH,
): boolean {
  return Math.round(width) < Math.round(labelFitWidth);
}

/** 导航呈现的两项结果：渲染宽度 + 是否进入图标态（名称折叠）。 */
export interface WorkbenchNavPresentation {
  width: number;
  compact: boolean;
}

/**
 * 导航单态解析（R13）：渲染宽度与名称折叠必须来自**同一次判定**。
 *
 * 旧实现分别计算 `effectiveNavWidth = narrowWindow ? 72 : navWidth` 与
 * `compact = narrowWindow || shouldCompact(navWidth)`：当 compact=true 但存档宽度
 * 仍是 96/180 等宽值时，CSS 收起名称、面板却仍按旧宽度渲染，出现
 * 「图标导航 + 一大段空白侧栏」。这里把两者收敛成一个稳态：
 * - 窄窗：固定图标轨；
 * - 拖拽中：宽度连续跟手，折叠随实时宽度变化（不吸附，松手才走
 *   `resolveWorkbenchNavWidth`）；
 * - 其余：compact 时渲染宽度**必须**是图标轨宽度，宽态才用设定宽度。
 */
export function resolveWorkbenchNavPresentation(
  settingsWidth: number,
  labelFitWidth: number | null | undefined,
  narrowWindow: boolean,
  resizing: boolean,
): WorkbenchNavPresentation {
  if (narrowWindow) return { width: WORKBENCH_NAV_WIDTH_RAIL, compact: true };
  const compact = shouldCompactWorkbenchNavLabels(settingsWidth, labelFitWidth ?? undefined);
  if (resizing) return { width: settingsWidth, compact };
  return compact
    ? { width: WORKBENCH_NAV_WIDTH_RAIL, compact: true }
    : { width: settingsWidth, compact: false };
}

/**
 * 把任意宽度吸附到两个稳态之一：图标轨，或名称能完整显示的宽态（≥ 名称所需宽度）。
 * 中间宽度会让名称被省略号遮盖，因此低于名称所需宽度一律落到图标轨。
 */
export function resolveWorkbenchNavWidth(width: number, labelFitWidth?: number | null): number {
  const rounded = Math.round(width);
  if (typeof labelFitWidth === "number" && Number.isFinite(labelFitWidth) && labelFitWidth > 0) {
    if (rounded < Math.round(labelFitWidth)) return WORKBENCH_NAV_WIDTH_RAIL;
  }
  return Math.min(Math.max(rounded, WORKBENCH_NAV_WIDTH_MIN), WORKBENCH_NAV_WIDTH_MAX);
}
export const WORKBENCH_DETAIL_WIDTH_MIN = 260;
export const WORKBENCH_DETAIL_WIDTH_MAX = 480;

/**
 * 项目专属导航（沉浸态）宽度档位（CSS px）。
 *
 * `WORKSPACE_NAV_WIDTH_EXPANDED` 是展开档上限与 CSS 兜底值；实际展开宽度跟随
 * `WorkbenchLayout.navWidth`，在 180–216px 之间收敛。事实源仍在这里，
 * `immersiveWorkspace.css` 只消费 `.wb-project` 上的 `--ws-nav-width` 内联变量；
 * `@container ws-nav (max-width: 128px)` 阈值必须大于图标轨宽度、小于展开宽度
 * 下限，否则会出现「文字没藏住」或「展开态也藏文字」。契约测试校验三者的关系。
 */
export const WORKSPACE_NAV_WIDTH_EXPANDED = 216;
export const WORKSPACE_NAV_WIDTH_RAIL = 72;

const DEFAULTS = {
  route: "home" as WorkbenchRoute,
  projectId: null as string | null,
  detailOpen: true,
  // 小说项目默认收起通用上下文栏；用户手动展开后记住选择。
  novelDetailOpen: false,
  // 对照四张大型工作台效果图：左导航约 200px、右栏约 300px，
  // 把剩余宽度留给中央内容区（1180 窗口下中央 ≈ 660px，与效果图比例一致）。
  navWidth: 200,
  detailWidth: 304,
  // 升级默认必须是 global：v1 老用户不应因为新增字段就突然看不到全局导航。
  workspacePresentation: "global" as WorkbenchPresentation,
  // 2026-11-29：默认展开，老配置不会被折叠成图标轨。
  workspaceNavCollapsed: false,
};

/**
 * 工作台外壳默认值（只含分栏与显隐，不含主题/导航排序等其它设置）。
 * 设置页的「恢复工作台默认布局」与测试共用同一份数字，避免两处漂移。
 */
export const WORKBENCH_DEFAULT_CHROME = {
  detailOpen: DEFAULTS.detailOpen,
  novelDetailOpen: DEFAULTS.novelDetailOpen,
  navWidth: DEFAULTS.navWidth,
  detailWidth: DEFAULTS.detailWidth,
} as const;

export function defaultWorkbenchLayout(): WorkbenchLayout {
  return { version: WORKBENCH_LAYOUT_VERSION, ...DEFAULTS };
}

export interface WorkbenchLayoutNormalization {
  config: WorkbenchLayout;
  /** 输入版本与当前版本不一致（已按字段对齐迁移）。 */
  migrated: boolean;
  /** 被丢弃/回退的非法字段数量。 */
  dropped: number;
  /** `settings` = 有效对象；`default` = 缺失或整体损坏。 */
  source: "settings" | "default";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function isRouteId(value: unknown): value is WorkbenchRoute {
  return typeof value === "string" && (WORKBENCH_ROUTES as readonly string[]).includes(value);
}

/** 项目 ID：非空、去空白、长度受限、无控制字符；其他一律 null。 */
export function normalizeProjectId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return null;
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return null;
  }
  return trimmed;
}

/**
 * 归一化任意来源的工作台布局。绝不抛错：每个字段独立回退。
 */
export function normalizeWorkbenchLayout(raw: unknown): WorkbenchLayoutNormalization {
  if (!isRecord(raw)) {
    return { config: defaultWorkbenchLayout(), migrated: false, dropped: 0, source: "default" };
  }
  // version 是结构契约：缺失/非正整数视为整体损坏，回默认而不是「猜字段」。
  const declared = raw.version;
  if (typeof declared !== "number" || !Number.isInteger(declared) || declared <= 0) {
    return { config: defaultWorkbenchLayout(), migrated: false, dropped: 0, source: "default" };
  }

  let dropped = 0;
  const migrated = declared !== WORKBENCH_LAYOUT_VERSION;

  let route: WorkbenchRoute = DEFAULTS.route;
  if (isRouteId(raw.route)) {
    route = raw.route;
  } else if (raw.route !== undefined) {
    dropped += 1;
  }

  let projectId: string | null = null;
  if (raw.projectId === null || raw.projectId === undefined) {
    projectId = null;
  } else {
    projectId = normalizeProjectId(raw.projectId);
    if (projectId === null) dropped += 1;
  }

  let detailOpen = DEFAULTS.detailOpen;
  if (typeof raw.detailOpen === "boolean") {
    detailOpen = raw.detailOpen;
  } else if (raw.detailOpen !== undefined) {
    dropped += 1;
  }

  // 小说上下文栏偏好同属 v2 追加字段：缺失静默按默认收起处理，不改变其他项目偏好。
  let novelDetailOpen = DEFAULTS.novelDetailOpen;
  if (typeof raw.novelDetailOpen === "boolean") {
    novelDetailOpen = raw.novelDetailOpen;
  } else if (raw.novelDetailOpen !== undefined) {
    dropped += 1;
  }

  const widthOf = (
    value: unknown,
    fallback: number,
    min: number,
    max: number,
  ): number => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      if (value !== undefined) dropped += 1;
      return fallback;
    }
    const rounded = Math.round(value);
    return clamp(rounded, min, max);
  };

  // 模式偏好是 v2 新增字段：v1 缺失时静默补 `global`（不算丢弃，否则老用户首次
  // 读取就会看到一条“配置已回退”的噪音）；只有显式写了非法值才计入 dropped。
  let workspacePresentation: WorkbenchPresentation = DEFAULTS.workspacePresentation;
  if (
    typeof raw.workspacePresentation === "string" &&
    (WORKBENCH_PRESENTATIONS as readonly string[]).includes(raw.workspacePresentation)
  ) {
    workspacePresentation = raw.workspacePresentation as WorkbenchPresentation;
  } else if (raw.workspacePresentation !== undefined) {
    dropped += 1;
  }

  // 折叠偏好同属 v2 追加字段：缺失静默补 false（老配置首次读取不弹噪音），
  // 只有显式写了非布尔值才计入 dropped。
  let workspaceNavCollapsed = DEFAULTS.workspaceNavCollapsed;
  if (typeof raw.workspaceNavCollapsed === "boolean") {
    workspaceNavCollapsed = raw.workspaceNavCollapsed;
  } else if (raw.workspaceNavCollapsed !== undefined) {
    dropped += 1;
  }

  return {
    config: {
      version: WORKBENCH_LAYOUT_VERSION,
      route,
      projectId,
      detailOpen,
      novelDetailOpen,
      navWidth: widthOf(
        raw.navWidth,
        DEFAULTS.navWidth,
        WORKBENCH_NAV_WIDTH_MIN,
        WORKBENCH_NAV_WIDTH_MAX,
      ),
      detailWidth: widthOf(
        raw.detailWidth,
        DEFAULTS.detailWidth,
        WORKBENCH_DETAIL_WIDTH_MIN,
        WORKBENCH_DETAIL_WIDTH_MAX,
      ),
      workspacePresentation,
      workspaceNavCollapsed,
    },
    migrated,
    dropped,
    source: "settings",
  };
}

/** 从后端设置派生当前布局（缺失/损坏 → 默认）。 */
export function selectWorkbenchLayout(settings: unknown): WorkbenchLayout {
  return normalizeWorkbenchLayout(
    (settings as Record<string, unknown> | null)?.[WORKBENCH_LAYOUT_SETTING_KEY],
  ).config;
}

/** React 侧唯一读取入口：只订阅设置值，不制造第二份布局状态。 */
export function useWorkbenchLayout(): WorkbenchLayout {
  const raw = useSettingsStore((s) => s.settings?.[WORKBENCH_LAYOUT_SETTING_KEY]);
  return useMemo(() => normalizeWorkbenchLayout(raw).config, [raw]);
}

// ── 串行写入（读-改-写）────────────────────────────────────────────────
//
// 快速拖动分栏/连续切页时，后一次写入必须基于前一次已落库的结果，而不是渲染时
// 的旧快照；写入失败直接抛错，由调用方就地反馈（不制造开关与配置不一致的假成功）。

let writeChain: Promise<void> = Promise.resolve();

function enqueueWrite(task: () => Promise<void>): Promise<void> {
  const run = writeChain.then(task, task);
  writeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function persistWorkbenchLayout(
  mutate: (current: WorkbenchLayout) => WorkbenchLayout,
): Promise<void> {
  return enqueueWrite(async () => {
    const store = useSettingsStore.getState();
    if (!store.settings) throw new Error("设置尚未加载，请稍后重试");
    const current = selectWorkbenchLayout(store.settings);
    const next = normalizeWorkbenchLayout({
      ...mutate(current),
      version: WORKBENCH_LAYOUT_VERSION,
    }).config;
    await store.update({ [WORKBENCH_LAYOUT_SETTING_KEY]: next });
  });
}

export function setWorkbenchRoute(route: WorkbenchRoute): Promise<void> {
  return persistWorkbenchLayout((current) => ({ ...current, route }));
}

export function setWorkbenchProject(projectId: string | null): Promise<void> {
  return persistWorkbenchLayout((current) => ({
    ...current,
    projectId: normalizeProjectId(projectId),
  }));
}

export function setWorkbenchDetailOpen(detailOpen: boolean): Promise<void> {
  return persistWorkbenchLayout((current) => ({ ...current, detailOpen }));
}

export function setWorkbenchNovelDetailOpen(novelDetailOpen: boolean): Promise<void> {
  return persistWorkbenchLayout((current) => ({ ...current, novelDetailOpen }));
}

export function setWorkbenchNavWidth(navWidth: number): Promise<void> {
  return persistWorkbenchLayout((current) => ({ ...current, navWidth }));
}

export function setWorkbenchDetailWidth(detailWidth: number): Promise<void> {
  return persistWorkbenchLayout((current) => ({ ...current, detailWidth }));
}

/**
 * 切换呈现模式（ADR-0013）。只改这一个字段：route、项目、右栏与分栏宽度原样保留，
 * 因此“进入/退出沉浸”不会顺带改动用户的工作台布局。
 */
export function setWorkbenchPresentation(
  workspacePresentation: WorkbenchPresentation,
): Promise<void> {
  return persistWorkbenchLayout((current) => ({ ...current, workspacePresentation }));
}

/**
 * 项目专属导航折叠偏好（2026-11-29）。
 *
 * 只改一个布尔字段：不改 route / 项目 / 宽度，也不写 `layout_json`。
 * 失败直接抛错，由调用方回滚界面并提示，绝不显示「已折叠但没记住」的假成功。
 */
export function setWorkbenchWorkspaceNavCollapsed(
  workspaceNavCollapsed: boolean,
): Promise<void> {
  return persistWorkbenchLayout((current) => ({ ...current, workspaceNavCollapsed }));
}

/**
 * 恢复工作台外壳默认布局：**只**重置导航宽度、详情栏宽度与详情栏开关。
 * 主题、材质、导航排序/显隐、当前路由与当前项目都不在重置范围内——
 * 用户调整的是分栏手感，不应把产品配置一并抹掉。
 */
export function resetWorkbenchChromeLayout(): Promise<void> {
  return persistWorkbenchLayout((current) => ({
    ...current,
    ...WORKBENCH_DEFAULT_CHROME,
  }));
}

/** 旧版没有该键时视为「未写入」（与损坏区分，供迁移判断）。 */
export function hasStoredWorkbenchLayout(settings: unknown): boolean {
  return (
    normalizeWorkbenchLayout(
      (settings as Record<string, unknown> | null)?.[WORKBENCH_LAYOUT_SETTING_KEY],
    ).source === "settings"
  );
}

/** 路由是否是合法功能 ID（导航协议 / 持久化共用）。 */
export function isWorkbenchRoute(value: unknown): value is WorkbenchRoute {
  return isRouteId(value);
}

/** 逻辑 Tab → 工作台路由（两者取值一致；保留显式函数便于类型收敛）。 */
export function routeForTab(tab: Tab): WorkbenchRoute {
  return tab;
}

/** 测试/调试用：等待当前写入链落定。 */
export function __flushWorkbenchLayoutWrites(): Promise<void> {
  return writeChain;
}

/** 供测试重置（不导出到业务代码路径）。 */
export function __resetWorkbenchLayoutWritesForTests(): void {
  writeChain = Promise.resolve();
}

// 保持设置就绪判据在 hook 层唯一：外壳据此决定何时开始写入布局。
export function useWorkbenchLayoutReady(): boolean {
  return useSettingsStore((s) => s.settings !== null);
}
