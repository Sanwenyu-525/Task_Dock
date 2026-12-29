//! 小说「正文」模块（B1，v58）：卷 → 章两级树 + 纯文本编辑器。
//!
//! 设计边界（与项目规范一致）：
//! - 复用 Project Workspace 项目上下文，不新建第二套项目/任务/窗口系统；
//! - 正文按章存 SQLite（`novel_chapters.content`），不写外部文件；
//! - 纯文本 textarea，无 Markdown/富文本/生成入口；自动保存为防抖写库，
//!   失焦、切换章节与组件卸载时立即落盘；
//! - 所有异步结果都校验「仍是当前项目」，切换项目后不把旧项目结果写进新项目。

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  AlertCircle,
  Archive,
  ArrowRightLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Info,
  Layers,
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
  X,
} from "lucide-react";

import { DropdownMenu, EmptyState, WorkspaceState, type DropdownMenuItem } from "../components/ui";
import { useOverlayLayer } from "../components/ui/overlay";
import WorkspaceSplit from "./WorkspaceSplit";
import { ManuscriptDeleteDialog } from "./ManuscriptDeleteDialog";
import { deleteManuscriptStructure, readManuscriptStructureDeletePreview, type ManuscriptStructureDeletePreview } from "./manuscriptStructureDeletion";
import { ManuscriptDirectoryHeader } from "./creative/novel/ManuscriptDirectoryHeader";
import { NovelDraftInboxDialog } from "./creative/novel/NovelDraftInboxDialog";
import { NovelMobileCompanionDialog } from "./creative/novel/NovelMobileCompanionDialog";
import { NovelMobileIntakeDialog } from "./creative/novel/NovelMobileIntakeDialog";
import { NovelDirectoryChapterLine, NovelDirectoryVolumeBadge, NovelDirectoryWordCount } from "./creative/novel/NovelDirectoryLabels";
import { ManuscriptDirectoryActionDialog, type ManuscriptDirectoryAction } from "./creative/novel/ManuscriptDirectoryActionDialog";
import { manuscriptChapterDirectoryMenu } from "./creative/novel/manuscriptChapterDirectoryMenu";
import type { ManuscriptChapterMergeResult } from "./creative/novel/manuscriptChapterMergeIpc";
import type { ManuscriptChapterMoveResult } from "./creative/novel/manuscriptChapterMoveIpc";
import type { ManuscriptVolumeReorderResult } from "./creative/novel/manuscriptVolumeReorderIpc";
import {
  ManuscriptChapterCrumbs,
  ManuscriptChapterTitle,
} from "./creative/novel/ManuscriptChapterPosition";
import {
  ManuscriptChapterSwitcher,
  type ChapterSwitcherGroup,
} from "./creative/novel/ManuscriptChapterSwitcher";
import {
  describeReadingWidth,
  readReadingWidth,
  writeReadingWidth,
  type ReadingWidth,
} from "./creative/novel/readingWidth";
import {
  formatManuscriptFontSize,
  MANUSCRIPT_FONT_DEFAULT,
  MANUSCRIPT_FONT_MAX,
  MANUSCRIPT_FONT_MIN,
} from "./creative/novel/manuscriptFontSize";
import { useManuscriptFontZoom } from "./creative/novel/useManuscriptFontZoom";
import { ManuscriptSelectionActions } from "./creative/novel/ManuscriptSelectionActions";
import { ManuscriptAnnotations, captureAnnotation, retainAnnotationCapture, type AnnotationCapture } from "./creative/novel/ManuscriptAnnotations";
import { ManuscriptSelectionBackdrop, type ManuscriptSavedMark } from "./creative/novel/ManuscriptSelectionBackdrop";
import { ManuscriptSelectionToolbar } from "./creative/novel/ManuscriptSelectionToolbar";
import { useManuscriptDirectory } from "./creative/novel/useManuscriptDirectory";
import { ManuscriptDirectoryPagination } from "./creative/novel/ManuscriptDirectoryPagination";
import { readNovelDirectory } from "./creative/novel/readNovelDirectory";
import "./creative/novel/manuscript.css";
import "./creative/novel/novelHandoff.css";
import "./creative/novel/novelDailyGoal.css";
import "./manuscriptEditor.css";
import {
  novelChapterGet,
  novelChapterList,
  novelChapterSave,
  novelChapterSaveContent,
  novelDailyGoalGet,
  novelDailyGoalSet,
  novelDraftInboxList,
  novelMobileIntakeList,
  novelHandoffGet,
  novelHandoffSaveComputer,
  novelVolumeList,
  novelVolumeSave,
  type NovelChapter,
  type NovelChapterSummary,
  type NovelDailyGoalState,
  type NovelHandoffMode,
  type NovelHandoffState,
  type NovelVolume,
} from "../lib/bridge";
import { ChapterContextPanel } from "./creative/novel/ChapterContextPanel";
import type { ManuscriptObjectActions } from "./useWorkspaceCreativeNavigation";
import { ManuscriptMentionBackdrop, ManuscriptMentionControls } from "./creative/novel/ManuscriptMentions";
import { ManuscriptChapterFind, ManuscriptFindBackdrop } from "./creative/novel/ManuscriptChapterFind";
import { useManuscriptMentions } from "./creative/novel/useManuscriptMentions";
import { ChapterResearchHistory, ChapterResearchPanel } from "./creative/novel/ChapterResearchPanel";
import { chapterResearchWriter } from "./creative/novel/chapterResearchManuscript";
import { useManuscriptWritingFocus } from "./creative/novel/useManuscriptWritingFocus";
import { ChapterWordGoal } from "./creative/novel/ChapterWordGoal";
import { handoffIndexAtCaret, handoffParagraphRange } from "./creative/novel/manuscriptHandoffParagraphs";
import { NovelHandoffStrip } from "./creative/novel/NovelHandoffStrip";
import { NovelDailyGoalEntry } from "./creative/novel/NovelDailyGoalEntry";
import { NovelDailyGoalDialog } from "./creative/novel/NovelDailyGoalDialog";
import { openChapterGoalReadWindow, type ChapterGoalReadWindow } from "./creative/novel/chapterGoalReadWindow";
import { ManuscriptChapterStepper, ManuscriptCrossModuleActions, type ManuscriptIssueReturn } from "./creative/novel/ManuscriptChapterNavigation";
import {
  chapterLabel,
  refChapterLabel,
  UNFILED_VOLUME_LABEL,
  volumeLabel,
} from "./creative/novel/chapterLabels";
import {
  EMPTY_CHAPTER_REF_COUNTS,
  type ChapterRefCounts,
} from "./creative/novel/types";
import { errorMessage } from "../lib/errors";
import { copyText } from "../lib/clipboard";
import { elapsedMs, manuscriptTrace } from "./manuscriptDiagnostics";
import { useProjectOperationRefresh } from "../hooks/useProjectOperationRefresh";
import { useManuscriptResume } from "./creative/novel/useManuscriptResume";
import { useManuscriptChapterEntry } from "./creative/novel/useManuscriptChapterEntry";
import { useManuscriptRecovery } from "./creative/novel/useManuscriptRecovery";
import { ManuscriptRecovery } from "./creative/novel/ManuscriptRecovery";
import { RevisionImpactPanel } from "./creative/novel/RevisionImpactPanel";
import type { RevisionImpactBasis } from "./creative/novel/manuscriptIpc";
import { useManuscriptConflict } from "./creative/novel/useManuscriptConflict";
import { annotationApplyReceiptLookup, applyAnnotationRevision, isAnnotationApplyReceipt, readAnnotationApplyReceipt,
  type AnnotationApplyHandler, type AnnotationApplyReceiptHandler, type AnnotationApplyReceiptLookup,
  type AnnotationApplyReceipt, type AnnotationApplyOutcome, type AnnotationApplyObservation } from "./creative/novel/annotationRevisionApplyIpc";

const AUTOSAVE_MS = 900;
/** 「已自动保存」成功提示展示时长；到时自动收起，回到不占位的静默态。 */
const SAVED_PILL_VISIBLE_MS = 3000;
const EXTERNAL_KINDS = ["novel.volume", "novel.chapter"];

// In-memory, same-renderer session only. No manuscript or proposal text is
// retained in uncertain-operation metadata or persisted across restarts.
const pendingAnnotationApplies = new Map<string, AnnotationApplyReceiptLookup>();
// A child can unmount while its receipt arrives. Keep bounded metadata for
// exact read-only checks on return, not the body or receipt itself.
const observedAnnotationApplies = new Map<string, AnnotationApplyReceiptLookup>();
const annotationScopeKey = (projectId: string, chapterId: string) => JSON.stringify([projectId, chapterId]);
const sameAnnotationLookup = (a: AnnotationApplyReceiptLookup, b: AnnotationApplyReceiptLookup) =>
  (Object.keys(a) as Array<keyof AnnotationApplyReceiptLookup>).every(key => a[key] === b[key]);
type AnnotationMutationLease = {
  lookup: AnnotationApplyReceiptLookup;
  body: string;
  hash: string;
  token: number;
};
// Only the actual author-apply command uses this classifier. Its Rust guard
// and transaction return these explicit business errors before commit; commit
// failures are database errors. Never infer rejection from error text, an
// adapter Error, a missing receipt, or a normalized legacy/transport error.
function annotationTransactionRejected(error: unknown): boolean {
  if (!error || typeof error !== "object" || error instanceof Error || Array.isArray(error)) return false;
  const e = error as Record<string, unknown>;
  if (!["code", "category", "severity", "retryable", "message"].every(key => Object.hasOwn(e, key)) ||
      typeof e.message !== "string" || !e.message.trim()) return false;
  return (e.code === "VALIDATION_ERROR" && e.category === "validation" && e.severity === "warning" && e.retryable === true)
    || (e.code === "CONFLICT" && e.category === "conflict" && e.severity === "warning" && e.retryable === false)
    || (e.code === "NOT_FOUND" && e.category === "not_found" && e.severity === "warning" && e.retryable === false)
    || (e.code === "PERMISSION_DENIED" && e.category === "permission" && e.severity === "error" && e.retryable === false);
}
async function manuscriptSha256(body: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("当前环境无法校验正文指纹");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
const INSPECTOR_MIN_WIDTH = 260;
const INSPECTOR_MAX_WIDTH = 380;
const INSPECTOR_DEFAULT_WIDTH = 300;
/** 正文与资料栏之间的拖拽命中带宽度；宽度预算必须扣除它才是真实正文列。 */
// The prototype gutter is 12px (10px in narrow tiers); reserve the maximum.
const INSPECTOR_RESIZER_WIDTH = 12;
const INSPECTOR_BODY_MIN_WIDTH = 520;
const INSPECTOR_DRAWER_BREAKPOINT = 820.5;
/** 与 manuscript.css 的 `@container workspace-split (max-width: 820px)` 对齐：窄档目录改为覆盖抽屉。 */
const DIRECTORY_DRAWER_BREAKPOINT = 820;
const INSPECTOR_WIDTH_STORAGE_KEY = "taskdock.novel.manuscript.inspectorWidth";
const RESIZE_STEP = 8;

/**
 * 接收 frame 实测内容宽度；尚未测量时先返回资料栏配置上限。
 * 目录折叠后不再占左侧轨道，有效宽度即 frame 宽度；再为正文预留 520px、分隔条预留 6px。
 * E ≤ 820.5px 或剩余宽度不足资料栏最小 260px 时，返回 null 表示抽屉；
 * 否则返回剩余宽度与资料栏配置上限中的较小值，作为停靠最大宽度。
 */
function inspectorMaxForFrame(frameWidth: number | null): number | null {
  if (frameWidth === null) return INSPECTOR_MAX_WIDTH; // until the first observer measurement
  const availableWidth = frameWidth - INSPECTOR_BODY_MIN_WIDTH - INSPECTOR_RESIZER_WIDTH;
  if (frameWidth <= INSPECTOR_DRAWER_BREAKPOINT || availableWidth < INSPECTOR_MIN_WIDTH) return null;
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
  `停止输入约 ${AUTOSAVE_MS / 1000} 秒后自动写入本地数据库；失焦、切换章节、切换模块与切换项目时立即保存；Ctrl+S 立即保存。` +
  "Ctrl+滚轮或 Ctrl+加减调整字号，Ctrl+0 恢复默认；Alt+↑/↓ 切换上一章/下一章。" +
  "纯文本保存，不解析 Markdown；单章上限 8 MiB。";

type NoticeKind = "ok" | "error" | "info";
type SaveState = "idle" | "pending" | "saving" | "saved" | "error" | "conflict";
type DeleteTarget =
  | { kind: "chapter"; chapter: NovelChapterSummary }
  | { kind: "volume"; volume: NovelVolume };

export interface NovelManuscriptPanelProps extends ManuscriptObjectActions {
  projectId: string;
  archived: boolean;
  /** 项目设置绑定的工作目录；外部资料弹窗用它自动登记默认来源目录。 */
  rootPath?: string | null;
  rootExists?: boolean;
  onNotice: (kind: NoticeKind, text: string) => void;
  /**
   * 向父级注册「离开前落盘」回调：父级切换模块/项目时必须 await 它，
   * 返回 false 表示保存失败、应取消离开。卸载时注册 null。
   */
  registerFlush?: (flush: (() => Promise<boolean>) | null) => void;
  /**
   * 概览续写或章纲写作带来的明确目标章节。
   * 只在首次加载章节树时消费一次：章节仍存在且属于当前项目才选中，
   * 否则回退到第一章；普通进入正文不传，优先恢复本机上次写作章节。
   */
  initialChapterId?: string | null;
  /** 已消费 initialChapterId；父级据此清掉暂存的章节 ID，避免下次进入反复跳转。 */
  onInitialChapterApplied?: () => void;
  /** 交给壳层执行离开前落盘，并定位故事规划的大纲页。 */
  onOpenOutline?: () => void;
  issueReturn?: ManuscriptIssueReturn;
  /**
   * 壳层沉浸模式：进入时自动收起目录与资料栏，退出时恢复进入前状态。
   * 不改变项目 key 与保存事务，组件不重挂。
   */
  immersiveMode?: boolean;
}

/** 与 Rust 侧字数口径一致：非空白字符数。 */
function countWords(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\p{White_Space}/u.test(ch)) count += 1;
  }
  return count;
}

type PendingHandoffLocate = { projectId: string; chapterId: string; paragraphIndex: number; mode: NovelHandoffMode };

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
  rootPath = null,
  rootExists = false,
  onNotice,
  registerFlush,
  initialChapterId,
  onInitialChapterApplied,
  onOpenOutline,
  onOpenEntity, onOpenThreadLink, onOpenOutlineNode,
  onOpenRevisions,
  onOpenReviewIssue, onLocateReviewIssue,
  issueReturn,
  immersiveMode = false,
}: NovelManuscriptPanelProps) {
  const [volumes, setVolumes] = useState<NovelVolume[]>([]);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const liveDirectory = useRef(chapters);
  useLayoutEffect(() => { liveDirectory.current = chapters; }, [chapters]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chapter, setChapter] = useState<NovelChapter | null>(null);
  const [draft, setDraft] = useState("");
  const [retainedDirectoryDraft, setRetainedDirectoryDraft] = useState<{ projectId: string; chapterId: string; copied: boolean } | null>(null);
  const retainedDirectoryRef = useRef<typeof retainedDirectoryDraft>(null);
  const annotationMutationRef = useRef<AnnotationMutationLease | null>(null);
  const [annotationMutationBusy, setAnnotationMutationBusy] = useState(false);
  const [, refreshAnnotationReceiptPresence] = useState(0);
  const annotationReceiptCheckRef = useRef<string | null>(null);
  const [annotationReceiptChecking, setAnnotationReceiptChecking] = useState(false);
  const [annotationReceiptObservation, setAnnotationReceiptObservation] = useState<AnnotationApplyObservation>();
  const [postApplyImpact, setPostApplyImpact] = useState<{
    projectId: string; chapterId: string; operationId: string; basis: RevisionImpactBasis;
  } | null>(null);
  const pendingReceiptLookup = selectedId ? pendingAnnotationApplies.get(annotationScopeKey(projectId, selectedId)) : undefined;
  const [copyingRetainedDraft, setCopyingRetainedDraft] = useState(false);
  const copyingRetainedRef = useRef(false);
  const retainedEditor = retainedDirectoryDraft?.projectId === projectId && retainedDirectoryDraft.chapterId === selectedId;
  const [loading, setLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [chapterReadAttempt, setChapterReadAttempt] = useState(0);
  const [chapterReadFault, setChapterReadFault] = useState<{ projectId: string; chapterId: string; message: string } | null>(null);
  const [bodyRefreshFault, setBodyRefreshFault] = useState<{ projectId: string; chapterId: string; message: string; retrying: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  /** 「已自动保存」短暂确认到时后置为 true；离开 saved 态立即复位。 */
  const [savedPillHidden, setSavedPillHidden] = useState(false);
  const [newVolumeTitle, setNewVolumeTitle] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  /** 本章查找命中区间与当前序号（供正文高亮背景层）；关闭 / 换章 / 归档时由 Find 上报空区间。 */
  const [findRanges, setFindRanges] = useState<Array<{ start: number; end: number }>>([]);
  const [findActive, setFindActive] = useState(-1);
const [findNonce, setFindNonce] = useState(0);
  const handleFindRanges = useCallback((ranges: Array<{ start: number; end: number }>, active: number) => {
    setFindRanges(ranges);
    setFindActive(active);
  }, []);
  const [directoryAction, setDirectoryAction] = useState<ManuscriptDirectoryAction | null>(null);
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
  const [inboxOpen, setInboxOpen] = useState(false);
  const [inboxCount, setInboxCount] = useState(0);
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [intakeCount, setIntakeCount] = useState(0);
  const [companionOpen, setCompanionOpen] = useState(false);

  const refreshIntakeCount = () => {
    void novelMobileIntakeList(projectId, "pending", null, 100)
      .then((result) => {
        setIntakeCount(result.items.length);
      })
      .catch(() => {
        // 手机批注读取失败不打断正文编辑，打开收件箱时会给出明确错误与重试。
      });
  };

  // 待接收草稿与手机批注数量：面板可见时轻量轮询；手机自动同步来的新内容无需刷新页面即可显示角标。
  useEffect(() => {
    let active = true;
    const refreshInboxCount = () => {
      if (document.visibilityState === "hidden") return;
      void novelDraftInboxList(projectId, false)
        .then((result) => {
          if (!active) return;
          setInboxCount(result.items.filter((item) => item.status === "pending").length);
        })
        .catch(() => {
          // 收件箱读取失败不打断正文编辑，打开收件箱时会给出明确错误与重试。
        });
      void novelMobileIntakeList(projectId, "pending", null, 100)
        .then((result) => {
          if (!active) return;
          setIntakeCount(result.items.length);
        })
        .catch(() => {
          // 手机批注读取失败不打断正文编辑。
        });
    };
    refreshInboxCount();
    const timer = window.setInterval(refreshInboxCount, 10_000);
    const onVisibilityChange = () => {
      if (!document.hidden) refreshInboxCount();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [projectId]);

  const [frameWidth, setFrameWidth] = useState<number | null>(null);
  // null means responsive defaults; a snapshot is an exact intention, not a new default.
  const [inspectorIntent, setInspectorIntent] = useState<{
    open: boolean;
    source: "manual" | "restored";
  } | null>(null);
  /**
   * 左侧卷章目录折叠：收起后由根节点 CSS 释放整个 WorkspaceSplit 列，
   * 展开入口「目录」位于正文顶栏工具簇首位；不改变 WorkspaceSplit 的宽度记忆。
   */
  const [treeCollapsed, setTreeCollapsed] = useState(immersiveMode);
  /** 根容器实测宽度进入窄档：默认收起目录，展开时以覆盖抽屉呈现，不再把正文压成 42% 上下分栏。 */
  const [narrowDirectory, setNarrowDirectory] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const narrowDirectoryRef = useRef(narrowDirectory);
  narrowDirectoryRef.current = narrowDirectory;
  const treeCollapsedRef = useRef(treeCollapsed);
  treeCollapsedRef.current = treeCollapsed;
  /** 用户显式开关过目录后，视口加减宽不再替用户自动收起或展开。 */
  const treeUserSetRef = useRef(false);
  const inspectorMaxWidth = inspectorMaxForFrame(frameWidth);
  const narrowLayout = inspectorMaxWidth === null;
  const inspectorOpen = inspectorIntent?.open ?? (!immersiveMode && !narrowLayout);
  const annotationKey = JSON.stringify([projectId, selectedId]);
  const [annotationPanel, setAnnotationPanel] = useState<{ key: string; selected: boolean; capture: AnnotationCapture | null } | null>(null);
  const currentAnnotationPanel = annotationPanel?.key === annotationKey ? annotationPanel : null;
  const annotationsSelected = !!currentAnnotationPanel?.selected;
  const [savedAnnotationMarks, setSavedAnnotationMarks] = useState<{ key: string; draft: string; marks: readonly ManuscriptSavedMark[] } | null>(null);
  const receiveSavedAnnotationMarks = useCallback((body: string, marks: readonly ManuscriptSavedMark[]) => {
    setSavedAnnotationMarks(previous => previous?.key === annotationKey && previous.draft === body && JSON.stringify(previous.marks) === JSON.stringify(marks) ? previous : { key: annotationKey, draft: body, marks });
  }, [annotationKey]);
  useEffect(() => { setAnnotationPanel(null); }, [annotationKey]);
  const drawerActive = narrowLayout && inspectorOpen && Boolean(selectedId) && !chapterLoading;
  const inspectorRef = useRef<HTMLElement>(null);
  const inspectorToggleRef = useRef<HTMLButtonElement>(null);
  const manuscriptEditorRef = useRef<HTMLElement>(null);
  const restoreInspectorFocus = useRef(false);
  const lastDrawerActive = useRef(false);
  const dismissInspector = () => {
    restoreInspectorFocus.current = drawerActive;
    setInspectorIntent({ open: false, source: "manual" });
  };
  useOverlayLayer("drawer", drawerActive, dismissInspector, inspectorRef);

  useLayoutEffect(() => {
    const previouslyOpen = lastDrawerActive.current;
    lastDrawerActive.current = drawerActive;
    if (drawerActive) {
      const aside = inspectorRef.current;
      if (aside && !aside.contains(document.activeElement)) {
        (aside.querySelector<HTMLElement>(".novel-inspector-view:not([hidden]) .chapter-context-title-main") ?? aside)
          .focus({ preventScroll: true });
      }
    } else if (restoreInspectorFocus.current || (previouslyOpen && document.activeElement === document.body)) {
      restoreInspectorFocus.current = false;
      (inspectorToggleRef.current ?? manuscriptEditorRef.current)?.focus({ preventScroll: true });
    }
  }, [drawerActive, annotationsSelected]);

  const directoryId = useId();
  const editorHintId = useId();
  const directoryCollapseRef = useRef<HTMLButtonElement>(null);
  const directoryExpandRef = useRef<HTMLButtonElement>(null);
  const restoreDirectoryFocus = useRef(false);
  useLayoutEffect(() => {
    if (!restoreDirectoryFocus.current) return;
    restoreDirectoryFocus.current = false;
    (treeCollapsed ? directoryExpandRef : directoryCollapseRef).current?.focus({ preventScroll: true });
  }, [treeCollapsed]);

  const directoryDrawerActive = narrowDirectory && !treeCollapsed && !immersiveMode;
  const directoryDrawerActiveRef = useRef(directoryDrawerActive);
  directoryDrawerActiveRef.current = directoryDrawerActive;
  /**
   * 关闭窄档目录抽屉：默认把焦点还给正文顶栏的「目录」按钮；
   * 打开资料抽屉时由资料栏接管焦点，不争抢。
   */
  const closeDirectoryDrawer = useCallback((userInitiated = true, restoreFocus = true) => {
    if (!narrowDirectoryRef.current || treeCollapsedRef.current) return;
    if (userInitiated) treeUserSetRef.current = true;
    if (restoreFocus) restoreDirectoryFocus.current = true;
    treeCollapsedRef.current = true;
    setTreeCollapsed(true);
  }, []);
  const dismissDirectoryDrawer = useCallback(() => {
    closeDirectoryDrawer(true, true);
  }, [closeDirectoryDrawer]);
  useOverlayLayer("drawer", directoryDrawerActive, dismissDirectoryDrawer, treeRef);
  const previousNarrowDirectory = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    if (previousNarrowDirectory.current === narrowDirectory) return;
    previousNarrowDirectory.current = narrowDirectory;
    if (immersiveMode || treeUserSetRef.current) return;
    treeCollapsedRef.current = narrowDirectory;
    setTreeCollapsed(narrowDirectory);
  }, [narrowDirectory, immersiveMode]);
  const handleRootClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!directoryDrawerActiveRef.current) return;
    if (treeRef.current?.contains(event.target as Node)) return;
    dismissDirectoryDrawer();
  }, [dismissDirectoryDrawer]);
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
  /**
   * 正文列阅读宽度档位：comfort = 舒适（约 46 汉字/行），wide = 宽屏（占满编辑列）。
   * 只影响正文列最大宽度，不改变编辑器结构与保存状态机。
   */
  const [readingWidth, setReadingWidth] = useState<ReadingWidth>(
    () => readReadingWidth() ?? "comfort",
  );
  /** 当前正文选区的非空白字数；无选区时为 0，不参与保存与派生统计。 */
  const [selectedWords, setSelectedWords] = useState(0);
  /**
   * 切换阅读宽度：始终切换选中态与 aria-pressed；按正文列实际宽生成轻提示
   * （不足时给出实际行宽/约字数，正文列未挂载时提示切回正文后生效）。
   */
  const selectReadingWidth = (next: ReadingWidth) => {
    setReadingWidth(next);
    writeReadingWidth(next);
    // 实测正文列（textarea 铺满居中列）宽；空章态未挂载时 actual 为 0，提示切回正文后生效。
    const rect = textareaRef.current?.getBoundingClientRect();
    const actual = rect ? Math.round(rect.width) : 0;
    onNotice("info", describeReadingWidth(next, actual));
  };
  /**
   * 卷章目录的本地搜索（导航层过滤，不新增 IPC、不读正文）。
   * 按卷名、章节名或明确的全书 / 卷内位置筛选；不改变真实排序、不改变当前章节，也不参与保存决策。
   */
  const [treeQuery, setTreeQuery] = useState("");
  // 空白章节先显示写作引导，主动开始写作才挂载 textarea。
  const [editorEngaged, setEditorEngaged] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const { fontSize, fontStyle, stepFont, resetFont } = useManuscriptFontZoom(
    rootRef,
    textareaRef,
    Boolean(selectedId && !chapterLoading),
  );
  const updateSelectionWordCount = (element: HTMLTextAreaElement) => {
    const { selectionStart, selectionEnd, value } = element;
    const next =
      selectionEnd > selectionStart
        ? countWords(value.slice(selectionStart, selectionEnd))
        : 0;
    setSelectedWords((previous) => (previous === next ? previous : next));
  };
  const { initialFocusRef, selectFromDirectory } = useManuscriptChapterEntry(projectId, {
    initialChapterId, onInitialChapterApplied, issueReturn, onNotice,
  });
  const chapterReady = chapter?.id === selectedId && chapter?.projectId === projectId && !chapterLoading;
  const selectedReadFault = chapterReadFault?.projectId === projectId && chapterReadFault.chapterId === selectedId ? chapterReadFault : null;
  const selectedRefreshFault = bodyRefreshFault?.projectId === projectId && bodyRefreshFault.chapterId === selectedId ? bodyRefreshFault : null;
  const editorBodyAvailable = !!selectedId && !chapterLoading && !selectedReadFault && chapter?.id === selectedId;
  const mentions = useManuscriptMentions(projectId, chapterReady ? selectedId : null, draft);
  const mentionRanges = mentions.activeCategory ? mentions.matches[mentions.activeCategory].ranges : undefined;
  const emptyGuide = draft.length === 0 && !archived && !editorEngaged;
  const rememberPosition = useManuscriptResume(projectId, selectedId, chapterReady, textareaRef, initialFocusRef.current, emptyGuide);
  const treeScrollRef = useRef<HTMLDivElement | null>(null);
  const pendingDirectoryLocate = useRef<{ projectId: string; chapterId: string } | null>(null);
  const workbenchFrameRef = useRef<HTMLDivElement | null>(null);
  const [chapterCounts, setChapterCounts] = useState<ChapterRefCounts>(
    EMPTY_CHAPTER_REF_COUNTS,
  );

  // I/K：手机接力进度、每日目标与设置弹层。请求代次只用于丢弃过期响应。
  const [handoffState, setHandoffState] = useState<NovelHandoffState | null>(null);
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [handoffOffline, setHandoffOffline] = useState(
    typeof navigator === "undefined" ? false : !navigator.onLine,
  );
  const [dailyGoalState, setDailyGoalState] = useState<NovelDailyGoalState | null>(null);
  const [dailyGoalLoading, setDailyGoalLoading] = useState(false);
  const [dailyGoalError, setDailyGoalError] = useState<string | null>(null);
  const [dailySaveUnconfirmed, setDailySaveUnconfirmed] = useState(false);
  const goalFormId = useRef(0);
  const goalWriteId = useRef<number | null>(null);
  const [goalForm, setGoalForm] = useState<(Pick<NovelDailyGoalState, "projectId" | "target" | "restDays"> & { id: number }) | null>(null);
  const [goalSaving, setGoalSaving] = useState(false);
  const [goalSaveError, setGoalSaveError] = useState<string | null>(null);

  useLayoutEffect(() => {
    // Invalidate even A → B → A and archive/restore round trips. A previously
    // submitted write may finish in its own project, never in this form.
    ++goalFormId.current; goalWriteId.current = null;
    setGoalForm(null); setGoalSaving(false); setGoalSaveError(null);
  }, [projectId, archived]);

  const handoffRequestSeqRef = useRef(0);
  const dailyRequestSeqRef = useRef(0);
  const handoffSaveSeqRef = useRef(0);
  const handoffTimerRef = useRef<number | null>(null);
  const handoffModeRef = useRef<NovelHandoffMode>("edit");
  const lastHandoffSignatureRef = useRef<string | null>(null);
  const handoffFlushRef = useRef<(mode?: NovelHandoffMode) => void>(() => {});
  const pendingHandoffLocateRef = useRef<PendingHandoffLocate | null>(null);

  const refreshHandoff = useCallback(async () => {
    if (!projectId) return;
    const seq = ++handoffRequestSeqRef.current;
    setHandoffLoading(true);
    try {
      const result = await novelHandoffGet(projectId);
      if (!mountedRef.current || seq !== handoffRequestSeqRef.current) return;
      setHandoffState(result);
      setHandoffError(null);
    } catch (error) {
      if (!mountedRef.current || seq !== handoffRequestSeqRef.current) return;
      setHandoffError(errorMessage(error));
    } finally {
      if (mountedRef.current && seq === handoffRequestSeqRef.current) setHandoffLoading(false);
    }
  }, [projectId]);

  const refreshDailyGoal = useCallback(async () => {
    if (!projectId) return;
    const seq = ++dailyRequestSeqRef.current;
    setDailyGoalLoading(true);
    try {
      const result = await novelDailyGoalGet(projectId);
      if (!mountedRef.current || seq !== dailyRequestSeqRef.current) return;
      setDailyGoalState(result);
      setDailyGoalError(null);
    } catch (error) {
      if (!mountedRef.current || seq !== dailyRequestSeqRef.current) return;
      setDailyGoalError(errorMessage(error));
    } finally {
      if (mountedRef.current && seq === dailyRequestSeqRef.current) setDailyGoalLoading(false);
    }
  }, [projectId]);

  const refreshDailyGoalRef = useRef(refreshDailyGoal);
  refreshDailyGoalRef.current = refreshDailyGoal;

  const saveComputerHandoff = useCallback(async (mode: NovelHandoffMode = handoffModeRef.current, immediate = false) => {
    const currentProjectId = projectRef.current;
    const currentChapterId = selectedRef.current;
    const owner = chapterOwnerRef.current;
    if (!currentProjectId || !currentChapterId || owner?.projectId !== currentProjectId || owner.chapterId !== currentChapterId ||
        archivedRef.current || retainedDirectoryRef.current || annotationMutationRef.current) return;

    const textarea = textareaRef.current;
    const content = draftRef.current;
    const editorLength = textarea?.value.length ?? content.replace(/\r\n/g, "\n").length;
    const caret = textarea?.selectionStart ?? editorLength;
    const paragraphIndex = handoffIndexAtCaret(content, caret, mode);
    const scrollableDistance = textarea && textarea.scrollHeight > textarea.clientHeight
      ? textarea.scrollHeight - textarea.clientHeight
      : 0;
    const percent = textarea && scrollableDistance > 0
      ? Math.round((textarea.scrollTop / scrollableDistance) * 100)
      : Math.round((caret / Math.max(1, editorLength)) * 100);
    const signature = JSON.stringify([currentProjectId, currentChapterId, paragraphIndex, mode, percent]);
    if (!immediate && lastHandoffSignatureRef.current === signature) return;
    lastHandoffSignatureRef.current = signature;
    handoffModeRef.current = mode;

    const seq = ++handoffSaveSeqRef.current;
    try {
      const result = await novelHandoffSaveComputer({
        projectId: currentProjectId,
        chapterId: currentChapterId,
        paragraphIndex,
        mode,
        percent,
      });
      if (
        mountedRef.current &&
        seq === handoffSaveSeqRef.current && result?.projectId === currentProjectId &&
        projectRef.current === currentProjectId &&
        selectedRef.current === currentChapterId
      ) {
        setHandoffState(result);
        setHandoffError(null);
        // Existing handoff publishes the snapshot. Read back evidence only;
        // never repeat an additive word-count write or infer phone delivery.
        if (immediate) void refreshDailyGoalRef.current();
      }
    } catch {
      // 接力位置是辅助同步：失败不打断写作、不弹保存冲突。
      if (seq === handoffSaveSeqRef.current && lastHandoffSignatureRef.current === signature) lastHandoffSignatureRef.current = null;
    }
  }, []);

  const scheduleComputerHandoff = useCallback((mode: NovelHandoffMode) => {
    if (archivedRef.current) return;
    handoffModeRef.current = mode;
    if (handoffTimerRef.current !== null) window.clearTimeout(handoffTimerRef.current);
    // An editor event belongs to the chapter that emitted it, never to a newly
    // selected chapter that happened to be current when the debounce fired.
    const project = projectRef.current, chapter = selectedRef.current, selection = chapterSelectionSeqRef.current;
    const timer = window.setTimeout(() => {
      if (handoffTimerRef.current !== timer) return;
      handoffTimerRef.current = null;
      if (projectRef.current !== project || selectedRef.current !== chapter || chapterSelectionSeqRef.current !== selection) return;
      void saveComputerHandoff(mode);
    }, 700);
    handoffTimerRef.current = timer;
  }, [saveComputerHandoff]);

  const flushComputerHandoff = useCallback((mode: NovelHandoffMode = handoffModeRef.current) => {
    if (handoffTimerRef.current !== null) {
      window.clearTimeout(handoffTimerRef.current);
      handoffTimerRef.current = null;
    }
    void saveComputerHandoff(mode, true);
  }, [saveComputerHandoff]);
  handoffFlushRef.current = flushComputerHandoff;

  useEffect(() => {
    const handleOnline = () => setHandoffOffline(false);
    const handleOffline = () => setHandoffOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (handoffTimerRef.current !== null) window.clearTimeout(handoffTimerRef.current);
    };
  }, []);

  const mountedRef = useRef(true);
  const projectRef = useRef(projectId);
  const projectChangeTokenRef = useRef(0);
  const chapterSelectionSeqRef = useRef(0);
  const archivedRef = useRef(archived);
  const selectedRef = useRef<string | null>(null);
  const chapterOwnerRef = useRef<{ projectId: string; chapterId: string } | null>(null);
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
  const directoryReadRef = useRef<{ projectId: string; state: "loading" | "ready" | "error" } | null>(null);
  const chapterTokenRef = useRef(0);
  // An operation notification may arrive while the initial body fetch or a
  // local save is in flight. Retain one pending read of that exact chapter.
  const pendingBodyRefreshRef = useRef<{ projectId: string; chapterId: string } | null>(null);
  const chapterGoalReadWindowRef = useRef<ChapterGoalReadWindow | null>(null);
  const skipRenameBlurRef = useRef(false);
  const deleteBusyRef = useRef(false);
  /** 影响请求代次：项目/目标变化、重新查询、关闭对话框时递增，作废旧响应。 */
  const deleteImpactTokenRef = useRef(0);
  const deleteTargetRef = useRef<DeleteTarget | null>(null);
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;

  selectedRef.current = selectedId;
  chapterOwnerRef.current = chapter ? { projectId: chapter.projectId, chapterId: chapter.id } : null;
  draftRef.current = draft;
  const recovery = useManuscriptRecovery({ projectId, chapterId: selectedId, ready: chapterReady, archived: archived || retainedEditor || annotationMutationBusy,
    project: projectRef, selected: selectedRef, draft: draftRef, saved: savedRef, sha: shaRef,
    saving: savePromiseRef, flush: flushRef, editor: textareaRef, rememberPosition,
    canApply: () => !retainedDirectoryRef.current && !annotationMutationRef.current,
    onApply: (content, current) => {
      if (retainedDirectoryRef.current || annotationMutationRef.current) return;
      chapterTokenRef.current++; setChapter(current); setDraft(content); draftRef.current = content;
      savedRef.current = current.content; shaRef.current = current.contentSha256 ?? null;
      conflictRef.current = false; setConflictOpen(false); setSaveState("pending"); setEditorEngaged(true);
      if (narrowLayout && inspectorOpen) setInspectorIntent({ open: false, source: "manual" });
    } });
  const { requestWritingFocus, openTextSearchHit, openResearchRecord } = useManuscriptWritingFocus({
    projectId, selectedId, chapterReady, issueReturn, drawerActive: narrowLayout && inspectorOpen,
    textarea: textareaRef, currentProject: projectRef, currentChapter: selectedRef,
    draft: draftRef, persisted: savedRef, hash: shaRef, flush: flushRef, mounted: mountedRef,
    navigationGeneration: chapterSelectionSeqRef,
    selectChapter: (id) => {
      // Search and research read saved sources asynchronously. Recheck the
      // *current* directory and writer guards before allowing either jump.
      if (!mountedRef.current || projectRef.current !== projectId || retainedDirectoryRef.current ||
          annotationMutationRef.current || savePromiseRef.current || conflictRef.current ||
          draftRef.current !== savedRef.current ||
          !liveDirectory.current.some(row => row.projectId === projectId && row.id === id)) return false;
      pendingHandoffLocateRef.current = null;
      if (directoryDrawerActiveRef.current) closeDirectoryDrawer(false, true);
      setSelectedId(id);
      return true;
    }, rememberPosition,
    engageEditor: () => {
      if (narrowLayout && inspectorOpen) setInspectorIntent({ open: false, source: "manual" });
      setEditorEngaged(true);
    },
    onChanged: (message) => onNoticeRef.current("error", message ?? "正文已变化，请重新搜索后再定位。"),
  });
  const resumeWriting = () => requestWritingFocus();
  const activeImpactChapterIds = useMemo(() => new Set(chapters.filter(row => row.projectId === projectId).map(row => row.id)),
    [chapters, projectId]);
  // A successful adoption's evidence belongs to the exact persisted editor
  // body, never to another chapter, project, unsaved draft or later save.
  const currentPostApplyImpact = postApplyImpact && postApplyImpact.projectId === projectId &&
    postApplyImpact.chapterId === selectedId && !!currentAnnotationPanel && chapterReady && !retainedEditor &&
    !archived && !conflictRef.current && draft === savedRef.current &&
    shaRef.current === postApplyImpact.basis.to.contentSha256 && activeImpactChapterIds.has(postApplyImpact.chapterId)
    ? postApplyImpact : null;
  useEffect(() => {
    if (postApplyImpact && !currentPostApplyImpact) {
      setPostApplyImpact(previous => previous === postApplyImpact ? null : previous);
    }
  }, [postApplyImpact, currentPostApplyImpact]);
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
    const measureRootWidth = () => {
      const measured = rootRef.current?.getBoundingClientRect().width ?? 0;
      if (measured > 0) {
        setNarrowDirectory(measured <= DIRECTORY_DRAWER_BREAKPOINT);
      }
    };
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width !== undefined && Number.isFinite(width)) setFrameWidth(width);
      measureRootWidth();
    });
    observer.observe(frame);
    // Layout-less tests/direct mocks can inject zero. In a real mounted WebView this
    // value seeds only the first paint, then ResizeObserver supplies the content box.
    const style = getComputedStyle(frame);
    const rect = frame.getBoundingClientRect();
    const horizontalChrome = ["border-left-width", "border-right-width", "padding-left", "padding-right"]
      .reduce((sum, key) => sum + (Number.parseFloat(style.getPropertyValue(key)) || 0), 0);
    setFrameWidth(Math.max(0, rect.width - horizontalChrome));
    measureRootWidth();
    return () => observer.disconnect();
  }, []);

  // The overlay covers the writing surface, not the persistent header/footer controls.
  useLayoutEffect(() => {
    if (!narrowLayout || !selectedId || chapterLoading) return;
    const frame = workbenchFrameRef.current;
    const head = frame?.querySelector(".manuscript-editor-head");
    const footer = frame?.querySelector(".novel-msx-footer");
    const editor = manuscriptEditorRef.current;
    if (!frame || !head || !footer || !editor) return;
    const placeDrawer = () => {
      const bounds = frame.getBoundingClientRect();
      const top = Math.max(0, head.getBoundingClientRect().bottom - bounds.top);
      const bottom = Math.max(0, bounds.bottom - footer.getBoundingClientRect().top);
      const start = Math.max(0, editor.getBoundingClientRect().left - bounds.left);
      frame.style.setProperty("--msx-drawer-start", start + "px");
      frame.style.setProperty("--msx-drawer-top", top + "px");
      frame.style.setProperty("--msx-drawer-bottom", bottom + "px");
    };
    placeDrawer();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(placeDrawer);
    observer?.observe(frame);
    observer?.observe(head);
    observer?.observe(footer);
    observer?.observe(editor);
    return () => {
      observer?.disconnect();
      frame.style.removeProperty("--msx-drawer-top");
      frame.style.removeProperty("--msx-drawer-bottom");
      frame.style.removeProperty("--msx-drawer-start");
    };
  }, [narrowLayout, selectedId, chapterLoading, treeCollapsed]);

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
  const selectedVolumeId = chapters.find((item) => item.id === selectedId && item.projectId === projectId)?.volumeId;
  useEffect(() => {
    if (!selectedVolumeId) return;
    setCollapsedVolumes((previous) => {
      if (!previous.has(selectedVolumeId)) return previous;
      const next = new Set(previous);
      next.delete(selectedVolumeId);
      return next;
    });
    // Content save/word count refresh recreates chapters without changing the
    // selected volume. Do not override the author's explicit collapse then.
  }, [projectId, selectedId, selectedVolumeId]);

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

  const preserveDirectorySelection = useCallback((id: string) => selectedRef.current === id &&
    chapterOwnerRef.current?.projectId === projectRef.current && chapterOwnerRef.current.chapterId === id && (
      !!retainedDirectoryRef.current || !!annotationMutationRef.current || draftRef.current !== savedRef.current || !!savePromiseRef.current || conflictRef.current
    ), []);

  const retainMissingChapter = useCallback((scope: string, id: string) => {
    if (retainedDirectoryRef.current || projectRef.current !== scope || selectedRef.current !== id ||
      chapterOwnerRef.current?.projectId !== scope || chapterOwnerRef.current.chapterId !== id) return;
    const retained = { projectId: scope, chapterId: id, copied: false };
    retainedDirectoryRef.current = retained;
    setRetainedDirectoryDraft(retained);
    clearTimer();
    chapterTokenRef.current += 1; // invalidate any in-flight external body read
    chapterSelectionSeqRef.current += 1;
    if (handoffTimerRef.current !== null) {
      window.clearTimeout(handoffTimerRef.current);
      handoffTimerRef.current = null;
    }
    setConflictOpen(false);
    setSaveState("error");
    setEditorEngaged(true);
  }, [clearTimer]);

  const loadTree = useCallback(async (background = false) => {
    if (!mountedRef.current || projectRef.current !== projectId) return null;
    const token = loadTokenRef.current + 1;
    loadTokenRef.current = token;
    directoryReadRef.current = { projectId, state: "loading" };
    if (!background) setLoading(true);
    setError(null);
    try {
      const directory = await readNovelDirectory(projectId, novelChapterList, novelVolumeList,
        () => mountedRef.current && token === loadTokenRef.current && projectRef.current === projectId);
      if (!mountedRef.current || token !== loadTokenRef.current || projectRef.current !== projectId) {
        return null;
      }
      directoryReadRef.current = { projectId, state: "ready" };
      const selected = selectedRef.current;
      if (selected && !directory.chapters.some(row => row.id === selected) && preserveDirectorySelection(selected)) {
        retainMissingChapter(projectId, selected);
      }
      // Keep the real active catalog (never reinsert the missing chapter).
      setVolumes(directory.volumes);
      liveDirectory.current = directory.chapters; // A pending navigation must see this snapshot before React commits it.
      setChapters(directory.chapters);
      if (!retainedDirectoryRef.current) selectFromDirectory(directory.chapters, selected, setSelectedId, preserveDirectorySelection);
      return directory;
    } catch (e) {
      if (mountedRef.current && token === loadTokenRef.current && projectRef.current === projectId) {
        directoryReadRef.current = { projectId, state: "error" };
        setError(errorMessage(e));
      }
      return null;
    } finally {
      if (mountedRef.current && token === loadTokenRef.current && projectRef.current === projectId) setLoading(false);
    }
  }, [projectId, selectFromDirectory, preserveDirectorySelection, retainMissingChapter]);

  // React may defer the selection updater until after a new input event. If
  // its live guard kept the old selection, keep the editor in the same explicit
  // retention state when the verified active directory has finished loading.
  useEffect(() => {
    if (!loading && chapterReady && selectedId && projectRef.current === projectId &&
      !chapters.some(row => row.id === selectedId) && preserveDirectorySelection(selectedId)) {
      retainMissingChapter(projectId, selectedId);
    }
  }, [loading, chapterReady, chapters, selectedId, projectId, preserveDirectorySelection, retainMissingChapter]);

  const refreshOperationBody = useCallback(() => {
    if (!mountedRef.current || projectRef.current !== projectId) return;
    const id = selectedRef.current;
    if (!id) return;
    const scope = { projectId, chapterId: id };
    const hasLocalWork = () => retainedDirectoryRef.current || annotationMutationRef.current || savePromiseRef.current ||
      conflictRef.current || draftRef.current !== savedRef.current;
    if (chapterLoading || hasLocalWork()) {
      pendingBodyRefreshRef.current = scope;
      return;
    }
    pendingBodyRefreshRef.current = null;
    const token = ++chapterTokenRef.current;
    setBodyRefreshFault(previous => previous?.projectId === projectId && previous.chapterId === id
      ? { ...previous, retrying: true } : previous);
    void novelChapterGet(id, projectId).then((result) => {
      // 请求期间可能开始输入或保存；绝不能用外部回读覆盖新草稿。
      if (!mountedRef.current || token !== chapterTokenRef.current ||
          projectRef.current !== projectId || selectedRef.current !== id) return;
      if (hasLocalWork()) {
        // A later revert to the clean baseline must still observe the external
        // operation. The shared notification has already been consumed.
        pendingBodyRefreshRef.current = scope;
        setBodyRefreshFault(previous => previous?.projectId === projectId && previous.chapterId === id
          ? { ...previous, retrying: false } : previous);
        return;
      }
      if (result.chapter?.id !== id || result.chapter.projectId !== projectId) throw new Error("返回的正文不属于当前章节。");
      setBodyRefreshFault(previous => previous?.projectId === projectId && previous.chapterId === id ? null : previous);
      setChapterReadFault(null);
      setChapter(result.chapter);
      setDraft(result.chapter.content);
      draftRef.current = result.chapter.content;
      savedRef.current = result.chapter.content;
      shaRef.current = result.chapter.contentSha256 ?? null;
    }).catch((e) => {
      if (mountedRef.current && token === chapterTokenRef.current && projectRef.current === projectId && selectedRef.current === id) {
        const message = errorMessage(e);
        // The directory read is independent. Never replace a successfully
        // loaded tree or author draft with a misleading directory error.
        if (chapterOwnerRef.current?.projectId === projectId && chapterOwnerRef.current.chapterId === id) {
          setBodyRefreshFault({ ...scope, message, retrying: false });
        } else {
          setChapterReadFault({ ...scope, message });
        }
      }
    });
  }, [chapterLoading, projectId]);

  const refreshSourceImport = useCallback(() => {
    if (!mountedRef.current || projectRef.current !== projectId) return;
    void loadTree(true);
    refreshOperationBody();
  }, [loadTree, projectId, refreshOperationBody]);

  // Directory membership may change while the author's save is pending.
  // Refresh the real catalog independently; refreshOperationBody still guards
  // every dirty, in-flight or conflicted manuscript against replacement.
  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, refreshSourceImport,
    retainedEditor || annotationMutationBusy || busy || renaming !== null || deleteTarget !== null || directoryAction !== null || newVolumeTitle.trim() !== "");

  useEffect(() => {
    const pending = pendingBodyRefreshRef.current;
    if (!pending) return;
    if (pending.projectId !== projectRef.current || pending.chapterId !== selectedId) {
      pendingBodyRefreshRef.current = null;
      return;
    }
    // A requested project switch may still be waiting for the old manuscript
    // to save. Leave its pending read with the live owner until the switch is
    // committed, or the author returns to that project.
    if (projectRef.current !== projectId) return;
    if (chapterLoading || retainedDirectoryRef.current || annotationMutationRef.current || savePromiseRef.current || conflictRef.current ||
        draftRef.current !== savedRef.current) return;
    // Only the body was deferred; the directory has already been refreshed.
    refreshOperationBody();
  }, [projectId, selectedId, chapterLoading, draft, saveState, retainedEditor, annotationMutationBusy, refreshOperationBody]);

  function editorOwnsAnnotationScope(lookup: AnnotationApplyReceiptLookup) {
    return mountedRef.current && projectRef.current === lookup.projectId && selectedRef.current === lookup.chapterId &&
      chapterOwnerRef.current?.projectId === lookup.projectId && chapterOwnerRef.current.chapterId === lookup.chapterId;
  }

  function beginAnnotationLease(lookup: AnnotationApplyReceiptLookup, body: string): AnnotationMutationLease | null {
    // This ref is acquired synchronously, before hashing or any command await.
    if (!editorOwnsAnnotationScope(lookup) || archivedRef.current || retainedDirectoryRef.current || annotationMutationRef.current ||
      savePromiseRef.current || conflictRef.current || !chapterReady || chapterLoading || recovery.busy || recovery.preview ||
      !chapters.some(row => row.projectId === lookup.projectId && row.id === lookup.chapterId) ||
      draftRef.current !== body || savedRef.current !== body || shaRef.current !== lookup.chapterSha256Before ||
      textareaRef.current?.value !== body.replace(/\r\n?/g, "\n")) return null;
    clearTimer();
    if (handoffTimerRef.current !== null) {
      window.clearTimeout(handoffTimerRef.current);
      handoffTimerRef.current = null;
    }
    const lease = { lookup, body, hash: lookup.chapterSha256Before, token: ++chapterTokenRef.current };
    annotationMutationRef.current = lease;
    chapterSelectionSeqRef.current += 1;
    setAnnotationMutationBusy(true);
    return lease;
  }

  function annotationLeaseCurrent(lease: AnnotationMutationLease) {
    return annotationMutationRef.current === lease && editorOwnsAnnotationScope(lease.lookup) &&
      chapterTokenRef.current === lease.token && !retainedDirectoryRef.current && !archivedRef.current &&
      !savePromiseRef.current && !conflictRef.current && draftRef.current === lease.body && savedRef.current === lease.body &&
      shaRef.current === lease.hash && textareaRef.current?.value === lease.body.replace(/\r\n?/g, "\n");
  }

  function releaseAnnotationLease(lease: AnnotationMutationLease | null) {
    if (!lease || annotationMutationRef.current !== lease) return;
    annotationMutationRef.current = null;
    if (mountedRef.current) setAnnotationMutationBusy(false);
  }

  async function acceptAnnotationReceipt(lookup: AnnotationApplyReceiptLookup, receipt: AnnotationApplyReceipt,
    lease: AnnotationMutationLease | null): Promise<AnnotationApplyOutcome> {
    if (!isAnnotationApplyReceipt(receipt, lookup)) return { status: "unknown", message: "采纳回执未能核对，不能认定未提交。" };
    const key = annotationScopeKey(lookup.projectId, lookup.chapterId);
    const pending = pendingAnnotationApplies.get(key);
    if (pending && sameAnnotationLookup(pending, lookup)) {
      pendingAnnotationApplies.delete(key);
      if (mountedRef.current) refreshAnnotationReceiptPresence(value => value + 1);
    }
    observedAnnotationApplies.set(lookup.operationId, lookup);
    while (observedAnnotationApplies.size > 256) {
      const oldest = observedAnnotationApplies.keys().next();
      if (oldest.done) break;
      observedAnnotationApplies.delete(oldest.value);
    }
    // A receipt from a restored epoch or without its pre-apply snapshot is a
    // historical fact only. Never install it into the current editor.
    const historical: AnnotationApplyOutcome = { status: "committed", receipt, editorUpdated: false };
    if (receipt.epochChanged || !receipt.snapshotAvailable || !lease || !annotationLeaseCurrent(lease)) return historical;
    try {
      const { chapter: fresh } = await novelChapterGet(lookup.chapterId, lookup.projectId);
      if (!annotationLeaseCurrent(lease) || fresh.projectId !== lookup.projectId || fresh.id !== lookup.chapterId ||
        fresh.contentSha256 !== receipt.chapterSha256After || await manuscriptSha256(fresh.content) !== receipt.chapterSha256After ||
        !annotationLeaseCurrent(lease)) return historical;
      // Backend already committed the author-approved suggestion. Read back the
      // exact body: do not save again, credit daily words, or clear recovery copies.
      setChapter(fresh);
      draftRef.current = fresh.content; savedRef.current = fresh.content; shaRef.current = fresh.contentSha256;
      setDraft(fresh.content);
      setChapters(rows => rows.map(row => row.id === fresh.id && row.projectId === fresh.projectId
        ? { ...row, wordCount: fresh.wordCount, updatedAt: fresh.updatedAt, contentSha256: fresh.contentSha256 } : row));
      setSaveState("idle");
      // The receipt and reread prove the exact committed before/after pair.
      // Only identity/hashes are retained; no body or AI prompt is copied.
      setPostApplyImpact({
        projectId: receipt.projectId, chapterId: receipt.chapterId, operationId: receipt.operationId,
        basis: {
          from: { revisionId: receipt.preSnapshotId, contentSha256: receipt.chapterSha256Before },
          to: { revisionId: null, contentSha256: receipt.chapterSha256After },
        },
      });
      return { status: "committed", receipt, editorUpdated: true };
    } catch {
      return historical;
    }
  }

  const onApplyAnnotation: AnnotationApplyHandler = async (intent) => {
    const lookup = annotationApplyReceiptLookup(intent);
    const key = annotationScopeKey(lookup.projectId, lookup.chapterId);
    const pending = pendingAnnotationApplies.get(key);
    if (pending) return sameAnnotationLookup(pending, lookup) ? onCheckAnnotationReceipt(pending)
      : { status: "rejected", message: "本章已有待核对的采纳回执，请先核对原操作。" };
    const observed = observedAnnotationApplies.get(lookup.operationId);
    if (observed && sameAnnotationLookup(observed, lookup)) return onCheckAnnotationReceipt(lookup);
    if (observed || [...observedAnnotationApplies.values()].some(row => row.projectId === lookup.projectId &&
      row.chapterId === lookup.chapterId && row.packageId === lookup.packageId)) {
      return { status: "rejected", message: "此建议已有历史采纳回执，请核对原操作。" };
    }
    const { proposal, request } = intent;
    if (proposal.projectId !== lookup.projectId || proposal.chapterId !== lookup.chapterId ||
      proposal.annotationId !== lookup.annotationId || proposal.annotationRevision !== lookup.annotationRevision ||
      proposal.packageId !== lookup.packageId || request.preview.editorChapterSha256 !== lookup.chapterSha256Before ||
      !Number.isSafeInteger(lookup.chapterRevisionBefore) || lookup.chapterRevisionBefore < 0) {
      return { status: "rejected", message: "修改建议范围或版本不匹配，请重新核对。" };
    }
    const lease = beginAnnotationLease(lookup, intent.capturedDraft);
    if (!lease) return { status: "rejected", message: "正文当前不可安全采纳，请保留本地稿后重新核对。" };
    try {
      try {
        if (await manuscriptSha256(lease.body) !== lease.hash || !annotationLeaseCurrent(lease)) {
          return { status: "rejected", message: "本章正文已变化，请重新核对修改建议。" };
        }
      } catch {
        return { status: "rejected", message: "无法校验正文指纹，未提交采纳。" };
      }
      pendingAnnotationApplies.set(key, lookup);
      if (mountedRef.current) refreshAnnotationReceiptPresence(value => value + 1);
      let receipt: AnnotationApplyReceipt;
      try {
        receipt = await applyAnnotationRevision(intent);
      } catch (cause) {
        const pendingAfterReply = pendingAnnotationApplies.get(key);
        if (annotationTransactionRejected(cause) && pendingAfterReply && sameAnnotationLookup(pendingAfterReply, lookup)) {
          // The structured backend transaction rejection is definitive for THIS
          // command only; it does not erase prior historical commits.
          pendingAnnotationApplies.delete(key);
          if (mountedRef.current) refreshAnnotationReceiptPresence(value => value + 1);
          return { status: "rejected", message: errorMessage(cause) };
        }
        // Lost or ambiguous reply: one exact read-only lookup, never retry the write.
        try {
          const observedReceipt = await readAnnotationApplyReceipt(lookup);
          if (observedReceipt) return await acceptAnnotationReceipt(lookup, observedReceipt, lease);
        } catch { /* Unknown is not a proof of rejection. */ }
        return { status: "unknown", message: "采纳结果待核对，请核对原回执，不要重复提交。" };
      }
      if (!isAnnotationApplyReceipt(receipt, lookup)) {
        return { status: "unknown", message: "采纳回执未能核对，不能认定未提交。" };
      }
      return await acceptAnnotationReceipt(lookup, receipt, lease);
    } finally { releaseAnnotationLease(lease); }
  };

  const onCheckAnnotationReceipt: AnnotationApplyReceiptHandler = async (lookup) => {
    const key = annotationScopeKey(lookup.projectId, lookup.chapterId);
    const pending = pendingAnnotationApplies.get(key);
    const known = pending && sameAnnotationLookup(pending, lookup) ? pending : observedAnnotationApplies.get(lookup.operationId);
    if (!known || !sameAnnotationLookup(known, lookup) || !editorOwnsAnnotationScope(lookup)) {
      return { status: "unknown", message: "未能核对当前编辑上下文中的原采纳操作。" };
    }
    if (annotationReceiptCheckRef.current || annotationMutationRef.current) {
      return { status: "unknown", message: "正在核对采纳结果，请稍候。" };
    }
    annotationReceiptCheckRef.current = known.operationId;
    setAnnotationReceiptChecking(true);
    // A dirty editor may inspect a receipt, but is never eligible for a body replacement.
    const lease = beginAnnotationLease(known, draftRef.current);
    try {
      const receipt = await readAnnotationApplyReceipt(known);
      return receipt ? await acceptAnnotationReceipt(known, receipt, lease)
        : { status: "unknown", message: "尚未确认本次采纳回执，不能认定未提交。" };
    } catch {
      return { status: "unknown", message: "采纳回执暂不可读取，请稍后核对。" };
    } finally {
      releaseAnnotationLease(lease);
      if (annotationReceiptCheckRef.current === known.operationId) {
        annotationReceiptCheckRef.current = null;
        if (mountedRef.current) setAnnotationReceiptChecking(false);
      }
    }
  };

  // The editor owns pending metadata beyond the lifecycle of an individual
  // annotation row. This button remains available after switching chapters or
  // deleting a note, without exposing any source content or retrying a write.
  const checkPendingAnnotationReceipt = async () => {
    const lookup = pendingReceiptLookup;
    if (!lookup || !editorOwnsAnnotationScope(lookup) || annotationReceiptCheckRef.current || annotationMutationRef.current) return;
    const outcome = await onCheckAnnotationReceipt(lookup);
    if (!editorOwnsAnnotationScope(lookup)) return;
    if (outcome.status === "committed" && isAnnotationApplyReceipt(outcome.receipt, lookup)) {
      // Notify a still-mounted inspector even when it was hidden during this lookup.
      // The child independently checks its exact pending operation; never pass raw proposal/draft.
      setAnnotationReceiptObservation(outcome);
    }
    if (outcome.status !== "committed") {
      onNoticeRef.current("info", outcome.message);
    } else if (outcome.receipt.epochChanged) {
      onNoticeRef.current("info", "这是历史采纳回执，当前正文未更新。");
    } else if (!outcome.receipt.snapshotAvailable) {
      onNoticeRef.current("info", "采纳回执已确认，原稿快照待核对。");
    } else if (outcome.editorUpdated) {
      onNoticeRef.current("ok", "采纳回执已核对，正文已更新。");
    } else {
      onNoticeRef.current("info", "采纳已记录，当前正文未覆盖。");
    }
  };

  // 项目切换：父级 selectProject 必须先 await flush，但这里仍做最后一道异步防线。
  // 在 flush 成功前保留旧项目的唯一草稿与界面状态；失败则保留原稿并提示，绝不先清空。
  useEffect(() => {
    // A → B starts a pending flush; a return to A must invalidate that
    // pending B transition even though A still owns the live editor.
    const token = ++projectChangeTokenRef.current;
    if (projectRef.current === projectId) return;
    chapterSelectionSeqRef.current += 1;
    void (async () => {
      const ok = await flushRef.current();
      if (!mountedRef.current || token !== projectChangeTokenRef.current) return;
      if (!ok) {
        if (conflictRef.current) setConflictOpen(true);
        onNoticeRef.current("error", "项目切换已取消：正文尚未保存，已保留当前草稿");
        return;
      }
      projectRef.current = projectId;
      pendingHandoffLocateRef.current = null;
      clearTimer();
      savePromiseRef.current = null;
      conflictRef.current = false;
      shaRef.current = null;
      setConflictOpen(false);
      conflict.close();
      setVolumes([]);
      setChapters([]);
      // Successful old-project flush ended ownership. New directory results
      // must never reinterpret its still-rendered selected ID as a missing
      // chapter of this new project.
      selectedRef.current = null;
      chapterOwnerRef.current = null;
      draftRef.current = "";
      setSelectedId(null);
      setChapter(null);
      setDraft("");
      savedRef.current = "";
      setSaveState("idle");
      setRenaming(null);
      setDeleteTarget(null);
      setDirectoryAction(null);
      setDeleteError(null);
      void loadTree();
    })();
  }, [projectId, clearTimer, loadTree]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  // 打开/切换项目时重置 I/K 状态并拉取；切章也刷新一次，避免沿用旧章节的手机进度。
  useEffect(() => {
    setHandoffState(null);
    setHandoffError(null);
    setDailyGoalState(null);
    setDailyGoalError(null);
    setDailySaveUnconfirmed(false);
    void refreshHandoff();
    void refreshDailyGoal();
  }, [projectId, refreshHandoff, refreshDailyGoal]);

  useEffect(() => {
    if (selectedId) {
      void refreshHandoff();
      void refreshDailyGoal();
    }
  }, [selectedId, refreshHandoff, refreshDailyGoal]);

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
        if (!expectedSha) throw new Error("正文版本信息缺失，请重新读取正文后再保存；本地草稿仍保留。");
        // An external GET issued before this CAS may resolve after this write
        // completes, when both dirty and in-flight guards are clean again.
        chapterTokenRef.current += 1;
        if (mountedRef.current) setBodyRefreshFault(previous => previous?.projectId === targetProject && previous.chapterId === chapterId && previous.retrying
          ? { ...previous, retrying: false } : previous);
        const result = await novelChapterSaveContent(chapterId, content, expectedSha);
        recovery.saved(targetProject, chapterId, content);
        // 数据已落库：同一项目/同一章内即使组件已卸载，也要更新已保存基线，
        // 否则卸载后的 flush 循环会误判草稿仍脏并无限重复写库。
        if (projectRef.current === targetProject && selectedRef.current === chapterId) {
          savedRef.current = content;
          // The persisted before/after counts are recorded with the body by the
          // backend. Invalidate older GET responses; do not calculate/retry a delta.
          if (mountedRef.current) {
            ++dailyRequestSeqRef.current;
            setDailyGoalLoading(false);
            if (result.dailyGoal?.projectId === targetProject) {
              setDailyGoalState(result.dailyGoal);
              setDailyGoalError(null);
              setDailySaveUnconfirmed(false);
            } else {
              // An old runtime may ignore the new optional argument. The body
              // is saved, but a second additive write would not be safe.
              setDailySaveUnconfirmed(true);
              void refreshDailyGoalRef.current();
            }
          }
          if (mountedRef.current && !retainedDirectoryRef.current) handoffFlushRef.current("edit");
          let nextSha = result.chapter.contentSha256 ?? null;
          if (!nextSha && mountedRef.current) {
            // 保存成功后后端必定返回新哈希；旧后端或异常路径缺失时重读一次摘要，
            // 避免下次保存拿旧哈希被误判为冲突；重读也失败则基线下沉为 null，
            // 下次保存明确失败并保留草稿，绝不能退化为无条件覆盖。
            let formalMoved = false;
            try {
              const { chapter: fresh } = await novelChapterGet(chapterId, targetProject);
              // A hash from another chapter or a newer external write is not a
              // baseline for *our* draft, even if the save itself succeeded.
              if (fresh.projectId === targetProject && fresh.id === chapterId) {
                if (fresh.content === content) nextSha = fresh.contentSha256 ?? null;
                else formalMoved = true;
              } else {
                nextSha = null;
              }
            } catch {
              nextSha = null;
            }
            if (formalMoved && projectRef.current === targetProject && selectedRef.current === chapterId) {
              shaRef.current = null;
              throw new Error("content_conflict: 正文保存后已被其他窗口修改，请重新审阅。");
            }
          }
          if (projectRef.current === targetProject && selectedRef.current === chapterId) {
            shaRef.current = nextSha;
            conflictRef.current = false;
            if (mountedRef.current) {
              // A successful CAS with a confirmed new hash establishes the
              // fresh saved baseline; there is no unresolved old read to retry.
              if (nextSha) setBodyRefreshFault(previous => previous?.projectId === targetProject && previous.chapterId === chapterId ? null : previous);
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
            if (!retainedDirectoryRef.current) setConflictOpen(true);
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

  const conflict = useManuscriptConflict({ project: projectRef, selected: selectedRef, draft: draftRef,
    mounted: mountedRef, archived: archivedRef,
    onNotice, open: conflictOpen, setOpen: setConflictOpen, review: () => recovery.review(), reviewBusy: recovery.busy,
    onReload: current => {
      if (retainedDirectoryRef.current || annotationMutationRef.current) return false;
      recovery.discardOwn();
      chapterTokenRef.current++; setChapter(current); setDraft(current.content); draftRef.current = current.content;
      savedRef.current = current.content; shaRef.current = current.contentSha256 ?? null;
      conflictRef.current = false; setSaveState("idle"); return true;
    } });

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
    while (true) {
      if (selectedRef.current !== chapterId || projectRef.current !== targetProject) {
        // 已离开该章节/项目，旧请求不再影响新界面。
        return done(true, "left");
      }
      // Missing active chapter: keep the author draft in memory and stop
      // formal writes. The only exit is the explicit retained-draft action.
      if (retainedDirectoryRef.current) return done(false, "chapter-not-active");
      if (annotationMutationRef.current) return done(false, "annotation-apply-inflight");
      const inflight = savePromiseRef.current;
      if (inflight) {
        // 草稿可能刚改回旧基线；在途写入仍会改变实际基线，必须先等待。
        manuscriptTrace("MANUSCRIPT_FLUSH_WAIT_EXISTING_SAVE", {
          chapterId,
          dirty: draftRef.current !== savedRef.current,
          inflight: true,
        });
        if (!(await inflight)) return done(false, "inflight-failed");
        continue;
      }
      if (archivedRef.current) {
        if (draftRef.current !== savedRef.current) return archivedBlocked();
        manuscriptTrace("MANUSCRIPT_FLUSH_SKIPPED_CLEAN", { chapterId, archived: true });
        return done(true, "clean");
      }
      // 冲突态绝不强行覆盖：保持本地草稿，等待用户选择如何处理。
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
    if (!selectedId || chapterLoading || retainedDirectoryRef.current || annotationMutationRef.current) return;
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

  // 「已自动保存」只短暂确认：成功态展示一段后自动收起；再次保存会重新计时。
  useEffect(() => {
    if (saveState !== "saved") {
      setSavedPillHidden(false);
      return;
    }
    const timer = window.setTimeout(() => setSavedPillHidden(true), SAVED_PILL_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [saveState]);

  // 读取选中章节正文：只接受最新一次请求的结果。
  useEffect(() => {
    setChapterReadFault(null);
    setBodyRefreshFault(null);
    if (!selectedId) {
      setChapter(null);
      setDraft("");
      savedRef.current = "";
      shaRef.current = null;
      conflictRef.current = false;
      setConflictOpen(false);
      conflict.close();
      setChapterLoading(false);
      return;
    }
    const token = chapterTokenRef.current + 1;
    chapterTokenRef.current = token;
    setChapterLoading(true);
    setSaveState("idle");
    conflictRef.current = false;
    setConflictOpen(false);
    conflict.close();
    const bodyProject = projectRef.current;
    const goalReadWindow = openChapterGoalReadWindow(bodyProject, selectedId);
    chapterGoalReadWindowRef.current = goalReadWindow;
    novelChapterGet(selectedId, bodyProject)
      .then((result) => {
        if (!mountedRef.current || token !== chapterTokenRef.current || selectedRef.current !== selectedId || projectRef.current !== bodyProject) return;
        if (result.chapter?.id !== selectedId || result.chapter.projectId !== bodyProject) throw new Error("返回的正文不属于当前章节。");
        setChapter(result.chapter);
        setDraft(result.chapter.content);
        if (initialFocusRef.current) setEditorEngaged(true);
        savedRef.current = result.chapter.content;
        // 读取时的正文哈希就是本次编辑会话的保存基线。
        shaRef.current = result.chapter.contentSha256 ?? null;
      })
      .catch((e) => {
        goalReadWindow.close();
        if (!mountedRef.current || token !== chapterTokenRef.current || selectedRef.current !== selectedId || projectRef.current !== bodyProject) return;
        // This target never loaded. Its empty display is not an unsaved draft
        // and must not inherit the previous chapter's formal baseline.
        setChapter(null); setDraft(""); draftRef.current = ""; savedRef.current = ""; shaRef.current = null;
        setSaveState("idle");
        setChapterReadFault({ projectId: bodyProject, chapterId: selectedId, message: errorMessage(e) });
        onNoticeRef.current("error", `读取章节失败：${errorMessage(e)}`);
      })
      .finally(() => {
        if (mountedRef.current && token === chapterTokenRef.current) setChapterLoading(false);
      });
    return () => {
      goalReadWindow.close();
      chapterTokenRef.current += 1;
    };
  }, [selectedId, chapterReadAttempt]);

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
    async (id: string, handoff?: PendingHandoffLocate) => {
      pendingHandoffLocateRef.current = null;
      // 再点当前章也是明确选择，撤销仍在等待保存的旧跳转。
      const intent = ++chapterSelectionSeqRef.current;
      const fromChapter = selectedRef.current;
      const fromProject = projectRef.current;
      if (id === fromChapter) {
        pendingHandoffLocateRef.current = handoff ?? null;
        if (directoryDrawerActiveRef.current) closeDirectoryDrawer(true, true);
        return;
      }
      // A retired or deleted chapter cannot be flushed into a successor.
      if (retainedDirectoryRef.current) {
        onNoticeRef.current("info", "请先另存已保留的正文，再切换章节。");
        return;
      }
      // 冲突未处理时不切章：切走会用新章节内容覆盖本地未保存草稿，且保存必然失败。
      if (conflictRef.current) {
        setConflictOpen(true);
        return;
      }
      const waitedForWrite = draftRef.current !== savedRef.current || savePromiseRef.current !== null;
      const ownsIntent = () => mountedRef.current && intent === chapterSelectionSeqRef.current &&
        fromChapter === selectedRef.current && fromProject === projectRef.current && !retainedDirectoryRef.current;
      const targetIn = (rows: readonly NovelChapterSummary[]) => rows.some(row => row.projectId === fromProject && row.id === id);
      const targetRetired = () => onNoticeRef.current("info", "目标章节已不在当前目录，仍停留在原章。");
      // 保存失败时停留在当前章，避免用下一章覆盖未落盘的草稿。
      if (!(await flushRef.current()) || !ownsIntent()) return;
      const directory = directoryReadRef.current;
      const directoryReady = directory?.projectId === fromProject && directory.state === "ready";
      if (directoryReady && !targetIn(liveDirectory.current)) { targetRetired(); return; }
      // A just-completed formal write may have outpaced the debounced
      // operation notification. The raw chapter GET can read a retired chapter,
      // so confirm the complete active catalog once before navigating.
      if (waitedForWrite || !directoryReady) {
        const confirmed = await loadTree(true);
        if (!ownsIntent()) return;
        if (!confirmed || directoryReadRef.current?.projectId !== fromProject || directoryReadRef.current.state !== "ready") {
          onNoticeRef.current("error", "无法核对目标章节，已保留当前正文，请重新读取目录后再试。");
          return;
        }
        if (!targetIn(confirmed.chapters) || !targetIn(liveDirectory.current)) { targetRetired(); return; }
      }
      // The bounded directory check added a new await: an author typing during
      // it must never have the new draft replaced by the next chapter.
      if (draftRef.current !== savedRef.current || savePromiseRef.current || conflictRef.current || annotationMutationRef.current) {
        onNoticeRef.current("info", "核对目录时正文仍有编辑，已保留当前草稿，请再次切章。");
        return;
      }
      if (directoryDrawerActiveRef.current) closeDirectoryDrawer(false, true);
      pendingHandoffLocateRef.current = handoff ?? null;
      setSelectedId(id);
    },
    [closeDirectoryDrawer, loadTree],
  );

  const copyRetainedChapter = async () => {
    const current = retainedDirectoryRef.current;
    if (!current || copyingRetainedRef.current || annotationMutationRef.current) return;
    copyingRetainedRef.current = true;
    setCopyingRetainedDraft(true);
    try {
      // A write dispatched before the chapter left the catalog may still resolve.
      // Waiting is safe; never dispatch a new formal save from this path.
      const inflight = savePromiseRef.current;
      if (inflight) await inflight;
      if (!mountedRef.current || retainedDirectoryRef.current !== current) return;
      const content = draftRef.current;
      const copied = await copyText(content);
      if (!mountedRef.current || retainedDirectoryRef.current !== current || draftRef.current !== content) return;
      if (!copied) {
        onNoticeRef.current("error", "复制失败，当前正文仍保留。");
        return;
      }
      const retained = { ...current, copied: true };
      retainedDirectoryRef.current = retained;
      setRetainedDirectoryDraft(retained);
      onNoticeRef.current("info", "已复制正文，请另存后再离开本章。");
    } catch {
      if (mountedRef.current && retainedDirectoryRef.current === current) onNoticeRef.current("error", "复制失败，当前正文仍保留。");
    } finally {
      copyingRetainedRef.current = false;
      if (mountedRef.current) setCopyingRetainedDraft(false);
    }
  };

  const leaveRetainedChapter = () => {
    const current = retainedDirectoryRef.current;
    if (!current || savePromiseRef.current || annotationMutationRef.current || copyingRetainedRef.current ||
      projectRef.current !== current.projectId || selectedRef.current !== current.chapterId ||
      (!current.copied && draftRef.current !== savedRef.current)) return;
    // Author explicitly confirms an external copy was saved. Do not call
    // recovery.saved/discardOwn or present this as a successful DB save.
    chapterTokenRef.current += 1;
    chapterSelectionSeqRef.current += 1;
    clearTimer();
    retainedDirectoryRef.current = null;
    setRetainedDirectoryDraft(null);
    setChapter(null);
    chapterOwnerRef.current = null;
    setDraft(""); draftRef.current = ""; savedRef.current = "";
    shaRef.current = null; conflictRef.current = false; setConflictOpen(false);
    setSaveState("idle");
    const next = chapters.find(row => row.id !== current.chapterId)?.id ?? null;
    selectedRef.current = next;
    setSelectedId(next);
  };

  // 章节正文就绪后上报一次当前阅读/编辑位置；实际光标变化由防抖处理器继续上报。
  useEffect(() => {
    if (!selectedId || !chapterReady || archived) return;
    const timer = window.setTimeout(() => scheduleComputerHandoff("read"), 300);
    return () => window.clearTimeout(timer);
  }, [selectedId, chapterReady, archived, scheduleComputerHandoff]);

  const locateParagraphInEditor = useCallback((pending: PendingHandoffLocate) => {
    const textarea = textareaRef.current;
    if (!textarea || pending.projectId !== projectRef.current || pending.chapterId !== chapterOwnerRef.current?.chapterId) return;
    const content = draftRef.current;
    if (textarea.value !== content.replace(/\r\n?/g, "\n")) return;
    const range = handoffParagraphRange(content, pending.mode, pending.paragraphIndex);
    if (!range) {
      onNoticeRef.current("info", "手机记录的段落已不在当前正文中。");
      return;
    }
    const { start, end } = range;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(start, end);
    requestAnimationFrame(() => {
      if (textareaRef.current !== textarea || selectedRef.current !== pending.chapterId || projectRef.current !== pending.projectId ||
          textarea.selectionStart !== start || textarea.selectionEnd !== end || draftRef.current !== content) return;
      const style = window.getComputedStyle(textarea);
      const lineHeight = Number.parseFloat(style.lineHeight) || 28;
      const width = textarea.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
      if (width <= 0) return;
      const preceding = textarea.value.slice(0, start).split("\n");
      const fontSize = Number.parseFloat(style.fontSize) || 16;
      const visualLines = preceding.slice(0, -1).reduce((sum, line) =>
        sum + Math.max(1, Math.ceil(line.length * fontSize / width)), 0);
      textarea.scrollTop = Math.max(0, visualLines * lineHeight - textarea.clientHeight / 3);
    });
  }, []);

  const locatePhoneChapter = useCallback((chapterId: string, paragraphIndex: number) => {
    const phone = handoffState?.phone;
    if (!phone || phone.chapterId !== chapterId || handoffState?.projectId !== projectId) return;
    if (!chapters.some((item) => item.id === chapterId && item.projectId === projectId)) {
      onNotice("error", "该章节已不在当前目录，无法定位。");
      return;
    }
    const pending = { projectId, chapterId, paragraphIndex, mode: phone.mode };
    if (chapterReady && chapterId === selectedRef.current) {
      ++chapterSelectionSeqRef.current;
      pendingHandoffLocateRef.current = null;
      locateParagraphInEditor(pending);
      return;
    }
    void selectChapter(chapterId, pending);
  }, [chapters, handoffState, projectId, chapterReady, locateParagraphInEditor, onNotice, selectChapter]);

  useEffect(() => {
    if (!chapterReady) return;
    const pending = pendingHandoffLocateRef.current;
    if (!pending || pending.chapterId !== selectedId || pending.projectId !== projectId) return;
    const frame = requestAnimationFrame(() => {
      if (pendingHandoffLocateRef.current !== pending) return;
      pendingHandoffLocateRef.current = null;
      locateParagraphInEditor(pending);
    });
    return () => cancelAnimationFrame(frame);
  }, [chapterReady, selectedId, projectId, draft, locateParagraphInEditor]);

  const { sortedVolumes, unfiledChapters, chaptersOf, chapterIndexes, orderedChapters, bookIndexes,
    orderedIndex, chapterPosition, treeFiltering, treeNoResults, currentTreeTitle, currentTreeHidden,
    pageGroups, page: directoryPage, pageCount: directoryPageCount, selectedPage: selectedDirectoryPage, setPage: setDirectoryPage,
  } = useManuscriptDirectory(projectId, volumes, chapters, selectedId, treeQuery, collapsedVolumes);
  function scrollToDirectorySelection() {
    treeScrollRef.current?.querySelector<HTMLElement>(".manuscript-chapter.is-active")?.scrollIntoView?.({ block: "nearest" });
  }
  function locateDirectorySelection() {
    if (!selectedId || selectedDirectoryPage === null) return;
    if (selectedDirectoryPage === directoryPage) { scrollToDirectorySelection(); return; }
    pendingDirectoryLocate.current = { projectId, chapterId: selectedId };
    setDirectoryPage(selectedDirectoryPage);
  }
  useEffect(() => {
    if (treeScrollRef.current) treeScrollRef.current.scrollTop = 0;
    const requested = pendingDirectoryLocate.current;
    pendingDirectoryLocate.current = null;
    if (requested?.projectId === projectId && requested.chapterId === selectedRef.current) scrollToDirectorySelection();
  }, [directoryPage, projectId]);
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

  // 章节显示名：与章节选择器同一口径（卷名 / 章名），未分卷显式标注。
  const inspectorChapterLabel = selectedId ? refChapterLabel({
    volumeTitle: chapterPosition.volumeTitle, chapterTitle: currentTreeTitle ?? chapter?.title ?? "",
  }) : "";

  // 章节切换下拉：按卷分组列出全书章节（复用目录排序口径，不受目录筛选影响）。
  const switcherGroups = useMemo<ChapterSwitcherGroup[]>(
    () => {
      const volumeGroups = sortedVolumes.map((volume) => ({
        volumeId: volume.id,
        title: volumeLabel(volume.title),
        rows: chaptersOf(volume.id),
      }));
      return unfiledChapters.length
        ? [...volumeGroups, { volumeId: null, title: UNFILED_VOLUME_LABEL, rows: unfiledChapters }]
        : volumeGroups;
    },
    [sortedVolumes, chaptersOf, unfiledChapters],
  );
  const switcherLabel = selectedId
    ? `第 ${chapterPosition.bookOrdinal ?? "?"} 章 · ${chapterLabel(currentTreeTitle ?? chapter?.title ?? "")}`
    : "切换章节";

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
    setSelectedWords(0);
  }, [selectedId, projectId]);

  /**
   * 正文区键盘快捷键：只接管编辑区内的按键，弹层与输入框不抢。
   * - Ctrl/⌘+S 立即保存当前章（不等待 900ms 防抖）
   * - Ctrl/⌘+加减 调字号、Ctrl/⌘+0 恢复默认
   * - Alt+↑/↓ 切换上一章/下一章
   */
  const handleEditorKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]')) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key;
    if (mod && !event.altKey) {
      if (!event.shiftKey && (event.code === "KeyS" || key.toLowerCase() === "s")) {
        event.preventDefault();
        event.stopPropagation();
        // 章名重命名输入框由 Enter/失焦保存，这里只阻止浏览器保存页面。
        if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target?.isContentEditable) return;
        void flushRef.current().then((ok) => {
          if (ok && mountedRef.current) onNotice("ok", "已保存");
        });
        return;
      }
      if (event.code === "Equal" || event.code === "NumpadAdd" || key === "=" || key === "+") {
        event.preventDefault();
        event.stopPropagation();
        stepFont(1);
        return;
      }
      if (event.code === "Minus" || event.code === "NumpadSubtract" || key === "-" || key === "_") {
        event.preventDefault();
        event.stopPropagation();
        stepFont(-1);
        return;
      }
      if (!event.shiftKey && (event.code === "Digit0" || event.code === "Numpad0" || key === "0")) {
        event.preventDefault();
        event.stopPropagation();
        resetFont();
        return;
      }
    }
    if (
      event.altKey &&
      !mod &&
      !event.shiftKey &&
      (key === "ArrowUp" || key === "ArrowDown")
    ) {
      if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target?.isContentEditable) return;
      const targetId = key === "ArrowUp" ? prevChapter?.id : nextChapter?.id;
      if (!targetId) return;
      event.preventDefault();
      event.stopPropagation();
      void selectChapter(targetId);
    }
  };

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
    const title = trimTitle(renameDraft) || "未命名章节";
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

  async function openDirectoryAction(action: ManuscriptDirectoryAction) {
    if (archived || busy || chapterLoading || directoryAction) return;
    if (!await flushRef.current() || !mountedRef.current ||
        projectRef.current !== projectId || archivedRef.current) return;
    setDirectoryAction(action);
  }

  function requestVolumeReorder(volume: NovelVolume, anchor?: NovelVolume, placement: "before" | "after" = "before") {
    if (sortedVolumes.length < 2) return;
    void openDirectoryAction({
      kind: "volume", projectId, volume,
      input: anchor && { volumeId: volume.id, anchorVolumeId: anchor.id, placement },
    });
  }

  function finishVolumeReorder(result: ManuscriptVolumeReorderResult) {
    if (!mountedRef.current || projectRef.current !== projectId) return;
    setVolumes(result.volumes);
    setDirectoryAction(null);
    onNotice("ok", "已保存分卷顺序");
  }

  function requestChapterMove(item: NovelChapterSummary, target?: NovelChapterSummary, after = false) {
    if (item.id === target?.id) return;
    void openDirectoryAction({
      kind: "chapter", projectId, chapter: item,
      input: target && {
        chapterId: item.id,
        destinationVolumeId: target.volumeId,
        placement: { kind: after ? "after" : "before", chapterId: target.id },
      },
    });
  }

  function finishChapterMove(result: ManuscriptChapterMoveResult) {
    if (!mountedRef.current || projectRef.current !== projectId) return;
    const placements = new Map(result.placements.map((row) => [row.id, row]));
    setChapters((previous) => previous.map((row) => {
      const placement = placements.get(row.id);
      return placement ? { ...row, ...placement } : row;
    }));
    setChapter((previous) => {
      if (!previous) return previous;
      const placement = placements.get(previous.id);
      return placement ? { ...previous, ...placement } : previous;
    });
    const volumeId = result.chapter.volumeId;
    setCollapsedVolumes((previous) => {
      const next = new Set(previous);
      next.delete(volumeId ?? "unfiled");
      return next;
    });
    setDirectoryAction(null);
    const volumeTitle = volumeId ? volumes.find((row) => row.id === volumeId)?.title ?? "目标卷" : "未分卷";
    onNotice("ok", `已将「${result.chapter.title}」移到「${volumeTitle}」`);
    void loadTree(true);
  }

  function finishChapterMerge(result: ManuscriptChapterMergeResult) {
    if (!mountedRef.current || projectRef.current !== projectId) return;
    setDirectoryAction(null);
    setSelectedId(result.targetChapterId);
    if (selectedRef.current === result.targetChapterId) refreshSourceImport();
    else void loadTree(true);
    onNotice("ok", "章节已合并，本章更多操作可查看合章记录");
  }

  const toggleVolumeCollapsed = useCallback((volumeId: string) => {
    setCollapsedVolumes((previous) => {
      const next = new Set(previous);
      if (next.has(volumeId)) next.delete(volumeId);
      else next.add(volumeId);
      return next;
    });
  }, []);

  const toggleTreeCollapsed = useCallback(() => {
    const nextCollapsed = !treeCollapsedRef.current;
    treeUserSetRef.current = true;
    restoreDirectoryFocus.current = true;
    if (!nextCollapsed && narrowDirectoryRef.current) {
      // 窄档目录是覆盖抽屉：展开目录时先收起资料抽屉，避免两层遮罩叠在一起。
      setInspectorIntent({ open: false, source: "manual" });
    }
    treeCollapsedRef.current = nextCollapsed;
    setTreeCollapsed(nextCollapsed);
  }, []);

  const toggleInspector = () => {
    if (inspectorOpen && !annotationsSelected) {
      dismissInspector();
      return;
    }
    setAnnotationPanel(current => current?.key === annotationKey ? { ...current, selected: false } : current);
    // 窄档目录是覆盖抽屉：打开资料抽屉前先收起目录，避免两层遮罩叠在一起。
    if (directoryDrawerActive) closeDirectoryDrawer(false, false);
    setInspectorIntent({ open: true, source: "manual" });
  };

  const openAnnotations = (capture: AnnotationCapture | null) => {
    if (directoryDrawerActive) closeDirectoryDrawer(false, false);
    setAnnotationPanel({ key: annotationKey, selected: true, capture });
    setInspectorIntent({ open: true, source: "manual" });
  };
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
    const bucketRows = item.volumeId === null ? unfiledChapters : chaptersOf(item.volumeId);
    const bucketIndex = chapterIndexes.get(item.id) ?? -1;
    const bookIndex = bookIndexes.get(item.id);
    const displayIndex = item.volumeId === null ? bookIndex ?? -1 : bucketIndex;
    const position = bookIndex == null ? "" : item.volumeId && bucketIndex >= 0
      ? `卷内第 ${bucketIndex + 1} 章 · 全书第 ${bookIndex + 1} 章` : `全书第 ${bookIndex + 1} 章`;
    const chapterMenuItems = manuscriptChapterDirectoryMenu({
      archived, rows: bucketRows, index: bucketIndex, canMerge: chapters.length > 1,
      onRename: () => startRename(item.id, item.title),
      onMove: (anchor, after) => requestChapterMove(item, anchor, after),
      onMerge: () => void openDirectoryAction({ kind: "merge", projectId, chapter: item }),
      onHistory: () => setDirectoryAction({ kind: "mergeHistory", projectId, chapter: item }),
      onDelete: () => requestDeleteChapter(item),
    });
    return (
      <div
        key={item.id}
        className={`manuscript-chapter novel-directory-child ${isSelected ? "is-active" : ""} ${
          searching ? "is-filtered" : ""
        }`}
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
            <NovelDirectoryChapterLine
              className="manuscript-chapter-main"
              ordinal={searching ? undefined : (displayIndex >= 0 ? displayIndex + 1 : null)}
            >
              <button
                type="button"
                className="manuscript-chapter-title"
                onClick={() => void selectChapter(item.id)}
                aria-current={isSelected ? "true" : undefined}
                aria-description={position || undefined}
                data-tip={position ? `${item.title} · ${position}` : item.title}
              >
                {item.title}
              </button>
            </NovelDirectoryChapterLine>
            <div className="manuscript-chapter-sub">
              <NovelDirectoryWordCount count={item.wordCount} />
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
                        disabled={busy || chapterLoading}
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
            onSelect: () => void requestVolumeReorder(volume, sortedVolumes[index - 1]),
          },
          {
            key: "move-down",
            label: "下移一卷",
            icon: <ChevronDown size={13} />,
            disabled: busy || archived || index < 0 || index >= sortedVolumes.length - 1,
            onSelect: () => void requestVolumeReorder(volume, sortedVolumes[index + 1], "after"),
          },
          {
            key: "reorder-volume",
            label: "调整卷顺序…",
            icon: <ArrowRightLeft size={13} />,
            disabled: busy || archived || sortedVolumes.length < 2,
            onSelect: () => void requestVolumeReorder(volume),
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
            <NovelDirectoryVolumeBadge volume={Boolean(volume)} />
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
            <NovelDirectoryWordCount count={words} />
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
            {!searching && allRows.length === 0 && (
              <div className="manuscript-empty-row">本卷还没有章节</div>
            )}
            {visibleRows.map((row) => renderChapterRow(row, { searching }))}
            {!searching && (
              <div className="manuscript-add novel-directory-child">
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
   * 静默态（无事可报）返回空文案，由 :empty 收起不占位；「已自动保存」只短暂展示。
   */
  const showSavedPill = saveState === "saved" && !savedPillHidden;
  const savePill = (() => {
    const label = (() => {
      if (retainedEditor) return "原章不可用 · 已保留编辑稿";
      if (archived) {
        return draft !== savedRef.current ? "项目已归档，正文未保存" : "项目已归档，只读";
      }
      if (chapterLoading) return "读取正文…";
      if (saveState === "conflict") return "正文冲突";
      if (saveState === "saving") return "保存中…";
      if (showSavedPill) return "已自动保存";
      if (saveState === "error") return "保存失败，可重试";
      if (saveState === "pending" || (selectedId && draft !== savedRef.current)) return "待保存";
      return "";
    })();
    const tone: "muted" | "saved" | "saving" | "pending" | "error" = retainedEditor ? "error" : archived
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
            : showSavedPill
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

  // 资料栏宽度以持久化记忆为准（未拖过即默认 300）；档位宽只作为 CSS 变量兜底，
  // 不覆盖既有记忆与停靠预算夹紧。
  const renderedInspectorWidth = Math.min(inspectorWidth, inspectorMaxWidth ?? INSPECTOR_MAX_WIDTH);
  const effectiveFontSize = fontSize ?? MANUSCRIPT_FONT_DEFAULT;
  const researchWriter = selectedId && chapterResearchWriter({ projectId, chapterId: selectedId, projectRef, chapterRef: selectedRef,
    current: draftRef, persisted: savedRef, sha: shaRef, editor: textareaRef, flush: flushRef, archived: archivedRef, mounted: mountedRef,
    resume: requestWritingFocus });
  /** 目录折叠/展开入口：从目录头部迁入正文顶栏工具簇首位，状态双向切换。 */
  const directoryToggleRef = treeCollapsed ? directoryExpandRef : directoryCollapseRef;
  const directoryToggleButton = (
    <button
      type="button"
      className="ws-btn manuscript-directory-toggle"
      ref={directoryToggleRef}
      aria-label={treeCollapsed ? "展开卷章目录" : "收起卷章目录"}
      aria-expanded={!treeCollapsed}
      aria-controls={directoryId}
      data-tip={treeCollapsed ? "展开卷章目录" : "收起卷章目录"}
      onClick={toggleTreeCollapsed}
    >
      {treeCollapsed ? (
        <PanelLeftOpen size={12} aria-hidden="true" />
      ) : (
        <PanelLeftClose size={12} aria-hidden="true" />
      )}
      <span className="manuscript-directory-toggle-label">目录</span>
    </button>
  );
  return (
    <div
      ref={rootRef}
      className={`manuscript-root novel-msx-root${treeCollapsed ? " is-tree-collapsed" : ""}${
        directoryDrawerActive ? " is-directory-drawer" : ""
      }${immersiveMode ? " is-focus-mode" : ""}`}
      data-reading-width={readingWidth}
      data-directory-layout={narrowDirectory ? "drawer" : "docked"}
      style={fontStyle}
      onClick={handleRootClick}
    >
      <WorkspaceSplit
        id="novel-manuscript"
        sidebarLabel="卷章目录"
        defaultWidth={280}
        minWidth={260}
        maxWidth={320}
        sidebar={
          <div ref={treeRef} className="manuscript-tree" id={directoryId} inert={treeCollapsed}>
            <ManuscriptDirectoryHeader
              projectId={projectId}
              archived={archived}
              workspaceRootPath={rootPath}
              workspaceRootExists={rootExists}
              totalWords={totalWords}
              chapters={chapters}
              volumes={sortedVolumes}
              directoryId={directoryId}
              treeCollapsed={treeCollapsed}
              collapseButtonRef={directoryCollapseRef}
              onToggleCollapsed={toggleTreeCollapsed}
              onNotice={onNotice}
              onImported={refreshSourceImport}
              onOpenTextSearchHit={openTextSearchHit}
              flushBeforeSearch={() => flushRef.current()}
              inboxCount={inboxCount}
              onOpenInbox={() => setInboxOpen(true)}
              onOpenCompanion={() => setCompanionOpen(true)}
              intakeCount={intakeCount}
              onOpenIntake={() => setIntakeOpen(true)}
            />
            <div className="manuscript-toolbar"><ChapterResearchHistory projectId={projectId} chapterId={null} chapters={chapters} volumes={volumes} onNotice={onNotice} onOpenChapter={openResearchRecord} /></div>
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
                  className="ws-btn manuscript-new-volume"
                  disabled={archived || busy || !newVolumeTitle.trim()}
                  onClick={() => void addVolume()}
                >
                  <Plus size={11} /> 新建卷
                </button>
              </div>
            )}
            {!loading && !error && hasContent && (
              <div className="manuscript-tree-search">
                <Search size={13} className="manuscript-tree-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="ws-input"
                  value={treeQuery}
                  placeholder="卷章名 全书12 卷内3"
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
            {!loading && !error && <ManuscriptDirectoryPagination page={directoryPage} pageCount={directoryPageCount}
              selectedPage={selectedDirectoryPage} onChange={setDirectoryPage} onLocate={locateDirectorySelection} disabled={busy || chapterLoading} />}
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
                    {pageGroups.map(({ volume, rows }) =>
                      renderVolumeBlock(volume, rows, true),
                    )}
                  </>
                )
              ) : (
                <>
                  {pageGroups.map(({ volume, rows }) => renderVolumeBlock(volume, rows))}
                  {!unfiledChapters.length && sortedVolumes.length > 0 && directoryPage === directoryPageCount - 1 ? (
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
          inert={directoryDrawerActive}
          style={{ "--msx-inspector-w": `${renderedInspectorWidth}px` } as CSSProperties}
        >
        <div className="manuscript-workbench">
        <section className="manuscript-editor" aria-label="正文编辑器" tabIndex={-1} ref={manuscriptEditorRef} onKeyDown={handleEditorKeyDown}>
          {/* 未选中章节或正在读取正文时没有章节顶栏，目录折叠态在编辑区左上角保留展开把手。 */}
          {treeCollapsed && !editorBodyAvailable && (
            <div className="manuscript-directory-dock">{directoryToggleButton}</div>
          )}
          {!selectedId && !chapterLoading && blankEditor}
          {selectedId && !editorBodyAvailable && !selectedReadFault && (
            <WorkspaceState
              kind="loading"
              density="block"
              className="manuscript-editor-state"
              title="正在读取正文…"
            />
          )}
          {selectedReadFault && <WorkspaceState kind="error" density="block" className="manuscript-editor-state"
            title="正文读取失败" hint={selectedReadFault.message}
            action={<button type="button" className="ws-btn ws-btn-quiet" onClick={() => setChapterReadAttempt(attempt => attempt + 1)}>重新读取正文</button>} />}
          {editorBodyAvailable && (
            <>
              <header className="manuscript-editor-head">
                {directoryToggleButton}
                <div className="manuscript-editor-position">
                  {chapterReady && chapter && selectedId && (
                    <ManuscriptChapterSwitcher
                      key={annotationKey}
                      selectedId={selectedId}
                      groups={switcherGroups}
                      triggerLabel={switcherLabel}
                      disabled={busy || drawerActive || directoryDrawerActive || annotationMutationBusy}
                      onSelect={(id) => void selectChapter(id)}
                    />
                  )}
                  <ManuscriptChapterCrumbs {...chapterPosition} title={chapter?.title ?? "（章节已删除）"} />
                </div>
                <div className="novel-msx-head-right">
                  <div className="novel-msx-tools" role="toolbar" aria-label="章节工具">
                    {chapterReady && chapter && (
                      <button
                        type="button"
                        className="ws-btn novel-msx-tool"
                        aria-label="本章查找"
                        data-tip="本章查找（Ctrl+F）"
                        disabled={busy || chapterLoading || (narrowLayout && inspectorOpen)}
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => setFindNonce(nonce => nonce + 1)}
                      >
                        <Search size={14} aria-hidden="true" />
                        <span className="novel-msx-tool-label">本章查找</span>
                      </button>
                    )}
                    {chapterReady && chapter && (
                      <ManuscriptSelectionActions emptyGuide={emptyGuide} key={`${projectId}:${selectedId}`} chapter={{ ...chapter, title: inspectorChapterLabel }}
                        editor={textareaRef} draft={draft} readOnly={archived || retainedEditor || annotationMutationBusy} disabled={narrowLayout && inspectorOpen}
                        flush={flushRef} onNotice={onNotice} onResume={requestWritingFocus}
                        annotationsOpen={inspectorOpen && annotationsSelected} onOpenAnnotations={openAnnotations}
                        onOpenIssue={onOpenReviewIssue} onLocateIssue={onLocateReviewIssue} />
                    )}
                    <ManuscriptCrossModuleActions
                      chapterId={selectedId}
                      issueReturn={issueReturn}
                      onOpenRevisions={onOpenRevisions}
                      onOpenOutline={onOpenOutline}
                      archived={archived}
                      disabled={busy || chapterLoading}
                    />
                  </div>
                  <span
                    className="novel-msx-pill"
                    data-tone={savePill.tone}
                    role="status"
                    aria-live="polite"
                  >
                    {showSavedPill && <CheckCircle2 size={12} />}
                    {savePill.tone === "error" && <AlertCircle size={12} />}
                    {(saveState === "pending" || saveState === "saving") && (
                      <span className="manuscript-save-dot" aria-hidden="true" />
                    )}
                    {savePill.label}
                  </span>
                  {saveState === "conflict" && !conflictOpen && !archived && !retainedEditor && (
                    <button
                      type="button"
                      className="ws-btn"
                      onClick={() => setConflictOpen(true)}
                    >
                      处理冲突
                    </button>
                  )}
                  {saveState === "error" && !archived && !retainedEditor && !conflictRef.current && (
                    <button
                      type="button"
                      className="ws-btn"
                      onClick={() => void flushRef.current()}
                    >
                      重试保存
                    </button>
                  )}
                  <ManuscriptChapterStepper previous={prevChapter} next={nextChapter} onSelectChapter={selectChapter} />
                  <button
                    type="button"
                    className="ws-btn manuscript-inspector-toggle"
                    ref={inspectorToggleRef}
                    aria-expanded={inspectorOpen && !annotationsSelected}
                    aria-controls="manuscript-chapter-context"
                    data-tip={inspectorOpen && !annotationsSelected ? "收起本章资料" : "展开本章资料"}
                    onClick={toggleInspector}
                  >
                    {inspectorOpen && !annotationsSelected ? <PanelRightClose size={12} /> : <PanelRightOpen size={12} />}
                    本章资料
                  </button>
                </div>
              </header>
              {chapterReady && (
                <NovelHandoffStrip
                  state={handoffState}
                  loading={handoffLoading}
                  error={handoffError}
                  offline={handoffOffline}
                  onLocate={(chapterId, paragraphIndex) => void locatePhoneChapter(chapterId, paragraphIndex)}
                  onRetry={() => void refreshHandoff()}
                />
              )}
              {chapterReady && (
                <div className="novel-msx-find-dock">
                  <ManuscriptChapterFind
                    editor={textareaRef}
                    draft={draft}
                    disabled={busy || (narrowLayout && inspectorOpen)}
                    readOnly={archived || retainedEditor || annotationMutationBusy}
                    openNonce={findNonce}
                    onRanges={handleFindRanges}
                  />
                </div>
              )}
              {archived && (
                <div className="ws-notice manuscript-archived-note" data-tone="info" inert={drawerActive}>
                  项目已归档：正文可查看，恢复为进行中后才能继续编辑。
                </div>
              )}
              {chapterReady && pendingReceiptLookup && (
                <div className="ws-notice" data-tone="info" inert={drawerActive}>
                  <span role="status">本章有待核对的采纳回执。</span>
                  <button type="button" className="ws-btn" disabled={annotationMutationBusy || annotationReceiptChecking}
                    onClick={() => void checkPendingAnnotationReceipt()}>{annotationReceiptChecking ? "核对中…" : "核对采纳回执"}</button>
                </div>
              )}
              {retainedEditor && (
                <div className="ws-notice" data-tone="error" inert={drawerActive}>
                  <span role="status">原章节已不在当前目录，编辑稿已保留。请另存后离开。</span>
                  <div className="ws-resource-toolbar">
                    <button type="button" className="ws-btn" disabled={copyingRetainedDraft || annotationMutationBusy}
                      onClick={() => void copyRetainedChapter()}>{retainedDirectoryDraft?.copied ? "再次复制正文" : "复制当前正文"}</button>
                    <button type="button" className="ws-btn ws-btn-primary" disabled={copyingRetainedDraft || annotationMutationBusy || savePromiseRef.current !== null ||
                      (!retainedDirectoryDraft?.copied && draft !== savedRef.current)} onClick={leaveRetainedChapter}>
                      {draft !== savedRef.current ? "已另存，离开本章" : "离开本章"}
                    </button>
                  </div>
                </div>
              )}
              {chapterReady && selectedRefreshFault && !retainedEditor && (
                <div className="ws-notice" data-tone={selectedRefreshFault.retrying ? "info" : "error"} inert={drawerActive}>
                  <span role="status" data-tip={selectedRefreshFault.retrying ? undefined : selectedRefreshFault.message}>{selectedRefreshFault.retrying
                    ? "正在更新正文…"
                    : "正文更新失败，当前正文仍保留。"}</span>
                  <button type="button" className="ws-btn ws-btn-quiet"
                    disabled={selectedRefreshFault.retrying || annotationMutationBusy || saveState === "saving" || saveState === "conflict" ||
                      draft !== savedRef.current || savePromiseRef.current !== null}
                    onClick={refreshOperationBody}>重试正文更新</button>
                </div>
              )}
              {!archived && !retainedEditor && conflict.notice(drawerActive)}
              {chapterReady && <ManuscriptRecovery key={`recovery:${projectId}:${selectedId}`} recovery={recovery}
                archived={archived || retainedEditor || annotationMutationBusy} chapterTitle={chapter?.title ?? "本章"} inert={drawerActive} />}
              {chapterReady && chapter && (
                <div className="manuscript-doc-head">
                  <ManuscriptChapterTitle
                    {...chapterPosition}
                    title={chapter?.title ?? "（章节已删除）"}
                    editing={renaming === selectedId}
                    draft={renameDraft}
                    readOnly={archived || retainedEditor || annotationMutationBusy}
                    onDraftChange={setRenameDraft}
                    onSubmit={() => void submitRename()}
                    onCancel={() => { skipRenameBlurRef.current = true; setRenaming(null); }}
                    onStartEdit={chapter ? () => startRename(chapter.id, chapter.title) : undefined}
                  />
                </div>
              )}
              {emptyGuide ? (
                <EmptyState
                  size="fill"
                  className="manuscript-blank-chapter"
                  icon={<Pencil size={22} />}
                  title="这一章还没有正文"
                  hint="从第一句话开始；停止输入后会自动保存。"
                  action={
                    <button
                      type="button"
                      className="ws-btn ws-btn-primary"
                      inert={drawerActive}
                      onClick={startWriting}
                    >
                      开始写这一章
                    </button>
                  }
                  testId="manuscript-blank-chapter"
                />
              ) : (
                <div className="manuscript-textarea-stack">
                  {mentionRanges?.length ? <ManuscriptMentionBackdrop editor={textareaRef} text={draft} ranges={mentionRanges} category={mentions.activeCategory ?? undefined} /> : null}
                  {findRanges.length ? <ManuscriptFindBackdrop editor={textareaRef} text={draft} ranges={findRanges} active={findActive} /> : null}
                  <ManuscriptSelectionBackdrop editor={textareaRef} text={draft.replace(/\r\n?/g, "\n")}
                    ranges={savedAnnotationMarks?.key === annotationKey && savedAnnotationMarks.draft === draft ? savedAnnotationMarks.marks : undefined} />
                  <textarea
                    ref={textareaRef}
                    className="manuscript-textarea"
                    inert={drawerActive}
                    value={draft}
                    readOnly={archived || retainedEditor || annotationMutationBusy}
                    spellCheck={false}
                    placeholder="在这里写正文…"
                    aria-label={`${chapter?.title ?? "章节"}正文`}
                    aria-describedby={editorHintId}
                    onChange={(e) => {
                      if (retainedDirectoryRef.current || annotationMutationRef.current) return;
                      draftRef.current = e.target.value;
                      setDraft(e.target.value);
                      updateSelectionWordCount(e.currentTarget);
                      recovery.capture(e.currentTarget);
                      rememberPosition(e.currentTarget);
                      scheduleComputerHandoff("edit");
                    }}
                    onSelect={(e) => {
                      // 批注面板未创建时无需在每次拖选事件扫描整章。
                      if (currentAnnotationPanel) {
                        const capture = captureAnnotation(e.currentTarget);
                        setAnnotationPanel(current => {
                          if (current?.key !== annotationKey) return current;
                          const next = retainAnnotationCapture(current.capture, capture);
                          return next === current.capture ? current : { ...current, capture: next };
                        });
                      }
                      updateSelectionWordCount(e.currentTarget);
                      rememberPosition(e.currentTarget);
                      scheduleComputerHandoff("edit");
                    }}
                    onScroll={(e) => {
                      rememberPosition(e.currentTarget);
                      scheduleComputerHandoff("read");
                    }}
                    onBlur={(e) => {
                      rememberPosition(e.currentTarget);
                      scheduleComputerHandoff("edit");
                      if (!archived) void flushRef.current();
                    }}
                  />
                  <ManuscriptSelectionToolbar editor={textareaRef} scope={annotationKey} draft={draft}
                    disabled={drawerActive || directoryDrawerActive || !chapterReady} readOnly={archived || retainedEditor || annotationMutationBusy}
                    onOpenAnnotations={openAnnotations} onNotice={onNotice} />
                </div>
              )}
              <div className="novel-msx-footer">
                <div className="novel-msx-footer-group">
                  {showSavedAt && (
                    <span className="novel-msx-footer-item">
                      最近保存 {savedAt}
                    </span>
                  )}
                  <div className="novel-msx-footer-item manuscript-editor-stats">
                    {chapterReady && chapter ? (
                      <ChapterWordGoal key={`${projectId}:${selectedId}`} variant="footer" chapter={chapter}
                        readWindow={chapterGoalReadWindowRef.current}
                        wordCount={currentWordCount} archived={archived || retainedEditor || annotationMutationBusy} disabled={busy || (narrowLayout && inspectorOpen)}
                        onNotice={onNotice}
                        onChanged={result => setChapter(previous => previous?.id === result.id && previous.projectId === result.projectId
                          && (result.goalRevision ?? 0) >= (previous.goalRevision ?? 0)
                          ? { ...previous, targetWords: result.targetWords ?? null, goalRevision: result.goalRevision ?? 0 }
                          : previous)} />
                    ) : (
                      <span>本章 {currentWordCount} 字</span>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>全书 {totalWords} 字</span>
                  </div>
                  {selectedWords > 0 && (
                    <span
                      className="novel-msx-footer-item manuscript-selection-count"
                      data-testid="manuscript-selection-count"
                    >
                      已选 {selectedWords} 字
                    </span>
                  )}
                  <ManuscriptMentionControls mentions={mentions} editor={textareaRef} inert={drawerActive} related={chapterCounts} />
                </div>
                <div className="novel-msx-footer-group">
                  {chapterReady && (
                    <NovelDailyGoalEntry
                      state={dailyGoalState}
                      loading={dailyGoalLoading}
                      error={dailySaveUnconfirmed ? "本次字数未确认，请更新桌面运行版本。" : dailyGoalError}
                      onOpenSettings={() => {
                        if (archived) { onNotice("info", "归档项目的每日目标只读。"); return; }
                        if (!dailyGoalState || dailyGoalState.projectId !== projectId) {
                          onNotice("info", "当前项目的每日目标尚未读取。"); return;
                        }
                        setGoalSaveError(null);
                        const fresh = dailyGoalState.target === null && dailyGoalState.updatedAt === null && dailyGoalState.restDays.length === 0;
                        setGoalForm({ id: ++goalFormId.current, projectId, target: dailyGoalState.target, restDays: fresh ? [0] : [...dailyGoalState.restDays] });
                      }}
                      onRetry={() => void refreshDailyGoal()}
                    />
                  )}
                  <div className="novel-msx-font-switch" role="group" aria-label="正文字号">
                    <button
                      type="button"
                      className="novel-msx-font-btn"
                      aria-label="减小字号"
                      data-tip="减小字号（Ctrl+−；Ctrl+滚轮也可调节）"
                      disabled={effectiveFontSize <= MANUSCRIPT_FONT_MIN}
                      onClick={() => stepFont(-1)}
                    >
                      A−
                    </button>
                    <button
                      type="button"
                      className="novel-msx-font-value"
                      aria-label={
                        fontSize === null
                          ? "默认字号"
                          : `当前字号 ${formatManuscriptFontSize(fontSize)}px，点击恢复默认`
                      }
                      data-tip={
                        fontSize === null
                          ? "默认字号；Ctrl+滚轮或 Ctrl+加减调整"
                          : "恢复默认字号（Ctrl+0）"
                      }
                      disabled={fontSize === null}
                      onClick={resetFont}
                    >
                      {fontSize === null ? "默认" : formatManuscriptFontSize(fontSize)}
                    </button>
                    <button
                      type="button"
                      className="novel-msx-font-btn"
                      aria-label="增大字号"
                      data-tip="增大字号（Ctrl+=；Ctrl+滚轮也可调节）"
                      disabled={effectiveFontSize >= MANUSCRIPT_FONT_MAX}
                      onClick={() => stepFont(1)}
                    >
                      A+
                    </button>
                  </div>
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
                        onClick={() => selectReadingWidth(option.id)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                  <span
                    className="novel-msx-footer-item novel-msx-hint"
                    role="img"
                    tabIndex={0}
                    aria-label="正文编辑说明"
                    aria-describedby={editorHintId}
                    data-tip={EDITOR_HINT}
                  >
                    <Info size={12} aria-hidden="true" />
                  </span>
                  <span id={editorHintId} hidden>{EDITOR_HINT}</span>
                </div>
              </div>
            </>
          )}
        </section>

        {/*
          遮罩与抽屉共用一份显隐标记：两者都以 hidden 驱动 CSS 离散 display 过渡，
          关闭时同步淡出 / 退出，而不是遮罩先被卸载、抽屉单独收尾。
          隐藏期间 display:none + pointer-events:none，不参与命中测试。
        */}
        {narrowLayout && selectedId && (
          <div
            className="manuscript-inspector-scrim"
            aria-hidden="true"
            hidden={!drawerActive}
            onClick={dismissInspector}
          />
        )}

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
            ref={inspectorRef}
            tabIndex={-1}
            className="manuscript-inspector"
            data-drawer={narrowLayout ? "true" : undefined}
            aria-label={annotationsSelected ? "本章批注检查器" : "本章资料"}
            hidden={!inspectorOpen || (narrowLayout && chapterLoading)}
            inert={!inspectorOpen || (narrowLayout && chapterLoading)}
          >
            <div className="novel-inspector-view" hidden={annotationsSelected}>
            <ChapterContextPanel
              projectId={projectId}
              chapterId={selectedId}
              chapterLabel={inspectorChapterLabel}
              onOpenEntity={onOpenEntity} onOpenThreadLink={onOpenThreadLink} onOpenOutlineNode={onOpenOutlineNode}
              archived={archived || retainedEditor || annotationMutationBusy}
              onNotice={onNotice}
              onCountsChange={setChapterCounts}
              onDismissDrawer={drawerActive ? dismissInspector : undefined}
              active={inspectorOpen && !annotationsSelected && !(narrowLayout && chapterLoading)}
              onResumeWriting={archived ? undefined : resumeWriting}
              researchSection={inspectorOpen && researchWriter && <ChapterResearchPanel key={JSON.stringify([projectId, selectedId])}
                projectId={projectId} chapterId={selectedId} writer={researchWriter} canRecord={!archived && !retainedEditor && !annotationMutationBusy && !chapterLoading && chapter?.id === selectedId && chapter?.projectId === projectId}
                onNotice={onNotice} onResumeWriting={archived ? undefined : resumeWriting} />}
            />
            </div>
            {chapterReady && chapter && <div className="novel-inspector-view" hidden={!annotationsSelected}>
              <ManuscriptAnnotations key={annotationKey} projectId={projectId} chapterId={selectedId}
                chapterTitle={inspectorChapterLabel} draft={draft} capture={currentAnnotationPanel?.capture ?? null}
                onSavedMarks={receiveSavedAnnotationMarks}
                readOnly={archived || retainedEditor} visible={inspectorOpen && annotationsSelected} onClose={dismissInspector}
                onApply={onApplyAnnotation} onCheckApplyReceipt={onCheckAnnotationReceipt}
                revisionImpact={currentPostApplyImpact && <RevisionImpactPanel
                  key={currentPostApplyImpact.operationId} projectId={currentPostApplyImpact.projectId}
                  chapterId={currentPostApplyImpact.chapterId} diff={currentPostApplyImpact.basis}
                  autoAnalyze activeChapterIds={activeImpactChapterIds}
                  onOpenChapter={id => {
                    if (projectRef.current === projectId && activeImpactChapterIds.has(id)) void selectChapter(id);
                  }} />}
                observedReceipt={annotationReceiptObservation?.receipt.projectId === projectId && annotationReceiptObservation.receipt.chapterId === selectedId
                  ? annotationReceiptObservation : undefined}
                onShowContext={() => setAnnotationPanel(current => current?.key === annotationKey ? { ...current, selected: false } : current)}
                onLocate={(anchor, manuscript) => {
                  const input = textareaRef.current;
                  if (!input || projectRef.current !== projectId || selectedRef.current !== selectedId ||
                    draftRef.current !== manuscript || input.value !== manuscript.replace(/\r\n?/g, "\n") ||
                    input.value.slice(anchor.start, anchor.end) !== anchor.text) {
                    onNotice("info", "正文已变化，未定位原文。");
                    return;
                  }
                  // Programmatic textarea selection does not reliably emit React onSelect
                  // until a user interaction. Reuse the verified offset to update the inspector now.
                  const paragraphIndex = input.value.slice(0, anchor.start).split("\n").slice(0, -1)
                    .filter(line => line.trim()).length;
                  setAnnotationPanel(current => current?.key === annotationKey ? { ...current,
                    capture: { manuscript: input.value, paragraphIndex, excerpt: anchor.text } } : current);
                  requestWritingFocus(anchor);
                }} />
            </div>}
          </aside>
        )}
        </div>
        </div>
      </WorkspaceSplit>

      {directoryAction?.projectId === projectId && (!archived || directoryAction.kind === "mergeHistory") && (
        <ManuscriptDirectoryActionDialog
          action={directoryAction}
          chapters={chapters}
          volumes={sortedVolumes}
          onClose={() => setDirectoryAction(null)}
          onChapterMoved={finishChapterMove}
          onChapterMerged={finishChapterMerge}
          onVolumeReordered={finishVolumeReorder}
        />
      )}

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

      <NovelDraftInboxDialog
        open={inboxOpen}
        projectId={projectId}
        archived={archived}
        onClose={() => setInboxOpen(false)}
        onNotice={onNotice}
        onPendingCountChange={setInboxCount}
        beforeApply={() => flushRef.current()}
        onApplied={async (chapterId) => {
          if (selectedRef.current === chapterId) {
            refreshSourceImport();
          } else {
            await selectChapter(chapterId);
          }
        }}
      />

      <NovelMobileCompanionDialog
        open={companionOpen}
        projectId={projectId}
        onClose={() => setCompanionOpen(false)}
        onNotice={onNotice}
        onOpenReviewIssue={onOpenReviewIssue}
        onOpenInbox={() => {
          setCompanionOpen(false);
          setInboxOpen(true);
        }}
      />

      <NovelMobileIntakeDialog
        open={intakeOpen}
        projectId={projectId}
        onClose={() => setIntakeOpen(false)}
        onNotice={onNotice}
        onChanged={refreshIntakeCount}
      />

      <NovelDailyGoalDialog
        open={!!goalForm && goalForm.projectId === projectId && !archived}
        initialTarget={goalForm?.target ?? null}
        initialRestDays={goalForm?.restDays ?? []}
        saving={goalSaving}
        error={goalSaveError}
        onClose={() => {
          if (!goalSaving) { ++goalFormId.current; setGoalForm(null); }
        }}
        onSave={async (target, restDays) => {
          if (archived || !goalForm || goalForm.projectId !== projectId || goalForm.id !== goalFormId.current || goalWriteId.current !== null) return;
          const { id, projectId: owner } = goalForm;
          const current = () => mountedRef.current && goalFormId.current === id && goalWriteId.current === id;
          goalWriteId.current = id;
          setGoalSaving(true); setGoalSaveError(null);
          try {
            const result = await novelDailyGoalSet(owner, target, restDays);
            if (!current()) return;
            if (result?.projectId !== owner) throw new Error("目标保存回执与当前项目不匹配，请重新读取。");
            ++dailyRequestSeqRef.current; setDailyGoalLoading(false);
            setDailyGoalState(result); setDailyGoalError(null); setGoalForm(null);
          } catch (error) {
            if (current()) setGoalSaveError(`保存每日目标失败：${errorMessage(error)}`);
          } finally {
            if (current()) { goalWriteId.current = null; setGoalSaving(false); }
          }
        }}
      />

      {conflict.confirmation}
    </div>
  );
}
