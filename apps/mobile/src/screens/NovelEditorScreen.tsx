// 小说章节全屏编辑器（本机草稿 v1）：标题 / 正文编辑，草稿只写本机 kv，不改电脑原稿、
// 不写业务表、不入 outbox、不进同步。退到后台若有未保存修改且内容合法则静默自动存本机草稿；
// 有未保存修改时返回必须二次确认。未来写回不在本轮（见方案 §7）。
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  AppState,
  BackHandler,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { BackButton } from "../components/BackButton";
import { BottomSheet } from "../components/BottomSheet";
import { ConfirmSheet } from "../components/ConfirmSheet";
import { NovelSettingSheet } from "../components/NovelSettingSheet";
import { NovelDraftReceiptHistory } from "../components/NovelDraftReceiptHistory";
import { useEditorDraftReceipt } from "../lib/useEditorDraftReceipt";
import { draftReceiptLabel, draftReceiptDetail, draftReceiptTone } from "../lib/novelDraftReceiptUi";
import { NovelDraftHistorySheet, draftHistoryProtectionMessage, type NovelDraftHistoryRestoreIntent } from "../components/NovelDraftHistorySheet";
import { VoiceDraftingSheet } from "../components/VoiceDraftingSheet";
import { ReadAloudBar, ReadAloudEntryGlyph } from "../components/ReadAloudBar";
import { AppIcon } from "../components/icons/AppIcon";
import { useToast } from "../feedback/ToastProvider";
import { createNote } from "../db/notes";
import {
  getChapterDraftHistory,
  getNovelDraftHistorySettings,
  markNovelDraftHistorySent,
  recordNovelDraftHistoryVersion,
  type DraftHistoryOriginProof,
} from "../db/novelDraftHistory";
import { shouldAutoSnapshot } from "../lib/novelDraftHistory";
import {
  createNovelCompanionScope,
  getNovel,
  getNovelChapter,
  getNovelCompanionSnapshot,
  getNovelDraftOutbox,
  getNovelEditDrafts,
  getNovelReaderSettings,
  getNovelSettingAck,
  listNovelChapters,
  saveNovelEditDraft,
  setNovelSettingAck,
  type NovelCompanionScope,
} from "../db/novels";
import { parseNovelCompanionSnapshot, type CompanionData } from "../lib/novelCompanion";
import { describeError, isAppError } from "../lib/errors";
import { DEFAULT_NOVEL_READER_SETTINGS, normalizeNovelReaderSettings, type NovelReaderSettings } from "../lib/novelReaderSettings";
import { novelEditorBodyHeight, novelReadingSurface, novelReadingTypography } from "../lib/novelReadingSurface";
import { novelProgressFailureLabel, novelProgressOutcomeLabel } from "../lib/novelProgressFeedback";
import { isLegacyConnection } from "../lib/sync/connectionState";
import { notifyLocalChange } from "../lib/sync/localChange";
import { loadNovelMirrorDestination, queueNovelDraftSync, removeNovelDraftSync } from "../db/sync";
import { connectionSignal, loadConnection, type PairedConnection } from "../db/syncConnection";
import { novelDraftDestination } from "../lib/sync/novelDraftDestination";
import { useWindowInsets } from "../lib/insets";
import { useKeyboardHeight } from "../lib/keyboard";
import {
  draftOutboxRecordMatchesDraft,
  getNovelDraftOutboxRecord,
  type NovelDraftOutboxRecord,
} from "../lib/novelDraftOutbox";
import { sameLegacyDraftOutboxRecord } from "../lib/legacyNovelDraftOutboxRaw";
import {
  countNovelDraftWords,
  DRAFT_CONTENT_MAX,
  DRAFT_TITLE_MAX,
  getNovelDraft,
  normalizeNovelDraftContent,
  splitNovelDraftParagraphs,
} from "../lib/novelEditDrafts";
import { formatNovelExportTime } from "../lib/novelExport";
import { consumePendingHandoffTarget, type PendingHandoffTarget } from "../lib/novelHandoffLaunch";
import { formatChapterLabel, formatParagraphLabel } from "../lib/novelHandoff";
import { paragraphIndexAtOffset, splitReadAloudParagraphs } from "../lib/readAloud";
import { useEditorReadAloud } from "../lib/useReadAloud";
import {
  calculateVoiceWordDelta,
  clampSelection,
  insertVoiceTranscript,
  type VoiceInsertMode,
  type VoiceTextSelection,
} from "../lib/voiceDrafting";
import {
  captureNovelProgressPermit,
  recordNovelDailyWordsDeltaDetailed,
  reportNovelProgress,
  type NovelProgressPermit,
} from "../db/novelProgress";
import type { Nav } from "../lib/nav";
import { useTheme } from "../theme/ThemeProvider";
import { novelCompanionPalette } from "../theme/novelCompanionPalette";
import { font, radius, space } from "../theme/tokens";

type EditorStatus = "pristine" | "dirty" | "saved" | "failed";

interface Snapshot {
  title: string;
  content: string;
}

/** Keep the exact observed prior record, including independent review IDs.
 * A same-timestamp change is not permission to replace another snapshot. */
function capturePreviousOutboxRecord(record: NovelDraftOutboxRecord | null): NovelDraftOutboxRecord | null {
  return record ? { ...record, reviewIssueIds: [...record.reviewIssueIds] } : null;
}

const STATUS_META: Record<EditorStatus, { text: string; tone: "muted" | "warn" | "ok" | "danger" }> = {
  pristine: { text: "未修改", tone: "muted" },
  dirty: { text: "未保存", tone: "warn" },
  saved: { text: "已存本机", tone: "ok" },
  failed: { text: "保存失败", tone: "danger" },
};

function collapseTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** A retention proof may only derive from the original editor permit and the
 * exact saved basis. It is never reacquired from a newly paired computer. */
function historyOriginProof(
  permit: NovelProgressPermit | null | undefined,
  baseContent: string | undefined,
  baseUpdatedAt: number,
  draftSavedAt?: number,
): DraftHistoryOriginProof | undefined {
  if (!permit || permit.signal.aborted || baseContent === undefined ||
      !Number.isSafeInteger(baseUpdatedAt) || baseUpdatedAt <= 0) return undefined;
  return { permit, baseContent, baseUpdatedAt, ...(draftSavedAt ? { draftSavedAt } : {}) };
}

export function NovelEditorScreen({
  projectId,
  chapterId,
  nav,
  onBack,
  onDataChanged,
  reviewIssueId,
  reviewIssueTitle,
  reviewEvidence,
  reviewSuggestion,
}: {
  projectId: string;
  chapterId: string;
  nav: Nav;
  onBack?: () => void;
  onDataChanged?: () => void;
  /** 从审校意见进入时携带的上下文（手机端只读，不在编辑器内关闭意见） */
  reviewIssueId?: string;
  reviewIssueTitle?: string;
  reviewEvidence?: string;
  reviewSuggestion?: string;
}) {
  const { tokens, scheme } = useTheme();
  const outboxTokens = novelCompanionPalette(scheme, tokens);
  const insets = useWindowInsets();
  const keyboardHeight = useKeyboardHeight();
  const { showToast } = useToast();

  const [bookName, setBookName] = useState("");
  const [chapterNo, setChapterNo] = useState(1);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [readerSettings, setReaderSettings] = useState<NovelReaderSettings>(DEFAULT_NOVEL_READER_SETTINGS);
  const [bodyHeight, setBodyHeight] = useState(240);
  const editorLayoutOwner = useRef({ projectId, chapterId });
  editorLayoutOwner.current = { projectId, chapterId };
  const editorTypography = useMemo(() => novelReadingTypography(readerSettings), [readerSettings]);
  useEffect(() => {
    let alive = true;
    // 排版设置只读；失败时保留默认设置，不阻塞稿件载入或保存。
    void Promise.resolve().then(() => getNovelReaderSettings()).then((value) => {
      if (alive) setReaderSettings(normalizeNovelReaderSettings(value));
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  useEffect(() => { setBodyHeight(240); }, [projectId, chapterId]);
  const [status, setStatus] = useState<EditorStatus>("pristine");
  const [titleError, setTitleError] = useState<string | null>(null);
  const [contentError, setContentError] = useState<string | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pendingWrites, setPendingWrites] = useState(0);
  // 草稿回传电脑端待接收（v2.0）：本机待接收快照、发送确认 / 状态 / 撤回面板
  const [outboxRecord, setOutboxRecord] = useState<NovelDraftOutboxRecord | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const withdrawIntentRef = useRef<{
    projectId: string; chapterId: string; signal: AbortSignal; generation: number;
    record: NovelDraftOutboxRecord;
  } | null>(null);
  const withdrawBusyRef = useRef(false);
  const [paired, setPaired] = useState(false);
  const [editProgressFeedback, setEditProgressFeedback] = useState<{
    permit: NovelProgressPermit | null; label: string; warning: boolean;
  } | null>(null);
  const editProgressRequest = useRef(0);
  const editProgressWarningRef = useRef<string | null>(null);
  const dailyWordsWarningRef = useRef<string | null>(null);
  const editorLoadSignalRef = useRef<AbortSignal | null>(null);
  const receiptLoadedOwner = useRef<{ projectId: string; chapterId: string; signal: AbortSignal } | null>(null);
  const pairedRef = useRef(false);
  pairedRef.current = paired;
  // Open-editor authorization does not move to a new pairing by itself.
  const editorConnectionRef = useRef<{ signal: AbortSignal; connection: PairedConnection } | null>(null);
  const autoGrantedRef = useRef(false);
  const progressPermitRef = useRef<NovelProgressPermit | null>(null);
  const loadGenerationRef = useRef(0);
  const freshSourceRef = useRef(false);
  const editorRouteRef = useRef({ projectId, chapterId });
  editorRouteRef.current = { projectId, chapterId };
  const sendRequestRef = useRef<object | null>(null);
  const confirmRef = useRef<{
    projectId: string; chapterId: string; generation: number;
    signal: AbortSignal; connection: PairedConnection; title: string; content: string;
    savedAt: number; previousSentAt: number | null; previousRecord: NovelDraftOutboxRecord | null;
    historySource?: DraftHistoryOriginProof;
  } | null>(null);
  const [sendTargetLabel, setSendTargetLabel] = useState("");

  // 设定速查（E）与审校上下文（G）
  const [companionRead, setCompanionRead] = useState<{
    projectId: string;
    signal: AbortSignal;
    data: CompanionData;
    scope: NovelCompanionScope | null;
    ack: number | null;
  } | null>(null);
  const visibleCompanion = companionRead?.projectId === projectId && !companionRead.signal.aborted
    ? companionRead : null;
  const companion = visibleCompanion?.data ?? null;
  const settingAck = visibleCompanion?.ack ?? null;
  const companionScope = visibleCompanion?.scope ?? null;
  const companionScopeRef = useRef<NovelCompanionScope | null>(null);
  companionScopeRef.current = companionScope;
  const [settingOpen, setSettingOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyProtectionRef = useRef<number | null>(null);
  const [reviewExpanded, setReviewExpanded] = useState(false);
  const [cursor, setCursor] = useState<{ start: number; end: number } | undefined>(undefined);

  // J 口述续写：打开面板时锁定选区；替换撤销仅保留一级。
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [voiceSelection, setVoiceSelection] = useState<VoiceTextSelection>({ start: 0, end: 0 });
  const [voiceUndo, setVoiceUndo] = useState<{ content: string; replacement: string; selection: VoiceTextSelection; generation:number } | null>(null);
  const voiceIntentRef = useRef<{generation:number;signal:AbortSignal;content:string;selection:VoiceTextSelection}|null>(null);

  // I 电脑接力：消费一次性 pending target 后展示可收起的定位条。
  const [handoffTarget, setHandoffTarget] = useState<PendingHandoffTarget | null>(null);
  const [handoffDismissed, setHandoffDismissed] = useState(false);
  const [locatedParagraph, setLocatedParagraph] = useState<number | null>(null);

  const cursorRef = useRef<VoiceTextSelection | undefined>(undefined);
  // Update synchronously at every input/restoration; timer callbacks must never
  // save a previous render's content.
  const liveSnapshotRef = useRef<Snapshot>({ title: "", content: "" });
  const editProgressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEditProgressAtRef = useRef(0);
  const editProgressInitializedRef = useRef(false);
  const voiceAutosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const readAloud = useEditorReadAloud(content);

  // 已落盘的草稿快照（进入时已有的草稿或最近一次保存）；null 表示当前对照的是电脑原稿。
  const savedRef = useRef<Snapshot | null>(null);
  const savedAtRef = useRef(0);
  const outboxRecordRef = useRef<NovelDraftOutboxRecord | null>(null);
  // Update this acknowledgement ref only when a load or write actually succeeds.
  // A render may still carry state from before the serialized write completed.
  // 标题、正文用于当前镜像显示/对照；更新时间保留已保存草稿的编辑基线。
  const baseRef = useRef<Snapshot & { updatedAt: number }>({ title: "", content: "", updatedAt: 0 });
  // 旧稿缺失基线与明确的空基线都不能从当前镜像补写。
  const baseContentRef = useRef<string | undefined>(undefined);
  // 本次保存 / 发送关联的审校意见：进入时携带的 issue + 已入队记录里的历史关联（去重）。
  const activeReviewIssueIds = useMemo(() => {
    const ids = new Set<string>();
    const grant = novelDraftDestination(editorConnectionRef.current?.connection);
    if (grant && outboxRecord?.destination === grant && !outboxRecord.held) {
      for (const id of outboxRecord.reviewIssueIds) if (id) ids.add(id);
    }
    if (reviewIssueId) ids.add(reviewIssueId);
    return [...ids];
  }, [outboxRecord, reviewIssueId]);
  const reviewIssueIdsRef = useRef<string[]>([]);
  reviewIssueIdsRef.current = activeReviewIssueIds;
  const titleInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const dirtyRef = useRef(false);
  const autoSavedRef = useRef(false);
  const mountedRef = useRef(true);
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingWritesRef = useRef(0);
  const enqueueEditorWrite = useCallback(<T,>(write: () => Promise<T>): Promise<T> => {
    pendingWritesRef.current += 1;
    if (mountedRef.current) setPendingWrites(pendingWritesRef.current);
    const result = writeQueueRef.current.then(write).finally(() => {
      pendingWritesRef.current -= 1;
      if (mountedRef.current) setPendingWrites(pendingWritesRef.current);
    });
    writeQueueRef.current = result.then(() => undefined, () => undefined);
    return result;
  }, []);
  const replaceDisplayedSnapshot = useCallback((snapshot: Snapshot) => {
    if (liveSnapshotRef.current.content !== snapshot.content) setVoiceUndo(null);
    liveSnapshotRef.current = snapshot;
    setTitle(snapshot.title);
    setContent(snapshot.content);
  }, []);

  const exit = useCallback(() => {
    Keyboard.dismiss();
    if (onBack) onBack();
    else nav.back();
  }, [nav, onBack]);

  // 载入原稿与已有草稿。
  useEffect(() => {
    mountedRef.current = true;
    const generation = ++loadGenerationRef.current;
    const isCurrent = () => mountedRef.current && loadGenerationRef.current === generation;
    const loadedSignal = connectionSignal();
    editorLoadSignalRef.current = loadedSignal;
    receiptLoadedOwner.current = null;
    ++editProgressRequest.current;
    setEditProgressFeedback(null);
    editProgressWarningRef.current = null;
    dailyWordsWarningRef.current = null;
    companionScopeRef.current = null;
    setCompanionRead(null);
    const invalidateCompanion = () => {
      if (!isCurrent()) return;
      companionScopeRef.current = null;
      setCompanionRead(previous => previous?.signal === loadedSignal ? null : previous);
      ++editProgressRequest.current;
      setEditProgressFeedback(null);
      editProgressWarningRef.current = null;
    };
    loadedSignal.addEventListener("abort", invalidateCompanion, { once: true });
    setLoading(true);
    setMissing(false);
    setSaving(false);
    voiceIntentRef.current = null;
    setVoiceOpen(false);
    setVoiceUndo(null);
    setCursor(undefined);
    cursorRef.current = undefined;
    editProgressInitializedRef.current = false;
    lastEditProgressAtRef.current = 0;
    if (editProgressTimerRef.current) clearTimeout(editProgressTimerRef.current);
    if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
    progressPermitRef.current = null;
    historyProtectionRef.current = null;
    editorConnectionRef.current = null;
    autoGrantedRef.current = false;
    freshSourceRef.current = false;
    confirmRef.current = null;
    sendRequestRef.current = null;
    setSendOpen(false);
    setSending(false);
    withdrawIntentRef.current = null;
    setWithdrawOpen(false);
    setStatusOpen(false);
    void (async () => {
      try {
        const [project, chapter, drafts, chapters, outbox, connection, snapshotRow, mirrorDestination, progressPermit] =
          await Promise.all([
            getNovel(projectId, loadedSignal),
            getNovelChapter(chapterId, { projectId, signal: loadedSignal }),
            getNovelEditDrafts(),
            listNovelChapters(projectId, loadedSignal),
            getNovelDraftOutbox(),
            loadConnection().catch(() => undefined),
            getNovelCompanionSnapshot(projectId).catch(() => null),
            loadNovelMirrorDestination().catch(() => null),
            captureNovelProgressPermit(loadedSignal).catch(() => null),
          ]);
        if (!isCurrent()) return;
        if (loadedSignal.aborted || connectionSignal() !== loadedSignal) {
          setMissing(true);
          return;
        }
        const destination = novelDraftDestination(connection);
        const verifiedConnection = !loadedSignal.aborted && connection && destination && !isLegacyConnection(connection);
        setPaired(Boolean(verifiedConnection));
        if (verifiedConnection) editorConnectionRef.current = { signal: loadedSignal, connection };
        // 不阻塞正文载入：来源范围只从本轮实际读取的快照、连接和镜像创建。
        const scope = createNovelCompanionScope(projectId, snapshotRow, connection, mirrorDestination, loadedSignal);
        const localData = !scope && connection === null && snapshotRow?.projectId === projectId
          ? parseNovelCompanionSnapshot(snapshotRow.payload) : null;
        const data = scope?.data ?? (localData?.projectId === projectId ? localData : null);
        if (data && !loadedSignal.aborted) {
          void (async () => {
            const ack = scope ? await getNovelSettingAck(projectId, scope).catch(() => null) : null;
            if (!isCurrent() || loadedSignal.aborted || connectionSignal() !== loadedSignal) return;
            companionScopeRef.current = scope;
            setCompanionRead({ projectId, signal: loadedSignal, data, scope, ack });
          })();
        }
        if (!project || !chapter || chapter.projectId !== projectId) {
          setMissing(true);
          setLoading(false);
          return;
        }
        setBookName(project.name);
        const ordinal = chapters.findIndex((item) => item.id === chapterId);
        setChapterNo(ordinal >= 0 ? ordinal + 1 : 1);
        const prior = getNovelDraftOutboxRecord(outbox, projectId, chapterId);
        receiptLoadedOwner.current = { projectId, chapterId, signal: loadedSignal };
        outboxRecordRef.current = prior;
        setOutboxRecord(prior);

        const existing = getNovelDraft(drafts, projectId, chapterId);
        // Trusted mirror is cleared on switch before re-pull. Existing local
        // drafts without the exact authorized snapshot cannot inherit consent.
        freshSourceRef.current = Boolean(verifiedConnection && !existing && destination === mirrorDestination);
        autoGrantedRef.current = freshSourceRef.current ||
          Boolean(verifiedConnection && destination && prior?.destination === destination && !prior.held &&
            draftOutboxRecordMatchesDraft(prior, existing));
        // Only the editor's original verified source authorizes progress. An
        // explicit later draft submission does not automatically grant this scope.
        if (autoGrantedRef.current && verifiedConnection && progressPermit &&
            progressPermit.signal === loadedSignal && !loadedSignal.aborted &&
            novelDraftDestination(progressPermit.connection) === destination &&
            destination === mirrorDestination) {
          progressPermitRef.current = progressPermit;
        }
        baseRef.current = { title: chapter.title, content: chapter.content,
          updatedAt: existing ? existing.baseUpdatedAt : chapter.updatedAt };
        baseContentRef.current = existing ? existing.baseContent : chapter.content;
        const initialTitle = existing?.title || chapter.title;
        const initialContent = existing?.content ?? chapter.content ?? "";
        replaceDisplayedSnapshot({ title: initialTitle, content: initialContent });
        dirtyRef.current = false;
        if (existing) {
          savedRef.current = { title: existing.title, content: existing.content };
          savedAtRef.current = existing.savedAt;
          setStatus("saved");
        } else {
          savedRef.current = null;
          savedAtRef.current = 0;
          setStatus("pristine");
        }

        // I：一次性消费书架接力目标。匹配章节才定位；消费后立即清除，重复进入不重复高亮。
        const handoff = consumePendingHandoffTarget(projectId, chapterId, loadedSignal, "edit");
        if (handoff) {
          const paragraphs = splitReadAloudParagraphs(initialContent);
          const safeParagraph = Math.max(
            0,
            Math.min(handoff.paragraphIndex, Math.max(0, paragraphs.length - 1)),
          );
          const located = paragraphs[safeParagraph];
          // 提示条保留电脑/本机的原始段号；定位高亮按当前正文可用段安全收敛。
          setHandoffTarget(handoff);
          setHandoffDismissed(false);
          setLocatedParagraph(safeParagraph);
          if (located) {
            // TextInput 无法做段内背景高亮；用原生选区覆盖整段，并在上方提示条给出段号/摘要。
            const selection = { start: located.start, end: located.end };
            setCursor(selection);
            cursorRef.current = selection;
          }
        } else {
          setHandoffTarget(null);
          setHandoffDismissed(false);
          setLocatedParagraph(null);
        }
        editProgressInitializedRef.current = false;
      } catch (loadError) {
        if (isCurrent()) {
          setMissing(true);
          showToast(`读取章节失败：${describeError(loadError)}`, "danger");
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    })();
    return () => {
      mountedRef.current = false;
      ++loadGenerationRef.current;
      loadedSignal.removeEventListener("abort", invalidateCompanion);
      if (editorLoadSignalRef.current === loadedSignal) editorLoadSignalRef.current = null;
      ++editProgressRequest.current;
      companionScopeRef.current = null;
      progressPermitRef.current = null;
      if (editProgressTimerRef.current) clearTimeout(editProgressTimerRef.current);
      if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
    };
  }, [projectId, chapterId, replaceDisplayedSnapshot, showToast]);

  const syncDirty = useCallback((nextTitle: string, nextContent: string) => {
    const snapshot = savedRef.current ?? baseRef.current;
    const dirty =
      collapseTitle(nextTitle) !== collapseTitle(snapshot.title) ||
      normalizeNovelDraftContent(nextContent) !== normalizeNovelDraftContent(snapshot.content);
    dirtyRef.current = dirty;
    return dirty;
  }, []);

  const applyTitle = useCallback(
    (value: string) => {
      liveSnapshotRef.current = { ...liveSnapshotRef.current, title: value };
      setTitle(value);
      setTitleError(null);
      const dirty = syncDirty(value, liveSnapshotRef.current.content);
      setStatus((prev) => (dirty ? (prev === "failed" ? "failed" : "dirty") : savedRef.current ? "saved" : "pristine"));
    },
    [syncDirty],
  );

  const applyContent = useCallback(
    (value: string) => {
      // Undo belongs to exactly one replacement; any following body mutation
      // (typing, mention insertion, history restore) must preserve its text.
      if (liveSnapshotRef.current.content !== value) setVoiceUndo(null);
      liveSnapshotRef.current = { ...liveSnapshotRef.current, content: value };
      setContent(value);
      setContentError(null);
      const dirty = syncDirty(liveSnapshotRef.current.title, value);
      setStatus((prev) => (dirty ? (prev === "failed" ? "failed" : "dirty") : savedRef.current ? "saved" : "pristine"));
    },
    [syncDirty],
  );

  // 用户手动改正文时：关闭上一次口述替换的一级撤销，并让听稿按修改后的当前段重读。
  const handleBodyChange = useCallback(
    (value: string) => {
      readAloud.pauseForEdit();
      applyContent(value);
    },
    [applyContent, readAloud],
  );

  // 设定速查「提及到正文」：优先插入当前选区/光标，无光标时追加到文末；插入后草稿内容保留。
  const handleMention = useCallback(
    (name: string) => {
      const insert = name.trim();
      if (!insert) return;
      const current = liveSnapshotRef.current.content;
      const { start, end } = clampSelection(cursorRef.current ?? { start: current.length, end: current.length }, current.length);
      const next = `${current.slice(0, start)}${insert}${current.slice(end)}`;
      applyContent(next);
      const position = start + insert.length;
      setCursor({ start: position, end: position });
      cursorRef.current = { start: position, end: position };
      showToast(`已把「${insert}」插入正文`);
    },
    [applyContent, showToast],
  );

  const scheduleEditProgress = useCallback(
    (paragraphIndex: number) => {
      if (!projectId || !chapterId || !editProgressInitializedRef.current) return;
      const now = Date.now();
      const wait = Math.max(0, 800 - (now - lastEditProgressAtRef.current));
      const generation = loadGenerationRef.current;
      const request = ++editProgressRequest.current;
      const loadedSignal = editorLoadSignalRef.current;
      const permit = autoGrantedRef.current ? progressPermitRef.current : null;
      const chapterTitle = liveSnapshotRef.current.title || baseRef.current.title || "";
      // A changed position is not the one whose queue result was reported before.
      setEditProgressFeedback(null);
      if (editProgressTimerRef.current) clearTimeout(editProgressTimerRef.current);
      editProgressTimerRef.current = setTimeout(() => {
        if (!mountedRef.current || loadGenerationRef.current !== generation) return;
        lastEditProgressAtRef.current = Date.now();
        const requestPermit = autoGrantedRef.current && progressPermitRef.current === permit ? permit : null;
        const isLatest = () => mountedRef.current && loadGenerationRef.current === generation &&
          editProgressRequest.current === request && editorLoadSignalRef.current === loadedSignal &&
          !loadedSignal?.aborted && !requestPermit?.signal.aborted &&
          requestPermit === (autoGrantedRef.current ? progressPermitRef.current : null);
        void reportNovelProgress(projectId, {
          chapterId,
          chapterTitle,
          paragraphIndex,
          mode: "edit",
          percent: 0,
        }, requestPermit ?? undefined).then(outcome => {
          if (!isLatest()) return;
          editProgressWarningRef.current = null;
          setEditProgressFeedback({ permit: requestPermit, label: novelProgressOutcomeLabel(outcome, "edit"), warning: false });
        }).catch(error => {
          if (!isLatest()) return;
          const label = novelProgressFailureLabel(error);
          setEditProgressFeedback({ permit: requestPermit, label, warning: true });
          // One hint for a consecutive failure streak, never a repeated save or delta.
          if (editProgressWarningRef.current !== label) {
            editProgressWarningRef.current = label;
            showToast(label, "warn", "top");
          }
        });
      }, wait);
    },
    [chapterId, projectId, showToast],
  );

  // I：编辑时段落或光标位置变化节流上报；编辑态 percent 固定 0，不伪造阅读百分比。
  useEffect(() => {
    if (loading || missing) return;
    if (!editProgressInitializedRef.current) {
      editProgressInitializedRef.current = true;
      return;
    }
    const offset = cursor?.start ?? content.length;
    const paragraphIndex = paragraphIndexAtOffset(content, offset);
    if (paragraphIndex >= 0) scheduleEditProgress(paragraphIndex);
  }, [content, cursor?.start, cursor?.end, loading, missing, scheduleEditProgress]);

  useEffect(() => {
    return () => {
      if (editProgressTimerRef.current) clearTimeout(editProgressTimerRef.current);
      if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
    };
  }, []);

  const handleConfirmSettingAck = useCallback(async (generatedAt: number) => {
    const scope = companionScope;
    if (!scope || scope.signal.aborted || companionScopeRef.current !== scope || generatedAt !== scope.data.generatedAt) {
      showToast("快照来源未核实或已变化，请同步后重新确认", "warn");
      return;
    }
    try {
      await setNovelSettingAck(projectId, generatedAt, scope);
      if (companionScopeRef.current === scope && !scope.signal.aborted) {
        setCompanionRead(previous => previous?.scope === scope ? { ...previous, ack: generatedAt } : previous);
      }
    } catch {
      if (companionScopeRef.current === scope && !scope.signal.aborted) {
        showToast("确认状态保存失败，下次打开仍会提示更新", "danger");
      }
    }
  }, [companionScope, projectId, showToast]);

  /** 本机草稿历史自动留痕：按保留设置频率（默认每 3 分钟，0=关闭）在保存后补一条 auto 版本；失败不影响草稿保存。 */
  const maybeAutoHistorySnapshot = useCallback(
    async (nextTitle: string, nextContent: string, at: number, source?: DraftHistoryOriginProof) => {
      const generation = loadGenerationRef.current;
      const isCurrent = () => mountedRef.current && loadGenerationRef.current === generation;
      try {
        const settings = await getNovelDraftHistorySettings();
        if (settings.autoIntervalMin <= 0) return;
        const versions = await getChapterDraftHistory(projectId, chapterId);
        const lastSavedAt = versions[0]?.savedAt ?? 0;
        if (!shouldAutoSnapshot(lastSavedAt, at, settings.autoIntervalMin)) return;
        const result = await recordNovelDraftHistoryVersion({
          projectId,
          chapterId,
          title: nextTitle,
          content: nextContent,
          trigger: "auto",
          savedAt: at,
          source,
        });
        if (!isCurrent()) return;
        if (!result.added && result.reason === "protected_history") {
          const cap = result.settings.maxVersions;
          if (historyProtectionRef.current !== cap) {
            historyProtectionRef.current = cap;
            showToast(`草稿已存本机；${draftHistoryProtectionMessage(cap)}`, "warn", "top");
          }
        } else if (result.added || result.reason === "duplicate") {
          historyProtectionRef.current = null;
        }
      } catch {
        // 留痕写盘失败不拖垮保存主流程。
      }
    },
    [chapterId, projectId, showToast],
  );

  /** K：本机保存成功后，只累计相对上一保存快照的正净增；删除/持平不写、不倒扣。 */
  const recordWordsDeltaAfterLocalSave = useCallback(
    async (previousContent: string, nextContent: string, savedAt: number, permit?: NovelProgressPermit) => {
      const delta = calculateVoiceWordDelta(previousContent, nextContent);
      if (delta <= 0) return;
      const generation = loadGenerationRef.current;
      const isCurrent = () => mountedRef.current && loadGenerationRef.current === generation;
      const warnOnce = (message: string) => {
        if (!isCurrent() || dailyWordsWarningRef.current === message) return;
        dailyWordsWarningRef.current = message;
        showToast(message, "warn", "top");
      };
      try {
        const result = await recordNovelDailyWordsDeltaDetailed(projectId, delta, savedAt, permit ? { permit, chapterId } : undefined);
        if (result.scope === "failed" && !permit?.signal.aborted) {
          warnOnce("本机新增字数已记录；电脑接力统计未确认，请核对今日目标。");
        } else if (isCurrent()) {
          dailyWordsWarningRef.current = null;
        }
      } catch (error) {
        // The draft has already been durably saved. An uncertain non-idempotent
        // positive delta must never be replayed merely by saving the same text.
        warnOnce(isAppError(error) && error.code === "stale_day"
          ? "草稿已存本机；本次字数属于较早日期，今日统计已保留。"
          : "草稿已存本机；今日新增字数记录未确认，本次可能少计，请核对今日目标。");
      }
    },
    [chapterId, projectId, showToast],
  );

  /** 校验当前输入；非法就地报错并聚焦标题，返回 false。 */
  const validate = useCallback((snapshot: Snapshot): boolean => {
    const trimmed = collapseTitle(snapshot.title);
    if (!trimmed) {
      setTitleError("请填写章节标题");
      titleInputRef.current?.focus();
      return false;
    }
    if (trimmed.length > DRAFT_TITLE_MAX) {
      setTitleError("标题不能超过 80 个字");
      titleInputRef.current?.focus();
      return false;
    }
    if (normalizeNovelDraftContent(snapshot.content).length > DRAFT_CONTENT_MAX) {
      setContentError("正文过长，暂未保存");
      return false;
    }
    setTitleError(null);
    setContentError(null);
    return true;
  }, []);

  /** 落盘本机草稿；成功更新快照与状态，失败保持未保存态并返回 false。 */
  const persist = useCallback(
    async (silent: boolean): Promise<boolean> => {
      const snapshot = liveSnapshotRef.current;
      if (!validate(snapshot)) return false;
      const cleanedTitle = collapseTitle(snapshot.title);
      const cleanedContent = normalizeNovelDraftContent(snapshot.content);
      const requestedAt = Date.now();
      const generation = loadGenerationRef.current;
      const sourceSignal = editorLoadSignalRef.current;
      const permit = autoGrantedRef.current ? progressPermitRef.current ?? undefined : undefined;
      const capturedTarget = autoGrantedRef.current ? editorConnectionRef.current : null;
      const originalUpdatedAt = baseRef.current.updatedAt;
      const originalContent = baseContentRef.current;
      const reviewIssueIds = reviewIssueIdsRef.current;
      const isCurrent = () => mountedRef.current && loadGenerationRef.current === generation;
      return enqueueEditorWrite(async () => {
        if (!isCurrent()) return false;
        const previousSavedContent = savedRef.current?.content ?? baseRef.current.content;
        const savedAt = Math.max(requestedAt, savedAtRef.current + 1);
        try {
          if (!sourceSignal || sourceSignal.aborted) throw new Error("草稿来源已变化，请重新核对；原有数据已保留");
          // The serialized editor queue may have just completed another
          // save of this same draft. Compare the actual acknowledged baseline,
          // never re-read and adopt a competing writer's current slot.
          const expectedDraft = savedRef.current ? {
            ...savedRef.current, savedAt: savedAtRef.current,
            baseUpdatedAt: originalUpdatedAt, baseContent: originalContent,
          } : null;
          await saveNovelEditDraft(projectId, chapterId, {
            title: cleanedTitle,
            content: cleanedContent,
            savedAt,
            baseUpdatedAt: originalUpdatedAt,
            baseContent: originalContent,
          }, { projectId, chapterId, signal: sourceSignal, expectedDraft });
          if (!isCurrent()) return false;

          // A successful write certifies only the exact snapshot it wrote, not
          // text typed while it was waiting. Update the persisted baseline now.
          savedRef.current = { title: cleanedTitle, content: cleanedContent };
          savedAtRef.current = savedAt;
          setStatus(syncDirty(liveSnapshotRef.current.title, liveSnapshotRef.current.content) ? "dirty" : "saved");
          // K：按串行实际已保存快照累计净增，冻结请求时的许可。
          await recordWordsDeltaAfterLocalSave(previousSavedContent, cleanedContent, savedAt, permit);
          if (!isCurrent()) return false;
          onDataChanged?.();
          await maybeAutoHistorySnapshot(cleanedTitle, cleanedContent, savedAt,
            historyOriginProof(permit, originalContent, originalUpdatedAt, savedAt));
          if (!isCurrent()) return false;
          // Read the last acknowledged receipt in the serialized editor queue,
          // not a stale render or a newly fetched competing writer's value.
          const pending = capturePreviousOutboxRecord(outboxRecordRef.current);
          if (
            !silent &&
            !pairedRef.current &&
            pending &&
            !draftOutboxRecordMatchesDraft(pending, {
              title: cleanedTitle,
              content: cleanedContent,
              savedAt,
            })
          ) {
            showToast("本机草稿已更新，待接收队列仍是上次提交的版本", "warn", "top");
          }
          // Unknown/legacy drafts remain local until an explicit destination is confirmed.
          // New edits in a freshly scoped mirror and already-authorized snapshots
          // retain the existing auto-submit workflow (including offline queueing).
          const target = capturedTarget;
          const route = target && novelDraftDestination(target.connection);
          const baseUpdatedAt = originalUpdatedAt > 0 ? originalUpdatedAt : null;
          const sameSnapshot = Boolean(pending && !pending.held && pending.destination === route &&
            pending.title === cleanedTitle && pending.content === cleanedContent);
          if (autoGrantedRef.current && target && editorConnectionRef.current === target && !target.signal.aborted && !sameSnapshot) {
            try {
              const record = await queueNovelDraftSync({
                projectId, chapterId, title: cleanedTitle, content: cleanedContent,
                draftSavedAt: savedAt, baseUpdatedAt, sentAt: savedAt,
                baseContent: originalContent,
                reviewIssueIds: freshSourceRef.current
                  ? reviewIssueIds : pending?.reviewIssueIds ?? [],
              }, {
                ...target, mode: "auto", freshSource: freshSourceRef.current,
                previousSentAt: pending?.sentAt ?? null, previousRecord: pending,
              });
              if (isCurrent()) {
                freshSourceRef.current = false;
                outboxRecordRef.current = record;
                setOutboxRecord(record);
              }
              notifyLocalChange();
            } catch {
              // Local draft was already saved. No false "sent" status.
              if (!silent) showToast("草稿已存本机，发送未提交，请核对电脑后重试", "warn", "top");
            }
          }
          return isCurrent() && !dirtyRef.current;
        } catch (saveError) {
          if (isCurrent()) {
            const dirty = syncDirty(liveSnapshotRef.current.title, liveSnapshotRef.current.content);
            setStatus(dirty ? "failed" : savedRef.current ? "saved" : "pristine");
            if (!silent) showToast(`保存失败：${describeError(saveError)}`, "danger");
          }
          return false;
        }
      });
    },
    [chapterId, enqueueEditorWrite, maybeAutoHistorySnapshot, onDataChanged, projectId,
      recordWordsDeltaAfterLocalSave, showToast, syncDirty, validate],
  );

  const handleSave = useCallback(async () => {
    if (saving) return;
    if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
    const generation = loadGenerationRef.current;
    setSaving(true);
    await persist(false);
    if (mountedRef.current && loadGenerationRef.current === generation) setSaving(false);
  }, [persist, saving]);

  const scheduleVoiceAutoSave = useCallback(() => {
    if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
    const generation = loadGenerationRef.current;
    voiceAutosaveTimerRef.current = setTimeout(() => {
      if (mountedRef.current && loadGenerationRef.current === generation &&
          (dirtyRef.current || pendingWritesRef.current > 0)) void persist(true);
    }, 1200);
  }, [persist]);

  const handleOpenVoiceDrafting = useCallback(() => {
    const signal = editorLoadSignalRef.current;
    if (!signal || signal.aborted) {
      showToast("当前编辑来源已变化，请重新打开章节后口述", "warn");
      return;
    }
    const body = liveSnapshotRef.current.content;
    const fallback = { start: body.length, end: body.length };
    const selection = clampSelection(cursorRef.current ?? cursor ?? fallback, body.length);
    voiceIntentRef.current = {generation:loadGenerationRef.current,signal,content:body,selection};
    setVoiceSelection(selection);
    setVoiceOpen(true);
    Keyboard.dismiss();
  }, [cursor, showToast]);

  const handleVoiceInsert = useCallback(
    (
      text: string,
      mode: VoiceInsertMode,
      selection: VoiceTextSelection,
      meta?: { onDevice?: boolean },
    ) => {
      const intent = voiceIntentRef.current;
      if (!intent || !mountedRef.current || intent.generation!==loadGenerationRef.current ||
          intent.signal.aborted || editorLoadSignalRef.current!==intent.signal) {
        showToast("口述来源已变化，未修改正文", "warn");
        return;
      }
      const previousContent = liveSnapshotRef.current.content;
      if (mode!=="end" && (previousContent!==intent.content ||
          selection.start!==intent.selection.start || selection.end!==intent.selection.end)) {
        showToast("正文或选区已变化，可改为插入到文末，原文未修改", "warn");
        return;
      }
      const result = insertVoiceTranscript(previousContent, text, intent.selection, mode);
      if (!result.insertedText) return;

      if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
      applyContent(result.content);
      setCursor(result.selection);
      cursorRef.current = result.selection;
      if (mode === "replace") {
        setVoiceUndo({ content: previousContent, replacement:result.content, selection:intent.selection,generation:intent.generation });
      } else {
        setVoiceUndo(null);
      }
      voiceIntentRef.current=null;
      setVoiceOpen(false);
      showToast(meta?.onDevice ? "已插入口述内容，将自动保存本机草稿" : "已插入口述内容");
      scheduleVoiceAutoSave();
    },
    [applyContent, scheduleVoiceAutoSave, showToast],
  );

  const handleUndoVoiceReplace = useCallback(() => {
    if (!voiceUndo) return;
    if (voiceUndo.generation!==loadGenerationRef.current || voiceUndo.replacement!==liveSnapshotRef.current.content) {
      setVoiceUndo(null);
      showToast("正文已继续编辑，不能覆盖后续改动", "warn");
      return;
    }
    applyContent(voiceUndo.content);
    setCursor(voiceUndo.selection);
    cursorRef.current = voiceUndo.selection;
    setVoiceUndo(null);
    showToast("已撤销替换");
    scheduleVoiceAutoSave();
  }, [applyContent, scheduleVoiceAutoSave, showToast, voiceUndo]);

  const handleOpenReadAloud = useCallback(async () => {
    if (readAloud.total === 0) {
      showToast("本章暂无正文可朗读", "info");
      return;
    }
    const offset = cursorRef.current?.start ?? content.length;
    await readAloud.startAtOffset(offset);
  }, [content.length, readAloud, showToast]);

  // 退到后台 / 非活跃：有未保存修改且内容合法就静默写本机草稿；无效或写盘失败保持未保存态。
  useEffect(() => {
    const onChange = (nextState: string) => {
      if (nextState === "active") {
        if (autoSavedRef.current) {
          autoSavedRef.current = false;
          if (!dirtyRef.current) showToast("已自动保存本机草稿");
        }
        return;
      }
      // Returning to the previous baseline looks clean until an older in-flight
      // save commits. Queue the current intent behind it before leaving foreground.
      if (!dirtyRef.current && pendingWritesRef.current === 0) return;
      void (async () => {
        const ok = await persist(true);
        if (ok) autoSavedRef.current = true;
      })();
    };
    const sub = AppState.addEventListener("change", onChange);
    return () => sub.remove();
  }, [persist, showToast]);

  const requestExit = useCallback(() => {
    if (!dirtyRef.current && pendingWritesRef.current === 0) {
      exit();
      return;
    }
    setLeaveOpen(true);
  }, [exit]);

  // 硬件 / 手势返回与顶栏返回共用同一道离开守卫；本屏监听晚于 Shell 注册，先被调用。
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      requestExit();
      return true;
    });
    return () => sub.remove();
  }, [requestExit]);

  const handleLeaveSave = useCallback(async () => {
    if (pendingWritesRef.current > 0) return;
    if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
    const generation = loadGenerationRef.current;
    const ok = !dirtyRef.current || await persist(false);
    if (ok && mountedRef.current && loadGenerationRef.current === generation && !dirtyRef.current && pendingWritesRef.current === 0) {
      setLeaveOpen(false);
      exit();
    }
  }, [exit, persist]);

  const handleLeaveDiscard = useCallback(() => {
    // 放弃只丢未保存部分：回到已落盘草稿（或原稿基线），之前保存的草稿仍在。
    if (pendingWritesRef.current > 0) return;
    if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
    const snapshot = savedRef.current ?? baseRef.current;
    replaceDisplayedSnapshot({ title: snapshot.title, content: snapshot.content });
    dirtyRef.current = false;
    setStatus(savedRef.current ? "saved" : "pristine");
    setTitleError(null);
    setContentError(null);
    setLeaveOpen(false);
    exit();
  }, [exit, replaceDisplayedSnapshot]);

  const words = useMemo(() => countNovelDraftWords(content), [content]);
  const paragraphs = useMemo(() => splitNovelDraftParagraphs(content).length, [content]);
  const statusMeta = STATUS_META[status];
  const statusColor =
    statusMeta.tone === "ok"
      ? tokens.ok
      : statusMeta.tone === "warn"
        ? tokens.warn
        : statusMeta.tone === "danger"
          ? tokens.danger
          : tokens.muted;

  // 草稿回传发送栏状态（v2.0）：只有已有本机草稿、通过校验且没有未保存修改时才可发送。
  const currentTitleRaw = collapseTitle(title);
  const currentContent = normalizeNovelDraftContent(content);
  const savedSnapshot = savedRef.current;
  const savedMatchesEditor =
    savedSnapshot !== null &&
    savedSnapshot.title === currentTitleRaw &&
    savedSnapshot.content === currentContent &&
    status !== "dirty" &&
    status !== "failed";
  let sendInvalidReason = "";
  if (!currentTitleRaw) sendInvalidReason = "标题不能为空，请先补全并保存";
  else if (currentTitleRaw.length > DRAFT_TITLE_MAX) {
    sendInvalidReason = `标题不能超过 ${DRAFT_TITLE_MAX} 个字，请先调整并保存`;
  } else if (currentContent.length > DRAFT_CONTENT_MAX) {
    sendInvalidReason = "正文超过 20 万字上限，请先精简并保存";
  }
  const draftChangedSinceSend = Boolean(
    outboxRecord &&
      savedSnapshot &&
      !draftOutboxRecordMatchesDraft(outboxRecord, {
        title: savedSnapshot.title,
        content: savedSnapshot.content,
        savedAt: savedAtRef.current,
      }),
  );
  const canSendDraft =
    !sendInvalidReason && savedSnapshot !== null && savedMatchesEditor && !sending && pendingWrites === 0;
  let sendHint = "";
  if (sendInvalidReason) sendHint = sendInvalidReason;
  else if (!savedSnapshot) sendHint = "还没有本机草稿，保存后可发送到电脑";
  else if (!savedMatchesEditor) sendHint = "有未保存修改，请先保存后再发送";
  else if (outboxRecord && draftChangedSinceSend) {
    sendHint = "点「重新发送」更新同一条待接收快照与发送时间";
  } else if (outboxRecord) {
    sendHint = "发送队列仍是上次提交的版本；再次发送只更新同一条待接收快照";
  } else {
    sendHint = "仅进入电脑端「待接收草稿」收件箱，不会直接覆盖原稿";
  }
  const sendButtonLabel = outboxRecord && draftChangedSinceSend ? "重新发送" : "发送到电脑";
  const currentDestination = novelDraftDestination(editorConnectionRef.current?.connection);
  const receiptSignal = editorConnectionRef.current?.signal ?? null;
  const receiptPairingId = editorConnectionRef.current?.connection.pairingId;
  const receiptOwnerMatches = receiptLoadedOwner.current?.projectId === projectId &&
    receiptLoadedOwner.current.chapterId === chapterId;
  const historyScopeReady = !loading && !missing && receiptOwnerMatches && Boolean(currentDestination && receiptSignal && receiptPairingId &&
    receiptLoadedOwner.current?.signal === receiptSignal && !receiptSignal.aborted && receiptSignal === connectionSignal());
  const receiptRead = useEditorDraftReceipt({ projectId, chapterId, signal: receiptSignal,
    record: outboxRecord, pairingId: receiptPairingId, enabled: historyScopeReady });
  const receiptTone = draftReceiptTone(receiptRead);
  const receiptColor = receiptTone === "info" ? tokens.accentText : tokens[receiptTone];
  // A receipt for the previous saved/submitted snapshot must not identify
  // unsaved edits, a different basis, or a newly linked review as accepted.
  const currentMatchesSubmission = Boolean(receiptOwnerMatches && outboxRecord && outboxRecord.projectId === projectId &&
    outboxRecord.chapterId === chapterId && savedMatchesEditor && !draftChangedSinceSend &&
    outboxRecord.baseUpdatedAt === baseRef.current.updatedAt && outboxRecord.baseContent === baseContentRef.current &&
    JSON.stringify(outboxRecord.reviewIssueIds) === JSON.stringify(activeReviewIssueIds));
  const oldDestinationRecord = Boolean(outboxRecord &&
    (outboxRecord.held || !currentDestination || outboxRecord.destination !== currentDestination || editorConnectionRef.current?.signal.aborted));
  if (oldDestinationRecord) sendHint = "旧发送记录仅保留本机，请确认当前电脑后重新发送";
  const sendTitleText = oldDestinationRecord
    ? "旧发送记录 · 本机保留"
    : outboxRecord
    ? !currentMatchesSubmission
      ? "当前草稿未提交 · 查看原发送记录"
      : draftReceiptLabel(receiptRead)
    : "草稿回传电脑端";
  const sendSavedWords = savedSnapshot ? countNovelDraftWords(savedSnapshot.content) : 0;
  const sendSavedParas = savedSnapshot ? splitNovelDraftParagraphs(savedSnapshot.content).length : 0;
  const outboxWords = outboxRecord ? countNovelDraftWords(outboxRecord.content) : 0;
  const outboxParas = outboxRecord ? splitNovelDraftParagraphs(outboxRecord.content).length : 0;

  const openSendConfirm = useCallback(() => {
    if (!canSendDraft || dirtyRef.current || pendingWritesRef.current > 0) {
      if (sendHint) showToast(sendHint, "warn", "top");
      return;
    }
    const target = editorConnectionRef.current;
    const snapshot = savedRef.current;
    if (!target || target.signal.aborted || target.signal !== editorLoadSignalRef.current ||
        target.signal !== connectionSignal() || !snapshot || !novelDraftDestination(target.connection)) {
      showToast("电脑配对已变化，请重新打开章节核对发送目标", "warn", "top");
      return;
    }
    const previousRecord = capturePreviousOutboxRecord(outboxRecordRef.current);
    confirmRef.current = { ...target, ...snapshot, projectId, chapterId, generation: loadGenerationRef.current, savedAt: savedAtRef.current,
      previousSentAt: previousRecord?.sentAt ?? null, previousRecord,
      historySource: historyOriginProof(autoGrantedRef.current ? progressPermitRef.current : null,
        baseContentRef.current, baseRef.current.updatedAt, savedAtRef.current),
    };
    setSendTargetLabel(`${target.connection.serverName} · ${target.connection.tlsFingerprint.slice(-8)}`);
    setSendOpen(true);
  }, [canSendDraft, sendHint, showToast, projectId, chapterId]);

  const handleConfirmSend = useCallback(async () => {
    const snapshot = savedRef.current;
    const seen = confirmRef.current;
    if (!snapshot || !seen || sendRequestRef.current) return;
    const sameView = () => mountedRef.current && loadGenerationRef.current === seen.generation &&
      editorRouteRef.current.projectId === seen.projectId && editorRouteRef.current.chapterId === seen.chapterId &&
      projectId === seen.projectId && chapterId === seen.chapterId;
    const sameSource = () => sameView() && !seen.signal.aborted && seen.signal === editorLoadSignalRef.current &&
      seen.signal === connectionSignal();
    const confirmStillCurrent = () => sameSource() &&
      !dirtyRef.current && pendingWritesRef.current === 0 &&
      savedRef.current?.title === seen.title && savedRef.current.content === seen.content &&
      savedAtRef.current === seen.savedAt &&
      sameLegacyDraftOutboxRecord(outboxRecordRef.current, seen.previousRecord);
    if (!sameView()) return;
    if (!confirmStillCurrent()) {
      confirmRef.current = null;
      setSendOpen(false);
      showToast("草稿或电脑已变更，请重新核对并发送", "warn", "top");
      return;
    }
    const request = {};
    sendRequestRef.current = request;
    setSending(true);
    try {
      // 留痕可能去重、失败或被后续裁剪。只有这次明确返回的相同版本 ID 才能认领发送标记。
      let historyId: string | null = null;
      let historyProtection: string | null = null;
      try {
        const captured = await recordNovelDraftHistoryVersion({
          projectId,
          chapterId,
          title: snapshot.title,
          content: snapshot.content,
          trigger: "before_send",
          savedAt: Date.now(),
          source: seen.historySource,
        });
        if (!captured.added && captured.reason === "protected_history") {
          historyProtection = draftHistoryProtectionMessage(captured.settings.maxVersions);
        }
        // Even identical legacy text may belong to a different origin; only the
        // independently verified exact duplicate may be tagged by this send.
        const version = captured.added ? captured.version : captured.reason === "duplicate" ? captured.duplicateVersion : null;
        if (version?.id && version.projectId === projectId && version.chapterId === chapterId &&
            version.title === snapshot.title && version.content === snapshot.content) {
          historyId = version.id;
        }
      } catch {
        // 历史留痕失败不阻断发送，也不根据时间或最近版本猜测标记。
      }
      if (!confirmStillCurrent()) {
        // An earlier history write can finish after another chapter opens;
        // only its original view may dismiss or update its confirmation.
        if (sameView() && sendRequestRef.current === request) {
          confirmRef.current = null;
          setSendOpen(false);
          showToast("草稿或电脑已变更，请重新核对并发送", "warn", "top");
        }
        return;
      }
      const pending = seen.previousRecord;
      const record = await queueNovelDraftSync({
        projectId, chapterId, title: seen.title, content: seen.content,
        draftSavedAt: seen.savedAt,
        baseUpdatedAt: baseRef.current.updatedAt > 0 ? baseRef.current.updatedAt : null,
        baseContent: baseContentRef.current,
        reviewIssueIds: freshSourceRef.current
          ? reviewIssueIdsRef.current : pending?.reviewIssueIds ?? [],
      }, { connection: seen.connection, signal: seen.signal, mode: "explicit",
        freshSource: freshSourceRef.current, previousSentAt: seen.previousSentAt, previousRecord: seen.previousRecord });
      // This receipt belongs to the exact original (possibly now closed)
      // chapter. Its durable success remains true, but it must never grant
      // another editor generation permission or overwrite its displayed row.
      if (sameSource() && sendRequestRef.current === request) {
        freshSourceRef.current = false;
        autoGrantedRef.current = true;
        outboxRecordRef.current = record;
        setOutboxRecord(record);
      }
      notifyLocalChange();
      if (historyId) {
        try {
          await markNovelDraftHistorySent(projectId, chapterId, undefined, historyId, {
            title: snapshot.title, content: snapshot.content,
          });
        } catch {
          // 本机已提交发送标记失败不影响实际入队结果。
        }
      }
      if (sameSource() && sendRequestRef.current === request) {
        confirmRef.current = null;
        setSendOpen(false);
        showToast(historyProtection ? `已提交发送，等待电脑端接收；${historyProtection}` : "已提交发送，等待电脑端接收");
      }
    } catch {
      // 写盘失败保留原确认面板与状态；不把旧章节结果显示在新章节。
      if (sameView() && sendRequestRef.current === request) showToast("草稿已保留本机，发送未提交，请重新核对电脑", "danger", "top");
    } finally {
      if (sendRequestRef.current === request) {
        sendRequestRef.current = null;
        if (sameView()) setSending(false);
      }
    }
  }, [chapterId, projectId, showToast]);

  /** 草稿历史「恢复此版本」：面板已把恢复前当前稿备份为 before_restore；这里写入本机草稿并同步编辑器状态。 */
  const handleHistoryRestore = useCallback(
    async (nextTitle: string, nextContent: string, expected: NovelDraftHistoryRestoreIntent) => {
      const cleanedTitle = collapseTitle(nextTitle);
      const cleanedContent = normalizeNovelDraftContent(nextContent);
      const requestedAt = Date.now();
      const generation = loadGenerationRef.current;
      const sourceSignal = editorLoadSignalRef.current;
      const intent = liveSnapshotRef.current;
      const matchesIntent = () => expected.projectId === projectId && expected.chapterId === chapterId &&
        !!sourceSignal && !sourceSignal.aborted && !expected.source?.permit.signal.aborted &&
        (collapseTitle(liveSnapshotRef.current.title) || "未命名章节") === expected.currentTitle &&
        normalizeNovelDraftContent(liveSnapshotRef.current.content) === expected.currentContent;
      if (!matchesIntent()) throw new Error("当前草稿已变化，未恢复所选版本");
      const originalUpdatedAt = baseRef.current.updatedAt;
      const originalContent = baseContentRef.current;
      const isCurrent = () => mountedRef.current && loadGenerationRef.current === generation;
      if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
      await enqueueEditorWrite(async () => {
        // A backup certifies only the draft visible at confirmation. Pending
        // earlier writes or a changed editor must not turn it into permission for
        // overwriting newer input when this queued restore starts.
        if (!isCurrent() || !matchesIntent() || liveSnapshotRef.current !== intent) {
          throw new Error("当前草稿已变化，未恢复所选版本");
        }
        // Historical text cannot inherit the current draft's permission.
        autoGrantedRef.current = false;
        freshSourceRef.current = false;
        progressPermitRef.current = null;
        if (editProgressTimerRef.current) clearTimeout(editProgressTimerRef.current);
        const previousSavedContent = savedRef.current?.content ?? baseRef.current.content;
        const at = Math.max(requestedAt, savedAtRef.current + 1);
        try {
          if (!sourceSignal || sourceSignal.aborted) throw new Error("草稿来源已变化，请重新核对；原有数据已保留");
          // The serialized editor queue may have just completed another
          // save of this same draft. Compare the actual acknowledged baseline,
          // never re-read and adopt a competing writer's current slot.
          const expectedDraft = savedRef.current ? {
            ...savedRef.current, savedAt: savedAtRef.current,
            baseUpdatedAt: originalUpdatedAt, baseContent: originalContent,
          } : null;
          await saveNovelEditDraft(projectId, chapterId, {
            title: cleanedTitle,
            content: cleanedContent,
            savedAt: at,
            baseUpdatedAt: originalUpdatedAt,
            baseContent: originalContent,
          }, { projectId, chapterId, signal: sourceSignal, expectedDraft });
        } catch (error) {
          if (isCurrent()) showToast("恢复失败：本机存储不可用", "danger", "top");
          // The history dialog must not flash a successful restore on failure.
          throw error;
        }
        if (!isCurrent()) return;
        savedRef.current = { title: cleanedTitle, content: cleanedContent };
        savedAtRef.current = at;
        // If newer input arrived while restoring, preserve it as unsaved rather
        // than overwriting what the user sees with an older async result.
        if (liveSnapshotRef.current === intent) {
          replaceDisplayedSnapshot({ title: cleanedTitle, content: cleanedContent });
          setTitleError(null);
          setContentError(null);
        }
        setStatus(syncDirty(liveSnapshotRef.current.title, liveSnapshotRef.current.content) ? "dirty" : "saved");
        await recordWordsDeltaAfterLocalSave(previousSavedContent, cleanedContent, at);
        if (!isCurrent()) return;
        setHistoryOpen(false);
        onDataChanged?.();
        showToast(dirtyRef.current ? "已恢复所选版本，当前新修改尚未保存" : "已恢复到所选版本");
      });
    },
    [chapterId, enqueueEditorWrite, onDataChanged, projectId, recordWordsDeltaAfterLocalSave, replaceDisplayedSnapshot, showToast, syncDirty],
  );

  /** 草稿历史「另存为笔记」：落本机笔记，不改当前草稿。 */
  const handleHistorySaveNote = useCallback(async (noteTitle: string, noteContent: string) => {
    await createNote({ title: noteTitle, body: noteContent });
  }, []);

  const openWithdrawConfirm = useCallback(() => {
    const signal = editorLoadSignalRef.current;
    // The displayed record is the user's selection. A newer acknowledged ref
    // must not silently substitute a different confirmation target.
    const record = capturePreviousOutboxRecord(outboxRecord);
    if (!record || !signal || signal.aborted || signal !== connectionSignal() || withdrawBusyRef.current ||
        !sameLegacyDraftOutboxRecord(outboxRecordRef.current, record)) {
      showToast("发送记录或来源已变更，未移除，请重新打开章节核对", "warn", "top");
      return;
    }
    withdrawIntentRef.current = { projectId, chapterId, signal, generation: loadGenerationRef.current, record };
    setWithdrawOpen(true);
  }, [projectId, chapterId, outboxRecord, showToast]);

  const closeWithdrawConfirm = useCallback(() => {
    if (withdrawBusyRef.current) return;
    withdrawIntentRef.current = null;
    setWithdrawOpen(false);
  }, []);

  const handleConfirmWithdraw = useCallback(async () => {
    if (withdrawBusyRef.current) return;
    const intent = withdrawIntentRef.current;
    const sameScope = () => !!intent && mountedRef.current && intent.projectId === projectId && intent.chapterId === chapterId &&
      loadGenerationRef.current === intent.generation && editorLoadSignalRef.current === intent.signal &&
      !intent.signal.aborted && connectionSignal() === intent.signal;
    if (!intent || !sameScope() || !sameLegacyDraftOutboxRecord(outboxRecordRef.current, intent.record)) {
      withdrawIntentRef.current = null;
      setWithdrawOpen(false);
      setStatusOpen(false);
      showToast("发送记录或来源已变更，未移除，请重新打开章节核对", "warn", "top");
      return;
    }
    withdrawBusyRef.current = true;
    setWithdrawing(true);
    try {
      // DB also checks every observed receipt field and the captured connection
      // generation in its own transaction, including changes outside this UI.
      await removeNovelDraftSync(intent.projectId, intent.chapterId, intent.record);
      if (!sameScope()) return;
      if (sameLegacyDraftOutboxRecord(outboxRecordRef.current, intent.record)) {
        autoGrantedRef.current = false;
        freshSourceRef.current = false;
        progressPermitRef.current = null;
        if (editProgressTimerRef.current) clearTimeout(editProgressTimerRef.current);
        outboxRecordRef.current = null;
        setOutboxRecord(null);
      }
      setWithdrawOpen(false);
      setStatusOpen(false);
      showToast("已移除本机发送记录；电脑端记录不受影响");
    } catch {
      if (sameScope()) {
        setWithdrawOpen(false);
        showToast("未能确认原发送记录已完整移除，请重新打开章节核对", "danger", "top");
      }
    } finally {
      if (withdrawIntentRef.current === intent) withdrawIntentRef.current = null;
      withdrawBusyRef.current = false;
      if (mountedRef.current) setWithdrawing(false);
    }
  }, [chapterId, projectId, showToast]);

  const liveEditPermit = autoGrantedRef.current && !progressPermitRef.current?.signal.aborted ? progressPermitRef.current : null;
  const visibleEditProgress = !editorLoadSignalRef.current?.aborted && editProgressFeedback?.permit === liveEditPermit
    ? editProgressFeedback : null;
  const editProgressLabel = visibleEditProgress?.label ??
    (liveEditPermit ? "手机编辑位置可回传电脑" : "手机编辑位置仅本机记录");

  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: tokens.bg }]}>
        <View style={styles.topBar}>
          <BackButton onPress={exit} label="返回" />
        </View>
      </View>
    );
  }

  if (missing) {
    return (
      <View style={[styles.container, { backgroundColor: tokens.bg }]}>
        <View style={styles.topBar}>
          <BackButton onPress={exit} label="返回" />
        </View>
        <View style={styles.centerWrap}>
          <Text style={[styles.centerTitle, { color: tokens.text }]}>章节已不在书架上</Text>
          <Text style={[styles.centerHint, { color: tokens.muted }]}>
            电脑端可能已移出或删除该章节，返回阅读页看看其它内容。
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: tokens.bg, paddingBottom: keyboardHeight }]}>
      <View style={styles.topBar}>
        <BackButton onPress={requestExit} label="返回阅读页" />
        <View style={styles.topTitle}>
          <Text style={[styles.topKicker, { color: tokens.textSoft }]}>编辑本章</Text>
          <Text style={[styles.topBook, { color: tokens.muted }]} numberOfLines={1}>
            {bookName} · 第 {chapterNo} 章
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={readAloud.total === 0 ? "听稿，本章暂无正文可朗读" : "听稿"}
          onPress={() => void handleOpenReadAloud()}
          style={({ pressed }) => [
            styles.listenButton,
            {
              backgroundColor: tokens.accentSoft,
              opacity: readAloud.total === 0 ? 0.55 : pressed ? 0.68 : 1,
            },
          ]}
        >
          <ReadAloudEntryGlyph size={15} color={tokens.accentText} />
          <Text style={[styles.listenText, { color: tokens.accentText }]}>听稿</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="保存草稿"
          accessibilityState={{ disabled: !dirtyRef.current || saving }}
          disabled={!dirtyRef.current || saving}
          onPress={handleSave}
          hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
          style={({ pressed }) => [
            styles.saveButton,
            {
              backgroundColor: dirtyRef.current ? tokens.accentFill : tokens.track,
              opacity: !dirtyRef.current ? 0.55 : pressed ? 0.85 : 1,
            },
          ]}
        >
          <Text style={[styles.saveText, { color: dirtyRef.current ? tokens.onAccent : tokens.muted }]}>
            保存
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="更多编辑操作"
          onPress={() => setMoreOpen(true)}
          hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
          style={({ pressed }) => [
            styles.moreButton,
            { opacity: pressed ? 0.55 : 1 },
          ]}
        >
          <AppIcon name="more" size={21} color={tokens.text} />
        </Pressable>
      </View>

      {moreOpen ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭更多编辑操作"
            onPress={() => setMoreOpen(false)}
            style={styles.moreBackdrop}
          />
          <View
            style={[
              styles.moreMenu,
              { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
            ]}
          >
            <View style={styles.moreStatus}>
              <AppIcon
                name="smartphone"
                size={13}
                color={visibleEditProgress?.warning ? tokens.warn : tokens.muted}
              />
              <Text style={[styles.moreStatusText, { color: tokens.muted }]}>
                {editProgressLabel}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="设定速查"
              onPress={() => {
                setMoreOpen(false);
                setSettingOpen(true);
              }}
              style={({ pressed }) => [styles.moreItem, { opacity: pressed ? 0.6 : 1 }]}
            >
              <AppIcon name="book-open" size={18} color={tokens.text} />
              <Text style={[styles.moreItemText, { color: tokens.text }]}>设定速查</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="草稿历史"
              onPress={() => {
                setMoreOpen(false);
                setHistoryOpen(true);
              }}
              style={({ pressed }) => [styles.moreItem, { opacity: pressed ? 0.6 : 1 }]}
            >
              <AppIcon name="clock" size={18} color={tokens.text} />
              <Text style={[styles.moreItemText, { color: tokens.text }]}>草稿历史</Text>
            </Pressable>
          </View>
        </>
      ) : null}

      {reviewIssueId ? (
        <View style={[styles.reviewContext, { backgroundColor: tokens.accentWash, borderColor: tokens.cardBorderStrong }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={reviewExpanded ? "收起审校意见原文" : "展开审校意见原文"}
            onPress={() => setReviewExpanded((v) => !v)}
            style={styles.reviewContextHead}
          >
            <AppIcon name="note" size={15} color={tokens.accentText} />
            <Text style={[styles.reviewContextTitle, { color: tokens.accentText }]} numberOfLines={2}>
              正在修改审校意见：{reviewIssueTitle || "未命名意见"}
            </Text>
            <AppIcon
              name={reviewExpanded ? "chevronUp" : "chevronDown"}
              size={15}
              color={tokens.accentText}
            />
          </Pressable>
          {reviewExpanded ? (
            <View style={styles.reviewContextBody}>
              {reviewEvidence ? (
                <View style={[styles.reviewEvidenceBox, { backgroundColor: tokens.track }]}>
                  <Text style={[styles.reviewEvidenceLabel, { color: tokens.textSoft }]}>
                    原文证据
                  </Text>
                  <Text style={[styles.reviewEvidenceText, { color: tokens.textSoft }]}>
                    {reviewEvidence}
                  </Text>
                </View>
              ) : null}
              {reviewSuggestion ? (
                <View style={[styles.reviewEvidenceBox, { backgroundColor: tokens.track }]}>
                  <Text style={[styles.reviewEvidenceLabel, { color: tokens.textSoft }]}>
                    修改建议
                  </Text>
                  <Text style={[styles.reviewEvidenceText, { color: tokens.textSoft }]}>
                    {reviewSuggestion}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
          <Text style={[styles.reviewContextHint, { color: tokens.muted }]}>
            手机端只读。保存并提交稿件后，仅记录本机提交；电脑审校状态另行同步。
          </Text>
        </View>
      ) : null}

      {handoffTarget && !handoffDismissed ? (
        <View
          style={[styles.handoffBanner, { backgroundColor: "#EEF2FF", borderColor: "#DFE3FB" }]}
          accessibilityRole="alert"
          accessibilityLabel={`已定位到${handoffTarget.source === "computer" ? "电脑" : "本机"}位置，${formatChapterLabel(baseRef.current.title, chapterNo)}，${formatParagraphLabel(handoffTarget.paragraphIndex)}`}
        >
          <AppIcon name="pin" size={15} color="#4338CA" />
          <Text style={[styles.handoffTitle, { flex: 1, minWidth: 0, color: "#4338CA" }]} numberOfLines={1}>
            已定位到{handoffTarget.source === "computer" ? "电脑" : "本机"}位置 ·{" "}
            {formatChapterLabel(baseRef.current.title, chapterNo)} ·{" "}
            {formatParagraphLabel(handoffTarget.paragraphIndex)}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="收起位置提示"
            onPress={() => {
              setHandoffDismissed(true);
              setLocatedParagraph(null);
            }}
            hitSlop={8}
            style={styles.handoffClose}
          >
            <AppIcon name="close" size={15} color="#4338CA" />
          </Pressable>
        </View>
      ) : null}

      {readAloud.status !== "idle" ? (
        <View
          style={[
            styles.readContext,
            readAloud.status === "paused"
              ? { backgroundColor: "#FFFBEB", borderColor: "#FDE68A" }
              : { backgroundColor: "#EEF2FF", borderColor: "#C7D2FE" },
          ]}
          role="region"
          accessibilityLabel="当前朗读段"
        >
          <View style={styles.readContextHead}>
            <ReadAloudEntryGlyph
              size={14}
              color={readAloud.status === "paused" ? "#92400E" : "#4338CA"}
            />
            <Text
              style={[
                styles.readContextTitle,
                { color: readAloud.status === "paused" ? "#92400E" : "#4338CA" },
              ]}
              numberOfLines={2}
            >
              {readAloud.status === "finished"
                ? "本章读完"
                : readAloud.status === "paused" && readAloud.pausedByEdit
                  ? readAloud.pausedHint
                  : `正在朗读第 ${Math.min(readAloud.index + 1, readAloud.total)} 段`}
            </Text>
          </View>
          <Text style={styles.readContextText} numberOfLines={2}>
            {readAloud.currentParagraphText || "（当前段暂无文字）"}
          </Text>
        </View>
      ) : null}

      <ScrollView
        accessibilityLabel="正文编辑"
        style={novelReadingSurface.scroll}
        contentContainerStyle={[
          novelReadingSurface.scrollContent,
          readAloud.status !== "idle" ? { paddingBottom: space.xl } : null,
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        scrollEnabled
      >
        <View style={[novelReadingSurface.readerCard, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}>
          <Text style={[styles.editingLabel, { color: tokens.accentText }]}>编辑中</Text>
          <TextInput
            ref={titleInputRef}
            accessibilityLabel="章节标题"
            accessibilityRole="text"
            value={title}
            onChangeText={applyTitle}
            placeholder="章节标题"
            placeholderTextColor={tokens.faint}
            maxLength={DRAFT_TITLE_MAX}
            underlineColorAndroid="transparent"
            style={[
              styles.titleInput,
              editorTypography.title,
              { color: tokens.text, borderBottomColor: tokens.separator },
              titleError ? { borderBottomColor: tokens.danger } : null,
            ]}
          />
          {titleError ? (
            <Text role="alert" style={[styles.fieldError, { color: tokens.danger }]}>
              {titleError}
            </Text>
          ) : null}
          {contentError ? (
            <Text role="alert" style={[styles.fieldError, { color: tokens.danger }]}>
              {contentError}
            </Text>
          ) : null}
          <TextInput
            accessibilityLabel={
              locatedParagraph === null
                ? "章节正文"
                : `章节正文，已定位到${formatParagraphLabel(locatedParagraph)}`
            }
            accessibilityRole="text"
            value={content}
            onChangeText={handleBodyChange}
            onSelectionChange={(event) => {
              const nextSelection = event.nativeEvent.selection;
              cursorRef.current = nextSelection;
              setCursor(nextSelection);
            }}
            onFocus={() => {
              // 进入正文编辑时若仍在朗读，自动暂停并保留当前段，避免打字与朗读争抢。
              readAloud.pauseForEdit();
            }}
            onBlur={() => {
              // 失焦后保留最后一次选区；重新打开口述面板时仍可替换/插入到原光标。
              if (cursorRef.current) setCursor(cursorRef.current);
            }}
            selection={cursor}
            placeholder="开始写正文…"
            placeholderTextColor={tokens.faint}
            multiline
            // 外层负责全文滚动；按原生全文排版高度撑开输入区，
            // 而不是让内部输入区和外层滚动容器争抢手势。
            scrollEnabled={false}
            onContentSizeChange={(event) => {
              const owner = editorLayoutOwner.current;
              if (owner.projectId !== projectId || owner.chapterId !== chapterId) return;
              const height = event.nativeEvent.contentSize.height;
              setBodyHeight((previous) => novelEditorBodyHeight(height, previous));
            }}
            textAlignVertical="top"
            maxLength={DRAFT_CONTENT_MAX}
            underlineColorAndroid="transparent"
            style={[styles.bodyInput, editorTypography.paragraph, { color: tokens.text, height: bodyHeight }]}
          />
        </View>
      </ScrollView>

      {voiceUndo ? (
        <View style={styles.voiceUndoBar}>
          <Text style={styles.voiceUndoText} numberOfLines={1}>
            已替换所选文字，可撤销
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="撤销口述替换"
            onPress={handleUndoVoiceReplace}
            hitSlop={8}
            style={({ pressed }) => [
              styles.voiceUndoButton,
              { backgroundColor: tokens.accentFill, opacity: pressed ? 0.82 : 1 },
            ]}
          >
            <Text style={styles.voiceUndoButtonText}>撤销</Text>
          </Pressable>
        </View>
      ) : null}

      {savedSnapshot || outboxRecord || historyScopeReady ? (
      <View
        style={[
          styles.sendBar,
          { backgroundColor: tokens.card, borderTopColor: tokens.separator },
        ]}
      >
        <View style={styles.sendCopy}>
          <Text
            style={[
              styles.sendTitle,
              { color: !outboxRecord ? tokens.text : oldDestinationRecord || !currentMatchesSubmission ? tokens.muted : receiptColor },
            ]}
            numberOfLines={1}
          >
            {sendTitleText}
          </Text>
        </View>
        {outboxRecord || historyScopeReady ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="查看发送状态"
            onPress={() => setStatusOpen(true)}
            style={({ pressed }) => [styles.sendLink, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[styles.sendLinkText, { color: tokens.accentText }]}>查看发送状态</Text>
          </Pressable>
        ) : null}
        {savedSnapshot || outboxRecord ? <Pressable
          accessibilityRole="button"
          accessibilityLabel={sendButtonLabel}
          accessibilityState={{ disabled: !canSendDraft }}
          disabled={!canSendDraft}
          onPress={openSendConfirm}
          style={({ pressed }) => [
            styles.sendButton,
            {
              backgroundColor: canSendDraft ? tokens.accentFill : tokens.track,
              opacity: !canSendDraft ? 0.62 : pressed ? 0.85 : 1,
            },
          ]}
        >
          <Text style={[styles.sendButtonText, { color: canSendDraft ? tokens.onAccent : tokens.muted }]}>
            {sendButtonLabel}
          </Text>
        </Pressable> : null}
      </View>
      ) : null}

      <View
        style={[
          styles.bottomBar,
          {
            backgroundColor: tokens.bgAccent,
            borderTopColor: tokens.separator,
            paddingBottom: readAloud.status === "idle" ? space.sm + insets.bottom : space.sm,
          },
        ]}
      >
        <View style={styles.bottomMeta}>
          <Text style={[styles.countText, { color: tokens.muted }]} numberOfLines={1}>
            {words} 字 · {paragraphs} 段
          </Text>
          <View role="status" accessibilityLabel={`保存状态：${statusMeta.text}`} style={styles.statusRow}>
            <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
            <Text style={[styles.statusText, { color: statusColor }]} numberOfLines={1}>
              {statusMeta.text}
            </Text>
          </View>
        </View>
        <View style={styles.micRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="口述续写"
            onPress={handleOpenVoiceDrafting}
            style={({ pressed }) => [
              styles.voiceButton,
              {
                backgroundColor: tokens.accentFill,
                opacity: pressed ? 0.82 : 1,
              },
            ]}
          >
            <AppIcon name="mic" size={19} color={tokens.onAccent} />
            <Text style={[styles.voiceButtonText, { color: tokens.onAccent }]}>口述</Text>
          </Pressable>
        </View>
      </View>

      {readAloud.status !== "idle" ? (
        <ReadAloudBar
          status={readAloud.status === "playing" ? "playing" : readAloud.status === "finished" ? "finished" : "paused"}
          index={readAloud.index}
          total={readAloud.total}
          rate={readAloud.rate}
          bottomInset={insets.bottom}
          onToggle={readAloud.toggle}
          onPrev={readAloud.prev}
          onNext={readAloud.next}
          onCycleRate={readAloud.cycleRate}
          onExit={readAloud.exit}
        />
      ) : null}

      <VoiceDraftingSheet
        visible={voiceOpen}
        chapterTitle={title}
        content={content}
        selection={voiceSelection}
        onClose={() => {voiceIntentRef.current=null;setVoiceOpen(false)}}
        onInsert={handleVoiceInsert}
      />

      <BottomSheet
        visible={readAloud.engineUnavailable}
        onRequestClose={readAloud.dismissEngineUnavailable}
        accessibilityLabel="朗读引擎不可用"
      >
        <View accessibilityViewIsModal role="dialog" accessibilityLabel="暂无朗读引擎">
          <Text style={[styles.sheetTitle, { color: tokens.text }]}>暂无朗读引擎</Text>
          <Text style={[styles.sheetDesc, { color: tokens.muted }]}>
            {readAloud.engineReason || "当前安装包没有可用的系统语音合成引擎。"}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="知道了"
            onPress={readAloud.dismissEngineUnavailable}
            style={({ pressed }) => [
              styles.sheetPrimary,
              { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Text style={[styles.sheetPrimaryText, { color: tokens.onAccent }]}>知道了</Text>
          </Pressable>
        </View>
      </BottomSheet>

      <BottomSheet
        visible={leaveOpen}
        onRequestClose={() => setLeaveOpen(false)}
        accessibilityLabel="离开确认"
      >
        <View accessibilityViewIsModal role="dialog" accessibilityLabel="保存草稿并退出？">
          <Text style={[styles.sheetTitle, { color: tokens.text }]}>保存草稿并退出？</Text>
          <Text style={[styles.sheetDesc, { color: tokens.muted }]}>
            《{bookName}》第 {chapterNo} 章 · {collapseTitle(title) || "未命名章节"}
            {pendingWrites > 0 ? " · 正在写入本机，请等待" : ""}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="保存草稿并退出"
            disabled={pendingWrites > 0}
            accessibilityState={{ disabled: pendingWrites > 0 }}
            onPress={handleLeaveSave}
            style={({ pressed }) => [
              styles.sheetPrimary,
              { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Text style={[styles.sheetPrimaryText, { color: tokens.onAccent }]}>保存草稿并退出</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="放弃本次修改"
            disabled={pendingWrites > 0}
            accessibilityState={{ disabled: pendingWrites > 0 }}
            onPress={handleLeaveDiscard}
            style={({ pressed }) => [
              styles.sheetDanger,
              { backgroundColor: tokens.dangerSoft, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Text style={[styles.sheetDangerText, { color: tokens.danger }]}>放弃本次修改</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="继续编辑"
            onPress={() => setLeaveOpen(false)}
            style={({ pressed }) => [styles.sheetGhost, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Text style={[styles.sheetGhostText, { color: tokens.accentText }]}>继续编辑</Text>
          </Pressable>
        </View>
      </BottomSheet>

      <BottomSheet
        visible={sendOpen}
        onRequestClose={() => {
          if (!sending) setSendOpen(false);
        }}
        accessibilityLabel="发送到电脑待接收"
        maxHeightRatio={0.82}
      >
        <View accessibilityViewIsModal role="dialog" accessibilityLabel="发送到电脑待接收">
          <View style={styles.sheetHead}>
            <View style={styles.sheetHeadText}>
              <Text style={[styles.sheetTitle, { color: tokens.text }]}>发送到电脑待接收</Text>
              <Text style={[styles.sheetSubtitle, { color: tokens.muted }]} numberOfLines={2}>
                《{bookName}》第 {chapterNo} 章 · {baseRef.current.title}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭发送确认"
              disabled={sending}
              onPress={() => setSendOpen(false)}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              style={({ pressed }) => [styles.sheetClose, { opacity: sending ? 0.4 : pressed ? 0.6 : 1 }]}
            >
              <AppIcon name="close" size={20} color={tokens.muted} />
            </Pressable>
          </View>
          <View style={[styles.factList, { backgroundColor: tokens.track }]}>
            <View style={styles.factRow}>
              <Text style={[styles.factLabel, { color: tokens.muted }]}>接收电脑</Text>
              <Text style={[styles.factValue, { color: tokens.text }]} numberOfLines={2}>{sendTargetLabel}</Text>
            </View>
            <View style={styles.factRow}>
              <Text style={[styles.factLabel, { color: tokens.muted }]}>书名</Text>
              <Text style={[styles.factValue, { color: tokens.text }]} numberOfLines={2}>
                {bookName}
              </Text>
            </View>
            <View style={styles.factRow}>
              <Text style={[styles.factLabel, { color: tokens.muted }]}>章节</Text>
              <Text style={[styles.factValue, { color: tokens.text }]} numberOfLines={2}>
                第 {chapterNo} 章 · {baseRef.current.title}
              </Text>
            </View>
            <View style={styles.factRow}>
              <Text style={[styles.factLabel, { color: tokens.muted }]}>草稿标题</Text>
              <Text style={[styles.factValue, { color: tokens.text }]} numberOfLines={2}>
                {savedSnapshot?.title ?? currentTitleRaw}
              </Text>
            </View>
            <View style={styles.factRow}>
              <Text style={[styles.factLabel, { color: tokens.muted }]}>字数</Text>
              <Text style={[styles.factValue, { color: tokens.text }]}>
                {sendSavedWords} 字 · {sendSavedParas} 段
              </Text>
            </View>
            <View style={styles.factRow}>
              <Text style={[styles.factLabel, { color: tokens.muted }]}>保存时间</Text>
              <Text style={[styles.factValue, { color: tokens.text }]}>
                {formatNovelExportTime(savedAtRef.current) || "刚刚保存"}
              </Text>
            </View>
          </View>
          <View style={[styles.sendNotice, { backgroundColor: tokens.accentSoft }]}>
            <AppIcon name="info" size={14} color={tokens.accentText} />
            <Text style={[styles.sendNoticeText, { color: tokens.accentText }]}>
              只进入电脑端<Text style={{ fontWeight: "700" }}>「待接收草稿」收件箱</Text>，
              <Text style={{ fontWeight: "700" }}>不会直接覆盖电脑原稿</Text>
              ；需在电脑端对照后再决定套用或退回。
            </Text>
          </View>
          <View style={styles.actionRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="发送到电脑"
              accessibilityState={{ disabled: sending, busy: sending }}
              disabled={sending}
              onPress={() => void handleConfirmSend()}
              style={({ pressed }) => [
                styles.actionButton,
                { backgroundColor: tokens.accentFill, opacity: sending ? 0.65 : pressed ? 0.85 : 1 },
              ]}
            >
              <Text style={[styles.actionButtonText, { color: tokens.onAccent }]}>
                {sending ? "发送中…" : "发送到电脑"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消"
              disabled={sending}
              onPress={() => setSendOpen(false)}
              style={({ pressed }) => [
                styles.actionButton,
                styles.actionSecondary,
                {
                  backgroundColor: tokens.card,
                  borderColor: tokens.cardBorderStrong,
                  opacity: sending ? 0.5 : pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text style={[styles.actionButtonText, { color: tokens.textSoft }]}>取消</Text>
            </Pressable>
          </View>
        </View>
      </BottomSheet>

      <BottomSheet
        visible={statusOpen && receiptOwnerMatches && (outboxRecord !== null || historyScopeReady) && !withdrawOpen}
        onRequestClose={() => setStatusOpen(false)}
        accessibilityLabel="发送状态"
        maxHeightRatio={0.82}
      >
        <View accessibilityViewIsModal role="dialog" accessibilityLabel="发送状态" style={styles.receiptSheetFrame}>
          <View style={styles.sheetHead}>
            <View style={styles.sheetHeadText}>
              <Text style={[styles.sheetTitle, { color: tokens.text }]}>发送状态</Text>
              <Text style={[styles.sheetSubtitle, { color: tokens.muted }]} numberOfLines={2}>
                {bookName} · 第 {chapterNo} 章 · {baseRef.current.title}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭发送状态"
              onPress={() => setStatusOpen(false)}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              style={({ pressed }) => [styles.sheetClose, { opacity: pressed ? 0.6 : 1 }]}
            >
              <AppIcon name="close" size={20} color={tokens.muted} />
            </Pressable>
          </View>
          <ScrollView style={styles.receiptStatusScroll} contentContainerStyle={styles.receiptStatusContent}>
          {statusOpen && receiptOwnerMatches && !withdrawOpen && outboxRecord?.projectId === projectId && outboxRecord.chapterId === chapterId ? (
            <>
              <View
                style={[
                  styles.outboxCard,
                  { backgroundColor: outboxTokens.card, borderColor: outboxTokens.cardBorder },
                ]}
              >
                <View style={styles.outboxCardHead}>
                  <View style={[styles.outboxBadge, { backgroundColor: outboxTokens.accentSoft }]}>
                    <AppIcon name="clock" size={17} color={outboxTokens.accentText} />
                  </View>
                  <View style={styles.outboxStatusCopy}>
                    <Text style={[styles.outboxBadgeText, { color: oldDestinationRecord ? outboxTokens.muted : receiptColor }]}>
                      {oldDestinationRecord ? "本机保留" : draftReceiptLabel(receiptRead)}
                    </Text>
                    <Text style={[styles.outboxTime, { color: outboxTokens.muted }]}>
                      原提交 · {formatNovelExportTime(outboxRecord.sentAt) || "时间未核实"}
                    </Text>
                  </View>
                </View>
                <Text style={[styles.outboxTitle, { color: outboxTokens.text }]}>
                  {outboxRecord.title}
                </Text>
                <View style={styles.outboxRowLine}>
                  <Text style={[styles.outboxRowLabel, { color: outboxTokens.muted }]}>草稿</Text>
                  <Text style={[styles.outboxRowValue, { color: outboxTokens.textSoft }]}>
                    {outboxWords} 字 · {outboxParas} 段
                  </Text>
                </View>
                <View style={styles.outboxRowLine}>
                  <Text style={[styles.outboxRowLabel, { color: outboxTokens.muted }]}>本机保存</Text>
                  <Text style={[styles.outboxRowValue, { color: outboxTokens.textSoft }]}>
                    {formatNovelExportTime(outboxRecord.draftSavedAt) || "刚刚"}
                  </Text>
                </View>
                <View style={styles.outboxRowLine}>
                  <Text style={[styles.outboxRowLabel, { color: outboxTokens.muted }]}>状态</Text>
                  <Text style={[styles.outboxRowValue, { color: outboxTokens.textSoft }]}>
                    {oldDestinationRecord ? "旧记录不自动发送，请确认当前电脑" : draftReceiptDetail(receiptRead)}
                  </Text>
                </View>
              </View>
              {receiptRead.state === "ready" && !oldDestinationRecord ? <View style={styles.outboxRowLine}>
                <Text style={[styles.outboxRowLabel, { color: tokens.muted }]}>原提交指纹</Text>
                <Text selectable style={[styles.outboxRowValue, { color: tokens.textSoft }]}>{receiptRead.evidence.payloadHash.slice(0, 16)}…</Text>
              </View> : null}
              {!currentMatchesSubmission && savedSnapshot ? (
                <View style={[styles.outboxChanged, { backgroundColor: tokens.warnSoft }]}>
                  <Text style={[styles.outboxChangedTitle, { color: tokens.warn }]}>
                    当前稿与原提交不同；回执仅对应原提交
                  </Text>
                  <Text style={[styles.outboxChangedText, { color: tokens.warn }]}>
                    当前已保存草稿：{savedSnapshot?.title ?? ""} · {sendSavedWords} 字。未保存改动与原提交处理结果分开保留。
                  </Text>
                </View>
              ) : !savedSnapshot ? (
                <View style={[styles.outboxChanged, { backgroundColor: tokens.warnSoft }]}>
                  <Text style={[styles.outboxChangedTitle, { color: tokens.warn }]}>
                    本机草稿已移除，已发送快照仍保留
                  </Text>
                  <Text style={[styles.outboxChangedText, { color: tokens.warn }]}>
                    当前没有可发送的本机草稿；保存新草稿后可再次发送，或移除本机发送记录。
                  </Text>
                </View>
              ) : (
                <Text style={[styles.sendNoticeText, { color: tokens.muted }]}>原提交回执不覆盖当前本机稿件。</Text>
              )}
              <View style={[styles.sendNotice, { backgroundColor: tokens.track }]}>
                <AppIcon name="info" size={14} color={tokens.faint} />
                <Text style={[styles.sendNoticeText, { color: tokens.muted }]}>
                  电脑端收到后只会进入「待接收草稿」收件箱，不会自动改原稿。移除只影响本机发送队列；在途请求可能仍送达，电脑已收到的稿件不会撤回，需在电脑端处理。
                </Text>
              </View>
            </>
          ) : null}
          {statusOpen && !withdrawOpen && historyScopeReady && receiptSignal && currentDestination ?
            <NovelDraftReceiptHistory projectId={projectId} chapterId={chapterId} signal={receiptSignal}
              destination={currentDestination} pairingId={receiptPairingId} /> : null}
          </ScrollView>
          <View style={styles.actionRow}>
                {outboxRecord ? <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="移除本机发送记录"
                  onPress={openWithdrawConfirm}
                  style={({ pressed }) => [
                    styles.actionButton,
                    { backgroundColor: tokens.dangerSoft, opacity: pressed ? 0.8 : 1 },
                  ]}
                >
                  <Text style={[styles.actionButtonText, { color: tokens.danger }]}>移除本机发送记录</Text>
                </Pressable> : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="关闭"
                  onPress={() => setStatusOpen(false)}
                  style={({ pressed }) => [
                    styles.actionButton,
                    styles.actionSecondary,
                    {
                      backgroundColor: tokens.card,
                      borderColor: tokens.cardBorderStrong,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.actionButtonText, { color: tokens.textSoft }]}>关闭</Text>
                </Pressable>
          </View>
        </View>
      </BottomSheet>

      <ConfirmSheet
        visible={withdrawOpen}
        title="移除本机发送记录？"
        message={`移除《${bookName}》第 ${chapterNo} 章的本机发送记录和尚未发送的队列。已经在途的请求可能仍送达；电脑已收到的稿件不会撤回，请到电脑收件箱处理。本机草稿不受影响。`}
        confirmLabel="移除本机发送记录"
        cancelLabel="保留"
        busy={withdrawing}
        onConfirm={() => void handleConfirmWithdraw()}
        onRequestClose={closeWithdrawConfirm}
        accessibilityLabel="移除本机发送记录确认"
      />

      <NovelDraftHistorySheet
        visible={historyOpen}
        projectId={projectId}
        chapterId={chapterId}
        currentTitle={collapseTitle(title)}
        currentContent={normalizeNovelDraftContent(content)}
        currentSavedAt={savedAtRef.current || undefined}
        source={historyOriginProof(autoGrantedRef.current ? progressPermitRef.current : null,
          baseContentRef.current, baseRef.current.updatedAt, savedAtRef.current || undefined)}
        onClose={() => setHistoryOpen(false)}
        onRestore={handleHistoryRestore}
        onSaveAsNote={handleHistorySaveNote}
        onToast={(message, tone) =>
          showToast(message, tone === "error" ? "danger" : tone === "info" ? "info" : "success")
        }
      />

      <NovelSettingSheet
        visible={settingOpen}
        onClose={() => setSettingOpen(false)}
        mode="editor"
        chapterId={chapterId}
        chapterTitle={baseRef.current.title || title}
        data={companion}
        generatedAt={companion?.generatedAt ?? 0}
        ackGeneratedAt={settingAck}
        snapshotIdentity={companionScope}
        onConfirmAck={handleConfirmSettingAck}
        onMention={handleMention}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingTop: 4,
    paddingBottom: 8,
  },
  topTitle: { flex: 1, minWidth: 0, gap: 1 },
  topKicker: { fontSize: font.meta, fontWeight: "700" },
  topBook: { fontSize: font.label },
  saveButton: {
    minHeight: 40,
    paddingHorizontal: space.lg,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  saveText: { fontSize: font.body, fontWeight: "700" },
  settingButton: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  reviewContext: {
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    padding: space.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  reviewContextHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 36,
  },
  reviewContextTitle: { flex: 1, minWidth: 0, fontSize: font.meta, fontWeight: "700", lineHeight: 19 },
  reviewContextBody: { gap: 8, marginTop: 2 },
  reviewEvidenceBox: {
    borderRadius: radius.control,
    padding: 10,
    gap: 4,
  },
  reviewEvidenceLabel: { fontSize: font.label, fontWeight: "700" },
  reviewEvidenceText: { fontSize: font.label, lineHeight: 18 },
  reviewContextHint: { fontSize: font.label, lineHeight: 17 },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.control,
  },
  noticeText: { flex: 1, fontSize: font.meta, lineHeight: 18 },
  editingLabel: { fontSize: 12, fontWeight: "700", letterSpacing: 1.9 },
  titleInput: {
    minHeight: 52,
    marginTop: 6,
    letterSpacing: -0.2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: space.sm,
  },
  fieldError: { fontSize: font.meta, marginTop: space.xs },
  bodyInput: {
    minHeight: 240,
    paddingHorizontal: 0,
    paddingTop: 18,
    paddingBottom: space.md,
  },
  bottomBar: {
    flexDirection: "column",
    justifyContent: "space-between",
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
  },
  bottomMeta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  countText: { fontSize: font.label, fontVariant: ["tabular-nums"] },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: font.label, fontWeight: "600" },
  centerWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.xl,
    gap: 8,
  },
  centerTitle: { fontSize: font.section, fontWeight: "700" },
  centerHint: { fontSize: font.meta, lineHeight: 22, textAlign: "center", maxWidth: 290 },
  sheetTitle: { fontSize: font.title, fontWeight: "700", paddingBottom: space.xs },
  sheetDesc: { fontSize: font.meta, lineHeight: 20, paddingBottom: space.md },
  sheetPrimary: {
    minHeight: 48,
    borderRadius: radius.row,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space.sm,
  },
  sheetPrimaryText: { fontSize: font.body, fontWeight: "700" },
  sheetDanger: {
    minHeight: 48,
    borderRadius: radius.row,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space.sm,
  },
  sheetDangerText: { fontSize: font.body, fontWeight: "600" },
  sheetGhost: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetGhostText: { fontSize: font.body, fontWeight: "600" },
  sendBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sendCopy: { flex: 1, minWidth: 0, gap: 2 },
  sendTitle: { fontSize: font.meta, fontWeight: "700", lineHeight: 18 },
  sendSub: { fontSize: font.label, lineHeight: 17 },
  sendLink: {
    minHeight: 44,
    paddingHorizontal: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  sendLinkText: { fontSize: font.label, fontWeight: "600" },
  sendButton: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  sendButtonText: { fontSize: font.meta, fontWeight: "700" },
  sheetHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.sm,
    paddingBottom: space.sm,
  },
  sheetHeadText: { flex: 1, minWidth: 0 },
  sheetSubtitle: { marginTop: 2, fontSize: font.label, lineHeight: 17 },
  sheetClose: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  factList: {
    gap: 8,
    padding: space.md,
    borderRadius: radius.control,
    marginBottom: space.sm,
  },
  factRow: { flexDirection: "row", alignItems: "flex-start", gap: space.sm },
  factLabel: { width: 64, fontSize: font.label, lineHeight: 19 },
  factValue: { flex: 1, minWidth: 0, fontSize: font.meta, lineHeight: 19, fontWeight: "600" },
  sendNotice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    padding: 10,
    borderRadius: radius.control,
    marginBottom: space.sm,
  },
  sendNoticeText: { flex: 1, minWidth: 0, fontSize: font.label, lineHeight: 18 },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: space.xs },
  actionButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    paddingHorizontal: space.sm,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  actionSecondary: { borderWidth: StyleSheet.hairlineWidth },
  actionButtonText: { fontSize: font.body, fontWeight: "700" },
  receiptSheetFrame: { minHeight: 0, flexShrink: 1 },
  receiptStatusScroll: { minHeight: 0, flexShrink: 1 },
  receiptStatusContent: { gap: space.sm, paddingBottom: space.sm },
  outboxCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    padding: space.md,
    marginBottom: space.sm,
  },
  outboxCardHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  outboxBadge: {
    width: 32,
    height: 32,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  outboxStatusCopy: { flex: 1, minWidth: 0, gap: 2 },
  outboxBadgeText: { fontSize: font.body, fontWeight: "800" },
  outboxTime: { fontSize: font.label, fontVariant: ["tabular-nums"] },
  outboxTitle: {
    marginTop: 10,
    fontSize: font.body,
    fontWeight: "700",
    lineHeight: 21,
  },
  outboxRowLine: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
    marginTop: 8,
  },
  outboxRowLabel: { width: 68, fontSize: font.label },
  outboxRowValue: { flex: 1, minWidth: 0, fontSize: font.label, lineHeight: 18, fontWeight: "600" },
  outboxChanged: {
    padding: 10,
    borderRadius: radius.control,
    marginBottom: space.sm,
  },
  outboxChangedTitle: { fontSize: font.label, fontWeight: "700", lineHeight: 18 },
  outboxChangedText: { marginTop: 2, fontSize: font.label, lineHeight: 18 },
  devicePill: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  deviceText: { fontSize: 11, fontWeight: "800" },
  listenButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: radius.control,
  },
  listenText: { fontSize: font.meta, fontWeight: "800" },
  moreButton: {
    width: 40,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  moreBackdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 60,
  },
  moreMenu: {
    position: "absolute",
    top: 52,
    right: 12,
    zIndex: 61,
    minWidth: 196,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingVertical: 4,
    elevation: 6,
    shadowColor: "#000000",
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  moreStatus: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 6,
  },
  moreStatusText: { fontSize: 11, lineHeight: 15 },
  moreItem: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
  },
  moreItemText: { fontSize: 13.5, fontWeight: "600" },
  handoffBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    marginHorizontal: 12,
    marginTop: 2,
    marginBottom: 8,
    paddingLeft: 11,
    paddingRight: 2,
    minHeight: 46,
    borderRadius: 11,
    borderWidth: 1,
  },
  handoffCopy: { flex: 1, minWidth: 0, gap: 2 },
  handoffTitle: { fontSize: 12, fontWeight: "700", lineHeight: 18 },
  handoffDesc: { fontSize: font.label, lineHeight: 17 },
  handoffExcerpt: {
    fontSize: font.label,
    lineHeight: 17,
    opacity: 0.82,
  },
  handoffClose: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  readContext: {
    marginHorizontal: 12,
    marginTop: 2,
    marginBottom: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#C7D2FE",
    backgroundColor: "#EEF2FF",
    gap: 4,
  },
  readContextHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  readContextTitle: { flex: 1, minWidth: 0, fontSize: 10.5, lineHeight: 15, fontWeight: "800", letterSpacing: 0.3, color: "#4338CA" },
  readContextHint: { flex: 1, minWidth: 0, fontSize: 11, lineHeight: 15, color: "#8A6D3B", fontWeight: "700" },
  readContextText: { fontSize: 12, lineHeight: 19.8, color: "#312E81", fontWeight: "400" },
  readContextEditHint: { fontSize: 11, lineHeight: 16, color: "#9A6A12", fontWeight: "700" },
  micRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  voiceButton: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    paddingHorizontal: 14,
    borderRadius: 14,
  },
  voiceButtonText: { fontSize: 14, fontWeight: "800" },
  voiceHint: { width: 86, fontSize: 10.5, lineHeight: 15, textAlign: "right" },
  voiceUndoBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: "#2C2620",
  },
  voiceUndoText: { flex: 1, minWidth: 0, color: "#F7F1E4", fontSize: 12, lineHeight: 17 },
  voiceUndoButton: {
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceUndoButtonText: { color: "#FFFFFF", fontSize: 12.5, fontWeight: "800" },
});
