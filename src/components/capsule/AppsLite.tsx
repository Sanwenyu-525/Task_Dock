//! 应用面板（胶囊内，对照 `docs/design-refs/v07/停靠效果图/04-apps.png`）。
//!
//! 复用既有 `nav_list_targets` 缓存与 `nav_navigate`（窗口识别 / 启动 / 聚焦
//! 全在后端），胶囊内不实现第二套启动逻辑。
//!
//! 真实性约束：
//! - 列表只来自用户**已配置**的快捷目标，不预置微信 / Chrome / VS Code；
//! - 应用图标走统一的 `AppIcon`（后端按需提取 Windows 真实图标）；
//!   网址走站点真实 favicon（`WebsiteFavicon`，与「网址」页、全局搜索同一条
//!   `nav_website_favicon` 抓取/缓存链路），文件夹/文件用语义图形 + 色相底衬；
//! - 搜索框做的是对已加载目标的本地过滤（真实可用），不是装饰；
//! - 启动失败如实提示后端返回的 `reason`，不显示「已启动」。

import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronDown, ChevronRight, Eye, FileText, FolderOpen, Globe2, LayoutGrid, Plus, Power, Settings2, SquareX, Star, X } from "lucide-react";
import Spinner from "../ui/Spinner";
import {
  avatarHue,
  isTargetRunning, resultMessage,
  type NavTarget,
} from "../../lib/navigation";
import { normalizeError } from "../../lib/errors";
import type { MessageKey, MessageParams } from "../../i18n";
import { prioritizeFavoritesAndRunning, sortTargetsForDisplay } from "../../lib/appSearch";
import { searchTargetList, targetDisplayLabels } from "../../lib/appsKernel";
import { useAppsKernel } from "../../hooks/useAppsKernel";
import { groupColorClass, groupIcon } from "../../grouping/visuals";
import type { GroupPresentation } from "../../lib/contracts/models/grouping";
import { useGroupCollapseState } from "../../grouping/useGroupCollapseState";
import {
  browserGroupCounts,
  browserItems,
  buildBrowserGroupSections,
} from "../apps/browser/browserModel";
import AppsGitGroupsManager from "./AppsLite.GroupsManager";
import AppsLiteSearchScan from "./AppsLite.SearchScan";
import {
  buildAppGrid,
  filterAppGrid,
  moveAppGridBy,
  moveAppGridId,
  readAppGridOrder,
  writeAppGridOrder,
  type AppGridEntry,
} from "../../lib/appGridOrder";
import { onAppGridOrderApplied, schedulePreferencesMirror } from "../../lib/userPreferences";
import { clearTip, syncTruncatedTip } from "../../lib/nameTip";
import AppIcon from "../ui/AppIcon";
import WebsiteFavicon from "../ui/WebsiteFavicon";
import { SearchField } from "../ui";
import { useLocale } from "../../hooks/useLocale";
import { useNavigationStore } from "../../store/useNavigationStore";
import { openAppsAdd, openAppsManager, withWorkbenchToast } from "./actions";
import { EmptyState, PanelHead } from "./PanelKit";

/** 启动异常 → 可读原因：按稳定错误码区分权限/缺失/超时，不展示堆栈或原始路径。 */
function launchFailureReason(
  raw: unknown,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  const err = normalizeError(raw, "nav_navigate");
  switch (err.code) {
    case "PERMISSION_DENIED":
      return t("capsule.apps.launchNoPermission");
    case "NOT_FOUND":
      return t("capsule.apps.launchNotFound");
    case "TIMEOUT":
      return t("capsule.apps.launchTimeout");
    case "SERVICE_UNAVAILABLE":
    case "SERVICE_OVERLOADED":
      return t("capsule.apps.launchUnavailable");
    default:
      return err.reason || err.message || t("capsule.apps.launchFailed");
  }
}

/** 折叠状态键：与完整「网址」页 UNGROUPED_KEY 相同，折叠状态共用 `browser` 命名空间。 */
const UNGROUPED_COLLAPSE_KEY = "ungrouped";

export default function AppsLite() {
  // 磁贴渲染里有局部 `t`（NavTarget）占位：翻译函数固定命名 `tr`，避免遮蔽。
  const { t: tr } = useLocale();
  const targets = useNavigationStore((s) => s.targets);
  const targetsLoaded = useNavigationStore((s) => s.targetsLoaded);
  const targetsError = useNavigationStore((s) => s.targetsError);
  const loadTargets = useNavigationStore((s) => s.loadTargets);
  // 网址分区：与完整应用中心「网址」页共用同一个导航 store 的 browserGroups
  const browserGroups = useNavigationStore((s) => s.browserGroups);
  const loadBrowserGroups = useNavigationStore((s) => s.loadBrowserGroups);
  /**
   * 网址分区折叠：与完整「网址」页同一个 useGroupCollapseState("browser", ...)
   * 命名空间——按稳定分区 id 持久化，完整页折叠后胶囊同样折叠，反之亦然；
   * 没有真实分区时不传 ids（null = 暂缓清理，避免把完整页的折叠偏好清掉）。
   */
  const groupCollapseIds = useMemo(
    () =>
      browserGroups.length > 0
        ? [...browserGroups.map((group) => group.id), UNGROUPED_COLLAPSE_KEY]
        : null,
    [browserGroups],
  );
  const groupCollapse = useGroupCollapseState("browser", groupCollapseIds);
  /** 分区管理视图（面板内联二级页）：打开时替换面板正文。 */
  const [manageGroups, setManageGroups] = useState(false);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * 共享动作内核（`hooks/useAppsKernel`，与完整应用中心同一份实现）：
   * 运行态查询 / 启动 / 关窗 / 退出 / 强杀 / 收藏 / 隐藏 / 删除全部走它，
   * 本组件只保留胶囊自己的文案、反馈渠道（底部 flash）与局部交互状态。
   */
  const {
    runningStates,
    launchingIds,
    closingIds,
    quittingId: quitId,
    killBusy,
    fetchRunningStates,
    launch: kernelLaunch,
    closeWindows: kernelCloseWindows,
    quitProcess: kernelQuitProcess,
    killProcess: kernelKillProcess,
    setFavorite: kernelSetFavorite,
    setHidden: kernelSetHidden,
    deleteTarget: kernelDeleteTarget,
  } = useAppsKernel();
  /** 退出应用不配合（WM_QUIT 被忽略）时的强制结束确认：破坏性动作必须先确认。 */
  const [pendingKill, setPendingKill] = useState<NavTarget | null>(null);
  /** 用户手动网格顺序（含加号伪 id）；null = 使用自然顺序。 */
  const [savedOrder, setSavedOrder] = useState<string[] | null>(() => readAppGridOrder());
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; after: boolean } | null>(null);
  const dragIdRef = useRef<string | null>(null);
  /**
   * 拖放结束后浏览器可能补发一次 click。不能用「距上次 drop 的时间窗」判断：
   * 那会把拖完后立刻点击的**其他**应用也一起吞掉。真实点击一定先有 pointerdown
   * （键盘激活则是 keydown），补发的 click 两者都没有——用这个事实区分。
   */
  const suppressClickRef = useRef(false);
  /** 待确认删除的目标：胶囊窗口被 Win32 区域裁成 340×440，不能复用完整面板的浮层删除框，
      改为面板内确认条（同一套确认语义与后端删除命令）。 */
  const [pendingDelete, setPendingDelete] = useState<NavTarget | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  /** 恢复显示（隐藏 → 可见）：逐个按钮忙碌态；只改 hidden，不动名称/收藏/启动参数。 */
  const [restoreBusyId, setRestoreBusyId] = useState<string | null>(null);
  /**
   * 一键收藏：乐观覆盖（id → 期望值），成功由权威刷新接管、失败回滚到旧值。
   * store 是共享只读消费（useNavigationStore），本地覆盖只影响展示排序与角标。
   */
  const [favOverride, setFavOverride] = useState<Record<string, boolean>>({});
  const [favBusyId, setFavBusyId] = useState<string | null>(null);
  /** 后端删除成功但刷新失败时，本地先隐藏该项，避免旧缓存把「已删除」显示回来。 */
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(new Set());
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(false);
  const hadPendingRef = useRef(false);
  const killCancelRef = useRef<HTMLButtonElement | null>(null);
  const killTriggerRef = useRef<HTMLButtonElement | null>(null);
  const restoreKillFocusRef = useRef(false);
  const hadKillRef = useRef(false);
  // 单条反馈只保留一个计时器：新反馈覆盖旧反馈时先取消旧计时器，
  // 自然结束后置空，避免连续启动/失败把已结束的 ID 一直累积。
  const noticeTimer = useRef<number | null>(null);

  // 按需加载（不轮询、不每次 render 请求）：未加载时补一次；
  // 已加载时复用共享 Store，跨入口的增删/隐藏/恢复都已在写入处刷新，
  // 重新打开胶囊不会重复请求。刷新失败保留旧数据并由重试按钮显式触发。
  // 失败不自动重发：避免 targetsError 变化触发循环请求。
  useEffect(() => {
    if (!targetsLoaded) void loadTargets();
  }, [targetsLoaded, loadTargets]);

  useEffect(() => {
    return () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
      noticeTimer.current = null;
    };
  }, []);

  // 备份恢复会替换 localStorage 中的网格顺序：已挂载的面板同步重读，
  // 不必重启应用。订阅在卸载时解除，不产生常驻监听。
  useEffect(
    () =>
      onAppGridOrderApplied(() => {
        setSavedOrder(readAppGridOrder());
      }),
    [],
  );

  // 确认条打开时焦点落在「取消」；取消关闭后还给触发删除的按钮。
  // 删除成功时触发按钮已随列表移除，不再抢焦点。
  useEffect(() => {
    if (pendingDelete) {
      hadPendingRef.current = true;
      cancelRef.current?.focus();
    } else if (hadPendingRef.current) {
      hadPendingRef.current = false;
      if (restoreFocusRef.current) {
        restoreFocusRef.current = false;
        deleteTriggerRef.current?.focus();
      }
    }
  }, [pendingDelete]);

  // 强制结束确认条同一套焦点规则：打开落在「取消」，取消后还给触发退出的按钮。
  useEffect(() => {
    if (pendingKill) {
      hadKillRef.current = true;
      killCancelRef.current?.focus();
    } else if (hadKillRef.current) {
      hadKillRef.current = false;
      if (restoreKillFocusRef.current) {
        restoreKillFocusRef.current = false;
        killTriggerRef.current?.focus();
      }
    }
  }, [pendingKill]);

  const flash = (msg: string) => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    setNotice(msg);
    noticeTimer.current = window.setTimeout(() => {
      setNotice((n) => (n === msg ? null : n));
      noticeTimer.current = null;
    }, 2600);
  };

  // 只展示普通应用快捷方式：网址/文件夹单独分区，Agent 会话不进入应用网格。
  const visible = useMemo(
    () => targets.filter(
      (t) => !t.hidden && t.target_type === "application" && !removedIds.has(t.id),
    ),
    [targets, removedIds],
  );

  const extras = useMemo(
    () =>
      targets.filter(
        (t) =>
          !t.hidden &&
          !removedIds.has(t.id) &&
          (t.target_type === "url" || t.target_type === "directory" || t.target_type === "file"),
      ),
    [targets, removedIds],
  );

  // 默认顺序沿用应用中心的规则：收藏优先 → 最近使用 → 名称。
  // `last_used_at` / `use_count` 仍来自后端真实计数，这里只做展示排序。
  // 收藏切换的乐观覆盖在此合成：排序、置顶规则与角标立即反映期望值。
  const ranked = useMemo(
    () => sortTargetsForDisplay(visible.map((t) => ({ ...t, favorite: favOverride[t.id] ?? t.favorite }))),
    [visible, favOverride],
  );

  const rankedExtras = useMemo(
    () =>
      sortTargetsForDisplay(
        extras.map((t) => ({ ...t, favorite: favOverride[t.id] ?? t.favorite })),
        { recent: false },
      ),
    [extras, favOverride],
  );

  // 与选择器/应用中心共用同一套搜索规则（中文连续子串、英文大小写、身份绑定别名），
  // 数据范围是「已配置集合」，不是扫描到的全部应用。应用与网址/文件夹都参与搜索，
  // 不再在展示层截断——完整列表由固定高度的内容区滚动承载。
  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return { apps: ranked, extras: rankedExtras };
    // 应用网格保持用户手动顺序（未手动排序时就是自然顺序），搜索只过滤不重排；
    // 网址/文件夹没有手动排序语义，仍按收藏 → 名称。
    return {
      apps: searchTargetList(ranked, q),
      extras: sortTargetsForDisplay(searchTargetList(rankedExtras, q), { recent: false }),
    };
  }, [ranked, rankedExtras, query]);

  const extraList = filtered.extras;

  /**
   * 同名网址的展示标签（共享内核纯函数，完整面板的网址卡片同一份）：
   * 例如两条都叫「Chatgpt」时显示为「Chatgpt · 首页」与「Chatgpt · /g/g-p-6af4…」，
   * 未冲突的条目保持原名。基于完整 extras 计算，搜索过滤不会让标签来回跳。
   */
  const auxLabels = useMemo(() => targetDisplayLabels(extras), [extras]);
  const extrasById = useMemo(() => new Map(extras.map((t) => [t.id, t])), [extras]);

  /**
   * 网址分区（与应用中心「网址」页同一份 browser_groups + browserModel 纯函数）：
   * 面板每次展开挂载都重读一次分区（一次轻量列表请求，不常驻轮询），这样在
   * 工作台新建 / 改名 / 移动分区后，重开胶囊即可看到最新分区。
   */
  const hasUrlTargets = useMemo(() => extras.some((t) => t.target_type === "url"), [extras]);
  useEffect(() => {
    if (hasUrlTargets) void loadBrowserGroups();
  }, [hasUrlTargets, loadBrowserGroups]);

  /** 全部可见网址的浏览器读模型（含同名消歧，与完整面板网址卡片同一份实现）。 */
  const allUrlItems = useMemo(() => browserItems(extras), [extras]);
  /** 当前搜索命中的网址目标（保持胶囊原有排序，用于无分区时的扁平网格）。 */
  const shownUrlTargets = useMemo(
    () => extraList.filter((t) => t.target_type === "url"),
    [extraList],
  );
  const shownUrlIds = useMemo(() => new Set(shownUrlTargets.map((t) => t.id)), [shownUrlTargets]);
  const shownUrlItems = useMemo(
    () => allUrlItems.filter((item) => shownUrlIds.has(item.id)),
    [allUrlItems, shownUrlIds],
  );
  /** 公共显示契约：真实计数从网址派生，不信任旧的 item_count。 */
  const urlGroupPresentations = useMemo<GroupPresentation[]>(() => {
    const counts = browserGroupCounts(allUrlItems, browserGroups);
    return browserGroups.map((group) => ({ ...group, item_count: counts.get(group.id) ?? 0 }));
  }, [allUrlItems, browserGroups]);
  /**
   * 有真实分区时按完整面板同一个 `buildBrowserGroupSections` 分组：分区按
   * sort_order 排列、未分组固定最后、分区内按手动位次再按名称。
   * 胶囊是启动器：空分区不占位、搜索命中 0 的分区不显示；没有任何分区时
   * 退回原来的扁平两列网格，不额外加「未分组」标题。
   */
  const urlSections = useMemo(
    () =>
      browserGroups.length === 0
        ? []
        : buildBrowserGroupSections(
            shownUrlItems,
            urlGroupPresentations,
            "",
            tr("browser.rail.ungrouped"),
          ).filter((section) => section.items.length > 0),
    [browserGroups.length, shownUrlItems, urlGroupPresentations, tr],
  );

  /**
   * 文件夹 / 文件按类型分区渲染；网址分区在它之前单独渲染（带网址分区子分组），
   * 两者合起来仍是「网址 → 文件夹 → 文件」的固定顺序，空分区不渲染。
   * 文件夹/文件仍用语义图形（Folder / FileText）配稳定色相浅底。
   */
  const auxGroups = useMemo(() => {
    const order: Array<{
      type: NavTarget["target_type"];
      titleKey: MessageKey;
      icon: typeof Globe2;
    }> = [
      { type: "directory", titleKey: "appMgmt.type.directory", icon: FolderOpen },
      { type: "file", titleKey: "appMgmt.type.file", icon: FileText },
    ];
    return order
      .map((def) => ({
        type: def.type,
        title: tr(def.titleKey),
        icon: def.icon,
        items: extraList.filter((t) => t.target_type === def.type),
      }))
      .filter((group) => group.items.length > 0);
    // tr 随语言切换变化：分区标题必须跟着重算
  }, [extraList, tr]);

  /** 完整网格（所有应用 + 加号），手动顺序在此生效。 */
  const fullGrid = useMemo(
    () => buildAppGrid(ranked, savedOrder),
    [ranked, savedOrder],
  );
  /**
   * 置顶规则（2026-11-09 用户反馈，与完整应用中心共用同一函数）：
   * 1）收藏应用**最前**：收藏是用户显式选择，不能被运行中分组挤到后面；
   * 2）运行中的应用（有窗口或仅后台进程）其次：点击后不再因「最近使用」冒泡沉底；
   * 3）其余保持原顺序（自然顺序或用户手动顺序），加号仍在末尾。
   * 组内沿用当前顺序（手动排序时即手动顺序）；只改展示顺序，不改后端数据与
   * 手动排序本身。
   */
  const displayGrid = useMemo(() => {
    const apps = fullGrid.filter(
      (entry): entry is Extract<AppGridEntry<NavTarget>, { type: "app" }> => entry.type === "app",
    );
    const hasPinned = apps.some(
      (entry) => Boolean(entry.app.favorite) || isTargetRunning(runningStates, entry.app.id),
    );
    // 没有收藏也没有运行中：保持完整网格原样（含手动顺序与加号位置）
    if (!hasPinned) return fullGrid;
    const add = fullGrid.filter((entry) => entry.type === "add");
    return [
      ...prioritizeFavoritesAndRunning(
        apps,
        (entry) => Boolean(entry.app.favorite),
        (entry) => isTargetRunning(runningStates, entry.app.id),
      ),
      ...add,
    ];
  }, [fullGrid, runningStates]);
  const fullOrder = useMemo(() => displayGrid.map((entry) => entry.id), [displayGrid]);
  /** 搜索命中的应用 id；null = 不过滤。 */
  const matchedIds = useMemo(
    () => (query.trim() ? new Set(filtered.apps.map((t) => t.id)) : null),
    [filtered.apps, query],
  );
  // 加号跟随它前面仍匹配的应用：前面的项被过滤掉时自然前移，不固定跳到末尾。
  const gridEntries = useMemo(
    () => filterAppGrid(displayGrid, matchedIds),
    [displayGrid, matchedIds],
  );

  // 面板展开期间每 10s 刷新一次运行态：托盘驻留应用在外部被频繁开关，
  // 只靠挂载时查一次会越放越陈旧（对不上系统托盘）。单一定时器、卸载即清
  // （面板收起即卸载），不产生重复轮询，也不在面板关闭后继续跑。
  // 首次查询与启动后的 2.5s / 6s 有界补查由共享内核统一负责（与完整面板同一份）。
  useEffect(() => {
    const timer = setInterval(() => {
      void fetchRunningStates();
    }, 10_000);
    return () => clearInterval(timer);
  }, [fetchRunningStates]);

  /** 启动或聚焦：动作/刷新走共享内核，这里只负责胶囊的底部反馈文案。 */
  const launch = async (t: NavTarget) => {
    const outcome = await kernelLaunch(t);
    if (outcome.status === "busy") return;
    if (outcome.status === "failed") {
      flash(
        tr("capsule.apps.launchFailedNamed", {
          name: t.display_name,
          reason: launchFailureReason(outcome.error, tr),
        }),
      );
      return;
    }
    // 与完整面板共用同一结果解释：请求启动 ≠ 已确认启动，请求聚焦 ≠ 已获得焦点，
    // 后端只报 requested-unverified 时如实显示「未核实」，不自行判成功。
    flash(resultMessage(outcome.result, t.display_name));
  };

  // 「没有配置」与「读取失败」必须分开：targetsError 存在时绝不把旧清单/空清单
  // 伪装成「尚未配置快捷应用」。读取失败且从未成功 → 错误空态（可重试）；
  // 失败但已有旧清单 → 旧清单保留 + 错误提示条。
  // 已隐藏目标仍在权威数据内（list 时 include_hidden=true），这里按原始 targets
  // 计数区分「从未配置 / 全部隐藏 / 仅 Agent 会话」，绝不自动取消隐藏。
  const hiddenRelevant = useMemo(
    () =>
      targets.filter(
        (t) =>
          t.hidden &&
          !removedIds.has(t.id) &&
          (t.target_type === "application" ||
            t.target_type === "url" ||
            t.target_type === "file" ||
            t.target_type === "directory"),
      ),
    [targets, removedIds],
  );
  const loadError = targetsError !== null;
  const isLoading = !targetsLoaded && !loadError;
  /** 隐藏项按类型拆分：文案必须说清隐藏的是应用还是网址/文件夹/文件，
      不能把「网址全隐藏」误报成「应用均处于隐藏状态」。 */
  const hiddenApps = useMemo(
    () => hiddenRelevant.filter((t) => t.target_type === "application"),
    [hiddenRelevant],
  );
  const hiddenAuxCount = hiddenRelevant.length - hiddenApps.length;
  const hiddenSummary =
    hiddenApps.length > 0 && hiddenAuxCount === 0
      ? tr("capsule.apps.hiddenApps")
      : hiddenApps.length === 0
        ? tr("capsule.apps.hiddenAux")
        : tr("capsule.apps.hiddenAll");
  const hasAgentOnly = useMemo(
    () =>
      targetsLoaded &&
      !loadError &&
      ranked.length === 0 &&
      extras.length === 0 &&
      hiddenRelevant.length === 0 &&
      targets.some((t) => !removedIds.has(t.id) && t.target_type === "agent_session"),
    [targetsLoaded, loadError, ranked.length, extras.length, hiddenRelevant.length, targets, removedIds],
  );
  const allHidden = targetsLoaded && !loadError && ranked.length === 0 && extras.length === 0 && hiddenRelevant.length > 0;
  const neverConfigured = targetsLoaded && !loadError && ranked.length === 0 && extras.length === 0 && hiddenRelevant.length === 0 && !hasAgentOnly;
  const loadFailedFresh = loadError && !targetsLoaded;
  const loadFailedStale = loadError && targetsLoaded;

  const requestDelete = (t: NavTarget, trigger: HTMLButtonElement) => {
    if (deleteBusy || launchingIds.has(t.id)) return;
    deleteTriggerRef.current = trigger;
    restoreFocusRef.current = false;
    // 删除与强制结束是两个破坏性确认，同一时刻只保留一个。
    setPendingKill(null);
    setPendingDelete(t);
  };

  const cancelDelete = () => {
    if (deleteBusy) return;
    restoreFocusRef.current = true;
    setPendingDelete(null);
  };

  const confirmDelete = async () => {
    if (!pendingDelete || deleteBusy) return;
    const target = pendingDelete;
    setDeleteBusy(true);
    const outcome = await kernelDeleteTarget(target);
    if (outcome.status === "failed") {
      // 删除失败必须保留应用项，不把配置从列表里误删。
      flash(
        tr("capsule.apps.deleteFailed", {
          error: outcome.error.reason || outcome.error.message || tr("capsule.apps.unknownError"),
        }),
      );
      setDeleteBusy(false);
      return;
    }
    if (outcome.status !== "ok") {
      setDeleteBusy(false);
      return;
    }
    // 删除已成功（或目标已被其他入口删除）：先本地隐藏，刷新失败也不回退成「删除失败」。
    setRemovedIds((prev) => new Set(prev).add(target.id));
    setPendingDelete(null);
    if (outcome.targetOutcome === "ok" && outcome.linksOutcome === "ok") setRemovedIds(new Set());
    const stale = outcome.targetOutcome === "error" || outcome.linksOutcome === "error";
    flash(
      outcome.effect === "missing"
        ? stale
          ? tr("capsule.apps.alreadyDeletedStale")
          : tr("capsule.apps.alreadyDeleted")
        : stale
          ? tr("capsule.apps.deletedStale")
          : tr("capsule.apps.deleted"),
    );
    setDeleteBusy(false);
  };

  /** 隐藏项恢复显示：只改 hidden，不触碰名称/收藏/启动参数；失败保留原隐藏态。 */
  const restoreHiddenItem = async (t: NavTarget) => {
    if (restoreBusyId) return;
    setRestoreBusyId(t.id);
    try {
      const outcome = await kernelSetHidden(t, false);
      if (outcome.status === "failed") {
        flash(
          tr("capsule.apps.restoreFailed", {
            error: outcome.error.reason || outcome.error.message || tr("capsule.apps.unknownError"),
          }),
        );
        return;
      }
      if (outcome.status !== "ok") return;
      flash(
        outcome.refresh === "error"
          ? tr("capsule.apps.restoredStale")
          : tr("capsule.apps.restored", { name: t.display_name }),
      );
    } finally {
      setRestoreBusyId(null);
    }
  };

  /**
   * 一键收藏/取消收藏（nav_update_target 的 favorite 字段，与完整面板同一命令）：
   * 乐观更新立即反映到排序与角标；写库成功后拉权威列表并撤掉本地覆盖；
   * 失败回滚到旧值并如实提示，不把失败说成已收藏。
   */
  const toggleFavorite = async (t: NavTarget) => {
    if (favBusyId) return;
    const next = !(favOverride[t.id] ?? t.favorite);
    setFavBusyId(t.id);
    setFavOverride((prev) => ({ ...prev, [t.id]: next }));
    // 撤掉乐观覆盖，回到共享 store 的真实值（成功由权威刷新接管，失败即回滚）。
    const clearOverride = () =>
      setFavOverride((prev) => {
        if (!(t.id in prev)) return prev;
        const nextMap = { ...prev };
        delete nextMap[t.id];
        return nextMap;
      });
    const outcome = await kernelSetFavorite(t, next);
    if (outcome.status === "failed") {
      clearOverride();
      flash(
        tr("capsule.apps.favoriteFailed", {
          name: t.display_name,
          error: outcome.error.reason || outcome.error.message || tr("common.unknown"),
        }),
      );
      setFavBusyId(null);
      return;
    }
    clearOverride();
    if (outcome.status === "ok") {
      flash(
        outcome.refresh === "error"
          ? tr("capsule.apps.favoriteSavedStale", { name: t.display_name })
          : next
            ? tr("capsule.apps.favorited", { name: t.display_name })
            : tr("capsule.apps.unfavorited", { name: t.display_name }),
      );
    }
    setFavBusyId(null);
  };

  /** 优雅关闭该应用的全部顶层窗口（WM_CLOSE）：与完整面板卡片按钮同一命令；
      应用弹「是否保存」时窗口仍在，按结果如实提示。托盘类应用把关闭实现为
      隐藏到托盘：后端按「句柄消失或转为不可见」判成功，这里补一句仍在后台运行，
      避免用户以为关闭没生效。 */
  const closeWindow = async (t: NavTarget) => {
    if (closingIds.has(t.id)) return;
    // 先给即时反馈：后端核实窗口消失最长要等 2s，这段时间不能像什么都没发生。
    flash(tr("capsule.apps.closingWindows", { name: t.display_name }));
    const outcome = await kernelCloseWindows(t);
    if (outcome.status === "busy") return;
    if (outcome.status === "failed") {
      flash(
        tr("capsule.apps.closeWindowsFailed", {
          name: t.display_name,
          error: outcome.error.reason || outcome.error.message || tr("capsule.apps.unknownError"),
        }),
      );
      return;
    }
    const r = outcome.report;
    if (r.requested === 0) {
      flash(tr("capsule.apps.noWindows", { name: t.display_name }));
    } else if (r.stillOpen.length > 0) {
      flash(
        tr("capsule.apps.windowsStillOpen", {
          name: t.display_name,
          count: r.stillOpen.length,
        }),
      );
    } else if (outcome.states[t.id] === "process_only") {
      flash(
        tr("capsule.apps.windowsClosedBackground", {
          name: t.display_name,
        }),
      );
    } else {
      flash(
        tr("capsule.apps.windowsClosed", {
          name: t.display_name,
          count: r.closed,
        }),
      );
    }
  };

  /** 请求应用自行退出（向其线程投递 WM_QUIT，等价托盘「退出」）：应用走自己的
      保存/清理/移除托盘路径。不配合的（部分托盘/Electron 应用忽略 WM_QUIT）
      如实报未完全退出，并直接给出「强制结束」确认入口——否则小面板里没有
      任何能把应用真正关掉的办法。 */
  const quitApp = async (t: NavTarget, trigger?: HTMLButtonElement) => {
    if (quitId !== null) return;
    flash(tr("capsule.apps.quitting", { name: t.display_name }));
    const outcome = await kernelQuitProcess(t);
    if (outcome.status === "busy") return;
    if (outcome.status === "failed") {
      flash(
        tr("capsule.apps.quitFailed", {
          name: t.display_name,
          error: outcome.error.reason || outcome.error.message || tr("capsule.apps.unknownError"),
        }),
      );
      return;
    }
    const r = outcome.report;
    if (r.processTotal === 0) {
      flash(tr("capsule.apps.noProcesses", { name: t.display_name }));
    } else if (r.processExited < r.processTotal) {
      flash(
        tr("capsule.apps.quitPartial", {
          name: t.display_name,
          exited: r.processExited,
          total: r.processTotal,
        }),
      );
      // 应用不响应 WM_QUIT：提供破坏性但可控的收尾手段，必须经确认条。
      killTriggerRef.current = trigger ?? null;
      restoreKillFocusRef.current = false;
      setPendingDelete(null);
      setPendingKill(t);
    } else {
      flash(tr("capsule.apps.quitDone", { name: t.display_name }));
    }
  };

  const cancelKill = () => {
    if (killBusy) return;
    restoreKillFocusRef.current = true;
    setPendingKill(null);
  };

  /** 强制结束进程（TerminateProcess）：破坏性动作，只在确认条确认后执行；
      结果如实区分「已结束 / 无权限或已退出 / 没有可结束的进程」。 */
  const confirmKill = async () => {
    if (!pendingKill || killBusy) return;
    const target = pendingKill;
    const outcome = await kernelKillProcess(target);
    if (outcome.status === "busy") return;
    if (outcome.status === "failed") {
      flash(
        tr("capsule.apps.killFailed", {
          name: target.display_name,
          error: outcome.error.reason || outcome.error.message || tr("capsule.apps.unknownError"),
        }),
      );
      setPendingKill(null);
      return;
    }
    const r = outcome.report;
    if (r.matched === 0) {
      flash(tr("capsule.apps.noKillable", { name: target.display_name }));
    } else if (r.killed < r.matched) {
      flash(
        tr("capsule.apps.killPartial", {
          name: target.display_name,
          killed: r.killed,
          matched: r.matched,
        }),
      );
    } else {
      flash(
        tr("capsule.apps.killDone", {
          name: target.display_name,
          count: r.killed,
        }),
      );
    }
    setPendingKill(null);
  };

  /** 运行中的应用（has_window 或仅后台进程）：驱动磁贴状态点与「运行中」快捷区。
      只认真实快照，unavailable（配置失效）不算运行中。 */
  const runningApps = useMemo(
    () => visible.filter((t) => isTargetRunning(runningStates, t.id)),
    [visible, runningStates],
  );

  // ── 网格排序（应用 + 加号共用）──────────────────────────────
  // 只用原生 HTML5 拖放与键盘移动，不引入拖拽库，也不把加号做成绝对定位浮层。
  const commitOrder = (next: string[]) => {
    if (next.length === 0) return;
    writeAppGridOrder(next);
    setSavedOrder(next);
    // 排序属于用户偏好：防抖镜像到 preferences.json，随完整/快速备份迁移。
    schedulePreferencesMirror();
    flash(tr("capsule.apps.orderSaved"));
  };

  const isDropAfter = (event: ReactDragEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX > rect.left + rect.width / 2;
  };

  const onDragStart = (event: ReactDragEvent<HTMLElement>, id: string) => {
    dragIdRef.current = id;
    setDragId(id);
    // 新一轮拖拽开始：清掉上一轮可能残留的「补发 click」防护。
    suppressClickRef.current = false;
    event.dataTransfer.effectAllowed = "move";
    // Firefox/WebView 需要 setData 才会真正开始拖拽；内容本身不参与业务。
    event.dataTransfer.setData("text/plain", id);
  };

  const onDragOver = (event: ReactDragEvent<HTMLElement>, id: string) => {
    const dragged = dragIdRef.current;
    if (!dragged || dragged === id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const after = isDropAfter(event);
    setDropHint((prev) =>
      prev?.id === id && prev.after === after ? prev : { id, after },
    );
  };

  const endDrag = () => {
    dragIdRef.current = null;
    setDragId(null);
    setDropHint(null);
    // 拖拽结束（含取消）：浏览器可能补发一次 click，它没有新的 pointerdown。
    // 置位不会影响真实点击——真实点击的 pointerdown 会先把标记清掉。
    suppressClickRef.current = true;
  };

  const onDrop = (event: ReactDragEvent<HTMLElement>, targetId: string) => {
    const dragged = dragIdRef.current;
    if (!dragged || dragged === targetId) {
      endDrag();
      return;
    }
    event.preventDefault();
    const after = isDropAfter(event);
    commitOrder(moveAppGridId(fullOrder, dragged, targetId, after));
    endDrag();
  };

  /**
   * 拖放后浏览器补发的 click：没有新的 pointerdown（键盘激活也没有 keydown）。
   * 只有这种情况忽略一次；真实点击/键盘激活会先清掉标记，因此拖完立刻点其他应用
   * 或加号都能正常生效，不需要再移动一次鼠标。
   */
  const shouldIgnoreClick = () => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  };

  const onOrderKeyDown = (event: ReactKeyboardEvent<HTMLElement>, id: string) => {
    if (!event.altKey) return;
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

  /** 网址 / 文件夹 / 文件条目 chip 的统一渲染（按类型分区与按网址分区共用）。 */
  const renderAuxChip = (t: NavTarget, FallbackIcon: typeof Globe2) => {
    const busy = launchingIds.has(t.id);
    // 网址目标的真实图标是站点 favicon；URL 缺失时退回语义图形，
    // 抓取失败/超时由 `WebsiteFavicon` 自己回退首字母头像，这里不另做一套。
    const siteUrl = t.target_type === "url" ? (t.url ?? "").trim() : "";
    // 展示名（同名网址已消歧）；原始 display_name 仍是标题与搜索字段。
    const label = auxLabels.get(t.id) ?? t.display_name;
    return (
      <button
        type="button"
        key={t.id}
        className="cap-card is-interactive cap-aux-chip"
        style={{ "--aux-hue": avatarHue(t.id) } as CSSProperties}
        aria-label={tr("capsule.apps.openAria", {
          name: label,
        })}
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={() => void launch(t)}
        // 与磁贴同一规则：只在名称被省略时提示完整名称，不把网址/路径弹成浮层。
        onMouseEnter={(e) => syncTruncatedTip(e.currentTarget, ".cap-recent-name", label)}
        onMouseLeave={(e) => clearTip(e.currentTarget)}
        onFocus={(e) => syncTruncatedTip(e.currentTarget, ".cap-recent-name", label)}
        onBlur={(e) => clearTip(e.currentTarget)}
      >
        <span className={`cap-aux-icon${siteUrl ? " is-site" : ""}`} aria-hidden="true">
          {busy ? (
            <Spinner size={12} aria-hidden="true" />
          ) : siteUrl ? (
            <WebsiteFavicon url={siteUrl} name={t.display_name} size={16} />
          ) : (
            <FallbackIcon size={13} strokeWidth={2} />
          )}
        </span>
        <span className="cap-recent-name">{label}</span>
      </button>
    );
  };

  if (manageGroups) {
    return (
      <AppsGitGroupsManager
        notice={notice}
        onNotice={flash}
        onBack={() => setManageGroups(false)}
        groupUrlCount={(id) =>
          targets.filter((t) => t.target_type === "url" && t.browser_group_id === id).length
        }
      />
    );
  }

  return (
    <>
      <PanelHead
        title={tr("capsule.apps.title")}
        sub={tr("capsule.apps.subtitle")}
        layout="inline"
      />

      <SearchField
        value={query}
        onChange={setQuery}
        placeholder={tr("capsule.apps.searchPlaceholder")}
        ariaLabel={tr("capsule.apps.searchAria")}
        clearLabel={tr("capsule.apps.searchClear")}
        size="compact"
        className="cap-search ui-search--capsule"
      />

      {pendingDelete && (
        <div
          className="cap-card cap-confirm"
          role="alertdialog"
          aria-label={tr("capsule.apps.deleteConfirmAria")}
        >
          <p className="cap-confirm-text">
            {tr("capsule.apps.deleteConfirmTitle", {
              name: pendingDelete.display_name,
            })}
            <span>{tr("capsule.apps.deleteConfirmDetail")}</span>
          </p>
          <div className="cap-confirm-actions">
            <button
              type="button"
              className="cap-mini cap-confirm-danger"
              onClick={() => void confirmDelete()}
              disabled={deleteBusy || launchingIds.has(pendingDelete.id)}
            >
              {tr("capsule.apps.delete")}
            </button>
            <button
              ref={cancelRef}
              type="button"
              className="cap-mini"
              onClick={cancelDelete}
              disabled={deleteBusy}
            >
              {tr("common.cancel")}
            </button>
          </div>
        </div>
      )}

      {pendingKill && (
        <div
          className="cap-card cap-confirm"
          role="alertdialog"
          aria-label={tr("capsule.apps.killConfirmAria")}
        >
          <p className="cap-confirm-text">
            {tr("capsule.apps.killConfirmTitle", {
              name: pendingKill.display_name,
            })}
            <span>{tr("capsule.apps.killConfirmDetail")}</span>
          </p>
          <div className="cap-confirm-actions">
            <button
              type="button"
              className="cap-mini cap-confirm-danger"
              onClick={() => void confirmKill()}
              disabled={killBusy}
            >
              {tr("capsule.apps.kill")}
            </button>
            <button
              ref={killCancelRef}
              type="button"
              className="cap-mini"
              onClick={cancelKill}
              disabled={killBusy}
            >
              {tr("common.cancel")}
            </button>
          </div>
        </div>
      )}

      <div className="cap-list cap-list--apps">
        {isLoading && (
          <EmptyState
            icon={<Spinner size={22} aria-hidden="true" />}
            text={tr("capsule.apps.loading")}
          />
        )}

        {loadFailedFresh && (
          <EmptyState
            icon={<LayoutGrid size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={tr("capsule.apps.emptyError")}
            actionLabel={tr("common.retry")}
            onAction={() => void loadTargets()}
          />
        )}

        {loadFailedStale && (
          <div className="cap-item cap-error-row" role="alert">
            <span className="cap-error-text">{tr("capsule.panel.staleText")}</span>
            <button
              type="button"
              className="cap-mini"
              aria-label={tr("capsule.apps.retryAria")}
              onClick={() => void loadTargets()}
            >
              {tr("common.retry")}
            </button>
          </div>
        )}

        {neverConfigured && !query.trim() && (
          <EmptyState
            icon={<LayoutGrid size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={tr("capsule.apps.emptyNone")}
            actionLabel={tr("capsule.apps.addApp")}
            onAction={() => void withWorkbenchToast(openAppsAdd())}
            className="cap-empty--centered"
          />
        )}

        {allHidden && !query.trim() && (
          <>
            <EmptyState
              icon={<Eye size={22} strokeWidth={1.6} aria-hidden="true" />}
              // 文案按真实隐藏对象区分：网址/文件夹被隐藏时不能说成「应用均隐藏」。
              text={hiddenSummary}
              // 网格整体收起时加号也随之消失，这里保留同一个添加入口（不是第二套流程）。
              actionLabel={tr("capsule.apps.addApp")}
              onAction={() => void withWorkbenchToast(openAppsAdd())}
            />
            <div className="cap-recent" data-testid="hidden-restore-list">
              <span className="cap-recent-title">
                {tr("capsule.apps.hiddenCount", {
                  count: hiddenRelevant.length,
                })}
              </span>
              <span className="cap-recent-list">
                {hiddenRelevant.map((t) => (
                  <button
                    type="button"
                    key={t.id}
                    className="cap-card is-interactive cap-recent-chip"
                    aria-label={tr("capsule.apps.restoreAria", {
                      name: t.display_name,
                    })}
                    disabled={restoreBusyId === t.id}
                    onClick={() => void restoreHiddenItem(t)}
                  >
                    {/* 与磁贴同一套图标实现：aux 目标不请求可执行文件图标 */}
                    <AppIcon targetId={t.id} name={t.display_name} size={16} enabled={false} />
                    <span>{t.display_name}</span>
                    <span>
                      {restoreBusyId === t.id
                        ? tr("capsule.apps.restoring")
                        : tr("capsule.apps.restore")}
                    </span>
                  </button>
                ))}
              </span>
            </div>
          </>
        )}

        {hasAgentOnly && !query.trim() && (
          <EmptyState
            icon={<LayoutGrid size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={tr("capsule.apps.agentOnly")}
          />
        )}

        {targetsLoaded && !loadFailedFresh && !neverConfigured && !allHidden && !hasAgentOnly && (
          <div
            className="cap-app-grid"
            aria-label={tr("capsule.apps.gridAria")}
            // 真实按下 / 键盘激活会先经过捕获阶段，清掉拖放后的「补发 click」防护。
            onPointerDownCapture={() => {
              suppressClickRef.current = false;
            }}
            onKeyDownCapture={() => {
              suppressClickRef.current = false;
            }}
          >
            {gridEntries.map((entry) => {
              if (entry.type === "add") {
                return (
                  <button
                    key={entry.id}
                    type="button"
                    data-grid-id={entry.id}
                    className={`cap-app cap-app-add ${dragId === entry.id ? "is-dragging" : ""} ${dropClass(entry.id)}`}
                    aria-label={tr("capsule.apps.addApp")}
                    draggable
                    onDragStart={(e) => onDragStart(e, entry.id)}
                    onDragEnd={endDrag}
                    onDragOver={(e) => onDragOver(e, entry.id)}
                    onDragLeave={(e) => {
                      const related = e.relatedTarget;
                      if (related instanceof Node && e.currentTarget.contains(related)) return;
                      setDropHint((hint) => (hint?.id === entry.id ? null : hint));
                    }}
                    onDrop={(e) => onDrop(e, entry.id)}
                    onKeyDown={(e) => onOrderKeyDown(e, entry.id)}
                    onClick={() => {
                      if (shouldIgnoreClick()) return;
                      void withWorkbenchToast(openAppsAdd());
                    }}
                  >
                    <span className="cap-app-avatar is-add" aria-hidden="true">
                      <Plus size={18} strokeWidth={2.4} />
                    </span>
                    <span className="cap-app-name">{tr("capsule.apps.add")}</span>
                  </button>
                );
              }
              const t = entry.app;
              const busy = launchingIds.has(t.id);
              const running = runningStates[t.id];
              const hasWindow = running === "has_window";
              const isRunning = isTargetRunning(runningStates, t.id);
              const favored = favOverride[t.id] ?? t.favorite;
              return (
                <div
                  key={t.id}
                  data-grid-id={t.id}
                  className={`cap-app-slot ${dragId === t.id ? "is-dragging" : ""} ${dropClass(t.id)} ${isRunning ? "has-actions" : ""}`}
                  onDragOver={(e) => onDragOver(e, t.id)}
                  onDragLeave={(e) => {
                    const related = e.relatedTarget;
                    if (related instanceof Node && e.currentTarget.contains(related)) return;
                    setDropHint((hint) => (hint?.id === t.id ? null : hint));
                  }}
                  onDrop={(e) => onDrop(e, t.id)}
                >
                  <button
                    type="button"
                    data-grid-id={t.id}
                    className="cap-app"
                    aria-label={tr("capsule.apps.launchAria", {
                      name: t.display_name,
                    })}
                    aria-busy={busy}
                    disabled={busy}
                    draggable={!busy}
                    onDragStart={(e) => onDragStart(e, t.id)}
                    onDragEnd={endDrag}
                    onKeyDown={(e) => onOrderKeyDown(e, t.id)}
                    onClick={() => {
                      if (shouldIgnoreClick()) return;
                      void launch(t);
                    }}
                    // 只有名称真的被两行 clamp 截断时才挂提示：完整显示时不再弹同名浮层，
                    // 避免提示条压住相邻磁贴；路径不作为名称提示。
                    onMouseEnter={(e) => {
                      if (!busy) syncTruncatedTip(e.currentTarget, ".cap-app-name", t.display_name);
                    }}
                    onMouseLeave={(e) => clearTip(e.currentTarget)}
                    onFocus={(e) => {
                      if (!busy) syncTruncatedTip(e.currentTarget, ".cap-app-name", t.display_name);
                    }}
                    onBlur={(e) => clearTip(e.currentTarget)}
                  >
                    <span className="cap-app-icon">
                      <AppIcon targetId={t.id} name={t.display_name} size={34} />
                      {/* 收藏角标：与右下运行状态点同一套角标语言（绝对定位、不占布局），
                          放在图标左上角，避免和运行中的绿色圆点混淆。 */}
                      {t.favorite && (
                        <Star
                          size={11}
                          strokeWidth={0}
                          className="cap-app-fav"
                          fill="currentColor"
                          aria-hidden="true"
                        />
                      )}
                      {/* 运行状态点与「运行中」快捷区、运行中置顶、完整面板徽标
                          同一口径：有窗口或仅有后台进程（托盘驻留）都算运行中。
                          只显示 has_window 会让托盘应用看起来「打开了却没有绿点」。 */}
                      {isTargetRunning(runningStates, t.id) && (
                        <i className="cap-app-dot" aria-hidden="true" />
                      )}
                      {busy && (
                        <Spinner
                          size={17} className="cap-app-spinner"
                          aria-hidden="true" />
                      )}
                    </span>
                    <span className="cap-app-name">{t.display_name}</span>
                  </button>
                  {/* 运行中磁贴：名称区一条动作条（关闭窗口 / 退出应用），
                      悬停/键盘聚焦时名称淡出、动作条淡入；与「运行中」区同一套
                      命令与反馈，仅后台进程没有窗口可关。未运行磁贴不渲染动作条，
                      名称与角落删除保持原样。 */}
                  {isRunning && (
                    <div className="cap-app-actions">
                      {hasWindow && (
                        <button
                          type="button"
                          className="cap-app-act"
                          data-tip={tr("capsule.apps.closeWindowTip")}
                          aria-label={tr("capsule.apps.closeWindowAria", {
                            name: t.display_name,
                          })}
                          disabled={busy || closingIds.has(t.id)}
                          onClick={() => void closeWindow(t)}
                        >
                          {closingIds.has(t.id) ? (
                            <Spinner size={13} aria-hidden="true" />
                          ) : (
                            <SquareX size={13} aria-hidden="true" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        className="cap-app-act"
                        data-tip={tr("capsule.apps.quitTip")}
                        aria-label={tr("capsule.apps.quitAria", {
                          name: t.display_name,
                        })}
                        disabled={busy || quitId !== null}
                        onClick={(e) => void quitApp(t, e.currentTarget)}
                      >
                        {quitId === t.id ? (
                          <Spinner size={13} aria-hidden="true" />
                        ) : (
                          <Power size={13} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  )}
                  {/* 一键收藏：删除左侧的同级兄弟按钮，与完整面板同一命令；
                      乐观更新 + 失败回滚，busy 时与启动/删除互斥。 */}
                  <button
                    type="button"
                    className={`cap-app-fav-toggle${favored ? " is-on" : ""}`}
                    aria-label={
                      favored
                        ? tr("capsule.apps.unfavoriteAria", { name: t.display_name })
                        : tr("capsule.apps.favoriteAria", { name: t.display_name })
                    }
                    aria-pressed={favored}
                    data-tip={
                      favored
                        ? tr("capsule.apps.unfavoriteAria", { name: t.display_name })
                        : tr("capsule.apps.favoriteAria", { name: t.display_name })
                    }
                    disabled={busy || favBusyId === t.id}
                    onClick={() => void toggleFavorite(t)}
                  >
                    {favBusyId === t.id ? (
                      <Spinner size={11} aria-hidden="true" />
                    ) : (
                      <Star
                        size={11}
                        strokeWidth={favored ? 0 : 1.8}
                        fill={favored ? "currentColor" : "none"}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                  {/* 删除是启动的并列兄弟按钮，绝不嵌套在启动按钮内。
                      列表管理动作固定在磁贴右上角，与运行态动作条分开。 */}
                  <button
                    type="button"
                    className="cap-app-del"
                    aria-label={tr("capsule.apps.deleteAria", {
                      name: t.display_name,
                    })}
                    disabled={busy}
                    onClick={(e) => requestDelete(t, e.currentTarget)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* 运行中快捷区：关闭窗口（优雅）、退出应用（WM_QUIT）一键直达；
            退出不配合时在同一面板给出「强制结束」确认条（破坏性动作，必须确认），
            不再要求跳到完整面板才能把应用真正关掉。 */}
        {targetsLoaded && !loadFailedFresh && runningApps.length > 0 && (
          <div className="cap-recent" data-testid="running-list">
            <span className="cap-recent-title">
              {tr("capsule.apps.runningCount", { count: runningApps.length })}
            </span>
            <span className="cap-recent-list cap-run-list">
              {runningApps.map((t) => {
                const hasWindow = runningStates[t.id] === "has_window";
                return (
                  <span key={t.id} className="cap-card is-interactive cap-recent-chip cap-run-chip">
                    <button
                      type="button"
                      className="cap-run-main"
                      aria-label={tr("capsule.apps.launchOrFocusAria", {
                        name: t.display_name,
                      })}
                      disabled={launchingIds.has(t.id)}
                      onClick={() => void launch(t)}
                    >
                      <AppIcon targetId={t.id} name={t.display_name} size={16} />
                      <span className="cap-run-name">{t.display_name}</span>
                    </button>
                    {hasWindow && (
                      <button
                        type="button"
                        className="cap-chip-btn"
                        data-tip={tr("capsule.apps.closeWindowTip")}
                        aria-label={tr("capsule.apps.closeWindowAria", {
                          name: t.display_name,
                        })}
                        disabled={closingIds.has(t.id)}
                        onClick={() => void closeWindow(t)}
                      >
                        {closingIds.has(t.id) ? (
                          <Spinner size={12} aria-hidden="true" />
                        ) : (
                          <SquareX size={12} aria-hidden="true" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      className="cap-chip-btn"
                      data-tip={tr("capsule.apps.quitTip")}
                      aria-label={tr("capsule.apps.quitAria", {
                        name: t.display_name,
                      })}
                      disabled={quitId !== null}
                      onClick={(e) => void quitApp(t, e.currentTarget)}
                    >
                      {quitId === t.id ? (
                        <Spinner size={12} aria-hidden="true" />
                      ) : (
                        <Power size={12} aria-hidden="true" />
                      )}
                    </button>
                  </span>
                );
              })}
            </span>
          </div>
        )}

        {/* 网址 / 文件夹 / 文件：**按类型分区**（用户反馈「网址没有图标也没有分区」）。
            网址条目显示站点真实 favicon（用户反馈「网站没有真实图标」）；用户建了
            网址分区（与完整应用中心「网址」页同一份 browser_groups）时，「网址」内部
            再按分区子分组（sort_order 序、未分组最后、空分区不占位）；没有分区时
            保持扁平两列网格。文件夹/文件仍用语义图形（Folder / FileText）。 */}
        {shownUrlTargets.length > 0 && (
          <section className="cap-aux" data-aux-group="url" aria-label={tr("appMgmt.type.url")}>
            <div className="cap-aux-head">
              <Globe2 size={12} strokeWidth={2} className="cap-aux-head-icon" aria-hidden="true" />
              <span className="cap-aux-title">{tr("appMgmt.type.url")}</span>
              <span className="cap-aux-count" aria-hidden="true">{shownUrlTargets.length}</span>
              <button
                type="button"
                className="cap-aux-manage"
                aria-label={tr("capsule.apps.groupsManageTip")}
                data-tip={tr("capsule.apps.groupsManageTip")}
                onClick={() => setManageGroups(true)}
              >
                <Settings2 size={11} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            {urlSections.length > 0 ? (
              <div className="cap-aux-groups">
                {urlSections.map((section) => {
                  const SectionIcon = groupIcon(section.iconKey);
                  const countLabel = tr("browser.count", { count: section.items.length });
                  const collapseKey = section.id ?? UNGROUPED_COLLAPSE_KEY;
                  const collapsed = groupCollapse.isCollapsed(collapseKey);
                  const contentId = `cap-aux-group-content-${collapseKey}`;
                  return (
                    <div
                      key={section.id ?? "__ungrouped__"}
                      className="cap-aux-group"
                      data-browser-group={section.id ?? "none"}
                      role="group"
                      aria-label={`${section.name}，${countLabel}`}
                    >
                      <button
                        type="button"
                        className="cap-aux-group-head"
                        aria-expanded={!collapsed}
                        aria-controls={contentId}
                        onClick={() => groupCollapse.toggle(collapseKey)}
                      >
                        <span className="cap-aux-group-chevron" aria-hidden="true">
                          {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                        </span>
                        <span
                          className={`cap-aux-group-icon ${groupColorClass(section.colorToken)}`}
                          aria-hidden="true"
                        >
                          <SectionIcon size={11} strokeWidth={2} />
                        </span>
                        <span className="cap-aux-group-name">{section.name}</span>
                        <span className="cap-aux-group-count" aria-hidden="true">
                          {section.items.length}
                        </span>
                      </button>
                      <div id={contentId} className="cap-aux-grid" hidden={collapsed}>
                        {collapsed
                          ? null
                          : section.items.map((item) => {
                              const target = extrasById.get(item.id);
                              return target ? renderAuxChip(target, Globe2) : null;
                            })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="cap-aux-grid">
                {shownUrlTargets.map((t) => renderAuxChip(t, Globe2))}
              </div>
            )}
          </section>
        )}

        {auxGroups.map((group) => {
          const GroupIcon = group.icon;
          return (
            <section
              className="cap-aux"
              key={group.type}
              data-aux-group={group.type}
              aria-label={group.title}
            >
              <div className="cap-aux-head">
                <GroupIcon size={12} strokeWidth={2} className="cap-aux-head-icon" aria-hidden="true" />
                <span className="cap-aux-title">{group.title}</span>
                <span className="cap-aux-count" aria-hidden="true">{group.items.length}</span>
              </div>
              <div className="cap-aux-grid">
                {group.items.map((t) => renderAuxChip(t, GroupIcon))}
              </div>
            </section>
          );
        })}

        {query.trim() && filtered.apps.length === 0 && extraList.length === 0 && !loadFailedFresh && (
          <AppsLiteSearchScan query={query} onNotice={flash} />
        )}
      </div>

      <div className="cap-foot">
        <span className="cap-foot-note">
          {notice ?? tr("capsule.apps.footNote")}
        </span>
        <button type="button" className="cap-link" onClick={() => void withWorkbenchToast(openAppsManager())}>
          {tr("capsule.apps.manage")}
        </button>
      </div>
    </>
  );
}
