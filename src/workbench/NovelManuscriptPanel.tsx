//! 小说「正文」模块（B1，v58）：卷 → 章两级树 + 纯文本编辑器。
//!
//! 设计边界（与项目规范一致）：
//! - 复用 Project Workspace 项目上下文，不新建第二套项目/任务/窗口系统；
//! - 正文按章存 SQLite（`novel_chapters.content`），不写外部文件；
//! - 纯文本 textarea，无 Markdown/富文本/生成入口；自动保存为防抖写库，
//!   失焦、切换章节与组件卸载时立即落盘；
//! - 所有异步结果都校验「仍是当前项目」，切换项目后不把旧项目结果写进新项目。

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  AlertCircle,
  Archive,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  GripVertical,
  Info,
  Layers,
  Loader2,
  MapPin,
  MoreHorizontal,
  MousePointerClick,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";

import { ConfirmDialog, DropdownMenu, EmptyState, WorkspaceState, type DropdownMenuItem } from "../components/ui";
import WorkspaceSplit from "./WorkspaceSplit";
import { ManuscriptDeleteDialog } from "./ManuscriptDeleteDialog";
import { deleteManuscriptStructure, readManuscriptStructureDeletePreview, type ManuscriptStructureDeletePreview } from "./manuscriptStructureDeletion";
import "./creative/novel/manuscript.css";
import "./manuscriptEditor.css";
import {
  novelChapterGet,
  novelChapterList,
  novelChapterSave,
  novelChapterSaveContent,
  novelVolumeList,
  novelVolumeSave,
  type NovelChapter,
  type NovelChapterSummary,
  type NovelVolume,
} from "../lib/bridge";
import { ChapterContextPanel } from "./creative/novel/ChapterContextPanel";
import { refChapterLabel } from "./creative/novel/chapterLabels";
import {
  EMPTY_CHAPTER_REF_COUNTS,
  type ChapterRefCounts,
} from "./creative/novel/types";
import { errorMessage } from "../lib/errors";
import { elapsedMs, manuscriptTrace } from "./manuscriptDiagnostics";
import { useProjectOperationRefresh } from "../hooks/useProjectOperationRefresh";
import { readManuscriptResume, useManuscriptResume } from "./creative/novel/useManuscriptResume";

const AUTOSAVE_MS = 900;
const EXTERNAL_KINDS = ["novel.volume", "novel.chapter"];
const INSPECTOR_MIN_WIDTH = 260;
const INSPECTOR_MAX_WIDTH = 380;
const INSPECTOR_DEFAULT_WIDTH = 300;
/** 正文与资料栏之间的拖拽命中带宽度；宽度预算必须扣除它才是真实正文列。 */
const INSPECTOR_RESIZER_WIDTH = 6;
const INSPECTOR_BODY_MIN_WIDTH = 520;
const MANUSCRIPT_TREE_RAIL_WIDTH = 48;
const INSPECTOR_DRAWER_BREAKPOINT = 820.5;
const INSPECTOR_WIDTH_STORAGE_KEY = "taskdock.novel.manuscript.inspectorWidth";
const RESIZE_STEP = 8;

/**
 * 接收 frame 实测内容宽度；尚未测量时先返回资料栏配置上限。
 * 目录折叠时扣除 48px 轨道得到有效宽度 E，再为正文预留 520px、分隔条预留 6px。
 * E ≤ 820.5px 或剩余宽度不足资料栏最小 260px 时，返回 null 表示抽屉；
 * 否则返回剩余宽度与资料栏配置上限中的较小值，作为停靠最大宽度。
 */
function inspectorMaxForFrame(frameWidth: number | null, treeCollapsed: boolean): number | null {
  if (frameWidth === null) return INSPECTOR_MAX_WIDTH; // until the first observer measurement
  const effectiveWidth = frameWidth - (treeCollapsed ? MANUSCRIPT_TREE_RAIL_WIDTH : 0);
  const availableWidth = effectiveWidth - INSPECTOR_BODY_MIN_WIDTH - INSPECTOR_RESIZER_WIDTH;
  if (effectiveWidth <= INSPECTOR_DRAWER_BREAKPOINT || availableWidth < INSPECTOR_MIN_WIDTH) return null;
  return Math.min(INSPECTOR_MAX_WIDTH, availableWidth);
}

function readInspectorWidth(): number {
  if (typeof window === "undefined") return INSPECTOR_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(INSPECTOR_WIDTH_STORAGE_KEY);
    const value = raw ? Number(raw) : Number.NaN;
    if (!Number.isFinite(value)) return INSPECTOR_DEFAULT_WIDTH;
    return Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, Math.round(value)));
  } catch {
    return INSPECTOR_DEFAULT_WIDTH;
  }
}

function persistInspectorWidth(width: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      INSPECTOR_WIDTH_STORAGE_KEY,
      String(Math.round(Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, width)))),
    );
  } catch {
    // 宽度记忆失败不阻断布局使用。
  }
}

// 自动保存 / 纯文本说明：不占正文视觉流，收进底部状态条右侧图标的 data-tip。
const EDITOR_HINT =
  `停止输入约 ${AUTOSAVE_MS / 1000} 秒后自动写入本地数据库；失焦、切换章节、切换模块与切换项目时立即保存。` +
  "纯文本保存，不解析 Markdown；单章上限 8 MiB。";

type NoticeKind = "ok" | "error" | "info";
type SaveState = "idle" | "pending" | "saving" | "saved" | "error" | "conflict";
type DeleteTarget =
  | { kind: "chapter"; chapter: NovelChapterSummary }
  | { kind: "volume"; volume: NovelVolume };

export interface NovelManuscriptPanelProps {
  projectId: string;
  archived: boolean;
  onNotice: (kind: NoticeKind, text: string) => void;
  /**
   * 向父级注册「离开前落盘」回调：父级切换模块/项目时必须 await 它，
   * 返回 false 表示保存失败、应取消离开。卸载时注册 null。
   */
  registerFlush?: (flush: (() => Promise<boolean>) | null) => void;
  /**
   * 概览「继续写这一章」带来的目标章节（第四轮）。
   * 只在首次加载章节树时消费一次：章节仍存在且属于当前项目才选中，
   * 否则回退到第一章；普通进入正文不传，保持原有选择逻辑。
   */
  initialChapterId?: string | null;
  /** 已消费 initialChapterId；父级据此清掉暂存的章节 ID，避免下次进入反复跳转。 */
  onInitialChapterApplied?: () => void;
  /** 交给壳层执行离开前落盘，并定位故事规划的大纲页。 */
  onOpenOutline?: () => void;
  onOpenRevisions?: (chapterId: string) => void;
  /**
   * 壳层沉浸模式：进入时自动收起目录与资料栏，退出时恢复进入前状态。
   * 不改变项目 key 与保存事务，组件不重挂。
   */
  immersiveMode?: boolean;
}

function byOrder<T extends { sortOrder: number; createdAt: string; id: string }>(a: T, b: T) {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
  return a.id.localeCompare(b.id);
}

/** 与 Rust 侧字数口径一致：非空白字符数。 */
function countWords(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/.test(ch)) count += 1;
  }
  return count;
}

function trimTitle(title: string): string {
  return title.trim();
}

/**
 * 章节最近落库时间（HH:mm）；仅用于底部状态条展示，不参与保存决策。
 * 非法时间串返回 null，不展示残缺时间。
 */
function formatSavedAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export default function NovelManuscriptPanel({
  projectId,
  archived,
  onNotice,
  registerFlush,
  initialChapterId,
  onInitialChapterApplied,
  onOpenOutline,
  onOpenRevisions,
  immersiveMode = false,
}: NovelManuscriptPanelProps) {
  const [volumes, setVolumes] = useState<NovelVolume[]>([]);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chapter, setChapter] = useState<NovelChapter | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [newVolumeTitle, setNewVolumeTitle] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  /** 删除前影响快照：「永久删除 / 保留但引用失效」两组计数；0 也作为可读行展示。 */
  const [deleteImpact, setDeleteImpact] = useState<ManuscriptStructureDeletePreview | null>(null);
  const [deleteImpactState, setDeleteImpactState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [busy, setBusy] = useState(false);
  /** 冲突提示是否展开：「稍后处理」只收起提示，`conflictRef` 仍保持禁用自动保存。 */
  const [conflictOpen, setConflictOpen] = useState(false);
  /** 冲突处理请求在途：避免「保存我的版本」被重复点击。 */
  const [conflictBusy, setConflictBusy] = useState(false);
  /** 「载入最新正文」会丢弃本地未保存修改，先弹确认框。 */
  const [confirmReloadOpen, setConfirmReloadOpen] = useState(false);

  const [frameWidth, setFrameWidth] = useState<number | null>(null);
  // null means responsive defaults; a snapshot is an exact intention, not a new default.
  const [inspectorIntent, setInspectorIntent] = useState<{
    open: boolean;
    source: "manual" | "restored";
  } | null>(null);
  /**
   * 左侧卷章目录折叠：收起后由根节点 CSS 释放整个 WorkspaceSplit 列，
   * 工作台内保留 48px 展开轨；不改变 WorkspaceSplit 的宽度记忆。
   */
  const [treeCollapsed, setTreeCollapsed] = useState(immersiveMode);
  const inspectorMaxWidth = inspectorMaxForFrame(frameWidth, treeCollapsed);
  const narrowLayout = inspectorMaxWidth === null;
  const inspectorOpen = inspectorIntent?.open ?? (!immersiveMode && !narrowLayout);

  const directoryId = useId();
  const directoryCollapseRef = useRef<HTMLButtonElement>(null);
  const directoryExpandRef = useRef<HTMLButtonElement>(null);
  const restoreDirectoryFocus = useRef(false);
  useLayoutEffect(() => {
    if (!restoreDirectoryFocus.current) return;
    restoreDirectoryFocus.current = false;
    (treeCollapsed ? directoryExpandRef : directoryCollapseRef).current?.focus({ preventScroll: true });
  }, [treeCollapsed]);
  /** 右侧资料栏可调宽度：普通宽档参与 flex，窄档覆盖抽屉不消费该值。 */
  const [inspectorWidth, setInspectorWidth] = useState(readInspectorWidth);
  const [inspectorResizing, setInspectorResizing] = useState(false);
  const inspectorResizeRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
  } | null>(null);
  const inspectorWidthRef = useRef(inspectorWidth);
  const focusModeRef = useRef(immersiveMode);
  /**
   * 专注前的普通工作台快照：只在「普通 → 专注」时写入。
   * 首次挂载即专注时没有真实历史，保持 null；退出按当前窄/宽档默认值恢复，
   * 不能凭空假设目录展开、资料栏打开。
   */
  const focusPrevRef = useRef<{ treeCollapsed: boolean; inspectorOpen: boolean } | null>(null);
  const lastOrdinaryPanels = useRef({ treeCollapsed, inspectorOpen });
  /** 卷节点折叠只影响目录可见性，不改变章节数据与当前选中。 */
  const [collapsedVolumes, setCollapsedVolumes] = useState<Set<string>>(() => new Set());
  /** 拖拽中的章节与目标行：只做视觉反馈，真实排序在 drop 后一次提交。 */
  const [draggingChapterId, setDraggingChapterId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null);
  /**
   * 正文列阅读宽度档位：comfort = 舒适（约 46 汉字/行），wide = 宽屏（占满编辑列）。
   * 只影响正文列最大宽度，不改变编辑器结构与保存状态机。
   */
  const [readingWidth, setReadingWidth] = useState<"comfort" | "wide">("comfort");
  /**
   * 卷章目录的本地搜索（导航层过滤，不新增 IPC、不读正文）。
   * 只过滤卷名 / 章节名；不改变真实排序、不改变当前章节，也不参与保存决策。
   */
  const [treeQuery, setTreeQuery] = useState("");
  /**
   * 空白章节引导：选中章节但正文为空时，先显示「开始写这一章」的大空态；
   * 用户点击后才渲染 textarea 并聚焦。只影响首次落笔，不参与保存状态机。
   */
  const [editorEngaged, setEditorEngaged] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const resumeWritingRequested = useRef(false);
  const [resumeWritingToken, setResumeWritingToken] = useState(0);
  const resumeWriting = () => {
    resumeWritingRequested.current = true;
    if (narrowLayout && inspectorOpen) setInspectorIntent({ open: false, source: "manual" });
    setEditorEngaged(true);
    setResumeWritingToken((value) => value + 1);
  };
  useLayoutEffect(() => {
    if (!resumeWritingRequested.current || (narrowLayout && inspectorOpen)) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    resumeWritingRequested.current = false;
    const { selectionStart, selectionEnd, selectionDirection, scrollTop } = textarea;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    textarea.scrollTop = scrollTop;
  }, [resumeWritingToken, narrowLayout, inspectorOpen, editorEngaged]);
  const initialFocusRef = useRef(Boolean(initialChapterId));
  const rememberPosition = useManuscriptResume(projectId, selectedId,
    chapter?.id === selectedId && chapter?.projectId === projectId && !chapterLoading && (Boolean(draft.trim()) || editorEngaged), textareaRef, initialFocusRef.current);
  const treeScrollRef = useRef<HTMLDivElement | null>(null);
  const workbenchFrameRef = useRef<HTMLDivElement | null>(null);
  const previousFrameWidth = useRef<number | null>(null);
  const [chapterCounts, setChapterCounts] = useState<ChapterRefCounts>(
    EMPTY_CHAPTER_REF_COUNTS,
  );

  const mountedRef = useRef(true);
  const projectRef = useRef(projectId);
  const projectChangeTokenRef = useRef(0);
  const archivedRef = useRef(archived);
  const selectedRef = useRef<string | null>(null);
  const draftRef = useRef("");
  const savedRef = useRef("");
  /** 读取/保存成功后记录的正文哈希基线；保存时作为 expectedSha256 传给后端。 */
  const shaRef = useRef<string | null>(null);
  /** 冲突态：停止自动保存，直到用户明确选择载入最新或强制保存本地版本。 */
  const conflictRef = useRef(false);
  /** 当前在途的唯一正文保存请求；同一章节绝不并发写。 */
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const timerRef = useRef<number | null>(null);
  const loadTokenRef = useRef(0);
  const chapterTokenRef = useRef(0);
  const skipRenameBlurRef = useRef(false);
  const deleteBusyRef = useRef(false);
  /** 影响请求代次：项目/目标变化、重新查询、关闭对话框时递增，作废旧响应。 */
  const deleteImpactTokenRef = useRef(0);
  const deleteTargetRef = useRef<DeleteTarget | null>(null);
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  // 通知回调只用于提示，不参与正文读取的 effect 依赖；父级重渲染不应触发重新读库。
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;
  /** 概览带来的目标章节与消费回调：只在首次读树时使用，避免 effect 依赖抖动。 */
  const initialChapterIdRef = useRef(initialChapterId ?? null);
  initialChapterIdRef.current = initialChapterId ?? null;
  const onInitialChapterAppliedRef = useRef(onInitialChapterApplied);
  onInitialChapterAppliedRef.current = onInitialChapterApplied;
  /** 一次性消费标记：同一面板实例内只按概览目标跳一次，后续刷新保持当前选择。 */
  const initialAppliedRef = useRef(false);

  selectedRef.current = selectedId;
  draftRef.current = draft;
  archivedRef.current = archived;
  deleteTargetRef.current = deleteTarget;
  inspectorWidthRef.current = inspectorWidth;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      document.body.classList.remove("ui-resizer-dragging");
      delete document.body.dataset.resizeAxis;
    };
  }, []);

  /**
   * 专注写作：由壳层 immersiveMode 驱动。进入时记录普通工作台开合状态并收起两侧；
   * 退出时恢复。依赖里带 tree/inspector 是为了拿到进入瞬间的真实状态，守卫 ref
   * 保证状态变化不会反复触发。组件不重挂，草稿与保存事务不受影响。
   */
  useLayoutEffect(() => {
    if (focusModeRef.current === immersiveMode) {
      if (!immersiveMode) lastOrdinaryPanels.current = { treeCollapsed, inspectorOpen };
      return;
    }
    focusModeRef.current = immersiveMode;
    if (immersiveMode) {
      focusPrevRef.current = lastOrdinaryPanels.current;
      setTreeCollapsed(true);
      setInspectorIntent(null);
      return;
    }
    const previous = focusPrevRef.current;
    focusPrevRef.current = null;
    setTreeCollapsed(previous?.treeCollapsed ?? false);
    setInspectorIntent(previous ? { open: previous.inspectorOpen, source: "restored" } : null);
  }, [immersiveMode, treeCollapsed, inspectorOpen]);

  /**
   * 删除前读取后端影响快照：章节与整卷分别请求对应命令。
   * 影响请求与正文保存互不阻塞，不串成一条 Promise 链把保存按钮拖死。
   * 代次 ref 作废旧响应：项目/目标变化、重新查询、关闭或卸载后晚到的响应不得回写；
   * 失败时清空上一次成功快照，不得把旧快照当成可删状态继续展示。
   */
  const loadDeleteImpact = useCallback(async () => {
    const target = deleteTargetRef.current;
    if (!target) return;
    const targetProject = projectRef.current;
    const token = ++deleteImpactTokenRef.current;
    setDeleteImpact(null);
    setDeleteImpactState("loading");
    const id = target.kind === "chapter" ? target.chapter.id : target.volume.id;
    try {
      const impact = await readManuscriptStructureDeletePreview(targetProject, target.kind, id);
      if (!mountedRef.current || token !== deleteImpactTokenRef.current) return;
      if (projectRef.current !== targetProject) return;
      setDeleteImpact(impact);
      setDeleteImpactState("ready");
    } catch {
      if (!mountedRef.current || token !== deleteImpactTokenRef.current) return;
      if (projectRef.current !== targetProject) return;
      setDeleteImpact(null);
      setDeleteImpactState("error");
    }
  }, []);

  useEffect(() => {
    if (!deleteTarget) {
      deleteImpactTokenRef.current += 1;
      setDeleteImpact(null);
      setDeleteImpactState("idle");
      return;
    }
    void loadDeleteImpact();
    return () => {
      deleteImpactTokenRef.current += 1;
    };
  }, [deleteTarget, projectId, loadDeleteImpact]);

  // Content-box (fractional CSS px) is the only measured width, including during resize.
  useLayoutEffect(() => {
    const frame = workbenchFrameRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width !== undefined && Number.isFinite(width)) setFrameWidth(width);
    });
    observer.observe(frame);
    // Layout-less tests/direct mocks can inject zero. In a real mounted WebView this
    // value seeds only the first paint, then ResizeObserver supplies the content box.
    const style = getComputedStyle(frame);
    const rect = frame.getBoundingClientRect();
    const horizontalChrome = ["border-left-width", "border-right-width", "padding-left", "padding-right"]
      .reduce((sum, key) => sum + (Number.parseFloat(style.getPropertyValue(key)) || 0), 0);
    setFrameWidth(Math.max(0, rect.width - horizontalChrome));
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const previous = previousFrameWidth.current;
    previousFrameWidth.current = frameWidth;
    // An ordinary resize entering the drawer defaults a manually opened dock shut.
    // A directory toggle changes R, not the user's choice. Restored intent always wins,
    // including observer notifications already queued behind the mode transition.
    if (immersiveMode || focusModeRef.current !== immersiveMode || previous === frameWidth || previous === null
      || inspectorMaxForFrame(previous, treeCollapsed) === null || !narrowLayout) return;
    setInspectorIntent((intent) => intent?.source === "manual" && intent.open ? null : intent);
  }, [frameWidth, immersiveMode, narrowLayout, treeCollapsed]);

  // The overlay covers the writing surface, not the persistent header/footer controls.
  useLayoutEffect(() => {
    if (!narrowLayout || !inspectorOpen || !selectedId || chapterLoading) return;
    const frame = workbenchFrameRef.current;
    const head = frame?.querySelector(".manuscript-editor-head");
    const footer = frame?.querySelector(".novel-msx-footer");
    if (!frame || !head || !footer) return;
    const placeDrawer = () => {
      const bounds = frame.getBoundingClientRect();
      const top = Math.max(0, head.getBoundingClientRect().bottom - bounds.top);
      const bottom = Math.max(0, bounds.bottom - footer.getBoundingClientRect().top);
      frame.style.setProperty("--msx-drawer-top", top + "px");
      frame.style.setProperty("--msx-drawer-bottom", bottom + "px");
    };
    placeDrawer();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(placeDrawer);
    observer?.observe(frame);
    observer?.observe(head);
    observer?.observe(footer);
    return () => {
      observer?.disconnect();
      frame.style.removeProperty("--msx-drawer-top");
      frame.style.removeProperty("--msx-drawer-bottom");
    };
  }, [narrowLayout, inspectorOpen, selectedId, chapterLoading]);

  // 项目切换后目录筛选必须回到完整树；搜索只是导航层，不跨项目保留。
  useEffect(() => {
    setTreeQuery("");
  }, [projectId]);

  // 筛选结果集中时，旧的滚动位置可能把命中的卷标题滚出视口；每次查询变化
  // 都把目录回到顶部，让用户先看到「哪一卷命中了」。
  useEffect(() => {
    if (treeScrollRef.current) treeScrollRef.current.scrollTop = 0;
  }, [treeQuery, projectId]);

  /**
   * 切章后自动展开当前章节所在卷（用户手动折叠当前卷时不强行展开，因为
   * selectedId 未变，本 effect 不会重跑），并让当前行滚动到目录可视区。
   */
  useEffect(() => {
    const volumeId = chapters.find((item) => item.id === selectedId)?.volumeId;
    if (!volumeId) return;
    setCollapsedVolumes((previous) => {
      if (!previous.has(volumeId)) return previous;
      const next = new Set(previous);
      next.delete(volumeId);
      return next;
    });
  }, [selectedId, chapters]);

  useEffect(() => {
    if (!selectedId || typeof window.requestAnimationFrame !== "function") return;
    const frame = window.requestAnimationFrame(() => {
      const container = treeScrollRef.current;
      const active = container?.querySelector<HTMLElement>(".manuscript-chapter.is-active");
      if (active?.scrollIntoView) active.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedId, collapsedVolumes, treeQuery]);

  const commitInspectorWidth = useCallback((next: number) => {
    const value = Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, next));
    inspectorWidthRef.current = value;
    setInspectorWidth(value);
    persistInspectorWidth(value);
  }, []);

  const finishInspectorResize = useCallback(() => {
    const session = inspectorResizeRef.current;
    if (!session) return;
    inspectorResizeRef.current = null;
    setInspectorResizing(false);
    document.body.classList.remove("ui-resizer-dragging");
    delete document.body.dataset.resizeAxis;
    persistInspectorWidth(inspectorWidthRef.current);
  }, []);

  // An observer may put the panel in drawer mode while dragging; the handle then unmounts.
  useLayoutEffect(() => {
    if (narrowLayout || !inspectorOpen) finishInspectorResize();
  }, [narrowLayout, inspectorOpen, finishInspectorResize]);

  const beginInspectorResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || inspectorResizeRef.current || inspectorMaxWidth === null) return;
      event.preventDefault();
      inspectorResizeRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: Math.min(inspectorMaxWidth, inspectorWidthRef.current),
      };
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // 指针捕获不可用时仍允许拖动；pointerup 仍由元素自身接收。
      }
      document.body.classList.add("ui-resizer-dragging");
      document.body.dataset.resizeAxis = "x";
      setInspectorResizing(true);
    },
    [inspectorMaxWidth],
  );

  const moveInspectorResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const session = inspectorResizeRef.current;
    if (!session || session.pointerId !== event.pointerId || inspectorMaxWidth === null) return;
    const next = session.startWidth - (event.clientX - session.startX);
    const value = Math.min(inspectorMaxWidth, Math.max(INSPECTOR_MIN_WIDTH, Math.round(next)));
    inspectorWidthRef.current = value;
    setInspectorWidth(value);
  }, [inspectorMaxWidth]);

  const endInspectorResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (inspectorResizeRef.current?.pointerId !== event.pointerId) return;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // 已释放或浏览器不支持时忽略。
      }
      finishInspectorResize();
    },
    [finishInspectorResize],
  );

  const onInspectorResizerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (inspectorMaxWidth === null) return;
    const current = Math.min(inspectorWidth, inspectorMaxWidth);
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      commitInspectorWidth(Math.min(inspectorMaxWidth, current + RESIZE_STEP));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      commitInspectorWidth(current - RESIZE_STEP);
    } else if (event.key === "Home") {
      event.preventDefault();
      commitInspectorWidth(INSPECTOR_MIN_WIDTH);
    } else if (event.key === "End") {
      event.preventDefault();
      commitInspectorWidth(inspectorMaxWidth);
    } else if (event.key === "Enter") {
      event.preventDefault();
      commitInspectorWidth(INSPECTOR_DEFAULT_WIDTH);
    }
  };

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const loadTree = useCallback(async (background = false) => {
    const token = loadTokenRef.current + 1;
    loadTokenRef.current = token;
    if (!background) setLoading(true);
    setError(null);
    try {
      const [volumeResult, chapterResult] = await Promise.all([
        novelVolumeList(projectId),
        novelChapterList(projectId),
      ]);
      if (!mountedRef.current || token !== loadTokenRef.current || projectRef.current !== projectId) {
        return;
      }
      setVolumes(volumeResult.volumes);
      setChapters(chapterResult.chapters);
      const requested = initialAppliedRef.current ? null : initialChapterIdRef.current;
      const rememberedId = readManuscriptResume(projectId)?.chapterId;
      const remembered = chapterResult.chapters.find((c) => c.id === rememberedId && c.projectId === projectId);
      if (!selectedRef.current && !requested && remembered) initialFocusRef.current = true;
      setSelectedId((current) => {
        if (requested) {
          // 必须同时校验章节存在且属于当前项目：不能把上一项目的 ID 当成有效目标。
          const target = chapterResult.chapters.find(
            (c) => c.id === requested && c.projectId === projectId,
          );
          // 目标已删除/不属于本项目时回退第一章，而不是停在旧选择。
          return target?.id ?? chapterResult.chapters[0]?.id ?? null;
        }
        if (current && chapterResult.chapters.some((c) => c.id === current)) return current;
        return remembered?.id ?? chapterResult.chapters[0]?.id ?? null;
      });
      if (requested) {
        initialAppliedRef.current = true;
        // 已消费（含回退场景）：父级清掉暂存 ID，下次普通进入正文不再重复跳转。
        onInitialChapterAppliedRef.current?.();
      }
    } catch (e) {
      if (mountedRef.current && token === loadTokenRef.current) {
        setError(errorMessage(e));
      }
    } finally {
      if (mountedRef.current && token === loadTokenRef.current) setLoading(false);
    }
  }, [projectId]);

  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, () => {
    void loadTree(true);
    const id = selectedRef.current;
    if (!id || chapterLoading || savePromiseRef.current || conflictRef.current ||
        draftRef.current !== savedRef.current) return;
    const token = ++chapterTokenRef.current;
    void novelChapterGet(id).then((result) => {
      // 请求期间可能开始输入或保存；绝不能用外部回读覆盖新草稿。
      if (!mountedRef.current || token !== chapterTokenRef.current ||
          projectRef.current !== projectId || selectedRef.current !== id ||
          savePromiseRef.current || conflictRef.current || draftRef.current !== savedRef.current) return;
      setChapter(result.chapter);
      setDraft(result.chapter.content);
      draftRef.current = result.chapter.content;
      savedRef.current = result.chapter.content;
      shaRef.current = result.chapter.contentSha256 ?? null;
    }).catch((e) => {
      if (mountedRef.current && token === chapterTokenRef.current && selectedRef.current === id) {
        setError(errorMessage(e));
      }
    });
  }, draft !== savedRef.current || saveState === "saving" || saveState === "conflict" ||
    busy || renaming !== null || deleteTarget !== null || newVolumeTitle.trim() !== "");

  // 项目切换：父级 selectProject 必须先 await flush，但这里仍做最后一道异步防线。
  // 在 flush 成功前保留旧项目的唯一草稿与界面状态；失败则保留原稿并提示，绝不先清空。
  useEffect(() => {
    if (projectRef.current === projectId) return;
    const token = projectChangeTokenRef.current + 1;
    projectChangeTokenRef.current = token;
    void (async () => {
      const ok = await flushRef.current();
      if (!mountedRef.current || token !== projectChangeTokenRef.current) return;
      if (!ok) {
        if (conflictRef.current) setConflictOpen(true);
        onNoticeRef.current("error", "项目切换已取消：正文尚未保存，已保留当前草稿");
        return;
      }
      projectRef.current = projectId;
      clearTimer();
      savePromiseRef.current = null;
      conflictRef.current = false;
      shaRef.current = null;
      setConflictOpen(false);
      setConfirmReloadOpen(false);
      setVolumes([]);
      setChapters([]);
      setSelectedId(null);
      setChapter(null);
      setDraft("");
      savedRef.current = "";
      setSaveState("idle");
      setRenaming(null);
      setDeleteTarget(null);
      setDeleteError(null);
      void loadTree();
    })();
  }, [projectId, clearTimer, loadTree]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const persistOnce = useCallback(
    async (
      chapterId: string,
      targetProject: string,
      content: string,
      expectedSha: string | null,
    ): Promise<boolean> => {
      const startedAt = performance.now();
      // 只记章节短 ID 与状态；content 绝不上送。
      manuscriptTrace("MANUSCRIPT_SAVE_STARTED", {
        chapterId,
        dirty: true,
        archived: archivedRef.current,
      });
      if (mountedRef.current) setSaveState("saving");
      try {
        // 基线为空（旧章节未回填哈希）时省略第三个参数，保持旧的无条件保存行为；
        // 有基线时后端会在库内正文已被改写时返回 content_conflict 且不写库。
        const result = expectedSha
          ? await novelChapterSaveContent(chapterId, content, expectedSha)
          : await novelChapterSaveContent(chapterId, content);
        // 数据已落库：同一项目/同一章内即使组件已卸载，也要更新已保存基线，
        // 否则卸载后的 flush 循环会误判草稿仍脏并无限重复写库。
        if (projectRef.current === targetProject && selectedRef.current === chapterId) {
          savedRef.current = content;
          let nextSha = result.chapter.contentSha256 ?? null;
          if (!nextSha && mountedRef.current) {
            // 保存成功后后端必定返回新哈希；旧后端或异常路径缺失时重读一次摘要，
            // 避免下次保存拿旧哈希被误判为冲突；重读也失败则基线下沉为 null，
            // 下次保存退化为无条件写（不会因此伪造冲突）。
            try {
              const fresh = await novelChapterGet(chapterId);
              nextSha = fresh.chapter.contentSha256 ?? null;
            } catch {
              nextSha = null;
            }
          }
          if (projectRef.current === targetProject && selectedRef.current === chapterId) {
            shaRef.current = nextSha;
            conflictRef.current = false;
            if (mountedRef.current) {
              setConflictOpen(false);
              setChapters((prev) =>
                prev.map((c) =>
                  c.id === chapterId
                    ? {
                        ...c,
                        wordCount: result.chapter.wordCount,
                        updatedAt: result.chapter.updatedAt,
                      }
                    : c,
                ),
              );
              // 已打开的章节对象也要同步落库时间，否则底部「自动保存于」会停留在
              // 本次编辑会话开始前的旧 updatedAt。
              setChapter((prev) =>
                prev && prev.id === chapterId
                  ? {
                      ...prev,
                      wordCount: result.chapter.wordCount,
                      updatedAt: result.chapter.updatedAt,
                    }
                  : prev,
              );
              setSaveState(draftRef.current === content ? "saved" : "pending");
            }
          }
        }
        manuscriptTrace("MANUSCRIPT_SAVE_COMPLETED", {
          chapterId,
          durationMs: elapsedMs(startedAt),
          result: "ok",
        });
        return true;
      } catch (e) {
        const message = errorMessage(e);
        if (message.startsWith("content_conflict")) {
          // 其他窗口/Agent 已改写正文：不覆盖、不自动重试，保留本地草稿等待用户选择。
          conflictRef.current = true;
          manuscriptTrace("MANUSCRIPT_SAVE_CONFLICT", {
            chapterId,
            durationMs: elapsedMs(startedAt),
            result: "conflict",
          });
          if (mountedRef.current) {
            setSaveState("conflict");
            setConflictOpen(true);
          }
          onNotice(
            "error",
            "本章正文已在其他窗口或 Agent 中被修改；本地草稿已保留，请选择如何处理",
          );
          return false;
        }
        // 保存失败的原始 message 可能含路径：只进诊断中心（Rust 侧会过滤），
        // 终端 trace 只记 result=error。
        manuscriptTrace("MANUSCRIPT_SAVE_FAILED", {
          chapterId,
          durationMs: elapsedMs(startedAt),
          result: "error",
        });
        if (mountedRef.current) setSaveState("error");
        onNotice("error", `正文保存失败：${message}`);
        return false;
      }
    },
    [onNotice],
  );

  /**
   * 单章节串行落盘：同一时刻只允许一个请求；请求结束后若最新草稿仍未保存，
   * 自动再写一次最新版本。并发调用者共享同一轮在途请求，不会产生乱序写入。
   */
  const flush = useCallback(async (): Promise<boolean> => {
    clearTimer();
    const chapterId = selectedRef.current;
    if (!chapterId) return true;
    const targetProject = projectRef.current;
    const startedAt = performance.now();
    manuscriptTrace("MANUSCRIPT_FLUSH_STARTED", {
      chapterId,
      dirty: draftRef.current !== savedRef.current,
      inflight: savePromiseRef.current !== null,
      archived: archivedRef.current,
    });
    /** 所有出口都留一条完成记录：STARTED 没有配对就是「卡在某个 await」的直接证据。 */
    const done = (ok: boolean, result: string): boolean => {
      manuscriptTrace("MANUSCRIPT_FLUSH_COMPLETED", {
        chapterId,
        dirty: draftRef.current !== savedRef.current,
        inflight: savePromiseRef.current !== null,
        archived: archivedRef.current,
        durationMs: elapsedMs(startedAt),
        result,
      });
      return ok;
    };
    /** 归档只读：脏稿无法写库，必须明确拒绝（不能静默丢弃）。 */
    const archivedBlocked = (): boolean => {
      if (mountedRef.current) setSaveState("error");
      onNotice("error", "项目已归档，未保存的正文无法写入；请先恢复为进行中");
      return done(false, "archived");
    };
    if (archivedRef.current) {
      if (draftRef.current === savedRef.current) {
        manuscriptTrace("MANUSCRIPT_FLUSH_SKIPPED_CLEAN", { chapterId, archived: true });
        return done(true, "clean");
      }
      return archivedBlocked();
    }
    // 冲突态绝不强行覆盖：保持本地草稿，等待用户选择载入最新或强制保存。
    if (conflictRef.current) {
      if (mountedRef.current) setSaveState("conflict");
      return done(false, "conflict");
    }
    while (true) {
      if (selectedRef.current !== chapterId || projectRef.current !== targetProject) {
        // 已离开该章节/项目，旧请求不再影响新界面。
        return done(true, "left");
      }
      if (archivedRef.current) {
        return archivedBlocked();
      }
      if (conflictRef.current) {
        if (mountedRef.current) setSaveState("conflict");
        return done(false, "conflict");
      }
      if (draftRef.current === savedRef.current) {
        if (mountedRef.current) {
          setSaveState((s) => (s === "pending" || s === "saving" ? "saved" : s));
        }
        manuscriptTrace("MANUSCRIPT_FLUSH_SKIPPED_CLEAN", { chapterId });
        return done(true, "clean");
      }
      if (savePromiseRef.current) {
        // 复用同一笔在途保存：并发 flush 不产生第二次写入。
        manuscriptTrace("MANUSCRIPT_FLUSH_WAIT_EXISTING_SAVE", {
          chapterId,
          dirty: true,
          inflight: true,
        });
        if (!(await savePromiseRef.current)) return done(false, "inflight-failed");
        continue;
      }
      const content = draftRef.current;
      const promise = persistOnce(chapterId, targetProject, content, shaRef.current);
      savePromiseRef.current = promise;
      const ok = await promise;
      if (savePromiseRef.current === promise) savePromiseRef.current = null;
      if (!ok) return done(false, "save-failed");
      // 继续循环：若用户在保存期间又输入，自动提交最新草稿。
    }
  }, [clearTimer, onNotice, persistOnce]);

  flushRef.current = flush;

  // 向父级注册离开前保存协议；父级切模块/切项目必须 await 它。
  useEffect(() => {
    if (!registerFlush) return;
    registerFlush(() => flushRef.current());
    return () => registerFlush(null);
  }, [registerFlush]);

  // 卸载兜底：不复用旧闭包、不再直接发裸 IPC；与在途请求串行并补交最新草稿。
  // 注意：窗口被强杀时无法等待完成，见验收报告的未验证项。
  useEffect(() => {
    return () => {
      void flushRef.current();
    };
  }, []);

  // 防抖自动保存：正文变化立即标记 pending；900ms 后走同一个串行 flush。
  useEffect(() => {
    draftRef.current = draft;
    if (!selectedId || chapterLoading) return;
    // 冲突态下禁用自动保存：避免每次输入都失败刷屏，等待用户明确处理。
    if (conflictRef.current) return;
    if (archived) {
      if (draft !== savedRef.current) setSaveState("error");
      return;
    }
    if (draft === savedRef.current) {
      if (timerRef.current === null) setSaveState((s) => (s === "error" ? s : "idle"));
      return;
    }
    setSaveState((s) => (s === "saving" ? s : "pending"));
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flushRef.current();
    }, AUTOSAVE_MS);
    return clearTimer;
  }, [draft, selectedId, chapterLoading, archived, clearTimer]);

  // 进入冲突态时停掉可能已排队的自动保存，不再重试写库。
  useEffect(() => {
    if (saveState === "conflict") clearTimer();
  }, [saveState, clearTimer]);

  // 读取选中章节正文：只接受最新一次请求的结果。
  useEffect(() => {
    if (!selectedId) {
      setChapter(null);
      setDraft("");
      savedRef.current = "";
      shaRef.current = null;
      conflictRef.current = false;
      setConflictOpen(false);
      setConfirmReloadOpen(false);
      setChapterLoading(false);
      return;
    }
    const token = chapterTokenRef.current + 1;
    chapterTokenRef.current = token;
    setChapterLoading(true);
    setSaveState("idle");
    conflictRef.current = false;
    setConflictOpen(false);
    setConfirmReloadOpen(false);
    novelChapterGet(selectedId)
      .then((result) => {
        if (!mountedRef.current || token !== chapterTokenRef.current) return;
        setChapter(result.chapter);
        setDraft(result.chapter.content);
        if (initialFocusRef.current) setEditorEngaged(true);
        savedRef.current = result.chapter.content;
        // 读取时的正文哈希就是本次编辑会话的保存基线。
        shaRef.current = result.chapter.contentSha256 ?? null;
      })
      .catch((e) => {
        if (!mountedRef.current || token !== chapterTokenRef.current) return;
        setChapter(null);
        setDraft("");
        shaRef.current = null;
        setSaveState("error");
        onNoticeRef.current("error", `读取章节失败：${errorMessage(e)}`);
      })
      .finally(() => {
        if (mountedRef.current && token === chapterTokenRef.current) setChapterLoading(false);
      });
    return () => {
      chapterTokenRef.current += 1;
    };
  }, [selectedId]);

  // 归档时立即关闭所有可写交互；已输入的正文草稿保留在 textarea，恢复后可重试保存。
  useEffect(() => {
    if (!archived) return;
    setRenaming(null);
    setDeleteTarget(null);
    setDeleteError(null);
    setNewVolumeTitle("");
    setRenameDraft("");
    skipRenameBlurRef.current = true;
  }, [archived]);

  const selectChapter = useCallback(
    async (id: string) => {
      if (id === selectedRef.current) return;
      // 冲突未处理时不切章：切走会用新章节内容覆盖本地未保存草稿，且保存必然失败。
      if (conflictRef.current) {
        setConflictOpen(true);
        return;
      }
      // 保存失败时停留在当前章，避免用下一章覆盖未落盘的草稿。
      if (!(await flushRef.current())) return;
      setSelectedId(id);
    },
    [],
  );

  /** 冲突处理：强制保存本地版本（不带 expectedSha256），成功后以返回哈希作为新基线。 */
  const forceSaveConflict = useCallback(async () => {
    const chapterId = selectedRef.current;
    if (!chapterId) return;
    const targetProject = projectRef.current;
    setConflictBusy(true);
    try {
      const ok = await persistOnce(chapterId, targetProject, draftRef.current, null);
      if (!ok) {
        // 其他窗口恰好在强写前又改了一次：继续停留在冲突态，提示仍在。
        if (conflictRef.current && mountedRef.current) setConflictOpen(true);
        return;
      }
      onNotice("ok", "已保存本地版本，后续保存以本次写入为基线");
      // 强写等待期间用户继续输入：立即补交一次，避免残留草稿等不到防抖计时器。
      if (draftRef.current !== savedRef.current) void flushRef.current();
    } finally {
      if (mountedRef.current) setConflictBusy(false);
    }
  }, [persistOnce, onNotice]);

  /**
   * 冲突处理：载入最新正文。会丢弃本地未保存修改，因此必须走确认框；
   * 载入后把最新哈希作为新基线，并退出冲突态。
   */
  const loadLatestConflict = useCallback(async () => {
    const chapterId = selectedRef.current;
    if (!chapterId) return;
    const targetProject = projectRef.current;
    setConflictBusy(true);
    try {
      const result = await novelChapterGet(chapterId);
      if (
        !mountedRef.current ||
        selectedRef.current !== chapterId ||
        projectRef.current !== targetProject
      ) {
        return;
      }
      chapterTokenRef.current += 1;
      setChapter(result.chapter);
      setDraft(result.chapter.content);
      draftRef.current = result.chapter.content;
      savedRef.current = result.chapter.content;
      shaRef.current = result.chapter.contentSha256 ?? null;
      conflictRef.current = false;
      setSaveState("idle");
      setConfirmReloadOpen(false);
      setConflictOpen(false);
      onNotice("ok", "已载入最新正文，本地未保存修改已丢弃");
    } catch (e) {
      onNotice("error", `载入最新正文失败：${errorMessage(e)}`);
    } finally {
      if (mountedRef.current) setConflictBusy(false);
    }
  }, [onNotice]);

  const sortedVolumes = useMemo(() => [...volumes].sort(byOrder), [volumes]);
  const unfiledChapters = useMemo(
    () => chapters.filter((c) => !c.volumeId).sort(byOrder),
    [chapters],
  );
  const chaptersOf = useCallback(
    (volumeId: string) => chapters.filter((c) => c.volumeId === volumeId).sort(byOrder),
    [chapters],
  );
  /**
   * 全书阅读顺序（卷顺序 → 卷内章顺序 → 未分卷），只用于「上一章 / 下一章」导航与
   * 章节序号；不改变数据排序，也不参与保存决策。找不到所属卷的孤立章节不进入导航，
   * 与左侧可见树保持同一口径。
   */
  const orderedChapters = useMemo(() => {
    const rows: NovelChapterSummary[] = [];
    for (const volume of sortedVolumes) rows.push(...chaptersOf(volume.id));
    rows.push(...unfiledChapters);
    return rows;
  }, [sortedVolumes, chaptersOf, unfiledChapters]);
  const orderedIndex = useMemo(
    () => orderedChapters.findIndex((c) => c.id === selectedId),
    [orderedChapters, selectedId],
  );
  const prevChapter = orderedIndex > 0 ? orderedChapters[orderedIndex - 1] : null;
  const nextChapter =
    orderedIndex >= 0 && orderedIndex < orderedChapters.length - 1
      ? orderedChapters[orderedIndex + 1]
      : null;
  const totalWords = useMemo(
    () => chapters.reduce((sum, c) => sum + c.wordCount, 0),
    [chapters],
  );
  /** 全书是否有任何结构；决定右侧是「开始」还是「选择/补齐」。 */
  const hasContent = sortedVolumes.length > 0 || chapters.length > 0;
  /**
   * 目录搜索（纯前端）：卷名命中显示整卷，章节名命中显示所属卷与匹配章节。
   * 过滤结果不参与任何数据排序或选择状态；清除搜索即恢复完整树。
   */
  const normalizedTreeQuery = treeQuery.trim().toLocaleLowerCase();
  const treeFiltering = normalizedTreeQuery.length > 0;
  const matchesTreeQuery = (title: string) =>
    title.toLocaleLowerCase().includes(normalizedTreeQuery);
  const filteredVolumes = treeFiltering
    ? sortedVolumes
        .map((volume) => {
          const rows = chaptersOf(volume.id);
          const selfMatch = matchesTreeQuery(volume.title);
          return {
            volume,
            rows: selfMatch ? rows : rows.filter((row) => matchesTreeQuery(row.title)),
            selfMatch,
          };
        })
        .filter((group) => group.selfMatch || group.rows.length > 0)
    : [];
  const filteredUnfiled = treeFiltering
    ? unfiledChapters.filter((row) => matchesTreeQuery(row.title))
    : [];
  const treeNoResults =
    treeFiltering && filteredVolumes.length === 0 && filteredUnfiled.length === 0;
  const currentTreeTitle =
    selectedId !== null ? chapters.find((row) => row.id === selectedId)?.title ?? null : null;
  /**
   * 当前章节是否被筛选隐藏：卷名命中时该卷全部章节可见，因此必须按可见结果判断，
   * 不能只看章节标题是否命中。隐藏时编辑器保持当前章节，只给提示与清除入口。
   */
  const currentTreeHidden =
    treeFiltering &&
    currentTreeTitle !== null &&
    !filteredVolumes.some((group) => group.rows.some((row) => row.id === selectedId)) &&
    !filteredUnfiled.some((row) => row.id === selectedId);
  /**
   * 未选中章节时的快捷入口：按最近更新时间取前 6 章。
   * 删除当前章后 `selectedId` 会归 null，但其余章节仍在；此时必须让用户直接
   * 选择已有章节，而不是把他推向「新建第一章」。
   */
  const recentChapters = useMemo(
    () =>
      [...chapters]
        .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
        .slice(0, 6),
    [chapters],
  );
  const currentWordCount = chapterLoading ? (chapter?.wordCount ?? 0) : countWords(draft);

  // 章节位置和章名共用一条页头；原始标题仍用于编辑、保存及辅助技术。
  const chapterPath = useMemo(() => {
    if (!selectedId) return null;
    const item = chapters.find((c) => c.id === selectedId);
    if (!item) return null;
    const volumeTitle = item.volumeId
      ? (volumes.find((v) => v.id === item.volumeId)?.title ?? "")
      : "未分卷";
    const bucket = item.volumeId ? chaptersOf(item.volumeId) : unfiledChapters;
    const index = bucket.findIndex((c) => c.id === item.id);
    return { volumeTitle, ordinal: index >= 0 ? index + 1 : null };
  }, [selectedId, chapters, volumes, chaptersOf, unfiledChapters]);
  const chapterHeaderTitle = chapter?.title ?? "";
  // 只有位置信息已经给出章序号时，才去掉明显分隔的重复前缀；不改原始标题。
  const visibleChapterTitle = chapterPath?.ordinal == null ? chapterHeaderTitle
    : chapterHeaderTitle.replace(/^第\s*(?:\d+|[零〇一二三四五六七八九十百千两]+)\s*章[\s:：、·—-]+(?=\S)/u, "");

  // 章节显示名：与章节选择器同一口径（卷名 / 章名），未分卷显式标注。
  const inspectorChapterLabel = useMemo(() => {
    if (!selectedId) return "";
    const item = chapters.find((c) => c.id === selectedId);
    if (!item) return refChapterLabel({ volumeTitle: "", chapterTitle: chapter?.title ?? "" });
    const volumeTitle = item.volumeId
      ? (volumes.find((v) => v.id === item.volumeId)?.title ?? "")
      : "";
    return refChapterLabel({ volumeTitle, chapterTitle: item.title });
  }, [selectedId, chapters, volumes, chapter]);

  // 保存状态只保留一个紧凑胶囊（页头），不再同时渲染第二份「保存状态文字」；
  // 胶囊文案由真实保存状态 / 归档 / 读取中派生，不展示未接入的目标或进度环。

  const savedAt = formatSavedAt(chapter?.updatedAt);
  // 仅在草稿已落库时展示保存时间：已保存态，或初始加载的非空正文（其 updatedAt 即为上次落库时间）。
  // 空白章节 created/updatedAt 只是建档时间，不能伪装成「自动保存于」；待保存 / 保存中 / 失败同样隐藏。
  const showSavedAt =
    Boolean(savedAt) &&
    !archived &&
    (saveState === "saved" || (saveState === "idle" && draft.trim().length > 0 && draft === savedRef.current));

  // 切章/切项目后先清零，等资料面板重新上报，避免把上一章的人数带到新章节。
  // 同时收起上一章的「开始写这一章」引导：新章节若为空需要重新给一次入口。
  useEffect(() => {
    setChapterCounts(EMPTY_CHAPTER_REF_COUNTS);
    setEditorEngaged(false);
  }, [selectedId, projectId]);

  const runBusy = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, []);

  const addVolume = useCallback(async () => {
    if (archived) {
      onNotice("info", "项目已归档，只读");
      return;
    }
    const title = trimTitle(newVolumeTitle);
    if (!title) {
      onNotice("error", "卷标题不能为空");
      return;
    }
    await runBusy(async () => {
      try {
        const result = await novelVolumeSave({ projectId, title });
        setVolumes((prev) => [...prev, result.volume]);
        setNewVolumeTitle("");
        onNotice("ok", `已新建卷「${result.volume.title}」`);
      } catch (e) {
        onNotice("error", `新建卷失败：${errorMessage(e)}`);
      }
    });
  }, [newVolumeTitle, projectId, runBusy, onNotice, archived]);

  /**
   * 全书空白时的主操作：直接建第一卷，避免用户先去左侧输入卷名再回来。
   * 与左侧「新建卷」走同一条写库路径，只自动给一个可改的默认标题。
   */
  const addFirstVolume = useCallback(async () => {
    if (archived) {
      onNotice("info", "项目已归档，只读");
      return;
    }
    await runBusy(async () => {
      try {
        const result = await novelVolumeSave({
          projectId,
          title: `第 ${sortedVolumes.length + 1} 卷`,
        });
        setVolumes((prev) => [...prev, result.volume]);
        onNotice("ok", `已新建卷「${result.volume.title}」，可在左侧改名`);
      } catch (e) {
        onNotice("error", `新建卷失败：${errorMessage(e)}`);
      }
    });
  }, [projectId, runBusy, onNotice, archived, sortedVolumes.length]);

  /** 空白章节的「开始写这一章」：切到编辑器并聚焦第一行，不预填任何文本。 */
  const startWriting = useCallback(() => {
    setEditorEngaged(true);
  }, []);

  useEffect(() => {
    if (editorEngaged) textareaRef.current?.focus();
  }, [editorEngaged]);

  const addChapter = useCallback(
    async (volumeId: string | null) => {
      if (archived) {
        onNotice("info", "项目已归档，只读");
        return;
      }
      // 新建前先把当前章草稿落盘；失败则中止，避免切走后丢正文。
      if (conflictRef.current) {
        setConflictOpen(true);
        return;
      }
      if (!(await flushRef.current())) return;
      await runBusy(async () => {
        try {
          const result = await novelChapterSave({
            projectId,
            volumeId,
            title: "新章节",
            sortOrder: null,
          });
          setChapters((prev) => [...prev, result.chapter]);
          setSelectedId(result.chapter.id);
          setRenaming(result.chapter.id);
          setRenameDraft(result.chapter.title);
          onNotice("ok", "已新建章节；可直接改标题后开始写作");
        } catch (e) {
          onNotice("error", `新建章节失败：${errorMessage(e)}`);
        }
      });
    },
    [projectId, runBusy, onNotice, archived],
  );

  const startRename = useCallback(
    (id: string, title: string) => {
      if (archived) {
        onNotice("info", "项目已归档，只读");
        return;
      }
      skipRenameBlurRef.current = false;
      setRenaming(id);
      setRenameDraft(title);
      setDeleteTarget(null);
    },
    [archived, onNotice],
  );

  const submitRename = useCallback(async () => {
    if (skipRenameBlurRef.current) {
      skipRenameBlurRef.current = false;
      return;
    }
    if (!renaming) return;
    if (archivedRef.current) {
      setRenaming(null);
      return;
    }
    const title = trimTitle(renameDraft);
    if (!title) {
      onNotice("error", "标题不能为空");
      return;
    }
    const targetId = renaming;
    const volume = volumes.find((v) => v.id === targetId);
    const chapterItem = chapters.find((c) => c.id === targetId);
    await runBusy(async () => {
      try {
        if (volume) {
          const result = await novelVolumeSave({
            id: volume.id,
            projectId,
            title,
            sortOrder: volume.sortOrder,
          });
          setVolumes((prev) => prev.map((v) => (v.id === volume.id ? result.volume : v)));
        } else if (chapterItem) {
          const result = await novelChapterSave({
            id: chapterItem.id,
            projectId,
            volumeId: chapterItem.volumeId,
            title,
            sortOrder: chapterItem.sortOrder,
          });
          setChapters((prev) =>
            prev.map((c) => (c.id === chapterItem.id ? { ...c, title: result.chapter.title } : c)),
          );
          setChapter((prev) => (prev && prev.id === chapterItem.id ? { ...prev, title } : prev));
        } else {
          throw new Error("目标已不存在，请刷新后重试");
        }
        setRenaming(null);
        onNotice("ok", "标题已保存");
      } catch (e) {
        onNotice("error", `重命名失败：${errorMessage(e)}`);
      }
    });
  }, [renaming, renameDraft, volumes, chapters, projectId, runBusy, onNotice]);

  const reorderVolumes = useCallback(
    async (volumeId: string, delta: number) => {
      if (archived) return;
      const list = [...sortedVolumes];
      const index = list.findIndex((v) => v.id === volumeId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= list.length) return;
      const [moved] = list.splice(index, 1);
      list.splice(target, 0, moved);
      await runBusy(async () => {
        try {
          const updated: NovelVolume[] = [];
          for (let i = 0; i < list.length; i += 1) {
            const item = list[i];
            if (item.sortOrder === i) {
              updated.push(item);
            } else {
              const result = await novelVolumeSave({
                id: item.id,
                projectId,
                title: item.title,
                sortOrder: i,
              });
              updated.push(result.volume);
            }
          }
          if (mountedRef.current) setVolumes(updated);
        } catch (e) {
          onNotice("error", `调整卷顺序失败：${errorMessage(e)}`);
          await loadTree();
        }
      });
    },
    [sortedVolumes, projectId, runBusy, onNotice, loadTree, archived],
  );

  /** 同一卷（或未分卷桶）内顺序落库：只在真正变化时调用，避免拖拽空提交。 */
  const persistChapterOrder = useCallback(
    async (rows: NovelChapterSummary[]) => {
      await runBusy(async () => {
        try {
          const updated: NovelChapterSummary[] = [];
          for (let i = 0; i < rows.length; i += 1) {
            const row = rows[i];
            if (row.sortOrder === i) {
              updated.push(row);
            } else {
              const result = await novelChapterSave({
                id: row.id,
                projectId,
                volumeId: row.volumeId,
                title: row.title,
                sortOrder: i,
              });
              updated.push({ ...row, sortOrder: result.chapter.sortOrder });
            }
          }
          if (mountedRef.current) {
            setChapters((prev) => {
              const byId = new Map(updated.map((row) => [row.id, row]));
              return prev.map((row) => byId.get(row.id) ?? row);
            });
          }
        } catch (e) {
          onNotice("error", `调整章节顺序失败：${errorMessage(e)}`);
          await loadTree();
        }
      });
    },
    [projectId, runBusy, onNotice, loadTree],
  );

  const reorderChapters = useCallback(
    async (chapterId: string, delta: number) => {
      if (archived) return;
      const item = chapters.find((c) => c.id === chapterId);
      if (!item) return;
      // 只调整同一卷（或未分卷桶）内顺序，跨卷移动不在 B1 范围。
      const bucket = item.volumeId === null ? unfiledChapters : chaptersOf(item.volumeId);
      const index = bucket.findIndex((c) => c.id === chapterId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= bucket.length) return;
      const rows = [...bucket];
      const [moved] = rows.splice(index, 1);
      rows.splice(target, 0, moved);
      await persistChapterOrder(rows);
    },
    [chapters, chaptersOf, unfiledChapters, archived, persistChapterOrder],
  );

  /** 拖拽到目标行上方/下方：重组同桶数组后一次性落库，不跨卷移动。 */
  const moveChapterTo = useCallback(
    async (chapterId: string, targetId: string, after: boolean) => {
      if (archived || chapterId === targetId) return;
      const item = chapters.find((c) => c.id === chapterId);
      const target = chapters.find((c) => c.id === targetId);
      if (!item || !target || item.volumeId !== target.volumeId) return;
      const bucket =
        item.volumeId === null ? unfiledChapters : chaptersOf(item.volumeId);
      const originalIndex = bucket.findIndex((row) => row.id === chapterId);
      const targetIndex = bucket.findIndex((row) => row.id === targetId);
      if (originalIndex < 0 || targetIndex < 0) return;
      const remaining = bucket.filter((row) => row.id !== chapterId);
      const insertAt = remaining.findIndex((row) => row.id === targetId) + (after ? 1 : 0);
      const rows = [...remaining];
      rows.splice(insertAt, 0, item);
      if (rows.every((row, index) => row.id === bucket[index]?.id)) return;
      await persistChapterOrder(rows);
    },
    [archived, chapters, chaptersOf, unfiledChapters, persistChapterOrder],
  );

  const toggleVolumeCollapsed = useCallback((volumeId: string) => {
    setCollapsedVolumes((previous) => {
      const next = new Set(previous);
      if (next.has(volumeId)) next.delete(volumeId);
      else next.add(volumeId);
      return next;
    });
  }, []);

  const toggleTreeCollapsed = useCallback(() => {
    restoreDirectoryFocus.current = true;
    setTreeCollapsed((value) => !value);
  }, []);

  const settleInFlight = useCallback(async () => {
    clearTimer();
    const pending = savePromiseRef.current;
    if (!pending) return;
    // 删除/丢弃也必须等已发出的正文请求彻底结束，不能让旧请求在删除后再写库。
    await pending;
    if (savePromiseRef.current === pending) savePromiseRef.current = null;
  }, [clearTimer]);

  const requestDeleteChapter = useCallback(
    (item: NovelChapterSummary) => {
      if (archived || busy || deleteBusyRef.current || chapterLoading) return;
      setDeleteError(null);
      setDeleteTarget({ kind: "chapter", chapter: item });
    },
    [archived, busy, chapterLoading],
  );

  const requestDeleteVolume = useCallback(
    (volume: NovelVolume) => {
      if (archived || busy || deleteBusyRef.current || chapterLoading) return;
      setDeleteError(null);
      setDeleteTarget({ kind: "volume", volume });
    },
    [archived, busy, chapterLoading],
  );

  const closeDeleteDialog = useCallback(() => {
    if (deleteBusyRef.current || busy) return;
    deleteImpactTokenRef.current += 1;
    setDeleteTarget(null);
    setDeleteError(null);
  }, [busy]);

  const confirmDelete = useCallback(
    async (discardDraft: boolean) => {
      // 内部兜底 early-return：不能只靠按钮 disabled。归档、在途删除、影响未就绪
      // （加载中 / 查询失败 / 旧快照已作废）一律不发任何写请求。
      if (
        !deleteTarget ||
        !deleteImpact ||
        archivedRef.current ||
        deleteBusyRef.current ||
        busy ||
        deleteImpactState !== "ready"
      ) {
        return;
      }
      deleteBusyRef.current = true;
      setDeleteError(null);
      try {
        await runBusy(async () => {
          const target = deleteTarget;
          const currentSelected = selectedRef.current;
          const currentInTarget =
            target.kind === "chapter"
              ? currentSelected === target.chapter.id
              : chapters.some(
                  (c) => c.id === currentSelected && c.volumeId === target.volume.id,
                );

          if (currentInTarget) {
            if (!discardDraft) {
              const hadLocalChanges = draftRef.current !== savedRef.current || savePromiseRef.current !== null;
              if (!(await flushRef.current())) {
                setDeleteError("正文保存失败，已取消删除；当前草稿仍保留，可重试。");
                return;
              }
              if (hadLocalChanges && deleteTargetRef.current === target && projectRef.current === deleteImpact.projectId) {
                await loadDeleteImpact();
                if (deleteTargetRef.current === target) setDeleteError("正文已保存。请核对更新后的删除影响，再确认删除。");
                return;
              }
            } else {
              // 明确丢弃：不再发起新保存，但必须先等待已经发出的请求结束。
              clearTimer();
              selectedRef.current = null;
              await settleInFlight();
            }
          }

          if (deleteTargetRef.current !== target || projectRef.current !== deleteImpact.projectId) return;
          if (currentInTarget) selectedRef.current = null;
          try {
            await deleteManuscriptStructure(target.kind, deleteImpact);
          } catch (e) {
            if (currentInTarget) selectedRef.current = currentSelected;
            setDeleteError(`删除失败：${errorMessage(e)}`);
            onNotice("error", `删除失败：${errorMessage(e)}`);
            return;
          }

          clearTimer();
          if (target.kind === "chapter") {
            setChapters((prev) => prev.filter((c) => c.id !== target.chapter.id));
            if (currentInTarget) {
              chapterTokenRef.current += 1;
              setSelectedId(null);
              setChapter(null);
              setDraft("");
              savedRef.current = "";
              shaRef.current = null;
              conflictRef.current = false;
              setConflictOpen(false);
              setSaveState("idle");
            }
            onNotice("ok", `已删除章节「${target.chapter.title}」`);
          } else {
            const removed = chapters.filter((c) => c.volumeId === target.volume.id);
            setVolumes((prev) => prev.filter((v) => v.id !== target.volume.id));
            setChapters((prev) => prev.filter((c) => c.volumeId !== target.volume.id));
            if (currentInTarget) {
              chapterTokenRef.current += 1;
              setSelectedId(null);
              setChapter(null);
              setDraft("");
              savedRef.current = "";
              shaRef.current = null;
              conflictRef.current = false;
              setConflictOpen(false);
              setSaveState("idle");
            }
            onNotice("ok", `已删除卷「${target.volume.title}」及其 ${removed.length} 章`);
          }
          setDeleteTarget(null);
          setDeleteError(null);
        });
      } finally {
        deleteBusyRef.current = false;
      }
    },
    [
      deleteTarget,
      busy,
      deleteImpactState,
      deleteImpact,
      loadDeleteImpact,
      runBusy,
      chapters,
      clearTimer,
      settleInFlight,
      onNotice,
    ],
  );

  const renderChapterRow = (item: NovelChapterSummary, options: { searching?: boolean } = {}) => {
    const searching = options.searching ?? false;
    const isSelected = selectedId === item.id;
    const isRenaming = renaming === item.id;
    const isDragging = draggingChapterId === item.id;
    const dropState =
      dropTarget?.id === item.id && !isDragging ? (dropTarget.after ? "after" : "before") : null;
    const bucketRows = item.volumeId === null ? unfiledChapters : chaptersOf(item.volumeId);
    const bucketSize = bucketRows.length;
    const bucketIndex = bucketRows.findIndex((c) => c.id === item.id);
    const canDrag = !searching && !archived && !busy;
    const chapterMenuItems: DropdownMenuItem[] = [
      {
        key: "rename",
        label: "重命名",
        icon: <Pencil size={13} />,
        disabled: busy || archived,
        onSelect: () => startRename(item.id, item.title),
      },
      {
        key: "move-up",
        label: "上移一位",
        icon: <ChevronUp size={13} />,
        disabled: busy || archived || bucketIndex <= 0,
        onSelect: () => void reorderChapters(item.id, -1),
      },
      {
        key: "move-down",
        label: "下移一位",
        icon: <ChevronDown size={13} />,
        disabled: busy || archived || bucketIndex < 0 || bucketIndex >= bucketSize - 1,
        onSelect: () => void reorderChapters(item.id, 1),
      },
      { key: "separator", separator: true },
      {
        key: "delete",
        label: "删除章节",
        icon: <Trash2 size={13} />,
        danger: true,
        disabled: busy || archived || chapterLoading,
        onSelect: () => requestDeleteChapter(item),
      },
    ];
    return (
      <div
        key={item.id}
        className={`manuscript-chapter ${isSelected ? "is-active" : ""} ${
          searching ? "is-filtered" : ""
        } ${isDragging ? "is-dragging" : ""} ${dropState ? `is-drop-${dropState}` : ""}`}
        onDragOver={(event) => {
          if (!draggingChapterId || draggingChapterId === item.id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const rect = event.currentTarget.getBoundingClientRect();
          const after = event.clientY > rect.top + rect.height / 2;
          setDropTarget({ id: item.id, after });
        }}
        onDrop={(event) => {
          if (!draggingChapterId) return;
          event.preventDefault();
          const dragged = draggingChapterId;
          const drop = dropTarget;
          setDraggingChapterId(null);
          setDropTarget(null);
          if (drop?.id === item.id) void moveChapterTo(dragged, item.id, drop.after);
        }}
      >
        {isRenaming ? (
          <input
            className="ws-input manuscript-rename-input"
            value={renameDraft}
            autoFocus
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                void submitRename();
                skipRenameBlurRef.current = true;
              }
              if (e.key === "Escape") {
                skipRenameBlurRef.current = true;
                setRenaming(null);
              }
            }}
            onBlur={() => void submitRename()}
            aria-label="章节标题"
          />
        ) : (
          <>
            {/* 第一行只放序号与标题；字数与操作下沉为次级行，标题不被按钮挤占。 */}
            <div className="manuscript-chapter-main">
              {canDrag && (
                <span
                  className="manuscript-drag-handle"
                  draggable
                  data-tip="拖动调整同卷章节顺序"
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", item.id);
                    setDraggingChapterId(item.id);
                    setDropTarget(null);
                  }}
                  onDragEnd={() => {
                    setDraggingChapterId(null);
                    setDropTarget(null);
                  }}
                  aria-hidden="true"
                >
                  <GripVertical size={11} />
                </span>
              )}
              {!searching && (
                <span className="manuscript-chapter-index" aria-hidden="true">
                  {bucketIndex >= 0 ? bucketIndex + 1 : "·"}
                </span>
              )}
              <button
                type="button"
                className="manuscript-chapter-title"
                onClick={() => void selectChapter(item.id)}
                aria-current={isSelected ? "true" : undefined}
                data-tip={item.title}
              >
                {item.title}
              </button>
            </div>
            <div className="manuscript-chapter-sub">
              <span className="manuscript-count">{item.wordCount} 字</span>
              {!searching && (
                <span className="manuscript-row-actions">
                  <DropdownMenu
                    menuLabel={`章节「${item.title}」更多操作`}
                    items={chapterMenuItems}
                    side="bottom"
                    alignment="end"
                    trigger={({ ref, expanded, onClick, onKeyDown }) => (
                      <button
                        ref={(el) => ref(el)}
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        aria-label={`章节「${item.title}」更多操作`}
                        aria-haspopup="menu"
                        aria-expanded={expanded}
                        disabled={busy || archived || chapterLoading}
                        onClick={onClick}
                        onKeyDown={onKeyDown}
                      >
                        <MoreHorizontal size={12} />
                      </button>
                    )}
                  />
                </span>
              )}
            </div>
          </>
        )}
      </div>
    );
  };

  const renderVolumeBlock = (
    volume: NovelVolume | null,
    rowsOverride?: NovelChapterSummary[],
    searching = false,
  ) => {
    const key = volume ? volume.id : "unfiled";
    const title = volume ? volume.title : "未分卷";
    /* 卷字数永远按完整章节数据统计；搜索只收窄可见行，不得改变统计口径。 */
    const allRows = volume ? chaptersOf(volume.id) : unfiledChapters;
    const visibleRows = rowsOverride ?? allRows;
    const words = allRows.reduce((sum, c) => sum + c.wordCount, 0);
    const isRenaming = volume ? renaming === volume.id : false;
    const index = volume ? sortedVolumes.findIndex((v) => v.id === volume.id) : -1;
    const containsSelected = visibleRows.some((row) => row.id === selectedId);
    const collapsed = Boolean(volume && !searching && collapsedVolumes.has(volume.id));
    const volumeMenuItems: DropdownMenuItem[] = volume
      ? [
          {
            key: "rename",
            label: "重命名卷",
            icon: <Pencil size={13} />,
            disabled: archived,
            onSelect: () => startRename(volume.id, volume.title),
          },
          {
            key: "move-up",
            label: "上移一卷",
            icon: <ChevronUp size={13} />,
            disabled: busy || archived || index <= 0,
            onSelect: () => void reorderVolumes(volume.id, -1),
          },
          {
            key: "move-down",
            label: "下移一卷",
            icon: <ChevronDown size={13} />,
            disabled: busy || archived || index < 0 || index >= sortedVolumes.length - 1,
            onSelect: () => void reorderVolumes(volume.id, 1),
          },
          { key: "separator", separator: true },
          {
            key: "delete",
            label: "删除卷及章节",
            icon: <Trash2 size={13} />,
            danger: true,
            disabled: busy || archived || chapterLoading,
            onSelect: () => requestDeleteVolume(volume),
          },
        ]
      : [];
    return (
      <section
        className={`manuscript-volume ${containsSelected ? "is-current" : ""} ${
          searching ? "is-filtered" : ""
        } ${collapsed ? "is-collapsed" : ""}`}
        key={key}
        aria-label={title}
      >
        <header className="manuscript-volume-head">
          <div className="manuscript-volume-head-main">
            {volume && (
              <button
                type="button"
                className="manuscript-volume-collapse"
                aria-label={`${collapsed ? "展开" : "折叠"}卷「${volume.title}」`}
                aria-expanded={!collapsed}
                onClick={() => toggleVolumeCollapsed(volume.id)}
              >
                {collapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
              </button>
            )}
            <span
              className="manuscript-node-kind"
              data-kind={volume ? "volume" : "unfiled"}
              aria-hidden="true"
            >
              {volume ? "卷" : "章"}
            </span>
            {isRenaming && volume ? (
              <input
                className="ws-input manuscript-rename-input"
                value={renameDraft}
                autoFocus
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void submitRename();
                    skipRenameBlurRef.current = true;
                  }
                  if (e.key === "Escape") {
                    skipRenameBlurRef.current = true;
                    setRenaming(null);
                  }
                }}
                onBlur={() => void submitRename()}
                aria-label="卷标题"
              />
            ) : (
              <button
                type="button"
                className="manuscript-volume-title"
                onClick={() => volume && startRename(volume.id, volume.title)}
                disabled={!volume || archived}
                data-tip={volume ? "点击重命名" : undefined}
              >
                {title}
              </button>
            )}
          </div>
          <div className="manuscript-volume-head-sub">
            <span className="manuscript-count">{words} 字</span>
            {volume && !isRenaming && !searching && (
              <span className="manuscript-row-actions manuscript-volume-actions">
                <DropdownMenu
                  menuLabel={`卷「${volume.title}」更多操作`}
                  items={volumeMenuItems}
                  side="bottom"
                  alignment="end"
                  trigger={({ ref, expanded, onClick, onKeyDown }) => (
                    <button
                      ref={(el) => ref(el)}
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      aria-label={`卷「${volume.title}」更多操作`}
                      aria-haspopup="menu"
                      aria-expanded={expanded}
                      disabled={busy || archived || chapterLoading}
                      onClick={onClick}
                      onKeyDown={onKeyDown}
                    >
                      <MoreHorizontal size={12} />
                    </button>
                  )}
                />
              </span>
            )}
          </div>
        </header>
        {!collapsed && (
          <>
            {!searching && visibleRows.length === 0 && (
              <div className="manuscript-empty-row">本卷还没有章节</div>
            )}
            {visibleRows.map((row) => renderChapterRow(row, { searching }))}
            {!searching && (
              <div className="manuscript-add">
                <button
                  type="button"
                  className="ws-btn manuscript-add-btn"
                  disabled={busy || archived}
                  onClick={() => void addChapter(volume ? volume.id : null)}
                >
                  <Plus size={11} /> 新建章节
                </button>
              </div>
            )}
          </>
        )}
      </section>
    );
  };

  const deleteInfo = useMemo(() => {
    if (!deleteTarget) return null;
    if (deleteTarget.kind === "chapter") {
      const row = chapters.find((c) => c.id === deleteTarget.chapter.id) ?? deleteTarget.chapter;
      const isCurrent = selectedRef.current === row.id;
      const dirty =
        isCurrent && (draft !== savedRef.current || savePromiseRef.current !== null);
      return { kind: "chapter" as const, title: row.title, dirty };
    }
    const volume = volumes.find((v) => v.id === deleteTarget.volume.id) ?? deleteTarget.volume;
    const rows = chapters.filter((c) => c.volumeId === volume.id);
    const current = rows.find((c) => c.id === selectedRef.current);
    const dirty =
      Boolean(current) && (draft !== savedRef.current || savePromiseRef.current !== null);
    return { kind: "volume" as const, title: volume.title, dirty };
  }, [deleteTarget, chapters, volumes, draft, selectedId, chapterLoading, saveState]);

  /**
   * 唯一的保存状态展示：文案 + 胶囊色调。页头不再渲染第二份重复文字，
   * 「保存失败」时另配一个重试按钮（唯一可执行入口）。
   */
  const savePill = (() => {
    const label = (() => {
      if (archived) {
        return draft !== savedRef.current ? "项目已归档，正文未保存" : "项目已归档，只读";
      }
      if (chapterLoading) return "读取正文…";
      if (saveState === "conflict") return "正文冲突";
      if (saveState === "saving") return "保存中…";
      if (saveState === "saved") return "已自动保存";
      if (saveState === "error") return "保存失败，可重试";
      if (saveState === "pending" || (selectedId && draft !== savedRef.current)) return "待保存";
      return "自动保存";
    })();
    const tone: "muted" | "saved" | "saving" | "pending" | "error" = archived
      ? draft !== savedRef.current
        ? "error"
        : "muted"
      : chapterLoading
        ? "pending"
        : saveState === "conflict"
          ? "error"
          : saveState === "error"
            ? "error"
          : saveState === "saving"
            ? "saving"
            : saveState === "saved"
              ? "saved"
              : saveState === "pending" || draft !== savedRef.current
                ? "pending"
                : "muted";
    return { label, tone };
  })();

  // 所有删除按钮（含「保存后删除」「丢弃草稿并删除」）统一禁用条件：
  // 归档只读 / 删除在途 / 正文读取中 / 影响加载中 / 影响查询失败。
  // 失败态不得把上一次成功快照当可删状态；confirmDelete 内部另有 early-return 兜底。
  const deleteBlocked =
    archived ||
    busy ||
    chapterLoading ||
    deleteImpactState === "loading" ||
    deleteImpactState === "error";

  const volumeTitleFor = (volumeId: string | null) =>
    volumes.find((volume) => volume.id === volumeId)?.title ?? "未分卷";
  const firstVolumeTitle = sortedVolumes[0]?.title ?? "第一卷";

  const archivedEmptyState = (
    <WorkspaceState
      kind="archived"
      density="block"
      className="manuscript-editor-state"
      icon={<Archive size={18} aria-hidden="true" />}
      title="项目已归档，暂无正文"
      hint="恢复为进行中后才能建立卷与章节；已有章节仍可从左侧选择查看。"
      testId="manuscript-archived-empty"
    />
  );

  const loadingEmptyState = (
    <WorkspaceState
      kind="loading"
      density="block"
      className="manuscript-editor-state"
      title="正在读取卷与章节…"
      hint="读取完成后会显示卷章结构或第一段写作引导。"
      testId="manuscript-editor-loading"
    />
  );

  const errorEmptyState = (
    <WorkspaceState
      kind="error"
      density="block"
      className="manuscript-editor-state"
      title="章节结构读取失败"
      hint={error || "暂时无法读取本书的卷与章节。"}
      action={
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void loadTree()}>
          重试
        </button>
      }
      testId="manuscript-editor-error"
    />
  );

  const welcomeEmptyState = (
    <EmptyState
      size="fill"
      className="manuscript-welcome"
      icon={<BookOpen size={24} />}
      title="从第一句话开始"
      hint={
        <>
          <span className="manuscript-welcome-lead">
            这本书还没有卷与章节。先建立第一卷来组织故事，或跳过卷直接写第一章；正文按章自动保存到本地数据库。
          </span>
          <ol className="manuscript-welcome-steps" aria-label="写作流程">
            <li>
              <span className="manuscript-welcome-step-index" aria-hidden="true">1</span>
              <span className="manuscript-welcome-step-copy">
                <strong>建立卷</strong>
                <small>按阶段组织章节</small>
              </span>
            </li>
            <li>
              <span className="manuscript-welcome-step-index" aria-hidden="true">2</span>
              <span className="manuscript-welcome-step-copy">
                <strong>写第一章</strong>
                <small>从空白正文开始</small>
              </span>
            </li>
            <li>
              <span className="manuscript-welcome-step-index" aria-hidden="true">3</span>
              <span className="manuscript-welcome-step-copy">
                <strong>自动保存</strong>
                <small>停止输入约 1 秒落盘</small>
              </span>
            </li>
          </ol>
        </>
      }
      action={
        <button
          type="button"
          className="ws-btn ws-btn-primary"
          disabled={busy}
          onClick={() => void addFirstVolume()}
        >
          <Plus size={12} /> 新建第一卷
        </button>
      }
      secondaryAction={
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          disabled={busy}
          onClick={() => void addChapter(null)}
        >
          直接写第一章
        </button>
      }
      testId="manuscript-welcome"
    />
  );

  const volumeEmptyState = (
    <EmptyState
      size="fill"
      className="manuscript-stage-empty"
      icon={<Layers size={22} />}
      title={`「${firstVolumeTitle}」还没有章节`}
      hint="在左侧这一卷下新建章节后，编辑器会在这里打开。章节按顺序排列，可以随时重命名或调整位置。"
      testId="manuscript-volume-empty"
    >
      <div className="manuscript-next-step" aria-label="下一步">
        <span className="manuscript-eyebrow">下一步</span>
        <span>
          左侧「{firstVolumeTitle}」<ChevronRight size={12} aria-hidden="true" />「新建章节」
        </span>
      </div>
    </EmptyState>
  );

  const chapterSelectState = (
    <EmptyState
      size="fill"
      className="manuscript-chapter-select"
      icon={<MousePointerClick size={22} />}
      title="选择一章继续写"
      hint={
        archived
          ? "项目已归档：仍可从左侧或下面的最近章节选择查看，恢复为进行中后才能继续编辑。"
          : "左侧按卷展开章节；选中后正文会在工作区打开，保存状态也会随之恢复。"
      }
      testId="manuscript-select-chapter"
    >
      <div className="manuscript-chapter-picker" aria-label="最近章节">
        {recentChapters.map((item) => (
          <button
            key={item.id}
            type="button"
            className="manuscript-picker-item"
            onClick={() => void selectChapter(item.id)}
          >
            <span className="manuscript-picker-path">{volumeTitleFor(item.volumeId)}</span>
            <span className="manuscript-picker-title">{item.title}</span>
            <span className="manuscript-picker-meta">{item.wordCount} 字</span>
          </button>
        ))}
      </div>
    </EmptyState>
  );

  const blankEditor = loading
    ? loadingEmptyState
    : error
      ? errorEmptyState
      : !hasContent
        ? archived
          ? archivedEmptyState
          : welcomeEmptyState
        : sortedVolumes.length > 0 && chapters.length === 0
          ? archived
            ? archivedEmptyState
            : volumeEmptyState
          : chapterSelectState;

  /** 记忆宽度可能大于当前 frame 允许值；渲染时夹住，不让旧宽度把正文压到 520px 以下。 */
  const renderedInspectorWidth = Math.min(inspectorWidth, inspectorMaxWidth ?? INSPECTOR_MAX_WIDTH);

  return (
    <div
      className={`manuscript-root novel-msx-root${treeCollapsed ? " is-tree-collapsed" : ""}${
        immersiveMode ? " is-focus-mode" : ""
      }`}
      data-reading-width={readingWidth}
    >
      <WorkspaceSplit
        id="novel-manuscript"
        sidebarLabel="卷章目录"
        defaultWidth={280}
        minWidth={260}
        maxWidth={320}
        sidebar={
          <div className="manuscript-tree" id={directoryId} inert={treeCollapsed}>
            <div className="manuscript-tree-head">
              <div className="manuscript-tree-head-copy">
                <strong>卷章目录</strong>
                <span className="ws-meta">
                  全书 {totalWords} 字 · {chapters.length} 章 · {sortedVolumes.length} 卷
                </span>
              </div>
              <button
                type="button"
                className="ws-btn ws-btn-quiet manuscript-tree-collapse"
                ref={directoryCollapseRef}
                aria-label="收起卷章目录"
                aria-expanded={!treeCollapsed}
                aria-controls={directoryId}
                data-tip="收起卷章目录"
                onClick={toggleTreeCollapsed}
              >
                <PanelLeftClose size={16} aria-hidden="true" />
              </button>
            </div>
            {/* 全书为空时不在树里再放一份创建入口：右侧大空态是唯一第一步。
                有结构后才显示「新建卷」工具条，避免同一动作出现两次。 */}
            {!loading && !error && hasContent && (
              <div className="manuscript-toolbar">
                <input
                  className="ws-input manuscript-volume-input"
                  placeholder="新建卷标题"
                  aria-label="新建卷标题"
                  value={newVolumeTitle}
                  disabled={archived || busy}
                  onChange={(e) => setNewVolumeTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void addVolume();
                  }}
                />
                <button
                  type="button"
                  className="ws-btn ws-btn-primary manuscript-new-volume"
                  disabled={archived || busy || !newVolumeTitle.trim()}
                  onClick={() => void addVolume()}
                >
                  <Plus size={11} /> 新建卷
                </button>
              </div>
            )}
            {/* 目录搜索只过滤卷名/章节名：纯前端、无 IPC、不读正文，也不改变选中章节。 */}
            {!loading && !error && hasContent && (
              <div className="manuscript-tree-search">
                <Search size={13} className="manuscript-tree-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="ws-input"
                  value={treeQuery}
                  placeholder="搜索卷名或章节名"
                  aria-label="搜索卷名或章节名"
                  onChange={(e) => setTreeQuery(e.target.value)}
                />
                {treeQuery.length > 0 && (
                  <button
                    type="button"
                    className="manuscript-tree-search-clear"
                    aria-label="清除目录搜索"
                    onClick={() => setTreeQuery("")}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            {!loading && !error && hasContent && currentTreeHidden && !treeNoResults && (
              <div className="manuscript-search-note" role="status">
                <Info size={11} aria-hidden="true" />
                <span>
                  当前章节「{currentTreeTitle}」不在筛选结果中，正文继续保留。
                </span>
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  onClick={() => setTreeQuery("")}
                >
                  清除筛选
                </button>
              </div>
            )}
            <div className="manuscript-tree-scroll" ref={treeScrollRef}>
              {loading ? (
                <WorkspaceState
                  kind="loading"
                  density="inline"
                  className="manuscript-tree-state"
                  title="正在读取卷与章节…"
                  testId="manuscript-tree-loading"
                />
              ) : error ? (
                <WorkspaceState
                  kind="error"
                  density="block"
                  className="manuscript-tree-state"
                  title="读取章节树失败"
                  hint={error}
                  action={
                    <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void loadTree()}>
                      重试
                    </button>
                  }
                  testId="manuscript-tree-error"
                />
              ) : !hasContent ? (
                <div className="manuscript-tree-placeholder" data-testid="manuscript-tree-empty">
                  <span className="manuscript-eyebrow">结构</span>
                  <p className="manuscript-tree-placeholder-title">卷与章节会显示在这里</p>
                  <p className="ws-meta">
                    {archived
                      ? "项目已归档：恢复为进行中后才能建立卷与章节。"
                      : "先在右侧建立第一卷，或直接写第一章。"}
                  </p>
                </div>
              ) : treeFiltering ? (
                treeNoResults ? (
                  <WorkspaceState
                    kind="no-results"
                    density="block"
                    className="manuscript-tree-state"
                    title="没有匹配的卷或章节"
                    hint={`没有找到与「${treeQuery.trim()}」匹配的结果。`}
                    action={
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        onClick={() => setTreeQuery("")}
                      >
                        清除搜索
                      </button>
                    }
                    testId="manuscript-tree-no-results"
                  />
                ) : (
                  <>
                    {filteredVolumes.map(({ volume, rows }) =>
                      renderVolumeBlock(volume, rows, true),
                    )}
                    {filteredUnfiled.length > 0
                      ? renderVolumeBlock(null, filteredUnfiled, true)
                      : null}
                  </>
                )
              ) : (
                <>
                  {sortedVolumes.map((volume) => renderVolumeBlock(volume))}
                  {unfiledChapters.length > 0 ? (
                    renderVolumeBlock(null)
                  ) : sortedVolumes.length > 0 ? (
                    /* 保留「未分卷章节」能力，但不再展开一整块空态/大按钮：
                       一行紧凑入口，避免和卷下的「新建章节」抢注意力。 */
                    <section className="manuscript-unfiled-row" aria-label="未分卷">
                      <span className="manuscript-node-kind" data-kind="unfiled" aria-hidden="true">
                        章
                      </span>
                      <span className="manuscript-unfiled-title">未分卷</span>
                      <span className="manuscript-count">0 字</span>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet manuscript-unfiled-add"
                        aria-label="在未分卷下新建章节"
                        disabled={busy || archived}
                        onClick={() => void addChapter(null)}
                      >
                        <Plus size={11} aria-hidden="true" />
                      </button>
                    </section>
                  ) : null}
                </>
              )}
            </div>
          </div>
        }
      >
        {/* 右侧：中央正文 + 本章资料检查器（同层 flex，不再嵌套 WorkspaceSplit）。
            容器查询放在外层 frame：CSS 容器不能查询自身，把 container-type 写在本层
            会导致 flex-direction 永远停在 row（1280 下正文被压到 76px）。 */}
        <div
          className="manuscript-workbench-frame"
          data-inspector-layout={narrowLayout ? "drawer" : "docked"}
          ref={workbenchFrameRef}
          style={{ "--msx-inspector-w": `${renderedInspectorWidth}px` } as CSSProperties}
        >
        <div className="manuscript-workbench">
        {treeCollapsed && (
          <div className="manuscript-tree-rail">
            <button
              type="button"
              className="manuscript-tree-rail-btn"
              ref={directoryExpandRef}
              aria-label="展开卷章目录"
              aria-expanded={!treeCollapsed}
              aria-controls={directoryId}
              data-tip="展开卷章目录"
              onClick={toggleTreeCollapsed}
            >
              <PanelLeftOpen size={16} aria-hidden="true" />
              <span>目录</span>
            </button>
          </div>
        )}
        <section className="manuscript-editor" aria-label="正文编辑器">
          {!selectedId && !chapterLoading && blankEditor}
          {selectedId && chapterLoading && (
            <div className="ws-state" data-tone="muted">
              <Loader2 size={12} className="ws-spin" /> 正在读取正文…
            </div>
          )}
          {selectedId && !chapterLoading && (
            <>
              <header className="manuscript-editor-head">
                <nav className="novel-msx-breadcrumb" aria-label="章节位置">
                  {chapterPath ? (
                    <>
                      <span className="novel-msx-breadcrumb-path">{chapterPath.volumeTitle}</span>
                      {chapterPath.ordinal !== null && (
                        <>
                          <span className="novel-msx-breadcrumb-sep" aria-hidden="true">
                            /
                          </span>
                          <span className="novel-msx-breadcrumb-path">
                            第 {chapterPath.ordinal} 章
                          </span>
                        </>
                      )}
                      {chapter && (
                        <>
                          <span className="novel-msx-breadcrumb-sep" aria-hidden="true">/</span>
                          <h2 className="manuscript-editor-title" aria-label={chapterHeaderTitle} data-tip={chapterHeaderTitle}>
                            {visibleChapterTitle}
                          </h2>
                        </>
                      )}
                    </>
                  ) : (
                    <h2 className="manuscript-editor-title" data-tip={chapter?.title}>
                      {chapter?.title ?? "（章节已删除）"}
                    </h2>
                  )}
                </nav>
                <div className="novel-msx-head-right">
                  {onOpenRevisions && selectedId && (
                    <button type="button" className="ws-btn" disabled={busy || chapterLoading}
                      onClick={() => onOpenRevisions(selectedId)}>版本与差异</button>
                  )}
                  {onOpenOutline && <button type="button" className="ws-btn" disabled={archived || busy || chapterLoading}
                    onClick={onOpenOutline}>按大纲写下一章</button>}
                  <span
                    className="novel-msx-pill"
                    data-tone={savePill.tone}
                    role="status"
                    aria-live="polite"
                  >
                    {saveState === "saved" && <CheckCircle2 size={12} />}
                    {savePill.tone === "error" && <AlertCircle size={12} />}
                    {(saveState === "pending" || saveState === "saving") && (
                      <span className="manuscript-save-dot" aria-hidden="true" />
                    )}
                    {savePill.label}
                  </span>
                  {saveState === "conflict" && !conflictOpen && !archived && (
                    <button
                      type="button"
                      className="ws-btn"
                      onClick={() => setConflictOpen(true)}
                    >
                      处理冲突
                    </button>
                  )}
                  {saveState === "error" && !archived && !conflictRef.current && (
                    <button
                      type="button"
                      className="ws-btn"
                      onClick={() => void flushRef.current()}
                    >
                      重试保存
                    </button>
                  )}
                  {/* 上下章切换：按真实卷/章顺序导航，切换前仍走原有落盘守卫。 */}
                  <div className="novel-msx-chapter-nav" role="group" aria-label="章节切换">
                    <button
                      type="button"
                      className="novel-msx-chapter-btn"
                      aria-label="上一章"
                      data-tip={prevChapter ? `上一章：${prevChapter.title}` : "已经是第一章"}
                      disabled={!prevChapter}
                      onClick={() => prevChapter && void selectChapter(prevChapter.id)}
                    >
                      <ChevronLeft size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="novel-msx-chapter-btn"
                      aria-label="下一章"
                      data-tip={nextChapter ? `下一章：${nextChapter.title}` : "已经是最后一章"}
                      disabled={!nextChapter}
                      onClick={() => nextChapter && void selectChapter(nextChapter.id)}
                    >
                      <ChevronRight size={12} aria-hidden="true" />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="ws-btn manuscript-inspector-toggle"
                    aria-expanded={inspectorOpen}
                    aria-controls="manuscript-chapter-context"
                    data-tip={inspectorOpen ? "收起本章资料" : "展开本章资料"}
                    onClick={() => setInspectorIntent({ open: !inspectorOpen, source: "manual" })}
                  >
                    {inspectorOpen ? <PanelRightClose size={12} /> : <PanelRightOpen size={12} />}
                    本章资料
                  </button>
                </div>
              </header>
              {archived && (
                <div className="ws-notice manuscript-archived-note" data-tone="info">
                  项目已归档：正文可查看，恢复为进行中后才能继续编辑。
                </div>
              )}
              {conflictOpen && !archived && (
                <div className="ws-notice manuscript-conflict-note" data-tone="error" role="alert">
                  <AlertCircle size={13} />
                  <div className="manuscript-conflict-copy">
                    <strong>正文冲突，草稿已保留</strong>
                    <span>
                      本章正文已在其他窗口或 Agent 中被修改。请选择载入最新正文，
                      或保存我的版本覆盖远端。
                    </span>
                  </div>
                  <div className="ws-resource-toolbar">
                    <button
                      type="button"
                      className="ws-btn"
                      disabled={conflictBusy}
                      onClick={() => setConfirmReloadOpen(true)}
                    >
                      载入最新正文
                    </button>
                    <button
                      type="button"
                      className="ws-btn ws-btn-primary"
                      disabled={conflictBusy}
                      onClick={() => void forceSaveConflict()}
                    >
                      保存我的版本
                    </button>
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      disabled={conflictBusy}
                      onClick={() => setConflictOpen(false)}
                    >
                      稍后处理
                    </button>
                  </div>
                </div>
              )}
              {draft.length === 0 && !archived && !editorEngaged ? (
                <EmptyState
                  size="fill"
                  className="manuscript-blank-chapter"
                  icon={<Pencil size={22} />}
                  title="这一章还没有正文"
                  hint="从第一句话开始；停止输入约 1 秒后自动保存到本地数据库，也可以随时手动切换章节。"
                  action={
                    <button
                      type="button"
                      className="ws-btn ws-btn-primary"
                      onClick={startWriting}
                    >
                      开始写这一章
                    </button>
                  }
                  testId="manuscript-blank-chapter"
                />
              ) : (
                <textarea
                  ref={textareaRef}
                  className="manuscript-textarea"
                  value={draft}
                  readOnly={archived}
                  spellCheck={false}
                  placeholder="在这里写正文…（纯文本，自动保存）"
                  aria-label={`${chapter?.title ?? "章节"}正文`}
                  onChange={(e) => { setDraft(e.target.value); rememberPosition(e.currentTarget); }}
                  onSelect={(e) => rememberPosition(e.currentTarget)}
                  onScroll={(e) => rememberPosition(e.currentTarget)}
                  onBlur={(e) => {
                    rememberPosition(e.currentTarget);
                    if (!archived) void flushRef.current();
                  }}
                />
              )}
              <div className="novel-msx-footer">
                <div className="novel-msx-footer-group">
                  {showSavedAt && (
                    <span className="novel-msx-footer-item">
                      最近保存 {savedAt}
                    </span>
                  )}
                  <span className="novel-msx-footer-item manuscript-editor-stats">
                    <span>本章 {currentWordCount} 字</span>
                    <span aria-hidden="true">·</span>
                    <span>全书 {totalWords} 字</span>
                  </span>
                  <span className="manuscript-editor-facts">
                    <span
                      className="manuscript-fact"
                      data-tip={`本章 ${chapterCounts.characters} 位人物（实际出场 ${chapterCounts.onStage}，仅提及 ${chapterCounts.mentioned}）`}
                    >
                      <Users size={11} aria-hidden="true" />
                      <span>
                        人物 <strong>{chapterCounts.characters}</strong>
                      </span>
                    </span>
                    <span className="manuscript-fact" data-tip={`本章 ${chapterCounts.locations} 处地点`}>
                      <MapPin size={11} aria-hidden="true" />
                      <span>
                        地点 <strong>{chapterCounts.locations}</strong>
                      </span>
                    </span>
                  </span>
                </div>
                <div className="novel-msx-footer-group">
                  <div className="novel-msx-width-switch" role="group" aria-label="正文阅读宽度">
                    {(
                      [
                        { id: "comfort" as const, label: "舒适" },
                        { id: "wide" as const, label: "宽屏" },
                      ]
                    ).map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className="novel-msx-width-btn"
                        aria-pressed={readingWidth === option.id}
                        data-tip={
                          option.id === "comfort"
                            ? "约 46 汉字/行，适合沉浸阅读"
                            : "约 58 汉字/行，宽窗口下一次看更多"
                        }
                        onClick={() => setReadingWidth(option.id)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                  <span
                    className="novel-msx-footer-item novel-msx-hint"
                    data-tip={EDITOR_HINT}
                  >
                    <Info size={12} aria-hidden="true" />
                    <span className="sr-only">{EDITOR_HINT}</span>
                  </span>
                </div>
              </div>
            </>
          )}
        </section>

        {/*
          本章资料检查器：选中章节后才挂载；折叠用 hidden 而不是卸载，
          这样头部计数与面板状态保持一致，重新展开也不会重复读库。
        */}
        {selectedId && inspectorOpen && !narrowLayout && (
          <div
            className={`ui-resizer ui-resizer--edge-end manuscript-inspector-resizer${
              inspectorResizing ? " is-dragging" : ""
            }`}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整本章资料宽度"
            aria-controls="manuscript-chapter-context"
            aria-valuemin={INSPECTOR_MIN_WIDTH}
            aria-valuemax={inspectorMaxWidth ?? undefined}
            aria-valuenow={renderedInspectorWidth}
            tabIndex={0}
            data-tip="拖动调整资料栏宽度；方向键微调，双击恢复默认"
            onPointerDown={beginInspectorResize}
            onPointerMove={moveInspectorResize}
            onPointerUp={endInspectorResize}
            onPointerCancel={endInspectorResize}
            onLostPointerCapture={() => {
              if (inspectorResizeRef.current) finishInspectorResize();
            }}
            onKeyDown={onInspectorResizerKeyDown}
            onDoubleClick={() => commitInspectorWidth(INSPECTOR_DEFAULT_WIDTH)}
          />
        )}
        {selectedId && (
          <aside
            id="manuscript-chapter-context"
            className="manuscript-inspector"
            data-drawer={narrowLayout ? "true" : undefined}
            aria-label="本章资料"
            hidden={!inspectorOpen}
          >
            {/* 窄容器下检查器是覆盖式抽屉：关闭入口浮在右上角，标题仍由资料面板提供，避免重复标题。 */}
            {narrowLayout && (
              <div className="manuscript-inspector-drawer-head">
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  aria-label="收起本章资料"
                  onClick={() => setInspectorIntent({ open: false, source: "manual" })}
                >
                  <PanelRightClose size={12} /> 收起
                </button>
              </div>
            )}
            <ChapterContextPanel
              projectId={projectId}
              chapterId={selectedId}
              chapterLabel={inspectorChapterLabel}
              archived={archived}
              onNotice={onNotice}
              onCountsChange={setChapterCounts}
              active={inspectorOpen && !(narrowLayout && chapterLoading)}
              onResumeWriting={archived ? undefined : resumeWriting}
            />
          </aside>
        )}
        </div>
        </div>
      </WorkspaceSplit>

      {deleteTarget && deleteInfo && (
        <ManuscriptDeleteDialog
          info={deleteInfo}
          impact={deleteImpact?.impact ?? null}
          impactState={deleteImpactState}
          error={deleteError}
          busy={busy}
          blocked={deleteBlocked}
          onClose={closeDeleteDialog}
          onConfirm={(discardDraft) => void confirmDelete(discardDraft)}
          onReloadImpact={() => void loadDeleteImpact()}
        />
      )}

      <ConfirmDialog
        open={confirmReloadOpen}
        title="载入最新正文？"
        detail="当前编辑器里未保存的本地修改会被丢弃，替换为数据库中保存的最新正文。"
        confirmLabel="丢弃并载入最新正文"
        cancelLabel="取消"
        danger
        busy={conflictBusy}
        onConfirm={() => void loadLatestConflict()}
        onCancel={() => setConfirmReloadOpen(false)}
      />
    </div>
  );
}
