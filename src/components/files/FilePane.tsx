//! 文件工作区单分栏：标签栏 / 导航工具栏 / 面包屑 / 列表 / 状态条 / 右键菜单。
//!
//! 每个区域是独立的文件浏览器（任务规范 §5）：当前路径、历史、视图、排序、
//! 搜索、选择、加载状态全部来自 store 中本窗格的标签，区域间互不影响。
//! 交互通道分离：外部 OS 拖入走 fileDrop 仲裁（data-fw-accept 命中），
//! 应用内拖拽走 fwDrag 协调器（标签→分栏/合并、文件→目录/文件夹行）。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  GripVertical,
  List as ListIcon,
  LayoutGrid,
  Plus,
  RotateCcw,
  Search,
  X,
  Eye,
  EyeOff,
  MoreHorizontal,
  FolderOpen,
  FolderPlus,
  Copy,
  Move,
  Send,
  ClipboardCopy,
  ExternalLink,
  GitCompare,
  ListChecks,
  Filter,
  History,
  Info,
  Pencil,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";

import DropdownMenu from "../ui/DropdownMenu";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import FileList from "./FileList";
import FilePaneMenu from "./FilePaneMenu";
import FileArchiveDialog from "./FileArchiveDialog";
import { useFileArchiveActions } from "./useFileArchiveActions";
import { useUndoFileDelete } from "./useUndoFileDelete";
import { useWindowsNewMenu } from "./useWindowsNewMenu";
import FolderSizeSummary from "./FolderSizeSummary";
import DetailsSummary from "./DetailsSummary";
import { useLocale } from "../../hooks/useLocale";
import { errorMessage } from "../../lib/errors";
import { copyText } from "../../lib/clipboard";
import { exportPathsToSystemClipboard, supportsExplorerFileExport } from "../../lib/filesWorkspace/systemFileClipboard";
import {
  classifyAddressInput,
  terminalSuggestions,
  TERMINAL_SUGGESTIONS,
  type TerminalKind,
} from "../../lib/filesWorkspace/addressInput";
import { isLogged, logEvent, startOperation } from "../../lib/diagnostics";
import { showDeleteJobOutcome } from "./fsOpFeedback";
import {
  DIR_LOAD_LIMIT,
  DIR_LOAD_MAX_ENTRIES,
  DIR_WATCH_PAGING_OVERLAP,
  ensureDir,
  loadMore,
  refreshDir,
  invalidateDirs,
  reloadIfChanged,
  subscribeDir,
  getDirState,
  PAGING_STALLED,
  type DirEntry,
  type DirState,
} from "../../lib/filesWorkspace/dirCache";
import {
  matchesPaneEntry,
  paneFilterActive,
  searchPaneDirectory,
  type PaneFilterInput,
} from "../../lib/filesWorkspace/paneSearch";
import { sortDirEntries } from "../../lib/filesWorkspace/sortDirEntries";
import { FileSearchSessionController } from "../../lib/filesWorkspace/fileSearchSession";
import { FW_EVENT, type FwEventDetailMap } from "../../lib/filesWorkspace/events";
import FileEditorDialog, { type FileEditorRequest, type FileEditorTarget } from "./editor/FileEditorDialog";
import { fileEditKind } from "./editor/fileEditKind";
import { invalidateThumbnailDir } from "./preview/thumbnails";
import { formatSize, CATEGORY_LABEL } from "../../lib/filesWorkspace/fileMeta";
import { groupFileEntries, layoutFileGroups, moveBetweenGroupRows, type FileEntryGroup } from "../../lib/filesWorkspace/fileGroups";
import {
  basename,
  breadcrumbSegments,
  isSameOrChildPath,
  joinPath,
  normalizePath,
  pickCrumbView,
  parentOf,
  samePath,
} from "../../lib/filesWorkspace/pathUtils";
import { revisionKey, revisionOf } from "../../lib/filesWorkspace/previewRevision";
import { filterTransferablePaths } from "../../lib/filesWorkspace/transfer";
import {
  buildPreviewSelection,
  type PreviewSelectionSnapshot,
} from "../../lib/filesWorkspace/previewSelection";
import {
  mergeMarqueeSelection,
  moveFocusIndex,
  type FilePointerGesture,
  type MarqueeSelectionMode,
} from "../../lib/filesWorkspace/marqueeSelection";
import { primeVolumeKeys } from "../../lib/filesWorkspace/volumeCache";
import {
  pickFolder,
  validateFolderPath,
  type FolderInvalidReason,
  type PickFolderResult,
} from "../../lib/filesWorkspace/folderPicker";
import { MAX_TABS_PER_PANE, pathToPane } from "../../lib/filesWorkspace/model";
import {
  isFwDragging,
  startFwDrag,
  subscribeFwDrag,
  updateFwHover,
  sameZone,
  validateFileDrop,
  getFwDragState,
  getFwClipboard,
  setFwClipboard,
  clearFwClipboard,
  useFwClipboard,
  type FwDropZone,
} from "../../lib/filesWorkspace/interactions";
import {
  fsDeleteJobStart,
  fsOpen,
  fsOpenTerminal,
  fsOpenWith,
  fsReveal,
  fsShowProperties,
  fsStat,
  fsCreateDir,
  fsCreateFile,
  fsRename,
  shelfAddPaths,
  clipboardReadFilesForPaste,
  type FsEntry,
  type FsStat,
} from "../../lib/bridge";
import { finishFileJob, registerFileJob } from "../../lib/filesWorkspace/fileJobs";
import { summarizeSelection } from "../../lib/filesWorkspace/selectionSummary";
import {
  shouldStackPreviewPane,
  type InspectorDirectoryOverview,
} from "../../lib/filesWorkspace/previewLayout";
import { useFilesWorkspaceStore, tabTitle, type FileFilter, type FolderTab } from "../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../store/useUiStore";
import { hasOverlay } from "../../lib/overlayStack";
import { buildFileContextMenu, type FileMenuContext, type FileMenuSource, type FileMenuTransferTarget, type NewFileTemplate } from "./fileContextMenu";

const POLL_INTERVAL_MS = 4000;
const DRAG_THRESHOLD_PX = 6;

/** 窗格完整目录搜索的 UI 状态：running 时先显示已加载部分的命中与扫描进度。 */
interface PaneSearchUiState {
  requestKey: string | null;
  status: "idle" | "running" | "completed" | "failed";
  entries: DirEntry[];
  scanned: number;
  hitCount: number;
  truncated: boolean;
  failedDirs: number;
  error: string | null;
}

const IDLE_PANE_SEARCH: PaneSearchUiState = {
  requestKey: null,
  status: "idle",
  entries: [],
  scanned: 0,
  hitCount: 0,
  truncated: false,
  failedDirs: 0,
  error: null,
};

/** Windows 属性代码 → i18n 键；未知代码原样展示（后端只返回稳定代码）。 */
const ATTRIBUTE_LABEL_KEYS = {
  readonly: "fw.props.attr.readonly",
  hidden: "fw.props.attr.hidden",
  system: "fw.props.attr.system",
  directory: "fw.props.attr.directory",
  archive: "fw.props.attr.archive",
  reparse: "fw.props.attr.reparse",
  compressed: "fw.props.attr.compressed",
  encrypted: "fw.props.attr.encrypted",
  offline: "fw.props.attr.offline",
  sparse: "fw.props.attr.sparse",
  temporary: "fw.props.attr.temporary",
  normal: "fw.props.attr.normal",
} as const;

const SELECTION_CATEGORY_LABEL_KEYS = {
  folder: "fw.filter.folder",
  image: "fw.filter.image",
  video: "fw.filter.video",
  audio: "fw.filter.audio",
  text: "fw.props.category.text",
  doc: "fw.filter.doc",
  sheet: "fw.filter.sheet",
  slide: "fw.filter.slide",
  archive: "fw.filter.archive",
  code: "fw.filter.code",
  data: "fw.props.category.data",
  program: "fw.props.category.program",
  link: "fw.props.category.link",
  other: "fw.inspector.kindFile",
} as const;

interface Props {
  paneId: string;
  active: boolean;
  /** 整页是否可见（路由激活）：轮询只在可见时进行。 */
  pageActive: boolean;
  /** 本窗格解析出的拖拽落点变化（供中心/边缘/文件夹行高亮）。 */
  onHoverZone: (zone: FwDropZone | null) => void;
  dropHint: FwDropZone | null;
  /** 布局编辑模式：只允许区域拖拽（交换位置），暂停文件/标签拖拽。 */
  layoutEditMode: boolean;
  /** 当前项目根目录（空窗格「从当前项目打开」用；无项目时为 null）。 */
  projectRoot?: string | null;
  /** 独立于 global 布局 stateKey 的当前项目身份。 */
  projectId?: string | null;
  /**
   * 活动窗格的选择变化 → 右侧预览检查器。
   * 只上报「选中了什么」，不读文件内容；非活动窗格不回调（避免旧窗格覆盖新选择）。
   */
  onPreviewSelectionChange?: (selection: PreviewSelectionSnapshot) => void;
  /**
   * 目录内嵌检查器插槽：只有**活动窗格**会拿到渲染器（R14.2 起检查器嵌在目录窗格内，
   * 不再是工作区右侧的独立列）；同一时刻仍然只有这一个检查器实例。
   * 入参是窗格主体的实测宽度（px），用于内联宽度钳制；`stacked` 表示窄窗格底部内嵌，
   * 此时不消费持久化像素宽度，也不渲染横向 resizer。
   */
  renderInspector?: (
    availableWidth: number,
    directory?: InspectorDirectoryOverview,
    stacked?: boolean,
  ) => ReactNode;
}

interface PendingOp {
  kind: "newDir" | "newFile" | "rename" | "delete";
  path?: string;
  /** 删除确认的选区快照：菜单项执行后 menu 关闭、menuSelection 归零，必须在此固化目标。 */
  paths?: string[];
  permanent?: boolean;
  deleteScope?: string;
  deletePreview?: FwEventDetailMap["requestDelete"]["preview"];
  /** 命名事务固定来源；切到其他窗格不改变写入目录。 */
  source?: FileMenuSource;
  projectIdentity?: string;
}

/** 目录校验原因 → 地址栏行内错误。 */
function mapFolderReason(reason: FolderInvalidReason): AddressError {
  switch (reason) {
    case "notFound":
      return "not-found";
    case "notDir":
      return "not-dir";
    case "denied":
      return "denied";
    case "unreachable":
      return "unreachable";
    case "invalid":
      return "invalid-path";
    case "unreadable":
    case "error":
      return "unreadable";
  }
}

/** 地址栏行内错误：分类器格式原因 + 目录可用性探测结果（R2）。 */
type AddressError =
  | "unsupported-command"
  | "invalid-path"
  | "device-namespace"
  | "too-long"
  | "not-found"
  | "not-dir"
  | "denied"
  | "unreachable"
  | "unreadable"
  | "open-failed";

/** 校验失败原因 → 行内文案 key（`t()` 需要字面量联合）。 */
const ADDRESS_ERROR_KEYS = {
  "unsupported-command": "fw.address.error.unsupportedCommand",
  "invalid-path": "fw.address.error.invalidPath",
  "device-namespace": "fw.address.error.deviceNamespace",
  "too-long": "fw.address.error.tooLong",
  "not-found": "fw.address.error.notFound",
  "not-dir": "fw.address.error.notDir",
  denied: "fw.address.error.denied",
  unreachable: "fw.address.error.unreachable",
  unreadable: "fw.address.error.unreadable",
  "open-failed": "fw.address.error.invalidPath",
} as const;

/** 自由定位菜单：复用 DropdownMenu 基元，用零尺寸固定定位触发器自动展开。 */
const FreeMenu = FilePaneMenu;

/**
 * 布局编辑模式的区域把手：拖动交换位置（指针），方向键微调最近一层分割比例（键盘）。
 * 只在编辑模式渲染——普通浏览模式没有整窗格拖拽，杜绝“移动整个窗格（0 个标签）”。
 */
function EditHandle({
  paneId,
  onPointerDown,
}: {
  paneId: string;
  onPointerDown: (e: ReactPointerEvent) => void;
}) {
  const { t } = useLocale();
  const nudge = (direction: "left" | "right" | "up" | "down") => {
    const path = pathToPane(useFilesWorkspaceStore.getState().tree, paneId);
    if (!path || path.length === 0) return;
    const horizontal = direction === "left" || direction === "right";
    const split = [...path].reverse().find((node) => node.direction === (horizontal ? "horizontal" : "vertical"));
    if (!split) return;
    const delta = direction === "left" || direction === "up" ? -0.02 : 0.02;
    const next = Math.min(0.85, Math.max(0.15, split.ratio + delta));
    useFilesWorkspaceStore.getState().updateRatio(split.id, next);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const map = {
      ArrowLeft: "left",
      ArrowRight: "right",
      ArrowUp: "up",
      ArrowDown: "down",
    } as const;
    const direction = map[e.key as keyof typeof map];
    if (!direction) return;
    e.preventDefault();
    nudge(direction);
  };
  return (
    <div
      className="fw-edit-handle"
      role="button"
      tabIndex={0}
      aria-label={t("fw.edit.dragTip")}
      data-tip={t("fw.edit.dragTip")}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <GripVertical size={13} aria-hidden="true" />
      <span>{t("fw.edit.dragShort")}</span>
    </div>
  );
}

/**
 * 拖拽落点预览：细边框 + 半透明方向区域 + 小标签，替代原先 5px 紫色粗条。
 * 预览只表达「松手会发生什么」，不遮挡目录内容（方向区最多 38% 且半透明）。
 */
function DropPreview({ zone }: { zone: FwDropZone }) {
  const { t } = useLocale();
  // 拖拽过程中 Ctrl/Shift 变化不改变落点，但会改变语义；订阅快照让标签即时刷新。
  const [drag, setDrag] = useState(() => getFwDragState());
  useEffect(() => subscribeFwDrag(setDrag), []);
  if (zone.type === "edge") {
    const label =
      zone.edge === "left"
        ? t("fw.drag.splitLeft")
        : zone.edge === "right"
          ? t("fw.drag.splitRight")
          : zone.edge === "top"
            ? t("fw.drag.splitTop")
            : t("fw.drag.splitBottom");
    return (
      <div className={`fw-drop-preview fw-drop-${zone.edge}`} aria-hidden="true">
        <span className="fw-drop-shade" />
        <span className="fw-drop-label">{label}</span>
      </div>
    );
  }
  if (zone.type === "pane-swap") {
    return (
      <div className="fw-drop-preview fw-drop-swap" aria-hidden="true">
        <span className="fw-drop-label">
          <ArrowLeftRight size={12} aria-hidden="true" />
          {t("fw.drag.swapHint")}
        </span>
      </div>
    );
  }
  if (zone.type === "center") {
    if (zone.addressBar) return null;
    const st = drag;
    if (st.payload?.kind === "files") {
      const accepted = filterTransferablePaths(st.payload.paths, zone.dir);
      if (!accepted.length) {
        return (
          <div className="fw-drop-preview fw-drop-center is-invalid" aria-hidden="true">
            <span className="fw-drop-label">{t("fw.quick.alreadyHere")}</span>
          </div>
        );
      }
      return (
        <div className="fw-drop-preview fw-drop-center" aria-hidden="true">
          <span className="fw-drop-label">
            {st.effect === "copy"
              ? t("fw.drag.copyHereCount", {
                  count: accepted.length,
                  target: basename(zone.dir),
                })
              : t("fw.drag.moveHereCount", {
                  count: accepted.length,
                  target: basename(zone.dir),
                })}
          </span>
        </div>
      );
    }
    return (
      <div className="fw-drop-preview fw-drop-center" aria-hidden="true">
        <span className="fw-drop-label">{t("fw.drag.mergeHint")}</span>
      </div>
    );
  }
  if (zone.type === "tabbar") {
    return <span className="fw-tabbar-hint" aria-hidden="true" />;
  }
  return null;
}

/**
 * 可见列表是否与上一次上报的快照同序同项。
 *
 * 目录轮询会重建 listing（数组与条目对象身份都变），只用目标+统计签名去重会漏掉
 * 「排序/过滤/隐藏文件变化」——这些变化不改变当前选中项，却会改变快速预览的
 * 上一个/下一个顺序。这里做字段级比较：顺序相同就不重复上报，成本低于一次渲染。
 */
function sameVisibleOrder(
  previous: readonly FsEntry[] | null,
  next: readonly FsEntry[],
): boolean {
  if (previous === next) return true;
  if (!previous || previous.length !== next.length) return false;
  for (let i = 0; i < next.length; i += 1) {
    const left = previous[i];
    const right = next[i];
    if (left === right) continue;
    if (
      !left ||
      !right ||
      left.name !== right.name ||
      left.kind !== right.kind ||
      left.size !== right.size ||
      left.modifiedMs !== right.modifiedMs
    ) {
      return false;
    }
  }
  return true;
}

export default function FilePane({
  paneId,
  pageActive,
  onHoverZone,
  dropHint,
  layoutEditMode,
  projectRoot,
  projectId,
  onPreviewSelectionChange,
  renderInspector,
}: Props) {
  const { t, locale } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  const pane = useFilesWorkspaceStore((s) => s.panes[paneId]);
  const tab: FolderTab | null = pane?.tabs.find((x) => x.tabId === pane.activeTabId) ?? null;
  const activeTabId = pane?.activeTabId ?? null;
  const dirPath = tab?.path ?? "";
  const showHidden = tab?.showHidden ?? false;
  const isActivePane = useFilesWorkspaceStore((s) => s.activePaneId === paneId);
  const selection = useFilesWorkspaceStore((s) => s.selection[paneId]);
  // 文件剪贴板：唯一权威在 interactions.ts 模块级单例，这里经 useSyncExternalStore
  // 订阅；剪切态视觉、粘贴可用性与「取消剪切」入口都读同一份状态，不建第二份。
  const fwClipboard = useFwClipboard();
  const recentDirs = useFilesWorkspaceStore((s) => s.recentDirs);
  const pinnedDirs = useFilesWorkspaceStore((s) => s.pinnedDirs);
  const workspaceScope = useFilesWorkspaceStore((s) => s.stateKey);
  const maximized = useFilesWorkspaceStore((s) => s.maximizedPaneId === paneId);
  const paneCount = useFilesWorkspaceStore((s) => s.tree);
  const totalPanes = useMemo(() => {
    const count = (node: typeof paneCount): number =>
      node.type === "pane" ? 1 : count(node.first) + count(node.second);
    return count(paneCount);
  }, [paneCount]);

  const store = useFilesWorkspaceStore;
  const projectIdentity = JSON.stringify([projectId ?? null, projectRoot ?? null]);
  const projectIdentityRef = useRef(projectIdentity);
  projectIdentityRef.current = projectIdentity;
  const menuAvailableRef = useRef(pageActive && !layoutEditMode);
  menuAvailableRef.current = pageActive && !layoutEditMode;
  const createRevealEpoch = useRef(0);
  useLayoutEffect(() => () => {
    createRevealEpoch.current += 1;
  }, [activeTabId, dirPath, isActivePane, layoutEditMode, pageActive, paneId, projectIdentity, workspaceScope]);

  const [dirState, setDirState] = useState<DirState | null>(null);
  const [pathEdit, setPathEdit] = useState<string | null>(null);
  /**
   * 地址栏编辑态的**格式/校验**错误。路径存在性等运行时错误也只在这里表达：
   * 校验失败不写标签错误态、不改导航历史。
   */
  const [addressError, setAddressError] = useState<null | AddressError>(null);
  /** 地址栏提交事务进行中（校验/启动）；期间忽略重复提交。 */
  const [addressPending, setAddressPending] = useState(false);
  /** 建议层高亮项与「本次编辑已按 Escape 收起建议」标记。 */
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [suggestDismissed, setSuggestDismissed] = useState(false);
  /** 提交事务身份：每次取消/重新进入编辑都会递增，旧异步结果据此丢弃。 */
  const addressEditTokenRef = useRef(0);
  const recentNavigationRef = useRef(0);
  const cancelBrowseRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => {
    recentNavigationRef.current += 1;
  }, [activeTabId, dirPath, pageActive, paneId, projectIdentity, workspaceScope]);
  useLayoutEffect(() => () => {
    cancelBrowseRef.current?.();
  }, [pageActive, layoutEditMode, paneId, projectIdentity]);
  /** 在途保护（同步判定，避免同一帧内重复进入）。 */
  const addressPendingRef = useRef(false);

  /** 地址栏编辑身份作废：切换标签/窗格/项目、Escape、失焦、重新进入编辑都会调用。 */
  const invalidateAddressEdit = useCallback((): number => {
    addressEditTokenRef.current += 1;
    addressPendingRef.current = false;
    setAddressPending(false);
    return addressEditTokenRef.current;
  }, []);

  /** 退出编辑：作废在途事务，清空格式错误与建议层。 */
  const closeAddressEdit = useCallback((): void => {
    invalidateAddressEdit();
    setPathEdit(null);
    setAddressError(null);
    setSuggestDismissed(false);
  }, [invalidateAddressEdit]);

  /** 进入编辑态（Ctrl+L 或点击面包屑）：先作废任何在途事务。 */
  const beginAddressEdit = useCallback(
    (value: string): void => {
      invalidateAddressEdit();
      setAddressError(null);
      setSuggestDismissed(false);
      setSuggestIndex(0);
      setPathEdit(value);
    },
    [invalidateAddressEdit],
  );
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  /** 新建/重命名对话框的名称输入框：打开后按操作类型选中待改写文本。 */
  const dialogNameRef = useRef<HTMLInputElement | null>(null);
  /** Ctrl+L 进入编辑态时全选路径；鼠标点击进入不强制全选（02 §2.2）。 */
  const selectAllOnOpenRef = useRef(false);
  const [menu, setMenu] = useState<FileMenuContext | null>(null);
  const menuSessionRef = useRef(0);
  /** 空态窗格专用右键菜单位置：与正常目录的 menu 分离，避免两套菜单互相污染。 */
  const [emptyMenu, setEmptyMenu] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<PendingOp | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [dialogInput, setDialogInput] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const dialogBusyRef = useRef(false);
  const [propsData, setPropsData] = useState<FsStat | null>(null);
  const propsRequestRef = useRef(0);
  useLayoutEffect(() => {
    setPropsData(null);
    return () => { propsRequestRef.current += 1; };
  }, [activeTabId, dirPath, pageActive, paneId, projectIdentity, workspaceScope]);
  const [selectionInfoOpen, setSelectionInfoOpen] = useState(false);
  const [editorRequest, setEditorRequest] = useState<FileEditorRequest | null>(null);
  useEffect(() => {
    if (!pageActive || layoutEditMode || editorRequest) return;
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<FwEventDetailMap["requestEdit"]>).detail;
      if (detail?.paneId !== paneId || store.getState().activePaneId !== paneId
        || !samePath(detail.dir, dirPath) || !samePath(parentOf(detail.path) ?? "", dirPath)) return;
      setEditorRequest({ requestId: crypto.randomUUID(), path: detail.path, kind: detail.kind, files: detail.files, fromPreview: true });
      event.preventDefault();
    };
    window.addEventListener(FW_EVENT.requestEdit, onRequest);
    return () => window.removeEventListener(FW_EVENT.requestEdit, onRequest);
  }, [pageActive, layoutEditMode, editorRequest, paneId, dirPath, store]);
  /** 键盘/鼠标焦点文件：允许「一个焦点 + 多个选中」；与 selection.paths 分离。 */
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  type DropSaved = FwEventDetailMap["dropSaved"] & {
    workspaceScope: string;
    projectIdentity: string;
    createEpoch?: number;
  };
  type DropFeedbackItem = { receipt: DropSaved; path: string };
  const [receivedDrops, setReceivedDrops] = useState<DropFeedbackItem[]>([]);
  const [latestDrop, setLatestDrop] = useState<DropSaved | null>(null);
  const dropTimers = useRef(new Map<DropFeedbackItem, { timer: number; started: boolean }>());
  const scheduleDropExpiry = useCallback((item: DropFeedbackItem, started: boolean) => {
    const timers = dropTimers.current;
    const previous = timers.get(item);
    if (previous) window.clearTimeout(previous.timer);
    const timer = window.setTimeout(() => {
      timers.delete(item);
      setReceivedDrops((items) => items.filter((current) => current !== item));
    }, started ? 2400 : 5000);
    timers.set(item, { timer, started });
  }, []);
  const enqueueSavedPathFeedback = useCallback((receipt: DropSaved) => {
    const additions = [...new Set(receipt.paths)].map((path) => ({ receipt, path }));
    if (additions.length === 0) return;
    for (const item of additions) scheduleDropExpiry(item, false);
    setReceivedDrops((items) => [...items, ...additions]);
    setLatestDrop(receipt);
  }, [scheduleDropExpiry]);
  useEffect(() => {
    const timers = dropTimers.current;
    const onDropSaved = (event: Event) => {
      const detail = (event as CustomEvent<FwEventDetailMap["dropSaved"]>).detail;
      if (detail?.paneId !== paneId) return;
      enqueueSavedPathFeedback({
        ...detail,
        workspaceScope: store.getState().stateKey,
        projectIdentity: projectIdentityRef.current,
      });
    };
    window.addEventListener(FW_EVENT.dropSaved, onDropSaved);
    return () => {
      window.removeEventListener(FW_EVENT.dropSaved, onDropSaved);
      for (const { timer } of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, [paneId, enqueueSavedPathFeedback, store]);
  const createEpoch = createRevealEpoch.current;
  const matchingDrops = useMemo(() => pageActive ? receivedDrops.filter(({ receipt }) =>
    receipt.workspaceScope === workspaceScope && receipt.projectIdentity === projectIdentity &&
    receipt.paneId === paneId && receipt.tabId === tab?.tabId && samePath(receipt.dir, dirPath) &&
    (receipt.createEpoch === undefined || (receipt.createEpoch === createEpoch && isActivePane && !layoutEditMode))) : [],
  [pageActive, receivedDrops, workspaceScope, projectIdentity, paneId, tab?.tabId, dirPath, createEpoch, isActivePane, layoutEditMode]);
  // 所有尚未过期的批次都高亮，仅最新一批请求定位，旧批次到期不重复滚动。
  const receivedDrop = latestDrop && matchingDrops.some(({ receipt }) => receipt === latestDrop) ? latestDrop : null;
  const savedDropPaths = receivedDrop?.paths;
  const savedDropHighlightPaths = useMemo(() => matchingDrops.map(({ path }) => path), [matchingDrops]);
  const dropPageAttempts = useRef({ receipt: latestDrop, count: 0 });
  useEffect(() => {
    if (dropPageAttempts.current.receipt !== latestDrop) dropPageAttempts.current = { receipt: latestDrop, count: 0 };
    if (!savedDropPaths || !dirState?.hasMore || dirState.loading || dirState.error || dirState.watchPagingInvalidated ||
        dropPageAttempts.current.count >= 2 || !samePath(dirState.path, dirPath)) return;
    const names = new Set(savedDropPaths.map(basename));
    for (const item of dirState.listing ?? []) names.delete(item.name);
    if (names.size === 0) return;
    dropPageAttempts.current.count += 1;
    loadMore(dirPath, showHidden);
  }, [dirPath, dirState, latestDrop, savedDropPaths, showHidden]);
  const archive = useFileArchiveActions(projectIdentity, pageActive && !layoutEditMode, setFocusedPath);
  const [gridCols, setGridCols] = useState(1);
  /** 关闭区域被容量阻止：列出待安置标签，让用户明确选择而不是静默丢弃。 */
  const [closePrompt, setClosePrompt] = useState<{
    tabs: FolderTab[];
    unplaced: FolderTab[];
    targetPaneId?: string;
    capacity: number;
  } | null>(null);
  /** 手动刷新中（只表示本窗格当前目录，不影响其他窗格/标签）。 */
  const [refreshing, setRefreshing] = useState(false);
  /** 手动刷新成功后的缩略图显式失效代次（覆盖 mtime+size 未变的内容替换）。 */
  const [thumbEpoch, setThumbEpoch] = useState(0);
  /** 手动刷新收尾提示：成功短暂显示「已更新」，失败保留列表并给出可重试错误条。 */
  const [refreshNote, setRefreshNote] = useState<{ kind: "updated" } | { kind: "error"; error: string } | null>(null);
  const refreshSeqRef = useRef(0);
  const refreshNoteTimer = useRef<number | null>(null);

  const tabbarRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  /** 窗格主体（列表 + 内嵌检查器）容器：检查器宽度按这里的实测宽度收敛，不按整页宽度。 */
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [bodyWidth, setBodyWidth] = useState(0);
  const stackInspector = Boolean(renderInspector) && shouldStackPreviewPane(bodyWidth);
  const dragCandidate = useRef<{ pointerId: number; x: number; y: number; entry: FsEntry | null; tabId: string | null; paneDrag: boolean } | null>(null);
  /** 文件拖拽手势（与 FileList 的 marquee-* 通过命中目标互斥，不另建协调器）。 */
  const gestureRef = useRef<FilePointerGesture>("idle");
  /** 框选按下时的选择基准：一次拖拽期间 Ctrl/Shift 语义稳定，Escape 可完整恢复。 */
  const marqueeBaseRef = useRef<{ paths: string[]; anchor: string | null } | null>(null);
  /** 已选项的普通单击或 Ctrl 单击在松开时生效，拖动仍使用整组选区。 */
  const pendingClick = useRef<{ path: string; pointerId: number; action: "selectOnly" | "remove" } | null>(null);
  const lastZoneRef = useRef<FwDropZone | null>(null);

  /**
   * 内嵌检查器的宽度基准：只有本窗格拿到 `renderInspector`（即活动窗格 + 检查器打开）时
   * 才监听主体尺寸并建立 ResizeObserver；没有检查器就不建观察者。
   * 4px 粒度比较：拖拽分栏/窗口缩放时不因亚像素抖动反复重渲染。
   */
  const hasInspector = Boolean(renderInspector);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!hasInspector || !el) return;
    const measure = () => {
      const width = Math.round(el.getBoundingClientRect().width);
      setBodyWidth((prev) => (Math.abs(prev - width) >= 4 ? width : prev));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasInspector]);

  const namingSource = (): FileMenuSource | null => {
    const current = store.getState();
    const currentPane = current.panes[paneId];
    const currentTab = currentPane?.tabs.find((item) => item.tabId === currentPane.activeTabId);
    return currentTab?.path ? { stateKey: current.stateKey, paneId, tabId: currentTab.tabId, dir: currentTab.path } : null;
  };
  const openNameDialog = (kind: "newDir" | "newFile" | "rename", name: string, path?: string, source = namingSource()) => {
    if (!source || dialogBusyRef.current) return;
    setDialogError(null);
    setDialog({ kind, path, source, projectIdentity: projectIdentityRef.current });
    setDialogInput(name);
  };
  const createFromTemplate = (template: NewFileTemplate, source = namingSource()) => {
    openNameDialog(template === "folder" ? "newDir" : "newFile",
      t(template === "folder" ? "fw.menu.newFolderName" : template === "markdown" ? "fw.menu.newMarkdownName" : "fw.menu.newFileName"), undefined, source);
  };

  // ── 目录列表：加载 / 订阅 / 轮询 ─────────────────────────────────────
  useEffect(() => {
    if (!dirPath) {
      setDirState(null);
      return;
    }
    ensureDir(dirPath, showHidden);
    const unsub = subscribeDir(dirPath, showHidden, (state) => setDirState({ ...state }));
    setDirState({ ...getDirState(dirPath, showHidden) });
    return unsub;
  }, [dirPath, showHidden]);

  /**
   * 工具栏刷新 / 右键菜单刷新 / 分页与错误重试的唯一入口。
   *
   * 只刷新本窗格当前目录；并发由 `dirCache.refreshDir` 合并，旧请求晚到由请求序号裁决。
   * 刷新期间保留旧列表（不清空 content），失败时列表照旧、错误行内展示。
   */
  const refreshActiveDir = useCallback(async (): Promise<void> => {
    if (!dirPath) return;
    const seq = ++refreshSeqRef.current;
    if (refreshNoteTimer.current !== null) {
      window.clearTimeout(refreshNoteTimer.current);
      refreshNoteTimer.current = null;
    }
    setRefreshing(true);
    setRefreshNote(null);
    const targetPath = dirPath;
    const targetHidden = showHidden;
    const ok = await refreshDir(targetPath, targetHidden);
    // 切换目录 / 关闭标签 / 又点了一次刷新：旧结果不再驱动 UI。
    if (seq !== refreshSeqRef.current) return;
    setRefreshing(false);
    if (ok) {
      // 手动刷新是用户显式要求「以磁盘为准」：即使 mtime+size 未变也重解码缩略图。
      invalidateThumbnailDir(targetPath);
      setThumbEpoch((value) => value + 1);
      setRefreshNote({ kind: "updated" });
      refreshNoteTimer.current = window.setTimeout(() => {
        refreshNoteTimer.current = null;
        setRefreshNote((current) => (current?.kind === "updated" ? null : current));
      }, 2200);
      return;
    }
    const message = getDirState(targetPath, targetHidden).error;
    if (message) setRefreshNote({ kind: "error", error: message });
  }, [dirPath, showHidden]);

  // 目录切换 / 卸载：作废在途刷新的 UI 回调，清理提示定时器（不影响其他窗格）。
  useEffect(() => {
    return () => {
      refreshSeqRef.current += 1;
      if (refreshNoteTimer.current !== null) {
        window.clearTimeout(refreshNoteTimer.current);
        refreshNoteTimer.current = null;
      }
      setRefreshing(false);
      setRefreshNote(null);
    };
  }, [dirPath, showHidden]);

  useEffect(() => {
    if (!pageActive || !dirPath) return;
    const timer = window.setInterval(() => {
      // 页面不可见（窗口最小化/隐藏/切到其他应用）时不轮询：WebView 的定时器
      // 不会因为不可见而停，多分栏叠加就是纯浪费的 IPC 与磁盘 metadata 探测。
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      reloadIfChanged(dirPath, showHidden);
    }, POLL_INTERVAL_MS);
    // 重新可见时立即补一次，避免等了半轮才更新。
    const onVisibility = () => {
      if (document.visibilityState === "visible") reloadIfChanged(dirPath, showHidden);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [pageActive, dirPath, showHidden]);

  /**
   * 页面重新激活（如从任务页切回文件工作区）：强制重列一次当前目录。
   * 目录 mtime 只反映增删/改名，**文件内容原地改写不会改变目录 mtime**，
   * 仅靠 4s 签名轮询发现不了同目录文件的 size / mtime 变化；重列后 revision 才会更新。
   * 只在 false→true 的切换点触发，不引入新的轮询源。
   */
  const pageWasActiveRef = useRef(pageActive);
  useEffect(() => {
    const wasActive = pageWasActiveRef.current;
    pageWasActiveRef.current = pageActive;
    if (!pageActive || wasActive || !dirPath) return;
    void refreshDir(dirPath, showHidden, true);
  }, [pageActive, dirPath, showHidden]);

  // 目录切换时清理旧目录选区，保留导航调用方同步定位的新目录产物。
  useEffect(() => {
    const selected = store.getState().selection[paneId]?.paths ?? [];
    if (selected.some((path) => !samePath(parentOf(path) ?? "", dirPath))) {
      store.getState().clearSelection(paneId);
    }
    setFocusedPath(null);
    marqueeBaseRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirPath]);

  // F2 重命名（面板键盘层派发事件到本窗格）：打开统一重命名对话框。
  useEffect(() => {
    const onRename = (e: Event) => {
      const detail = (e as CustomEvent<{ paneId: string; path: string }>).detail;
      if (detail.paneId !== paneId) return;
      openNameDialog("rename", basename(detail.path), detail.path);
    };
    const onNewFolder = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== paneId) return;
      createFromTemplate("folder");
    };
    const onFocusPath = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== paneId) return;
      selectAllOnOpenRef.current = true;
      beginAddressEdit(dirPath);
    };
    window.addEventListener(FW_EVENT.rename, onRename);
    window.addEventListener(FW_EVENT.newFolder, onNewFolder);
    window.addEventListener(FW_EVENT.focusPath, onFocusPath);
    return () => {
      window.removeEventListener(FW_EVENT.rename, onRename);
      window.removeEventListener(FW_EVENT.newFolder, onNewFolder);
      window.removeEventListener(FW_EVENT.focusPath, onFocusPath);
    };
  }, [paneId, dirPath, t, beginAddressEdit]);

  /**
   * 新建文件和重命名默认选中名称主体，新建文件夹全选。
   * 焦点由 Dialog 的焦点陷阱/autoFocus 处理，这里只管选区，
   * 避免打开后光标停在末尾、继续输入变成追加。输入框在本次渲染才挂载，
   * 因此必须放在 effect 里而不是 autoFocus 上。
   */
  useEffect(() => {
    if (!dialog || dialog.kind === "delete") return;
    const input = dialogNameRef.current;
    if (!input) return;
    const value = input.value;
    if (dialog.kind === "rename" || dialog.kind === "newFile") {
      const dot = value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : value.length);
    } else {
      input.select();
    }
  }, [dialog]);

  /**
   * Ctrl+L 进入编辑态后全选路径（02 §2.2）。放在 effect 而不是 autoFocus 上：
   * 输入框是本次渲染才挂载的，select() 必须在节点存在之后执行。
   * 鼠标点击进入编辑态不置位，因此不强选、不抢光标位置。
   */
  useEffect(() => {
    if (pathEdit === null || !selectAllOnOpenRef.current) return;
    selectAllOnOpenRef.current = false;
    const input = pathInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [pathEdit]);

  /**
   * 切换标签 / 窗格 / 项目作用域时作废地址栏事务（R2）：
   * 编辑态、在途校验与旧结果都必须丢弃，绝不把旧目录输入提交到新标签。
   */
  useEffect(() => {
    closeAddressEdit();
  }, [activeTabId, dirPath, paneId, workspaceScope, closeAddressEdit]);

  /** 建议层：只在输入是白名单命令前缀时出现；Escape 收起后本次编辑内不再弹出。 */
  const addressSuggestions = useMemo(() => {
    if (pathEdit === null || suggestDismissed) return [];
    const matched = new Set(terminalSuggestions(pathEdit).map((item) => item.terminal));
    return TERMINAL_SUGGESTIONS.filter((item) => matched.has(item.terminal));
  }, [pathEdit, suggestDismissed]);

  // ── 搜索 / 筛选：本地命中 + 完整目录补齐 ─────────────────────────────
  // 已加载分页不完整（hasMore）时，本地过滤只能看到部分条目；此时必须扫描完整目录，
  // 否则「没有匹配」可能是假的。全部载入后本地过滤即完整，不再额外扫描。
  const searchText = tab?.search ?? "";
  const activeFilter = tab?.filter ?? "all";
  const paneFilter = useMemo<PaneFilterInput>(
    () => ({ query: searchText, filter: activeFilter }),
    [searchText, activeFilter],
  );
  const filterActive = paneFilterActive(paneFilter);
  const searchDirState = dirState?.path === dirPath && dirState.showHidden === showHidden ? dirState : null;
  const needsFullDirSearch = filterActive && Boolean(searchDirState?.hasMore);

  const [paneSearchSnapshot, setPaneSearch] = useState<PaneSearchUiState>(IDLE_PANE_SEARCH);
  const [paneSearchRetry, setPaneSearchRetry] = useState(0);
  const paneSearchKey = needsFullDirSearch
    ? JSON.stringify([workspaceScope, projectIdentity, activeTabId, dirPath, showHidden, searchText,
      activeFilter, searchDirState?.fetchedAt, paneSearchRetry])
    : null;
  // 先在渲染时限定结果身份，不能等 effect 清理才移除不属于当前目录/搜索的条目。
  const paneSearch = paneSearchSnapshot.requestKey === paneSearchKey ? paneSearchSnapshot : IDLE_PANE_SEARCH;
  const paneSearchRef = useRef<FileSearchSessionController | null>(null);

  useEffect(() => {
    if (!dirPath || !paneSearchKey) {
      paneSearchRef.current?.cancel();
      paneSearchRef.current = null;
      setPaneSearch(IDLE_PANE_SEARCH);
      return;
    }
    let disposed = false;
    const controller = new FileSearchSessionController();
    paneSearchRef.current?.cancel();
    paneSearchRef.current = controller;
    setPaneSearch({ ...IDLE_PANE_SEARCH, requestKey: paneSearchKey, status: "running" });
    // 180ms 防抖：连续输入只跑最后一次；已发出的单页 IPC 不可抢占，
    // 但 AbortSignal 会让构建器在页边界停止，晚到结果按代次丢弃。
    const timer = window.setTimeout(() => {
      void searchPaneDirectory(
        {
          path: dirPath,
          showHidden,
          query: searchText,
          filter: activeFilter,
          onProgress: (progress) => {
            if (disposed) return;
            setPaneSearch((current) =>
              current.requestKey === paneSearchKey && current.status === "running"
                ? { ...current, scanned: progress.scanned, hitCount: progress.hits }
                : current,
            );
          },
        },
        controller,
      )
        .then((result) => {
          if (disposed || !result || result.cancelled) return;
          setPaneSearch({
            requestKey: paneSearchKey,
            status: "completed",
            entries: result.entries,
            scanned: result.scanned,
            hitCount: result.hitCount,
            truncated: result.truncated,
            failedDirs: result.failedDirs,
            error: null,
          });
        })
        .catch((error) => {
          if (disposed) return;
          setPaneSearch({
            ...IDLE_PANE_SEARCH,
            requestKey: paneSearchKey,
            status: "failed",
            error: errorMessage(error),
          });
        });
    }, 180);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      controller.cancel();
      if (paneSearchRef.current === controller) paneSearchRef.current = null;
    };
  }, [
    dirPath,
    showHidden,
    paneSearchKey,
    searchText,
    activeFilter,
  ]);

  // ── 排序 / 筛选（内存完成，目录恒在前）──────────────────────────────
  const sortEntries = useCallback(
    (entries: DirEntry[]) => sortDirEntries(entries, tab?.sortField, tab?.sortAsc),
    [tab?.sortField, tab?.sortAsc],
  );

  const localEntries = useMemo(() => {
    const entries = (filterActive ? searchDirState : dirState)?.listing;
    if (!entries) return [];
    const now = Date.now();
    return sortEntries(entries.filter((entry) => matchesPaneEntry(entry, paneFilter, now)));
  }, [dirState, filterActive, paneFilter, searchDirState, sortEntries]);

  /**
   * 展示列表：完整扫描完成前先显示已加载部分的命中（进度可见），
   * 完成后与扫描结果按名称去重合并——结果是完整目录的真子集并集，不静默缺项。
   */
  const matchingEntries = useMemo(() => {
    if (!needsFullDirSearch || paneSearch.status !== "completed") return localEntries;
    const byName = new Map(localEntries.map((entry) => [entry.name, entry]));
    for (const entry of paneSearch.entries) {
      if (!byName.has(entry.name)) byName.set(entry.name, entry);
    }
    return sortEntries([...byName.values()]);
  }, [needsFullDirSearch, paneSearch, localEntries, sortEntries]);

  const groupScope = JSON.stringify([tab?.tabId, dirPath, tab?.groupField]);
  const [foldedGroups, setFoldedGroups] = useState<{ scope: string; keys: Set<string> }>();
  const collapsed = foldedGroups?.scope === groupScope ? foldedGroups.keys : undefined;
  const groups = useMemo(() => tab?.groupField
    ? groupFileEntries(matchingEntries, tab.groupField, tab.groupAsc !== false, locale)
    : undefined, [matchingEntries, tab?.groupField, tab?.groupAsc, locale]);
  const groupSections = useMemo(() => groups?.map((group) => ({ group, expanded: !collapsed?.has(group.key) })), [groups, collapsed]);
  const visibleEntries = useMemo(() => groupSections
    ? groupSections.flatMap(({ group, expanded }) => expanded ? group.entries : [])
    : matchingEntries, [groupSections, matchingEntries]);
  const visiblePaths = useMemo(
    () => (filterActive || groupSections) ? visibleEntries.map((entry) => joinPath(dirPath, entry.name)) : null,
    [dirPath, filterActive, groupSections, visibleEntries],
  );
  const visiblePathSet = useMemo(() => visiblePaths && new Set(visiblePaths), [visiblePaths]);
  useLayoutEffect(() => {
    if (!pageActive || !visiblePathSet || !selection) return;
    const current = store.getState().selection[paneId];
    if (!current) return;
    const kept = current.paths.filter((path) => visiblePathSet.has(path));
    const anchor = current.anchor && visiblePathSet.has(current.anchor) ? current.anchor : kept[0] ?? null;
    if (kept.length !== current.paths.length || anchor !== current.anchor) {
      store.getState().setSelection(paneId, kept, anchor);
    }
  }, [pageActive, paneId, selection, store, visiblePathSet]);
  useLayoutEffect(() => {
    if (!pageActive || !visiblePaths || layoutEditMode) return;
    const select = (event: Event) => {
      const detail = (event as CustomEvent<FwEventDetailMap["selectAllVisible"]>).detail;
      const state = store.getState();
      const livePane = state.panes[paneId];
      const liveTab = livePane?.tabs.find((item) => item.tabId === livePane.activeTabId);
      if (detail?.paneId !== paneId || state.activePaneId !== paneId || state.stateKey !== workspaceScope ||
          !liveTab || liveTab.tabId !== activeTabId || detail.tabId !== activeTabId ||
          !samePath(detail.dir, dirPath) || !samePath(liveTab.path, dirPath) ||
          liveTab.search !== searchText || (liveTab.filter ?? "all") !== activeFilter ||
          liveTab.showHidden !== showHidden || liveTab.groupField !== tab?.groupField) return;
      state.setSelection(paneId, visiblePaths, visiblePaths[0] ?? null);
    };
    window.addEventListener(FW_EVENT.selectAllVisible, select);
    return () => window.removeEventListener(FW_EVENT.selectAllVisible, select);
  }, [activeFilter, activeTabId, dirPath, layoutEditMode, pageActive, paneId, searchText, showHidden,
    store, tab?.groupField, visiblePaths, workspaceScope]);
  // Start the highlight window only once a target is present after filtering and grouping.
  useEffect(() => {
    if (matchingDrops.length === 0) return;
    const visibleNames = new Set(visibleEntries.map((entry) => entry.name));
    for (const item of matchingDrops) {
      if (dropTimers.current.get(item)?.started === false &&
          visibleNames.has(basename(item.path))) {
        scheduleDropExpiry(item, true);
      }
    }
  }, [matchingDrops, visibleEntries, scheduleDropExpiry]);
  const groupedGridRows = useMemo(() => groupSections && tab?.viewMode === "grid"
    ? layoutFileGroups(groupSections, gridCols, 1, 1)
    : undefined, [groupSections, tab?.viewMode, gridCols]);
  const toggleGroup = (group: FileEntryGroup) => {
    const keys = new Set(collapsed);
    if (!keys.delete(group.key)) {
      keys.add(group.key);
      const hidden = new Set(group.entries.map((entry) => joinPath(dirPath, entry.name)));
      const current = store.getState().selection[paneId];
      if (current?.paths.some((path) => hidden.has(path))) {
        const remaining = current.paths.filter((path) => !hidden.has(path));
        const anchor = current.anchor;
        store.getState().setSelection(paneId, remaining, anchor && !hidden.has(anchor) ? anchor : remaining[0]);
      }
      if (focusedPath && hidden.has(focusedPath)) setFocusedPath(null);
    }
    setFoldedGroups({ scope: groupScope, keys });
  };

  const selectedSet = useMemo(() => new Set(selection?.paths ?? []), [selection?.paths]);
  const selectedPaths = useMemo(
    // 按路径分量比较：`D:\Projects\A` 不能把兄弟目录 `D:\Projects\AB` 的选中项算进来。
    () => (selection?.paths ?? []).filter((p) => isSameOrChildPath(dirPath, p)),
    [selection?.paths, dirPath],
  );

  /**
   * 单选结果可能落在滚动视口底部：操作条出现会压缩列表，点击/键盘切换也可能把
   * 目标停在裁切边缘。单选变化后把目标拉回最近可视位置；框选过程与提交不滚动，
   * 避免拖拽时列表跟着跳动。
   */
  const skipSelectionScrollRef = useRef(false);
  const previousSelectedCountRef = useRef(0);
  useEffect(() => {
    // 从「有选中」变成「无选中」时同步退出 roving focus。Ctrl+方向键的
    // 纯焦点移动属于 0 → 0，不受影响；预览/重命名等清空选区也不会留下焦点轮廓。
    if (previousSelectedCountRef.current > 0 && selectedPaths.length === 0) {
      setFocusedPath(null);
    }
    previousSelectedCountRef.current = selectedPaths.length;
  }, [selectedPaths.length]);

  useEffect(() => {
    const skip = skipSelectionScrollRef.current;
    skipSelectionScrollRef.current = false;
    if (skip || marqueeBaseRef.current || selectedPaths.length !== 1) return;
    bodyRef.current
      ?.querySelector<HTMLElement>(".fw-row.is-selected, .fw-cell.is-selected")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selectedPaths]);

  // 网格列数变化（检查器开合、拖动分隔条、窗格宽度档位）会让单选卡片换行；
  // 只在列数真正跨档时重新拉回视口，不跟随每一个像素的宽度变化滚动。
  useEffect(() => {
    if (tab?.viewMode !== "grid" || selectedPaths.length !== 1 || marqueeBaseRef.current) return;
    // 列数回调可能先于网格重排提交；下一帧再量卡片位置，避免按旧列数滚动。
    const frame = requestAnimationFrame(() => {
      bodyRef.current
        ?.querySelector<HTMLElement>(".fw-cell.is-selected")
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [gridCols, tab?.viewMode, selectedPaths]);

  // 底部内嵌检查器开合会改变列表可视高度；单选在底部时下一帧拉回视口。
  useEffect(() => {
    if (!stackInspector || selectedPaths.length !== 1 || marqueeBaseRef.current) return;
    const frame = requestAnimationFrame(() => {
      bodyRef.current
        ?.querySelector<HTMLElement>(".fw-row.is-selected, .fw-cell.is-selected")
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [stackInspector, selectedPaths]);

  // 剪切来源集合：小写归一化后交给 FileList 做 O(1) 命中（Windows 路径大小写不敏感）。
  // 只在 mode==="cut" 时有值；copy 状态不给任何行加剪切视觉。
  const cutPaths = useMemo(() => {
    if (!fwClipboard || fwClipboard.mode !== "cut") return null;
    return new Set(fwClipboard.paths.map((p) => normalizePath(p).toLowerCase()));
  }, [fwClipboard]);

  /** 当前目录内被选中的真实条目，用于多选摘要。 */
  const selectedEntries = useMemo(() => {
    const listing = dirState?.listing ?? [];
    return listing.filter((entry) => selectedSet.has(joinPath(dirPath, entry.name)));
  }, [dirState?.listing, selectedSet, dirPath]);

  const editEntry = selectedPaths.length === 1
    ? selectedEntries[0] ?? visibleEntries.find((entry) => samePath(joinPath(dirPath, entry.name), selectedPaths[0]))
    : undefined;
  const editKind = fileEditKind(editEntry);
  const selectionSummary = useMemo(() => {
    const summary = summarizeSelection(selectedEntries);
    const types = new Map<string, number>();
    for (const entry of selectedEntries) {
      types.set(entry.category, (types.get(entry.category) ?? 0) + 1);
    }
    return {
      ...summary,
      types: [...types.entries()].sort((a, b) => b[1] - a[1]),
    };
  }, [selectedEntries]);

  /**
   * 检查器空态用的目录上下文：只统计当前已加载/可见条目，不递归扫描。
   * 计算量是已有数组上的一次 reduce，且只在目录、筛选或视图变化时重算。
   */
  const inspectorDirectory = useMemo<InspectorDirectoryOverview | undefined>(() => {
    if (!renderInspector) return undefined;
    let files = 0;
    let dirs = 0;
    for (const entry of visibleEntries) {
      if (entry.kind === "dir") dirs += 1;
      else files += 1;
    }
    return {
      path: dirPath,
      viewMode: tab?.viewMode ?? "list",
      loadedCount: dirState?.listing?.length ?? visibleEntries.length,
      files,
      dirs,
      hasMore: Boolean(dirState?.hasMore),
      loading: Boolean(dirState?.loading),
      search: tab?.search?.trim() ?? "",
      filterActive: (tab?.filter ?? "all") !== "all",
    };
  }, [
    renderInspector,
    dirPath,
    tab?.viewMode,
    tab?.search,
    tab?.filter,
    dirState?.listing?.length,
    dirState?.loading,
    dirState?.hasMore,
    visibleEntries,
  ]);

  // 真实卷键预热：目录与选中项变化时批量取，拖拽默认效果只读缓存。
  useEffect(() => {
    void primeVolumeKeys([dirPath, ...selectedPaths]);
  }, [dirPath, selectedPaths]);

  /**
   * 选择 → 右侧预览目标。只上报「选中了什么」（纯函数，不读文件、不写 Store）；
   * 非活动窗格不上报，避免旧窗格的选择覆盖新活动窗格。
   * 目录轮询会周期性刷新 listing（对象身份变化），这里用签名字符串去重，
   * 避免每 4 秒把同一个选择重新推给面板。
   */
  const previewSignatureRef = useRef("");
  /** 上次上报的可见列表（字段级比较，排序/过滤/隐藏变化时强制重报）。 */
  const previewEntriesRef = useRef<readonly FsEntry[] | null>(null);
  useEffect(() => {
    if (!isActivePane) {
      previewSignatureRef.current = "";
      previewEntriesRef.current = null;
      return;
    }
    if (!onPreviewSelectionChange) return;
    const snapshot = buildPreviewSelection(selectedPaths, visibleEntries, paneId, dirPath);
    const entriesChanged = !sameVisibleOrder(previewEntriesRef.current, visibleEntries);
    const signature = [
      snapshot.target?.path ?? "",
      // 版本（size / modifiedMs）参与签名：外部改写文件后，路径不变也要重新上报。
      snapshot.target ? revisionKey(snapshot.target.revision) : "",
      snapshot.summary.count,
      snapshot.summary.files,
      snapshot.summary.dirs,
      snapshot.summary.bytes,
      snapshot.summary.folder?.path ?? "",
      snapshot.summary.folder ? revisionKey(revisionOf(snapshot.summary.folder.path, snapshot.summary.folder.entry)) : "",
    ].join("|");
    if (signature === previewSignatureRef.current && !entriesChanged) return;
    previewSignatureRef.current = signature;
    previewEntriesRef.current = visibleEntries;
    onPreviewSelectionChange(snapshot);
  }, [isActivePane, selectedPaths, visibleEntries, paneId, dirPath, onPreviewSelectionChange]);

  // ── 拖拽悬停解析（应用内拖拽，仅本窗格命中时上报）────────────────────
  const computeZone = useCallback(
    (x: number, y: number, payloadKind: "tabs" | "files" | "pane"): FwDropZone | null => {
      const el = paneRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;

      // 布局编辑模式：落点只有「区域中心 = 交换位置」，不参与文件/标签命中。
      if (payloadKind === "pane") return { type: "pane-swap", paneId };

      const bar = tabbarRef.current;
      const barRect = bar?.getBoundingClientRect();
      // 标签栏优先：拖到标签栏表示「并入这个区域的标签栏 / 调整标签顺序」，
      // 不应被上边缘分栏抢走（旧实现顶边 26px 覆盖了整条标签栏，语义冲突）。
      if (payloadKind === "tabs" && bar && barRect && y >= barRect.top && y <= barRect.bottom) {
        const tabs = bar.querySelectorAll<HTMLElement>("[data-fw-tab]");
        let index = tabs.length;
        for (let i = 0; i < tabs.length; i += 1) {
          const r = tabs[i].getBoundingClientRect();
          if (x < r.left + r.width / 2) {
            index = i;
            break;
          }
        }
        return { type: "tabbar", paneId, index };
      }

      if (payloadKind === "tabs") {
        // 命中带按比例放大（22%，上限 160px；窄窗格仍有 40px 兜底），中心区保留稳定区域；
        // 旧实现固定 26px，窄窗格里几乎不可能命中，用户只能靠把手拖拽。
        const bandX = Math.min(Math.max(40, rect.width * 0.22), 160);
        const bandY = Math.min(Math.max(32, rect.height * 0.22), 160);
        const left = x - rect.left;
        const right = rect.right - x;
        const top = y - rect.top;
        const bottom = rect.bottom - y;
        const horizontal = Math.min(left, right);
        const vertical = Math.min(top, bottom);
        // 先判断更近的水平边，再判断垂直边：取距离最近的一侧，避免四角同时命中时抖动。
        if (horizontal <= bandX && horizontal <= vertical) {
          return { type: "edge", paneId, edge: left <= right ? "left" : "right" };
        }
        if (vertical <= bandY) {
          return { type: "edge", paneId, edge: top <= bottom ? "top" : "bottom" };
        }
        return { type: "center", paneId, dir: dirPath };
      }
      // 文件拖拽：目录行优先，其次窗格中心（当前目录）。
      if (!dirPath) return null;
      const dragPaths = (): string[] => {
        const p = getFwDragState().payload;
        return p && p.kind === "files" ? p.paths : [];
      };
      const under = document.elementFromPoint(x, y);
      const row = under?.closest<HTMLElement>("[data-fw-path]");
      if (row?.dataset.fwKind === "dir") {
        const target = row.dataset.fwPath ?? "";
        return validateFileDrop(dragPaths(), target)
          ? { type: "folder", paneId, path: target }
          : null;
      }
      return validateFileDrop(dragPaths(), dirPath)
        ? { type: "center", paneId, dir: dirPath }
        : null;
    },
    [paneId, dirPath],
  );

  useEffect(() => {
    return subscribeFwDrag((fw) => {
      if (!fw.payload) {
        // 协调器会话结束（finish/cancel/Esc/失焦/离开文档）：候选指针一并回收，
        // 避免取消后残留的 pointerdown 候选在下次悬停移动时被误判成新拖拽。
        dragCandidate.current = null;
        pendingClick.current = null;
        if (lastZoneRef.current) {
          lastZoneRef.current = null;
          onHoverZone(null);
        }
        return;
      }
      // 命中按协调器最新坐标计算；仅变化时上报，杜绝每次移动整树重渲染。
      const zone = computeZone(fw.x, fw.y, fw.payload.kind);
      if (sameZone(zone, lastZoneRef.current)) return;
      lastZoneRef.current = zone;
      // 悬停到未打开的目录行/另一窗格目录时，先预热目标卷键；否则缓存未命中
      // 会按安全默认显示“复制”，与实际同卷移动不一致。
      if (zone?.type === "folder") void primeVolumeKeys([zone.path]);
      else if (zone?.type === "center") void primeVolumeKeys([zone.dir]);
      // 订阅回调内更新 hover 是允许的（签名不变时协调器不会再广播）——
      // 旧实现无条件 emit 造成订阅者→emit→订阅者的无限递归（P0 缺陷）。
      // 目标窗格算出合法落点后，源/其他窗格会在同一轮广播里算出 null；
      // 协调器只允许当前落点拥有者清除它，忽略时应同步保留面板层 dropHint，
      // 否则 UI 仍会显示“目标无效”（右→左方向缺陷）。
      const applied = updateFwHover(zone, paneId);
      if (!applied) return;
      onHoverZone(zone);
    });
  }, [computeZone, onHoverZone]);

  // ── 拖拽起点（阈值触发）────────────────────────────────────────────
  const beginDragCandidate = (
    e: ReactPointerEvent,
    entry: FsEntry | null,
    tabId: string | null,
    paneDrag = false,
  ) => {
    if (e.button !== 0) return;
    pendingClick.current = null;
    // 布局编辑模式只允许「拖动整个区域」，文件与标签拖拽全部暂停，避免争抢命中区域。
    if (layoutEditMode && !paneDrag) return;
    dragCandidate.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, entry, tabId, paneDrag };
    gestureRef.current = paneDrag ? "file-drag-pending" : "file-drag-pending";
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const cand = dragCandidate.current;
      if (!cand || cand.pointerId !== e.pointerId || isFwDragging()) return;
      if (Math.hypot(e.clientX - cand.x, e.clientY - cand.y) < DRAG_THRESHOLD_PX) return;
      dragCandidate.current = null;
      pendingClick.current = null;
      gestureRef.current = "file-drag-active";
      if (cand.paneDrag) {
        startFwDrag({ kind: "pane", fromPaneId: paneId }, e.clientX, e.clientY, e);
      } else if (cand.tabId) {
        startFwDrag({ kind: "tabs", tabIds: [cand.tabId], fromPaneId: paneId, paths: [] }, e.clientX, e.clientY, e);
      } else if (cand.entry && !layoutEditMode) {
        const clicked = joinPath(dirPath, cand.entry.name);
        const paths = selectedSet.has(clicked) && selectedPaths.length > 0 ? [...selectedPaths] : [clicked];
        startFwDrag({ kind: "files", paths, fromPaneId: paneId }, e.clientX, e.clientY, e);
      }
    };
    const onUp = (e: PointerEvent) => {
      const pending = pendingClick.current;
      const pointerId = pending?.pointerId ?? dragCandidate.current?.pointerId;
      if (e.button !== 0 || (pointerId !== undefined && pointerId !== e.pointerId)) return;
      pendingClick.current = null;
      dragCandidate.current = null;
      gestureRef.current = "idle";
      if (pending) {
        const current = store.getState().selection[paneId]?.paths ?? [];
        if (!current.includes(pending.path)) return;
        const next = pending.action === "selectOnly" ? [pending.path] : current.filter((p) => p !== pending.path);
        store.getState().setSelection(paneId, next, next[0] ?? null);
      }
    };
    // pointercancel / 窗口失焦在协调器会话建立前就可能发生；与 onUp 不同，
    // 取消时保留按下前的选区。
    const onCancel = () => {
      dragCandidate.current = null;
      pendingClick.current = null;
      gestureRef.current = "idle";
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
    };
  }, [dirPath, layoutEditMode, paneId, selectedPaths, selectedSet, store]);

  // ── 选择 ────────────────────────────────────────────────────────────
  const onEntryPointerDown = (e: ReactPointerEvent, entry: FsEntry, _index: number) => {
    store.getState().setActivePane(paneId);
    const path = joinPath(dirPath, entry.name);
    setFocusedPath(path);
    beginDragCandidate(e, entry, null);
    // store 与渲染快照理论上同步；多选拖拽起始时以非空的一侧为准，
    // 避免极短窗口内 selection 被其它 pointer 事件短暂清空后把整组选择折叠成单项。
    const stored = store.getState().selection[paneId]?.paths ?? [];
    const current = stored.length > 0 ? stored : selectedPaths;
    if (e.ctrlKey || e.metaKey) {
      if (current.includes(path)) {
        // 已选项的 Ctrl 点击先不取消：若用户拖动则整组参与；真正点击（pointerup）时才移除。
        if (e.button === 0) pendingClick.current = { path, pointerId: e.pointerId, action: "remove" };
        return;
      }
      store.getState().setSelection(paneId, [...current, path], path);
    } else if (e.shiftKey && current.length > 0) {
      const anchor = selection?.anchor ?? current[0];
      const aIdx = visibleEntries.findIndex((x) => joinPath(dirPath, x.name) === anchor);
      const bIdx = visibleEntries.findIndex((x) => joinPath(dirPath, x.name) === path);
      if (aIdx >= 0 && bIdx >= 0) {
        const [lo, hi] = aIdx < bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
        const range = visibleEntries.slice(lo, hi + 1).map((x) => joinPath(dirPath, x.name));
        store.getState().setSelection(paneId, range, anchor);
        return;
      }
      store.getState().setSelection(paneId, [path], path);
    } else if (!current.includes(path)) {
      store.getState().setSelection(paneId, [path], path);
    } else if (e.button === 0 && current.length > 1) {
      pendingClick.current = { path, pointerId: e.pointerId, action: "selectOnly" };
    }
  };

  const onBodyPointerDown = (e: ReactPointerEvent) => {
    const target = e.target as HTMLElement;
    store.getState().setActivePane(paneId);
    if (target.closest("[data-fw-path]")) return;
    // 空白点击的“清空选择”延迟到 pointerup：FileList 需要先用 5px 阈值判断
    // 这是普通点击还是框选，不能在 pointerdown 就抹掉基准选择。
  };

  const onBlankClick = () => {
    store.getState().setActivePane(paneId);
    store.getState().clearSelection(paneId);
    setFocusedPath(null);
  };

  const onMarqueeChange = useCallback(
    (payload: {
      phase: "start" | "preview" | "commit" | "cancel";
      paths: string[];
      ctrlKey: boolean;
      shiftKey: boolean;
    }) => {
      if (payload.phase === "start") {
        const current = store.getState().selection[paneId];
        marqueeBaseRef.current = {
          paths: [...(current?.paths ?? [])],
          anchor: current?.anchor ?? null,
        };
        return;
      }
      if (payload.phase === "cancel") {
        const base = marqueeBaseRef.current;
        marqueeBaseRef.current = null;
        skipSelectionScrollRef.current = true;
        if (base) {
          store.getState().setSelection(paneId, base.paths, base.anchor);
          setFocusedPath(base.anchor ?? base.paths[0] ?? null);
        }
        return;
      }
      const base = marqueeBaseRef.current?.paths ?? [];
      const mode: MarqueeSelectionMode = payload.ctrlKey ? "toggle" : payload.shiftKey ? "add" : "replace";
      const merged = mergeMarqueeSelection(base, payload.paths, mode);
      const anchor =
        payload.shiftKey && marqueeBaseRef.current?.anchor
          ? marqueeBaseRef.current.anchor
          : (payload.paths[0] ?? null);
      store.getState().setSelection(paneId, merged, anchor);
      if (payload.phase === "commit") {
        marqueeBaseRef.current = null;
        skipSelectionScrollRef.current = true;
        setFocusedPath(payload.paths[0] ?? anchor ?? merged[0] ?? null);
      }
    },
    [paneId, store],
  );

  const onEntryActivate = (entry: FsEntry) => {
    const path = joinPath(dirPath, entry.name);
    if (entry.kind === "dir") {
      store.getState().openInPane(paneId, path, "replace");
      return;
    }
    void fsOpen(path).catch((e) => {
      showToast(t("fw.error.openFailed", { error: errorMessage(e) }), { kind: "error" });
    });
  };

  // ── 键盘焦点与范围选择（活动窗格；不抢占输入框/对话框）───────────────
  useEffect(() => {
    if (!pageActive || layoutEditMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || hasOverlay("dialog")) return;
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.closest('[role="menu"]') ||
          target.isContentEditable)
      ) {
        return;
      }
      if (store.getState().activePaneId !== paneId || isFwDragging()) return;
      const key = e.key;
      if (key === "Enter" && target instanceof Element && target.closest('button, a[href], [role="button"]')) return;
      if (key === "Escape") {
        // 全局 Escape 已负责清空选区；这里同步退出 roving focus，
        // 避免无选择时仍残留一圈「像已选中」的键盘焦点轮廓。
        setFocusedPath(null);
        return;
      }
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(key)) {
        return;
      }
      if (!visibleEntries.length) return;
      const currentPath =
        focusedPath ??
        selection?.anchor ??
        selectedPaths[0] ??
        null;
      let currentIndex = currentPath
        ? visibleEntries.findIndex((entry) => joinPath(dirPath, entry.name) === currentPath)
        : -1;
      if (currentIndex < 0) currentIndex = 0;
      const view = tab?.viewMode ?? "list";

      if (key === "Enter") {
        const entry = visibleEntries[currentIndex];
        if (!entry) return;
        e.preventDefault();
        setFocusedPath(joinPath(dirPath, entry.name));
        onEntryActivate(entry);
        return;
      }

      const nextIndex = groupedGridRows && (key === "ArrowUp" || key === "ArrowDown")
        ? moveBetweenGroupRows(groupedGridRows, currentIndex, key === "ArrowDown" ? 1 : -1)
        : moveFocusIndex(currentIndex, key, visibleEntries.length, view, gridCols);
      const next = visibleEntries[nextIndex];
      if (!next) return;
      e.preventDefault();
      const nextPath = joinPath(dirPath, next.name);
      setFocusedPath(nextPath);
      // Ctrl+方向只移动焦点；Shift+方向扩展选择；普通方向替换为单选。
      if (e.shiftKey && !(e.ctrlKey || e.metaKey)) {
        const anchor = selection?.anchor ?? currentPath ?? nextPath;
        let anchorIndex = visibleEntries.findIndex((entry) => joinPath(dirPath, entry.name) === anchor);
        if (anchorIndex < 0) anchorIndex = currentIndex;
        const [lo, hi] = anchorIndex < nextIndex ? [anchorIndex, nextIndex] : [nextIndex, anchorIndex];
        const range = visibleEntries.slice(lo, hi + 1).map((entry) => joinPath(dirPath, entry.name));
        store.getState().setSelection(paneId, range, anchor);
      } else if (!(e.ctrlKey || e.metaKey)) {
        store.getState().setSelection(paneId, [nextPath], nextPath);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    pageActive,
    layoutEditMode,
    paneId,
    focusedPath,
    selection?.anchor,
    selectedPaths,
    visibleEntries,
    groupedGridRows,
    dirPath,
    tab?.viewMode,
    gridCols,
    store,
    onEntryActivate,
  ]);

  // ── 文件操作 ────────────────────────────────────────────────────────
  const refreshBoth = useCallback((targets: string[]) => {
    useFilesWorkspaceStore.getState().notifyDirsChanged(targets);
  }, []);

  const deleteScope = JSON.stringify([store.getState().stateKey, projectIdentity, paneId, tab?.tabId, dirPath]);
  const { remember: rememberUndoDelete, canUndo: canUndoDelete, undo: undoDelete } = useUndoFileDelete(
    paneId, deleteScope, pageActive && !layoutEditMode, refreshBoth,
  );

  const requestDelete = useCallback((paths: string[], permanent: boolean, preview?: PendingOp["deletePreview"]) => {
    if (!paths.length || !pageActive || layoutEditMode || !dirPath || (preview && !samePath(preview.dir, dirPath))) {
      return false;
    }
    setDialog({ kind: "delete", paths: [...paths], permanent, deleteScope, deletePreview: preview });
    return true;
  }, [pageActive, layoutEditMode, dirPath, deleteScope]);
  useEffect(() => {
    if (!pageActive || layoutEditMode) return;
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<FwEventDetailMap["requestDelete"]>).detail;
      if (detail?.paneId !== paneId || store.getState().activePaneId !== paneId) return;
      if (requestDelete(detail.paths, detail.permanent, detail.preview)) event.preventDefault();
    };
    window.addEventListener(FW_EVENT.requestDelete, onRequest);
    return () => window.removeEventListener(FW_EVENT.requestDelete, onRequest);
  }, [pageActive, layoutEditMode, paneId, requestDelete, store]);
  useEffect(() => {
    setDialog((value) => value?.kind === "delete" && (value.deleteScope !== deleteScope || !pageActive || layoutEditMode)
      ? null : value);
  }, [deleteScope, pageActive, layoutEditMode]);

  const doDelete = useCallback(
    async (paths: string[], permanent: boolean) => {
      const op = startOperation("file", "workspace_delete", {
        component: "文件工作区",
        metadata: { count: paths.length },
      });
      try {
        op.stage("job");
        // 删除走统一任务服务：IPC 立即返回任务快照，进度/取消由
        // `OperationQueueBar` 展示；这里等待终态只为刷新缓存与给出一句结果。
        const job = await fsDeleteJobStart(paths, permanent, op.id);
        registerFileJob(job);
        // 删除任务必须等终态并读取逐项报告：没有报告就无法确认哪些路径真的成功，
        // 因而绝不按「任务结束」清空整个选择集合。
        const { job: final, report } = await finishFileJob(job.id);
        refreshBoth(paths.map((p) => parentOf(p) ?? "").filter(Boolean));
        const { outcome, succeeded } = showDeleteJobOutcome({
          effect: permanent ? "deletePermanent" : "deleteRecycle",
          job: final,
          report,
          requestedPaths: paths,
          t,
          showToast,
        });
        // 三个删除入口共用同一规则：只移除报告明确成功、且仍属于原请求的路径。
        store.getState().removePathsFromSelections(succeeded);
        if (!permanent && succeeded.length > 0) {
          const directories = [...new Set(succeeded.map((path) => parentOf(path) ?? ""))].filter(Boolean);
          if (directories.some((directory) => samePath(directory, dirPath))) rememberUndoDelete(final, directories);
        }
        if (outcome === "ok") {
          op.success({ metadata: { total: job.total } });
        } else {
          op.fail(
            { code: final?.failures[0]?.code ?? "FS_OP_CANCELLED", message: t("fw.queue.unfinished") },
            { stage: "job", severity: "WARN" },
          );
        }
        return succeeded;
      } catch (e) {
        if (!isLogged(e as object)) op.fail(e, { stage: "ipc" });
        showToast(errorMessage(e), { kind: "error" });
        return [];
      }
    },
    [dirPath, refreshBoth, rememberUndoDelete, showToast, store, t],
  );

  const submitDialog = async () => {
    if (!dialog || dialog.kind === "delete" || dialogBusyRef.current) return;
    const name = dialogInput.trim();
    if (!name) return;
    const pending = dialog;
    const source = pending.source;
    const current = store.getState();
    const sourceTab = source && current.panes[source.paneId]?.tabs.find((item) => item.tabId === source.tabId);
    if (!source || pending.projectIdentity !== projectIdentityRef.current || current.stateKey !== source.stateKey || !sourceTab || !samePath(sourceTab.path, source.dir)) {
      setDialogError(t("fw.menu.transferContextChanged"));
      return;
    }
    dialogBusyRef.current = true;
    setDialogBusy(true);
    setDialogError(null);
    const epochAtSubmit = createRevealEpoch.current;
    const staysInSource = (state: ReturnType<typeof store.getState>) => {
      const currentPane = state.panes[source.paneId];
      const activeTab = currentPane?.tabs.find((item) => item.tabId === currentPane.activeTabId);
      return state.stateKey === source.stateKey && state.activePaneId === source.paneId &&
        activeTab?.tabId === source.tabId && samePath(activeTab.path, source.dir);
    };
    let leftSource = pending.kind === "newFile" && !staysInSource(current);
    // Track intermediate tab/directory changes too; comparing only the final path misses away/back.
    const stopWatchingCreate = pending.kind === "newFile"
      ? store.subscribe((state) => { leftSource ||= !staysInSource(state); })
      : undefined;
    try {
      let createdPath: string | undefined;
      if (pending.kind === "newDir") await fsCreateDir(source.dir, name);
      else if (pending.kind === "newFile") createdPath = await fsCreateFile(source.dir, name);
      else if (pending.path) {
        await fsRename(pending.path, name);
        // 原作用域仍有效才重映射标签，避免把后台完成结果写进后来打开的项目。
        if (store.getState().stateKey === source.stateKey) {
          store.getState().remapTabPaths(pending.path, joinPath(parentOf(pending.path) ?? "", name));
          store.getState().clearSelection(source.paneId);
        }
      }
      refreshBoth([pending.kind === "rename" ? parentOf(pending.path ?? "") ?? source.dir : source.dir]);
      if (createdPath && !leftSource && staysInSource(store.getState()) && menuAvailableRef.current &&
          createRevealEpoch.current === epochAtSubmit && pending.projectIdentity === projectIdentityRef.current &&
          samePath(parentOf(createdPath) ?? "", source.dir)) {
        enqueueSavedPathFeedback({
          paneId: source.paneId, tabId: source.tabId, dir: source.dir, paths: [createdPath],
          workspaceScope: source.stateKey, projectIdentity: pending.projectIdentity, createEpoch: epochAtSubmit,
        });
      }
      setDialog((value) => value === pending ? null : value);
      showToast(t(pending.kind === "rename" ? "fw.report.renamed" : "fw.report.created", { name }), { kind: "success" });
    } catch (e) {
      // 失败保留原始输入与目标，允许用户修改名称后重试。
      setDialogError(errorMessage(e));
    } finally {
      stopWatchingCreate?.();
      dialogBusyRef.current = false;
      setDialogBusy(false);
    }
  };

  const openSelected = () => {
    const entry = selectedEntries.length === 1 ? selectedEntries[0] : null;
    if (entry) onEntryActivate(entry);
  };

  const requestDeleteSelected = () => {
    // 与右键删除共用确认对话框；先快照选区，避免对话框关闭后菜单归零影响确认。
    if (!selectedPaths.length) return;
    requestDelete(selectedPaths, false);
  };

  const putSelectionOnClipboard = (mode: "copy" | "cut") => {
    if (!selectedPaths.length) return;
    setFwClipboard({ mode, paths: [...selectedPaths], sourcePaneId: paneId });
    showToast(
      t(mode === "copy" ? "fw.report.clipCopy" : "fw.report.clipCut", {
        count: selectedPaths.length,
      }),
      { kind: "info" },
    );
  };

  const closeProps = () => {
    propsRequestRef.current += 1;
    setPropsData(null);
  };

  const openProps = async (path: string) => {
    const request = ++propsRequestRef.current;
    try {
      const [stat] = await fsStat([path]);
      if (request === propsRequestRef.current) setPropsData(stat ?? null);
    } catch (e) {
      if (request === propsRequestRef.current) showToast(errorMessage(e), { kind: "error" });
    }
  };

  const sendToShelf = async (paths: string[]) => {
    try {
      const result = await shelfAddPaths(paths, "reference", "manual", null);
      showToast(t("fw.report.toShelf", { count: result.added.length }), { kind: "success" });
    } catch (e) {
      showToast(errorMessage(e), { kind: "error" });
    }
  };

  /** 选中上下文：跨窗格操作走面板统一目标选择器/冲突处理，不在窗格内另造 IPC。 */
  const requestCrossPane = (effect: "copy" | "move", paths = selectedPaths, target?: FileMenuTransferTarget, source?: FileMenuSource) => {
    if (!paths.length) return;
    window.dispatchEvent(
      new CustomEvent(FW_EVENT.requestTransfer, {
        detail: { effect, paths: [...paths], sourcePaneId: paneId, ...(target ? { target } : {}), ...(source ? { source } : {}) },
      }),
    );
  };

  const copySelectedPaths = async (paths = selectedPaths) => {
    if (!paths.length) return;
    const ok = await copyText(paths.join("\r\n"));
    showToast(ok ? t("fw.quick.pathsCopied", { count: paths.length }) : t("fw.quick.copyFailed"), {
      kind: ok ? "success" : "error",
    });
  };

  const revealSelected = async (paths = selectedPaths) => {
    if (!paths.length) return;
    try {
      await fsReveal(paths[0]);
    } catch (e) {
      showToast(errorMessage(e), { kind: "error" });
    }
  };

  const previewSelected = (paths = selectedPaths) => {
    if (paths.length !== 1) return;
    window.dispatchEvent(
      new CustomEvent(FW_EVENT.preview, {
        detail: {
          paneId,
          path: paths[0],
          dir: dirPath,
          entries: visibleEntries.map((entry) => ({ ...entry })),
        },
      }),
    );
  };

  // Space 由面板统一识别（只在活动窗格触发），但面板不持有当前目录的可见条目；
  // 这里补齐 entries，避免预览监听器因 detail.entries 为空而丢弃事件。
  useEffect(() => {
    const onPreviewRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ paneId?: string; path?: string }>).detail;
      if (!detail || detail.paneId !== paneId) return;
      if (selectedPaths.length !== 1 || selectedPaths[0] !== detail.path) return;
      previewSelected();
    };
    window.addEventListener(FW_EVENT.previewRequest, onPreviewRequest);
    return () => window.removeEventListener(FW_EVENT.previewRequest, onPreviewRequest);
  }, [paneId, selectedPaths, visibleEntries]);

  const batchRenameSelected = (paths = selectedPaths) => {
    if (paths.length < 2) return;
    window.dispatchEvent(
      new CustomEvent(FW_EVENT.batchRename, { detail: { paneId, paths: [...paths] } }),
    );
  };

  const compareSelected = () => {
    window.dispatchEvent(
      new CustomEvent(FW_EVENT.compare, { detail: { paneId, paths: [...selectedPaths] } }),
    );
  };

  /**
   * 系统动作失败反馈（FW-SYS-001）：原始错误已由 `invokeCommand` 归属（markLogged），
   * 只有未被归属的错误才补一条诊断；展示文案可翻译，但**不重新包装原始 Error**，
   * 否则会丢失归属标记并重复记录同一故障（R2）。
   */
  const recordSystemActionFailure = useCallback(
    (actionName: string, error: unknown, display: string): void => {
      if (!isLogged(error as object)) {
        logEvent({
          level: "ERROR",
          module: "fileWorkspace",
          action: "system_action",
          event: "system-action-failed",
          status: "failed",
          component: "文件工作区",
          message: `${actionName}失败`,
          metadata: { error: errorMessage(error) },
        });
      }
      showToast(t("fw.error.systemAction", { action: actionName, error: display }), {
        kind: "error",
      });
    },
    [showToast, t],
  );

  /**
   * 系统集成动作统一出口（FW-SYS-001）：不吞异常。
   * 失败转可读 toast；不改变 Rust 侧路径校验语义。
   */
  const runFileSystemAction = useCallback(
    (actionName: string, action: () => Promise<unknown>): void => {
      void (async () => {
        try {
          await action();
        } catch (e) {
          recordSystemActionFailure(actionName, e, errorMessage(e));
        }
      })();
    },
    [recordSystemActionFailure],
  );

  /** 终端展示名：建议项与错误文案共用同一份映射，避免两处各写一套。 */
  const terminalLabel = useCallback(
    (kind: TerminalKind): string => {
      const meta = TERMINAL_SUGGESTIONS.find((item) => item.terminal === kind);
      return meta ? t(meta.labelKey) : kind;
    },
    [t],
  );

  /**
   * 终端启动失败文案。Rust 返回稳定码 `FS_TERMINAL_NOT_INSTALLED:<kind>` /
   * `FS_TERMINAL_LAUNCH_FAILED:<kind>` / `FS_TERMINAL_UNC_UNSUPPORTED:cmd` /
   * `FS_TERMINAL_PATH_*`；未识别的错误原样透出（不吞异常、不伪造成功）。
   */
  const describeTerminalError = useCallback(
    (error: unknown, kind?: TerminalKind): string => {
      const raw = errorMessage(error);
      if (raw.includes("FS_TERMINAL_NOT_INSTALLED")) {
        return t("fw.terminal.notInstalled", {
          terminal: kind ? terminalLabel(kind) : t("fw.address.wt"),
        });
      }
      if (raw.includes("FS_TERMINAL_UNC_UNSUPPORTED")) {
        return t("fw.terminal.uncUnsupported");
      }
      if (raw.includes("FS_TERMINAL_PATH_NOT_FOUND")) {
        return t("fw.terminal.pathNotFound");
      }
      if (raw.includes("FS_TERMINAL_PATH_DENIED")) {
        return t("fw.terminal.pathDenied");
      }
      if (raw.includes("FS_TERMINAL_PATH_UNAVAILABLE")) {
        return t("fw.terminal.pathUnavailable");
      }
      if (raw.includes("FS_TERMINAL_LAUNCH_FAILED")) {
        return kind
          ? t("fw.terminal.launchFailed", { terminal: terminalLabel(kind) })
          : t("fw.terminal.launchFailedDefault");
      }
      return raw;
    },
    [t, terminalLabel],
  );

  /**
   * 启动终端（目标由调用方固定：当前窗格目录或单个条目）。
   * 失败保留原始 Error 的归属标记，只翻译展示文案，不再 throw 新 Error。
   */
  const launchTerminalAt = useCallback(
    async (target: string, kind?: TerminalKind): Promise<boolean> => {
      try {
        // 不传 kind 时保持旧调用形状（args 中不出现 undefined），默认策略由 Rust 决定。
        if (kind === undefined) await fsOpenTerminal(target);
        else await fsOpenTerminal(target, kind);
        return true;
      } catch (error) {
        recordSystemActionFailure(
          t("fw.menu.openTerminal"),
          error,
          describeTerminalError(error, kind),
        );
        return false;
      }
    },
    [describeTerminalError, recordSystemActionFailure, t],
  );

  /**
   * 从地址栏执行终端命令：编辑态保持到启动结果返回。
   * 成功才关闭；失败保留输入与行内提示，用户可直接重试。
   */
  const runAddressTerminal = useCallback(
    async (kind: TerminalKind): Promise<void> => {
      if (addressPendingRef.current) return;
      const token = addressEditTokenRef.current;
      const snapshot = store.getState();
      const tabId = snapshot.panes[paneId]?.activeTabId ?? null;
      const scopeKey = snapshot.stateKey;
      addressPendingRef.current = true;
      setAddressPending(true);
      setAddressError(null);
      try {
        await fsOpenTerminal(dirPath, kind);
        if (token !== addressEditTokenRef.current) return;
        if (store.getState().stateKey !== scopeKey) return;
        if (store.getState().panes[paneId]?.activeTabId !== tabId) return;
        setPathEdit(null);
        setSuggestDismissed(false);
      } catch (error) {
        // 失败的归属与文案交给统一出口；保留原始错误标记，只展示一次。
        recordSystemActionFailure(
          t("fw.menu.openTerminal"),
          error,
          describeTerminalError(error, kind),
        );
      } finally {
        if (token === addressEditTokenRef.current) {
          addressPendingRef.current = false;
          setAddressPending(false);
        }
      }
    },
    [dirPath, describeTerminalError, paneId, recordSystemActionFailure, store, t],
  );

  /**
   * 地址栏提交事务（R2）：
   * 路径意图先在 `validateFolderPath` 做只读可用性校验，**成功后才** `openInPane`；
   * 失败保留输入、原目录、选择、历史与最近目录。异步期间同一窗格只允许一次提交，
   * 结果返回时 paneId / tabId / 工作区作用域 / 编辑身份任一变化都丢弃，不落状态。
   */
  const submitAddressInput = useCallback(async (): Promise<void> => {
    if (addressPendingRef.current) return;
    const raw = pathEdit ?? "";
    const intent = classifyAddressInput(raw, dirPath);
    if (intent.kind === "invalid") {
      if (intent.reason !== "empty") setAddressError(intent.reason);
      return;
    }
    if (intent.kind === "open-terminal") {
      await runAddressTerminal(intent.terminal);
      return;
    }
    if (intent.kind === "noop") {
      closeAddressEdit();
      return;
    }
    if (intent.kind === "navigate-up") {
      closeAddressEdit();
      store.getState().navigate(paneId, "up");
      return;
    }

    const snapshot = store.getState();
    const tabId = snapshot.panes[paneId]?.activeTabId ?? null;
    const scopeKey = snapshot.stateKey;
    const token = addressEditTokenRef.current;
    addressPendingRef.current = true;
    setAddressPending(true);
    setAddressError(null);
    try {
      const result = await validateFolderPath(intent.path);
      if (token !== addressEditTokenRef.current) return;
      const current = store.getState();
      if (current.stateKey !== scopeKey) return;
      if (current.panes[paneId]?.activeTabId !== tabId) return;
      if (result.status !== "ok") {
        const reason =
          result.status === "invalid"
            ? mapFolderReason(result.reason)
            : "unreadable";
        setAddressError(reason);
        return;
      }
      if (!current.openInPane(paneId, result.path, "replace")) {
        // 校验成功后仍失败：只可能是窗格/标签已消失，保留输入，不伪造导航。
        setAddressError("open-failed");
        return;
      }
      setPathEdit(null);
      setAddressError(null);
      setSuggestDismissed(false);
    } catch {
      if (token !== addressEditTokenRef.current) return;
      setAddressError("unreadable");
    } finally {
      if (token === addressEditTokenRef.current) {
        addressPendingRef.current = false;
        setAddressPending(false);
      }
    }
  }, [
    closeAddressEdit,
    dirPath,
    paneId,
    pathEdit,
    runAddressTerminal,
    store,
  ]);

  // ── 打开文件夹（原生选择器 / 路径 / 最近 / 固定 / 项目根）──────────────
  const reportPickFailure = (result: Extract<PickFolderResult, { status: "invalid" }>) => {
    switch (result.reason) {
      case "notFound":
        showToast(t("fw.pick.notFound", { path: result.path }), { kind: "error" });
        break;
      case "notDir":
        showToast(t("fw.pick.notDir", { path: result.path }), { kind: "error" });
        break;
      case "denied":
        showToast(t("fw.pick.denied", { path: result.path }), { kind: "error" });
        break;
      case "unreachable":
        showToast(t("fw.pick.unreachable", { path: result.path }), { kind: "error" });
        break;
      case "invalid":
        showToast(t("fw.pick.invalidPath", { path: result.path }), { kind: "error" });
        break;
      default:
        showToast(
          t("fw.pick.unreadable", { path: result.path, error: result.message ?? "" }),
          { kind: "error" },
        );
    }
  };

  const openIntoPane = (path: string, mode: "newTab" | "replace" = "newTab") => {
    const ok = store.getState().openInPane(paneId, path, mode);
    if (!ok) {
      showToast(t("fw.pane.tabLimit", { max: MAX_TABS_PER_PANE }), { kind: "warning" });
    }
    return ok;
  };

  const openRecentDirectory = async (path: string) => {
    const source = namingSource();
    if (!source) return;
    const request = ++recentNavigationRef.current;
    const addressToken = addressEditTokenRef.current;
    const result = await validateFolderPath(path);
    if (request !== recentNavigationRef.current || addressToken !== addressEditTokenRef.current) return;
    const current = namingSource();
    if (!current || current.stateKey !== source.stateKey || current.tabId !== source.tabId
      || !samePath(current.dir, source.dir)) return;
    if (result.status === "invalid") {
      reportPickFailure(result);
    } else if (result.status === "ok") {
      openIntoPane(result.path, "replace");
    }
  };

  const browseAndOpen = async () => {
    const initial = store.getState();
    const sourcePane = initial.panes[paneId];
    if (!menuAvailableRef.current || !sourcePane) return;
    const sourceTabId = sourcePane.activeTabId;
    const sourcePath = sourcePane.tabs.find((item) => item.tabId === sourceTabId)?.path ?? "";
    cancelBrowseRef.current?.();

    // 监听在途切换，而不只比较最终值：切走再切回也不能恢复旧选择。
    const unsubscribe = store.subscribe((state) => {
      const nextPane = state.panes[paneId];
      const nextPath = nextPane?.tabs.find((item) => item.tabId === sourceTabId)?.path ?? "";
      if (state.stateKey !== initial.stateKey || !nextPane ||
          nextPane.activeTabId !== sourceTabId || nextPath !== sourcePath) {
        cancel();
      }
    });
    const cancel = () => {
      unsubscribe();
      if (cancelBrowseRef.current === cancel) cancelBrowseRef.current = null;
    };
    cancelBrowseRef.current = cancel;
    let result: Awaited<ReturnType<typeof pickFolder>>;
    try {
      result = await pickFolder({
        title: t("fw.dialog.openFolder"),
        defaultPath: sourcePath || projectRoot || undefined,
      });
      if (cancelBrowseRef.current !== cancel) return;
    } finally {
      cancel();
    }
    if (result.status === "cancelled") return; // 取消：不改标签、不改布局
    if (result.status === "invalid") {
      reportPickFailure(result);
      return;
    }
    openIntoPane(result.path, "newTab");
  };

  const requestClosePane = () => {
    const result = store.getState().closePane(paneId);
    if (result.status === "closed") return;
    if (result.reason === "capacity" || result.reason === "structure") {
      const s = store.getState();
      setClosePrompt({
        tabs: s.panes[paneId]?.tabs ?? [],
        unplaced: result.tabs,
        targetPaneId: result.targetPaneId,
        capacity: result.capacity,
      });
      return;
    }
    showToast(
      result.reason === "lastPane" ? t("fw.pane.closeLast") : t("fw.pane.closeFailed"),
      { kind: "warning" },
    );
  };

  const resolveClosePrompt = (mode: "stash" | "discard") => {
    const result = store.getState().closePane(paneId, { mode });
    setClosePrompt(null);
    if (result.status === "closed") {
      if (result.stashedTabs > 0) {
        showToast(t("fw.pane.closeStashed", { count: result.stashedTabs }), { kind: "info" });
      }
      return;
    }
    showToast(t("fw.pane.closeFailed"), { kind: "error" });
  };

  // ── 右键菜单 ────────────────────────────────────────────────────────
  /**
   * 系统剪贴板是否有可粘贴文件（FW-FILE-005）：只在右键菜单打开瞬间探测一次
   * （无事件/无轮询）。null=尚未探测（乐观可用）；false=确认无文件（菜单粘贴置灰）。
   * 内部剪贴板非空时无论探测结果如何都可粘贴。
   */
  const [sysFilesHint, setSysFilesHint] = useState<boolean | null>(null);
  const sysFilesProbeRef = useRef(0);
  const probeSysFiles = () => {
    const probe = ++sysFilesProbeRef.current;
    setSysFilesHint(null);
    try {
      void clipboardReadFilesForPaste()
        .then((result) => { if (probe === sysFilesProbeRef.current) setSysFilesHint(Boolean(result)); })
        .catch(() => { if (probe === sysFilesProbeRef.current) setSysFilesHint(null); });
    } catch {
      setSysFilesHint(null);
    }
  };
  // 粘贴菜单项可用性：内部剪贴板非空，或系统侧可能/确认有文件（未知时乐观可用）。
  const pasteMenuEnabled = Boolean(fwClipboard) || sysFilesHint !== false;
  const menuPathIndex = useRef<{ dir: string; listing: readonly FsEntry[]; paths: Set<string> } | null>(null);
  const indexMenuListing = (dir: string, listing: readonly FsEntry[]) => {
    const previous = menuPathIndex.current;
    if (previous?.listing === listing && previous.dir === dir) return previous.paths;
    const paths = new Set(listing.map((item) => normalizePath(joinPath(dir, item.name)).toLowerCase()));
    menuPathIndex.current = { dir, listing, paths };
    return paths;
  };

  const captureMenu = (e: ReactMouseEvent, entry: FsEntry | null) => {
    const current = store.getState();
    const source = namingSource();
    if (!source) return;
    const paths = [...(current.selection[paneId]?.paths ?? [])];
    const target = e.target as HTMLElement;
    const listedPaths = indexMenuListing(source.dir, dirState?.listing ?? []);
    const focusTarget = target.closest<HTMLElement>("[data-fw-path]") ?? bodyRef.current;
    // 文件行沿用列表 roving focus；临时 -1 只用于菜单关闭后的程序式恢复。
    if (focusTarget && !focusTarget.hasAttribute("tabindex")) focusTarget.tabIndex = -1;
    const targets = Object.entries(current.panes).flatMap(([targetPaneId, item]) => {
      const targetTab = item.tabs.find((candidate) => candidate.tabId === item.activeTabId);
      return targetPaneId !== paneId && targetTab?.path ? [{
        kind: "pane" as const, paneId: targetPaneId, tabId: targetTab.tabId,
        dir: targetTab.path, label: tabTitle(targetTab),
      }] : [];
    });
    setEmptyMenu(null);
    setMenu({ id: ++menuSessionRef.current, x: e.clientX, y: e.clientY, source, projectIdentity, entry: entry ? { ...entry } : null,
      selection: paths, targets, focusTarget,
      knownPaths: paths.filter((path) => listedPaths.has(normalizePath(path).toLowerCase())),
    });
  };

  const onEntryContextMenu = (e: ReactMouseEvent, entry: FsEntry) => {
    e.preventDefault();
    e.stopPropagation();
    const path = joinPath(dirPath, entry.name);
    const current = store.getState().selection[paneId]?.paths ?? [];
    if (!current.includes(path)) store.getState().setSelection(paneId, [path], path);
    setFocusedPath(path);
    store.getState().setActivePane(paneId);
    probeSysFiles();
    captureMenu(e, entry);
  };

  /** 空白菜单保留选区，但所有目录动作只使用 source.dir。 */
  const openBlankContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    store.getState().setActivePane(paneId);
    probeSysFiles();
    captureMenu(e, null);
  };
  const onBodyContextMenu = (e: ReactMouseEvent) => {
    if ((e.target as HTMLElement).closest("[data-fw-path]")) return;
    openBlankContextMenu(e);
  };
  const onEmptyContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    store.getState().setActivePane(paneId);
    setMenu(null);
    setEmptyMenu({ x: e.clientX, y: e.clientY });
  };

  const menuIsCurrent = (context: FileMenuContext) => {
    const current = store.getState();
    const source = context.source;
    const currentPane = current.panes[source.paneId];
    const currentTab = currentPane?.tabs.find((item) => item.tabId === source.tabId);
    if (!menuAvailableRef.current || context.projectIdentity !== projectIdentityRef.current || current.stateKey !== source.stateKey || current.activePaneId !== source.paneId ||
      currentPane?.activeTabId !== source.tabId || !currentTab || !samePath(currentTab.path, source.dir)) return false;
    const paths = current.selection[source.paneId]?.paths ?? [];
    if (paths.length !== context.selection.length || paths.some((path, index) => path !== context.selection[index])) return false;
    if (context.targets.some((target) => {
      const targetPane = current.panes[target.paneId];
      const targetTab = targetPane?.tabs.find((item) => item.tabId === target.tabId);
      return targetPane?.activeTabId !== target.tabId || !targetTab || !samePath(targetTab.path, target.dir);
    })) return false;
    const listing = getDirState(source.dir, currentTab.showHidden).listing;
    if (!listing) return true;
    const listedPaths = indexMenuListing(source.dir, listing);
    return context.knownPaths.every((path) => listedPaths.has(normalizePath(path).toLowerCase()));
  };

  useEffect(() => {
    if (!menu) {
      menuPathIndex.current = null;
      return;
    }
    const invalidate = () => { if (!menuIsCurrent(menu)) setMenu(null); };
    invalidate();
    return store.subscribe(invalidate);
  }, [menu, store]);
  useEffect(() => {
    if (menu && (!pageActive || layoutEditMode || !menuIsCurrent(menu))) setMenu(null);
    if (!pageActive || layoutEditMode) setEmptyMenu(null);
  }, [menu, pageActive, layoutEditMode, workspaceScope, projectIdentity, dirState?.listing]);
  useEffect(() => {
    setEmptyMenu(null);
  }, [workspaceScope, projectIdentity, activeTabId, dirPath, isActivePane]);

  const exportingSystemFiles = useRef(false);
  const exportSystemFiles = async (paths: string[]) => {
    if (exportingSystemFiles.current) return;
    exportingSystemFiles.current = true;
    try {
      const result = await exportPathsToSystemClipboard([...paths]);
      switch (result.status) {
        case "written":
          if (result.copied < result.requested) {
            showToast(t("fw.menu.copySystemFilesPartial", { count: result.copied, total: result.requested }), { kind: "warning" });
          } else {
            showToast(t("fw.menu.copySystemFilesDone", { count: result.copied }), { kind: "success" });
          }
          break;
        case "tooMany":
          showToast(t("fw.menu.copySystemFilesTooMany", { limit: result.limit }), { kind: "error" });
          break;
        case "protectedPath":
          showToast(t("fw.menu.copySystemFilesProtected"), { kind: "error" });
          break;
        case "changed":
          showToast(t("fw.menu.copySystemFilesChanged"), { kind: "error" });
          break;
        case "busy":
          showToast(t("fw.menu.copySystemFilesBusy"), { kind: "warning" });
          break;
        case "timeout":
          showToast(t("fw.menu.copySystemFilesTimeout"), { kind: "warning" });
          break;
        case "unsupported":
          showToast(t("fw.menu.copySystemFilesUnsupported"), { kind: "warning" });
          break;
        case "writeFailed":
          showToast(t("fw.menu.copySystemFilesWriteFailed"), { kind: "error" });
          break;
        case "invalidPath":
        case "unavailablePath":
        case "empty":
          showToast(t("fw.menu.copySystemFilesSelectionChanged"), { kind: "error" });
          break;
        default:
          showToast(t("fw.menu.copySystemFilesFailed"), { kind: "error" });
      }
    } catch {
      showToast(t("fw.menu.copySystemFilesFailed"), { kind: "error" });
    } finally {
      exportingSystemFiles.current = false;
    }
  };

  const windowsNewContext = pageActive && !layoutEditMode && menu && !menu.entry ? menu : null;
  const { items: windowsNewItems, status: windowsNewStatus } = useWindowsNewMenu(
    windowsNewContext?.id, windowsNewContext?.source.dir, refreshBoth,
  );
  const menuItems = useMemo(() => {
    if (!menu || !tab) return [];
    const context = menu;
    const paths = [...context.selection];
    const source = context.source;
    const entryPath = context.entry ? joinPath(source.dir, context.entry.name) : source.dir;
    const target = context.entry?.kind === "dir" ? entryPath : source.dir;
    const guard = (action: () => unknown) => () => {
      if (!menuIsCurrent(context)) {
        setMenu(null);
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return;
      }
      action();
    };
    return buildFileContextMenu({
      context, tab, t, pasteEnabled: pasteMenuEnabled,
      cutCount: fwClipboard?.mode === "cut" ? fwClipboard.paths.length : 0,
      systemExportSupported: supportsExplorerFileExport(), systemExportBusy: exportingSystemFiles.current,
      compareEnabled: totalPanes > 1,
      canUndoDelete,
      archiveItems: archive.menuItems(paths, source, context.entry?.kind === "file"),
      windowsNewItems,
      windowsNewStatus,
      actions: {
        undoDelete: guard(undoDelete),
        open: guard(() => context.entry?.kind === "dir" ? store.getState().openInPane(paneId, entryPath, "replace")
          : runFileSystemAction(t("fw.menu.open"), () => fsOpen(entryPath))),
        openWith: guard(() => runFileSystemAction(t("fw.menu.openWith"), () => fsOpenWith(entryPath))),
        preview: guard(() => previewSelected(paths)),
        clipboard: (mode) => guard(() => {
          setFwClipboard({ mode, paths, sourcePaneId: source.paneId });
          showToast(t(mode === "copy" ? "fw.report.clipCopy" : "fw.report.clipCut", { count: paths.length }), { kind: "info" });
        })(),
        exportSystem: guard(() => void exportSystemFiles(paths)),
        copyText: (text) => guard(() => void copyText(text).then((ok) => showToast(ok
          ? t("fw.menu.copyTextSuccess", { count: context.entry ? paths.length : 1 }) : t("fw.quick.copyFailed"), { kind: ok ? "success" : "error" })))(),
        transfer: (effect, destination) => guard(() => requestCrossPane(effect, paths, destination, source))(),
        rename: guard(() => openNameDialog("rename", context.entry?.name ?? "", entryPath, source)),
        batchRename: guard(() => batchRenameSelected(paths)),
        compare: guard(() => window.dispatchEvent(new CustomEvent(FW_EVENT.compare, { detail: { paneId: source.paneId, paths } }))),
        shelf: guard(() => void sendToShelf(paths)),
        terminal: (kind) => guard(() => void launchTerminalAt(target, kind))(),
        reveal: guard(() => runFileSystemAction(t("fw.menu.reveal"), () => fsReveal(entryPath))),
        details: guard(() => void openProps(entryPath)),
        nativeProps: guard(() => runFileSystemAction(t("fw.menu.nativeProps"), () => fsShowProperties(entryPath))),
        delete: (permanent) => guard(() => requestDelete(paths, permanent))(),
        paste: guard(() => window.dispatchEvent(new CustomEvent(FW_EVENT.transferTo, { detail: { targetDir: context.entry ? entryPath : source.dir } }))),
        cancelCut: guard(clearFwClipboard),
        create: (template) => guard(() => createFromTemplate(template, source))(),
        refresh: guard(() => void refreshActiveDir()),
        patchTab: (patch) => guard(() => store.getState().patchTab(source.paneId, source.tabId, patch))(),
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, tab, fwClipboard, sysFilesHint, locale, t, refreshActiveDir, launchTerminalAt, archive.status, archive.dialog.pending, canUndoDelete, undoDelete, requestDelete, windowsNewItems, windowsNewStatus]);

  // ── 面包屑 ──────────────────────────────────────────────────────────
  const crumbs = useMemo(() => breadcrumbSegments(dirPath), [dirPath]);
  /**
   * 面包屑自适应（2026-11-29 验收补充）：容器宽度足以容纳全部段落时显示完整路径，
   * 放不下才按既有规则折叠中段（窄窗格行为不变）。宽度来自 ResizeObserver 实测；
   * 未测量（0）时沿用旧的按段数规则，不回退任何既有收纳。
   */
  const [crumbsWidth, setCrumbsWidth] = useState(0);
  const crumbsInnerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = crumbsInnerRef.current;
    if (!el) return;
    const measure = () => setCrumbsWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pathEdit]);
  const crumbView = useMemo(() => pickCrumbView(crumbs, crumbsWidth), [crumbs, crumbsWidth]);
  const canBack = tab ? tab.historyIndex > 0 : false;
  const canForward = tab ? tab.historyIndex < tab.history.length - 1 : false;
  const canUp = Boolean(parentOf(dirPath));

  // Store 先移除窗格，布局树随后卸载此组件。
  if (!pane) return null;

  /** 空态菜单项：真·空窗格的顶部「更多」与右键共用同一份定义；
   *  有标签但无目录（空白标签）时不含「关闭空窗格」，关闭走标签自身的 x。 */
  const emptyPaneMenuItems = [
    {
      key: "browseFolder",
      label: t("fw.pane.browseFolder"),
      icon: <FolderOpen size={13} />,
      onSelect: () => void browseAndOpen(),
    },
    {
      key: "inputPath",
      label: t("fw.pane.inputPath"),
      icon: <FolderPlus size={13} />,
      onSelect: () =>
        window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: paneId })),
    },
    ...(pane.tabs.length === 0
      ? [
          {
            key: "closeEmptyPane",
            label: t("fw.pane.closeEmptyPane"),
            icon: <X size={13} />,
            disabled: totalPanes <= 1,
            onSelect: () => {
              store.getState().closeEmptyPane(paneId);
            },
          },
        ]
      : []),
  ];

  /** 单个标签：正常窗格与空白标签态共用，保证 Tooltip 与关闭入口一致。 */
  const renderTab = (item: FolderTab) => (
    <div
      key={item.tabId}
      role="tab"
      aria-selected={item.tabId === pane.activeTabId}
      data-fw-tab={item.tabId}
      className={`fw-tab${item.tabId === pane.activeTabId ? " is-active" : ""}`}
      onPointerDown={(e) => {
        store.getState().setActiveTab(paneId, item.tabId);
        beginDragCandidate(e, null, item.tabId);
      }}
      onDoubleClick={() => store.getState().duplicateTabInPane(paneId, item.tabId)}
      onAuxClick={(e) => {
        if (e.button === 1) store.getState().closeTab(paneId, item.tabId);
      }}
    >
      <span
        className="fw-tab-label"
        data-tip={`${tabTitle(item)}\n${item.openedPath}`}
        title={item.openedPath}
      >
        {tabTitle(item)}
      </span>
      <button
        type="button"
        className="fw-tab-close"
        aria-label={t("fw.tab.close", { name: tabTitle(item) })}
        onClick={(e) => {
          e.stopPropagation();
          store.getState().closeTab(paneId, item.tabId);
        }}
      >
        <X size={11} aria-hidden="true" />
      </button>
    </div>
  );

  const paneHeader = (
    <div className="fw-pane-header">
      <div className="fw-pane-tabbar" ref={tabbarRef} role="tablist" aria-label={t("fw.tabs.aria")}>
        {pane.tabs.map(renderTab)}
        {dirPath && (
          <button
            type="button"
            className="fw-tab-add"
            aria-label={t("fw.tab.new")}
            data-tip={t("fw.tab.new")}
            onClick={() => window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: paneId }))}
          >
            <Plus size={13} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="fw-pane-tabbar-actions">
        {pane.tabs.length === 0 && (
          <DropdownMenu
            menuLabel={t("fw.pane.more")}
            placement="bottom-end"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="fw-icon-btn"
                aria-haspopup="menu"
                aria-expanded={expanded}
                aria-label={t("fw.pane.more")}
                data-tip={t("fw.pane.more")}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <MoreHorizontal size={14} aria-hidden="true" />
              </button>
            )}
            items={emptyPaneMenuItems}
          />
        )}
        <button
          type="button"
          className="fw-icon-btn"
          aria-label={t("fw.pane.close")}
          data-tip={t(totalPanes <= 1 ? "fw.pane.closeLast" : "fw.pane.close")}
          disabled={totalPanes <= 1}
          onClick={requestClosePane}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  );

  const closePaneDialog = (
    <Dialog
      open={closePrompt !== null}
      onClose={() => setClosePrompt(null)}
      title={t("fw.dialog.closePaneTitle")}
      size="sm"
      ariaLabel={t("fw.dialog.closePaneTitle")}
      footer={
        <>
          <button type="button" className="btn" onClick={() => resolveClosePrompt("stash")}>
            {t("fw.dialog.closePaneStash", { count: closePrompt?.unplaced.length ?? 0 })}
          </button>
          <button type="button" className="btn danger" onClick={() => resolveClosePrompt("discard")}>
            {t("fw.dialog.closePaneDiscard")}
          </button>
          <button type="button" className="btn" onClick={() => setClosePrompt(null)}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      {closePrompt && (
        <div className="fw-close-prompt">
          <p>
            {t("fw.dialog.closePaneBody", {
              count: closePrompt.tabs.length,
              max: closePrompt.capacity,
              unplaced: closePrompt.unplaced.length,
            })}
          </p>
          <ul className="fw-tab-list">
            {closePrompt.tabs.map((item) => (
              <li key={item.tabId} title={item.path}>
                {tabTitle(item)}
              </li>
            ))}
          </ul>
          {closePrompt.unplaced.length > 0 && (
            <p className="fw-close-warn">
              {t("fw.dialog.closePaneUnplaced", { count: closePrompt.unplaced.length })}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );

  // ── 空窗格（未打开目录）─────────────────────────────────────────────
  if (!tab || !dirPath) {
    const chip = (path: string) => (
      <button
        key={path}
        type="button"
        className="fw-empty-chip"
        onClick={() => openIntoPane(path, "newTab")}
        title={path}
      >
        <FolderOpen size={12} aria-hidden="true" />
        <span>{basename(path) || path}</span>
      </button>
    );
    const pinnedOnly = pinnedDirs.slice(0, 4);
    const recentOnly = recentDirs
      .filter((p) => !pinnedOnly.some((x) => x.toLowerCase() === p.toLowerCase()))
      .slice(0, 4);
    return (
      <section
        ref={paneRef}
        className={`fw-pane fw-pane-blank${isActivePane ? " is-active" : ""}${layoutEditMode ? " is-edit" : ""}`}
        data-fw-pane-id={paneId}
        aria-label={t("fw.pane.blankAria")}
      >
        {layoutEditMode && (
          <EditHandle paneId={paneId} onPointerDown={(e) => beginDragCandidate(e, null, null, true)} />
        )}
        {paneHeader}
        <div className={`fw-pane-body${stackInspector ? " is-inspector-stacked" : ""}`} ref={bodyRef}>
          <div className="fw-pane-content">
            <div className="fw-empty-pane" onContextMenu={onEmptyContextMenu}>
              <span className="fw-empty-icon" aria-hidden="true">
                <FolderOpen size={26} strokeWidth={1.4} />
              </span>
              <h3 className="fw-empty-title">{t("fw.pane.noDir")}</h3>
              <p className="fw-empty-hint">{t("fw.pane.emptyHint")}</p>
              <div className="fw-empty-actions">
                <button type="button" className="btn sm primary" onClick={() => void browseAndOpen()}>
                  <FolderOpen size={13} aria-hidden="true" />
                  {t("fw.pane.browseFolder")}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: paneId }))}
                >
                  {t("fw.pane.inputPath")}
                </button>
              </div>
              {pinnedOnly.length > 0 && (
                <div className="fw-empty-group">
                  <span className="fw-empty-label">{t("fw.pane.pinnedDirs")}</span>
                  <div className="fw-empty-chips">{pinnedOnly.map(chip)}</div>
                </div>
              )}
              {recentOnly.length > 0 && (
                <div className="fw-empty-group">
                  <span className="fw-empty-label">{t("fw.pane.recentDirs")}</span>
                  <div className="fw-empty-chips">{recentOnly.map(chip)}</div>
                </div>
              )}
              {projectRoot && (
                <div className="fw-empty-group">
                  <span className="fw-empty-label">{t("fw.pane.projectRoot")}</span>
                  <div className="fw-empty-chips">{chip(projectRoot)}</div>
                </div>
              )}
              <p className="fw-empty-drop">{t("fw.pane.dropFolderHint")}</p>
            </div>
          </div>
          {renderInspector ? renderInspector(bodyWidth, undefined, stackInspector) : null}
        </div>
        <div className="fw-pane-status">
          <span className="fw-status-count">{t("fw.status.noDir")}</span>
        </div>
        {closePaneDialog}
        {/* 空态右键菜单：与正常目录的 menu 分离，避免两套菜单互相污染 */}
        {emptyMenu && (
          <FreeMenu
            key={`empty:${emptyMenu.x}:${emptyMenu.y}`}
            x={emptyMenu.x}
            y={emptyMenu.y}
            menuLabel={t("fw.pane.blankAria")}
            items={emptyPaneMenuItems}
            onClose={() => setEmptyMenu(null)}
          />
        )}
        {dropHint && <DropPreview zone={dropHint} />}
      </section>
    );
  }

  // 分页停滞（hasMore=true 但 nextOffset 未推进）属于非阻断状态：列表保留已加载部分，
  // 用顶部警示条提示，不进 dirError 阻断面板。
  const pagingStalled = dirState?.error === PAGING_STALLED;
  const watchPagingOverlap = dirState?.error === DIR_WATCH_PAGING_OVERLAP;
  const watchPagingInvalidated = dirState?.watchPagingInvalidated ?? watchPagingOverlap;
  const dirError =
    !pagingStalled &&
    (dirState?.error === "DIR_MISSING" || (Boolean(dirState?.error) && !dirState?.listing));

  // 达到前端安全上限：非阻断，保留已加载条目并提供完整搜索入口。
  const limitReached = Boolean(dirState?.limitReached || dirState?.error === DIR_LOAD_LIMIT);
  const searchRunning = (filterActive && !!dirPath && !searchDirState) ||
    (needsFullDirSearch && paneSearch.status !== "completed" && paneSearch.status !== "failed");
  const searchIncomplete =
    needsFullDirSearch &&
    paneSearch.status === "completed" &&
    (paneSearch.truncated || paneSearch.failedDirs > 0);
  const searchFailed = needsFullDirSearch && paneSearch.status === "failed";
  const usingStaleSearchListing = !needsFullDirSearch && Boolean(dirState?.listing && dirState.error);
  const noMatchMayBeIncomplete = searchIncomplete || usingStaleSearchListing || (!needsFullDirSearch && Boolean(dirState?.skippedUnreadable));
  const unfilteredCount = dirState?.listing?.length ?? 0;
  const searchSettled = !filterActive || !needsFullDirSearch || paneSearch.status === "completed";
  const clearFilters = () =>
    store.getState().patchTab(paneId, tab.tabId, { search: "", filter: "all" });
  // 分页入口独立于结果列表：空结果/筛选无命中时仍必须能继续加载。
  const pagingEntry =
    dirState?.hasMore && !limitReached && !watchPagingInvalidated ? (
      <button
        type="button"
        className="fw-load-more"
        disabled={dirState.loading}
        onClick={() => loadMore(dirPath, showHidden)}
      >
        {dirState.loading ? t("nav.loading") : t("fw.status.loadMore")}
      </button>
    ) : null;

  return (
    <section
      ref={paneRef}
      className={`fw-pane${isActivePane ? " is-active" : ""}${layoutEditMode ? " is-edit" : ""}`}
      data-fw-pane-id={paneId}
      data-fw-accept={dirPath}
      aria-label={t("fw.pane.aria", { path: dirPath })}
    >
      {/* 布局编辑模式：顶部简洁拖动把手（普通模式不出现，避免与文件/标签拖拽争抢） */}
      {layoutEditMode && (
        <EditHandle paneId={paneId} onPointerDown={(e) => beginDragCandidate(e, null, null, true)} />
      )}
      {paneHeader}

      {/* 导航工具栏 */}
      <div className="fw-pane-toolbar">
        <div className="fw-navbtns">
          <button type="button" className="fw-icon-btn" aria-label={t("fw.pane.back")} disabled={!canBack} onClick={() => store.getState().navigate(paneId, "back")}>
            <ArrowLeft size={14} aria-hidden="true" />
          </button>
          <button type="button" className="fw-icon-btn" aria-label={t("fw.pane.forward")} disabled={!canForward} onClick={() => store.getState().navigate(paneId, "forward")}>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
          <button type="button" className="fw-icon-btn" aria-label={t("fw.pane.up")} disabled={!canUp} onClick={() => store.getState().navigate(paneId, "up")}>
            <ArrowUp size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`fw-icon-btn fw-refresh-btn${refreshing ? " is-refreshing" : ""}`}
            aria-label={t("fw.pane.refresh")}
            aria-busy={refreshing}
            data-tip={refreshing ? t("fw.refresh.refreshing") : t("fw.pane.refresh")}
            onClick={() => void refreshActiveDir()}
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
        </div>

        <div
          className="fw-crumbs"
          data-fw-address-drop=""
          data-drop-active={dropHint?.type === "center" && dropHint.addressBar ? "true" : undefined}
          role="navigation"
          aria-label={t("fw.pane.crumbsAria")}
        >
          {pathEdit !== null ? (
            <>
              <input
                ref={pathInputRef}
                className="fw-path-input"
                value={pathEdit}
                autoFocus
                aria-label={t("fw.pane.pathAria")}
                aria-invalid={addressError !== null}
                role="combobox"
                aria-expanded={addressSuggestions.length > 0}
                aria-controls={addressSuggestions.length > 0 ? `${paneId}-path-suggest` : undefined}
                aria-activedescendant={
                  addressSuggestions.length > 0
                    ? `${paneId}-path-suggest-${addressSuggestions[suggestIndex]?.terminal ?? "none"}`
                    : undefined
                }
                onChange={(e) => {
                  setPathEdit(e.target.value);
                  setAddressError(null);
                  setSuggestDismissed(false);
                  setSuggestIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const picked = addressSuggestions[suggestIndex];
                    // 建议层可见时 Enter 执行高亮项（02 §2.3），否则按输入意图分流。
                    if (picked) void runAddressTerminal(picked.terminal);
                    else void submitAddressInput();
                    return;
                  }
                  if (e.key === "Escape") {
                    // 第一次 Escape 只收起建议层，再次才取消编辑（02 §2.3）。
                    if (addressSuggestions.length > 0) {
                      setSuggestDismissed(true);
                      return;
                    }
                    closeAddressEdit();
                    return;
                  }
                  if (e.key === "ArrowDown" && addressSuggestions.length > 0) {
                    e.preventDefault();
                    setSuggestIndex((index) => (index + 1) % addressSuggestions.length);
                    return;
                  }
                  if (e.key === "ArrowUp" && addressSuggestions.length > 0) {
                    e.preventDefault();
                    setSuggestIndex(
                      (index) => (index - 1 + addressSuggestions.length) % addressSuggestions.length,
                    );
                  }
                }}
                onBlur={(e) => {
                  // Switching to Explorer to start a drag must not discard the visible destination.
                  // Invalidate pending keyboard navigation without clearing the cross-window draft.
                  if (!e.relatedTarget && !document.hasFocus()) invalidateAddressEdit();
                  else closeAddressEdit();
                }}
              />
              {(addressError || addressPending || addressSuggestions.length > 0) && (
                <div
                  className={`fw-path-pop${addressError ? " is-error" : ""}${
                    addressPending && !addressError ? " is-pending" : ""
                  }`}
                  id={`${paneId}-path-suggest`}
                  role={addressError ? "alert" : addressPending ? "status" : "listbox"}
                  aria-busy={addressPending || undefined}
                  aria-label={t("fw.address.suggestionsAria")}
                  data-testid="fw-path-pop"
                >
                  {addressError ? (
                    <div className="fw-path-pop-error">
                      {t(ADDRESS_ERROR_KEYS[addressError])}
                    </div>
                  ) : addressPending ? (
                    <div className="fw-path-pop-pending">{t("fw.address.checking")}</div>
                  ) : (
                    addressSuggestions.map((item, index) => (
                      <button
                        key={item.terminal}
                        id={`${paneId}-path-suggest-${item.terminal}`}
                        type="button"
                        role="option"
                        aria-selected={index === suggestIndex}
                        className={`fw-path-pop-item${index === suggestIndex ? " is-active" : ""}`}
                        // 按下时阻止默认行为：输入框不失焦，建议层不会在 click 前被卸载。
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setSuggestIndex(index)}
                        onClick={() => void runAddressTerminal(item.terminal)}
                      >
                        <span className="fw-path-pop-name">{t(item.labelKey)}</span>
                        <span className="fw-path-pop-hint">
                          {t("fw.address.terminalHint", { dir: dirPath })}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </>
          ) : (
            <div
              ref={crumbsInnerRef}
              className="fw-crumbs-inner"
              role="presentation"
              onClick={() => beginAddressEdit(dirPath)}
              title={dirPath}
            >
              {crumbView.mode === "full" ? (
                crumbs.map((seg, i) => (
                  <span key={seg.path} className="fw-crumb-wrap">
                    {i > 0 && <ChevronRight size={11} aria-hidden="true" className="fw-crumb-sep" />}
                    <button
                      type="button"
                      className="fw-crumb"
                      data-tip={seg.path}
                      onClick={(e) => {
                        e.stopPropagation();
                        store.getState().openInPane(paneId, seg.path, "replace");
                      }}
                    >
                      {seg.name}
                    </button>
                  </span>
                ))
              ) : (
                <>
                  <button
                    type="button"
                    className="fw-crumb"
                    data-tip={crumbs[0].path}
                    onClick={(e) => {
                      e.stopPropagation();
                      store.getState().openInPane(paneId, crumbs[0].path, "replace");
                    }}
                  >
                    {crumbs[0].name}
                  </button>
                  <ChevronRight size={11} aria-hidden="true" className="fw-crumb-sep" />
                  <span className="fw-crumb-ellipsis">…</span>
                  {crumbView.segments.slice(1).map((seg) => (
                    <span key={seg.path} className="fw-crumb-wrap">
                      <ChevronRight size={11} aria-hidden="true" className="fw-crumb-sep" />
                      <button
                        type="button"
                        className="fw-crumb"
                        data-tip={seg.path}
                        onClick={(e) => {
                          e.stopPropagation();
                          store.getState().openInPane(paneId, seg.path, "replace");
                        }}
                      >
                        {seg.name}
                      </button>
                    </span>
                  ))}
                </>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="fw-icon-btn"
          aria-label={t("fw.menu.copyCurrentPath")}
          data-tip={t("fw.menu.copyCurrentPath")}
          onClick={() => void copySelectedPaths([dirPath])}
        >
          <ClipboardCopy size={13} aria-hidden="true" />
        </button>

        {/* 路径历史：地址栏最近跳转过的目录；与导航后退历史（FolderTab.history）不同，
            这里记录的是用户实际访问过的路径，可一键回到。 */}
        {recentDirs.length > 0 && (
          <DropdownMenu
            menuLabel={t("fw.pane.recentDirs")}
            placement="bottom-start"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="fw-icon-btn fw-history-trigger"
                aria-haspopup="menu"
                aria-expanded={expanded}
                aria-label={t("fw.pane.recentDirs")}
                data-tip={t("fw.pane.recentDirs")}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <History size={13} aria-hidden="true" />
              </button>
            )}
            items={[
              ...recentDirs
                .filter((path) => !samePath(path, dirPath))
                .map((path) => ({
                  key: path,
                  label: basename(path) || path,
                  description: path,
                  onSelect: () => void openRecentDirectory(path),
                })),
              { key: "sep-history", separator: true },
              {
                key: "clear-history",
                label: t("common.clear"),
                danger: true,
                onSelect: () => store.getState().clearRecentDirs(),
              },
            ]}
          />
        )}

        <button
          type="button"
          className={`fw-icon-btn fw-filter-trigger${(tab.filter ?? "all") !== "all" ? " is-on" : ""}`}
          aria-label={t("fw.filter.toggle")}
          aria-expanded={filterOpen}
          data-tip={t("fw.filter.toggle")}
          onClick={() => setFilterOpen((value) => !value)}
        >
          <Filter size={13} aria-hidden="true" />
        </button>

        <div className="fw-searchbox">
          <Search size={12} aria-hidden="true" />
          <input
            ref={searchInputRef}
            value={tab.search}
            placeholder={t("fw.pane.searchTip")}
            aria-label={t("fw.pane.searchAria")}
            onChange={(e) => store.getState().patchTab(paneId, tab.tabId, { search: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape" && tab.search) {
                e.stopPropagation();
                store.getState().patchTab(paneId, tab.tabId, { search: "" });
              }
            }}
          />
          {tab.search && (
            <button
              type="button"
              className="fw-icon-btn"
              aria-label={t("common.clear")}
              onClick={() => store.getState().patchTab(paneId, tab.tabId, { search: "" })}
            >
              <X size={11} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="fw-view-switch" role="group" aria-label={t("fw.pane.viewMenu")}>
          <button
            type="button"
            className={`fw-view-switch-btn${tab.viewMode === "list" ? " is-active" : ""}`}
            aria-label={t("fw.pane.listView")}
            aria-pressed={tab.viewMode === "list"}
            data-tip={t("fw.pane.listView")}
            onClick={() => store.getState().patchTab(paneId, tab.tabId, { viewMode: "list" })}
          >
            <ListIcon size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`fw-view-switch-btn${tab.viewMode === "grid" ? " is-active" : ""}`}
            aria-label={t("fw.pane.gridView")}
            aria-pressed={tab.viewMode === "grid"}
            data-tip={t("fw.pane.gridView")}
            onClick={() => store.getState().patchTab(paneId, tab.tabId, { viewMode: "grid" })}
          >
            <LayoutGrid size={14} aria-hidden="true" />
          </button>
        </div>
        {tab.viewMode === "grid" && (
          <>
            <DropdownMenu
              menuLabel={t("fw.pane.gridDensity")}
              placement="bottom-end"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="fw-icon-btn fw-view-options-trigger"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("fw.pane.gridDensity")}
                  data-tip={t("fw.pane.gridDensity")}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <LayoutGrid size={13} aria-hidden="true" />
                  <ChevronDown size={10} aria-hidden="true" />
                </button>
              )}
              items={[
                {
                  key: "density-small",
                  label: t("fw.pane.viewGridSmall"),
                  description: t("fw.pane.viewGridSmallHint"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "small",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "small" }),
                },
                {
                  key: "density-medium",
                  label: t("fw.pane.viewGridMedium"),
                  description: t("fw.pane.viewGridMediumHint"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "medium",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "medium" }),
                },
                {
                  key: "density-large",
                  label: t("fw.pane.viewGridLarge"),
                  description: t("fw.pane.viewGridLargeHint"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "large",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "large" }),
                },
              ]}
            />
            <DropdownMenu
              menuLabel={t("fw.sort.menu")}
              placement="bottom-end"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="fw-icon-btn fw-sort-trigger"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("fw.sort.menu")}
                  data-tip={t("fw.sort.menu")}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <ArrowUpDown size={13} aria-hidden="true" />
                  <ChevronDown size={10} aria-hidden="true" />
                </button>
              )}
              items={[
                { key: "name", label: t("fw.sort.name"), radio: true, checked: tab.sortField === "name", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "name" }) },
                { key: "modified", label: t("fw.sort.modified"), radio: true, checked: tab.sortField === "modified", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "modified" }) },
                { key: "type", label: t("fw.sort.type"), radio: true, checked: tab.sortField === "type", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "type" }) },
                { key: "size", label: t("fw.sort.size"), radio: true, checked: tab.sortField === "size", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "size" }) },
                { key: "asc", label: t("fw.sort.asc"), radio: true, checked: tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: true }) },
                { key: "desc", label: t("fw.sort.desc"), radio: true, checked: !tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: false }) },
              ]}
            />
            {/* 窄窗格把两个低频菜单收进一个入口；宽窗格由 CSS 隐藏，不重复占据工具栏。 */}
            <DropdownMenu
              menuLabel={t("fw.pane.viewOptions")}
              placement="bottom-end"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="fw-icon-btn fw-narrow-view-trigger"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("fw.pane.viewOptions")}
                  data-tip={t("fw.pane.viewOptions")}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <SlidersHorizontal size={13} aria-hidden="true" />
                </button>
              )}
              items={[
                {
                  key: "narrow-density-small",
                  label: t("fw.pane.viewGridSmall"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "small",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "small" }),
                },
                {
                  key: "narrow-density-medium",
                  label: t("fw.pane.viewGridMedium"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "medium",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "medium" }),
                },
                {
                  key: "narrow-density-large",
                  label: t("fw.pane.viewGridLarge"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "large",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "large" }),
                },
                { key: "narrow-sep", separator: true },
                { key: "narrow-sort-name", label: t("fw.sort.name"), radio: true, checked: tab.sortField === "name", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "name" }) },
                { key: "narrow-sort-modified", label: t("fw.sort.modified"), radio: true, checked: tab.sortField === "modified", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "modified" }) },
                { key: "narrow-sort-type", label: t("fw.sort.type"), radio: true, checked: tab.sortField === "type", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "type" }) },
                { key: "narrow-sort-size", label: t("fw.sort.size"), radio: true, checked: tab.sortField === "size", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "size" }) },
                { key: "narrow-sort-asc", label: t("fw.sort.asc"), radio: true, checked: tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: true }) },
                { key: "narrow-sort-desc", label: t("fw.sort.desc"), radio: true, checked: !tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: false }) },
              ]}
            />
          </>
        )}
        <button
          type="button"
          className={`fw-icon-btn fw-hidden-toggle${tab.showHidden ? " is-on" : ""}`}
            aria-label={t("fw.pane.hiddenToggle")}
            aria-pressed={tab.showHidden}
            data-tip={t("fw.pane.hiddenToggle")}
            onClick={() => store.getState().patchTab(paneId, tab.tabId, { showHidden: !tab.showHidden })}
          >
            {tab.showHidden ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
          </button>
          <DropdownMenu
            menuLabel={t("fw.pane.more")}
            placement="bottom-end"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="fw-icon-btn"
                aria-haspopup="menu"
                aria-expanded={expanded}
                aria-label={t("fw.pane.more")}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <MoreHorizontal size={14} aria-hidden="true" />
              </button>
            )}
            items={[
              {
                key: "browseFolder",
                label: t("fw.pane.browseFolder"),
                icon: <FolderOpen size={13} />,
                onSelect: () => void browseAndOpen(),
              },
              {
                key: "openFolder",
                label: t("fw.pane.openFolderMore"),
                icon: <FolderPlus size={13} />,
                onSelect: () =>
                  window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: paneId })),
              },
              { key: "newDir", label: t("fw.menu.newFolder"), onSelect: () => createFromTemplate("folder") },
              { key: "newFile", label: t("fw.menu.newText"), onSelect: () => createFromTemplate("text") },
              { key: "newMarkdown", label: t("fw.menu.newMarkdown"), onSelect: () => createFromTemplate("markdown") },
              { key: "sep1", separator: true },
              { key: "dupTab", label: t("fw.tab.duplicate"), onSelect: () => store.getState().duplicateTabInPane(paneId, tab.tabId) },
              { key: "closeTab", label: t("fw.tab.closeCurrent"), onSelect: () => store.getState().closeTab(paneId, tab.tabId) },
              { key: "sep2", separator: true },
              { key: "splitLeft", label: t("fw.pane.splitLeft"), onSelect: () => store.getState().splitPane(paneId, "horizontal", null, "before") },
              { key: "splitH", label: t("fw.pane.splitRight"), onSelect: () => store.getState().splitPane(paneId, "horizontal") },
              { key: "splitUp", label: t("fw.pane.splitUp"), onSelect: () => store.getState().splitPane(paneId, "vertical", null, "before") },
              { key: "splitV", label: t("fw.pane.splitDown"), onSelect: () => store.getState().splitPane(paneId, "vertical") },
              { key: "swap", label: t("fw.pane.swap"), onSelect: () => store.getState().swapPane(paneId) },
              { key: "maximize", label: maximized ? t("fw.layout.restoreMax") : t("fw.layout.maximize"), onSelect: () => store.getState().toggleMaximize(paneId), disabled: totalPanes <= 1 },
              { key: "sep3", separator: true },
              { key: "closePane", label: t("fw.pane.closeRegion"), disabled: totalPanes <= 1, onSelect: requestClosePane },
            ]}
          />
      </div>

      {filterOpen && (
        <div className="fw-filter-bar" role="toolbar" aria-label={t("fw.filter.aria")}>
          {(["all", "folder", "image", "video", "audio", "doc", "sheet", "slide", "code", "archive", "large", "recent"] as FileFilter[]).map(
            (filter) => (
              <button
                key={filter}
                type="button"
                className={`fw-filter-chip${(tab.filter ?? "all") === filter ? " is-active" : ""}`}
                onClick={() => store.getState().patchTab(paneId, tab.tabId, { filter })}
              >
                {t(`fw.filter.${filter}`)}
              </button>
            ),
          )}
        </div>
      )}

      {/* 窗格主体：文件列表（左）+ 内嵌检查器（右）。检查器属于本目录窗格，
          不再作为工作区右侧的独立列；只有活动窗格拿到检查器实例。 */}
      <div className={`fw-pane-body${stackInspector ? " is-inspector-stacked" : ""}`} ref={bodyRef}>
        <div className="fw-pane-content">
          {/* 分页停滞警示：不阻断列表与已有操作，仅提示目录未读完、可刷新重试。 */}
          {pagingStalled && (
            <div className="fw-paging-stalled" role="status" aria-live="polite">
              <span className="fw-paging-stalled-text">{t("fw.status.pagingStalled")}</span>
              <button
                type="button"
                className="fw-paging-stalled-refresh"
                onClick={() => void refreshActiveDir()}
                data-tip={t("fw.pane.refresh")}
              >
                <RotateCcw size={12} aria-hidden="true" />
                {t("fw.menu.refresh")}
              </button>
            </div>
          )}

          {/* 完整目录搜索状态：进行中给进度与取消；不完整/失败如实提示，绝不静默截断。 */}
          {(searchRunning || searchIncomplete || searchFailed) && (
            <div className="fw-paging-stalled" role="status" aria-live="polite">
              <span className="fw-paging-stalled-text">
                {searchFailed
                  ? locale.startsWith("zh")
                    ? `搜索未完成：${paneSearch.error ?? ""}`
                    : `Search incomplete: ${paneSearch.error ?? ""}`
                  : searchRunning
                    ? locale.startsWith("zh")
                      ? `正在搜索完整目录… 已扫描 ${paneSearch.scanned.toLocaleString()} 项`
                      : `Searching the full folder… ${paneSearch.scanned.toLocaleString()} scanned`
                    : locale.startsWith("zh")
                      ? paneSearch.truncated
                        ? `搜索结果不完整：已达到 ${paneSearch.hitCount.toLocaleString()} 条上限或目录未读完，请缩小搜索范围`
                        : `搜索结果不完整：${paneSearch.failedDirs} 个目录读取失败`
                      : paneSearch.truncated
                        ? `Incomplete results: reached ${paneSearch.hitCount.toLocaleString()} limit or folder not fully read`
                        : `Incomplete results: ${paneSearch.failedDirs} folders failed to read`}
              </span>
              <button
                type="button"
                className="fw-paging-stalled-refresh"
                onClick={() => {
                  if (searchFailed) setPaneSearchRetry((value) => value + 1);
                  else clearFilters();
                }}
              >
                {searchFailed
                  ? t("common.retry")
                  : locale.startsWith("zh")
                    ? "取消搜索"
                    : "Cancel search"}
              </button>
            </div>
          )}

          {/* 达到前端安全上限：已加载内容保持不变，提供完整目录搜索入口。 */}
          {limitReached && (
            <div className="fw-paging-stalled" role="status" aria-live="polite">
              <span className="fw-paging-stalled-text">
                {locale.startsWith("zh")
                  ? `已加载 ${(dirState?.listing?.length ?? DIR_LOAD_MAX_ENTRIES).toLocaleString()} 项，达到前端安全上限；已加载内容保持不变，请用搜索查找其余文件。`
                  : `Loaded ${(dirState?.listing?.length ?? DIR_LOAD_MAX_ENTRIES).toLocaleString()} entries (frontend limit); loaded items are kept — use search for the rest.`}
              </span>
              <button
                type="button"
                className="fw-paging-stalled-refresh"
                onClick={() => searchInputRef.current?.focus()}
              >
                {locale.startsWith("zh") ? "搜索完整目录" : "Search this folder"}
              </button>
            </div>
          )}

          {/* 手动刷新失败：保留已有列表，行内给出错误与重试（不整块报错、不变空目录）。 */}
          {refreshNote?.kind === "error" && (
            <div className="fw-refresh-error" role="alert">
              <span className="fw-refresh-error-text">{t("fw.refresh.failed", { error: refreshNote.error })}</span>
              <button type="button" className="btn sm" onClick={() => void refreshActiveDir()}>
                {t("common.retry")}
              </button>
            </div>
          )}

          {/* 分页读取失败：列表保留已加载条目（与「确实没有结果」区分），提供重试。 */}
          {refreshNote?.kind !== "error" &&
            dirState?.listing &&
            dirState.error &&
            dirState.error !== PAGING_STALLED &&
            dirState.error !== DIR_LOAD_LIMIT && (
              <div className="fw-refresh-error" role="alert">
                <span className="fw-refresh-error-text">
                  {watchPagingOverlap
                    ? locale.startsWith("zh")
                      ? "分页刷新期间目录发生变化，已保留上次列表，请重新刷新目录。"
                      : "The folder changed while refreshing its pages. The previous list was kept; refresh the folder to try again."
                    : watchPagingInvalidated
                      ? t("fw.refresh.failed", { error: dirState.error })
                      : locale.startsWith("zh")
                        ? `加载更多失败：${dirState.error}`
                        : `Failed to load more: ${dirState.error}`}
                </span>
                <button
                  type="button"
                  className="btn sm"
                  disabled={dirState.loading}
                  onClick={() => {
                    // 分页失败继续翻页；首页/刷新失败才重新拉第一页。
                    if (dirState.hasMore && !watchPagingInvalidated) loadMore(dirPath, showHidden);
                    else void refreshActiveDir();
                  }}
                >
                  {t("common.retry")}
                </button>
              </div>
            )}

          {/* 内容区 */}
          {dirError ? (
            <div className="fw-body-error" role="alert">
              <p>{dirState?.error === "DIR_MISSING"
                ? t("fw.pane.dirMissing")
                : t("fw.pane.dirReadFailed", { error: dirState?.error ?? "" })}</p>
              <code className="fw-error-path">{dirPath}</code>
              <div className="fw-error-actions">
                <button type="button" className="btn sm" onClick={() => void refreshActiveDir()}>
                  {t("common.retry")}
                </button>
                {parentOf(dirPath) && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => store.getState().openInPane(paneId, parentOf(dirPath)!, "replace")}
                  >
                    {t("fw.pane.goParent")}
                  </button>
                )}
              </div>
            </div>
          ) : dirState?.loading && !dirState.listing ? (
            <div className="fw-body-loading" role="status" aria-label={t("nav.loading")} />
          ) : matchingEntries.length === 0 ? (
            // 真实空目录 / 搜索无结果与有文件的列表同属「目录内容区」：共用空白处右键
            // 处理函数，不另建菜单状态；否则 WebView2 原生右键菜单会接管空白区域。
            // 空态操作（features §15.6）：空目录给 新建文件夹/粘贴/刷新；
            // 搜索无结果给「清空搜索」；筛选无结果给「清除筛选」（可同时出现）。
            <div className="fw-body-empty" onContextMenu={onBodyContextMenu}>
              <p>
                {filterActive
                  ? searchFailed
                    ? locale.startsWith("zh")
                      ? "搜索未完成，当前结果可能不完整"
                      : "Search incomplete — results may be partial"
                    : searchRunning
                      ? locale.startsWith("zh")
                        ? `正在搜索完整目录… 已扫描 ${paneSearch.scanned.toLocaleString()} 项`
                        : `Searching the full folder… ${paneSearch.scanned.toLocaleString()} scanned`
                      : noMatchMayBeIncomplete
                        ? usingStaleSearchListing
                          ? locale.startsWith("zh")
                            ? "未能刷新目录，旧列表中没有匹配"
                            : "Could not refresh this folder; no matches in the previous listing"
                          : locale.startsWith("zh")
                            ? "结果可能不完整：已读取的条目中没有匹配"
                            : "Results may be incomplete: no matches among readable entries"
                        : searchSettled
                          ? !dirState?.hasMore && unfilteredCount > 0
                            ? locale.startsWith("zh")
                              ? "当前搜索或筛选无匹配，目录中仍有 " + unfilteredCount.toLocaleString() + " 项"
                              : "No matches for the current search or filter; " + unfilteredCount.toLocaleString() + " items in this folder"
                            : t("fw.pane.noMatch")
                          : locale.startsWith("zh")
                            ? "已加载的部分没有匹配；目录还有未加载内容"
                            : "No match in loaded items; more entries are not loaded yet"
                  : t("fw.pane.emptyDir")}
              </p>
              <div className="fw-empty-dir-actions">
                {searchRunning && (
                  <button type="button" className="btn sm" onClick={clearFilters}>
                    {locale.startsWith("zh") ? "取消搜索" : "Cancel search"}
                  </button>
                )}
                {searchFailed && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => setPaneSearchRetry((value) => value + 1)}
                  >
                    {t("common.retry")}
                  </button>
                )}
                {tab.search && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => store.getState().patchTab(paneId, tab.tabId, { search: "" })}
                  >
                    {locale.startsWith("zh") ? "清空搜索" : "Clear search"}
                  </button>
                )}
                {(tab.filter ?? "all") !== "all" && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => store.getState().patchTab(paneId, tab.tabId, { filter: "all" })}
                  >
                    {locale.startsWith("zh") ? "清除筛选" : "Clear filter"}
                  </button>
                )}
                {!tab.search && (tab.filter ?? "all") === "all" && (
                  <>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => createFromTemplate("folder")}
                    >
                      {t("fw.menu.newFolder")}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={!fwClipboard || !dirPath}
                      onClick={() => {
                        const clip = getFwClipboard();
                        if (clip && dirPath) {
                          // 与空白菜单「粘贴」同一链路：只交目标目录，执行统一在面板。
                          window.dispatchEvent(
                            new CustomEvent(FW_EVENT.transferTo, {
                              detail: { targetDir: dirPath },
                            }),
                          );
                        }
                      }}
                    >
                      {t("fw.menu.paste")}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void refreshActiveDir()}
                    >
                      {t("fw.menu.refresh")}
                    </button>
                  </>
                )}
              </div>
              {/* 空结果不等于目录读完：分页入口独立于结果列表。 */}
              {pagingEntry}
            </div>
          ) : (
            <FileList
              entries={visibleEntries}
              groupSections={groupSections}
              onGroupToggle={toggleGroup}
              dirPath={dirPath}
              viewMode={tab.viewMode}
              gridSize={tab.gridSize ?? "medium"}
              sortField={tab.sortField}
              sortAsc={tab.sortAsc}
              onSortChange={(field) => {
                // 表头一键排序：同列再次点击切换升降序；换列时名称/类型升序、日期/大小降序。
                const nextAsc =
                  tab.sortField === field
                    ? !tab.sortAsc
                    : field === "name" || field === "type";
                store.getState().patchTab(paneId, tab.tabId, { sortField: field, sortAsc: nextAsc });
              }}
              sessionKey={tab.tabId}
              savedDropPaths={savedDropPaths}
              savedDropHighlightPaths={savedDropHighlightPaths}
              centerSavedPath={receivedDrop?.createEpoch !== undefined}
              initialScroll={tab.scroll}
              onScrollAnchorChange={(anchor) => {
                // 滚动回调可能晚于导航：只在标签仍停在同目录时写入，避免污染新目录。
                const current = store
                  .getState()
                  .panes[paneId]?.tabs.find((item) => item.tabId === tab.tabId);
                if (!current || !samePath(current.path, dirPath)) return;
                store.getState().patchTab(paneId, tab.tabId, { scroll: anchor });
              }}
              selectedPaths={selectedSet}
              activePath={focusedPath ?? (selectedPaths.length === 1 ? selectedPaths[0] : null)}
              dropTargetPath={dropHint?.type === "folder" ? dropHint.path : null}
              cutPaths={cutPaths ?? undefined}
              thumbnails={tab.viewMode === "grid"}
              thumbnailEpoch={thumbEpoch}
              onEntryPointerDown={onEntryPointerDown}
              onEntryActivate={onEntryActivate}
              onEntryContextMenu={onEntryContextMenu}
              onBodyPointerDown={onBodyPointerDown}
              onBodyContextMenu={onBodyContextMenu}
              onMarqueeChange={onMarqueeChange}
              onBlankClick={onBlankClick}
              // 行尾空白带等同目录空白处（TRAIL_PAD）：按下只切活动窗格（清空延到
              // 空白点击），右键开目录空白菜单；与内容区空白共用同一事件路径。
              onTrailPointerDown={(e) => onBodyPointerDown(e)}
              onTrailContextMenu={(e) => openBlankContextMenu(e)}
              onGridColsChange={setGridCols}
              onEntryDelete={(entry) => {
                // 行/卡片悬停删除与右键/键盘删除同一条链路：先确认，进回收站
                // （fsDeleteJobStart(paths,false)），不绕过确认、不永久删除。
                requestDelete([joinPath(dirPath, entry.name)], false);
              }}
              marqueeEnabled={!layoutEditMode}
            >
              {/* 超限目录翻页续拉（万级目录不再只能看前 8000 项）。 */}
              {pagingEntry}
            </FileList>
          )}
        </div>
        {renderInspector ? renderInspector(bodyWidth, inspectorDirectory, stackInspector) : null}
      </div>

      {/*
        选中操作条是 pane-body 与底部状态条之间的真实布局行：不绝对定位、不覆盖
        最后一行文件，也不与 footer 叠在一起。无选择时不渲染；选中改变时列表可用
        高度真实收缩/恢复，而不是用 padding-bottom 掩盖遮挡。
      */}
      {selectedPaths.length > 0 && (
        <div className="fw-selection-bar" role="toolbar" aria-label={t("fw.selection.aria")}>
          <span className="fw-selection-count">
            {t("fw.status.selected", { count: selectedPaths.length })}
          </span>
          <span className="fw-selection-divider" aria-hidden="true" />
          {editKind && editEntry && (
            <button
              type="button"
              className="fw-selection-btn"
              aria-label={t(editKind === "external" ? "fw.action.editExternal" : "fw.action.edit")}
              data-tip={t(editKind === "external" ? "fw.action.editExternal" : "fw.action.edit")}
              onClick={() => {
                if (editKind === "external") {
                  onEntryActivate(editEntry);
                  return;
                }
                const files = visibleEntries.flatMap<FileEditorTarget>((entry) => {
                  const kind = fileEditKind(entry);
                  return kind === "text" || kind === "docx" ? [{ path: joinPath(dirPath, entry.name), kind }] : [];
                });
                setEditorRequest({ requestId: crypto.randomUUID(), path: selectedPaths[0], kind: editKind, files });
              }}
            >
              <Pencil size={13} aria-hidden="true" />
              <span>{t(editKind === "external" ? "fw.action.editExternal" : "fw.action.edit")}</span>
            </button>
          )}

          {selectedPaths.length === 1 && !renderInspector && (
            <>
              <button
                type="button"
                className="fw-selection-btn"
                aria-label={t("fw.action.open")}
                onClick={openSelected}
                data-tip={t("fw.action.open")}
              >
                <FolderOpen size={13} aria-hidden="true" />
                <span>{t("fw.action.open")}</span>
              </button>
              <button
                type="button"
                className="fw-selection-btn"
                aria-label={t("fw.action.preview")}
                disabled={selectedEntries[0]?.kind === "dir"}
                onClick={() => previewSelected()}
                data-tip={t("fw.action.preview")}
              >
                <Eye size={13} aria-hidden="true" />
                <span>{t("fw.action.preview")}</span>
              </button>
              <button
                type="button"
                className="fw-selection-btn"
                aria-label={t("fw.action.reveal")}
                onClick={() => void revealSelected()}
                data-tip={t("fw.action.reveal")}
              >
                <ExternalLink size={13} aria-hidden="true" />
                <span>{t("fw.action.reveal")}</span>
              </button>
              <button
                type="button"
                className="fw-selection-btn"
                aria-label={t("fw.action.copyPath")}
                onClick={() => void copySelectedPaths()}
                data-tip={t("fw.action.copyPath")}
              >
                <ClipboardCopy size={13} aria-hidden="true" />
                <span>{t("fw.action.copyPath")}</span>
              </button>
              <button
                type="button"
                className="fw-selection-btn"
                aria-label={t("fw.action.toShelf")}
                onClick={() => void sendToShelf(selectedPaths)}
                data-tip={t("fw.action.toShelf")}
              >
                <Send size={13} aria-hidden="true" />
                <span>{t("fw.action.toShelf")}</span>
              </button>
            </>
          )}

          {selectedPaths.length > 1 && (
            <>
              <button
                type="button"
                className="fw-selection-btn"
                aria-label={t("fw.action.copy")}
                onClick={() => putSelectionOnClipboard("copy")}
                data-tip={t("fw.action.copy")}
              >
                <Copy size={13} aria-hidden="true" />
                <span>{t("fw.action.copy")}</span>
              </button>
              <button
                type="button"
                className="fw-selection-btn"
                aria-label={t("fw.action.cut")}
                onClick={() => putSelectionOnClipboard("cut")}
                data-tip={t("fw.action.cut")}
              >
                <Move size={13} aria-hidden="true" />
                <span>{t("fw.action.cut")}</span>
              </button>
              {totalPanes > 1 && (
                <button
                  type="button"
                  className="fw-selection-btn"
                  aria-label={t("fw.action.moveTo")}
                  onClick={() => requestCrossPane("move")}
                  data-tip={t("fw.action.moveTo")}
                >
                  <ArrowLeftRight size={13} aria-hidden="true" />
                  <span>{t("fw.action.moveTo")}</span>
                </button>
              )}
              <button
                type="button"
                className="fw-selection-btn is-danger"
                aria-label={t("fw.action.delete")}
                onClick={requestDeleteSelected}
                data-tip={t("fw.action.delete")}
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>{t("fw.action.delete")}</span>
              </button>
              <button
                type="button"
                className="fw-selection-btn"
                aria-label={t("fw.action.batchRename")}
                onClick={() => batchRenameSelected()}
                data-tip={t("fw.action.batchRename")}
              >
                <ListChecks size={13} aria-hidden="true" />
                <span>{t("fw.action.batchRename")}</span>
              </button>
              <button
                type="button"
                className="fw-selection-btn"
                aria-label={t("fw.action.toShelf")}
                onClick={() => void sendToShelf(selectedPaths)}
                data-tip={t("fw.action.toShelf")}
              >
                <Send size={13} aria-hidden="true" />
                <span>{t("fw.action.toShelf")}</span>
              </button>
            </>
          )}

          <span className="fw-selection-spacer" aria-hidden="true" />

          <DropdownMenu
            menuLabel={t("fw.action.more")}
            placement="bottom-end"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="fw-selection-btn"
                aria-haspopup="menu"
                aria-expanded={expanded}
                aria-label={t("fw.action.more")}
                data-tip={t("fw.action.more")}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <MoreHorizontal size={13} aria-hidden="true" />
                <span>{t("fw.action.more")}</span>
              </button>
            )}
            items={[
              // 多选的复制/剪切/删除已在主操作区；这里只补单文件才需要的低频动作，
              // 以及跨窗格复制/比较等主区没有的操作。
              ...archive.menuItems(selectedPaths, namingSource(), selectedEntries[0]?.kind === "file"),
              ...(selectedPaths.length === 1
                ? [
                    {
                      key: "clipboard-copy",
                      label: t("fw.action.copy"),
                      icon: <Copy size={13} />,
                      onSelect: () => putSelectionOnClipboard("copy"),
                    },
                    {
                      key: "clipboard-cut",
                      label: t("fw.action.cut"),
                      icon: <Move size={13} />,
                      onSelect: () => putSelectionOnClipboard("cut"),
                    },
                  ]
                : []),
              {
                key: "copy-to",
                label: t("fw.action.copyTo"),
                icon: <Copy size={13} />,
                disabled: totalPanes <= 1,
                onSelect: () => requestCrossPane("copy"),
              },
              ...(selectedPaths.length === 1 || totalPanes <= 1
                ? [
                    {
                      key: "move-to",
                      label: t("fw.action.moveTo"),
                      icon: <ArrowLeftRight size={13} />,
                      disabled: totalPanes <= 1,
                      onSelect: () => requestCrossPane("move"),
                    },
                  ]
                : []),
              {
                key: "compare",
                label: t("fw.action.compare"),
                icon: <GitCompare size={13} />,
                disabled: totalPanes <= 1 || selectedPaths.length < 2,
                onSelect: compareSelected,
              },
              // 单选时主操作区或检查器已经提供复制路径；只有多选才放进“更多”，
              // 避免同一面板出现两套同功能入口。
              ...(selectedPaths.length > 1
                ? [
                    {
                      key: "copy-path",
                      label: t("fw.action.copyPath"),
                      icon: <ClipboardCopy size={13} />,
                      onSelect: () => void copySelectedPaths(),
                    },
                  ]
                : []),
              ...(selectedPaths.length === 1
                ? [
                    {
                      key: "rename",
                      label: t("fw.menu.rename"),
                      icon: <Pencil size={13} />,
                      onSelect: () => {
                        const entry = selectedEntries[0];
                        if (!entry) return;
                        openNameDialog("rename", entry.name, joinPath(dirPath, entry.name));
                      },
                    },
                    {
                      key: "open-with",
                      label: t("fw.menu.openWith"),
                      icon: <ExternalLink size={13} />,
                      onSelect: () =>
                        runFileSystemAction(t("fw.menu.openWith"), () =>
                          fsOpenWith(joinPath(dirPath, selectedEntries[0].name)),
                        ),
                    },
                    {
                      key: "open-terminal",
                      label: t("fw.menu.openTerminal"),
                      icon: <FolderOpen size={13} />,
                      onSelect: () =>
                        void launchTerminalAt(joinPath(dirPath, selectedEntries[0].name)),
                    },
                    {
                      key: "props",
                      label: t("fw.menu.props"),
                      icon: <Info size={13} />,
                      onSelect: () => void openProps(selectedPaths[0]),
                    },
                    {
                      key: "native-props",
                      label: t("fw.menu.nativeProps"),
                      icon: <Info size={13} />,
                      onSelect: () =>
                        runFileSystemAction(t("fw.menu.nativeProps"), () =>
                          fsShowProperties(selectedPaths[0]),
                        ),
                    },
                  ]
                : []),
              ...(selectedPaths.length === 1
                ? [
                    {
                      key: "delete",
                      label: t("fw.action.delete"),
                      icon: <Trash2 size={13} />,
                      danger: true,
                      onSelect: requestDeleteSelected,
                    },
                  ]
                : []),
            ]}
          />

          <button
            type="button"
            className="fw-selection-btn fw-selection-clear"
            aria-label={t("fw.action.clearSelection")}
            data-tip={t("fw.action.clearSelection")}
            onClick={() => {
              store.getState().clearSelection(paneId);
              setFocusedPath(null);
            }}
          >
            <X size={13} aria-hidden="true" />
            <span>{t("fw.action.clearSelection")}</span>
          </button>
        </div>
      )}

      {/* 底部常驻摘要：条目计数在左，选中摘要紧随其后，同处一行以节省纵向空间。 */}
      <div className="fw-pane-footer">
        <div className="fw-pane-status">
          <span className="fw-status-count">
            {t("fw.status.items", { count: matchingEntries.length })}
          </span>
          {archive.status && <span className="fw-status-refresh" role="status">{t(`fw.archive.${archive.status}`)}</span>}
          {refreshing && (
            <span className="fw-status-refresh" role="status">
              {t("fw.refresh.refreshing")}
            </span>
          )}
          {!refreshing && refreshNote?.kind === "updated" && (
            <span className="fw-status-refresh is-ok" role="status">
              {t("fw.refresh.updated")}
            </span>
          )}
          {dirState?.skippedUnreadable ? (
            <span className="fw-status-truncated" role="status">{t("fw.status.unreadableEntries")}</span>
          ) : dirState?.hasMore ? (
            <span className="fw-status-truncated">{t("fw.status.truncated")}</span>
          ) : null}
        </div>
        <DetailsSummary
          entry={selectedEntries.length === 1 ? selectedEntries[0] : null}
          summary={selectionSummary}
          omitSelectedCount={selectedPaths.length > 0}
          onOpenDetails={() => {
            if (selectedPaths.length === 1) void openProps(selectedPaths[0]);
            else if (selectedPaths.length > 1) setSelectionInfoOpen(true);
          }}
        />
      </div>

      {/* 应用内拖拽视觉提示层（细边框 + 半透明方向区 + 小标签） */}
      {dropHint && <DropPreview zone={dropHint} />}

      {/* 右键菜单（自由位置）：按坐标重建实例，连续右键不同位置只有最新一个菜单。 */}
      {menu && (
        <FreeMenu
          key={menu.id}
          x={menu.x}
          y={menu.y}
          menuLabel={menu.entry ? menu.entry.name : dirPath}
          restoreFocusTo={menu.focusTarget}
          items={menuItems}
          onClose={() => setMenu(null)}
        />
      )}

      {editorRequest && (
        <FileEditorDialog
          request={editorRequest}
          onClose={() => setEditorRequest(null)}
          onSaved={(path) => {
            const dir = parentOf(path);
            if (dir) invalidateDirs([dir]);
          }}
        />
      )}

      <FileArchiveDialog {...archive.dialog} />

      {/* 新建 / 重命名对话框 */}
      <Dialog
        open={dialog?.kind === "newDir" || dialog?.kind === "newFile" || dialog?.kind === "rename"}
        onClose={() => { if (!dialogBusyRef.current) setDialog(null); }}
        title={
          dialog?.kind === "newDir"
            ? t("fw.menu.newFolder")
            : dialog?.kind === "newFile"
              ? t("fw.menu.newFile")
              : t("fw.menu.rename")
        }
        size="sm"
        ariaLabel={dialog?.kind === "rename" ? t("fw.menu.rename") : t("fw.dialog.createTitle")}
        footer={
          <>
            <button type="button" className="btn primary" disabled={dialogBusy || !dialogInput.trim()} onClick={() => void submitDialog()}>
              {t("common.confirm")}
            </button>
            <button type="button" className="btn" disabled={dialogBusy} onClick={() => setDialog(null)}>
              {t("common.cancel")}
            </button>
          </>
        }
      >
        <label className="fw-dialog-field">
          <span>{dialog?.kind === "rename" ? t("fw.dialog.newName") : t("fw.dialog.name")}</span>
          <input
            ref={dialogNameRef}
            className="ws-input"
            value={dialogInput}
            disabled={dialogBusy}
            aria-invalid={Boolean(dialogError)}
            autoFocus
            data-autofocus
            onChange={(e) => { setDialogInput(e.target.value); setDialogError(null); }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void submitDialog();
            }}
          />
        </label>
        {dialogError && <p className="fw-pick-error" role="alert">{dialogError}</p>}
      </Dialog>

      {/* 删除确认（回收站 / Shift 或菜单永久删除独立确认） */}
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        title={
          dialog?.permanent
            ? t("fw.dialog.deletePermanentTitle", { count: dialog?.paths?.length ?? 0 })
            : t("fw.dialog.deleteTitle", { count: dialog?.paths?.length ?? 0 })
        }
        detail={dialog?.deletePreview ? (
          <>
            <strong>{basename(dialog.paths?.[0] ?? "")}</strong><br />
            {t("fw.dialog.deleteBody")}
          </>
        ) : dialog?.permanent ? t("fw.dialog.deletePermanentBody") : t("fw.dialog.deleteBody")}
        confirmLabel={dialog?.permanent ? t("fw.dialog.deletePermanentConfirm") : t("fw.dialog.deleteConfirm")}
        danger
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          const paths = [...(dialog?.paths ?? [])];
          const permanent = dialog?.permanent === true;
          setDialog(null);
          if (!paths.length || dialog?.deleteScope !== deleteScope) return;
          const result = doDelete(paths, permanent);
          dialog.deletePreview?.onJobStarted(result);
        }}
      />

      {closePaneDialog}

      {/* 属性 */}
      <Dialog
        open={propsData !== null}
        onClose={closeProps}
        title={t("fw.props.title")}
        size="sm"
        ariaLabel={t("fw.props.title")}
        footer={
          <button type="button" className="btn" onClick={closeProps}>
            {t("common.close")}
          </button>
        }
      >
        {propsData && (<>
          <dl className="fw-props">
            <div>
              <dt>{t("fw.props.name")}</dt>
              <dd>{propsData.path.split(/[\\/]/).filter(Boolean).pop()}</dd>
            </div>
            <div>
              <dt>{t("fw.props.kind")}</dt>
              <dd>
                {propsData.kind === "dir"
                  ? CATEGORY_LABEL.folder
                  : propsData.kind === "link"
                    ? CATEGORY_LABEL.link
                    : CATEGORY_LABEL.other}
              </dd>
            </div>
            <div>
              <dt>{t("fw.props.size")}</dt>
              <dd>
                {propsData.kind === "dir"
                  ? (propsData.childCount == null
                      ? t("fw.props.childCountUnavailable")
                      : t("fw.props.childCount", { count: propsData.childCount }))
                  : formatSize(propsData.size)}
              </dd>
            </div>
            <div>
              <dt>{t("fw.props.modified")}</dt>
              <dd>{propsData.modifiedMs ? new Date(propsData.modifiedMs).toLocaleString() : "—"}</dd>
            </div>
            <div>
              <dt>{t("fw.props.accessed")}</dt>
              <dd>{propsData.accessedMs ? new Date(propsData.accessedMs).toLocaleString() : "—"}</dd>
            </div>
            <div>
              <dt>{t("fw.props.created")}</dt>
              <dd>{propsData.createdMs ? new Date(propsData.createdMs).toLocaleString() : "—"}</dd>
            </div>
            <div>
              <dt>{t("fw.props.attributes")}</dt>
              <dd>
                {/* 旧夹具/后端缺字段时按空数组兜底：一个缺失字段不得让整个对话框崩进 error boundary。 */}
                {(propsData.attributes ?? []).length > 0
                  ? (propsData.attributes ?? [])
                      .map((attr) => {
                        const key = ATTRIBUTE_LABEL_KEYS[attr as keyof typeof ATTRIBUTE_LABEL_KEYS];
                        return key ? t(key) : attr;
                      })
                      .join("、")
                  : t("fw.props.attributesEmpty")}
              </dd>
            </div>
            <div>
              <dt>{t("fw.props.path")}</dt>
              <dd className="fw-props-path">{propsData.path}</dd>
            </div>
          </dl>
          {propsData.kind === "dir" && <FolderSizeSummary key={propsData.path} path={propsData.path} active={pageActive} />}
        </>)}
      </Dialog>

      {/* 多选摘要：数量、总大小、文件/文件夹与类型分布；不逐项读取磁盘。 */}
      <Dialog
        open={selectionInfoOpen}
        onClose={() => setSelectionInfoOpen(false)}
        title={t("fw.props.selectionCount")}
        size="sm"
        ariaLabel={t("fw.props.selectionCount")}
        footer={
          <button type="button" className="btn" onClick={() => setSelectionInfoOpen(false)}>
            {t("common.close")}
          </button>
        }
      >
        <dl className="fw-props">
          <div>
            <dt>{t("fw.props.selectionCount")}</dt>
            <dd>{selectionSummary.count}</dd>
          </div>
          <div>
            <dt>{t("fw.props.selectionSize")}</dt>
            <dd>
              {selectionSummary.unknownSizeCount === 0 ? (
                formatSize(selectionSummary.totalBytes)
              ) : (
                <>
                  {selectionSummary.unknownSizeCount < selectionSummary.files && (
                    <>{t("fw.details.knownSize", { size: formatSize(selectionSummary.totalBytes) })} · </>
                  )}
                  {t("fw.details.unknownCount", { count: selectionSummary.unknownSizeCount })}
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>{t("fw.props.selectionFiles")}</dt>
            <dd>
              {selectionSummary.files} / {selectionSummary.dirs}
            </dd>
          </div>
          <div>
            <dt>{t("fw.props.selectionTypes")}</dt>
            <dd>
              {selectionSummary.types.length > 0
                ? selectionSummary.types
                    .map(([category, count]) => {
                      const key = Object.prototype.hasOwnProperty.call(SELECTION_CATEGORY_LABEL_KEYS, category)
                        ? SELECTION_CATEGORY_LABEL_KEYS[category as keyof typeof SELECTION_CATEGORY_LABEL_KEYS]
                        : null;
                      return `${key ? t(key) : category} ${count}`;
                    })
                    .join(locale === "zh-CN" ? "、" : ", ")
                : "—"}
            </dd>
          </div>
        </dl>
      </Dialog>
    </section>
  );
}

