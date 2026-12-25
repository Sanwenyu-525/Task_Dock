//! 浏览器工作页：常用网址管理 + 自定义分区 + 外部浏览器启动。
//!
//! 不是内嵌浏览器：没有 WebView 标签页、网页渲染或前进/后退。
//! 数据复用 `navigation_targets`（target_type='url'）与统一导航路由，
//! 不新建网址数据库或浏览器启动服务。
//!
//! 分区能力来自公共分组层（src/grouping），浏览器只提供自己的 Store 适配：
//! - 分区实体由 navigation 领域维护（browser_groups），不依赖暂存架；
//! - 折叠状态使用 `useGroupCollapseState("browser", ids)`，按稳定 ID 持久化；
//! - 拖拽使用指针事件并仅在释放时提交，pointermove 不写数据库。

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, ChevronLeft, ClipboardPaste, Clock3, Copy, Globe2, GripVertical, MoreHorizontal, Pencil, Play, Plus, RefreshCw, Settings2, Star, Trash2, X } from "lucide-react";
import Spinner from "../../ui/Spinner";
import WorkbenchPageHeader from "../../../workbench/WorkbenchPageHeader";
import WorkspaceSplit from "../../../workbench/WorkspaceSplit";
import { ConfirmDialog, Dialog, DropdownMenu, EmptyState, SearchField, Select, WebsiteFavicon, refreshWebsiteFavicon } from "../../ui";
import type { DropdownMenuItem } from "../../ui";
import { useUiStore } from "../../../store/useUiStore";
import { useNavigationStore, type RefreshOutcome } from "../../../store/useNavigationStore";
import {
  navBrowserUrlsAssign,
  navBrowserUrlsReorder,
  navDeleteTarget,
  navNavigate,
  navSaveTarget,
  navTargetRunningStates,
  navUpdateTarget,
  resultMessage,
} from "../../../lib/navigation";
import { copyText } from "../../../lib/clipboard";
import { errorMessage } from "../../../lib/errors";
import { useLocale } from "../../../hooks/useLocale";
import { requestOpenInEmbeddedBrowser } from "../../../services/embeddedBrowserOpen";
import { useBrowserGroupsKernel } from "../../../hooks/useBrowserGroupsKernel";
import type { GroupColorToken, GroupIconKey, GroupPresentation } from "../../../lib/contracts/models/grouping";
import WebsiteEditorDialog from "./WebsiteEditorDialog";
import BrowserGroupNavigation from "./BrowserGroupNavigation";
import GroupManager from "../../../grouping/GroupManager";
import GroupSection from "../../../grouping/GroupSection";
import { useGroupCollapseState } from "../../../grouping/useGroupCollapseState";
import { groupColorClass, groupIcon } from "../../../grouping/visuals";
import { hitRailDropTarget } from "../railDrop";
import {
  browserCandidates,
  browserGroupCounts,
  browserItems,
  browserViewCounts,
  buildBrowserGroupSections,
  defaultWebsiteName,
  filterBrowserItems,
  itemsInGroup,
  parseWebsiteUrl,
  type BrowserItem,
  type BrowserScope,
  type BrowserView,
} from "./browserModel";
import "./browser-page.css";

interface Props {
  /** 返回应用库（同一 apps 路由内的视图切换）。 */
  onBack?: () => void;
  host?: {
    scope: BrowserScope;
    query: string;
    onScopeChange: (scope: BrowserScope) => void;
    active: boolean;
    render: (parts: BrowserWorkspaceParts) => ReactNode;
  };
}

/** 公共应用页只编排布局，网址交互与弹层仍归属于同一工作区实例。 */
export interface BrowserWorkspaceParts {
  groupNavigation: ReactNode;
  content: ReactNode;
  openAdd: () => void;
  openGroupManager: () => void;
  refreshGroups: () => void;
}

const VIEWS: ReadonlyArray<{
  id: BrowserView;
  labelKey: "browser.rail.all" | "browser.rail.favorite" | "browser.rail.recent";
}> = [
  { id: "all", labelKey: "browser.rail.all" },
  { id: "favorite", labelKey: "browser.rail.favorite" },
  { id: "recent", labelKey: "browser.rail.recent" },
];

/** 未分组是虚拟区域：折叠偏好需要一个稳定伪 ID，但不进数据库。 */
const UNGROUPED_KEY = "ungrouped";
/** 一键打开超过该数量先确认，避免误开大量页面。 */
const OPEN_CONFIRM_THRESHOLD = 8;
/** 批量打开并发上限：既不阻塞 UI，也不瞬间打出几十个请求。 */
const OPEN_CONCURRENCY = 3;
/** 批量归组上限与后端一致。 */
const MAX_ASSIGN = 200;

type EditorState =
  | { mode: "add"; groupId: string | null }
  | { mode: "edit"; target: BrowserItem };

type PendingDelete = {
  title: string;
  body: string;
  url?: string;
} & ({ ids: string[] } | { groupId: string });

interface OpenRun {
  total: number;
  done: number;
  ok: number;
  failed: number;
}

interface PendingOpen {
  items: BrowserItem[];
  label: string;
}

type ClipboardState =
  | { status: "reading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      entries: Array<{ url: string; name: string }>;
      duplicates: number;
      invalid: number;
    };

function groupDropKey(groupId: string | null): string {
  return `g:${groupId ?? "none"}`;
}

type CardDropSide = "before" | "after";

type CardDropAxis = "row" | "column";

function cardDropKey(id: string, side: CardDropSide, axis: CardDropAxis): string {
  return `c:${axis}:${side}:${id}`;
}

type WebsiteDrag = {
  pointerId: number;
  x: number;
  y: number;
  ids: string[];
  active: boolean;
};
const WEBSITE_DRAG_THRESHOLD_PX = 5;

export default function BrowserWorkspace({ onBack, host }: Props) {
  const { t } = useLocale();
  const showToast = useUiStore((state) => state.showToast);
  const {
    targets,
    targetsLoaded,
    targetsError,
    loadTargets,
  } = useNavigationStore();
  // 分区数据与写操作走共享内核（胶囊应用面板的分区管理同一份实现）。
  const {
    browserGroups = [],
    browserGroupsLoaded = false,
    browserGroupsError = null,
    loadBrowserGroups,
    createGroup: kernelCreateGroup,
    renameGroup: kernelRenameGroup,
    setAppearance: kernelSetAppearance,
    deleteGroup: kernelDeleteGroup,
    reorderGroups: kernelReorderGroups,
  } = useBrowserGroupsKernel();

  const [localScope, setLocalScope] = useState<BrowserScope>("all");
  const [localQuery, setQuery] = useState("");
  const scope = host?.scope ?? localScope;
  const query = host?.query ?? localQuery;
  const setScope = host?.onScopeChange ?? setLocalScope;
  const embedded = host !== undefined;
  const active = host?.active ?? true;
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [groupManagerMode, setGroupManagerMode] = useState<"create" | "manage" | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const iconRefreshesRef = useRef(new Set<ReturnType<typeof refreshWebsiteFavicon>>());
  const [browserStates, setBrowserStates] = useState<Record<string, string>>({});
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const websiteDrag = useRef<WebsiteDrag | null>(null);
  /** 拖拽已越过阈值：用于点亮左栏「可放置」态（没有有效落点时 overKey 为 null）。 */
  const [dragActive, setDragActive] = useState(false);
  /** 拖拽结束后补发的 click 不能当成「打开网址」。 */
  const suppressCardClick = useRef(false);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [pendingOpen, setPendingOpen] = useState<PendingOpen | null>(null);
  const [openRun, setOpenRun] = useState<OpenRun | null>(null);
  const [failedOpenIds, setFailedOpenIds] = useState<string[]>([]);
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);
  const cancelOpenRef = useRef(false);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!embedded && !targetsLoaded) void loadTargets(true);
  }, [embedded, targetsLoaded, loadTargets]);

  useEffect(() => {
    if (!browserGroupsLoaded && typeof loadBrowserGroups === "function") {
      void loadBrowserGroups();
    }
  }, [browserGroupsLoaded, loadBrowserGroups]);

  const items = useMemo(() => browserItems(targets), [targets]);
  const browsers = useMemo(() => browserCandidates(targets), [targets]);
  const viewCounts = useMemo(() => browserViewCounts(items), [items]);
  const groupCounts = useMemo(() => browserGroupCounts(items, browserGroups), [items, browserGroups]);

  /** 公共显示契约：真实计数永远从网址派生，不信任旧的 item_count。 */
  const groups = useMemo<GroupPresentation[]>(
    () =>
      browserGroups.map((group) => ({
        ...group,
        item_count: groupCounts.get(group.id) ?? 0,
      })),
    [browserGroups, groupCounts],
  );

  const groupIds = useMemo(
    () => [...groups.map((group) => group.id), UNGROUPED_KEY],
    [groups],
  );
  const collapse = useGroupCollapseState("browser", browserGroupsLoaded ? groupIds : null);
  const isGroupScope = typeof scope === "object";
  /** 能被拖动：有卡片就行 —— 拖到左栏分区随时可用，不受当前视图限制。 */
  const canDragWebsite = items.length > 0;
  /** 能同格重排：只在「全部网址」或某个分区视图内，避免对过滤后的子集写顺序。 */
  const canReorderWebsite = scope === "all" || isGroupScope;
  const currentGroupId = isGroupScope ? scope.groupId : null;
  const currentGroup =
    currentGroupId != null ? groups.find((group) => group.id === currentGroupId) ?? null : null;
  const ungroupedCount = groupCounts.get(null) ?? 0;

  const visible = useMemo(() => filterBrowserItems(items, scope, query), [items, scope, query]);
  const selectedItems = useMemo(
    () => items.filter((item) => selection.has(item.id)),
    [items, selection],
  );

  /** 分区被删除（含其他入口删除）后，当前选中分区回退全部网址。 */
  useEffect(() => {
    if (browserGroupsLoaded && isGroupScope && currentGroupId && !groups.some((group) => group.id === currentGroupId)) {
      setScope("all");
    }
  }, [browserGroupsLoaded, groups, isGroupScope, currentGroupId, setScope]);

  /** 搜索/视图切换后清理选择，禁止对不可见旧选择执行批量操作。 */
  useEffect(() => {
    setSelection(new Set());
    setAnchorId(null);
  }, [scope, query]);

  /** Esc 退出选择与拖拽；Ctrl+A 选择当前可见结果。 */
  useEffect(() => {
    if (!active) return;
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (embedded) {
        const content = contentRef.current;
        const selected = window.getSelection();
        const ownsFocus = !!content && (
          (target instanceof Node && content.contains(target)) ||
          content.contains(document.activeElement)
        );
        const ownsSelection = !!content && !!selected && !selected.isCollapsed &&
          content.contains(selected.anchorNode) && content.contains(selected.focusNode);
        if (!ownsFocus && !ownsSelection) return;
      }
      if (event.key === "Escape") {
        setSelection(new Set());
        setAnchorId(null);
        setPendingOpen(null);
        return;
      }
      if (typing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && visible.length > 0) {
        event.preventDefault();
        setSelection(new Set(visible.map((item) => item.id)));
        setAnchorId(visible[0]?.id ?? null);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [active, embedded, visible]);

  /** 单网址覆盖浏览器的实时可用性：只查真实被引用的目标，不轮询。 */
  const overrideIdsKey = useMemo(
    () =>
      [...new Set(items.map((item) => item.browserTargetId).filter(Boolean))].sort().join(","),
    [items],
  );
  useEffect(() => {
    const ids = overrideIdsKey ? overrideIdsKey.split(",") : [];
    if (ids.length === 0) {
      setBrowserStates({});
      return;
    }
    let alive = true;
    void navTargetRunningStates(ids)
      .then((states) => {
        if (alive) setBrowserStates(states);
      })
      .catch(() => {
        // 可用性只影响提示，不阻塞打开；查询失败保持未知（不虚假标注）。
        if (alive) setBrowserStates({});
      });
    return () => {
      alive = false;
    };
  }, [overrideIdsKey]);

  const browserName = useCallback(
    (id: string | null) =>
      id ? targets.find((target) => target.id === id)?.display_name ?? "" : "",
    [targets],
  );

  const groupName = useCallback(
    (id: string | null) =>
      id ? groups.find((group) => group.id === id)?.name ?? t("browser.rail.ungrouped") : t("browser.rail.ungrouped"),
    [groups, t],
  );

  const notify = useCallback(
    (message: string, kind: "info" | "success" | "error" = "info") => {
      showToast(message, { kind });
    },
    [showToast],
  );

  const refreshAuthoritative = useCallback(async (): Promise<RefreshOutcome> => {
    const results = await Promise.all([
      loadTargets(true),
      typeof loadBrowserGroups === "function" ? loadBrowserGroups() : "ok",
    ]);
    if (results.includes("error")) return "error";
    return results.every((result) => result === "ok") ? "ok" : "stale";
  }, [loadBrowserGroups, loadTargets]);

  /**
   * 写操作后的刷新结果反馈：成功提示；刷新失败给「重试刷新」警告条（不重放写操作）。
   * 刷新本身由共享分区内核完成，这里只按结果分支，保留完整面板既有的 Toast 口径。
   */
  const notifyRefreshOutcome = useCallback(
    async (
      message: string,
      outcome: RefreshOutcome,
      refresh: () => Promise<RefreshOutcome>,
      kind: "info" | "success" = "success",
    ) => {
      if (outcome === "ok") notify(message, kind);
      if (outcome === "error") {
        showToast(t("apps.refreshStale", { success: message }), {
          kind: "warning",
          action: {
            label: t("apps.retryRefresh"),
            run: () => void refresh().then((next) => {
              if (next === "ok") notify(t("apps.refreshedAgain"), "success");
              if (next === "error") notify(t("apps.refreshStillFailed"), "error");
            }),
          },
        });
      }
      return outcome;
    },
    [notify, showToast, t],
  );

  const notifyAfterGroupRefresh = useCallback(async (
    message: string,
    refresh = refreshAuthoritative,
    kind: "info" | "success" = "success",
  ) => notifyRefreshOutcome(message, await refresh(), refresh, kind), [
    notifyRefreshOutcome,
    refreshAuthoritative,
  ]);

  const open = useCallback(
    async (item: BrowserItem) => {
      if (busyIds.has(item.id)) return;
      setBusyIds((current) => new Set(current).add(item.id));
      try {
        const result = await navNavigate(item.id);
        notify(
          resultMessage(result, item.name),
          result.success ? (result.fallback_used ? "info" : "success") : "error",
        );
        if (result.success) await loadTargets(true);
      } catch (cause) {
        notify(t("browser.toast.openFailed", { error: errorMessage(cause) }), "error");
      } finally {
        setBusyIds((current) => {
          const next = new Set(current);
          next.delete(item.id);
          return next;
        });
      }
    },
    [busyIds, loadTargets, notify, t],
  );

  const toggleFavorite = useCallback(
    async (item: BrowserItem) => {
      try {
        await navUpdateTarget(item.id, { favorite: !item.favorite });
        await loadTargets(true);
        notify(
          item.favorite ? t("browser.toast.unfavorited") : t("browser.toast.favorited"),
          "success",
        );
      } catch (cause) {
        notify(t("browser.toast.favoriteFailed", { error: errorMessage(cause) }), "error");
      }
    },
    [loadTargets, notify, t],
  );

  const copyUrl = useCallback(
    async (item: BrowserItem) => {
      const ok = await copyText(item.url);
      notify(
        ok ? t("browser.toast.copied") : t("browser.toast.copyFailed"),
        ok ? "success" : "error",
      );
    },
    [notify, t],
  );

  const refreshIcon = useCallback(
    async (item: BrowserItem) => {
      const task = refreshWebsiteFavicon(item.url);
      if (iconRefreshesRef.current.has(task)) return;
      iconRefreshesRef.current.add(task);
      notify(t("browser.toast.refreshingIcon"), "info");
      try {
        await task;
        notify(t("browser.toast.iconRefreshed"), "success");
      } catch {
        notify(t("browser.toast.iconRefreshFailed"), "error");
      } finally {
        iconRefreshesRef.current.delete(task);
      }
    },
    [notify, t],
  );

  const deleteTargets = useCallback(
    async (ids: string[]) => {
      if (deleteBusy || ids.length === 0) return;
      setDeleteBusy(true);
      try {
        for (const id of ids) await navDeleteTarget(id);
        await refreshAuthoritative();
        setSelection(new Set());
        notify(
          ids.length === 1
            ? t("browser.toast.deleted")
            : t("browser.batch.toast.deleted", { count: ids.length }),
          "success",
        );
        setPendingDelete(null);
      } catch (cause) {
        notify(t("browser.toast.deleteFailed", { error: errorMessage(cause) }), "error");
      } finally {
        setDeleteBusy(false);
      }
    },
    [deleteBusy, notify, refreshAuthoritative, t],
  );

  const assignTo = useCallback(
    async (ids: string[], groupId: string | null) => {
      if (ids.length === 0) return;
      if (ids.length > MAX_ASSIGN) {
        notify(t("browser.group.toast.assignFailed", { error: `最多 ${MAX_ASSIGN} 条` }), "error");
        return;
      }
      try {
        const report = await navBrowserUrlsAssign(ids, groupId);
        if (report.moved === 0) {
          await notifyAfterGroupRefresh(t("browser.group.toast.noChange"), refreshAuthoritative, "info");
        } else {
          const key = ids.length > 1 ? "browser.batch.toast.moved" : "browser.group.toast.assigned";
          await notifyAfterGroupRefresh(t(key, { count: report.moved }));
        }
        setSelection(new Set());
      } catch (cause) {
        notify(
          t("browser.group.toast.assignFailed", { error: errorMessage(cause) }),
          "error",
        );
      }
    },
    [notify, notifyAfterGroupRefresh, refreshAuthoritative, t],
  );

  /* ── 拖拽会话：只在 drop 提交，pointermove 不写库 ───────────────── */

  const beginDrag = useCallback((
    event: ReactPointerEvent<HTMLElement>,
    item: BrowserItem,
    source: "grip" | "card" = "grip",
  ) => {
    if (!canDragWebsite || !event.isPrimary || event.button !== 0 || websiteDrag.current) return;
    // 手柄只承担拖拽，可以吃掉默认行为；卡片主体同时要响应「单击打开」，
    // 这里不 preventDefault，改由松手后抑制补发的 click（见 shouldIgnoreCardClick）。
    if (source === "grip") event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    websiteDrag.current = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY, active: false,
      ids: selection.has(item.id) && selection.size > 1 ? [...selection] : [item.id],
    };
  }, [canDragWebsite, selection]);

  const dropOnCard = useCallback(
    async (ids: string[], target: BrowserItem, side: CardDropSide) => {
      if (ids.includes(target.id)) return;
      const movingIds = new Set(ids);
      const moving = items.filter((item) => movingIds.has(item.id));
      if (moving.length === 0) return;
      if (moving.every((item) => item.groupId === target.groupId)) {
        const groupItems = itemsInGroup(items, target.groupId);
        const rest = groupItems.filter((item) => !movingIds.has(item.id));
        const targetIndex = rest.findIndex((item) => item.id === target.id);
        if (targetIndex < 0) return;
        const index = targetIndex + (side === "after" ? 1 : 0);
        const ordered = [
          ...rest.slice(0, index),
          ...groupItems.filter((item) => movingIds.has(item.id)),
          ...rest.slice(index),
        ].map((item) => item.id);
        if (ordered.every((id, position) => id === groupItems[position].id)) return;
        try {
          await navBrowserUrlsReorder(target.groupId, ordered);
          await notifyAfterGroupRefresh(t("browser.toast.saved"));
        } catch (cause) {
          notify(
            t("browser.group.toast.assignFailed", { error: errorMessage(cause) }),
            "error",
          );
        }
        return;
      }
      void assignTo(ids, target.groupId);
    },
    [assignTo, items, notify, notifyAfterGroupRefresh, t],
  );

  useEffect(() => {
    if (!canDragWebsite) {
      websiteDrag.current = null;
      setOverKey(null);
      setDragActive(false);
      return;
    }
    const hitTarget = (event: PointerEvent, ids: string[]) => {
      const x = event.clientX;
      const y = event.clientY;
      // 左栏优先：分区是「整卡归类」，不该被主区卡片或分区区块的插入位抢走。
      // 类型隔离由命中层完成（只查 website-group），应用分类永远拿不到网址卡片。
      const rail = hitRailDropTarget(x, y, "website-group");
      if (rail) {
        const settled = ids.every((id) => items.some(
          (item) => item.id === id && item.groupId === rail.groupId,
        ));
        // 已经整组在目标分区里：不写库、不提示「无变化」、也不亮落点。
        if (settled) return null;
        return { key: groupDropKey(rail.groupId), commit: () => void assignTo(ids, rail.groupId) };
      }
      const hit = document.elementFromPoint(x, y);
      const card = hit?.closest<HTMLElement>(".browser-card[data-card-id]");
      if (card) {
        if (!canReorderWebsite) return null;
        const target = items.find((item) => item.id === card.dataset.cardId);
        if (!target || ids.includes(target.id)) return null;
        const bounds = card.getBoundingClientRect();
        // The auto-fit grid can become a one-column list even on a wide window.
        const gridWidth = card.closest(".browser-grid")?.clientWidth ?? 0;
        const axis: CardDropAxis = gridWidth > 0 && bounds.width > gridWidth / 2 ? "column" : "row";
        const after = axis === "column"
          ? event.clientY > bounds.top + bounds.height / 2
          : event.clientX > bounds.left + bounds.width / 2;
        const side = after ? "after" : "before";
        const sameGroup = ids.every((id) => items.some(
          (item) => item.id === id && item.groupId === target.groupId,
        ));
        return {
          key: sameGroup ? cardDropKey(target.id, side, axis) : groupDropKey(target.groupId),
          commit: () => void dropOnCard(ids, target, side),
        };
      }
      const group = hit?.closest<HTMLElement>("[data-browser-group]");
      const groupKey = group?.dataset.browserGroup;
      if (groupKey === undefined) return null;
      const groupId = groupKey === "none" ? null : groupKey;
      return { key: groupDropKey(groupId), commit: () => void assignTo(ids, groupId) };
    };
    const clearDrag = () => {
      // 真的拖动过就把随后的 click 判为拖拽尾巴，避免松手误开网址。
      if (websiteDrag.current?.active) suppressCardClick.current = true;
      websiteDrag.current = null;
      setOverKey(null);
      setDragActive(false);
    };
    const move = (event: PointerEvent) => {
      const drag = websiteDrag.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < WEBSITE_DRAG_THRESHOLD_PX) return;
        drag.active = true;
        setDragActive(true);
      }
      setOverKey(hitTarget(event, drag.ids)?.key ?? null);
    };
    const finish = (event: PointerEvent) => {
      const drag = websiteDrag.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      clearDrag();
      if (drag.active) hitTarget(event, drag.ids)?.commit();
    };
    const cancel = (event: PointerEvent) => {
      if (websiteDrag.current?.pointerId === event.pointerId) clearDrag();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && websiteDrag.current) clearDrag();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("lostpointercapture", cancel);
    window.addEventListener("blur", clearDrag);
    window.addEventListener("keydown", keyDown);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("blur", clearDrag);
      window.removeEventListener("keydown", keyDown);
    };
  }, [assignTo, canDragWebsite, canReorderWebsite, dropOnCard, items]);

  useEffect(() => () => { websiteDrag.current = null; }, []);

  /**
   * 拖拽结束只拦截补发的指针 click；键盘与辅助技术的语义激活（detail=0）
   * 不经过 pointerdown，必须照常打开，不能被拖拽尾巴误吞。
   */
  const shouldIgnoreCardClick = (detail: number) => {
    if (detail === 0 || !suppressCardClick.current) return false;
    suppressCardClick.current = false;
    return true;
  };


  /* ── 批量选择 ─────────────────────────────────────────────────── */

  const activateCard = useCallback(
    (event: MouseEvent, item: BrowserItem) => {
      if (event.shiftKey && anchorId) {
        const list = visible;
        const from = list.findIndex((entry) => entry.id === anchorId);
        const to = list.findIndex((entry) => entry.id === item.id);
        if (from >= 0 && to >= 0) {
          const range = from <= to ? list.slice(from, to + 1) : list.slice(to, from + 1);
          setSelection(new Set(range.map((entry) => entry.id)));
          return;
        }
      }
      if (event.ctrlKey || event.metaKey || event.shiftKey || selection.size > 0) {
        setSelection((current) => {
          const next = new Set(current);
          if (next.has(item.id)) next.delete(item.id);
          else next.add(item.id);
          return next;
        });
        setAnchorId(item.id);
        return;
      }
      void open(item);
    },
    [anchorId, open, selection.size, visible],
  );

  const selectAllVisible = useCallback(() => {
    setSelection(new Set(visible.map((item) => item.id)));
    setAnchorId(visible[0]?.id ?? null);
  }, [visible]);

  const batchFavorite = useCallback(async () => {
    if (selectedItems.length === 0) return;
    const makeFavorite = !selectedItems.every((item) => item.favorite);
    try {
      for (const item of selectedItems) {
        if (item.favorite !== makeFavorite) {
          await navUpdateTarget(item.id, { favorite: makeFavorite });
        }
      }
      await refreshAuthoritative();
      notify(
        t(
          makeFavorite ? "browser.batch.toast.favorited" : "browser.batch.toast.unfavorited",
          { count: selectedItems.length },
        ),
        "success",
      );
    } catch (cause) {
      notify(t("browser.batch.toast.failed", { error: errorMessage(cause) }), "error");
    }
  }, [notify, refreshAuthoritative, selectedItems, t]);

  const batchCopy = useCallback(async () => {
    if (selectedItems.length === 0) return;
    const ok = await copyText(selectedItems.map((item) => item.url).join("\n"));
    notify(
      ok
        ? t("browser.batch.toast.copied", { count: selectedItems.length })
        : t("browser.toast.copyFailed"),
      ok ? "success" : "error",
    );
  }, [notify, selectedItems, t]);

  /* ── 一键打开分区（复用 navNavigate；保留每项浏览器覆盖）──────── */

  const runOpenMany = useCallback(
    async (list: BrowserItem[]) => {
      if (list.length === 0) return;
      cancelOpenRef.current = false;
      const total = list.length;
      const failed: string[] = [];
      let done = 0;
      let okCount = 0;
      let cursor = 0;
      setFailedOpenIds([]);
      setOpenRun({ total, done: 0, ok: 0, failed: 0 });
      const worker = async () => {
        for (;;) {
          if (cancelOpenRef.current) return;
          const index = cursor;
          cursor += 1;
          if (index >= list.length) return;
          const item = list[index];
          try {
            const result = await navNavigate(item.id);
            if (result.success) okCount += 1;
            else failed.push(item.id);
          } catch {
            failed.push(item.id);
          }
          done += 1;
          setOpenRun({ total, done, ok: okCount, failed: failed.length });
        }
      };
      try {
        await Promise.all(
          Array.from({ length: Math.min(OPEN_CONCURRENCY, total) }, () => worker()),
        );
      } finally {
        const cancelled = total - done;
        setOpenRun(null);
        setFailedOpenIds(failed);
        notify(
          t("browser.openAll.summary", {
            ok: okCount,
            failed: failed.length,
            cancelled,
          }),
          failed.length > 0 ? "error" : "success",
        );
        await loadTargets(true);
      }
    },
    [loadTargets, notify, t],
  );

  const requestOpenMany = useCallback(
    (list: BrowserItem[], label: string) => {
      if (list.length === 0) return;
      if (list.length > OPEN_CONFIRM_THRESHOLD) {
        setPendingOpen({ items: list, label });
        return;
      }
      void runOpenMany(list);
    },
    [runOpenMany],
  );

  /* ── 分区管理 ─────────────────────────────────────────────────── */
  // 写操作统一走共享内核（hooks/useBrowserGroupsKernel，胶囊分区管理同一份）：
  // 内核完成「调后端 → 重读 store」，这里只把结构化结果转成 GroupManager 需要的
  // reject（弹层内显示错误）并按完整面板的 Toast 口径处理刷新失败。

  const createGroup = useCallback(
    async (name: string) => {
      const outcome = await kernelCreateGroup(name);
      if (outcome.status === "failed") throw new Error(errorMessage(outcome.error));
      await notifyRefreshOutcome(t("browser.group.toast.created"), outcome.refresh, loadBrowserGroups);
      return outcome.group;
    },
    [kernelCreateGroup, loadBrowserGroups, notifyRefreshOutcome, t],
  );

  const renameGroup = useCallback(
    async (id: string, name: string) => {
      const outcome = await kernelRenameGroup(id, name);
      if (outcome.status === "failed") throw new Error(errorMessage(outcome.error));
      await notifyRefreshOutcome(t("browser.group.toast.renamed"), outcome.refresh, loadBrowserGroups);
    },
    [kernelRenameGroup, loadBrowserGroups, notifyRefreshOutcome, t],
  );

  const updateGroupAppearance = useCallback(
    async (id: string, iconKey: GroupIconKey, colorToken: GroupColorToken) => {
      const outcome = await kernelSetAppearance(id, iconKey, colorToken);
      if (outcome.status === "failed") throw new Error(errorMessage(outcome.error));
      await notifyRefreshOutcome(t("browser.group.toast.appearanceSaved"), outcome.refresh, loadBrowserGroups);
    },
    [kernelSetAppearance, loadBrowserGroups, notifyRefreshOutcome, t],
  );

  const deleteGroup = useCallback(
    async (id: string) => {
      const outcome = await kernelDeleteGroup(id);
      if (outcome.status === "failed") throw new Error(errorMessage(outcome.error));
      await notifyRefreshOutcome(t("browser.group.toast.deleted"), outcome.refresh, refreshAuthoritative);
      if (isGroupScope && currentGroupId === id) setScope("all");
    },
    [currentGroupId, isGroupScope, kernelDeleteGroup, notifyRefreshOutcome, refreshAuthoritative, setScope, t],
  );

  const reorderGroups = useCallback(
    async (ids: string[]) => {
      const outcome = await kernelReorderGroups(ids);
      if (outcome.status === "failed") throw new Error(errorMessage(outcome.error));
      await notifyRefreshOutcome(t("browser.group.toast.reordered"), outcome.refresh, loadBrowserGroups);
    },
    [kernelReorderGroups, loadBrowserGroups, notifyRefreshOutcome, t],
  );

  /* ── 剪贴板快捷添加 ───────────────────────────────────────────── */

  const addFromClipboard = useCallback(async () => {
    setClipboard({ status: "reading" });
    let text = "";
    try {
      if (!navigator.clipboard?.readText) {
        throw new Error("当前环境不支持读取剪贴板");
      }
      text = await navigator.clipboard.readText();
    } catch (cause) {
      setClipboard({
        status: "error",
        message: t("browser.clipboard.failed", { error: errorMessage(cause) }),
      });
      return;
    }
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const known = new Set(
      items.map((item) => {
        try {
          return new URL(item.url).toString();
        } catch {
          return item.url;
        }
      }),
    );
    const valid: Array<{ url: string; name: string }> = [];
    let duplicates = 0;
    let invalid = 0;
    for (const line of lines) {
      const parsed = parseWebsiteUrl(line);
      if (!parsed.ok) {
        invalid += 1;
        continue;
      }
      if (known.has(parsed.url) || valid.some((entry) => entry.url === parsed.url)) {
        duplicates += 1;
        continue;
      }
      valid.push({ url: parsed.url, name: defaultWebsiteName(parsed.url) });
      known.add(parsed.url);
    }
    setClipboard({ status: "ready", entries: valid, duplicates, invalid });
  }, [items, t]);

  const clipboardTargetGroupId = isGroupScope ? currentGroupId : null;

  const saveClipboard = useCallback(async () => {
    if (!clipboard || clipboard.status !== "ready" || clipboard.entries.length === 0) return;
    try {
      const ids: string[] = [];
      for (const entry of clipboard.entries.slice(0, MAX_ASSIGN)) {
        const saved = await navSaveTarget({
          target_type: "url",
          display_name: entry.name,
          url: entry.url,
          overwrite_name: true,
        });
        ids.push(saved.id);
      }
      if (clipboardTargetGroupId) await navBrowserUrlsAssign(ids, clipboardTargetGroupId);
      await refreshAuthoritative();
      notify(t("browser.clipboard.added", { count: ids.length }), "success");
      setClipboard(null);
    } catch (cause) {
      setClipboard({
        status: "error",
        message: t("browser.error.saveFailed", { error: errorMessage(cause) }),
      });
    }
  }, [clipboard, clipboardTargetGroupId, notify, refreshAuthoritative, t]);

  /* ── 卡片与分区菜单 ───────────────────────────────────────────── */

  const moveTargets = useCallback(
    () =>
      groups.map((group) => ({
        value: group.id,
        label: t("browser.card.moveTo", { name: group.name }),
      })).concat([{ value: "none", label: t("browser.card.moveToUngrouped") }]),
    [groups, t],
  );

  const viewFullUrl = useCallback(
    async (item: BrowserItem) => {
      const ok = await copyText(item.url);
      notify(
        ok ? `${item.url}\n${t("browser.toast.copied")}` : item.url,
        ok ? "success" : "info",
      );
    },
    [notify, t],
  );

  const menuItems = useCallback(
    (item: BrowserItem): DropdownMenuItem[] => {
      const otherBrowsers = browsers.filter((browser) => browser.id !== item.browserTargetId);
      const browserEntries: DropdownMenuItem[] =
        otherBrowsers.length > 0
          ? [
              { key: "browser-sep", separator: true },
              ...otherBrowsers.slice(0, 5).map((browser) => ({
                key: `browser-${browser.id}`,
                label: t("browser.card.openWith", { name: browser.display_name }),
                icon: <Globe2 size={12} aria-hidden="true" />,
                onSelect: async () => {
                  try {
                    await navUpdateTarget(item.id, { browser_target_id: browser.id });
                    await loadTargets(true);
                    const result = await navNavigate(item.id);
                    notify(
                      resultMessage(result, item.name),
                      result.success ? "success" : "error",
                    );
                  } catch (cause) {
                    notify(
                      t("browser.toast.openFailed", { error: errorMessage(cause) }),
                      "error",
                    );
                  }
                },
              })),
            ]
          : [];
      const entries: DropdownMenuItem[] = [
        {
          // 内嵌浏览器（ADR-0046）：保留整卡默认的外部浏览器打开，仅额外提供页内打开入口。
          key: "open-embedded",
          label: t("browser.card.openEmbedded"),
          icon: <Globe2 size={12} aria-hidden="true" />,
          onSelect: () => {
            if (!requestOpenInEmbeddedBrowser(item.url)) {
              notify(t("browser.toast.embeddedBlocked"), "error");
            }
          },
        },
        {
          key: "edit",
          label: t("browser.card.edit"),
          icon: <Pencil size={12} aria-hidden="true" />,
          onSelect: () => setEditor({ mode: "edit", target: item }),
        },
        {
          key: "view",
          label: t("browser.card.viewFull"),
          icon: <Globe2 size={12} aria-hidden="true" />,
          onSelect: () => void viewFullUrl(item),
        },
        {
          key: "copy",
          label: t("browser.card.copy"),
          icon: <Copy size={12} aria-hidden="true" />,
          onSelect: () => void copyUrl(item),
        },
        {
          key: "refresh",
          label: t("browser.card.refreshIcon"),
          icon: <RefreshCw size={12} aria-hidden="true" />,
          onSelect: () => refreshIcon(item),
        },
        ...browserEntries,
        { key: "move-sep", separator: true },
        ...moveTargets().map((target) => ({
          key: `move-${target.value}`,
          label: target.label,
          icon: <ArrowLeft size={12} aria-hidden="true" />,
          disabled: target.value === (item.groupId ?? "none"),
          onSelect: () =>
            void assignTo([item.id], target.value === "none" ? null : target.value),
        })),
        {
          key: "favorite",
          label: item.favorite
            ? t("browser.card.unfavorite")
            : t("browser.card.favorite"),
          icon: <Star size={12} aria-hidden="true" />,
          onSelect: () => void toggleFavorite(item),
        },
        { key: "sep", separator: true },
        {
          key: "delete",
          label: t("browser.card.delete"),
          icon: <Trash2 size={12} aria-hidden="true" />,
          danger: true,
          onSelect: () =>
            setPendingDelete({
              ids: [item.id],
              title: t("browser.confirmDelete.title"),
              body: t("browser.confirmDelete.body", { name: item.name }),
              url: item.url,
            }),
        },
      ];
      return entries;
    },
    [
      assignTo,
      browsers,
      copyUrl,
      loadTargets,
      moveTargets,
      notify,
      refreshIcon,
      t,
      toggleFavorite,
      viewFullUrl,
    ],
  );

  const requestGroupDeletion = useCallback(
    (group: GroupPresentation) => {
      const count = targets.filter(
        (target) => target.target_type === "url" && target.browser_group_id === group.id,
      ).length;
      setPendingDelete({
        groupId: group.id,
        title: t("browser.group.confirmDelete.title"),
        body: t("browser.group.confirmDelete.body", { name: group.name, count }),
      });
    },
    [t, targets],
  );

  const confirmDeletion = async () => {
    if (!pendingDelete || deleteBusy) return;
    if ("ids" in pendingDelete) {
      await deleteTargets(pendingDelete.ids);
      return;
    }
    setDeleteBusy(true);
    try {
      await deleteGroup(pendingDelete.groupId);
      setPendingDelete(null);
    } catch (cause) {
      notify(t("browser.group.toast.deleteFailed", { error: errorMessage(cause) }), "error");
    } finally {
      setDeleteBusy(false);
    }
  };

  const groupMenuItems = useCallback(
    (group: GroupPresentation): DropdownMenuItem[] => [
      {
        key: "add",
        label: t("browser.group.addHere"),
        icon: <Plus size={12} aria-hidden="true" />,
        onSelect: () => setEditor({ mode: "add", groupId: group.id }),
      },
      {
        key: "open",
        label: t("browser.group.openAll"),
        icon: <Play size={12} aria-hidden="true" />,
        onSelect: () => requestOpenMany(itemsInGroup(items, group.id), group.name),
      },
      {
        key: "manage",
        label: t("browser.group.manage"),
        icon: <Settings2 size={12} aria-hidden="true" />,
        onSelect: () => setGroupManagerMode("manage"),
      },
      { key: "sep", separator: true },
      {
        key: "delete",
        label: t("browser.group.delete"),
        icon: <Trash2 size={12} aria-hidden="true" />,
        danger: true,
        onSelect: () => requestGroupDeletion(group),
      },
    ],
    [items, requestGroupDeletion, requestOpenMany, t],
  );

  const renderCard = (item: BrowserItem, flat: boolean) => {
    const browserId = item.browserTargetId;
    const unavailable = browserId ? browserStates[browserId] === "unavailable" : false;
    const launching = busyIds.has(item.id);
    const selected = selection.has(item.id);
    return (
      <article
        key={item.id}
        className={`browser-card${launching ? " is-launching" : ""}${
          selected ? " is-selected" : ""
        }${overKey === cardDropKey(item.id, "before", "row") ? " is-drop-before" : ""}${
          overKey === cardDropKey(item.id, "after", "row") ? " is-drop-after" : ""
        }${overKey === cardDropKey(item.id, "before", "column") ? " is-drop-before is-drop-column" : ""}${
          overKey === cardDropKey(item.id, "after", "column") ? " is-drop-after is-drop-column" : ""
        }`}
        data-card-id={item.id}
      >
        {/* 手柄是「排序」的显式把手：只在可重排视图出现（收藏/最近仍走菜单与整卡拖到分区）。 */}
        {canReorderWebsite ? (
          <span
            className="browser-card-grip"
            role="button"
            tabIndex={-1}
            aria-label={t("browser.card.move")}
            data-tip={t("browser.card.move")}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => beginDrag(event, item, "grip")}
          >
            <GripVertical size={13} aria-hidden="true" />
          </span>
        ) : null}
        <button
          type="button"
          className="browser-card-open"
          // 整卡可直接拖到左栏分区；单击仍然打开网址（拖动尾巴由 click 抑制挡掉）。
          onPointerDown={(event) => beginDrag(event, item, "card")}
          // 卡片里是 <img> 图标，默认允许原生拖拽；原生 dragstart 会和指针手势
          // 抢同一串事件，这里拦掉（本页拖拽只用 pointer）。
          onDragStart={(event) => event.preventDefault()}
          onClick={(event) => {
            if (shouldIgnoreCardClick(event.detail)) return;
            activateCard(event, item);
          }}
          disabled={launching}
          aria-label={t("browser.card.openAria", { name: item.name })}
          aria-pressed={selected}
        >
          <WebsiteFavicon url={item.url} name={item.name} />
          <span className="browser-card-text">
            <span className="browser-card-name" data-tip={item.name}>
              {item.name}
            </span>
            <span className="browser-card-host" data-tip={item.presentation.fullUrl}>
              <span className="browser-card-url">{item.presentation.displayUrl}</span>
              {item.presentation.hasQuery || item.presentation.hasFragment ? (
                <span className="browser-card-query" data-tip={t("browser.card.hasQuery")}>
                  {item.presentation.hasQuery ? "?" : "#"}
                </span>
              ) : null}
            </span>
            {flat && item.groupId ? (
              <span className="browser-card-group">{groupName(item.groupId)}</span>
            ) : null}
            {browserId ? (
              <span className={`browser-card-browser${unavailable ? " is-bad" : ""}`}>
                {unavailable
                  ? t("browser.card.browserUnavailable", {
                      name: browserName(browserId) || t("browser.card.specifiedBrowser"),
                    })
                  : t("browser.card.browser", {
                      name: browserName(browserId) || t("browser.card.specifiedBrowser"),
                    })}
              </span>
            ) : null}
          </span>
          {launching ? <Spinner size={14} aria-hidden="true" /> : null}
        </button>
        <div className="browser-card-actions">
          <button
            type="button"
            className={`icon-btn sm${item.favorite ? " default-on" : ""}`}
            aria-pressed={item.favorite}
            aria-label={
              item.favorite
                ? t("browser.card.unfavoriteAria", { name: item.name })
                : t("browser.card.favoriteAria", { name: item.name })
            }
            data-tip={
              item.favorite
                ? t("browser.card.unfavorite")
                : t("browser.card.favorite")
            }
            onClick={() => void toggleFavorite(item)}
          >
            <Star size={12} aria-hidden="true" fill={item.favorite ? "currentColor" : "none"} />
          </button>
          <DropdownMenu
            menuLabel={t("browser.card.moreAria", { name: item.name })}
            items={menuItems(item)}
            trigger={({ expanded, ...props }) => (
              <button
                {...props}
                type="button"
                className="icon-btn sm"
                aria-expanded={expanded}
                aria-label={t("browser.card.moreAria", { name: item.name })}
                data-tip={t("browser.card.more")}
              >
                <MoreHorizontal size={13} aria-hidden="true" />
              </button>
            )}
          />
        </div>
      </article>
    );
  };

  const sections = useMemo(
    () => buildBrowserGroupSections(items, groups, query, t("browser.rail.ungrouped")),
    [groups, items, query, t],
  );

  const emptyState = (() => {
    if (!targetsLoaded && !targetsError) {
      return (
        <div className="wf-empty-steps" role="status">
          <Spinner size={13} aria-hidden="true" /> {t("browser.loading")}
        </div>
      );
    }
    if (targetsError) {
      return (
        <div className="wf-error-block" role="alert">
          <span>
            <AlertTriangle size={13} aria-hidden="true" />{" "}
            {t("browser.loadFailed", { error: targetsError })}
          </span>
          <button type="button" className="btn sm" onClick={() => void loadTargets(true)}>
            {t("browser.retry")}
          </button>
        </div>
      );
    }
    if (scope === "all" && !query.trim() && items.length === 0 && groups.length === 0 && browserGroupsLoaded) {
      return (
        <EmptyState
          framed
          icon={<Globe2 size={22} aria-hidden="true" />}
          title={t("browser.empty.title")}
          hint={t("browser.empty.hint")}
          action={
            <div className="browser-empty-actions">
              <button
                type="button"
                className="btn primary"
                onClick={() => setEditor({ mode: "add", groupId: null })}
              >
                <Plus size={13} aria-hidden="true" /> {t("browser.add")}
              </button>
              <button type="button" className="btn" onClick={() => setGroupManagerMode("create")}>
                <Settings2 size={13} aria-hidden="true" /> {t("browser.createGroup")}
              </button>
            </div>
          }
        />
      );
    }
    return null;
  })();
  const showBoard = !emptyState && scope === "all" && (items.length > 0 || groups.length > 0);
  const showFilteredEmpty = !emptyState && visible.length === 0 && (scope !== "all" || !!query.trim());

  const scopeTitle = isGroupScope
    ? currentGroup?.name ?? t("browser.rail.ungrouped")
    : t(VIEWS.find((entry) => entry.id === scope)?.labelKey ?? "browser.rail.all");
  const ScopeIcon = isGroupScope
    ? groupIcon(currentGroup ? currentGroup.icon_key : "inbox")
    : scope === "favorite" ? Star : scope === "recent" ? Clock3 : Globe2;

  const groupNavigation = (
    <BrowserGroupNavigation
      groups={groups}
      scope={scope}
      ungroupedCount={ungroupedCount}
      loadError={browserGroupsError}
      onScopeChange={setScope}
      onManage={() => setGroupManagerMode("manage")}
      onCreate={() => setGroupManagerMode("create")}
      onRefresh={() => void loadBrowserGroups()}
      dragActive={dragActive}
      isDropTarget={(id) => overKey === groupDropKey(id)}
    />
  );

  const toolbarActions = (
    <>
      <button
        type="button"
        className="btn sm"
        onClick={() => void addFromClipboard()}
        data-tip={t("browser.clipboard.add")}
      >
        <ClipboardPaste size={12} aria-hidden="true" /> {t("browser.clipboard.add")}
      </button>
      {visible.length > 0 && (
        <button type="button" className="btn sm" onClick={selectAllVisible}>
          {t("browser.batch.selectVisible")}
        </button>
      )}
    </>
  );

  const content = (
    <div ref={contentRef} className={embedded ? "browser-body" : "page-scroll browser-body"}>
      {isGroupScope ? (
        <div className="browser-scope-head">
          {!embedded ? <button
            type="button"
            className="icon-btn sm"
            aria-label={t("browser.group.backToAll")}
            data-tip={t("browser.group.backToAll")}
            onClick={() => setScope("all")}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button> : null}
          <span className={`browser-group-dot ${groupColorClass(currentGroup?.color_token)}`}>
            <ScopeIcon size={13} aria-hidden="true" />
          </span>
          <h2 className="browser-scope-title" data-tip={scopeTitle}>
            {scopeTitle}
          </h2>
          <span className="browser-scope-count">
            {t("browser.count", { count: visible.length })}
          </span>
          <div className="browser-scope-actions">
            <button
              type="button"
              className="btn sm"
              onClick={() => requestOpenMany(visible, scopeTitle)}
              disabled={visible.length === 0}
            >
              <Play size={12} aria-hidden="true" /> {t("browser.group.openAll")}
            </button>
            {embedded ? toolbarActions : <button
              type="button"
              className="btn sm"
              onClick={() => setEditor({ mode: "add", groupId: currentGroupId })}
            >
              <Plus size={12} aria-hidden="true" /> {t("browser.add")}
            </button>}
          </div>
        </div>
      ) : (
        <div className="browser-scope-head">
          <ScopeIcon size={15} className="browser-scope-icon" aria-hidden="true" />
          <h2 className="browser-scope-title">{scopeTitle}</h2>
          {embedded && <div className="browser-scope-actions">{toolbarActions}</div>}
        </div>
      )}

      {!embedded && <div className="browser-toolbar">
        <SearchField
          className="browser-search"
          size="compact"
          value={query}
          onChange={setQuery}
          placeholder={t("browser.searchPlaceholder")}
          ariaLabel={t("browser.searchAria")}
          clearLabel={t("browser.clearSearch")}
          trailing={
            <span className="browser-count">
              {t("browser.count", { count: visible.length })}
            </span>
          }
        />
        <div className="browser-toolbar-actions">{toolbarActions}</div>
      </div>}

      {selection.size > 0 ? (
        <div className="browser-batch-bar" role="toolbar" aria-label={t("browser.batch.count", { count: selection.size })}>
          <strong>{t("browser.batch.count", { count: selection.size })}</strong>
          <Select
            value=""
            options={moveTargets().map((entry) => ({ value: entry.value, label: entry.label }))}
            onChange={(value) => {
              if (!value) return;
              void assignTo([...selection], value === "none" ? null : value);
            }}
            placeholder={t("browser.batch.move")}
            ariaLabel={t("browser.batch.move")}
            size="sm"
          />
          <button type="button" className="btn sm" onClick={() => void batchFavorite()}>
            <Star size={12} aria-hidden="true" /> {t("browser.batch.favorite")}
          </button>
          <button type="button" className="btn sm" onClick={() => void batchCopy()}>
            <Copy size={12} aria-hidden="true" /> {t("browser.batch.copy")}
          </button>
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              setPendingDelete({
                ids: [...selection],
                title: t("browser.batch.confirmDelete.title"),
                body: t("browser.batch.confirmDelete.body", { count: selection.size }),
              })
            }
          >
            <Trash2 size={12} aria-hidden="true" /> {t("browser.batch.delete")}
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label={t("browser.batch.clear")}
            data-tip={t("browser.batch.clear")}
            onClick={() => setSelection(new Set())}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {openRun ? (
        <div className="browser-open-progress" role="status">
          <Spinner size={13} aria-hidden="true" />
          <span>{t("browser.openAll.progress", { done: openRun.done, total: openRun.total })}</span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              cancelOpenRef.current = true;
            }}
          >
            {t("browser.openAll.cancel")}
          </button>
        </div>
      ) : null}

      {failedOpenIds.length > 0 && !openRun ? (
        <div className="browser-open-failed" role="alert">
          <span>
            <AlertTriangle size={13} aria-hidden="true" />{" "}
            {t("browser.openAll.failedBanner", { count: failedOpenIds.length })}
          </span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              const retry = items.filter((item) => failedOpenIds.includes(item.id));
              setFailedOpenIds([]);
              requestOpenMany(retry, currentGroup?.name ?? scopeTitle);
            }}
          >
            {t("browser.openAll.retry")}
          </button>
        </div>
      ) : null}

      {emptyState}

      {showFilteredEmpty ? (
        <EmptyState
          icon={
            <ScopeIcon
              size={20}
              className={isGroupScope ? `browser-scope-icon ${groupColorClass(currentGroup?.color_token)}` : "browser-scope-icon"}
              aria-hidden="true"
            />
          }
          title={
            isGroupScope && !query.trim()
              ? t("browser.group.emptyTitle")
              : t("browser.emptyFiltered.title")
          }
          hint={
            query.trim()
              ? t("browser.emptyQuery", { query: query.trim() })
              : isGroupScope
                ? t("browser.group.emptyViewHint")
                : scope === "favorite"
                  ? t("browser.emptyFavorite")
                  : t("browser.emptyRecent")
          }
          action={
            query.trim() ? (embedded ? undefined : (
              <button type="button" className="btn sm" onClick={() => setQuery("")}>
                {t("browser.clearFilter")}
              </button>
            )) : isGroupScope ? (
              <button
                type="button"
                className="btn sm"
                onClick={() => setEditor({ mode: "add", groupId: currentGroupId })}
              >
                <Plus size={12} aria-hidden="true" /> {t("browser.add")}
              </button>
            ) : undefined
          }
        />
      ) : null}

      {showBoard ? (
        <div className="browser-board">
          {sections.map((section) => {
            const key = section.id ?? UNGROUPED_KEY;
            const collapsed = collapse.isCollapsed(key);
            const contentId = `browser-group-content-${key}`;
            const countLabel = t("browser.count", { count: section.items.length });
            const noMatch = section.items.length === 0 && (groupCounts.get(section.id) ?? 0) > 0;
            return (
              <GroupSection
                key={key}
                id={key}
                name={section.name}
                iconKey={section.iconKey}
                colorToken={section.colorToken}
                collapsed={collapsed}
                contentId={contentId}
                countLabel={countLabel}
                ariaLabel={`${section.name}，${countLabel}`}
                hasItems={section.items.length > 0}
                emptyTitle={t(noMatch ? "browser.group.noMatch" : "browser.group.emptyTitle")}
                emptyHint={noMatch ? "" : t("browser.group.emptyHint")}
                emptyAction={!noMatch &&
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => setEditor({ mode: "add", groupId: section.id })}
                  >
                    <Plus size={12} aria-hidden="true" /> {t("browser.add")}
                  </button>
                }
                onToggle={() => collapse.toggle(key)}
                classPrefix="browser-group"
                sectionClassName={`browser-group-section surface-card ${groupColorClass(section.colorToken)}`}
                dropTarget={overKey === groupDropKey(section.id)}
                dataAttributes={{ "data-browser-group": section.id ?? "none" }}
                headerActions={
                  <>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={t("browser.group.addHere")}
                      data-tip={t("browser.group.addHere")}
                      onClick={() => setEditor({ mode: "add", groupId: section.id })}
                    >
                      <Plus size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={t("browser.group.openAllAria", { name: section.name })}
                      data-tip={t("browser.group.openAll")}
                      disabled={section.items.length === 0}
                      onClick={() => requestOpenMany(section.items, section.name)}
                    >
                      <Play size={12} aria-hidden="true" />
                    </button>
                    {section.id ? (
                      <DropdownMenu
                        menuLabel={t("browser.card.moreAria", { name: section.name })}
                        items={groupMenuItems({
                          id: section.id,
                          name: section.name,
                          sort_order: 0,
                          icon_key: section.iconKey,
                          color_token: section.colorToken,
                          item_count: section.items.length,
                        })}
                        trigger={({ expanded, ...props }) => (
                          <button
                            {...props}
                            type="button"
                            className="icon-btn sm"
                            aria-expanded={expanded}
                            aria-label={t("browser.card.moreAria", { name: section.name })}
                            data-tip={t("browser.card.more")}
                          >
                            <MoreHorizontal size={13} aria-hidden="true" />
                          </button>
                        )}
                      />
                    ) : null}
                  </>
                }
              >
                {section.items.length > 0 ? (
                  <div className="browser-grid browser-grid--in-group" aria-label={section.name}>
                    {section.items.map((item) => renderCard(item, false))}
                  </div>
                ) : null}
              </GroupSection>
            );
          })}
        </div>
      ) : null}

      {visible.length > 0 && scope !== "all" ? (
        <div className="browser-grid" aria-label={t("browser.gridAria")}>
          {visible.map((item) => renderCard(item, true))}
        </div>
      ) : null}

      {scope === "recent" && visible.length > 0 ? (
        <p className="browser-footnote">
          <Clock3 size={12} aria-hidden="true" /> {t("browser.recentNote")}
        </p>
      ) : null}
    </div>
  );

  const standalone = (
    <div className="browser-panel page-fill">
      <WorkbenchPageHeader
        icon={Globe2}
        title={t("browser.title")}
        subtitle={t("browser.subtitle")}
        actions={
          <>
            {onBack ? <button type="button" className="btn" onClick={onBack}>
              <ArrowLeft size={13} aria-hidden="true" /> {t("browser.backToApps")}
            </button> : null}
            <button type="button" className="btn" onClick={() => setGroupManagerMode("create")}>
              <Settings2 size={13} aria-hidden="true" /> {t("browser.createGroup")}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() =>
                setEditor({ mode: "add", groupId: isGroupScope ? currentGroupId : null })
              }
            >
              <Plus size={13} aria-hidden="true" /> {t("browser.add")}
            </button>
          </>
        }
      />

      <WorkspaceSplit
        id="browser"
        sidebarLabel={t("browser.rail.aria")}
        sidebar={
          <div className="browser-rail">
            <div className="workspace-rail-head">
              <span className="workspace-rail-eyebrow">BROWSER</span>
              <h2>{t("browser.rail.heading")}</h2>
            </div>
            <nav className="apps-rail-nav" aria-label={t("browser.rail.aria")}>
              {VIEWS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`apps-rail-item${scope === entry.id ? " is-active" : ""}`}
                  aria-pressed={scope === entry.id}
                  onClick={() => setScope(entry.id)}
                >
                  <span>{t(entry.labelKey)}</span>
                  <em aria-hidden="true">{viewCounts[entry.id]}</em>
                </button>
              ))}
            </nav>

            {groupNavigation}

            <p className="apps-rail-note">{t("browser.rail.note")}</p>
          </div>
        }
      >
        {content}
      </WorkspaceSplit>
    </div>
  );

  return (
    <>
      {host ? host.render({
        groupNavigation,
        content,
        openAdd: () => setEditor({ mode: "add", groupId: currentGroupId }),
        openGroupManager: () => setGroupManagerMode("create"),
        refreshGroups: () => void loadBrowserGroups(),
      }) : standalone}

      {editor ? (
        <WebsiteEditorDialog
          key={editor.mode === "edit" ? editor.target.id : "add"}
          mode={editor.mode}
          target={editor.mode === "edit" ? editor.target : null}
          browsers={browsers}
          groups={groups}
          defaultGroupId={editor.mode === "add" ? editor.groupId : null}
          onClose={() => setEditor(null)}
          onSaved={async () => {
            setEditor(null);
            await refreshAuthoritative();
            notify(t("browser.toast.saved"), "success");
          }}
        />
      ) : null}

      <GroupManager
        open={groupManagerMode !== null}
        focusNewName={groupManagerMode === "create"}
        defaultIconKey="globe"
        groups={groups}
        policy={{ kind: "any" }}
        classPrefix="browser-group-manager"
        itemUnit={t("browser.gm.itemUnit")}
        labels={{
          title: t("browser.gm.title"),
          listLabel: t("browser.gm.list"),
          count: (n) => t("browser.gm.count", { n }),
          newPlaceholder: t("browser.gm.newPlaceholder"),
          create: t("browser.gm.create"),
          name: t("browser.gm.name"),
          icon: t("browser.gm.icon"),
          color: t("browser.gm.color"),
          saveAppearance: t("browser.gm.saveAppearance"),
          delete: t("browser.gm.delete"),
          emptyList: t("browser.gm.emptyList"),
          emptyEditor: t("browser.gm.emptyEditor"),
          builtinBadge: t("browser.gm.builtin"),
          hint: t("browser.gm.hint"),
          createNameRequired: t("browser.gm.nameRequired"),
          cancelChanges: t("browser.gm.cancelChanges"),
          unsavedHint: t("browser.gm.unsavedHint"),
        }}
        onClose={() => setGroupManagerMode(null)}
        onCreate={createGroup}
        onRename={renameGroup}
        onDelete={async (id) => {
          const group = groups.find((entry) => entry.id === id);
          if (group) requestGroupDeletion(group);
        }}
        onAppearance={updateGroupAppearance}
        onReorder={reorderGroups}
        footer={(group) => (
          <button
            type="button"
            className="btn sm"
            disabled={group.item_count === 0}
            onClick={() => requestOpenMany(itemsInGroup(items, group.id), group.name)}
          >
            <Play size={12} aria-hidden="true" /> {t("browser.group.openAll")}
          </button>
        )}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        title={pendingDelete?.title ?? t("browser.confirmDelete.title")}
        detail={
          pendingDelete ? (
            <>
              {pendingDelete.body}
              {pendingDelete.url ? (
                <>
                  <br />
                  <code className="browser-confirm-url">{pendingDelete.url}</code>
                </>
              ) : null}
            </>
          ) : null
        }
        confirmLabel={pendingDelete && "groupId" in pendingDelete
          ? t("browser.group.delete") : t("browser.card.delete")}
        cancelLabel={t("browser.dialog.cancel")}
        danger
        busy={deleteBusy}
        onConfirm={() => void confirmDeletion()}
        onCancel={() => {
          if (!deleteBusy) setPendingDelete(null);
        }}
      />

      <ConfirmDialog
        open={pendingOpen !== null}
        title={t("browser.openAll.confirmTitle")}
        detail={
          pendingOpen ? (
            <>
              {t("browser.openAll.confirmBody", { count: pendingOpen.items.length })}
              <br />
              <span className="browser-confirm-sub">{pendingOpen.label}</span>
            </>
          ) : null
        }
        confirmLabel={t("browser.openAll.confirm")}
        cancelLabel={t("browser.dialog.cancel")}
        onConfirm={() => {
          const pending = pendingOpen;
          setPendingOpen(null);
          if (pending) void runOpenMany(pending.items);
        }}
        onCancel={() => setPendingOpen(null)}
      />

      {clipboard ? (
        <Dialog
          open
          onClose={() => {
            if (clipboard.status !== "reading") setClipboard(null);
          }}
          title={t("browser.clipboard.title")}
          size="md"
          ariaLabel={t("browser.clipboard.title")}
          footer={
            <>
              <span className="browser-dialog-hint">
                {t("browser.clipboard.targetGroup", {
                  name: groupName(clipboardTargetGroupId),
                })}
              </span>
              <div className="browser-dialog-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={
                    clipboard.status !== "ready" || clipboard.entries.length === 0
                  }
                  onClick={() => void saveClipboard()}
                >
                  {clipboard.status === "ready"
                    ? t("browser.clipboard.confirm", { count: clipboard.entries.length })
                    : t("browser.dialog.save")}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setClipboard(null)}
                  disabled={clipboard.status === "reading"}
                >
                  {t("browser.dialog.cancel")}
                </button>
              </div>
            </>
          }
        >
          {clipboard.status === "reading" ? (
            <div className="browser-empty-actions" role="status">
              <Spinner size={13} aria-hidden="true" />
              {t("browser.clipboard.reading")}
            </div>
          ) : clipboard.status === "error" ? (
            <div className="browser-field-error" role="alert">
              {clipboard.message}
            </div>
          ) : (
            <div className="browser-clipboard">
              <p>
                {t("browser.clipboard.summary", {
                  valid: clipboard.entries.length,
                  duplicate: clipboard.duplicates,
                  invalid: clipboard.invalid,
                })}
              </p>
              {clipboard.entries.length > 0 ? (
                <ul className="browser-clipboard-list">
                  {clipboard.entries.slice(0, 10).map((entry) => (
                    <li key={entry.url}>
                      <strong>{entry.name}</strong>
                      <span>{entry.url}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="browser-field-note">{t("browser.clipboard.empty")}</p>
              )}
            </div>
          )}
        </Dialog>
      ) : null}
    </>
  );
}
