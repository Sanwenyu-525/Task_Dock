//! 应用中心（完整模式左侧导航「应用」，v0.10）。
//!
//! 职责：已保存应用/网址/目录的**浏览、搜索、筛选、启动与轻量管理**。
//! 三端共用同一份数据：本页、胶囊「应用」面板、设置「应用与快捷方式」都读写
//! `useNavigationStore` + 后端 navigation 命令，不建第二份数据库。
//!
//! 边界：
//! - 应用网格、文件快捷方式与网址分区共用页面；网址由 BrowserWorkspace 展示；
//!   Agent 会话归 Agent 模块，不在此重复建设。
//! - 启动/聚焦完全复用 `navNavigate` + 后端 Router，不新增扫描或窗口激活实现。

import "./apps-page.css";
//! - 「运行中」筛选来自后端 `nav_target_running_states` 的真实窗口/进程快照
//!   （打开页面或启动成功后按需查询一次，不轮询）；查询失败如实提示，不用
//!   `use_count` / `last_used_at` 推断运行态。
//! - 应用网格顺序与胶囊同源（lib/appGridOrder）：手动序为基，收藏/运行置顶只
//!   作为展示层叠加；拖动或 Alt+←/→ 调整顺序，启动不改写手动序。
//! - 添加复用 `AppPicker standalone` 子页面；编辑复用共享 `TargetEditForm` 页内表单；
//!   本页只做删除确认与刷新，不写第二套保存逻辑。

import {
  useCallback, useEffect, useMemo, useRef, useState,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { AlertTriangle, AppWindow, Code2, FolderOpen, Globe2, Info, LayoutGrid, MessageCircle, MoreHorizontal, Music, OctagonX, Pencil, Plus, Power, SquareX, Star, Tag, Trash2, EyeOff, Eye, X, type LucideIcon } from "lucide-react";
import Spinner from "../ui/Spinner";
import { useUiStore } from "../../store/useUiStore";
import { WorkbenchPageDetail, WorkbenchDetailFacts } from "../../workbench/pageDetail";
import { useNavigationStore, type RefreshOutcome } from "../../store/useNavigationStore";
import { errorMessage, normalizeError } from "../../lib/errors";
import {
  navCloseTargetWindows, navDeleteTarget, navKillTargetProcesses, navNavigate,
  navQuitTargetProcesses, navTargetRunningStates, navUpdateTarget,
  isTargetRunning, resultMessage, stateBadge, TARGET_TYPE_LABELS,
  type NavTarget,
} from "../../lib/navigation";
import { prioritizeFavoritesAndRunning, searchApps, sortTargetsForDisplay } from "../../lib/appSearch";
import {
  buildAppGrid, filterAppGrid, moveAppGridBy, moveAppGridId,
  readAppGridOrder, writeAppGridOrder,
  type AppGridEntry,
} from "../../lib/appGridOrder";
import { onAppGridOrderApplied, schedulePreferencesMirror } from "../../lib/userPreferences";
import { useFullViewVisible } from "../../hooks/useMainUiVisible";
import { clearTip, syncTruncatedTip } from "../../lib/nameTip";
import AppIcon from "../ui/AppIcon";
import { ConfirmDialog, DropdownMenu, EmptyState } from "../ui";
import type { DropdownMenuItem } from "../ui";
import AppPicker from "../navigation/AppPicker";
import TargetEditForm from "./TargetEditForm";
import AppsLauncherLayout, { type AppsLauncherArea, type AppsLauncherFilter as AppFilter } from "./AppsLauncherLayout";
import BrowserWorkspace from "./browser/BrowserWorkspace";
import { browserItems, browserViewCounts, type BrowserScope } from "./browser/browserModel";
import { hitRailDropTarget } from "./railDrop";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import "./apps-ui.css";

const FILTERS: ReadonlyArray<{ id: AppFilter; labelKey: MessageKey }> = [
  { id: "all", labelKey: "apps.filter.all" },
  { id: "favorite", labelKey: "apps.filter.favorite" },
  { id: "recent", labelKey: "apps.filter.recent" },
  { id: "running", labelKey: "apps.filter.running" },
];

/** 后端保存的原始分类 key → 本地化文案 key；未知分类原样显示，不吞数据。 */
const APP_CATEGORIES = new Map<string, { label: MessageKey; icon: LucideIcon }>([
  ["browser", { label: "apps.category.browser", icon: Globe2 }],
  ["im", { label: "apps.category.im", icon: MessageCircle }],
  ["music", { label: "apps.category.music", icon: Music }],
  ["dev", { label: "apps.category.dev", icon: Code2 }],
  ["file", { label: "apps.category.file", icon: FolderOpen }],
  ["uwp", { label: "apps.category.uwp", icon: AppWindow }],
  ["other", { label: "apps.category.other", icon: Tag }],
]);

/**
 * 后端分类 key → 本地化文案；未知分类原样显示，不吞数据。
 * 放在模块级是为了让渲染与写入（拖拽 / 菜单）共用同一份映射，
 * 不必把组件内的 `categoryLabel` 塞进 useCallback 依赖。
 */
function categoryLabelFor(tr: (key: MessageKey) => string, category: string): string {
  const value = category.trim();
  if (!value) return "";
  const info = APP_CATEGORIES.get(value);
  return info ? tr(info.label) : value;
}

/**
 * 只有名称真的被省略号截断时才给卡片挂 `data-tip`（值为应用名），
 * 未截断完全不挂：避免全局 tooltip 把 exe 路径浮层压在相邻卡片文字上。
 * 判定与写入走 `lib/nameTip`（胶囊应用网格共用同一规则），并必须在
 * mouseenter / focus 事件里同步写入，全局 tooltip 的冒泡监听才能读到。
 */
function syncTruncatedNameTip(el: HTMLButtonElement, name: string) {
  syncTruncatedTip(el, ".apps-tile-name", name);
}

function clearNameTip(el: HTMLButtonElement) {
  clearTip(el);
}

export default function AppsPanel() {
  const { t: tr } = useLocale();
  /**
   * 分类是后端保存的稳定英文 key（dev/browser/...），只用于筛选与排序；
   * 展示必须经本地化映射，否则中文界面会直接露出原始英文 key。
   */
  const categoryLabel = (category: string | null | undefined) => {
    const value = category?.trim();
    if (!value) return "";
    return categoryLabelFor(tr, value);
  };
  const showToast = useUiStore((s) => s.showToast);
  const requestAppConfig = useUiStore((s) => s.requestAppConfig);
  const setTab = useUiStore((s) => s.setTab);
  const appsAddRequest = useUiStore((s) => s.appsAddRequest);
  const clearAppsAddRequest = useUiStore((s) => s.clearAppsAddRequest);
  const {
    targets, targetsLoaded, targetsError, loadTargets, loadTaskLinks,
  } = useNavigationStore();

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AppFilter>("all");
  const [area, setArea] = useState<AppsLauncherArea>("all");
  const [websiteScope, setWebsiteScope] = useState<BrowserScope>("all");
  /** 组合场景：按真实 `category` 过滤；null = 不启用场景。 */
  const [sceneCategory, setSceneCategory] = useState<string | null>(null);
  /** 右栏详情只由显式「查看详情」触发，不让 hover/启动抢用户当前上下文。 */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [runningStates, setRunningStates] = useState<Record<string, string>>({});
  const [statesError, setStatesError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editor, setEditor] = useState<{ target: NavTarget } | null>(null);
  const editing = editor?.target;
  /** 页内编辑表单是否有未保存更改；切换目标/进入添加页前据此保护 */
  const [editorDirty, setEditorDirty] = useState(false);
  /** 有未保存更改时被拦下的离开意图，确认放弃后再执行 */
  const [pendingLeave, setPendingLeave] = useState<
    { kind: "edit"; target: NavTarget } | { kind: "add" } | { kind: "manage" } | null
  >(null);
  const [pendingDelete, setPendingDelete] = useState<NavTarget | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  /** 强制结束进程是破坏性动作：先经确认弹窗（对齐删除的纪律），再调后端。 */
  const [pendingKill, setPendingKill] = useState<NavTarget | null>(null);
  const [killBusy, setKillBusy] = useState(false);
  /** 请求退出（WM_QUIT）无破坏性，不需要确认；只防并发重复触发。 */
  const [quitBusy, setQuitBusy] = useState(false);
  /** 后端删除成功但列表刷新失败时，本地先隐藏该项，避免旧缓存把已删除目标显示回来。 */
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(new Set());
  const [launchingIds, setLaunchingIds] = useState<ReadonlySet<string>>(new Set());
  /** 正在优雅关闭窗口的目标：防重入；与 launchingIds 同一套并发纪律。 */
  const [closingIds, setClosingIds] = useState<ReadonlySet<string>>(new Set());
  /** 哪张卡片的「更多」菜单正展开：让整卡保持 hover 态，菜单关闭后恢复 */
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  /** 启动后的运行态补查定时器：慢启动应用窗口晚于启动返回出现，靠补查
      让徽标/关闭按钮跟上真实状态；定时器可取消、卸载即清，非常驻轮询。 */
  const stateRecheckTimers = useRef<ReturnType<typeof setTimeout>[]>([]);

  // ── 网格手动排序（与胶囊 AppsLite 同一 lib/appGridOrder 数据源）──
  /** 用户手动网格顺序；null = 使用自然顺序。 */
  const [savedOrder, setSavedOrder] = useState<string[] | null>(() => readAppGridOrder());
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; after: boolean } | null>(null);
  /** 拖动中悬停到的左栏分类 key：`is-drop-target` 高亮用，松手才写库。 */
  const [railCategory, setRailCategory] = useState<string | null>(null);
  const appDragRef = useRef<{
    id: string; pointerId: number; x: number; y: number;
    source: HTMLButtonElement; active: boolean;
  } | null>(null);
  /**
   * 拖放结束后浏览器可能补发一次 click。不能用「距上次 drop 的时间窗」判断：
   * 那会把拖完后立刻点击的**其他**应用也一起吞掉。真实点击一定先有 pointerdown
   * （键盘激活则是 keydown），补发的 click 两者都没有——用这个事实区分。
   */
  const suppressClickRef = useRef(false);

  /**
   * 完整面板被 DeferredView 保活（胶囊停靠期只是 CSS 隐藏 + inert）：
   * 在胶囊里排完序回到完整面板时必须重读手动序，否则显示旧顺序。
   * 以「完整面板可见性」翻转作为重读信号（回完整模式/重新激活各触发一次），
   * 不引入定时器或事件监听。
   */
  const fullViewVisible = useFullViewVisible();
  useEffect(() => {
    setSavedOrder(readAppGridOrder());
  }, [fullViewVisible]);

  // 备份恢复会替换 localStorage 中的网格顺序：已挂载的面板同步重读，
  // 不必重启应用。订阅在卸载时解除，不产生常驻监听。
  useEffect(
    () =>
      onAppGridOrderApplied(() => {
        setSavedOrder(readAppGridOrder());
      }),
    [],
  );

  useEffect(
    () => () => {
      for (const t of stateRecheckTimers.current) clearTimeout(t);
      stateRecheckTimers.current = [];
    },
    [],
  );

  const apps = useMemo(
    () => targets.filter(
      (t) => t.target_type === "application" && !t.hidden && !removedIds.has(t.id),
    ),
    [targets, removedIds],
  );
  const extras = useMemo(
    () => targets.filter(
      (t) =>
        !t.hidden &&
        !removedIds.has(t.id) &&
        (t.target_type === "directory" || t.target_type === "file"),
    ),
    [targets, removedIds],
  );
  /**
   * 分类来自已保存目标的真实 `category`，不是新造的运行场景，也不新增批量
   * 启动能力：点击只把网格筛选到该分类。2026-11-22 起分类进入左侧导航，
   * 「分类」与「视图（全部/收藏/最近/运行中）」是两个正交维度，不再在内容区
   * 顶部叠一张与网格争夺层级的场景卡。
   */
  const appCategories = useMemo(() => {
    const byCategory = new Map<string, number>();
    for (const app of apps) {
      const category = app.category?.trim();
      if (!category) continue;
      byCategory.set(category, (byCategory.get(category) ?? 0) + 1);
    }
    return [...byCategory.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))
      .map(([category, count]) => ({ category, count }));
  }, [apps]);
  const websiteCounts = useMemo(() => browserViewCounts(browserItems(targets)), [targets]);
  /** 共用视图包括应用、网址和文件快捷方式；运行中由应用快照决定。 */
  const filterCounts = useMemo<Record<AppFilter, number>>(
    () => ({
      all: apps.length + extras.length + websiteCounts.all,
      favorite: apps.filter((app) => app.favorite).length
        + extras.filter((shortcut) => shortcut.favorite).length + websiteCounts.favorite,
      recent: apps.filter((app) => !!app.last_used_at).length
        + extras.filter((shortcut) => !!shortcut.last_used_at).length + websiteCounts.recent,
      running: apps.filter((app) => isTargetRunning(runningStates, app.id)).length,
    }),
    [apps, extras, runningStates, websiteCounts],
  );
  const selectedApp = useMemo(
    () => apps.find((app) => app.id === selectedId) ?? null,
    [apps, selectedId],
  );
  // 目标集合变化才重新查询运行态（无定时器、无轮询）
  const appIdsKey = apps.map((a) => a.id).join(",");

  useEffect(() => {
    if (!targetsLoaded) void loadTargets(true);
  }, [targetsLoaded, loadTargets]);

  const fetchRunningStates = useCallback(async () => {
    const ids = useNavigationStore.getState().targets
      .filter((t) => t.target_type === "application" && !t.hidden)
      .map((t) => t.id);
    if (ids.length === 0) {
      setRunningStates({});
      setStatesError(null);
      return;
    }
    try {
      setRunningStates(await navTargetRunningStates(ids));
      setStatesError(null);
    } catch (e) {
      // 运行态失败不影响浏览与启动，但「运行中」筛选必须如实提示
      setStatesError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    if (!targetsLoaded) return;
    void fetchRunningStates();
  }, [targetsLoaded, appIdsKey, fetchRunningStates]);

  /**
   * 完整网格（手动序为基）：自然展示顺序（收藏 → 最近 → 名称）交给
   * `buildAppGrid` 套手动序。未知 id 容错由 buildAppGrid 保证——已删除/隐藏/
   * 被过滤的应用自动跳过，新增应用追加在顺序末尾；APP_ADD_KEY（胶囊加号）
   * 不在本页渲染，但保留在顺序数组里，跨面板移动顺序时加号位置不漂移。
   */
  const fullGrid = useMemo(
    () => buildAppGrid(sortTargetsForDisplay(apps), savedOrder),
    [apps, savedOrder],
  );
  /**
   * 置顶规则（与胶囊应用面板同一函数同一规则，2026-11-09 口径）：
   * 收藏最前，运行中其次，其余保持当前顺序（手动排序时即手动顺序）。
   * 只改展示顺序，不改后端数据与手动排序本身；「全部」筛选之外的手动序不参与
   * （收藏/最近/运行中各有自己的排序规则，与胶囊无对应视图）。
   */
  const displayGrid = useMemo(() => {
    if (filter !== "all") return fullGrid;
    const appEntries = fullGrid.filter(
      (entry): entry is Extract<AppGridEntry<NavTarget>, { type: "app" }> => entry.type === "app",
    );
    const hasPinned = appEntries.some(
      (entry) => Boolean(entry.app.favorite) || isTargetRunning(runningStates, entry.app.id),
    );
    // 没有收藏也没有运行中：保持完整网格原样（含手动顺序）
    if (!hasPinned) return fullGrid;
    const add = fullGrid.filter((entry) => entry.type === "add");
    return [
      ...prioritizeFavoritesAndRunning(
        appEntries,
        (entry) => Boolean(entry.app.favorite),
        (entry) => isTargetRunning(runningStates, entry.app.id),
      ),
      ...add,
    ];
  }, [fullGrid, filter, runningStates]);
  /** 手动排序提交基准：展示顺序 id（含胶囊加号占位），与胶囊 commitOrder 同源。 */
  const fullOrder = useMemo(() => displayGrid.map((entry) => entry.id), [displayGrid]);

  const visibleApps = useMemo(() => {
    // 与应用选择器共用搜索规则（中文连续子串 / 英文大小写 / 身份绑定别名），
    // 数据范围是「已配置集合」（apps），不是扫描到的全部应用。
    let list = apps;
    const searching = Boolean(query.trim());
    if (searching) {
      const byId = new Map(apps.map((t) => [t.id, t]));
      list = searchApps(
        apps.map((t) => ({
          key: t.id,
          displayName: t.display_name,
          category: t.category,
          exePath: t.exe_path,
          identity: t.app_key,
        })),
        query,
      )
        .map((s) => byId.get(s.key))
        .filter((t): t is NavTarget => !!t);
    }
    if (sceneCategory) {
      list = list.filter((t) => t.category?.trim() === sceneCategory);
    }
    if (filter === "favorite") {
      list = list.filter((t) => t.favorite);
      if (!searching) list = sortTargetsForDisplay(list, { favorite: false });
    } else if (filter === "recent") {
      list = list.filter((t) => !!t.last_used_at);
      if (!searching) list = sortTargetsForDisplay(list, { favorite: false });
    } else if (filter === "running") {
      list = list.filter((t) => isTargetRunning(runningStates, t.id));
    } else if (!searching) {
      // 「全部」视图：手动序为基 + 收藏/运行置顶叠加（displayGrid）。
      // 搜索与分类都必须体现在 matched 里再交给 filterAppGrid——只过滤局部
      // `list` 然后返回整张 displayGrid 会让分类筛选静默失效（本轮修复）。
      const matched = new Set(list.map((t) => t.id));
      return filterAppGrid(displayGrid, matched)
        .filter(
          (entry): entry is Extract<AppGridEntry<NavTarget>, { type: "app" }> =>
            entry.type === "app",
        )
        .map((entry) => entry.app);
    }
    return list;
  }, [apps, query, filter, runningStates, displayGrid, sceneCategory]);

  const visibleExtras = useMemo(() => {
    const byId = new Map(extras.map((t) => [t.id, t]));
    const matched = query.trim()
      ? searchApps(
          extras.map((t) => ({
            key: t.id,
            displayName: t.display_name,
            category: t.category,
            exePath: t.path,
            identity: t.app_key,
          })),
          query,
        )
          .map((s) => byId.get(s.key))
          .filter((t): t is NavTarget => !!t)
      : extras;
    // 关联了同一分类的文件快捷方式可随应用分类一起查看。
    const scoped = sceneCategory
      ? matched.filter((t) => t.category?.trim() === sceneCategory)
      : matched;
    // 文件快捷方式参与共用视图，入口状态不由最近打开记录推断。
    const viewScoped =
      filter === "favorite"
        ? scoped.filter((t) => t.favorite)
        : filter === "recent"
          ? scoped.filter((t) => !!t.last_used_at)
          : filter === "running"
            ? scoped.filter((t) => isTargetRunning(runningStates, t.id))
            : scoped;
    return query.trim() ? viewScoped : sortTargetsForDisplay(viewScoped, { recent: false });
  }, [extras, query, sceneCategory, filter, runningStates]);

  const markLaunching = (id: string, on: boolean) =>
    setLaunchingIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const markClosing = (id: string, on: boolean) =>
    setClosingIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  /** 启动成功后排两次有界补查（2.5s / 6s）：后端启动确认最多等 5s，慢启动
      应用（酷狗等）的窗口常在这之后才出现，只查一次会把「窗口已打开」卡在
      旧状态。单发定时器、次数有上限、卸载即清，不做常驻轮询。 */
  function scheduleStateRecheck() {
    for (const delay of [2500, 6000]) {
      const timer = setTimeout(() => {
        stateRecheckTimers.current = stateRecheckTimers.current.filter((x) => x !== timer);
        void fetchRunningStates();
      }, delay);
      stateRecheckTimers.current.push(timer);
    }
  }

  /** 写入已成功、界面刷新失败时：保留成功事实 + 刷新失败说明 + 只读重试。 */
  const notifyRefresh = useCallback((
    successMessage: string,
    outcome: RefreshOutcome,
    retry: () => Promise<RefreshOutcome>,
  ) => {
    if (outcome === "ok") {
      showToast(successMessage, { kind: "success" });
      return;
    }
    // stale / cancelled 都不是失败：结果由其他请求落地，或请求被主动取消。
    if (outcome === "stale" || outcome === "cancelled") return;
    showToast(tr("apps.refreshStale", { success: successMessage }), {
      kind: "warning",
      action: {
        label: tr("apps.retryRefresh"),
        run: () => void retry().then((next) => {
          if (next === "ok") showToast(tr("apps.refreshedAgain"), { kind: "success" });
          else if (next === "error") showToast(tr("apps.refreshStillFailed"), { kind: "error" });
        }),
      },
    });
  }, [showToast, tr]);

  /**
   * 拖到左栏分类 / 菜单「移动到分类」：两条入口共用一处写入。
   * category 传空串 = 清除分类（后端 `category = COALESCE(?6, category)`，
   * 只对 null 保留原值，空串会如实写空）。
   */
  const assignCategory = useCallback(async (id: string, category: string) => {
    const target = useNavigationStore.getState().targets.find((entry) => entry.id === id);
    const name = target?.display_name ?? "";
    const label = category ? categoryLabelFor(tr, category) : "";
    if (target && (target.category?.trim() ?? "") === category) {
      showToast(
        category
          ? tr("apps.category.assignSame", { name, category: label })
          : tr("apps.category.clearSame", { name }),
        { kind: "info" },
      );
      return;
    }
    try {
      await navUpdateTarget(id, { category });
    } catch (e) {
      showToast(tr("apps.category.assignFailed", { error: errorMessage(e) }), { kind: "error" });
      return;
    }
    // 分类已写入；刷新失败只影响计数与左侧导航，不能把归入结果说成失败。
    const outcome = await loadTargets(true);
    notifyRefresh(
      category
        ? tr("apps.category.assigned", { name, category: label })
        : tr("apps.category.cleared", { name }),
      outcome,
      () => loadTargets(true),
    );
  }, [loadTargets, notifyRefresh, showToast, tr]);

  /** 启动或聚焦：复用后端 Router；只有后端确认成功才刷新「最近使用」。 */
  async function launch(t: NavTarget) {
    if (launchingIds.has(t.id)) return;
    markLaunching(t.id, true);
    try {
      const r = await navNavigate(t.id);
      showToast(resultMessage(r, t.display_name), { kind: r.success ? "success" : "error" });
      // 成功但 verification_level 可能只是 requested-unverified：提示文案由后端如实给出，
      // 前端不额外宣称「已聚焦」。
      if (r.success) {
        // 启动已成功；刷新失败只影响列表展示，不能把启动结果说成失败。
        const outcome = await loadTargets(true);
        await fetchRunningStates();
        // 窗口可能晚于启动返回出现：补查让徽标/关闭按钮跟上真实状态。
        scheduleStateRecheck();
        if (outcome === "error") {
          showToast(tr("apps.launchRefreshFailed"), {
            kind: "warning",
            action: { label: tr("apps.retryRefresh"), run: () => void loadTargets(true) },
          });
        }
      }
    } catch (e) {
      showToast(tr("apps.launchFailed", { name: t.display_name, error: errorMessage(e) }), {
        kind: "error",
      });
    } finally {
      markLaunching(t.id, false);
    }
  }

  /** 优雅关闭该应用的全部顶层窗口：后端按 exe 身份现查现关（WM_CLOSE），
      不结束进程；应用弹「是否保存」时窗口仍在，按结果如实提示。 */
  async function closeWindows(t: NavTarget) {
    if (closingIds.has(t.id)) return;
    markClosing(t.id, true);
    try {
      const r = await navCloseTargetWindows(t.id);
      if (r.requested === 0) {
        showToast(tr("apps.windowCloseNone", { name: t.display_name }), { kind: "warning" });
      } else if (r.stillOpen.length > 0) {
        showToast(
          tr("apps.windowClosePartial", { name: t.display_name, count: r.stillOpen.length }),
          { kind: "warning" },
        );
      } else {
        showToast(tr("apps.windowClosed", { name: t.display_name, count: r.closed }), {
          kind: "success",
        });
      }
      await fetchRunningStates();
    } catch (e) {
      showToast(tr("apps.windowCloseFailed", { name: t.display_name, error: errorMessage(e) }), {
        kind: "error",
      });
    } finally {
      markClosing(t.id, false);
    }
  }

  /** 强制结束该应用的全部相关进程（TerminateProcess）：破坏性动作，
      只在确认弹窗后执行；托盘驻留类应用（关窗不退进程）从这里彻底退出。 */
  async function killProcess(t: NavTarget) {
    if (killBusy) return;
    setKillBusy(true);
    try {
      const r = await navKillTargetProcesses(t.id);
      if (r.matched === 0) {
        showToast(tr("apps.processKillNone", { name: t.display_name }), { kind: "warning" });
      } else if (r.failedPids.length > 0) {
        showToast(tr("apps.processKillPartial", { name: t.display_name, count: r.failedPids.length }), {
          kind: "warning",
        });
      } else {
        showToast(tr("apps.processKilled", { name: t.display_name, count: r.killed }), {
          kind: "success",
        });
      }
      await fetchRunningStates();
    } catch (e) {
      showToast(tr("apps.processKillFailed", { name: t.display_name, error: errorMessage(e) }), {
        kind: "error",
      });
    } finally {
      setKillBusy(false);
    }
  }

  /** 请求应用自行退出（向其线程投递 WM_QUIT，等价托盘「退出」）：应用走
      自己的保存/清理/移除托盘路径，无破坏性；不配合的（自定义消息循环）
      如实报未完全退出，引导改用结束进程。 */
  async function quitProcess(t: NavTarget) {
    if (quitBusy) return;
    setQuitBusy(true);
    try {
      const r = await navQuitTargetProcesses(t.id);
      if (r.processTotal === 0) {
        showToast(tr("apps.quitNone", { name: t.display_name }), { kind: "warning" });
      } else if (r.processExited < r.processTotal) {
        showToast(
          tr("apps.quitPartial", {
            name: t.display_name,
            done: r.processExited,
            total: r.processTotal,
          }),
          { kind: "warning" },
        );
      } else {
        showToast(tr("apps.quitDone", { name: t.display_name }), { kind: "success" });
      }
      await fetchRunningStates();
    } catch (e) {
      showToast(tr("apps.quitFailed", { name: t.display_name, error: errorMessage(e) }), {
        kind: "error",
      });
    } finally {
      setQuitBusy(false);
    }
  }

  async function toggleFavorite(t: NavTarget) {
    try {
      await navUpdateTarget(t.id, { favorite: !t.favorite });
    } catch (e) {
      showToast(tr("apps.favoriteFailed", { error: errorMessage(e) }), { kind: "error" });
      return;
    }
    // 收藏已写入；刷新失败单独说明。
    const outcome = await loadTargets(true);
    notifyRefresh(t.favorite ? tr("apps.unfavorited") : tr("apps.favorited"), outcome, () => loadTargets(true));
  }

  async function toggleHidden(t: NavTarget) {
    try {
      await navUpdateTarget(t.id, { hidden: !t.hidden });
    } catch (e) {
      showToast(tr("apps.hideFailed", { error: errorMessage(e) }), { kind: "error" });
      return;
    }
    const outcome = await loadTargets(true);
    await fetchRunningStates();
    notifyRefresh(t.hidden ? tr("apps.unhidden") : tr("apps.hidden"), outcome, () => loadTargets(true));
  }

  async function refreshAll(showSuccess: boolean) {
    // 用本次调用的返回值判定结果，不读旧 store 状态推断成功。
    const outcome = await loadTargets(true);
    await fetchRunningStates();
    if (outcome === "error") {
      const reason = useNavigationStore.getState().targetsError ?? tr("apps.readFailed");
      showToast(tr("apps.refreshFailed", { reason }), {
        kind: "error",
        action: { label: tr("common.retry"), run: () => void refreshAll(showSuccess) },
      });
      return;
    }
    if (outcome === "stale") return;
    if (showSuccess) showToast(tr("apps.refreshed"), { kind: "success" });
  }

  function closeEditor() {
    setEditor(null);
    setEditorDirty(false);
  }

  function markTargetRemoved(id: string) {
    setRemovedIds((current) => new Set(current).add(id));
    setEditor((current) => current?.target.id === id ? null : current);
  }

  /** 页内编辑：切换目标不丢改动；有未保存更改时先确认。 */
  function requestEdit(t: NavTarget) {
    if (editing?.id === t.id) return;
    if (editing && editorDirty) {
      setPendingLeave({ kind: "edit", target: t });
      return;
    }
    setEditor({ target: t });
    setEditorDirty(false);
  }

  function requestAdd() {
    if (editing && editorDirty) {
      setPendingLeave({ kind: "add" });
      return;
    }
    closeEditor();
    setAddOpen(true);
  }

  // 胶囊「+」的一次性意图：本组件挂载/收到新 token 时才消费并清除。
  // 未挂载时意图保留在 store（异步展开窗口不丢），消费后清除（取消/返回不再自动重开）。
  useEffect(() => {
    if (!appsAddRequest) return;
    clearAppsAddRequest();
    requestAdd();
  }, [appsAddRequest, clearAppsAddRequest, requestAdd]);

  function requestManage() {
    if (editing && editorDirty) {
      setPendingLeave({ kind: "manage" });
      return;
    }
    // 复用设置页的一次性配置意图；消费后清除，不反复自动弹出
    requestAppConfig("manage");
    setTab("settings");
  }

  function applyPendingLeave() {
    const intent = pendingLeave;
    setPendingLeave(null);
    if (!intent) return;
    if (intent.kind === "edit") {
      setEditor({ target: intent.target });
      setEditorDirty(false);
      return;
    }
    closeEditor();
    if (intent.kind === "add") {
      setAddOpen(true);
    } else {
      requestAppConfig("manage");
      setTab("settings");
    }
  }

  /** 次要操作统一走菜单，避免每个网格堆一排按钮。 */
  function menuItems(t: NavTarget): DropdownMenuItem[] {
    const currentCategory = t.category?.trim() ?? "";
    /**
     * 拖拽是改分类的主路径，但它是纯指针手势：菜单里必须有一条等价入口，
     * 键盘用户和辅助技术才能做同一件事（与网址卡片「移动到「分区」」同口径：
     * 平铺 + 当前项 disabled，不做子菜单，避免两处交互样式分叉）。
     * 分类只列左栏已有的分类 —— 这里不造新分类，避免和扫描来源的 key 冲突。
     */
    const categoryMenu: DropdownMenuItem[] =
      appCategories.length > 0
        ? [
            { key: "category-sep", separator: true },
            ...appCategories.map(({ category }) => ({
              key: `category-${category}`,
              label: `移动到分类「${categoryLabel(category)}」`,
              icon: <Tag size={12} aria-hidden="true" />,
              disabled: category === currentCategory,
              onSelect: () => void assignCategory(t.id, category),
            })),
            ...(currentCategory
              ? [
                  {
                    key: "category-remove",
                    label: "清除分类",
                    icon: <X size={12} aria-hidden="true" />,
                    onSelect: () => void assignCategory(t.id, ""),
                  },
                ]
              : []),
          ]
        : [];
    return [
      ...(t.target_type === "application"
        ? [
            {
              key: "detail",
              label: "查看详情",
              icon: <Info size={12} aria-hidden="true" />,
              onSelect: () => setSelectedId(t.id),
            },
          ]
        : []),
      {
        key: "edit",
        label: "编辑配置",
        icon: <Pencil size={12} aria-hidden="true" />,
        onSelect: () => requestEdit(t),
      },
      ...categoryMenu,
      // 关闭窗口是高频动作，已上卡片操作区（见 renderTile），菜单不再重复。
      // 退出应用 = WM_QUIT 优雅档（等价托盘退出）；结束进程 = 强杀（破坏性，
      // 仅运行中提供且需确认弹窗）。
      ...(isTargetRunning(runningStates, t.id)
        ? [
            {
              key: "quit-app",
              label: "退出应用（自行保存并退出）",
              icon: <Power size={12} aria-hidden="true" />,
              onSelect: () => void quitProcess(t),
            },
            {
              key: "kill-process",
              label: "结束进程（强制，未保存数据将丢失）",
              icon: <OctagonX size={12} aria-hidden="true" />,
              danger: true,
              onSelect: () => setPendingKill(t),
            },
          ]
        : []),
      {
        key: "hide",
        label: t.hidden ? "取消隐藏" : "隐藏（不在胶囊与选择器显示）",
        icon: t.hidden ? <Eye size={12} aria-hidden="true" /> : <EyeOff size={12} aria-hidden="true" />,
        onSelect: () => void toggleHidden(t),
      },
      {
        key: "delete",
        label: "从快捷列表删除",
        icon: <Trash2 size={12} aria-hidden="true" />,
        danger: true,
        onSelect: () => setPendingDelete(t),
      },
    ];
  }

  // 排序偏好与胶囊共享；本页用指针手势，避开 Windows WebView2 的原生 OLE 拖入。
  /** 能拖的判定：只要应用磁贴可见就能拖（拖到左栏分类随时可用）。 */
  const canDragApp = area !== "websites" && !addOpen && fullViewVisible;
  /** 能重排的判定：只在「全部」视图、无搜索时开放同格换位（原语义不变）。 */
  const canManualSort = canDragApp && filter === "all" && !query.trim();
  const commitOrder = useCallback((next: string[]) => {
    if (next.length === 0 || next.every((id, index) => id === fullOrder[index])) return;
    writeAppGridOrder(next);
    setSavedOrder(next);
    schedulePreferencesMirror();
    showToast("顺序已保存", { kind: "success" });
  }, [fullOrder, showToast]);

  const beginAppDrag = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (!canDragApp || !event.isPrimary || event.button !== 0 || appDragRef.current) return;
    appDragRef.current = {
      id, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      source: event.currentTarget, active: false,
    };
  };

  const endAppDrag = useCallback(() => {
    if (appDragRef.current?.active) suppressClickRef.current = true;
    appDragRef.current = null;
    setDragId(null);
    setDropHint(null);
    setRailCategory(null);
  }, []);

  useEffect(() => {
    if (!canDragApp) { endAppDrag(); return; }
    /** 同格换位落点：只有「全部」视图里才判，其他视图拖动只服务左栏归类。 */
    const hitTile = (event: PointerEvent, drag: NonNullable<typeof appDragRef.current>) => {
      if (!canManualSort) return null;
      const grid = drag.source.closest(".apps-grid");
      const tile = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>(".apps-tile[data-grid-id]");
      const id = tile?.dataset.gridId;
      if (!grid || !tile || !id || id === drag.id || !grid.contains(tile)) return null;
      const bounds = tile.getBoundingClientRect();
      return { id, after: event.clientX > bounds.left + bounds.width / 2 };
    };
    /** 左栏分类落点：命中层已做类型隔离，这里拿到的只会是分类。 */
    const hitRail = (event: PointerEvent) =>
      hitRailDropTarget(event.clientX, event.clientY, "app-category");
    const move = (event: PointerEvent) => {
      const drag = appDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.source.isConnected) { endAppDrag(); return; }
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
        drag.source.setPointerCapture?.(event.pointerId);
        drag.active = true;
        setDragId(drag.id);
      }
      // 左栏优先：悬在分类上时不再显示网格插入线，避免两个落点同时亮。
      const rail = hitRail(event);
      setRailCategory(rail?.category ?? null);
      const target = rail ? null : hitTile(event, drag);
      setDropHint(previous => previous?.id === target?.id && previous?.after === target?.after ? previous : target);
    };
    const finish = (event: PointerEvent) => {
      const drag = appDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const rail = drag.active ? hitRail(event) : null;
      const target = drag.active && !rail ? hitTile(event, drag) : null;
      endAppDrag();
      if (rail) void assignCategory(drag.id, rail.category);
      else if (target) commitOrder(moveAppGridId(fullOrder, drag.id, target.id, target.after));
    };
    const cancel = (event: PointerEvent) => {
      if (appDragRef.current?.pointerId === event.pointerId) endAppDrag();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && appDragRef.current) endAppDrag();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("lostpointercapture", cancel);
    window.addEventListener("blur", endAppDrag);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("blur", endAppDrag);
      window.removeEventListener("keydown", escape);
    };
  }, [assignCategory, canDragApp, canManualSort, commitOrder, endAppDrag, fullOrder]);

  useEffect(() => () => { appDragRef.current = null; }, []);

  /**
   * 拖放结束只拦截补发的指针 click。键盘、辅助技术和 HTMLElement.click()
   * 的语义激活（detail=0）不依赖 pointerdown，不能被拖拽取消误吞。
   */
  const shouldIgnoreClick = (detail: number) => {
    if (detail === 0 || !suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  };

  const onOrderKeyDown = (event: ReactKeyboardEvent<HTMLElement>, id: string) => {
    if (!canManualSort || !event.altKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = moveAppGridBy(fullOrder, id, event.key === "ArrowLeft" ? -1 : 1);
    if (next.every((value, index) => value === fullOrder[index])) return;
    commitOrder(next);
  };

  const dropClass = (id: string) => {
    if (dropHint?.id !== id) return "";
    return dropHint.after ? "is-drop-after" : "is-drop-before";
  };

  function renderStar(t: NavTarget) {
    return (
      <button
        type="button"
        className={`icon-btn sm ${t.favorite ? "default-on" : ""}`}
        data-tip={t.favorite ? "取消收藏" : "收藏"}
        aria-label={t.favorite ? `取消收藏 ${t.display_name}` : `收藏 ${t.display_name}`}
        onClick={() => void toggleFavorite(t)}
      >
        <Star size={12} aria-hidden="true" fill={t.favorite ? "currentColor" : "none"} />
      </button>
    );
  }

  /** 卡片上的高频关闭入口：仅「窗口已打开」显示（与徽标同源），优雅关闭
      WM_CLOSE 不需要确认——应用自身的保存弹窗就是防线；强制结束进程仍收在
      ⋯ 菜单并要求确认（破坏性、低频）。 */
  function renderCloseWindow(t: NavTarget) {
    const closing = closingIds.has(t.id);
    return (
      <button
        type="button"
        className="icon-btn sm"
        data-tip="关闭窗口"
        aria-label={`关闭 ${t.display_name} 的窗口`}
        disabled={closing}
        onClick={() => void closeWindows(t)}
      >
        {closing ? (
          <Spinner size={12} aria-hidden="true" />
        ) : (
          <SquareX size={12} aria-hidden="true" />
        )}
      </button>
    );
  }

  /** 直接删除入口：与启动/收藏/菜单并列，不嵌套在任何按钮内。 */
  function renderDelete(t: NavTarget) {
    return (
      <button
        type="button"
        className="icon-btn sm apps-tile-del"
        aria-label={`从快捷列表删除 ${t.display_name}`}
        disabled={launchingIds.has(t.id)}
        onClick={(e) => {
          e.stopPropagation();
          setPendingDelete(t);
        }}
      >
        <X size={11} aria-hidden="true" />
      </button>
    );
  }

  function renderTile(t: NavTarget) {
    const running = runningStates[t.id];
    const badge = isTargetRunning(runningStates, t.id) ? stateBadge(running) : null;
    // 运行态未知（首帧 / 查询失败 / 后端未返回该 id）不冒充「未运行」。
    const stateLabel =
      badge?.label ??
      (running === "unavailable"
        ? tr("apps.unavailable")
        : running !== undefined
          ? tr("apps.notRunning")
          : null);
    const stateTone = badge?.tone ?? (running === "unavailable" ? "bad" : "muted");
    const busy = launchingIds.has(t.id);
    // 单行卡片：主区域（图标 + 名称/状态）是一个按钮，收藏/更多是并列的独立
    // 按钮（不是嵌套按钮），因此点收藏与菜单不会冒泡触发启动。
    // 卡片同时是排序项：拖动主按钮换位，落点提示挂在整个磁贴上。
    return (
      <div
        className={`apps-tile ${menuOpenId === t.id ? "is-menu-open" : ""} ${dragId === t.id ? "is-dragging" : ""} ${dropClass(t.id)}`}
        key={t.id}
        data-grid-id={t.id}
      >
        <button
          type="button"
          className="apps-tile-main"
          data-app-sortable={canManualSort && !busy ? "" : undefined}
          onClick={(event) => {
            // 拖放结束的补发指针 click 不启动应用（见 suppressClickRef 注释）。
            if (shouldIgnoreClick(event.detail)) return;
            void launch(t);
          }}
          disabled={busy}
          onPointerDown={(event) => beginAppDrag(event, t.id)}
          onKeyDown={(e) => onOrderKeyDown(e, t.id)}
          // 只在名称被截断时由 hover/focus 同步挂 data-tip；不再把 exe 路径塞进 tooltip
          data-tip={busy ? tr("apps.launching") : undefined}
          data-tip-locked={busy ? "1" : undefined}
          onMouseEnter={(e) => {
            if (!busy) syncTruncatedNameTip(e.currentTarget, t.display_name);
          }}
          onMouseLeave={(e) => {
            if (!busy) clearNameTip(e.currentTarget);
          }}
          onFocus={(e) => {
            if (!busy) syncTruncatedNameTip(e.currentTarget, t.display_name);
          }}
          onBlur={(e) => {
            if (!busy) clearNameTip(e.currentTarget);
          }}
          aria-label={tr("apps.launchAria", { name: t.display_name })}
        >
          <AppIcon
            targetId={t.id}
            name={t.display_name}
            size={32}
            plain
            enabled={t.target_type === "application"}
            className="apps-tile-avatar"
          />
          <span className="apps-tile-text">
            <span className="apps-tile-name">{t.display_name}</span>
            {t.shortcut_kind === "window" || stateLabel ? (
              <span className={`apps-tile-state is-${stateTone}`}>
                {/* 文字单独一层：状态点不参与省略号计算，长状态只截断文字。 */}
                <span className="apps-tile-state-text">
                  {t.shortcut_kind === "window"
                    ? `指定窗口${stateLabel ? ` · ${stateLabel}` : ""}`
                    : stateLabel}
                </span>
              </span>
            ) : null}
          </span>
          {busy && <Spinner size={13} aria-hidden="true" />}
        </button>
        <div className="apps-tile-actions">
          {renderStar(t)}
          {runningStates[t.id] === "has_window" && renderCloseWindow(t)}
          <DropdownMenu
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="icon-btn sm"
                aria-label={tr("apps.moreActions", { name: t.display_name })}
                aria-haspopup="menu"
                aria-expanded={expanded}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <MoreHorizontal size={13} aria-hidden="true" />
              </button>
            )}
            items={menuItems(t)}
            menuLabel={tr("apps.appMenu", { name: t.display_name })}
            placement="bottom-start"
            alignStartTo={(trigger) => trigger.closest<HTMLElement>(".apps-tile")}
            widthMode="exact-match"
            className="apps-tile-menu"
            flipToSide={false}
            onOpenChange={(open) =>
              setMenuOpenId((prev) => (open ? t.id : prev === t.id ? null : prev))
            }
          />
        </div>
        {/* 删除入口脱离收藏/更多所在的布局流：绝对定位在卡片右上角，
            名称截断点因此与没有删除按钮时一致，hit 区仅限按钮自身。 */}
        {renderDelete(t)}
      </div>
    );
  }

  function renderExtraRow(t: NavTarget) {
    const busy = launchingIds.has(t.id);
    return (
      <div className="apps-extra-row" key={t.id}>
        <button
          type="button"
          className="apps-extra-main"
          onClick={() => void launch(t)}
          disabled={busy}
          data-tip={busy ? tr("apps.launching") : undefined}
          data-tip-locked={busy ? "1" : undefined}
          onMouseEnter={(e) => {
            if (!busy) syncTruncatedNameTip(e.currentTarget, t.display_name);
          }}
          onMouseLeave={(e) => {
            if (!busy) clearNameTip(e.currentTarget);
          }}
          onFocus={(e) => {
            if (!busy) syncTruncatedNameTip(e.currentTarget, t.display_name);
          }}
          onBlur={(e) => {
            if (!busy) clearNameTip(e.currentTarget);
          }}
          aria-label={tr("apps.openAria", { name: t.display_name })}
        >
          <span className="apps-extra-icon" aria-hidden="true"><FolderOpen size={15} /></span>
          <span className="apps-tile-name">{t.display_name}</span>
          <span className="apps-extra-type">{TARGET_TYPE_LABELS[t.target_type]}</span>
          {busy && <Spinner size={12} aria-hidden="true" />}
        </button>
        {renderStar(t)}
        <DropdownMenu
          trigger={({ ref, expanded, onClick, onKeyDown }) => (
            <button
              ref={ref}
              type="button"
              className="icon-btn sm"
              aria-label={tr("apps.moreActions", { name: t.display_name })}
              aria-haspopup="menu"
              aria-expanded={expanded}
              onClick={onClick}
              onKeyDown={onKeyDown}
            >
              <MoreHorizontal size={13} aria-hidden="true" />
            </button>
          )}
          items={menuItems(t)}
          menuLabel={tr("apps.extraMenu", { name: t.display_name })}
          placement="bottom-end"
        />
        {renderDelete(t)}
      </div>
    );
  }

  const noAppsAtAll = apps.length === 0 && extras.length === 0;
  const browserScope = area === "websites" ? websiteScope : filter === "running" ? "all" : filter;
  const selectWebsiteScope = useCallback((scope: BrowserScope) => {
    setWebsiteScope(scope);
    setArea("websites");
  }, []);

  function selectSharedFilter(next: AppFilter) {
    setFilter(next);
    setSceneCategory(null);
    setArea(next === "running" ? "apps" : "all");
  }

  function selectAppCategory(category: string | null) {
    const nextCategory = sceneCategory === category ? null : category;
    if (area === "websites" || nextCategory === null) setFilter("all");
    setArea("apps");
    setSceneCategory(nextCategory);
  }

  // 添加应用改为内容区子页面：不覆盖主内容、不弹大 Modal；本组件保持挂载，
  // 返回时筛选/搜索状态不丢失。
  if (addOpen) {
    return <AppPicker standalone variant="page" onClose={() => setAddOpen(false)} />;
  }

  const appFilterLabel = tr(FILTERS.find((item) => item.id === filter)?.labelKey ?? "apps.filter.all");
  const targetsStatus = targetsError ? (
    <div className="wf-error-block" role="alert">
      <span><AlertTriangle size={13} aria-hidden="true" /> {tr("apps.loadFailed", { error: targetsError })}</span>
      <button type="button" className="btn sm" onClick={() => void refreshAll(false)}>
        {tr("common.retry")}
      </button>
    </div>
  ) : !targetsLoaded ? (
    <div className="wf-empty-steps" role="status">
      <Spinner size={13} aria-hidden="true" /> {tr("apps.loading")}
    </div>
  ) : null;
  const AppHeadingIcon = sceneCategory ? APP_CATEGORIES.get(sceneCategory)?.icon ?? Tag : LayoutGrid;
  const applicationContent = (
      <section className="apps-launcher-applications" aria-label={tr("apps.workspace.appsHeading")}>
        {/* 分类与视图都已收进左侧导航；内容区只保留「当前结果」一行上下文 + 网格，
            不再用一张场景卡与网格争夺首屏层级。 */}
        {targetsLoaded && !noAppsAtAll && (
          <div className="apps-result-head">
            <div className="apps-result-title">
              <AppHeadingIcon size={15} aria-hidden="true" />
              <h3>
                {area === "all" ? tr("apps.workspace.appsHeading") : query.trim()
                  ? `搜索「${query.trim()}」`
                  : (sceneCategory ? categoryLabel(sceneCategory) : appFilterLabel)}
              </h3>
              <span>
                {visibleApps.length} 个应用
                {sceneCategory ? tr("apps.result.categorySuffix", { category: categoryLabel(sceneCategory) }) : ""}
                {filter !== "all"
                  ? ` · ${appFilterLabel}`
                  : ""}
              </span>
            </div>
            {(sceneCategory || query.trim() || filter !== "all") &&
              (visibleApps.length > 0 || visibleExtras.length > 0) && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    setQuery("");
                    setFilter("all");
                    setSceneCategory(null);
                  }}
                >
                  清空筛选
                </button>
              )}
          </div>
        )}

        {statesError && filter !== "running" && targetsLoaded && (
          <div className="apps-states-warning" role="status">
            <AlertTriangle size={12} aria-hidden="true" />
            <span>{tr("apps.statesFailed", { error: statesError })}</span>
            <button type="button" className="link-btn" onClick={() => void fetchRunningStates()}>
              {tr("common.retry")}
            </button>
          </div>
        )}

        {editor && (
          <TargetEditForm
            key={editor.target.id}
            target={editor.target}
            onClose={closeEditor}
            onSaved={async () => {
              // Match the edit session, not the target ID: A can have been reopened.
              setEditor((current) => current === editor ? null : current);
              await refreshAll(false);
            }}
            onDirtyChange={setEditorDirty}
          />
        )}

        {statesError && filter === "running" && (
          <div className="wf-error-text" role="status">
            {tr("apps.statesFailed", { error: statesError })}
            <button type="button" className="link-btn" onClick={() => void fetchRunningStates()}>
              {tr("common.retry")}
            </button>
          </div>
        )}

        {targetsError === null && targetsLoaded && noAppsAtAll && (
          <EmptyState
            framed
            icon={<LayoutGrid size={22} aria-hidden="true" />}
            hint={tr("apps.empty")}
            action={
              <button type="button" className="btn primary" onClick={requestAdd}>
                <Plus size={13} aria-hidden="true" /> {tr("apps.add")}
              </button>
            }
          />
        )}

        {targetsLoaded && !noAppsAtAll && visibleApps.length === 0 && visibleExtras.length === 0 && (
          <EmptyState
            icon={<LayoutGrid size={20} aria-hidden="true" />}
            title="当前筛选下没有应用"
            hint={
              filter === "recent"
                ? tr("apps.emptyRecent")
                : filter === "running"
                  ? tr("apps.emptyRunning")
                  : filter === "favorite"
                    ? tr("apps.emptyFavorite")
                    : query.trim()
                      ? tr("apps.emptyQuery", { query: query.trim() })
                      : sceneCategory
                        ? tr("apps.emptyCategory", { category: categoryLabel(sceneCategory) })
                        : "调整左侧视图或分类后再试。"
            }
            action={
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                  setSceneCategory(null);
                }}
              >
                清空筛选
              </button>
            }
          />
        )}

        {targetsLoaded && !noAppsAtAll && (
          <div
            className="apps-grid"
            aria-label={tr("apps.gridAria")}
            // 真实按下 / 键盘激活会先经过捕获阶段，清掉拖放后的「补发 click」防护。
            onPointerDownCapture={() => {
              suppressClickRef.current = false;
            }}
            onKeyDownCapture={() => {
              suppressClickRef.current = false;
            }}
          >
            {visibleApps.map(renderTile)}
          </div>
        )}

        {visibleExtras.length > 0 && (
          <section className="apps-extras" aria-label={tr("apps.workspace.shortcuts")}>
            <div className="apps-extras-head">
              <h3 className="apps-section-title">{tr("apps.workspace.shortcuts")}</h3>
              <span className="apps-extras-count" aria-hidden="true">
                {visibleExtras.length}
              </span>
            </div>
            <div className="apps-extra-list">{visibleExtras.map(renderExtraRow)}</div>
          </section>
        )}
        {savedOrder && (
          <p className="apps-rail-note">
            {tr("apps.workspace.appOrderHint")}
          </p>
        )}
      </section>
  );

  const applicationDialogs = (
    <>
      {/* 选中应用的右栏详情：显式从「⋯ → 查看详情」进入；启动仍走真实 Router，
          路径/运行态/使用次数全部来自 NavTarget 与后端运行态查询。 */}
      {area !== "websites" && selectedApp && (
        <WorkbenchPageDetail
          title="应用详情"
          actions={
            <button
              type="button"
              className="icon-btn sm"
              aria-label="关闭应用详情"
              data-tip="关闭详情"
              onClick={() => setSelectedId(null)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          }
        >
          <div className="apps-rail-hero">
            <AppIcon
              targetId={selectedApp.id}
              name={selectedApp.display_name}
              size={44}
              plain
              enabled={selectedApp.target_type === "application"}
            />
            <div className="apps-rail-title">
              <strong>{selectedApp.display_name}</strong>
              <span>{selectedApp.category ? categoryLabel(selectedApp.category) : tr("apps.category.uncategorized")}</span>
            </div>
          </div>
          <WorkbenchDetailFacts
            rows={[
              {
                label: "运行状态",
                value: isTargetRunning(runningStates, selectedApp.id)
                  ? stateBadge(runningStates[selectedApp.id])?.label ?? "运行中"
                  : runningStates[selectedApp.id] === "unavailable"
                    ? "状态不可用"
                    : "未运行",
              },
              { label: "程序路径", value: selectedApp.exe_path || selectedApp.path || "未配置" },
              { label: "启动参数", value: selectedApp.launch_args || "无" },
              { label: "收藏", value: selectedApp.favorite ? "已收藏" : "未收藏" },
              { label: "使用次数", value: `${selectedApp.use_count} 次` },
              {
                label: "最近使用",
                value: selectedApp.last_used_at
                  ? selectedApp.last_used_at.replace("T", " ").slice(0, 16)
                  : "暂无记录",
              },
            ]}
          />
          <div className="apps-rail-actions">
            <button
              type="button"
              className="btn sm primary"
              disabled={launchingIds.has(selectedApp.id)}
              onClick={() => void launch(selectedApp)}
            >
              {launchingIds.has(selectedApp.id) ? (
                <Spinner size={12} aria-hidden="true" />
              ) : (
                <Power size={12} aria-hidden="true" />
              )}
              启动 / 切换
            </button>
            {runningStates[selectedApp.id] === "has_window" && (
              <button
                type="button"
                className="btn sm"
                disabled={closingIds.has(selectedApp.id)}
                onClick={() => void closeWindows(selectedApp)}
              >
                <SquareX size={12} aria-hidden="true" />
                关闭窗口
              </button>
            )}
          </div>
        </WorkbenchPageDetail>
      )}

      <ConfirmDialog
        open={!!pendingLeave}
        title="放弃未保存的更改？"
        detail={
          pendingLeave?.kind === "edit"
            ? `当前「${editing?.display_name ?? ""}」的修改尚未保存，切换目标后会丢失。`
            : "当前编辑的修改尚未保存，离开后会丢失。"
        }
        confirmLabel="放弃更改"
        danger
        onCancel={() => setPendingLeave(null)}
        onConfirm={applyPendingLeave}
      />

      <ConfirmDialog
        open={!!pendingDelete}
        title={`从快捷列表删除「${pendingDelete?.display_name ?? ""}」？`}
        detail={
          "只删除 task_dock 中的快捷目标，不会卸载应用或删除程序文件；该目标的所有任务关联会一并解除（任务本身不受影响）。删除后如需恢复，需要重新添加。" +
          (pendingDelete && editing?.id === pendingDelete.id && editorDirty
            ? " 若删除成功或目标已不存在，该目标未保存的编辑也会丢失。"
            : "")
        }
        confirmLabel="删除"
        danger
        busy={deleteBusy || (pendingDelete ? launchingIds.has(pendingDelete.id) : false)}
        onCancel={() => setPendingDelete(null)}
        onConfirm={async () => {
          if (!pendingDelete) return;
          const target = pendingDelete;
          setDeleteBusy(true);
          try {
            await navDeleteTarget(target.id);
          } catch (e) {
            const err = normalizeError(e, "nav_delete_target");
            if (err.code === "NOT_FOUND") {
              // 目标已被其他入口删除：等价于删除完成，刷新共享列表并如实提示。
              markTargetRemoved(target.id);
              setPendingDelete(null);
              const [tOutcome, lOutcome] = await Promise.all([loadTargets(true), loadTaskLinks()]);
              await fetchRunningStates();
              if (tOutcome === "ok" && lOutcome === "ok") setRemovedIds(new Set());
              showToast(
                tOutcome === "error" || lOutcome === "error"
                  ? "该快捷目标已不存在，但列表刷新失败"
                  : "该快捷目标已不存在，列表已刷新",
                { kind: "warning" },
              );
              setDeleteBusy(false);
              return;
            }
            // 删除失败必须保留应用项，不把配置从列表里误删。
            showToast(`删除失败：${err.reason || errorMessage(e)}`, { kind: "error" });
            setDeleteBusy(false);
            return;
          }
          // 删除已成功：先本地隐藏，刷新失败只标「部分成功」，不报成删除失败。
          markTargetRemoved(target.id);
          setPendingDelete(null);
          const [tOutcome, lOutcome] = await Promise.all([loadTargets(true), loadTaskLinks()]);
          await fetchRunningStates();
          if (tOutcome === "ok" && lOutcome === "ok") setRemovedIds(new Set());
          if (tOutcome === "error" || lOutcome === "error") {
            showToast("目标已删除，但关联列表刷新失败", {
              kind: "warning",
              action: {
                label: "重试刷新",
                run: () => void Promise.all([loadTargets(true), loadTaskLinks()]),
              },
            });
          } else if (tOutcome === "ok") {
            showToast("目标已删除", { kind: "success" });
          }
          setDeleteBusy(false);
        }}
      />

      <ConfirmDialog
        open={!!pendingKill}
        title={`强制结束「${pendingKill?.display_name ?? ""}」的进程？`}
        detail="将直接终止该应用及其子进程，不经过正常的退出流程；未保存的文档与数据会丢失。多数应用关闭窗口后仍在托盘驻留，只有确认不再需要它运行时才使用本操作。"
        confirmLabel="结束进程"
        danger
        busy={killBusy}
        onCancel={() => setPendingKill(null)}
        onConfirm={async () => {
          if (!pendingKill) return;
          const target = pendingKill;
          setPendingKill(null);
          await killProcess(target);
        }}
      />
    </>
  );

  const viewKey = area === "websites"
    ? `websites:${typeof browserScope === "string" ? browserScope : browserScope.groupId ?? "ungrouped"}`
    : `${area}:${filter}:${sceneCategory ?? ""}`;
  return (
    <BrowserWorkspace
      host={{
        scope: browserScope,
        query,
        active: area !== "apps",
        onScopeChange: selectWebsiteScope,
        render: (website) => (
          <>
            <AppsLauncherLayout
              area={area}
              viewKey={viewKey}
              filter={filter}
              viewCounts={filterCounts}
              query={query}
              onQueryChange={setQuery}
              onFilterChange={selectSharedFilter}
              appCount={apps.length}
              websiteCount={websiteCounts.all}
              categories={appCategories.map(({ category, count }) => ({
                id: category, label: categoryLabel(category), icon: APP_CATEGORIES.get(category)?.icon ?? Tag, count,
              }))}
              selectedCategory={sceneCategory}
              onSelectCategory={selectAppCategory}
              appDragActive={dragId !== null}
              appDropCategory={railCategory}
              websiteAllSelected={area === "websites" && browserScope === "all"}
              onSelectWebsites={() => selectWebsiteScope("all")}
              websiteGroups={website.groupNavigation}
              onRefresh={() => {
                void refreshAll(true);
                if (area !== "apps") website.refreshGroups();
              }}
              onAddApp={requestAdd}
              onManageApps={requestManage}
              onAddWebsite={website.openAdd}
              onManageWebsiteGroups={website.openGroupManager}
            >
              {targetsStatus}
              {area !== "websites" && applicationContent}
              {area !== "apps" && targetsLoaded && !targetsError && website.content}
            </AppsLauncherLayout>
            {applicationDialogs}
          </>
        ),
      }}
    />
  );
}
