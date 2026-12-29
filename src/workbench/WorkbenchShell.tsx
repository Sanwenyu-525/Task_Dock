import { onCapsuleShowFailed } from "../lib/bridge";
import OnboardingOverlay from "../components/onboarding/OnboardingOverlay";
//! 统一大型完整工作台外壳（U0）。
//!
//! 窗口职责（唯一大型功能宿主，label = `workspace`）：
//! - 左侧全局导航：**唯一入口注册中心** `navigationRegistry`（与主面板/胶囊同一份
//!   ID、显隐与排序），本文件不声明第二份入口数组；
//! - 顶部上下文：当前功能、当前项目/类型、开发任务、搜索/命令、Agent 工作状态；
//! - 中央内容：复用既有业务面板，不复制业务实现；每个功能独立错误边界；
//! - 可选右侧上下文：项目/开发项目/Agent 真实状态，可隐藏，宽度持久化；
//! - 无项目可用：任务、Agent、收集与暂存、剪贴板、应用、工作流、诊断、设置等
//!   通用功能不要求先创建项目。
//!
//! 跨窗口导航：Rust 入队 + 事件快路径；本窗口挂载/收到事件/重新聚焦时拉取队列，
//! 完成路由（或未保存门禁）后回执真实状态。**不把事件送达当作导航成功**。
//!
//! 状态所有权：
//! - 业务数据：既有 Rust 命令 + SQLite（本文件不持有副本）；
//! - 全局工作上下文：`workbench_current_project` / `workspace_active_project`；
//! - 窗口级 UI：本窗口的 `useUiStore`（独立 WebView，天然隔离）与本地 state；
//! - 持久化布局：`workbench_layout`（本文件经 `workbenchLayout.ts` 串行写入）。

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { getVersion } from "@tauri-apps/api/app";
import { bootReady, bootStage } from "../boot/bootProtocol";
import { AgentOperationWindowFeedback } from "../components/agents/operations/AgentOperationWindowFeedback";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { createAppExitHandler } from "./workbenchExitGuard";
import {
  installWorkbenchCloseGuard,
  WorkbenchCloseTimeoutError,
  type WorkbenchCloseGuardHandle,
  type WorkbenchCloseState,
  type WorkbenchCloseWindow,
} from "./workbenchCloseGuard";
import { traceWorkbenchClose } from "../lib/closeTrace";
import { installWorkbenchCloseProbe } from "./workbenchCloseProbe";
import {
  FolderOpen,
  GripVertical,
  Inbox,
  LayoutGrid,
  ListTodo,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  PenLine,
  Plus,
  RotateCcw,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  X as CloseIcon,
} from "lucide-react";

// TaskDock 应用图标：与 `src-tauri/icons` 同一套 01-flat-2d 资源。
// 顶栏品牌位直接展示产品图标，不再用通用线性图标冒充品牌标识。
import appMark from "../../assets/branding/icons/01-flat-2d/128x128.png";
import ErrorBoundary from "../components/ErrorBoundary";
import TabLeaveGuard from "../components/TabLeaveGuard";
import Toast from "../components/Toast";
import TooltipLayer from "../components/ui/TooltipLayer";
import WindowResizeGrips from "../components/WindowResizeGrips";
import { ConfirmDialog, Dialog, DropdownMenu, HomeChartIcon, Select } from "../components/ui";
import Spinner from "../components/ui/Spinner";
import type { DropdownMenuItem } from "../components/ui/DropdownMenu";
import ClipboardDrawer from "../components/clipboard/ClipboardDrawer";
import { WIDGET_SOURCES } from "../components/widgets/liveSources";
import { GlobalSearchDialog } from "../components/global-search/GlobalSearchDialog";
import MobilePairingDialog from "../components/mobile/MobilePairingDialog";
import { requestMobilePane } from "../lib/mobilePaneIntent";
import TaskContextDrawer from "../components/context/TaskContextDrawer";
import { attachDragCursorSession } from "../lib/dragCursorSession";

import WorkbenchHome from "./WorkbenchHome";
import { createTaskNavigationTransaction, TaskNavigationContext, type TaskNavigationTransaction } from "./taskNavigation";
import WorkbenchContextPane from "./WorkbenchContextPane";
import WorkbenchThemeMenu from "./WorkbenchThemeMenu";
import WorkbenchPresetMenu from "./WorkbenchPresetMenu";
import WorkbenchCapsuleButton from "./WorkbenchCapsuleButton";
import WorkbenchPinButton from "./WorkbenchPinButton";
import WorkbenchToolbarMore from "./WorkbenchToolbarMore";
import WorkbenchSearchPlaceholder from "./WorkbenchSearchPlaceholder";
import WorkbenchWindowControls from "./WorkbenchWindowControls";
import { buildWorkbenchNavSections, navGroupDragStyle } from "./workbenchNavSections";
import { WorkbenchDetailHostProvider } from "./pageDetail";
import "./createProjectDialog.css";

import { useLocale } from "../hooks/useLocale";
import { useNavDragSort } from "../hooks/useNavDragSort";
import { useNavOrderDraft } from "../hooks/useNavOrderDraft";
import { useProjectOperationRefresh } from "../hooks/useProjectOperationRefresh";
import { adoptExternalActiveProject } from "./externalActiveProjectSync";
import { useQuickRecord } from "../hooks/useQuickRecord";
import { useTasksStore } from "../store/useTasksStore";
import { useWidgetsStore } from "../store/useWidgetsStore";
import { connectWidgetManagement } from "../services/widgets/managementSync";
import { useActionsStore, attentionCount } from "../store/useActionsStore";
import { useDropTargetsStore } from "../store/useDropTargetsStore";
import { useCaptureStore } from "../store/useCaptureStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useAgentsStore } from "../store/useAgentsStore";
import { installWorkbenchLiveSync } from "./workbenchLiveSync";
import { useUiStore, type Tab, type TabSwitchResult } from "../store/useUiStore";
import type { WorkspaceVisualTarget } from "../store/workspaceVisualFocus";
import { useTransferStore } from "../store/useTransferStore";
import TransferPanel from "../components/transfer/TransferPanel";
import TransferDrawer from "../components/transfer/TransferDrawer";
import { updateContext } from "../lib/crossTab/transferClient";
import { resolvePanelMode } from "../lib/crossTab/panelState";
import { initializeCrossTabModules, disposeCrossTabModules } from "../services/crossTab/initialize";
import { useFilesWorkspaceStore } from "../store/useFilesWorkspaceStore";
import { useHotkeysRuntime } from "../store/useHotkeysStore";
import { useGlobalSearchStore } from "../store/useGlobalSearchStore";
import { navigateToSearchTarget, searchResultTab } from "../services/globalSearchNavigation";
import { useCommittedNavigationLayout, setNavigationEntryVisible } from "../lib/navigationLayout";
import { safeTabForHiddenEntry } from "../lib/navVisibility";
import {
  entriesForSurface,
  isEntrySortable,
  lockedEntryIds,
  navEntry,
  navLabel,
  type NavEntry,
} from "../lib/navigationRegistry";
import {
  WORKBENCH_DETAIL_WIDTH_MAX,
  WORKBENCH_DETAIL_WIDTH_MIN,
  WORKBENCH_NAV_LABEL_TRAILING_GAP,
  WORKBENCH_NAV_LABELS_COMPACT_BELOW_WIDTH,
  WORKBENCH_NAV_WIDTH_MAX,
  WORKBENCH_NAV_WIDTH_MIN,
  WORKBENCH_NAV_WIDTH_RAIL,
  isWorkbenchRoute,
  normalizeProjectId,
  isEffectiveImmersive,
  resolveWorkbenchNavPresentation,
  resolveWorkbenchNavWidth,
  selectWorkbenchLayout,
  setWorkbenchDetailOpen,
  setWorkbenchNovelDetailOpen,
  setWorkbenchDetailWidth,
  setWorkbenchNavWidth,
  setWorkbenchPresentation,
  setWorkbenchProject,
  setWorkbenchRoute,
  useWorkbenchLayout,
  WORKBENCH_IMMERSIVE_TOGGLE_EVENT,
  useWorkbenchLayoutReady,
  type WorkbenchPresentation,
  type WorkbenchRoute,
} from "../lib/workbenchLayout";
import {
  pushRecentFeatureId,
  readRecentFeatureIds,
  writeRecentFeatureIds,
} from "../lib/workbenchRecentFeatures";
// 窗口档位唯一事实源：外壳只按窗口宽度决定「顶栏工具收纳 / 右栏显隐」，
// 页面内部按内容容器宽度响应（见 docs/ui-responsive-layout.md）。
import { shouldCollapseWorkbenchDetail } from "../lib/layoutMetrics";
import {
  devProjectList,
  fetchTask,
  onSettingsChanged,
  onQuickCaptureCreated,
  onWorkspaceProjectsChanged,
  onWorkbenchNavigate,
  resourceSnapshot,
  workbenchNavAck,
  workbenchTakeNav,
  workbenchUiReady,
  projectCreate,
  workspaceProjectList,
  workspaceSetActiveProject,
  appExitAck,
  onAppBeforeExit,
  onAppExitBlocked,
  quitApp,
  type DevProject,
  type ResourceSnapshot,
  type WorkbenchNavRequest,
  type WorkbenchNavStatus,
  type ProjectDirectoryMode,
  type WorkspaceKind,
  type WorkspaceProject,
} from "../lib/bridge";
import { formatBytes } from "../lib/clipboardUi";
// 底部状态栏「包信息」：构建溯源与包标识独立成组件，外壳只负责摆放。
import WorkbenchBuildStatus from "./WorkbenchBuildStatus";
import { ProjectContextProvider } from "./ProjectContext";
import { useWorkbenchSearch } from "./useWorkbenchSearch";
import { createActiveProjectWriter, type ActiveProjectWriter } from "../workspace/activeProjectWriter";
import {
  buildCreatePayload,
  cloneProjectDraft,
  createRequestId as projectHubRequestId,
  generateProjectDraft,
  parseProjectIntent,
  type ProjectCreatePayload,
  type ProjectDraft,
} from "../lib/projectHub";
import { resolveWorkspaceProfile, WORKSPACE_PROFILES } from "../workspace/workspaceProfiles";
import { pickFolder } from "../lib/filesWorkspace/folderPicker";
import { checkWorkspacePath } from "../lib/workspacePath";
import { errorMessage, normalizeError } from "../lib/errors";
import { logEvent } from "../lib/diagnostics";
import { withTimeout } from "../lib/timeout";
import { WorkbenchPageActiveContext } from "../lib/windowHost";
// 页面级按需加载：代码入口集中在 `lib/featureRegistry.ts`，本文件不再静态 import
// 任何路由面板（否则整个工作台的功能会在窗口创建时一次性下载/解析）。
import FeatureView from "../components/feature/FeatureView";
import { preloadFeature } from "../lib/featureRuntime";
import { featureIdForWorkbenchRoute, type PageFeatureId } from "../lib/featureRegistry";

/** 各页面的 props 类型（`typeof import` 是纯类型查询，不会产生运行时导入）。 */
type WorkspacePanelProps = ComponentProps<typeof import("./ProjectWorkspacePanel").default>;
type FilesPanelProps = ComponentProps<typeof import("../components/files/FilesWorkspacePanel").default>;
type WidgetsPanelProps = ComponentProps<typeof import("../components/widgets/WidgetsPanel").default>;

/** 左侧入口（与主窗口共用注册中心；声明顺序无关于展示顺序）。 */
const LEFT_ENTRIES = entriesForSurface("left");

/**
 * 拖拽结束后的 click 守卫窗口（毫秒）。
 *
 * 指针拖拽松手后浏览器仍会在原元素上补一个 click；它不是「打开页面」的意图。
 * 与设置页 `NavigationVisibilitySection` 的 300ms 同量级，留一点余量覆盖
 * WebView2 在慢帧下的补发延迟。
 */
const NAV_DRAG_CLICK_GUARD_MS = 350;

const KIND_OPTIONS = (Object.values(WORKSPACE_PROFILES) as Array<{ kind: WorkspaceKind; label: string }>).map(
  (profile) => ({ value: profile.kind, label: profile.label }),
);

/** 新建项目的目录模式：与后端 `DirectoryMode` 一一对应。 */
const DIRECTORY_MODE_OPTIONS: Array<{ value: ProjectDirectoryMode; label: string }> = [
  { value: "metadata_only", label: "仅项目元数据（不设置目录）" },
  { value: "attach_existing", label: "关联已有目录（目录可离线）" },
  { value: "create_new", label: "创建新目录（父目录必须存在）" },
];

// 「切到工作空间某模块」的一次性请求。`projectManagement` 用于旧项目中枢深链
// 与「项目管理」入口（ADR-0027）。
type ProjectModuleRequest = {
  token: number;
  module: "overview" | "projectManagement" | "visuals" | "items" | "links" | "settings";
};

/** 单个功能的错误边界：一个页面渲染异常只影响自己的槽位。 */
function RouteBoundary({
  id,
  label,
  resetKey,
  children,
}: {
  id: string;
  label?: string;
  /** 页面重新进入时变化 → 自动清除旧错误并重试一次（不跨页面残留）。 */
  resetKey?: unknown;
  children: ReactNode;
}) {
  return (
    <ErrorBoundary scope={`工作台/${id}`} variant="compact" resetKey={resetKey ?? id} label={label}>
      {children}
    </ErrorBoundary>
  );
}

/**
 * 功能槽位：复用主面板的 `.tab-content-*` 页面骨架（页面内部滚动/贴顶筛选等
 * 依赖这些类），但去掉主窗口的 560px 阅读宽度限制（工作台是宽屏宿主）。
 *
 * 按需加载（docs/ON_DEMAND_LOADING.md）：
 * - 代码首次可见时才 import（`FeatureView` → `featureRuntime`），窗口启动不再
 *   下载全部页面；
 * - 实例策略来自注册表：默认 `keep`（切页保留草稿/滚动位置），只读工具页
 *   `release`（离开即卸载实例，代码仍缓存，再进入无 loading 闪烁）；
 * - 隐藏页仍挂载时由 `WorkbenchPageActiveContext=false` 通知页面停止后台活动。
 *
 * 错误边界必须**在槽位内部**：它一旦接替渲染，就会替换掉外层 `hidden`
 * 槽位节点；若边界放在槽位外，失败页会一直留在 `.wb-content` 里与后续
 * 页面纵向堆叠（多个页面同时「暂时无法显示」）。放在内部后，隐藏槽位
 * 仍然持有失败态，切页时随 `hidden` 一起消失；重新进入页面时
 * `resetKey` 变化会自动重试一次。
 */
function RouteSlot<P = Record<string, never>>({
  id,
  feature,
  active,
  label,
  loadingText,
  children,
}: {
  id: string;
  /** 注册表中的功能 ID（`page:<tab>`）；字面量联合，拼错直接编译失败。 */
  feature: PageFeatureId;
  active: boolean;
  label: string;
  loadingText?: string;
  children: (Panel: ComponentType<P>) => ReactNode;
}) {
  return (
    <FeatureView<P> id={feature} active={active} label={label} loadingText={loadingText}>
      {(Panel) => (
        <WorkbenchPageActiveContext.Provider value={active}>
          <div className={`tab-content tab-content-${id} wb-route`} hidden={!active}>
            <RouteBoundary id={id} label={label} resetKey={active}>
              {children(Panel)}
            </RouteBoundary>
          </div>
        </WorkbenchPageActiveContext.Provider>
      )}
    </FeatureView>
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * 量取“名称完整显示所需的最小导航宽度”。
 *
 * 不依赖当前导航宽度：先给根节点挂 `data-nav-measuring`，让 CSS 把名称、徽标与
 * 宽态行网格临时恢复（同步量完立即撤销，浏览器不会画出中间态），并把名称按
 * `width: max-content` 排成文字固有宽度；再取名称文字的固有宽度（`scrollWidth`），
 * 加上行内固定轨道（手柄 / 图标 / × / 4 段列间距）、行内边距、徽标宽度与
 * 文字右缘余量。量不到（jsdom 无布局、名称缺失）返回 null，调用方回退 180px 兜底阈值。
 */
function measureWorkbenchNavLabelFit(root: HTMLElement): number | null {
  const nav = root.querySelector<HTMLElement>(".wb-nav");
  if (!nav) return null;
  root.setAttribute("data-nav-measuring", "true");
  try {
    const navStyle = getComputedStyle(nav);
    const navPadX =
      (parseFloat(navStyle.paddingLeft) || 0) + (parseFloat(navStyle.paddingRight) || 0);
    let widest = 0;
    for (const row of nav.querySelectorAll<HTMLElement>(".wb-nav-item")) {
      const label = row.querySelector<HTMLElement>(".wb-nav-label");
      if (!label || !label.firstChild) continue;
      const style = getComputedStyle(row);
      const tracks = style.gridTemplateColumns
        .trim()
        .split(/\s+/)
        .map((token) => parseFloat(token) || 0);
      if (tracks.length < 5) continue;
      const gap = parseFloat(style.columnGap) || 0;
      const rowPadX =
        (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      // 第 3 列是名称（随容器伸缩）、第 4 列是徽标 auto 轨道；先把固定轨道与间距加总。
      const fixed = (tracks[0] ?? 0) + (tracks[1] ?? 0) + (tracks[4] ?? 0) + gap * 4 + rowPadX;
      // 名称列可能被挤到 0 宽；scrollWidth 取的是内容固有宽度（含被省略的部分）。
      const labelWidth = Math.max(label.getBoundingClientRect().width, label.scrollWidth);
      // 无真实布局（jsdom）：权重全为 0，交给兜底阈值，不把 0 当成名称宽度。
      if (labelWidth <= 0.5) continue;
      const badge = row.querySelector<HTMLElement>(".wb-nav-badge");
      const badgeWidth = badge
        ? Math.max(badge.getBoundingClientRect().width, badge.scrollWidth)
        : 0;
      widest = Math.max(widest, fixed + labelWidth + badgeWidth);
    }
    if (widest <= 0) return null;
    // 名称固有宽度 + 行内固定轨道 + 几像素余量：宽度一旦低于它，名称就会被
    // 省略号遮住，此时整列收成图标轨，不留“半个名称”的中间态。
    return Math.ceil(widest + navPadX + WORKBENCH_NAV_LABEL_TRAILING_GAP);
  } finally {
    root.removeAttribute("data-nav-measuring");
  }
}

/** 启动门读请求上限：超过即按失败处理，给出原因与重试（不无限 loading）。 */
const BOOT_READ_TIMEOUT_MS = 12_000;
const PROJECT_OPERATION_KINDS = ["project"];
/** 启动门停留超过该时长仍未完成时，在加载卡片上说明还在等哪一段。 */
const BOOT_SLOW_HINT_MS = 12_000;

type StatusDiskRow = { volume: string; free: string | null };

/** 状态栏磁盘读数：全部卷按盘符稳定排序；读不到可用空间的卷保留「暂不可用」。 */
function toStatusDisks(disks: ResourceSnapshot["disks"]): StatusDiskRow[] {
  return [...disks]
    .sort((left, right) => left.volume.toUpperCase().localeCompare(right.volume.toUpperCase()))
    .map((disk) => ({
      volume: disk.volume,
      free: disk.availableBytes === null ? null : formatBytes(disk.availableBytes),
    }));
}

export default function WorkbenchShell() {
  useEffect(() => connectWidgetManagement("workspace", useWidgetsStore), []);
  const { t } = useLocale();
  const settingsReady = useWorkbenchLayoutReady();
  const settingsError = useSettingsStore((s) => s.loadError);
  const loadSettings = useSettingsStore((s) => s.load);
  const storedLayout = useWorkbenchLayout();

  const tab = useUiStore((s) => s.tab);
  const setTab = useUiStore((s) => s.setTab);
  const workspaceVisualFocus = useUiStore((s) => s.workspaceVisualFocusRequest);
  const setCollectionSub = useUiStore((s) => s.setCollectionSub);
  const bumpQuickAdd = useUiStore((s) => s.bumpQuickAdd);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void onCapsuleShowFailed((message) => useUiStore.getState().showToast(message, { kind: "error" }))
      .then((unlisten) => { if (disposed) unlisten(); else stop = unlisten; })
      .catch((error) => logEvent({ level: "WARN", module: "capsule", action: "subscribe-show-failure", event: "subscribe-failed", message: errorMessage(error) }));
    return () => { disposed = true; stop?.(); };
  }, []);
  const showToast = useUiStore((s) => s.showToast);
  /** 快速记录：与「收集与暂存」页同一入口，只是把独立捕获窗口叫到前台。 */
  const { openQuickRecord } = useQuickRecord((message) => showToast(message, { kind: "warning" }));

  const stats = useTasksStore((s) => s.stats);
  const actionFeed = useActionsStore((s) => s.feed);
  const inboxCount = useCaptureStore((s) => s.inboxCount);
  const refreshInboxCount = useCaptureStore((s) => s.refreshInboxCount);
  const actionsPaused = useSettingsStore((s) => s.settings?.actions_paused === true);
  const actionsEnabled = actionFeed?.enabled !== false && !actionsPaused;

  // ── 窗口级路由状态 ───────────────────────────────────────────────────
  // `useUiStore.tab` 是功能路由的唯一事实源（窗口内独立 store）；`atHome` 只是
  // 首页开关（首页不是逻辑 Tab，不参与快捷键/注册中心 ID）。业务组件调用 setTab
  // 时由下面 effect 自动离开首页并同步外壳。
  const [atHome, setAtHome] = useState(true);
  const [routeHydrated, setRouteHydrated] = useState(false);
  const [projectHydrated, setProjectHydrated] = useState(false);
  const route: WorkbenchRoute = atHome ? "home" : isWorkbenchRoute(tab) ? tab : "tasks";
  /** 关闭诊断上下文：effect 只安装一次，必须经 ref 读最新路由。 */
  const routeRef = useRef<WorkbenchRoute>(route);
  routeRef.current = route;

  // ── 布局（宽度/右栏/上次路由） ────────────────────────────────────────
  const [navWidth, setNavWidth] = useState(224);
  /** 正在拖拽的分栏：挂 `.is-dragging`（全局拖拽条的拖拽态），松手即清。 */
  const [resizingPane, setResizingPane] = useState<"nav" | "detail" | "tray" | null>(null);
  const [detailWidth, setDetailWidth] = useState(320);
  const [detailOpen, setDetailOpen] = useState(true);
  /** 小说项目专用上下文栏开关：默认收起，与其他项目共用栏宽度但独立记忆显隐。 */
  const [novelDetailOpen, setNovelDetailOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  /** 极窄窗口（≤560 CSS px）：导航固定为图标轨，把宽度还给内容区。 */
  const [narrowWindow, setNarrowWindow] = useState(() => window.innerWidth <= 560);
  /** 名称完整显示所需的最小导航宽度（实测）：null = 尚未量到，用 180px 兜底阈值。 */
  const [navLabelFitWidth, setNavLabelFitWidth] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const navWidthRef = useRef(navWidth);
  navWidthRef.current = navWidth;
  const navLabelFitRef = useRef<number | null>(navLabelFitWidth);
  navLabelFitRef.current = navLabelFitWidth;
  /** 导航分栏拖拽中：宽度吸附只在松手后发生，不打断连续跟手。 */
  const navResizingRef = useRef(false);
  const detailWidthRef = useRef(detailWidth);
  detailWidthRef.current = detailWidth;

  // ── 项目列表（shell 唯一持有；面板/首页只消费） ──────────────────────
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  /** 首次项目列表读取的真实错误：启动门据此显示原因与重试，而不是无限 loading。 */
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 协作中心一次性跳转：路由就绪后交给 VisualWorkbenchPanel 定位文档。 */
  const [workspaceVisualTarget, setWorkspaceVisualTarget] = useState<(WorkspaceVisualTarget & { token: number; projectIntent: number }) | null>(null);
  const visualFocusSeq = useRef(0);
  const [devProjects, setDevProjects] = useState<DevProject[]>([]);
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  /** 工作空间页注册的离开守卫（正文脏稿落盘）；只在项目切换时 await。 */
  const workspaceLeaveGuardRef = useRef<(() => Promise<boolean>) | null>(null);
  const registerWorkspaceLeaveGuard = useCallback(
    (guard: (() => Promise<boolean>) | null) => {
      workspaceLeaveGuardRef.current = guard;
    },
    [],
  );
  /** 工作空间页当前模块（诊断用）：关闭日志要能区分「正文页」与普通页面。 */
  const closeModuleRef = useRef<(() => string) | null>(null);
  const registerCloseModule = useCallback((read: (() => string) | null) => {
    closeModuleRef.current = read;
  }, []);
  /**
   * 关闭协调器句柄 + 统一关闭状态。
   * 标题栏、Alt+F4、保存超时提示都读这一份；组件内不再维护第二套 closing。
   * `closeGuardReady` 是 P0 修复（2026-11-22）的显式就绪状态：安装是异步的，
   * 完成前 X 不得发起关闭请求；安装失败保持 false 并在 closeMessage 给出原因，
   * 绝不静默失去关闭能力。卸载时随清理一起复位。
   */
  const closeGuardRef = useRef<WorkbenchCloseGuardHandle | null>(null);
  const [closeState, setCloseState] = useState<WorkbenchCloseState>("idle");
  const [closeMessage, setCloseMessage] = useState<string | null>(null);
  const [closeGuardReady, setCloseGuardReady] = useState(false);
  /**
   * quit_app 关闭策略（window_close_behavior）：X 与 Alt+F4 都统一走
   * `quitApp` 命令（request_exit 握手），协调器让路。
   *
   * 退出握手监听是显式状态机（2026-11-22 P1）：
   * - initializing：两个监听正在注册，X 不得发起退出；
   * - ready：app-before-exit 与 app-exit-blocked 都已注册，X 可用；
   * - failed：记录真实异常、Toast + tooltip 给出原因，X 变为「点击重试」
   *   重新注册监听，绝不把初始化态无限期挂在按钮上。
   */
  type ExitListenerPhase = "initializing" | "ready" | "failed";
  const [exitListenerPhase, setExitListenerPhase] =
    useState<ExitListenerPhase>("initializing");
  /** quit_app 监听失败的明确原因（与关闭协调器的 closeMessage 分开，避免串台）。 */
  const [exitListenerError, setExitListenerError] = useState<string | null>(null);
  const [exitListenerRetrySeq, setExitListenerRetrySeq] = useState(0);
  const retryExitListener = useCallback(() => {
    setExitListenerRetrySeq((value) => value + 1);
  }, []);
  const [quitBusy, setQuitBusy] = useState(false);
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const windowCloseBehavior =
    useSettingsStore((s) => s.settings?.window_close_behavior) ?? "close_window";
  const quitOnClose = windowCloseBehavior === "quit_app";
  /** 关闭协调器/退出握手回调里读最新策略，避免因 deps 重新安装监听。 */
  const quitOnCloseRef = useRef(quitOnClose);
  quitOnCloseRef.current = quitOnClose;
  const appExitHandler = useMemo(
    () =>
      createAppExitHandler({
        getFlush: () => workspaceLeaveGuardRef.current,
        ack: (requestId, ok) => appExitAck(requestId, ok),
        onError: (error) =>
          showToastRef.current(`应用退出前保存失败：${errorMessage(error)}`, {
            kind: "error",
          }),
      }),
    [],
  );
  const projectsRef = useRef<WorkspaceProject[]>(projects);
  projectsRef.current = projects;

  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createKind, setCreateKind] = useState<WorkspaceKind>("general");
  const [createRoot, setCreateRoot] = useState("");
  const [createRootPicking, setCreateRootPicking] = useState(false);
  const [createNote, setCreateNote] = useState("");
  const [createGoal, setCreateGoal] = useState("");
  const draftPrefill = useRef({ name: false, goal: false });
  const [createDirMode, setCreateDirMode] = useState<ProjectDirectoryMode>("metadata_only");
  const [createApplyTemplate, setCreateApplyTemplate] = useState(false);
  /**
   * 统一创建弹层的「想法 → 草案」状态（ADR-0027 §3.5）。
   *
   * 原先项目中枢另有一套自然语言创建弹层；现在只保留这一处入口：
   * - `createIdea` 是用户原话，`parseProjectIntent` + `generateProjectDraft`
   *   两个既有纯函数负责解析与生成，不在 UI 里另写规则；
   * - `createDraft` 是可改的草案：名称/目标仍由主表单字段编辑（提交前同步进草案），
   *   阶段内的功能与能力需求可以逐条取消，取消项不会落库；
   * - 没有草案且没勾模板时，仍然只创建「项目 + 空计划」。
   */
  const [createIdea, setCreateIdea] = useState("");
  const [createDraft, setCreateDraft] = useState<ProjectDraft | null>(null);
  const createSubmittingRef = useRef(false);
  const [draftExcludedFeatures, setDraftExcludedFeatures] = useState<ReadonlySet<string>>(new Set());
  const [draftExcludedCapabilities, setDraftExcludedCapabilities] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [createBusy, setCreateBusy] = useState(false);
  // §九 创建幂等：requestId 由「参数摘要」派生（见 submitCreateProject 内注释）。
  // 用 ref 而非 state：摘要变化不触发重渲染，只在提交时读取。
  const createRequestIdRef = useRef<{ digest: string; requestId: string } | null>(null);
  // R13: 工作目录离线确认（目录当前不存在时，允许用户明确选择「仍然保存」）。
  const [offlineRootConfirm, setOfflineRootConfirm] = useState<string | null>(null);
  const offlineRootResolveRef = useRef<((ok: boolean) => void) | null>(null);
  const [moduleRequest, setModuleRequest] = useState<ProjectModuleRequest | null>(null);
  const localFeatureFocus = useUiStore((state) => state.roadmapFocusRequest);
  const moduleRequestSeq = useRef(0);

  // 导航/项目 hydration 只执行一次；跨窗口导航优先于持久化路由。
  const navAppliedRef = useRef(false);
  const navAppliedProjectRef = useRef(false);
  const routeHydratedRef = useRef(false);
  const projectHydratedRef = useRef(false);
  const handledNavRef = useRef<Set<number>>(new Set());
  const taskNavigationSeq = useRef(0);
  const localTaskRequests = useRef(new Map<number, TaskNavigationTransaction>());
  const localTaskRequestSeq = useRef(0);
  useEffect(() => () => {
    taskNavigationSeq.current += 1;
    for (const transaction of localTaskRequests.current.values()) {
      transaction.acknowledge({ status: "cancelled", error: "工作台已关闭" });
    }
    localTaskRequests.current.clear();
  }, []);
  /**
   * 活跃项目的「选择意图」序号：用户手动选择/导航提交都会推进。
   * 写入队列只保证最后一次**值**落库；序号用于让迟到导航提交识别自己是否已被
   * 更新的显式选择取代，避免「页面切到 A、持久化却是 B」。
   */
  const projectIntentSeq = useRef(0);
  /** 携带项目的导航提交在途：外部活跃项目同步不得抢占本次导航目标。 */
  const navProjectCommitIntentRef = useRef<number | null>(null);

  const toastError = useCallback(
    (
      key:
        | "workbench.layoutSaveFailed"
        | "workbench.projectRecordFailed"
        | "workbench.projectSwitchSaveFailed",
      error: unknown,
    ) => {
      showToast(t(key, { error: errorMessage(error) }), {
        kind: "error",
        code: key,
      });
    },
    [showToast, t],
  );
  const toastErrorRef = useRef(toastError);
  toastErrorRef.current = toastError;

  /** 页面提示 → 统一 Toast（项目的 `ok` 语义映射为 success）。 */
  const showNotice = useCallback(
    (kind: "ok" | "error" | "info", text: string) => {
      showToast(text, { kind: kind === "ok" ? "success" : kind });
    },
    [showToast],
  );

  const refreshInboxSoon = useCallback(() => {
    void refreshInboxCount();
  }, [refreshInboxCount]);

  useEffect(() => {
    refreshInboxSoon();
  }, [refreshInboxSoon]);

  // 工作台是独立 WebView：必须自己订阅同一条捕获事件，才能刷新本窗口的
  // 收集箱列表/计数；只有 task/todo 带 task_id，才刷新本窗口任务 Store。
  // 不新增事件名，也不轮询。
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onQuickCaptureCreated((payload) => {
      if (payload.task_id) {
        // 本窗口只刷新自己的 Store；失败由 Store 内部记录，不能阻塞收集箱刷新。
        void useTasksStore.getState().refresh().catch(() => {});
      }
      const ui = useUiStore.getState();
      void useCaptureStore
        .getState()
        .refreshAfterCreated(ui.tab === "inbox" && ui.collectionSub === "inbox");
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // ── 设置加载（主题/导航布局/动作开关都来自它） ────────────────────────
  useEffect(() => {
    void loadSettings().catch(() => {
      // 失败原因由 settingsError 在启动页如实展示，不在这里吞成成功。
    });
  }, [loadSettings]);

  // 工作台是独立 WebView：事件监听必须先于首次读取就绪，避免挂载窗口期丢事件；
  // 首次读取仍只做一次，后续由窗口级事件驱动本地 Store 刷新（不轮询、不建第二套 Store）。
  useEffect(() => {
    let disposed = false;
    const live = installWorkbenchLiveSync({
      onError: (channel, message) => {
        logEvent({
          level: "WARN",
          module: "workbench-live-sync",
          action: "subscribe",
          event: "listener-failed",
          message: `${channel}: ${message}`,
        });
      },
    });
    void live.ready.then(() => {
      if (disposed) return;
      void useTasksStore.getState().refresh().catch(() => {});
      void useAgentsStore.getState().load().catch(() => {});
      void useActionsStore.getState().load().catch(() => {});
    });
    return () => {
      disposed = true;
      live.dispose();
    };
  }, []);

  // ── 布局 hydration：只在设置首次就绪时套用一次 ────────────────────────
  useEffect(() => {
    if (!settingsReady || routeHydratedRef.current) return;
    routeHydratedRef.current = true;
    setNavWidth(storedLayout.navWidth);
    setDetailWidth(storedLayout.detailWidth);
    setDetailOpen(storedLayout.detailOpen);
    setNovelDetailOpen(storedLayout.novelDetailOpen);
    if (navAppliedRef.current) {
      setRouteHydrated(true);
      return;
    }
    if (storedLayout.route === "home") {
      setAtHome(true);
    } else {
      setAtHome(false);
      // 恢复上次路由不是「用户导航」：直接落到目标页，不弹草稿确认
      // （页面在首次激活前未挂载，不存在可丢失的草稿）。
      setTab(storedLayout.route as Tab, { force: true });
    }
    setRouteHydrated(true);
  }, [settingsReady, setTab, storedLayout]);

  // 用户的页面切换（任意来源：导航、任务上下文、通知跳转）都会离开首页。
  const lastTabRef = useRef(tab);
  useEffect(() => {
    if (tab === lastTabRef.current) return;
    lastTabRef.current = tab;
    setAtHome(false);
  }, [tab]);

  // 路由持久化：设置就绪且完成 hydration 后，任何路由变化都串行落库。
  useEffect(() => {
    if (!settingsReady || !routeHydrated) return;
    void setWorkbenchRoute(route).catch((e) => toastErrorRef.current("workbench.layoutSaveFailed", e));
  }, [route, settingsReady, routeHydrated]);

  // 窄窗自动收起右栏（不改变用户偏好；宽窗恢复时按配置显示）。
  // 1180×760 默认窗口在 125% DPI 下是 944×608 CSS px：三栏在这里只剩
  // ~392px 主内容，任务页筛选行会被挤到换行/横向滚动。阈值取 1100：
  // 原生 1280×820@125%（1024 CSS）也必须收起右栏——1000 的旧阈值会让
  // 200 导航 + 320 详情 + 主内容最小宽度超出视口，右栏被裁到屏幕外
  // （2026-11-15 原生窗口验收发现）。窗口放大后自动按用户偏好恢复三栏。
  useEffect(() => {
    const measure = () => setCompact(shouldCollapseWorkbenchDetail(window.innerWidth));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  // 400/320 窄窗：200px 导航 + 200px 内容会让主区只剩半屏（真机截图实测）。
  // 这里只改渲染宽度、不写回用户偏好；窗口拉宽后自动恢复原导航宽度。
  useEffect(() => {
    const measure = () => setNarrowWindow(window.innerWidth <= 560);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  // 名称折叠判据 = 实测的“名称所需宽度”：宽度低于名称所需宽度时名称会被
  // 省略号遮住，此时整列收成图标轨（见 CSS 的 data-nav-compact 规则）。
  // 折叠只看**设定的导航宽度**，不读渲染后的 getBoundingClientRect：后者带
  // DPR 小数，会与按整像素吸附的存档宽度判成两个值（如 265.5 vs 266），
  // 出现“图标态但面板仍停在宽态”的状态。
  // R13: 渲染宽度与折叠状态必须同源；否则 compact=true 时仍按旧存档宽度（96/180）
  // 渲染，形成「图标导航 + 空白侧栏」。拖拽中宽度连续跟手，松手吸附仍走
  // resolveWorkbenchNavWidth（见 beginResize / nudgePane）。
  const navPresentation = resolveWorkbenchNavPresentation(
    navWidth,
    navLabelFitWidth,
    narrowWindow,
    navResizingRef.current,
  );
  const effectiveNavWidth = navPresentation.width;
  const navLabelsCompact = navPresentation.compact;

  // ── 项目列表读写 ────────────────────────────────────────────────────
  const projectListRequest = useRef(0);
  const refreshProjects = useCallback(async (): Promise<WorkspaceProject[]> => {
    const request = ++projectListRequest.current;
    setProjectsError(null);
    try {
      const response = await withTimeout(
        workspaceProjectList(),
        BOOT_READ_TIMEOUT_MS,
        `读取项目列表超过 ${Math.round(BOOT_READ_TIMEOUT_MS / 1000)} 秒未返回`,
      );
      if (request === projectListRequest.current) setProjects(response.projects);
      return response.projects;
    } catch (e) {
      if (request !== projectListRequest.current) return [];
      const message = errorMessage(e);
      setProjectsError(message);
      showToast(`读取项目列表失败：${message}`, { kind: "error" });
      return [];
    } finally {
      if (request === projectListRequest.current) setProjectsLoading(false);
    }
  }, [showToast]);
  const refreshDevProjects = useCallback(async () => {
    try {
      const response = await devProjectList();
      setDevProjects(response.projects);
    } catch (e) {
      // 非致命：关联下拉为空，但如实提示（不静默）。
      showToast(`读取开发项目登记失败：${errorMessage(e)}`, { kind: "warning" });
    }
  }, [showToast]);

  useEffect(() => {
    void refreshProjects();
    void refreshDevProjects();
  }, [refreshProjects, refreshDevProjects]);

  const activeWriterRef = useRef<ActiveProjectWriter | null>(null);
  if (!activeWriterRef.current) {
    activeWriterRef.current = createActiveProjectWriter(
      async (value) => {
        await workspaceSetActiveProject(value);
      },
      (error, superseded) => {
        // 用户可见错误由本文件的 submit 调用方处理；这里只留诊断，避免同一失败
        // 既弹 Toast 又由导航回执报告一次。
        if (superseded) return;
        logEvent({
          level: "WARN",
          module: "workbench",
          action: "active-project",
          event: "write-failed",
          message: errorMessage(error),
        });
      },
    );
  }

  const selectProject = useCallback(
    async (id: string | null): Promise<boolean> => {
      if (id === selectedIdRef.current) return true;
      // 显式改选项目本身就是「取消当前待决导航」：不取消的话，用户确认旧导航
      // 会在稍后覆盖这次选择，造成 UI 与持久化不一致。
      if (useUiStore.getState().pendingTab) {
        useUiStore.getState().cancelPendingTab();
      }
      projectIntentSeq.current += 1;
      const intent = projectIntentSeq.current;
      const previous = selectedIdRef.current;
      // 正文模块有脏稿时，先 await 落盘；失败或已被更新选择取代则取消本次切换。
      const guard = workspaceLeaveGuardRef.current;
      if (guard) {
        let ok = false;
        try {
          ok = await guard();
        } catch (error) {
          toastErrorRef.current("workbench.projectSwitchSaveFailed", error);
          return false;
        }
        if (!ok || projectIntentSeq.current !== intent) return false;
      }
      setSelectedId(id);
      // 选择即所有权：串行写入，最后一次选择最终落库（旧写入不会覆盖新选择）。
      // ADR-0010 返回契约：等待真实落库结果，true = 本次选择已落库且未被更新选择取代。
      const result = await activeWriterRef.current?.submit(id);
      // writer 未初始化（理论不可达：首渲染即创建）时无法保证持久化，如实报告失败。
      if (!result) return false;
      if (result.error) {
        // 落库失败：仅当本次仍是最后一次意图时才回滚 UI 并明确提示；
        // 已被更新选择取代时不打扰用户、不回滚（新选择拥有 UI，不能写回过期目标）。
        if (projectIntentSeq.current === intent) {
          setSelectedId(previous);
          toastErrorRef.current("workbench.projectRecordFailed", result.error);
        }
        return false;
      }
      if (!result.applied) {
        // 被更新选择取代：新选择拥有 UI，不回滚；本次切换不能宣称成功。
        return false;
      }
      void setWorkbenchProject(id).catch((e) =>
        toastErrorRef.current("workbench.projectRecordFailed", e),
      );
      return true;
    },
    [],
  );

  // 本机 CLI 等外部入口提交项目操作后：刷新列表、重读设置，并采纳外部写入的活跃项目。
  // 仅对「外部 committed 项目操作」触发（useProjectOperationRefresh 已排除本页 UI 保存）；
  // 采纳仍走 selectProject，保留草稿守卫与活跃项目/布局持久化。
  const syncExternalActiveProject = useCallback(() => {
    // 导航携带的项目正在提交，或外部同步等待期间出现了更新的显式选择：
    // 外部活跃项目已过期，不得用默认项目覆盖导航目标。
    if (navProjectCommitIntentRef.current !== null) return;
    const intentAtStart = projectIntentSeq.current;
    void adoptExternalActiveProject({
      selectedId: selectedIdRef.current,
      refreshProjects,
      reloadSettings: () => useSettingsStore.getState().load(),
      getActiveProjectId: () =>
        useSettingsStore.getState().settings?.workspace_active_project ?? "",
      selectProject: (id) => selectProject(id),
      isStale: () =>
        navProjectCommitIntentRef.current !== null || projectIntentSeq.current !== intentAtStart,
    });
  }, [refreshProjects, selectProject]);
  useProjectOperationRefresh(null, PROJECT_OPERATION_KINDS, syncExternalActiveProject);

  // 项目 hydration：活跃项目设置 → 布局记录 → 无项目（都无效时保持未选择）。
  // 活跃项目只由显式选择/本机创建写入，是跨入口的权威偏好；布局里的 projectId 只是快照。
  // 读取失败（projectsError）不视为 hydrated：列表为空是「真的没有项目」，
  // 读取失败是「还不知道有没有项目」，两者不能混为一谈。
  useEffect(() => {
    if (!settingsReady || projectsLoading || projectsError !== null || projectHydratedRef.current) {
      return;
    }
    projectHydratedRef.current = true;
    setProjectHydrated(true);
    if (navAppliedProjectRef.current) return;
    const settings = useSettingsStore.getState().settings;
    const stored = selectWorkbenchLayout(settings);
    const active = settings?.workspace_active_project ?? "";
    const candidate = [active, stored.projectId].find(
      (id): id is string => Boolean(id) && projects.some((p) => p.id === id),
    );
    setSelectedId(candidate ?? null);
  }, [settingsReady, projectsLoading, projects, projectsError]);

  // 列表刷新后校验当前选择：项目被其他窗口删除时降级为未选择（不显示幽灵项目）。
  useEffect(() => {
    if (projectsLoading || !selectedId) return;
    if (!projects.some((p) => p.id === selectedId)) {
      setSelectedId(null);
    }
  }, [projects, projectsLoading, selectedId]);

  const selected = useMemo(
    () => projects.find((p) => p.id === selectedId) ?? null,
    [projects, selectedId],
  );
  /** 当前项目所属 Profile（P1 快速创建用；无选中项目时为 null，不猜默认类型）。 */
  const activeProfile = useMemo(
    () => (selected ? resolveWorkspaceProfile(selected.kind) : null),
    [selected],
  );

  // ── 呈现模式（ADR-0013）───────────────────────────────────────────────
  // 偏好是用户级设置；有效沉浸态是**派生值**：偏好为沉浸、当前停在
  // workspace、且确实选中了项目。离开 workspace（例如召回全局功能）或项目被
  // 清空时自动回退全局导航，但偏好本身不变，回到项目后按偏好恢复。
  const effectiveImmersive = isEffectiveImmersive(
    storedLayout.workspacePresentation,
    route,
    selected !== null,
  );
  /** 模式写入在途：按钮显示占用态，失败时给明确提示（不显示假成功）。 */
  const [presentationBusy, setPresentationBusy] = useState(false);

  // 统一项目上下文（ADR-0010）：把 Shell 唯一持有的项目根状态透传给路由页面。
  // Provider 覆盖 <main> 内全部 RouteSlot 页面；Context 不复制状态、不写持久化。
  const projectContextValue = useMemo(
    () => ({
      projectId: selectedId,
      selectedProject: selected,
      projects,
      projectsLoading,
      projectsError,
      selectProject,
      refreshProjects,
    }),
    [selectedId, selected, projects, projectsLoading, projectsError, selectProject, refreshProjects],
  );
  useWorkbenchSearch(projectContextValue, {
    scope: effectiveImmersive ? selected : null,
    taskNavigationSeq, projectIntentSeq, workspaceLeaveGuardRef, atHome, setAtHome,
  });

  // ── 导航操作 ────────────────────────────────────────────────────────
  const goRoute = useCallback(
    (next: WorkbenchRoute): TabSwitchResult => {
      taskNavigationSeq.current += 1;
      if (next === "home") {
        // 首页不卸载任何页面（DeferredView 保活），未保存草稿不会被丢弃。
        setAtHome(true);
        return "switched";
      }
      setAtHome(false);
      // 新导航取代仍停在 pending 的旧导航：旧事务按 cancelled 收敛，避免它的
      // 调用方（如跨窗口导航）只能等到超时。
      if (useUiStore.getState().pendingTab) {
        useUiStore.getState().cancelPendingTab();
      }
      return setTab(next as Tab);
    },
    [setTab],
  );

  /**
   * 协作中心 → 工作空间可视化（P0-C）：一次性请求，先切项目根与路由，再把
   * documentId 交给 VisualWorkbenchPanel。请求在项目列表就绪前不消费，
   * 避免 workspaceProjectId 尚未出现在 projects 时误判失败。
   */
  useEffect(() => {
    if (!workspaceVisualFocus) return;
    if (!projects.some((item) => item.id === workspaceVisualFocus.workspaceProjectId)) return;
    const request = useUiStore.getState().consumeWorkspaceVisualFocus();
    if (!request) return;
    const seq = ++visualFocusSeq.current;
    void (async () => {
      const switched = selectProject(request.workspaceProjectId);
      const projectIntent = projectIntentSeq.current;
      if (!await switched || seq !== visualFocusSeq.current || projectIntent !== projectIntentSeq.current) return;
      const token = ++moduleRequestSeq.current;
      setModuleRequest({ token, module: "visuals" });
      setWorkspaceVisualTarget({ token, ...request, projectIntent });
      const result = goRoute("workspace");
      if (result === "blocked") {
        setModuleRequest(null);
        setWorkspaceVisualTarget(null);
        showToast("当前有未保存内容，暂时无法打开可视化工作台", { kind: "warning" });
      }
    })();
  }, [workspaceVisualFocus, projects, selectProject, goRoute, showToast]);

  useEffect(() => {
    if (!localFeatureFocus?.revealProjectManagement || localFeatureFocus.projectId !== selectedId) return;
    setAtHome(false);
    setModuleRequest({ token: ++moduleRequestSeq.current, module: "projectManagement" });
  }, [localFeatureFocus, selectedId]);

  const openEntry = useCallback(
    (entry: NavEntry): TabSwitchResult => {      if (entry.tabs.length > 1) {
        const sub = useUiStore.getState().collectionSub;
        if (sub === "notes") {
          const result = goRoute(entry.tabs[0]);
          if (result === "switched") setCollectionSub("notes");
          return result;
        }
        return goRoute(sub);
      }
      const target = entry.tabs[0];
      return target ? goRoute(target) : "blocked";
    },
    [goRoute, setCollectionSub],
  );

  /** 写偏好并给出失败提示；在途期间禁用按钮，避免连点产生两条乱序目标。 */
  const persistPresentation = useCallback(
    async (next: WorkbenchPresentation) => {
      setPresentationBusy(true);
      try {
        await setWorkbenchPresentation(next);
      } catch (e) {
        showNotice("error", t("workbench.immersiveFailed", { message: errorMessage(e) }));
      } finally {
        setPresentationBusy(false);
      }
    },
    [showNotice, t],
  );

  const togglePresentation = useCallback(async () => {
    // 没有项目时沉浸态不可能生效：不写入一个永远显示不出来的偏好，
    // 也不把用户莫名其妙带到空的 workspace（快捷键可能在任何页面触发）。
    if (!selected) {
      showNotice("info", t("workbench.immersiveNeedProject"));
      return;
    }
    if (effectiveImmersive) {
      await persistPresentation("global");
      return;
    }
    // 从其他页面（文件、任务、首页…）点「进入沉浸」时，同一动作把用户带到
    // 项目工作空间：只写偏好而界面毫无变化，会让按钮看起来“点了没反应”。
    // 导航可能被草稿守卫拦为 pending，此时偏好已落库，用户解决草稿后照常进入。
    await persistPresentation("immersive");
    if (route !== "workspace") goRoute("workspace");
  }, [effectiveImmersive, persistPresentation, route, goRoute, selected, showNotice, t]);

  // P1：快捷键运行时的「切换呈现模式」事件（Ctrl+Shift+I）。运行时只派发事件，
  // 这里消费并复用同一个 togglePresentation，保证按钮与快捷键行为完全一致；
  // 外壳卸载时解绑，不在窗口级留下悬挂监听。
  useEffect(() => {
    const handler = () => {
      void togglePresentation();
    };
    window.addEventListener(WORKBENCH_IMMERSIVE_TOGGLE_EVENT, handler);
    return () => window.removeEventListener(WORKBENCH_IMMERSIVE_TOGGLE_EVENT, handler);
  }, [togglePresentation]);

  /**
   * 同窗口「打开开发工作台」事务：
   * - 用户取消 pending：不改 `workbench_current_project`；
   * - 确认后才提交上下文；提交失败把页面退回原路由；
   * - 没有草稿时先切页、再提交，失败回退。
   * 与跨窗口协议共用同一语义：导航成功之前不写全局上下文。
   */
  const requestDevWorkbench = useCallback(
    (devProjectId: string) => {
      const previousTab = useUiStore.getState().tab;
      const previous =
        useSettingsStore.getState().settings?.workbench_current_project ?? "";
      const commit = async () => {
        await useSettingsStore
          .getState()
          .update({ workbench_current_project: devProjectId });
      };
      const settle = async (resolution: "confirmed" | "cancelled") => {
        if (resolution === "cancelled") {
          showToast("已取消切换：开发项目上下文未改变", { kind: "info" });
          return;
        }
        try {
          await commit();
        } catch (e) {
          useUiStore.getState().setTab(previousTab, { force: true });
          showToast(`切换开发项目失败：${errorMessage(e)}`, { kind: "error" });
        }
      };
      // 新请求取代旧 pending：旧事务按 cancelled 收敛（不写上下文）。
      if (useUiStore.getState().pendingTab) {
        useUiStore.getState().cancelPendingTab();
      }
      const result = useUiStore.getState().setTab("workbench", {
        onResolve: (resolution) => {
          void settle(resolution);
        },
      });      if (result === "switched") {
        void commit().catch(async (e) => {
          useUiStore.getState().setTab(previousTab, { force: true });
          await useSettingsStore
            .getState()
            .update({ workbench_current_project: previous })
            .catch(() => {});
          showToast(`切换开发项目失败：${errorMessage(e)}`, { kind: "error" });
        });
      } else if (result === "pending") {
        showToast("有未保存内容：确认后将进入开发工作台", { kind: "info" });
      } else {
        showToast(t("workbench.navBlocked"), { kind: "warning" });
      }
    },
    [showToast, t],
  );

  const openDevWorkbenchForProject = useCallback(
    async (project: WorkspaceProject | null) => {
      if (!project) {
        showToast("请先选择工作空间项目", { kind: "warning" });
        return;
      }
      if (!project.devProjectId) {
        showToast("该项目未关联开发项目；请先在项目设置里关联", { kind: "error" });
        return;
      }
      requestDevWorkbench(project.devProjectId);
    },
    [showToast, requestDevWorkbench],
  );

  const openProjectSettings = useCallback(() => {
    moduleRequestSeq.current += 1;
    const result = goRoute("workspace");
    if (result === "switched") {
      setModuleRequest({ token: moduleRequestSeq.current, module: "settings" });
    }
  }, [goRoute]);

  /**
   * 生成草案（自然语言 → 可修改草案）。
   *
   * 只调用 `parseProjectIntent` / `generateProjectDraft` 两个既有纯函数：
   * 解析规则与模板来源都留在 `src/lib/projectHub/`，UI 不复制业务规则。
   * 名称/目标留空时用草案值预填，已填内容不覆盖用户输入。
   */
  const generateDraftFromIdea = useCallback(() => {
    if (createBusy || createDraft) return;
    const text = createIdea.trim();
    if (!text) {
      showToast("先写一句你想完成什么，再生成草案", { kind: "error" });
      return;
    }
    const intent = parseProjectIntent(text);
    // 显式选择的类型优先：用户选了类型就不让文本关键词改掉它。
    const draft = generateProjectDraft(
      { ...intent, kind: createKind },
      { name: createName.trim() || undefined },
    );
    setCreateDraft(draft);
    setCreateApplyTemplate(false);
    setDraftExcludedFeatures(new Set());
    setDraftExcludedCapabilities(new Set());
    const prefill = { name: !createName.trim(), goal: !createGoal.trim() };
    draftPrefill.current = prefill;
    if (prefill.name) setCreateName(draft.name);
    if (prefill.goal) setCreateGoal(draft.goal);
    showToast(
      `草案已生成：${draft.phases.length} 阶段 / ${draft.phases.reduce((sum, p) => sum + p.features.length, 0)} 功能 / ${draft.capabilityRequirements.length} 能力需求`,
      { kind: "success" },
    );
  }, [createBusy, createDraft, createIdea, createKind, createName, createGoal, showToast]);

  const clearCreateDraft = useCallback(() => {
    // Untouched suggestions belong to this draft; explicitly edited form fields do not.
    const { name, goal } = draftPrefill.current;
    draftPrefill.current = { name: false, goal: false };
    if (name) setCreateName("");
    if (goal) setCreateGoal("");
    setCreateDraft(null);
    setDraftExcludedFeatures(new Set());
    setDraftExcludedCapabilities(new Set());
  }, []);

  const toggleDraftFeature = useCallback((key: string) => {
    setDraftExcludedFeatures((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleDraftCapability = useCallback((key: string) => {
    setDraftExcludedCapabilities((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  /**
   * 提交载荷的唯一出口。
   *
   * 优先级：用户改过的草案 > 模板勾选 > 空计划。
   * 草案里的名称/目标以主表单为准（表单是更强的用户意图）；
   * 被取消的功能与能力需求在**复制出的草案**上过滤，不改原草案。
   */
  const resolveCreatePayload = useCallback((): ProjectCreatePayload | null => {
    if (createDraft) {
      const draft = cloneProjectDraft({
        ...createDraft,
        name: createName.trim() || createDraft.name,
        goal: createGoal.trim() || createDraft.goal,
      });
      draft.phases = draft.phases.map((phase) => ({
        ...phase,
        features: phase.features.filter(
          (feature) => !draftExcludedFeatures.has(`${phase.id}:${feature.id}`),
        ),
      }));
      draft.capabilityRequirements = draft.capabilityRequirements.filter(
        (requirement) => !draftExcludedCapabilities.has(requirement.key),
      );
      return buildCreatePayload(draft);
    }
    if (createApplyTemplate) {
      // 模板只是「初始计划的默认值」，展开后与手动填写的字段走同一创建服务。
      return buildCreatePayload(
        generateProjectDraft(
          {
            raw: createGoal.trim() || createName,
            title: createName,
            titleSource: "user",
            kind: createKind,
            goals: [],
            constraints: [],
            uncertainties: [],
            deliverables: [],
            scopeNotes: [],
            provider: "local",
          },
          { name: createName },
        ),
      );
    }
    return null;
  }, [createDraft, createApplyTemplate, createName, createGoal, createKind, draftExcludedFeatures, draftExcludedCapabilities]);

  const openCreateProject = useCallback(() => {
    // 尚未清除的草案和复选项仍属于原类型；无草案才回到通用。
    setCreateKind(createDraft?.kind ?? "general");
    setCreateOpen(true);
  }, [createDraft]);

  /**
   * Profile 专属快速创建（P1）：在不选中任何项目的入口上，仍能按当前 Profile
   * 预选类型打开「新建项目」。尚未明确清除的草案优先，不覆盖用户修改。
   */
  const openCreateProjectForKind = useCallback((kind: WorkspaceKind) => {
    setCreateKind(createDraft?.kind ?? kind);
    setCreateOpen(true);
  }, [createDraft]);

  const pickCreateRoot = useCallback(async () => {
    setCreateRootPicking(true);
    try {
      const result = await pickFolder({
        title: "选择项目工作目录",
        defaultPath: createRoot || undefined,
      });
      if (result.status === "ok") {
        setCreateRoot(result.path);
        // 选中目录即表达「关联已有目录」；新建目录必须由用户显式选择。
        setCreateDirMode((mode) => (mode === "metadata_only" ? "attach_existing" : mode));
        return;
      }
      if (result.status === "invalid") {
        const reason =
          result.reason === "notFound"
            ? "目录不存在"
            : result.reason === "notDir"
              ? "选择的不是文件夹"
              : `无法读取目录${result.message ? `：${result.message}` : ""}`;
        showToast(`未选择工作目录：${reason}`, { kind: "error" });
      }
    } finally {
      setCreateRootPicking(false);
    }
  }, [createRoot, showToast]);

  // R13: 工作目录离线（当前不存在）不是硬错误：让用户明确确认后再继续保存。
  const confirmOfflineRoot = useCallback(
    (path: string) =>
      new Promise<boolean>((resolve) => {
        offlineRootResolveRef.current = resolve;
        setOfflineRootConfirm(path);
      }),
    [],
  );

  const settleOfflineRoot = useCallback((ok: boolean) => {
    const resolve = offlineRootResolveRef.current;
    offlineRootResolveRef.current = null;
    setOfflineRootConfirm(null);
    resolve?.(ok);
  }, []);

  const submitCreateProject = useCallback(async () => {
    if (createSubmittingRef.current) return;
    if (createDraft && createDraft.kind !== createKind) {
      showToast("草案与项目类型不一致，请先清除草案并按所选类型重新生成。", { kind: "error" });
      return;
    }
    const name = createName.trim();
    if (!name) {
      showToast("项目名称不能为空", { kind: "error" });
      return;
    }
    createSubmittingRef.current = true;
    setCreateBusy(true);
    try {
      const root = createRoot.trim();
      if (root) {
        // R13: 路径校验统一走 workspacePath 契约（绝对路径/非法字符/离线/非目录/不可访问），
        // 不再复用剪贴板的批量路径状态查询。empty/ok 直接放行；offline 只做确认。
        let result: Awaited<ReturnType<typeof checkWorkspacePath>>;
        try {
          result = await checkWorkspacePath(root);
        } catch (e) {
          showToast(`无法检查工作目录状态：${errorMessage(e)}`, { kind: "error" });
          return;
        }
        if (result.status === "invalid") {
          showToast(
            result.reason === "unc"
              ? "不支持网络目录（UNC）：请选择本地磁盘上的工作目录"
              : result.reason === "not-absolute"
                ? "根目录必须是绝对路径（如 D:\\\\Projects\\\\demo）"
                : "工作目录含非法字符（< > : \" | ? *）",
            { kind: "error" },
          );
          return;
        }
        if (result.status === "not-directory") {
          showToast("工作目录不是文件夹，请重新选择", { kind: "error" });
          return;
        }
        if (result.status === "inaccessible") {
          showToast("无法访问工作目录（可能是权限不足）", { kind: "error" });
          return;
        }
        if (result.status === "offline") {
          // 目录不存在：只有「关联已有目录」才允许离线保存；
          // 「创建新目录」由后端校验父目录后创建，不能把离线当异常。
          if (createDirMode === "metadata_only") {
            showToast("当前模式只创建项目元数据，请先选择目录模式", { kind: "error" });
            return;
          }
          if (createDirMode === "attach_existing" && !(await confirmOfflineRoot(result.path))) {
            return;
          }
        }
        if (result.status === "ok" && createDirMode === "create_new") {
          showToast("目标目录已存在，请改用「关联已有目录」", { kind: "error" });
          return;
        }
      }
      // 唯一载荷出口：草案 / 模板 / 空计划都经同一转换点，再交给 projectCreate。
      const payload = resolveCreatePayload();
      // §九 创建幂等状态机：requestId 由关键字段摘要派生。
      // - 摘要相同（失败/超时后原参数重试）→ 复用同一 requestId，后端幂等返回原项目，不产生重复；
      // - 摘要变化 → 生成新 requestId，避免带旧摘要撞 Conflict（旧实现的问题）；
      // - 成功后清空缓存：连续创建两个不同项目各得新 requestId；
      // - 用户取消关闭弹窗**不**清缓存：重开后参数没变再提交仍幂等（只有提交成功才重置）。
      const digest = JSON.stringify({
        name,
        kind: createKind,
        goal: createGoal.trim(),
        root: root || null,
        directoryMode: createDirMode,
        note: createNote.trim() || null,
        applyTemplate: createApplyTemplate,
        payload,
      });
      const cached = createRequestIdRef.current;
      const requestId = cached?.digest === digest ? cached.requestId : projectHubRequestId();
      createRequestIdRef.current = { digest, requestId };
      const result = await projectCreate({
        clientRequestId: requestId,
        name,
        kind: createKind,
        goal: createGoal.trim(),
        description: payload?.description ?? "",
        targetDate: payload?.targetDate ?? null,
        rootPath: createDirMode === "metadata_only" ? null : root || null,
        directoryMode: createDirMode,
        devProjectId: null,
        note: createNote.trim() || null,
        ...(payload
          ? {
              goals: payload.goals,
              phases: payload.phases,
              features: payload.features,
              tasks: payload.tasks,
              capabilities: payload.capabilities,
            }
          : {}),
      });
      await refreshProjects();
      await selectProject(result.project.id);
      setCreateOpen(false);
      setCreateName("");
      setCreateRoot("");
      setCreateNote("");
      setCreateGoal("");
      setCreateKind("general");
      setCreateDirMode("metadata_only");
      setCreateApplyTemplate(false);
      setCreateIdea("");
      draftPrefill.current = { name: false, goal: false };
      setCreateDraft(null);
      setDraftExcludedFeatures(new Set());
      setDraftExcludedCapabilities(new Set());
      // 创建成功：清空幂等缓存，下一次创建（不同项目）必得新 requestId。
      createRequestIdRef.current = null;
      goRoute("workspace");
      // 只显示真实创建结果：项目根 ID、active 计划与目录状态。
      const dirLabel =
        result.provisioningStatus === "created"
          ? "已创建目录"
          : result.provisioningStatus === "attached_offline"
            ? "目录当前离线"
            : result.provisioningStatus === "attached"
              ? "已关联目录"
              : "未设置目录";
      showToast(
        `已创建「${result.project.name}」（activePlanId=${result.activePlan.id.slice(0, 8)}…，${dirLabel}）`,
        { kind: "success" },
      );
    } catch (e) {
      showToast(`创建项目失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      createSubmittingRef.current = false;
      setCreateBusy(false);
    }
  }, [
    createName,
    createRoot,
    createKind,
    createDraft,
    createApplyTemplate,
    createNote,
    createGoal,
    createDirMode,
    resolveCreatePayload,
    refreshProjects,
    selectProject,
    goRoute,
    showToast,
    confirmOfflineRoot,
  ]);

  // ── 跨窗口导航：拉取 + 应用 + 回执 ───────────────────────────────────
  const ackNav = useCallback(
    (requestId: number, status: WorkbenchNavStatus, error: string | null = null) => {
      const local = localTaskRequests.current.get(requestId);
      if (requestId < 0) {
        local?.acknowledge({ status, error });
        if (status !== "pending") localTaskRequests.current.delete(requestId);
        return;
      }
      void workbenchNavAck({ requestId, status, error }).catch((e) => {
        logEvent({
          level: "WARN",
          module: "workbench-nav",
          action: "ack",
          event: "ack-failed",
          message: errorMessage(e),
        });
      });
    },
    [],
  );

  const applyNavRef = useRef<(request: WorkbenchNavRequest) => Promise<void>>(async () => {});
  applyNavRef.current = async (request: WorkbenchNavRequest) => {
    if (handledNavRef.current.has(request.requestId)) return;
    handledNavRef.current.add(request.requestId);
    if (handledNavRef.current.size > 64) handledNavRef.current.clear();
    const navigationSeq = ++taskNavigationSeq.current;
    const originRoute = routeRef.current;
    const originTab = useUiStore.getState().tab;

    // 新导航取代仍停在 pending 的旧事务：旧请求按 cancelled 收敛，避免它的
    // 调用方只能等到超时，也避免用户确认旧确认条时覆盖新目标。
    if (useUiStore.getState().pendingTab) {
      useUiStore.getState().cancelPendingTab();
    }

    const target = request.target;
    if (!isWorkbenchRoute(target.tab)) {
      ackNav(request.requestId, "failed", t("workbench.navUnknown", { tab: String(target.tab) }));
      return;
    }
    /**
     * 旧「项目中枢」深链兼容（ADR-0027，2026-12-01）：
     * `roadmap` 已经只承载系统级内置路线图与协作中心，带 `projectId` 的旧深链
     * （项目中枢 / 规划编辑 / 功能定位）一律适配到项目工作空间的公共项目管理模块，
     * 不静默丢弃 projectId，也不留一个指向已退役页面的空回执。
     */
    const hubDeepLink = target.tab === "roadmap" && !!normalizeProjectId(target.projectId);
    const planId = hubDeepLink && target.sub?.startsWith("plan:")
      ? target.sub.slice(5).trim()
      : undefined;
    if (target.tab === "roadmap" && target.sub && !planId) {
      ackNav(request.requestId, "failed", "计划定位需要项目 ID 和有效的 plan:<计划 ID>");
      return;
    }
    const effectiveTab: Tab = hubDeepLink ? "workspace" : (target.tab as Tab);
    // 对象级定位必须真的有消费者：objectId 当前只承载三类**工作台窗口内**的
    // 一次性意图（规划功能聚焦 / 诊断操作链 / 应用页添加弹层），其余宁可明确
    // 拒绝，也不能悄悄丢掉 ID 却回执「已精确定位」。sub 可指定收集子页或项目中的计划。
    const objectSupported =
      target.tab === "roadmap" ||
      target.tab === "diagnostics" ||
      (target.tab === "apps" && target.objectId === "add") ||
      (target.tab === "clipboard" && target.sub === "paste-group") ||
      (target.tab === "shelf" && !!target.sub?.startsWith("locate:"));
    const unsupported = target.objectId
      ? !objectSupported
        ? "工作台暂不支持对象级定位（objectId），请使用页面/项目/任务入口"
        : target.tab === "roadmap" && !target.projectId
          ? "规划功能定位需要项目上下文（projectId）"
          : null
      : target.sub && !planId && target.tab !== "inbox" && target.tab !== "shelf"
        && !(target.tab === "tasks" && ["new-task", "edit-task", "manage-reminders"].includes(target.sub))
        && !(target.tab === "clipboard" && target.sub === "paste-group")
        && !(target.tab === "workspace" && target.sub === "new-project")
        && !(target.tab === "mobile" && (target.sub === "files" || target.sub === "screen" || target.sub === "cast"))
        ? "sub 仅支持收集与暂存子页或项目计划定位"
        : target.taskId && target.tab !== "tasks" && target.tab !== "workbench"
          ? "taskId 仅支持任务页或开发工作台"
          : null;
    const invalidContext = target.devProjectId && target.tab !== "workbench"
      ? "开发项目仅支持开发工作台"
      : (target.sourceId || target.sessionId || target.refId) && (target.tab !== "agents" || !target.sourceId || !target.sessionId)
        ? "Agent 定位需要 agents 页面及 sourceId/sessionId"
        : target.sub === "edit-task" && !target.taskId
          ? "编辑任务需要 taskId"
          : target.sub === "paste-group" && !target.objectId
            ? "逐项粘贴需要截图组 ID"
            : null;
    if (unsupported || invalidContext) {
      ackNav(request.requestId, "failed", unsupported || invalidContext);
      return;
    }
    // 跨窗搜索定位：分类必须能被工作台内同一份搜索定位链路承接，缺字段直接拒绝，
    // 不静默丢掉定位意图（否则「搜到了却只切页」看起来像没反应）。
    const searchLocate = target.locate ?? null;
    if (
      searchLocate &&
      (!searchLocate.category.trim() || !searchLocate.id.trim() || !searchResultTab(searchLocate.category))
    ) {
      ackNav(request.requestId, "failed", "搜索结果定位目标无效（category / id）");
      return;
    }
    // 定位任务必须回读真实记录：列表可能过期，不能把已删除任务从缓存重新打开。
    // 读取失败时尚未切页，发起入口能原位展示回执原因。
    let task: Awaited<ReturnType<typeof fetchTask>> | undefined;
    const readTask = async (): Promise<string | null> => {
      if (!target.taskId) return null;
      try {
        task = await fetchTask(target.taskId);
        return null;
      } catch (error) {
        const normalized = normalizeError(error);
        return normalized.code === "NOT_FOUND" && !normalized.legacy
          ? "该任务已删除，无法打开"
          : `无法定位任务 ${target.taskId}：${errorMessage(error)}`;
      }
    };
    const taskError = target.taskId ? await readTask() : null;
    if (navigationSeq !== taskNavigationSeq.current || routeRef.current !== originRoute
      || useUiStore.getState().tab !== originTab) {
      ackNav(request.requestId, "cancelled");
      return;
    }
    if (taskError) {
      ackNav(request.requestId, "failed", taskError);
      return;
    }
    navAppliedRef.current = true;
    routeHydratedRef.current = true;
    setRouteHydrated(true);

    const previousTab = useUiStore.getState().tab;
    const previousProjectId = selectedIdRef.current;
    const previousActive = useSettingsStore.getState().settings?.workspace_active_project ?? "";
    const targetProject = normalizeProjectId(target.projectId);

    let projectCommitted = false;
    const commitProject = async (): Promise<string | null> => {
      if (!targetProject) return null;
      // 导航提交也走唯一串行队列：不能绕过 latest-wins 直接 invoke，否则快速
      // 手动改选后，较慢的导航写入可能最后落库并覆盖新选择。
      projectIntentSeq.current += 1;
      const intent = projectIntentSeq.current;
      // 先占住导航目标：首挂时默认项目水合与外部活跃项目同步可能稍后才到，
      // 不能让它们覆盖本次导航；乐观选中与手动切换保持一致。
      navAppliedProjectRef.current = true;
      navProjectCommitIntentRef.current = intent;
      setSelectedId(targetProject);
      let result: Awaited<ReturnType<ActiveProjectWriter["submit"]>>;
      try {
        result = await activeWriterRef.current!.submit(targetProject);
      } finally {
        if (navProjectCommitIntentRef.current === intent) {
          navProjectCommitIntentRef.current = null;
        }
      }
      if (result.error) {
        if (projectIntentSeq.current === intent) {
          setSelectedId(previousProjectId);
          navAppliedProjectRef.current = false;
        }
        return errorMessage(result.error);
      }
      if (!result.applied) {
        if (projectIntentSeq.current === intent) {
          setSelectedId(previousProjectId);
          navAppliedProjectRef.current = false;
        }
        return "项目选择已被更新的选择取代，请重试";
      }
      projectCommitted = true;
      projectHydratedRef.current = true;
      setProjectHydrated(true);
      if (projectIntentSeq.current === intent) setSelectedId(targetProject);
      void setWorkbenchProject(targetProject).catch(() => {});
      // 目标项目可能刚在其他窗口创建：刷新列表，避免头部显示「未选择项目」。
      void refreshProjects();
      return null;
    };
    const rollbackProject = async () => {
      if (!projectCommitted) return;
      projectIntentSeq.current += 1;
      const result = await activeWriterRef.current!.submit(previousActive || null);
      if (result.error) {
        logEvent({
          level: "WARN",
          module: "workbench-nav",
          action: "rollback-project",
          event: "rollback-failed",
          message: errorMessage(result.error),
        });
      }
      setSelectedId(previousProjectId);
    };
    const applySub = () => {
      if (!target.sub || target.tab === "roadmap") return;
      const sub = target.sub;
      if (sub === "inbox" || sub === "shelf" || sub === "notes") {
        setCollectionSub(sub);
      }
      // 胶囊工作空间面板的「新建项目」：导航成功（含草稿确认后的强制切换）后
      // 打开既有新建项目弹层，沿用草案类型优先与全部校验/幂等；失败/取消不执行。
      if (target.tab === "workspace" && sub === "new-project") {
        setCreateKind(createDraft?.kind ?? "general");
        setCreateOpen(true);
      }
      // 胶囊手机互传面板的深链：投屏会话行「查看画面」→ cast，虚拟屏入口 → screen。
      if (target.tab === "mobile" && (sub === "files" || sub === "screen" || sub === "cast")) {
        requestMobilePane(sub);
      }
    };
    /**
     * 对象级定位意图：写入**本窗口**的一次性意图 store（不是主窗的）——
     * PlanningWorkspace/DiagnosticsCenterPanel/AppsPanel 消费 token，挂载或
     * 已在页时各消费一次。放在 commitProject 之后：意图携带的 projectId 已是
     * 权威活跃项目；导航失败/取消不会走到这里，意图不残留。
     */
    const applyObjectIntent = () => {
      const ui = useUiStore.getState();
      // 旧项目中枢深链：先切到工作空间的公共项目管理模块，再交给
      // PlanningWorkspace 消费对象定位（moduleRequest token 变化触发一次）。
      if (hubDeepLink) {
        moduleRequestSeq.current += 1;
        setModuleRequest({ token: moduleRequestSeq.current, module: "projectManagement" });
        if (targetProject && (target.objectId || planId)) {
          ui.requestRoadmapFocus({ projectId: targetProject, featureId: target.objectId || undefined, planId });
        }
        return;
      }
      if (target.tab === "tasks" && target.sub === "new-task") ui.openEditorNow(null);
      if (target.tab === "agents" && target.sourceId && target.sessionId) {
        ui.focusAgent({ sourceId: target.sourceId, sessionId: target.sessionId, refId: target.refId ?? null });
      }
      if (target.tab === "shelf" && target.sub === "manage") useDropTargetsStore.getState().requestManage();
      const objectId = target.objectId;
      if (!objectId) return;
      if (target.tab === "shelf" && target.sub?.startsWith("locate:")) {
        useGlobalSearchStore.getState().requestShelfLocate(objectId, target.sub.slice(7));
      } else if (target.tab === "clipboard" && target.sub === "paste-group") {
        ui.requestClipboardPaste(objectId, t("capsule.clipboard.groupName"));
      }
      if (target.tab === "diagnostics") {
        ui.requestDiagnosticsOperation(objectId);
      } else if (target.tab === "apps" && objectId === "add") {
        // 应用页添加弹层：AppsPanel 消费 token（自带脏编辑器守卫与单弹层状态）。
        ui.requestAppsAdd();
      }
    };
    if (target.tab === "home") {
      const projectError = await commitProject();
      if (navigationSeq !== taskNavigationSeq.current) {
        ackNav(request.requestId, "cancelled");
        return;
      }
      if (projectError) {
        ackNav(request.requestId, "failed", `切换项目失败：${projectError}`);
        return;
      }
      setAtHome(true);
      ackNav(request.requestId, "succeeded");
      return;
    }

    let resolved = false;
    let waitingForGuard = false;
    const finish = async (resolution: "confirmed" | "cancelled") => {
      if (resolved) return;
      resolved = true;
      if (resolution === "cancelled" || navigationSeq !== taskNavigationSeq.current) {
        ackNav(request.requestId, "cancelled");
        return;
      }
      // 等待草稿确认期间目标也可能被删除；失败恢复发起页面，保留提醒详情。
      if (waitingForGuard && target.taskId) {
        const error = await readTask();
        if (navigationSeq !== taskNavigationSeq.current) {
          ackNav(request.requestId, "cancelled");
          return;
        }
        if (error) {
          useUiStore.getState().setTab(originTab, { force: true });
          setAtHome(originRoute === "home");
          ackNav(request.requestId, "failed", error);
          return;
        }
      }
      const projectError = await commitProject();
      if (navigationSeq !== taskNavigationSeq.current) {
        ackNav(request.requestId, "cancelled");
        return;
      }
      if (projectError) {
        // 上下文没写成功：把页面退回原路由，避免「看着新页面却是旧项目」。
        useUiStore.getState().setTab(previousTab, { force: true });
        ackNav(request.requestId, "failed", `切换项目失败：${projectError}`);
        return;
      }
      if (target.devProjectId) {
        try { await useSettingsStore.getState().update({ workbench_current_project: target.devProjectId }); }
        catch (e) {
          useUiStore.getState().setTab(previousTab, { force: true });
          ackNav(request.requestId, "failed", `切换开发项目失败：${errorMessage(e)}`);
          return;
        }
      }
      setAtHome(false);
      applySub();
      if (task) {
        if (target.sub === "edit-task") useUiStore.getState().openEditorNow(task);
        else useUiStore.getState().openContext(task);
      }
      applyObjectIntent();
      // 跨窗搜索定位：切页提交后复用工作台内同一份搜索定位链路（navigateToSearchTarget）。
      // 规划分类由已注册的 planningNavigation 自行进入项目工作空间模块，其余写 pendingLocate。
      if (searchLocate) {
        navigateToSearchTarget({
          category: searchLocate.category,
          id: searchLocate.id,
          kind: searchLocate.kind ?? "",
          parentId: searchLocate.parentId ?? null,
          workspaceProjectId: searchLocate.workspaceProjectId ?? null,
          keyword: searchLocate.keyword ?? "",
        }, useGlobalSearchStore.getState().requestLocate);
      }
      ackNav(request.requestId, "succeeded");
    };

    const result = setTab(effectiveTab, {
      // 同页编辑/定位也可能替换当前草稿，复用既有 after 门禁。
      after: target.sub || target.taskId || target.objectId || target.devProjectId || target.sourceId || searchLocate ? () => {} : undefined,
      onResolve: (resolution) => {
        void finish(resolution);
      },
    });
    if (result === "switched") {
      await finish("confirmed");
      return;
    }
    if (result === "pending") {
      waitingForGuard = true;
      // 不是终态：确认/取消后由 onResolve 回最终结果（用户可见确认条在工作台内）。
      ackNav(request.requestId, "pending");
      return;
    }
    // blocked：保存中，不改上下文、不切页。
    await rollbackProject();
    ackNav(request.requestId, "failed", t("workbench.navBlocked"));
  };

  const navigateTask = useCallback((taskId: string) => {
    const requestId = --localTaskRequestSeq.current;
    const transaction = createTaskNavigationTransaction();
    localTaskRequests.current.set(requestId, transaction);
    void applyNavRef.current({ requestId, target: { tab: "tasks", taskId } }).catch((error) => {
      ackNav(requestId, "failed", errorMessage(error));
    });
    return transaction;
  }, [ackNav]);

  useEffect(() => {
    let disposed = false;
    // 一次事件可能面对多条排队请求（页面重载/HMR 期间错过 ping，或连续快速导航）。
    // 逐条处理到空，避免队首处理完后剩余请求一直等到下一次聚焦/事件；上限与
    // Rust 侧队列容量一致，防止异常情况下无限循环。每条请求都会在 applyNav
    // 内回执并被 Rust 清出队列。
    const pull = async () => {
      for (let i = 0; i < 8; i += 1) {
        const request = await workbenchTakeNav().catch((e) => {
          logEvent({
            level: "WARN",
            module: "workbench-nav",
            action: "take-nav",
            event: "take-failed",
            message: errorMessage(e),
          });
          return null;
        });
        if (disposed || !request) return;
        await applyNavRef.current(request);
        if (disposed) return;
      }
    };
    // 先登记事件，再拉队列：两者都覆盖，且按 requestId 去重。
    let unlistenEvent: (() => void) | null = null;
    void onWorkbenchNavigate((request) => {
      void applyNavRef.current(request);
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenEvent = unlisten;
      })
      .catch(() => {});
    // Rust 在窗口已存在时会额外执行一次页面内 ping：即使 Tauri 事件因页面重载
    // 丢失，也能立刻拉取队列，而不是等下一次窗口聚焦。
    const onPing = () => pull();
    window.addEventListener("taskdock-workbench-nav-ping", onPing);
    pull();

    let unlistenFocus: (() => void) | null = null;
    try {
      const current = getCurrentWindow();
      void current
        .onFocusChanged(({ payload }) => {
          if (payload) pull();
        })
        .then((unlisten) => {
          if (disposed) unlisten();
          else unlistenFocus = unlisten;
        })
        .catch(() => {});
    } catch {
      // 非 Tauri 环境（浏览器预览/单测）：没有窗口焦点事件；队列在挂载时已拉取一次。
    }

    return () => {
      disposed = true;
      window.removeEventListener("taskdock-workbench-nav-ping", onPing);
      unlistenEvent?.();
      unlistenFocus?.();
    };
  }, []);

  // 旧 IPC `open_project_workspace_window` 已在 Rust 侧转换为同一条导航队列请求；
  // 不再监听 `project-selected`（该事件会绕过草稿门禁直接改路由/项目）。

  // 退出握手监听（独立于关闭协调器）：复用 workspaceLeaveGuardRef，不新建
  // 第二套保存器。两个监听职责不同，必须分别注册、分别报告失败：
  // - app-before-exit：接收 Rust 的正文保存请求并按 requestId 回执；
  // - app-exit-blocked：接收「退出已取消」通知，复位 quitBusy 允许重试。
  // 任一失败都进入 failed：记录真实异常 + Toast + 原因；X 提供「点击重试」
  // 重新走本 effect（cleanup 会先摘除已注册的另一个监听，避免半套监听残留）。
  useEffect(() => {
    // 浏览器预览/单测没有 Tauri 事件桥：不把它当成注册失败（否则每次挂载
    // 都会弹错误 Toast）。真实 App 内 __TAURI_INTERNALS__ 恒存在，失败路径
    // 仍会进入 failed 并给出原因与重试。
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      setExitListenerPhase("ready");
      return;
    }
    let disposed = false;
    const stops: Array<() => void> = [];
    setExitListenerPhase("initializing");
    setExitListenerError(null);
    if (quitOnCloseRef.current) setCloseMessage(null);

    const fail = (channel: string, error: unknown) => {
      if (disposed) return;
      const reason = `退出保存监听（${channel}）注册失败：${errorMessage(error)}`;
      traceWorkbenchClose("EXIT_LISTENER_FAILED", { detail: channel, result: "failed" });
      logEvent({
        level: "ERROR",
        module: "workbench",
        action: "window-control",
        event: "exit-listener-failed",
        status: "failed",
        window_id: "workspace",
        message: reason,
      });
      console.error(`[workbench] ${reason}`, error);
      setExitListenerPhase("failed");
      setExitListenerError(reason);
      showToastRef.current(`退出保存监听未就绪，无法安全退出：${reason}`, {
        kind: "error",
      });
    };

    void (async () => {
      try {
        const stopBefore = await onAppBeforeExit((request) => {
          traceWorkbenchClose("EXIT_BEFORE_EXIT_RECEIVED", {
            detail: `request=${request.requestId}`,
          });
          void appExitHandler(request.requestId);
        });
        if (disposed) {
          stopBefore();
          return;
        }
        stops.push(stopBefore);
      } catch (error) {
        fail("app-before-exit", error);
        return;
      }
      try {
        const stopBlocked = await onAppExitBlocked((reason) => {
          if (disposed) return;
          traceWorkbenchClose("EXIT_BLOCKED_RECEIVED", {
            result: "blocked",
            detail: String(reason).slice(0, 64),
          });
          // quit_app 的退出握手失败/超时：退出已取消，恢复按钮可重试并解释原因。
          setQuitBusy(false);
          setCloseMessage(String(reason));
          showToastRef.current(`应用退出已取消：${reason}`, { kind: "error" });
        });
        if (disposed) {
          stopBlocked();
          return;
        }
        stops.push(stopBlocked);
      } catch (error) {
        fail("app-exit-blocked", error);
        return;
      }
      if (disposed) return;
      setExitListenerPhase("ready");
      traceWorkbenchClose("EXIT_LISTENER_READY");
    })();

    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, [appExitHandler, exitListenerRetrySeq]);

  // 关闭协调器（close_window 策略）：安装成功才放行自绘 X；失败保持未就绪
  // 并在 closeMessage 给出原因，绝不静默失去关闭能力。
  useEffect(() => {
    let disposed = false;
    let guard: WorkbenchCloseGuardHandle | null = null;
    let stopProbe: (() => void) | null = null;
    void (async () => {
      // 先装关闭探测应答，再注册 onCloseRequested：Rust 侧看到 JS close-requested
      // 监听后接管关闭放行，探测回执是它判断前端还活着的依据（见 workbenchCloseProbe.ts）。
      try {
        const stop = await installWorkbenchCloseProbe();
        if (disposed) {
          stop();
          return;
        }
        stopProbe = stop;
      } catch {
        // 探测安装失败不阻塞关闭协调器；最坏情况是前端无响应时 Rust 兜底销毁窗口。
      }
      if (disposed) return;
      let current: ReturnType<typeof getCurrentWindow>;
      try {
        current = getCurrentWindow();
      } catch {
        // 浏览器预览/单测不是 Tauri 环境：没有原生窗口关闭事件。
        return;
      }
      try {
        const handle = await installWorkbenchCloseGuard({
          window: current as unknown as WorkbenchCloseWindow,
          getFlush: () => workspaceLeaveGuardRef.current,
          // quit_app 策略：CloseRequested 由 Rust 统一转 request_exit，协调器让路。
          isQuitExit: () => quitOnCloseRef.current,
          // 关闭诊断：路由/模块只用于终端日志，不含正文或项目隐私。
          getContext: () => ({
            route: routeRef.current,
            module: closeModuleRef.current?.() ?? undefined,
          }),
          trace: traceWorkbenchClose,
          onStateChange: (snapshot) => {
            if (disposed) return;
            setCloseState(snapshot.state);
            if (snapshot.state === "saving" || snapshot.state === "retrying-close") {
              setCloseMessage(null);
            }
          },
          onError: (error) => {
            if (disposed) return;
            const message = errorMessage(error);
            setCloseMessage(message);
            if (error instanceof WorkbenchCloseTimeoutError) {
              // 保存仍在进行：不是保存失败，用提示而不是错误口吻。
              showToastRef.current(message, { kind: "warning" });
            } else {
              showToastRef.current(`工作台未关闭：${message}`, { kind: "error" });
            }
          },
        });
        if (disposed) {
          handle.stop();
          return;
        }
        guard = handle;
        closeGuardRef.current = handle;
        // P0：只有监听真正注册完成才放行关闭请求。
        setCloseGuardReady(true);
      } catch (error) {
        if (disposed) return;
        // 安装失败：保持未就绪（X 不可用）并把原因挂到 tooltip，绝不静默。
        setCloseMessage(`工作台关闭保护未启用：${errorMessage(error)}`);
        showToastRef.current(`工作台关闭保护未启用：${errorMessage(error)}`, {
          kind: "error",
        });
      }
    })();

    return () => {
      disposed = true;
      closeGuardRef.current = null;
      guard?.stop();
      stopProbe?.();
      setCloseGuardReady(false);
      setQuitBusy(false);
    };
  }, []);


  // 主题/预设/材质跨窗口同步 + 设置键广播（只带键名）。
  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    let disposed = false;
    // 设置广播修订号：倒序/重复的旧事件不覆盖新设置。
    let lastSettingsRevision = 0;
    const track = (listener: Promise<() => void>) => {
      void listener
        .then((stop) => {
          if (disposed) stop();
          else unlisteners.push(stop);
        })
        .catch(() => {});
    };
    track(
      listen<string>("theme-changed", (event) => {
        useSettingsStore.getState().syncExternal({ theme: event.payload });
      }),
    );
    track(
      listen<string>("visual-preset-changed", (event) => {
        useSettingsStore.getState().syncExternal({ visual_preset: event.payload });
      }),
    );
    track(
      listen<string>("material-changed", () => {
        // 材质读取包含原生能力探测，统一走完整重读（不猜测 resolved 值）。
        void useSettingsStore.getState().load();
      }),
    );
    track(
      onSettingsChanged((payload) => {
        if (typeof payload.revision === "number") {
          if (payload.revision <= lastSettingsRevision) return;
          lastSettingsRevision = payload.revision;
        }
        // 本窗口自己的写入已同步到 store；只对来源为其他窗口的变更重读。
        if (payload.origin === "workspace") return;
        void useSettingsStore.getState().load();
      }),
    );
    track(
      onWorkspaceProjectsChanged((payload) => {
        // Same-window IPC may bypass the creation form entirely. Only skip the
        // creation hint if this exact project is already represented locally.
        if (payload.origin === "workspace" && (!payload.createdProjectId ||
          projectsRef.current.some((item) => item.id === payload.createdProjectId))) return;
        void refreshProjects();
      }),
    );
    return () => {
      disposed = true;
      unlisteners.forEach((stop) => stop());
    };
    // refreshProjects 依赖稳定的 store action，挂载后不会反复重订阅。
  }, [refreshProjects]);

  // 顶栏是 `data-tauri-drag-region="deep"` 的整条拖动区：挂主窗同一套拖拽光标
  // 会话（悬停 grab、按住拖动期间 grabbing）。原生 `window-drag` 相位由 Rust
  // `drag_watch` 发到本窗口，松手即复位，不依赖用户在指针上再动一次。
  // 注意：`booted` 之前组件先渲染加载卡片，顶栏尚未挂载；这里按与 `booted` 相同的
  // 三份状态做依赖，等顶栏真正出现后再挂会话。若退回 `[]`，首挂 ref 为空且永不重跑。
  const topbarRef = useRef<HTMLElement | null>(null);
  // 顶栏搜索字段同时是全局搜索下拉层的锚点：弹层挂在字段正下方，
  // 不再从页面中央弹出模态框（锚点由 Popover 负责定位/翻转/边界收敛）。
  const searchAnchorRef = useRef<HTMLDivElement | null>(null);
  // 关闭后焦点回到字段里的触发按钮：锚点容器本身不可聚焦。
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null);
  // 搜索输入行由 GlobalSearchDialog portal 进字段本体（输入框只有这一处，
  // 面板里不再重复）。节点常驻，避免打开瞬间「先挂面板再搬家」重挂输入框、
  // 把刚拿到的焦点丢掉。
  const [searchInputHost, setSearchInputHost] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!settingsReady || !routeHydrated || !projectHydrated) return;
    const node = topbarRef.current;
    if (!node) return;
    const session = attachDragCursorSession(node, { deepRegion: true });
    return () => session.dispose();
  }, [settingsReady, routeHydrated, projectHydrated]);

  // 应用内快捷键：与主窗口同一运行时，但分发到本窗口 store（Ctrl+数字/Ctrl+K）。
  useHotkeysRuntime();
  // ── 派生数据 ────────────────────────────────────────────────────────
  // 排序草稿的基准是**已提交**配置（与设置页一致）：乐观意图叠加在它上面，
  // 读事实源才能正确计算下一步与失败回滚。
  const committedLayout = useCommittedNavigationLayout();
  const lockedIds = lockedEntryIds("left");
  const currentEntry = atHome ? undefined : LEFT_ENTRIES.find((entry) => entry.tabs.includes(tab));

  // P1 全局功能菜单「最近访问」（ADR-0013）：只记真实进入过的入口 id，本机持久化、
  // 上限 4 条；以存储为事实源（切窗口/重挂载后仍能恢复），状态只负责渲染。
  const [recentFeatureIds, setRecentFeatureIds] = useState<string[]>(() => readRecentFeatureIds());
  useEffect(() => {
    // 路由未水合前先不记：默认落点会被误当成「访问过」，污染最近列表。
    if (!routeHydrated || !currentEntry) return;
    const next = pushRecentFeatureId(readRecentFeatureIds(), currentEntry.id);
    writeRecentFeatureIds(next);
    setRecentFeatureIds(next);
  }, [routeHydrated, currentEntry]);

  // 固定入口判定与注册中心同一份元数据：锁定入口（设置）与未知 ID 不参与排序。
  const isFixedNavEntry = useCallback((id: string) => {
    const entry = navEntry(id);
    return !entry || !isEntrySortable(entry, "left");
  }, []);
  const onNavOrderError = useCallback(
    (message: string) => {
      // 草稿层已把界面回滚到已提交顺序，这里只负责把失败原因说清楚。
      showToast(t("nav.saveFailed", { error: message }), { kind: "error" });
    },
    [showToast, t],
  );
  const navDraft = useNavOrderDraft(
    "left",
    committedLayout.left,
    isFixedNavEntry,
    onNavOrderError,
    committedLayout.leftGroups,
  );
  const navOrderIds = navDraft.ids;
  const leftGroups = navDraft.leftGroups;
  const moveNavEntry = navDraft.move;
  const moveNavEntryTo = navDraft.moveTo;

  const navListRef = useRef<HTMLDivElement | null>(null);
  /**
   * 悬停/聚焦预加载：只预取页面**代码**，不挂载页面、不初始化业务数据。
   * 失败静默（预加载是优化手段，不能影响导航），冷却由 runtime 负责。
   */
  const preloadEntryCode = useCallback((entry: NavEntry) => {
    for (const candidate of entry.tabs) {
      if (!isWorkbenchRoute(candidate)) continue;
      const feature = featureIdForWorkbenchRoute(candidate);
      if (feature) preloadFeature(feature, "hover");
    }
  }, []);
  // 拖拽结束后浏览器补发的 click 不能变成页面跳转（与设置页同一语义）。
  // 不能只依赖时间窗：测试/慢帧下补发 click 也可能晚到；同时用一个「待消费」
  // 标记记住本次拖拽结束，页面按钮的真实 pointerdown 或键盘操作会主动清掉它。
  const navDragEndedAtRef = useRef(0);
  const navDragClickPendingRef = useRef(false);
  // 隐藏入口：复用设置页同一条 `navigation_layout` 写入链路。一次只处理一个
  // 入口，避免快速连点时两个「读-改-写」互相覆盖；进入 pending 期间保持 busy，
  // 用户取消后才释放（取消不得写隐藏配置）。
  const [hidingId, setHidingId] = useState<string | null>(null);
  const hidingBusyRef = useRef(false);
  // 排序后的焦点恢复与位置播报都按稳定 ID 处理，不依赖索引。
  const navFocusRef = useRef<string | null>(null);
  const navPendingAnnounceRef = useRef<string | null>(null);
  const [navAnnouncement, setNavAnnouncement] = useState("");

  const navDrag = useNavDragSort({
    listRef: navListRef,
    orderIds: navOrderIds,
    isFixed: isFixedNavEntry,
    disabled: hidingId !== null,
    // 全局侧栏的拖拽视觉契约（docs/ui-themes/22-navigation-drag-visual-spec.md）：
    // 预览吸附到目标槽位、指针横向离开列表即无效；指示线与预览在几何上分离，
    // 不再靠继续抬 z-index 掩盖重叠。
    positioning: "snap",
    requireInsideX: true,
    onDrop: (id, toIndex) => {
      if (!moveNavEntryTo(id, toIndex)) return;
      navPendingAnnounceRef.current = id;
    },
    onDragEnd: () => {
      // 整行拖拽的松手 click 可能落在页面按钮、手柄或行内空白：统一留下
      // 一次性待消费标记 + 时间窗，只有真正拖过才设置。
      navDragEndedAtRef.current = Date.now();
      navDragClickPendingRef.current = true;
    },
    onCancel: () => {
      navDragEndedAtRef.current = Date.now();
      navDragClickPendingRef.current = true;
      setNavAnnouncement(t("nav.dragCancelled"));
    },
  });

  // 隐藏动作的提交段：先把仍由本实例拥有的排序意图 flush 到 SQLite，再复用
  // 设置页唯一的显隐写入函数。顺序意图与显隐是同一条配置，先落顺序可避免
  // 隐藏写入覆盖刚完成的拖拽结果。
  const commitHideEntry = useCallback(
    async (entry: NavEntry) => {
      setHidingId(entry.id);
      try {
        await navDraft.flush();
        await setNavigationEntryVisible("left", entry.id, false);
        showToast(t("nav.hiddenToast", { label: navLabel(entry, t) }), { kind: "info" });
      } catch (error) {
        showToast(t("nav.hideFailed", { error: errorMessage(error) }), { kind: "error" });
      } finally {
        hidingBusyRef.current = false;
        setHidingId(null);
      }
    },
    [navDraft, showToast, t],
  );

  /**
   * 点击 ×：非当前页直接隐藏；当前页先走 `setTab` 门禁离开，只有真正切换成功
   * （同步 switched 或用户 confirmed）后才写隐藏配置。`setTab` 对同步成功不回调
   * `onResolve`，因此两个分支必须分别处理且用 `settled` 防重复提交。用户取消时
   * 只释放忙碌态，不写配置、不改页面，编辑内容仍在。
   */
  const requestHideEntry = useCallback(
    (entry: NavEntry) => {
      if (hidingBusyRef.current || navDrag.draggingId) return;
      hidingBusyRef.current = true;
      setHidingId(entry.id);
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        void commitHideEntry(entry);
      };
      const abort = () => {
        if (settled) return;
        settled = true;
        hidingBusyRef.current = false;
        setHidingId(null);
      };
      const isCurrent = !atHome && entry.tabs.includes(tab);
      if (!isCurrent) {
        finish();
        return;
      }
      // 用「去掉当前入口后」的有效布局选安全页，避免 safeTab 又选回正在隐藏的
      // 页面；排序意图优先于已提交顺序，和屏幕上的实际位置保持一致。
      const effective = {
        ...committedLayout,
        left: navOrderIds.filter((id) => id !== entry.id),
      };
      const target = safeTabForHiddenEntry(effective, useUiStore.getState().collectionSub);
      const result = useUiStore.getState().setTab(target, {
        onResolve: (resolution) => {
          if (resolution === "confirmed") finish();
          else abort();
        },
      });
      if (result === "switched") {
        // 合并入口的「快速笔记」子页没有独立 Tab：切页后恢复 notes，行为与
        // FullView 隐藏当前入口时一致。
        if (
          useUiStore.getState().collectionSub === "notes" &&
          (target === "inbox" || target === "shelf")
        ) {
          setCollectionSub("notes");
        }
        finish();
      } else if (result !== "pending") {
        // blocked：store 已提示（保存中）；也必须释放忙碌态。
        abort();
      }
    },
    [
      atHome,
      commitHideEntry,
      committedLayout,
      navDrag.draggingId,
      navOrderIds,
      setCollectionSub,
      tab,
    ],
  );

  // 键盘排序（Alt+↑/↓）：React 搬动节点会让焦点落回 body，渲染后按稳定 ID 还原。
  const onNavEntryKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>, id: string) => {
      if (!event.altKey) return;
      const delta = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
      if (delta === 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (!moveNavEntry(id, delta)) return;
      navFocusRef.current = id;
      navPendingAnnounceRef.current = id;
    },
    [moveNavEntry],
  );

  useLayoutEffect(() => {
    const id = navFocusRef.current;
    if (!id) return;
    navFocusRef.current = null;
    navListRef.current
      ?.querySelector<HTMLElement>(`[data-nav-entry="${id}"] .wb-nav-page`)
      ?.focus({ preventScroll: true });
  }, [navOrderIds]);

  useEffect(() => {
    const id = navPendingAnnounceRef.current;
    if (!id) return;
    navPendingAnnounceRef.current = null;
    const index = navOrderIds.indexOf(id);
    const entry = navEntry(id);
    if (index < 0 || !entry) return;
    setNavAnnouncement(
      t("nav.movedTo", {
        label: navLabel(entry, t),
        index: index + 1,
        total: navOrderIds.length,
      }),
    );
  }, [navOrderIds, t]);

  // 渲染顺序严格来自 `navigation_layout.left`（未落库意图优先）：锁定入口固定在
  // 底部区域，不进入可拖拽列表。
  const entriesToRender = navOrderIds
    .filter((id) => !lockedIds.includes(id))
    .map((id) => navEntry(id))
    .filter((entry): entry is NavEntry => entry !== undefined);
  const fixedEntries = lockedIds
    .map((id) => navEntry(id))
    .filter((entry): entry is NavEntry => entry !== undefined);
  const hiddenEntries = LEFT_ENTRIES.filter((entry) => !navOrderIds.includes(entry.id));

  // 全局功能召回（ADR-0013）：复用同一份 `navigationRegistry` + 用户排序/显隐，
  // 这里只把它们排成一份紧凑菜单，不另建「全局功能 ID 数组」。
  // 必须在 `booted` 早返回之前定义：hooks 数量不能随启动态变化。
  const globalFeatureItems = useMemo<DropdownMenuItem[]>(() => {
    const ordered = [...fixedEntries, ...entriesToRender].filter(
      (entry, index, list) => list.findIndex((other) => other.id === entry.id) === index,
    );
    // 最近访问只取仍在菜单里可达的入口：被隐藏/下线后自然消失，不制造死链接。
    const recentItems = recentFeatureIds
      .map((id) => ordered.find((entry) => entry.id === id))
      .filter((entry): entry is NavEntry => entry !== undefined)
      .map((entry) => {
        const Icon = entry.icon;
        return {
          key: `recent-${entry.id}`,
          label: t("workbench.recentFeature", { label: navLabel(entry, t) }),
          icon: <Icon size={14} aria-hidden="true" />,
          onSelect: () => openEntry(entry),
        };
      });
    return [
      {
        key: "home",
        label: t("workbench.home"),
        icon: <HomeChartIcon size={14} aria-hidden="true" />,
        onSelect: () => goRoute("home"),
      },
      // P1 Profile 专属快速创建：只有选中项目、能确定 Profile 时才出现；
      // 入口文案带 Profile 名，点击后预选类型，不与通用「新建项目」混淆。
      ...(activeProfile
        ? [
            {
              key: "quick-create-profile",
              label: t("workbench.createProfileProject", { profile: activeProfile.label }),
              icon: <Plus size={14} aria-hidden="true" />,
              onSelect: () => openCreateProjectForKind(activeProfile.kind),
            },
          ]
        : []),
      ...(recentItems.length > 0
        ? [{ key: "recent-separator", separator: true as const }, ...recentItems]
        : []),
      ...(recentItems.length > 0 ? [{ key: "all-separator", separator: true as const }] : []),
      ...ordered.map((entry) => {
        const Icon = entry.icon;
        return {
          key: entry.id,
          label: navLabel(entry, t),
          icon: <Icon size={14} aria-hidden="true" />,
          onSelect: () => openEntry(entry),
        };
      }),
    ];
  }, [
    fixedEntries,
    entriesToRender,
    t,
    goRoute,
    openEntry,
    activeProfile,
    openCreateProjectForKind,
    recentFeatureIds,
  ]);

  const navSections = useMemo(
    () => buildWorkbenchNavSections(entriesToRender, leftGroups, t),
    [entriesToRender, leftGroups, t],
  );

  // 名称度量只跟“实际渲染出来的文字”有关：入口顺序/显隐/语言变化时才重新量。
  // fixedEntries / entriesToRender 每次渲染都是新数组，这里收敛成一个字符串，
  // 避免窗口尺寸等无关重渲染把下面的 layout effect 每帧唤醒。
  const navLabelsKey = useMemo(
    () =>
      [
        t("workbench.home"),
        ...navSections.flatMap((section) => section.items.map((entry) => navLabel(entry, t))),
        ...fixedEntries.map((entry) => navLabel(entry, t)),
        t("workbench.more"),
      ].join("\u0001"),
    [fixedEntries, navSections, t],
  );

  const counts = {
    intervention: actionsEnabled ? actionFeed?.counts.intervention ?? 0 : 0,
    attention: actionsEnabled ? attentionCount(actionFeed) : 0,
    pending: stats?.pending ?? 0,
    inbox: inboxCount,
  };

  const routeLabel = atHome
    ? t("workbench.home")
    : currentEntry
      ? navLabel(currentEntry, t)
      : t("nav.tasks");

  const projectOptions = useMemo(
    () => [
      { value: "", label: t("workbench.noProject") },
      ...projects.map((project) => ({
        value: project.id,
        label: project.name,
        hint: resolveWorkspaceProfile(project.kind).label,
      })),
    ],
    [projects, t],
  );

  const trayOpen = useTransferStore((s) => s.panel.visible);
  const trayWidth = useTransferStore((s) => s.panel.width);
  const trayPinned = useTransferStore((s) => s.panel.pinned);
  const panelMode = useTransferStore((s) => s.panelMode);
  // 固定列与抽屉互斥：只有「固定 + 容器够宽 + 非窄窗」才是固定列。
  // TransferDrawer 在同一次渲染里按同一个 mode 判断，绝不会两个实例同时挂载。
  const trayDockVisible = trayOpen && panelMode === "dock";
  /**
   * 页面请求整栏隐藏外壳上下文栏（例如小说正文模块自带「本章资料」右栏，再叠一层
   * 通用上下文栏会把正文压到无法停靠资料栏）。用 state 而不是 ref：宿主卸载必须
   * 触发重渲染，页面才会停止投送详情。
   * 只在当前页面生效，不写回 `detailOpen` 偏好 —— 切到其它模块时用户原本的选择原样恢复。
   */
  const [detailSuppressed, setDetailSuppressed] = useState(false);
  const registerDetailSuppressed = useCallback((suppressed: boolean) => {
    setDetailSuppressed(suppressed);
  }, []);
  const selectedIsNovel = selected?.kind === "novel";
  // 小说项目默认收起通用上下文栏；其他类型项目继续使用已有的 detailOpen 偏好。
  const effectiveDetailOpen = selectedIsNovel ? novelDetailOpen : detailOpen;
  const contextVisible =
    effectiveDetailOpen && !compact && !trayDockVisible && route !== "component-library" && !detailSuppressed;

  // 形态只由实测容器宽度决定（不读 window.innerWidth）：项目已有窗口档位负责
  // 「窗口 chrome」，这里量的是工作台真实内容容器，侧栏/详情栏宽度变化也算进去。
  useEffect(() => {
    const node = rootRef.current;
    const apply = (measured: number) => {
      // 窄窗档位（<1100）优先：此时三栏会把主内容挤到不可用，直接按抽屉处理。
      const available = compact ? 0 : measured;
      const mode = resolvePanelMode({
        host: "workbench",
        pinned: trayPinned,
        availableWidth: available,
      });
      useTransferStore.getState().setPanelMode(mode);
    };
    if (!node || typeof ResizeObserver === "undefined") {
      apply(window.innerWidth);
      return;
    }
    const measure = () => {
      const width = node.getBoundingClientRect().width;
      if (width > 0) apply(width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [compact, trayPinned]);

  // 跨 Tab 模块注册（动作表 / 事件总线）在本窗口启动时装一次；两个窗口的 JS
  // 模块状态互相隔离，所以主窗口与完整工作台都必须执行。注册本身幂等。
  useEffect(() => {
    initializeCrossTabModules();
    return () => disposeCrossTabModules();
  }, []);

  // 当前模块 / 项目 / 文件目录写入跨窗口上下文：只用于推荐目标，绝不据此自动写入。
  // 上下文按窗口隔离（Rust 侧按窗口 label 各存一份），两个窗口不会互相覆盖。
  useEffect(() => {
    const pane = useFilesWorkspaceStore.getState();
    const current = pane.panes[pane.activePaneId];
    const directory =
      route === "files"
        ? current?.tabs.find((tab) => tab.tabId === current.activeTabId)?.path ?? ""
        : "";
    void updateContext({
      module: route,
      directory,
      projectId: selectedId ?? "",
    }).catch(() => {
      // 上下文是增强能力：后端暂不可用时不阻断主导航。
    });
  }, [route, selectedId]);

  // 页面级详情栏宿主：右栏关闭或窄窗降级时节点卸载，ref 回调自动回到 null，
  // 页面据此不再投送详情（不需要每页各写一遍 detailOpen 判断）。用 state 而不是
  // ref 是为了让宿主变化能触发消费方重渲染 —— portal 只在有真实节点时挂载。
  const [detailHost, setDetailHost] = useState<HTMLDivElement | null>(null);

  // ── 分栏拖拽（指针）与键盘调整 ───────────────────────────────────────
  const beginResize = useCallback(
    (kind: "nav" | "detail", event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const start = kind === "nav" ? navWidthRef.current : detailWidthRef.current;
      // 松手以最后一次 move 的值为准：ref 要等下一次渲染才更新，事件之间可能差一帧。
      let live = start;
      if (kind === "nav") navResizingRef.current = true;
      setResizingPane(kind);
      document.body.classList.add("ui-resizer-dragging");
      document.body.dataset.resizeAxis = "x";
      const onMove = (moveEvent: PointerEvent) => {
        const delta =
          kind === "nav" ? moveEvent.clientX - startX : startX - moveEvent.clientX;
        const next =
          kind === "nav"
            ? clamp(start + delta, WORKBENCH_NAV_WIDTH_MIN, WORKBENCH_NAV_WIDTH_MAX)
            : clamp(start + delta, WORKBENCH_DETAIL_WIDTH_MIN, WORKBENCH_DETAIL_WIDTH_MAX);
        live = next;
        if (kind === "nav") setNavWidth(next);
        else setDetailWidth(next);
      };
      const onUp = () => {
        navResizingRef.current = false;
        setResizingPane(null);
        document.body.classList.remove("ui-resizer-dragging");
        delete document.body.dataset.resizeAxis;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (kind === "nav") {
          // 松手才吸附：名称放不下就收成图标轨；拖拽过程中保持连续跟手，
          // 名称在过程中按 data-nav-compact 规则隐藏，不会出现被遮住的半截名称。
          // 尚未量到名称宽度时用 180px 兜底阈值，避免停在“图标态但面板很宽”。
          const resolved = resolveWorkbenchNavWidth(
            live,
            navLabelFitRef.current ?? WORKBENCH_NAV_LABELS_COMPACT_BELOW_WIDTH,
          );
          if (resolved !== live) setNavWidth(resolved);
          void setWorkbenchNavWidth(resolved).catch((e) =>
            toastErrorRef.current("workbench.layoutSaveFailed", e),
          );
          return;
        }
        void setWorkbenchDetailWidth(live).catch((e) =>
          toastErrorRef.current("workbench.layoutSaveFailed", e),
        );
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp, { once: true });
      window.addEventListener("pointercancel", onUp, { once: true });
    },
    [],
  );

  const nudgePane = useCallback((kind: "nav" | "detail", delta: number) => {
    if (kind === "nav") {
      const current = navWidthRef.current;
      // 尚未量到名称宽度时用 180px 兜底阈值：与 data-nav-compact 的判据保持一致，
      // 键盘调整也不会停在“图标态但面板很宽”的中间宽度。
      const fit = navLabelFitRef.current ?? WORKBENCH_NAV_LABELS_COMPACT_BELOW_WIDTH;
      let next = clamp(current + delta, WORKBENCH_NAV_WIDTH_MIN, WORKBENCH_NAV_WIDTH_MAX);
      const fitWidth = Math.round(fit);
      if (delta > 0 && Math.round(current) < fitWidth) {
        // 图标轨 → 一步展开到“名称刚好放得下”的最小宽态。
        next = fitWidth <= WORKBENCH_NAV_WIDTH_MAX ? fitWidth : WORKBENCH_NAV_WIDTH_RAIL;
      } else if (Math.round(next) < fitWidth) {
        // 名称放不下 → 收成图标轨，不留半个名称的中间宽度。
        next = WORKBENCH_NAV_WIDTH_RAIL;
      }
      setNavWidth(next);
      void setWorkbenchNavWidth(next).catch((e) =>
        toastErrorRef.current("workbench.layoutSaveFailed", e),
      );
    } else {
      const next = clamp(
        detailWidthRef.current + delta,
        WORKBENCH_DETAIL_WIDTH_MIN,
        WORKBENCH_DETAIL_WIDTH_MAX,
      );
      setDetailWidth(next);
      void setWorkbenchDetailWidth(next).catch((e) =>
        toastErrorRef.current("workbench.layoutSaveFailed", e),
      );
    }
  }, []);

  const toggleContext = useCallback(() => {
    const next = !(selectedIsNovel ? novelDetailOpen : detailOpen);
    // 右侧只有一个栏位：打开详情就收起固定列工作篮，避免两个右侧栏同时挤压主内容。
    if (next && useTransferStore.getState().panelMode === "dock") {
      useTransferStore.getState().closePanel();
    }
    if (selectedIsNovel) {
      setNovelDetailOpen(next);
      void setWorkbenchNovelDetailOpen(next).catch((e) =>
        toastErrorRef.current("workbench.layoutSaveFailed", e),
      );
      return;
    }
    setDetailOpen(next);
    void setWorkbenchDetailOpen(next).catch((e) =>
      toastErrorRef.current("workbench.layoutSaveFailed", e),
    );
  }, [detailOpen, novelDetailOpen, selectedIsNovel]);

  // 工作篮宽度走面板状态（localStorage），与工作台详情栏宽度互不影响。
  const beginTrayResize = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const start = useTransferStore.getState().panel.width;
    setResizingPane("tray");
    document.body.classList.add("ui-resizer-dragging");
    document.body.dataset.resizeAxis = "x";
    const onMove = (moveEvent: PointerEvent) => {
      const next = clamp(start + (startX - moveEvent.clientX), 240, 900);
      useTransferStore.getState().resizePanel(next);
    };
    const onUp = () => {
      setResizingPane(null);
      document.body.classList.remove("ui-resizer-dragging");
      delete document.body.dataset.resizeAxis;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", onUp, { once: true });
  }, []);

  const toggleTray = useCallback(() => {
    useTransferStore.getState().togglePanel();
  }, []);

  // 搜索下拉层是「字段下方展开的常驻层」而非模态框：再次点击字段即收起，
  // 快捷键 Ctrl+Shift+F 复用同一 toggle 语义（与主窗口一致）。
  const searchIsOpen = useGlobalSearchStore((s) => s.open);
  const toggleSearch = useGlobalSearchStore((s) => s.toggleSearch);
  // 悬停搜索字段时占位文案才轮播；离开或面板打开由占位组件复位到完整占位句。
  const [searchHovered, setSearchHovered] = useState(false);

  // ── 底部状态栏（一次性真实数据；失败/非 Tauri 环境只隐藏对应项，不显示假值） ──
  // sessions 字段在旧快照/部分 mock 里可能缺失：可选链降级为「不显示」。
  const agentSessionCount = useAgentsStore((s) => s.snapshot?.sessions?.length ?? null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  // 状态栏列出后端枚举到的全部卷，而不是只取数据目录所在的主卷：不同窗口
  // 的数据目录可能不在同一个卷，只显示 disks[0] 会让两个窗口看到的卷不一致。
  // 展示顺序按盘符稳定排序（不跟随数据目录），同一台机器上各窗口一致。
  const [statusDisks, setStatusDisks] = useState<StatusDiskRow[]>([]);
  const [statusDiskLoading, setStatusDiskLoading] = useState(false);
  const statusDiskRequestRef = useRef(0);
  /** 双击锁：按钮 disabled 的渲染晚于事件，同一 tick 的第二次点击仍可能进来。 */
  const statusDiskLockRef = useRef(false);

  // 主动刷新与挂载时走同一条读取路径：复用已有的 resource_snapshot，不新增后端接口。
  // 初次读取失败保持空态（状态栏其余项照常降级）；主动刷新失败保留上次读数并提示。
  const reloadStatusDisks = useCallback(
    async (notifyFailure: boolean) => {
      if (statusDiskLockRef.current) return;
      statusDiskLockRef.current = true;
      const request = ++statusDiskRequestRef.current;
      setStatusDiskLoading(true);
      try {
        const snapshot = await resourceSnapshot();
        if (request !== statusDiskRequestRef.current) return;
        setStatusDisks(toStatusDisks(snapshot.disks));
      } catch {
        if (request !== statusDiskRequestRef.current) return;
        if (notifyFailure) {
          showNotice("error", t("workbench.statusDiskRefreshFailed"));
        }
      } finally {
        statusDiskLockRef.current = false;
        if (request === statusDiskRequestRef.current) setStatusDiskLoading(false);
      }
    },
    [showNotice, t],
  );

  useEffect(() => {
    let disposed = false;
    // 版本与磁盘都是可选富信息：预览/单测等非 Tauri 环境 invoke 会拒绝，
    // 这里按「取不到就不渲染」降级，属于展示层的可选数据而非业务结果。
    void getVersion()
      .then((version) => {
        if (!disposed) setAppVersion(version);
      })
      .catch(() => {});
    void reloadStatusDisks(false);
    return () => {
      disposed = true;
      // 卸载后让在途刷新失效，不再写入状态。
      statusDiskRequestRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时读一次；主动刷新走状态栏按钮
  }, []);

  // ── 启动门：设置 + 路由 hydration 完成前不渲染假页面 ────────────────
  const booted = settingsReady && routeHydrated && projectHydrated;
  const readySent = useRef(false);
  const bootTakeoverSent = useRef(false);

  useEffect(() => {
    if (bootTakeoverSent.current) return;
    // 失败由下方现有恢复卡接管；只有三门成功才声明工作台可用。
    if (settingsError || projectsError) {
      bootTakeoverSent.current = true;
      bootReady();
    } else if (booted) {
      bootTakeoverSent.current = true;
      bootStage("workspace-ready");
      bootReady();
    }
  }, [booted, settingsError, projectsError]);

  // ── 名称宽度实测与宽度吸附（2026-11-17）────────────────────────────
  // 名称放不下时整列收成图标轨：宽态下限改为实测的“名称所需宽度”，
  // 拖拽/键盘调整后低于该宽度一律吸附到图标轨，不留“半个名称”的中间态。
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!booted || !root) return;
    let disposed = false;
    const measure = () => {
      const fit = measureWorkbenchNavLabelFit(root);
      if (disposed || fit === null) return;
      setNavLabelFitWidth((previous) => (previous === fit ? previous : fit));
    };
    measure();
    // 系统字体/回退字体就绪后文字度量可能变一两个像素，再量一次。
    void document.fonts?.ready
      .then(() => {
        if (!disposed) measure();
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [booted, navLabelsKey]);

  // 旧配置可能停在“名称被遮住”的宽度（如 180）：量到名称所需宽度后一次性
  // 吸附到合法状态（图标轨或名称态）并落库，避免每次启动都重算同一处修正。
  useEffect(() => {
    if (!booted || navResizingRef.current || narrowWindow) return;
    const fit = navLabelFitWidth ?? WORKBENCH_NAV_LABELS_COMPACT_BELOW_WIDTH;
    const resolved = resolveWorkbenchNavWidth(navWidthRef.current, fit);
    if (resolved === navWidthRef.current) return;
    setNavWidth(resolved);
    void setWorkbenchNavWidth(resolved).catch((e) =>
      toastErrorRef.current("workbench.layoutSaveFailed", e),
    );
  }, [booted, narrowWindow, navLabelFitWidth, navWidth]);
  useEffect(() => {
    if (!booted || readySent.current) return;
    readySent.current = true;
    // 启动路径的窗口是**隐藏创建**的（避免先看到空白窗口）：这里确认首帧可渲染
    // 后让后端显示窗口并聚焦。手动打开/已可见时后端是 no-op，可安全重复调用。
    // 失败必须留痕：否则「窗口一直不显示」在诊断里没有任何线索。
    void workbenchUiReady().catch((error) => {
      logEvent({
        level: "WARN",
        module: "workbench",
        action: "ui-ready",
        event: "notify-failed",
        message: errorMessage(error),
      });
    });
  }, [booted]);

  // 启动门慢启动说明：只在仍未完成时计时，完成后立刻清零。
  const [bootSlow, setBootSlow] = useState(false);
  useEffect(() => {
    if (booted) {
      setBootSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setBootSlow(true), BOOT_SLOW_HINT_MS);
    return () => window.clearTimeout(timer);
  }, [booted]);

  // 空闲预加载（受限）：只预取一个「用户最可能进入」的默认页代码，且仅在启动门
  // 已完成、浏览器空闲时执行一次。预加载只下载代码，不挂载页面、不发业务请求；
  // 有其它加载在飞行时 runtime 会直接跳过（不与用户真正需要的页面抢资源）。
  useEffect(() => {
    if (!booted) return;
    let cancelled = false;
    const run = () => {
      if (!cancelled) preloadFeature("page:tasks", "idle");
    };
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(run, { timeout: 5000 });
      return () => {
        cancelled = true;
        cancelIdleCallback(handle);
      };
    }
    const timer = window.setTimeout(run, 4000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [booted]);

  if (!booted) {
    const failed = Boolean(settingsError || projectsError);
    const failureText = settingsError
      ? t("workbench.shellLoadFailed", { error: settingsError })
      : projectsError
        ? t("workbench.projectListFailed", { error: projectsError })
        : null;
    const retry = () => {
      if (settingsError) {
        void loadSettings().catch(() => {});
      }
      if (projectsError) {
        setProjectsLoading(true);
        void refreshProjects();
      }
    };
    const pendingGates = [
      settingsReady ? null : t("workbench.bootGateSettings"),
      routeHydrated ? null : t("workbench.bootGateRoute"),
      projectHydrated ? null : t("workbench.bootGateProjects"),
    ]
      .filter((gate): gate is string => Boolean(gate))
      .join(t("workbench.bootGateSeparator"));
    return (
      <div className="wb-boot" role={failed ? "alert" : "status"}>
        <div className="wb-boot-card">
          <p>{failureText ?? t("workbench.loading")}</p>
          {failed && (
            <div className="wb-boot-actions">
              <button type="button" className="btn sm" onClick={retry}>
                <RotateCcw size={12} aria-hidden="true" /> {t("common.retry")}
              </button>
              {projectsError && !settingsError && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    // 显式跳过：清掉错误让 hydration 以空列表完成——这是用户
                    // 知情后的选择，不是把失败静默当成功。
                    setProjectsError(null);
                    setProjectsLoading(false);
                  }}
                >
                  {t("workbench.skipProjectList")}
                </button>
              )}
            </div>
          )}
          {!failed && bootSlow && (
            <p className="wb-boot-hint">
              {t("workbench.bootSlow", { gates: pendingGates })}
            </p>
          )}
        </div>
      </div>
    );
  }

  const rootStyle = {
    "--wb-nav-width": `${effectiveNavWidth}px`,
    "--wb-detail-width": `${detailWidth}px`,
  } as CSSProperties;

  return (
    <TaskNavigationContext.Provider value={navigateTask}>
    <div
      ref={rootRef}
      className={`wb-root${compact ? " is-compact" : ""}`}
      style={rootStyle}
      data-nav-compact={navLabelsCompact ? "true" : undefined}
      data-workspace-immersive={effectiveImmersive ? "true" : undefined}
    >
      <AgentOperationWindowFeedback />
      <nav ref={navRef} className="wb-nav" aria-label={t("workbench.navAria")}>
        <div
          className="wb-nav-items"
          ref={navListRef}
          data-nav-drag-phase={navDrag.draggingId ? "active" : undefined}
        >
          <button
            type="button"
            className={`wb-nav-item${atHome ? " active" : ""}`}
            aria-current={atHome ? "page" : undefined}
            data-tip={navLabelsCompact ? t("workbench.home") : undefined}
            onClick={() => goRoute("home")}
          >
            <span className="wb-nav-icon">
              <HomeChartIcon size={18} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span className="wb-nav-label">{t("workbench.home")}</span>
          </button>
          {navDrag.dropLineTop !== null && (
            /* 独立插入指示器：只覆盖导航内容区（left/right 由内容区几何变量给出），
               top 是目标槽位顶部；层级低于浮起的预览，两者几何上不重叠。 */
            <div
              className="wb-nav-drop-indicator"
              style={{ top: navDrag.dropLineTop }}
              data-nav-drop-relation={navDrag.relation?.kind}
              data-nav-drop-anchor={navDrag.relation?.anchorId}
              aria-hidden="true"
            />
          )}
          {navSections.map((section, sectionIndex) => (
            <Fragment key={section.key}>
              {section.label && (
                <div
                  className={`wb-nav-group${navDrag.draggingId ? " is-dragging" : ""}`}
                  style={navGroupDragStyle(navSections, sectionIndex, navDrag)}
                  role="presentation"
                >
                  {section.label}
                </div>
              )}
              {section.items.map((entry) => {
                const active = !atHome && entry.tabs.includes(tab);
                const count = entry.badge ? counts[entry.badge] : 0;
                const label = navLabel(entry, t);
                // 图标轨里徽标不画：把计数并进名称 tooltip，避免收窄后丢信息。
                const navTip = navLabelsCompact
                  ? count > 0
                    ? t("nav.labelWithCount", { label, count })
                    : label
                  : undefined;
                const dragging = navDrag.draggingId === entry.id;
                const shift = navDrag.shifts.get(entry.id) ?? 0;
                const translate = dragging ? navDrag.offsetY : shift;
                const activateEntry = () => {
                  // 拖拽松手后的补发 click 不是「打开页面」的意图。
                  // 先消费一次性标记；新的真实 pointerdown 或键盘操作会提前清掉它。
                  if (navDragClickPendingRef.current) {
                    navDragClickPendingRef.current = false;
                    return;
                  }
                  if (Date.now() - navDragEndedAtRef.current < NAV_DRAG_CLICK_GUARD_MS) return;
                  openEntry(entry);
                };
                return (
                  <div
                    key={entry.id}
                    className={`wb-nav-item has-grip${active ? " active" : ""}${dragging ? " is-dragging" : ""}`}
                    data-nav-entry={entry.id}
                    data-nav-drag-surface
                    data-nav-drop-valid={dragging ? (navDrag.valid ? "true" : "false") : undefined}
                    data-tip={navTip}
                    style={translate !== 0 ? { transform: `translateY(${translate}px)` } : undefined}
                    onPointerEnter={(event) => {
                      // 只有真正落在页面按钮/行本体上才算「要打开」的意图；
                      // 划过 × 按钮不预加载（那是隐藏动作）。
                      const target = event.target as HTMLElement | null;
                      if (target?.closest("[data-nav-hide], .wb-nav-actions")) return;
                      preloadEntryCode(entry);
                    }}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      const target = event.target as HTMLElement | null;
                      // × / 行尾操作区是独立控件，不能成为拖拽起点。
                      if (target?.closest("[data-nav-hide], .wb-nav-actions")) return;
                      // 新手势开始：清掉上一次拖拽留下的一次性 click 守卫，
                      // 保证短按打开页面不会被历史拖拽时间窗误伤。
                      navDragClickPendingRef.current = false;
                      navDragEndedAtRef.current = 0;
                      navDrag.beginDrag(event, entry.id);
                    }}
                    onClick={(event) => {
                      const target = event.target as HTMLElement | null;
                      // 页面按钮自己处理点击；× / 操作区已 stopPropagation。
                      // 行首手柄、行内空白点击同样属于整行点击，统一打开页面。
                      if (target?.closest("[data-nav-page], [data-nav-hide], .wb-nav-actions")) return;
                      activateEntry();
                    }}
                  >
                    {/* 行是普通布局容器；页面切换与隐藏是独立按钮，拖拽由整行
                        pointerdown 统一承接。手柄只保留视觉提示，不再是独立控件。 */}
                    <span className="wb-nav-grip" data-nav-grip aria-hidden="true">
                      <GripVertical size={13} strokeWidth={2} />
                    </span>
                    <button
                      type="button"
                      className="wb-nav-page"
                      data-nav-page
                      aria-current={active ? "page" : undefined}
                      aria-label={count > 0 ? t("nav.labelWithCount", { label, count }) : label}
                      data-tip={navTip}
                      onFocus={() => preloadEntryCode(entry)}
                      onClick={(event) => {
                        event.stopPropagation();
                        activateEntry();
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          navDragClickPendingRef.current = false;
                          navDragEndedAtRef.current = 0;
                        }
                        onNavEntryKeyDown(event, entry.id);
                      }}
                    >
                      <span className="wb-nav-icon">
                        <entry.icon size={18} strokeWidth={1.75} aria-hidden="true" />
                      </span>
                      <span className="wb-nav-label">{label}</span>
                      {count > 0 && (
                        <em className={`wb-nav-badge${entry.badge === "pending" ? " is-subtle" : ""}`}>
                          {count > 99 ? "99+" : count}
                        </em>
                      )}
                    </button>
                    {/* 行尾操作区固定占位：只切换透明度，悬停时行宽度不会跳变。
                        × 的任何事件都不冒泡到行，既不起拖也不触发页面切换。 */}
                    <span
                      className="wb-nav-actions"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="wb-nav-hide"
                        data-nav-hide
                        data-tip-skip={navLabelsCompact ? undefined : "1"}
                        aria-label={t("nav.hideAria", { label })}
                        disabled={hidingId !== null || navDrag.draggingId !== null}
                        onPointerDown={(event) => {
                          // 阻止任何拖拽会话（包括行内指针事件）从 × 区域启动。
                          event.stopPropagation();
                        }}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          if (navDrag.draggingId) return;
                          requestHideEntry(entry);
                        }}
                      >
                        <CloseIcon size={15} strokeWidth={2} aria-hidden="true" />
                      </button>
                    </span>
                  </div>
                );
              })}
            </Fragment>
          ))}
        </div>

        {/* 键盘排序结果播报：只报最终位置，不在每一步都打断读屏。 */}
        <span className="sr-only" aria-live="polite" aria-atomic="true">
          {navAnnouncement}
        </span>

        <div className="wb-nav-foot">
          {hiddenEntries.length > 0 && (
            <DropdownMenu
              menuLabel={t("nav.hiddenMenu")}
              placement="right-end"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="wb-nav-item"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("workbench.moreAria")}
                  data-tip={navLabelsCompact ? t("workbench.more") : undefined}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <span className="wb-nav-icon">
                    <MoreHorizontal size={18} aria-hidden="true" />
                  </span>
                  <span className="wb-nav-label">{t("workbench.more")}</span>
                </button>
              )}
              items={[
                ...hiddenEntries.map((entry) => ({
                  key: entry.id,
                  label: navLabel(entry, t),
                  icon: <entry.icon size={14} strokeWidth={1.6} />,
                  radio: true,
                  checked: entry.tabs.includes(tab) && !atHome,
                  onSelect: () => {
                    openEntry(entry);
                  },
                })),
                {
                  key: "__customize-navigation",
                  label: t("nav.customize"),
                  icon: <Settings2 size={14} />,
                  onSelect: () => {
                    goRoute("settings");
                  },
                },
              ]}
            />
          )}
          {fixedEntries.map((entry) => {
            const active = !atHome && entry.tabs.includes(tab);
            const label = navLabel(entry, t);
            return (
              <button
                key={entry.id}
                type="button"
                className={`wb-nav-item${active ? " active" : ""}`}
                aria-current={active ? "page" : undefined}
                aria-label={label}
                data-tip={navLabelsCompact ? label : undefined}
                onClick={() => {
                  openEntry(entry);
                }}
              >
                <span className="wb-nav-icon">
                  <entry.icon size={18} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <span className="wb-nav-label">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <div
        className={`ui-resizer wb-resizer wb-resizer-nav${resizingPane === "nav" ? " is-dragging" : ""}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="调整导航栏宽度"
        aria-valuemin={WORKBENCH_NAV_WIDTH_MIN}
        aria-valuemax={WORKBENCH_NAV_WIDTH_MAX}
        aria-valuenow={Math.round(navWidth)}
        tabIndex={0}
        onPointerDown={(event) => beginResize("nav", event)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            nudgePane("nav", -16);
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            nudgePane("nav", 16);
          }
        }}
      />

      <div className="wb-main">
        {/* 顶栏同时是自绘标题栏：工作台窗口 decorations(false)，这里用 `deep`
            声明整条顶栏为拖动区；Tauri 的拖动脚本会跳过按钮/带 tabindex 的
            可交互元素，因此搜索、创建、项目选择与右端窗口按钮都不会丢点击。 */}
        <header
          ref={topbarRef}
          className="wb-topbar ui-drag-surface ui-drag-session"
          data-tauri-drag-region="deep"
        >
          <div className="wb-topbar-brand">
            {/* 品牌位显示 TaskDock 应用图标（与安装包/任务栏/通知同一素材），
                替代原来的通用 Layers 线性图标；图标本身已含透明圆角与留白，
                因此容器不再铺强调色底。 */}
            <span className="wb-brand-mark" aria-hidden="true">
              <img src={appMark} alt="" width={27} height={27} draggable={false} />
            </span>
            <span className="wb-brand-name">TaskDock</span>
          </div>
          {/* 路由标题只保留可访问名：页面自身已有 `WorkbenchPageHeader` 的大标题，
              顶栏再显示一次会形成「顶栏标题 / 页面标题 / 卡片标题」三层重复。
              视觉上顶栏只承担「品牌 + 工作空间 + 全局动作」三件事（对齐效果图）。 */}
          <h1 id="wb-page-heading" className="sr-only">
            {routeLabel}
          </h1>
          <div className="wb-topbar-context">
            <Select
              value={selectedId ?? ""}
              options={projectOptions}
              onChange={(value) => selectProject(value || null)}
              placeholder={t("workbench.noProject")}
              ariaLabel={t("workbench.projectsTitle")}
              size="sm"
              // 顶栏左侧的项目入口：菜单与触发器等宽（180px），不再额外加宽；
              // 左缘对齐，长项目名在内部省略，靠近右缘时由定位核心收敛。
              align="start"
            />
          </div>
          {/* 沉浸模式入口与全局功能召回（ADR-0013）：只要选中项目就出现，
              不限于 workspace 路由——否则用户在文件/任务页根本找不到开关。
              视觉状态按有效沉浸态；点击「进入」会同时把用户带到项目工作空间。 */}
          {selected !== null && (
            <div className="wb-topbar-mode" data-tauri-drag-region="false">
              {/* 模式开关固定在项目选择器右侧：沉浸态的「全部功能」排在它后面。
                  这样 Global / Immersive 切换时，模式按钮不会因为前置菜单出现/消失
                  而横向跳动；两种模式的按钮顺序也保持一致。 */}
              <button
                type="button"
                className={`wb-mode-btn${effectiveImmersive ? " is-on" : ""}`}
                aria-label={
                  effectiveImmersive
                    ? t("workbench.immersiveExit")
                    : t("workbench.immersiveEnter")
                }
                aria-pressed={effectiveImmersive}
                data-tip={
                  effectiveImmersive
                    ? t("workbench.immersiveExitHint")
                    : t("workbench.immersiveEnterHint")
                }
                disabled={presentationBusy}
                onClick={() => void togglePresentation()}
              >
                {effectiveImmersive ? (
                  <PanelLeftOpen size={15} aria-hidden="true" />
                ) : (
                  <PanelLeftClose size={15} aria-hidden="true" />
                )}
                <span className="wb-mode-btn-label">
                  {effectiveImmersive
                    ? t("workbench.immersiveExit")
                    : t("workbench.immersiveEnter")}
                </span>
              </button>
              {effectiveImmersive && (
                <DropdownMenu
                  menuLabel={t("workbench.globalFeaturesAria")}
                  placement="bottom-start"
                  trigger={({ ref, expanded, onClick, onKeyDown }) => (
                    <button
                      ref={ref}
                      type="button"
                      className="wb-global-features"
                      aria-haspopup="menu"
                      aria-expanded={expanded}
                      aria-label={t("workbench.globalFeaturesAria")}
                      onClick={onClick}
                      onKeyDown={onKeyDown}
                    >
                      <LayoutGrid size={14} aria-hidden="true" />
                      <span className="wb-global-features-label">
                        {t("workbench.globalFeatures")}
                      </span>
                    </button>
                  )}
                  items={globalFeatureItems}
                />
              )}
            </div>
          )}
          <div className="wb-topbar-actions">
            {/* 字段是下拉层的锚点容器：关闭态显示占位/快捷键（按钮），打开态
                由 GlobalSearchDialog 把输入行 portal 进来，本身变成可输入的搜索框——
                面板里不再有第二个输入框。 */}
            <div
              ref={searchAnchorRef}
              className={`wb-search-field${searchIsOpen ? " is-open" : ""}`}
              role="search"
              onMouseEnter={() => setSearchHovered(true)}
              onMouseLeave={() => setSearchHovered(false)}
              /* 字段边缘（1px 边框）本身不是交互元素：显式退出顶栏拖拽热区，
                 避免点边框时变成拖窗口。 */
              data-tauri-drag-region="false"
            >
              <div className="wb-search-inline" ref={setSearchInputHost} />
              <button
                ref={searchTriggerRef}
                type="button"
                className="wb-search-trigger"
                aria-label={t("workbench.search")}
                aria-haspopup="dialog"
                aria-expanded={searchIsOpen}
                data-tip={`${t("workbench.search")} (Ctrl+Shift+F)`}
                onClick={toggleSearch}
              >
                <Search size={13} aria-hidden="true" />
                <WorkbenchSearchPlaceholder
                  hint={
                    effectiveImmersive
                      ? t("workbench.searchPlaceholderProject")
                      : t("workbench.searchPlaceholder")
                  }
                  items={
                    effectiveImmersive
                      ? [
                          t("workbench.searchCarouselTasks"),
                          t("workbench.searchCarouselFiles"),
                          t("workbench.searchCarouselWorkspace"),
                          t("workbench.searchCarouselPlanning"),
                          t("workbench.searchCarouselCommandComplete"),
                          t("workbench.searchCarouselCommandWeek"),
                          t("workbench.searchCarouselCommandToday"),
                          t("workbench.searchCarouselCommandOverdue"),
                        ]
                      : [
                          t("workbench.searchCarouselTasks"),
                          t("workbench.searchCarouselProjects"),
                          t("workbench.searchCarouselClipboard"),
                          t("workbench.searchCarouselInbox"),
                          t("workbench.searchCarouselShelf"),
                          t("workbench.searchCarouselNotes"),
                          t("workbench.searchCarouselKnowledge"),
                          t("workbench.searchCarouselApps"),
                          t("workbench.searchCarouselAgents"),
                          t("workbench.searchCarouselWorkspace"),
                          t("workbench.searchCarouselPlanning"),
                          t("workbench.searchCarouselCommandComplete"),
                          t("workbench.searchCarouselCommandWeek"),
                          t("workbench.searchCarouselCommandToday"),
                          t("workbench.searchCarouselCommandOverdue"),
                        ]
                  }
                  hovered={searchHovered && !searchIsOpen}
                />
                <kbd className="wb-search-kbd">{t("workbench.searchHint")}</kbd>
              </button>
            </div>
            <DropdownMenu
              menuLabel={t("workbench.createAria")}
              /* 快速创建按钮位于顶栏中段（窄窗只留「+」图标），菜单按触发器水平居中，
                 不用右缘对齐：右对齐会让菜单整块挂到按钮左侧，看起来像错位。 */
              placement="bottom"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="wb-create-btn"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("workbench.createAria")}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{t("workbench.create")}</span>
                </button>
              )}
              /* 菜单只放「新建」类动作：跳转到模块页不是创建，入口应留在左侧导航。
                 快速记录与「收集与暂存」页同一个入口，打开的是独立捕获窗口。 */
              items={[
                {
                  key: "new-task",
                  label: t("workbench.createTask"),
                  icon: <ListTodo size={14} />,
                  onSelect: () => {
                    goRoute("tasks");
                    bumpQuickAdd();
                  },
                },
                {
                  key: "new-project",
                  label: t("workbench.createProject"),
                  icon: <Plus size={14} />,
                  onSelect: openCreateProject,
                },
                {
                  key: "quick-record",
                  label: t("workbench.quickRecord"),
                  icon: <PenLine size={14} />,
                  onSelect: () => { void openQuickRecord(); },
                },
                {
                  key: "collect",
                  label: t("workbench.openCollection"),
                  icon: <Inbox size={14} />,
                  onSelect: () => {
                    setCollectionSub("inbox");
                    goRoute("inbox");
                  },
                },
              ]}
            />
            <button
              type="button"
              className={`wb-icon-btn${trayOpen ? " is-on" : ""}`}
              aria-label={t("transfer.title")}
              aria-pressed={trayOpen}
              data-tip={t("transfer.openHint")}
              onClick={toggleTray}
            >
              <Inbox size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`wb-icon-btn${effectiveDetailOpen ? " is-on" : ""}`}
              aria-label={t("workbench.contextToggle")}
              aria-pressed={effectiveDetailOpen}
              data-tip={t("workbench.context")}
              onClick={toggleContext}
            >
              <PanelRight size={15} aria-hidden="true" />
            </button>
            {/* 收为胶囊（2026-12-15 用户反馈）：完整面板 → 胶囊 方向原先只有窗口
                控制簇里一枚和上面「右栏」同款的 13px 图标，没文字、看不出用途，
                在完整面板里等于没有入口。现在落在标题栏动作区末尾、与右侧图标按钮
                同一语言（透明方块 + 悬停底 + tooltip）；窗口控制簇回归纯窗口命令。 */}
            <WorkbenchCapsuleButton />
          </div>
          {/* 功能工具组：主题 / 外观 / 置顶。与窗口控制组之间用一条细分隔线
              分开，整组右端不再用负外边距抵消顶栏内边距——关闭按钮与窗口
              右边保留与顶栏一致的 14px 安全留白。 */}
          <div
            className="wb-titlebar-tools"
            role="group"
            aria-label={t("workbench.titlebarTools")}
            data-tauri-drag-region="false"
          >
            {/* 外观工具组：宽窗口内联显示；窄窗口（<900 DIP）由 CSS 档位整体
                换成右侧的「更多」菜单，功能与写入管道不变。 */}
            <div className="wb-toolbar-appearance">
              {/* 明暗主题：顶栏即标题栏，切主题不该只能绕到设置页（与主窗口
                  标题栏的「明暗」菜单同一语义，写库走同一设置管道）。 */}
              <WorkbenchThemeMenu />
              {/* 视觉主题（柔光玻璃 / 梦幻渐变）：与明暗正交，改的是
                  `visual_preset`；工作台圆角随预设变化由 windowFrame 重算。 */}
              <WorkbenchPresetMenu />
              <WorkbenchPinButton />
            </div>
            <WorkbenchToolbarMore />
          </div>
          <WorkbenchWindowControls
            closeState={closeState}
            closeMessage={quitOnClose ? (exitListenerError ?? closeMessage) : closeMessage}
            closeReady={quitOnClose ? exitListenerPhase === "ready" : closeGuardReady}
            onRetrySetup={quitOnClose ? retryExitListener : undefined}
            quitBusy={quitBusy}
            onRequestClose={() => {
              // quit_app 策略：关闭入口统一走 request_exit（正文保存握手 +
              // 管线排空后退出进程）。退出被取消时 app-exit-blocked 会复位
              // quitBusy 并解释原因；成功时窗口随进程销毁，无需本地状态收尾。
              if (quitOnClose) {
                setCloseMessage(null);
                setQuitBusy(true);
                logEvent({
                  level: "INFO",
                  module: "workbench",
                  action: "window-control",
                  event: "quit-app-requested",
                  window_id: "workspace",
                });
                void quitApp().catch((error) => {
                  setQuitBusy(false);
                  setCloseMessage(errorMessage(error));
                  showToastRef.current(`退出应用失败：${errorMessage(error)}`, {
                    kind: "error",
                  });
                });
                return;
              }
              const handle = closeGuardRef.current;
              if (!handle) {
                // 协调器尚未装好或安装失败：宁可不动，也不绕过正文保存守卫。
                // 按钮此时已按 closeReady 呈现「初始化中」/失败原因，不会静默。
                logEvent({
                  level: "WARN",
                  module: "workbench",
                  action: "window-control",
                  event: "close-guard-not-ready",
                  status: "cancelled",
                });
                return;
              }
              handle.requestClose();
            }}
          />
        </header>

        <div className="wb-workarea">
          <WorkbenchDetailHostProvider host={detailHost}>
          <main className="wb-content" aria-labelledby="wb-page-heading">
            <ProjectContextProvider value={projectContextValue}>
            <TabLeaveGuard />
            <WorkbenchPageActiveContext.Provider value={route === "home"}>
              <div className="wb-home-slot wb-route" hidden={route !== "home"}>
                <WorkbenchHome
                  projects={projects}
                  projectsLoading={projectsLoading}
                  onNavigate={(next) => {
                    openCreateProjectIfNeeded(next);
                  }}
                  onSelectProjectAndOpen={(id) => {
                    void selectProject(id).then((ok) => {
                      if (ok) goRoute("workspace");
                    });
                  }}
                  onCreateProject={openCreateProject}
                  onQuickAddTask={() => {
                    goRoute("tasks");
                    bumpQuickAdd();
                  }}
                />
              </div>
            </WorkbenchPageActiveContext.Provider>

            {/* 全部路由页面按需加载：窗口启动只加载导航元数据与外壳，
                页面代码在首次可见时才 import（见 docs/ON_DEMAND_LOADING.md）。 */}
            <RouteSlot<WorkspacePanelProps>
              label={t("nav.workspace")}
              id="workspace"
              feature="page:workspace"
              active={route === "workspace"}
            >
              {(Panel) => (
                <Panel
                  project={selected}
                  devProjects={devProjects}
                  onProjectsChanged={refreshProjects}
                  onSelectProject={(id) => selectProject(id)}
                  onRefreshDevProjects={refreshDevProjects}
                  onNavigateWorkbench={() => goRoute("workbench")}
                  onOpenDevWorkbench={requestDevWorkbench}
                  onCreateProject={openCreateProject}
                  onNotice={showNotice}
                  registerProjectLeaveGuard={registerWorkspaceLeaveGuard}
                  registerCloseModule={registerCloseModule}
                  moduleRequest={moduleRequest}
                  visualDocumentRequest={workspaceVisualTarget?.workspaceProjectId === selectedId
                    && workspaceVisualTarget.projectIntent === projectIntentSeq.current ? workspaceVisualTarget : null}
                  onVisualDocumentConsumed={(token) =>
                    setWorkspaceVisualTarget((current) =>
                      current?.token === token ? null : current,
                    )
                  }
                  immersiveMode={effectiveImmersive}
                  registerDetailSuppressed={registerDetailSuppressed}
                />
              )}
            </RouteSlot>

            <RouteSlot<FilesPanelProps>
              label={t("nav.files")}
              id="files"
              feature="page:files"
              active={route === "files"}
            >
              {(Panel) => <Panel project={selected} />}
            </RouteSlot>

            <RouteSlot label={t("nav.workbench")} id="workbench" feature="page:workbench" active={route === "workbench"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.tasks")} id="tasks" feature="page:tasks" active={route === "tasks"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.life")} id="life" feature="page:life" active={route === "life"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            {/* 安全保险箱：面板由并行任务开发，这里同样走统一按需加载入口，
                不允许新功能以静态 import 的方式绕过规范。 */}
            <RouteSlot label={t("nav.vault")} id="vault" feature="page:vault" active={route === "vault"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.agents")} id="agents" feature="page:agents" active={route === "agents"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.actions")} id="actions" feature="page:actions" active={route === "actions"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.clipboard")} id="clipboard" feature="page:clipboard" active={route === "clipboard"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot
              label={t("nav.collection")}
              id={tab === "shelf" ? "shelf" : "inbox"}
              feature="page:collection"
              active={route === "inbox" || route === "shelf"}
            >
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.apps")} id="apps" feature="page:apps" active={route === "apps"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            {/* 内嵌浏览器（ADR-0046）：真实网页由 Rust 子 WebView2 渲染，页面只提供外壳与编排。 */}
            <RouteSlot label={t("nav.browser")} id="browser" feature="page:browser" active={route === "browser"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot<WidgetsPanelProps>
              label={t("nav.widgets")}
              id="widgets"
              feature="page:widgets"
              active={route === "widgets"}
            >
              {(Panel) => <Panel sources={WIDGET_SOURCES} />}
            </RouteSlot>

            <RouteSlot label={t("nav.mobile")} id="mobile" feature="page:mobile" active={route === "mobile"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.workflows")} id="workflows" feature="page:workflows" active={route === "workflows"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.history")} id="history" feature="page:history" active={route === "history"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.roadmap")} id="roadmap" feature="page:roadmap" active={route === "roadmap"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.capability")} id="capability" feature="page:capability" active={route === "capability"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot
              label={t("nav.componentLibrary")}
              id="component-library"
              feature="page:component-library"
              active={route === "component-library"}
            >
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.help")} id="help" feature="page:help" active={route === "help"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.diagnostics")} id="diagnostics" feature="page:diagnostics" active={route === "diagnostics"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.resource")} id="resource" feature="page:resource" active={route === "resource"}>
              {(Panel) => <Panel />}
            </RouteSlot>

            <RouteSlot label={t("nav.settings")} id="settings" feature="page:settings" active={route === "settings"}>
              {(Panel) => <Panel />}
            </RouteSlot>
            </ProjectContextProvider>
          </main>

          {trayDockVisible && (
            <>
              <div
                className={`ui-resizer ui-resizer--edge-end wb-resizer wb-resizer-tray${resizingPane === "tray" ? " is-dragging" : ""}`}
                role="separator"
                aria-orientation="vertical"
                aria-label={t("transfer.resizeHandle")}
                aria-valuemin={240}
                aria-valuemax={900}
                aria-valuenow={Math.round(trayWidth)}
                tabIndex={0}
                onPointerDown={beginTrayResize}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    useTransferStore.getState().resizePanel(
                      Math.min(900, useTransferStore.getState().panel.width + 16),
                    );
                  } else if (event.key === "ArrowRight") {
                    event.preventDefault();
                    useTransferStore.getState().resizePanel(
                      Math.max(240, useTransferStore.getState().panel.width - 16),
                    );
                  }
                }}
              />
              <div className="wb-transfer-col" style={{ width: trayWidth }}>
                <TransferPanel
                  variant="dock"
                  onClose={() => useTransferStore.getState().closePanel()}
                />
              </div>
            </>
          )}

          {contextVisible && (
            <>
              <div
                className={`ui-resizer ui-resizer--edge-end wb-resizer wb-resizer-detail${resizingPane === "detail" ? " is-dragging" : ""}`}
                role="separator"
                aria-orientation="vertical"
                aria-label="调整上下文栏宽度"
                aria-valuemin={WORKBENCH_DETAIL_WIDTH_MIN}
                aria-valuemax={WORKBENCH_DETAIL_WIDTH_MAX}
                aria-valuenow={Math.round(detailWidth)}
                tabIndex={0}
                onPointerDown={(event) => beginResize("detail", event)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    nudgePane("detail", 16);
                  } else if (event.key === "ArrowRight") {
                    event.preventDefault();
                    nudgePane("detail", -16);
                  }
                }}
              />
              <WorkbenchContextPane
                project={selected}
                onOpenProject={() => goRoute("workspace")}
                onOpenProjectSettings={openProjectSettings}
                onOpenDevWorkbench={() => void openDevWorkbenchForProject(selected)}
                onOpenTask={() => goRoute("tasks")}
                onOpenActions={() => goRoute("actions")}
                onNotice={showNotice}
                detailSlot={<div className="wb-detail-slot" ref={setDetailHost} />}
              />
            </>
          )}
          </WorkbenchDetailHostProvider>
        </div>

        {/* 窄窗 / 未固定工作台统一抽屉形态：覆盖而非挤压主内容。 */}
        <TransferDrawer host="workbench" />

        <footer className="wb-statusbar" role="contentinfo">
          {agentSessionCount !== null && (
            <span className="wb-status-item">
              {t("workbench.statusAgentSessions", { count: agentSessionCount })}
            </span>
          )}
          {statusDisks.length > 0 && (
            <span className="wb-status-item wb-status-disk">
              <span className="wb-status-disk-text">
                {statusDisks
                  .map((disk) =>
                    disk.free === null
                      ? t("workbench.statusDiskUnavailable", { volume: disk.volume })
                      : t("workbench.statusDiskFree", { volume: disk.volume, free: disk.free }),
                  )
                  .join(" · ")}
              </span>
              {/* 主动刷新：复用 resource_snapshot，刷新期间禁用并旋转，失败保留上次读数。 */}
              <button
                type="button"
                className="wb-status-refresh"
                aria-label={t("workbench.statusDiskRefresh")}
                data-tip={t("workbench.statusDiskRefresh")}
                disabled={statusDiskLoading}
                onClick={() => void reloadStatusDisks(true)}
              >
                {statusDiskLoading ? <Spinner size={11} /> : <RefreshCw size={11} />}
              </button>
            </span>
          )}
          {/* 包信息：同版本号的不同构建靠这里的提交与构建时间区分（截图即取证）。 */}
          <WorkbenchBuildStatus onNotice={showNotice} fallbackVersion={appVersion} />
        </footer>
      </div>

      {/* 四边与四角缩放命中层：工作台 WebView2 内容铺满窗口，原生边框热区被内容区
          吞掉；圆角区域又裁掉了原生 4×4 角热区。四条 8px 边手柄 + 四个 12px 角手柄
          复用同一组件与跨端契约（见 styles-themes.css 与 Rust
          `window_cursor::GRIP_CSS` / `EDGE_GRIP_CSS`），不新增第二套手势实现。 */}
      <WindowResizeGrips />

      <GlobalSearchDialog
        anchorRef={searchAnchorRef}
        inputHost={searchInputHost}
        returnFocusRef={searchTriggerRef}
      />
      <MobilePairingDialog />
      <ProjectContextProvider value={projectContextValue}>
        <TaskContextDrawer />
      </ProjectContextProvider>
      <ClipboardDrawer />
      <OnboardingOverlay onNavigate={goRoute} />
      <Toast />
      <TooltipLayer />

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t("workbench.newProject")}
        size="md"
        ariaLabel={t("workbench.newProject")}
        footer={
          <>
            <button
              type="button"
              className="btn primary"
              disabled={createBusy}
              onClick={() => void submitCreateProject()}
            >
              {createBusy ? t("common.loading") : t("common.confirm")}
            </button>
            <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
              {t("common.cancel")}
            </button>
          </>
        }
      >
        <div className="wb-create-form">
          <div className="field-row wb-create-row">
            <label className="field wb-create-name">
              <span>项目名称</span>
              <input
                className="ws-input"
                value={createName}
                autoFocus
                disabled={createBusy}
                onChange={(event) => {
                  draftPrefill.current.name = false;
                  setCreateName(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submitCreateProject();
                }}
              />
            </label>
            {/* Select 触发器本身是 <button>，不是 labelable 元素：用 div + 文本保持视觉结构，
                可访问名由 Select 的 ariaLabel 提供，避免 label 内嵌交互控件。 */}
            <div className="field wb-create-kind">
              <span>项目类型</span>
              <Select
                value={createKind}
                options={KIND_OPTIONS}
                onChange={(value) => { if (!createDraft && !createSubmittingRef.current) setCreateKind(value); }}
                block
                ariaLabel="项目类型"
                disabled={Boolean(createDraft) || createBusy}
              />
            </div>
          </div>
          <div className="field">
            <span>项目目标（可空）</span>
            <input
              className="ws-input"
              value={createGoal}
              placeholder="一句话说明这个项目要达成什么"
              onChange={(event) => {
                draftPrefill.current.goal = false;
                setCreateGoal(event.target.value);
              }}
            />
          </div>
          {/* 三种目录模式互斥：不能用「路径不存在」推断「新建目录」。 */}
          <div className="field">
            <span>目录模式</span>
            <Select
              value={createDirMode}
              options={DIRECTORY_MODE_OPTIONS}
              onChange={(value) => setCreateDirMode(value as ProjectDirectoryMode)}
              block
              disabled={createBusy}
              ariaLabel="目录模式"
            />
          </div>
          <div className="field wb-create-root">
            <span>
              工作目录
              {createDirMode === "metadata_only" ? "（当前模式不需要）" : ""}
            </span>
            <div className="wb-create-path-picker">
              <input
                className="ws-input wb-create-path-input"
                aria-label="工作目录"
                value={createRoot}
                placeholder={
                  createDirMode === "create_new"
                    ? "输入要新建的目录（父目录必须存在）"
                    : "选择或输入已有目录"
                }
                spellCheck={false}
                disabled={createDirMode === "metadata_only" || createBusy}
                data-tip={createRoot || undefined}
                onChange={(event) => {
                  const next = event.target.value;
                  setCreateRoot(next);
                  // 从「仅元数据」开始输入路径时，用户意图明确变为「关联已有目录」；
                  // 「新建目录」必须由用户自己选，绝不自动推断。
                  if (next.trim() && createDirMode === "metadata_only") {
                    setCreateDirMode("attach_existing");
                  }
                }}
              />
              <button
                type="button"
                className="btn"
                disabled={createRootPicking || createBusy}
                onClick={() => void pickCreateRoot()}
              >
                <FolderOpen size={13} aria-hidden="true" />
                {createRootPicking ? "选择中…" : "选择目录"}
              </button>
              {createRoot && (
                <button
                  type="button"
                  className="btn"
                  disabled={createBusy}
                  aria-label="清除工作目录"
                  onClick={() => setCreateRoot("")}
                >
                  <CloseIcon size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
          <label className="field wb-create-template">
            <span className="wb-create-check">
              <input
                type="checkbox"
                checked={createApplyTemplate}
                disabled={createDraft !== null || createBusy}
                onChange={(event) => setCreateApplyTemplate(event.target.checked)}
              />
              按项目类型生成初始阶段与功能
            </span>
            <span className="wb-create-hint">
              {createDraft
                ? "已有草案：模板不会生效，提交时使用上面的草案（取消项不落库）。"
                : "模板只生成阶段/功能/能力的初始草案，全部随项目同事务落库；不勾选则只创建项目与空计划。"}
            </span>
          </label>
          <div className="field wb-create-idea">
            <span>从想法生成草案（可选）</span>
            <textarea
              className="ws-textarea"
              rows={3}
              value={createIdea}
              disabled={createBusy || Boolean(createDraft)}
              placeholder="例如：我要在六个月内完成一款 2D Roguelike 游戏的垂直切片。"
              aria-label="项目想法"
              aria-describedby={createDraft ? "wb-create-idea-locked" : undefined}
              onChange={(event) => { if (!createDraft) setCreateIdea(event.target.value); }}
            />
            {createDraft && <span className="wb-create-hint" id="wb-create-idea-locked">先清除草案，再修改原始想法。</span>}
            <div className="wb-create-draft-actions">
              <button
                type="button"
                className="btn"
                disabled={createBusy || Boolean(createDraft) || !createIdea.trim()}
                onClick={generateDraftFromIdea}
              >
                <Sparkles size={13} aria-hidden="true" />
                生成草案
              </button>
              {createDraft ? (
                <button type="button" className="btn" disabled={createBusy} onClick={clearCreateDraft}>
                  清除草案
                </button>
              ) : null}
              <span className="wb-create-hint">
                草案只生成阶段 / 功能 / 能力需求的初始值，确认前不写入数据库。
              </span>
            </div>
          </div>
          {createDraft ? (
            <div className="wb-create-draft" aria-label="创建草案预览">
              <div className="wb-create-draft-head">
                <strong>草案预览</strong>
                <span className="wb-create-hint">
                  {createDraft.phases.length} 阶段 ·{" "}
                  {createDraft.phases.reduce((sum, phase) => sum + phase.features.length, 0)} 功能 ·{" "}
                  {createDraft.capabilityRequirements.length} 能力需求 · 类型{" "}
                  {WORKSPACE_PROFILES[createDraft.kind]?.label ?? createDraft.kind}
                </span>
              </div>
              {createDraft.phases.map((phase) => (
                <div className="wb-create-draft-phase" key={phase.id}>
                  <strong>{phase.title}</strong>
                  {phase.features.length === 0 ? (
                    <span className="wb-create-hint">该阶段没有功能草案。</span>
                  ) : (
                    <ul className="wb-create-draft-list">
                      {phase.features.map((feature) => {
                        const key = `${phase.id}:${feature.id}`;
                        const excluded = draftExcludedFeatures.has(key);
                        return (
                          <li key={key}>
                            <label className="wb-create-check">
                              <input
                                type="checkbox"
                                checked={!excluded}
                                disabled={createBusy}
                                onChange={() => toggleDraftFeature(key)}
                              />
                              <span className={excluded ? "wb-create-draft-off" : undefined}>
                                {feature.title}
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ))}
              {createDraft.capabilityRequirements.length > 0 ? (
                <div className="wb-create-draft-phase">
                  <strong>能力需求</strong>
                  <ul className="wb-create-draft-list">
                    {createDraft.capabilityRequirements.map((requirement) => {
                      const excluded = draftExcludedCapabilities.has(requirement.key);
                      return (
                        <li key={requirement.key}>
                          <label className="wb-create-check">
                            <input
                              type="checkbox"
                              checked={!excluded}
                              disabled={createBusy}
                              onChange={() => toggleDraftCapability(requirement.key)}
                            />
                            <span className={excluded ? "wb-create-draft-off" : undefined}>
                              {requirement.name}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              <p className="wb-create-hint">
                本轮<b>不落库</b>：约束 {createDraft.constraints.length} 条、风险{" "}
                {createDraft.risks.length} 条、不确定项 {createDraft.uncertainties.length} 条、工作空间路径建议。
                它们只用于本次预览。
              </p>
            </div>
          ) : null}
          <label className="field">
            <span>备注</span>
            <textarea
              className="ws-textarea"
              value={createNote}
              onChange={(event) => setCreateNote(event.target.value)}
            />
          </label>
        </div>
      </Dialog>

      {/* R13: 工作目录离线确认：只有用户显式选择「仍然保存」才继续创建。
          按需挂载：Dialog 的 overlay/focus hooks 常驻会在 jsdom 下干扰其他守卫链测试。 */}
      {offlineRootConfirm !== null ? (
        <ConfirmDialog
          open
          title="工作目录不存在"
          detail="工作目录当前不存在，仍要保存吗？"
          confirmLabel="仍然保存"
          confirmFirst
          cancelLabel={t("common.cancel")}
          onConfirm={() => settleOfflineRoot(true)}
          onCancel={() => settleOfflineRoot(false)}
        />
      ) : null}
    </div>
    </TaskNavigationContext.Provider>
  );

  /** 首页快捷入口：项目页需要先有项目时不强制跳转，直接打开新建弹层。 */
  function openCreateProjectIfNeeded(next: WorkbenchRoute) {
    if (next === "workspace" && !selected && projects.length === 0) {
      setCreateOpen(true);
      return;
    }
    goRoute(next);
  }
}
