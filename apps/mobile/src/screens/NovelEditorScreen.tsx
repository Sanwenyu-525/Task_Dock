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
import { NovelDraftHistorySheet } from "../components/NovelDraftHistorySheet";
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
} from "../db/novelDraftHistory";
import { shouldAutoSnapshot } from "../lib/novelDraftHistory";
import {
  deleteNovelDraftOutboxRecord,
  getNovel,
  getNovelChapter,
  getNovelCompanionSnapshot,
  getNovelDraftOutbox,
  getNovelEditDrafts,
  getNovelSettingAck,
  listNovelChapters,
  saveNovelDraftOutboxRecord,
  saveNovelEditDraft,
  setNovelSettingAck,
} from "../db/novels";
import { parseNovelCompanionSnapshot, type CompanionData } from "../lib/novelCompanion";
import { describeError } from "../lib/errors";
import { isLegacyConnection } from "../lib/sync/connectionState";
import { notifyLocalChange } from "../lib/sync/localChange";
import { queueNovelDraftSync, removeNovelDraftSync } from "../db/sync";
import { loadConnection } from "../db/syncConnection";
import { useWindowInsets } from "../lib/insets";
import { useKeyboardHeight } from "../lib/keyboard";
import {
  draftOutboxRecordMatchesDraft,
  getNovelDraftOutboxRecord,
  type NovelDraftOutboxRecord,
} from "../lib/novelDraftOutbox";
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
import { formatParagraphLabel } from "../lib/novelHandoff";
import { paragraphIndexAtOffset, splitReadAloudParagraphs } from "../lib/readAloud";
import { useEditorReadAloud } from "../lib/useReadAloud";
import {
  calculateVoiceWordDelta,
  clampSelection,
  insertVoiceTranscript,
  type VoiceInsertMode,
  type VoiceTextSelection,
} from "../lib/voiceDrafting";
import { recordNovelDailyWordsDelta, reportNovelProgress } from "../db/novelProgress";
import type { Nav } from "../lib/nav";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

type EditorStatus = "pristine" | "dirty" | "saved" | "failed";

interface Snapshot {
  title: string;
  content: string;
}

const STATUS_META: Record<EditorStatus, { text: string; tone: "muted" | "warn" | "ok" | "danger" }> = {
  pristine: { text: "未修改 · 当前为电脑原稿", tone: "muted" },
  dirty: { text: "未保存修改 · 仅在本机", tone: "warn" },
  saved: { text: "已保存到本机 · 尚未同步", tone: "ok" },
  failed: { text: "保存失败 · 修改还在编辑器里", tone: "danger" },
};

function collapseTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function formatDraftClock(timestamp: number): string {
  const full = formatNovelExportTime(timestamp);
  return full ? full.slice(-5) : "";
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
  const { tokens } = useTheme();
  const insets = useWindowInsets();
  const keyboardHeight = useKeyboardHeight();
  const { showToast } = useToast();

  const [bookName, setBookName] = useState("");
  const [chapterNo, setChapterNo] = useState(1);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [status, setStatus] = useState<EditorStatus>("pristine");
  const [titleError, setTitleError] = useState<string | null>(null);
  const [contentError, setContentError] = useState<string | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // 草稿回传电脑端待接收（v2.0）：本机待接收快照、发送确认 / 状态 / 撤回面板
  const [outboxRecord, setOutboxRecord] = useState<NovelDraftOutboxRecord | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [paired, setPaired] = useState(false);
  const pairedRef = useRef(false);
  pairedRef.current = paired;

  // 设定速查（E）与审校上下文（G）
  const [companion, setCompanion] = useState<CompanionData | null>(null);
  const [settingAck, setSettingAck] = useState<number | null>(null);
  const [settingOpen, setSettingOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reviewExpanded, setReviewExpanded] = useState(false);
  const [cursor, setCursor] = useState<{ start: number; end: number } | undefined>(undefined);

  // J 口述续写：打开面板时锁定选区；替换撤销仅保留一级。
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceSelection, setVoiceSelection] = useState<VoiceTextSelection>({ start: 0, end: 0 });
  const [voiceUndo, setVoiceUndo] = useState<{ content: string; selection: VoiceTextSelection } | null>(null);

  // I 电脑接力：消费一次性 pending target 后展示可收起的定位条。
  const [handoffTarget, setHandoffTarget] = useState<PendingHandoffTarget | null>(null);
  const [handoffDismissed, setHandoffDismissed] = useState(false);
  const [locatedParagraph, setLocatedParagraph] = useState<number | null>(null);

  const cursorRef = useRef<VoiceTextSelection | undefined>(undefined);
  const titleRef = useRef(title);
  const editProgressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEditProgressAtRef = useRef(0);
  const editProgressInitializedRef = useRef(false);
  const voiceAutosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const readAloud = useEditorReadAloud(content);
  const locatedParagraphText = useMemo(() => {
    if (locatedParagraph === null) return "";
    return splitReadAloudParagraphs(content)[locatedParagraph]?.text ?? "";
  }, [content, locatedParagraph]);
  titleRef.current = title;

  // 已落盘的草稿快照（进入时已有的草稿或最近一次保存）；null 表示当前对照的是电脑原稿。
  const savedRef = useRef<Snapshot | null>(null);
  const savedAtRef = useRef(0);
  const outboxRecordRef = useRef<NovelDraftOutboxRecord | null>(null);
  outboxRecordRef.current = outboxRecord;
  // 进入编辑时的原稿基线（标题 / 正文 / updatedAt），预留未来写回冲突判断。
  const baseRef = useRef<Snapshot & { updatedAt: number }>({ title: "", content: "", updatedAt: 0 });
  // 编辑基线正文：优先已有草稿记录的 baseContent，否则为进入时的电脑原稿。
  const baseContentRef = useRef("");
  // 本次保存 / 发送关联的审校意见：进入时携带的 issue + 已入队记录里的历史关联（去重）。
  const activeReviewIssueIds = useMemo(() => {
    const ids = new Set<string>();
    for (const id of outboxRecord?.reviewIssueIds ?? []) {
      if (id) ids.add(id);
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

  const exit = useCallback(() => {
    Keyboard.dismiss();
    if (onBack) onBack();
    else nav.back();
  }, [nav, onBack]);

  // 载入原稿与已有草稿。
  useEffect(() => {
    mountedRef.current = true;
    void (async () => {
      try {
        const [project, chapter, drafts, chapters, outbox, connection, snapshotRow, ack] =
          await Promise.all([
            getNovel(projectId),
            getNovelChapter(chapterId),
            getNovelEditDrafts(),
            listNovelChapters(projectId),
            getNovelDraftOutbox(),
            loadConnection().catch(() => null),
            getNovelCompanionSnapshot(projectId).catch(() => null),
            getNovelSettingAck(projectId).catch(() => null),
          ]);
        if (!mountedRef.current) return;
        setPaired(Boolean(connection) && !isLegacyConnection(connection));
        setCompanion(snapshotRow ? parseNovelCompanionSnapshot(snapshotRow.payload) : null);
        setSettingAck(ack);
        if (!project || !chapter || chapter.projectId !== projectId) {
          setMissing(true);
          setLoading(false);
          return;
        }
        setBookName(project.name);
        const ordinal = chapters.findIndex((item) => item.id === chapterId);
        setChapterNo(ordinal >= 0 ? ordinal + 1 : 1);
        setOutboxRecord(getNovelDraftOutboxRecord(outbox, projectId, chapterId));

        const existing = getNovelDraft(drafts, projectId, chapterId);
        baseRef.current = { title: chapter.title, content: chapter.content, updatedAt: chapter.updatedAt };
        baseContentRef.current = existing?.baseContent || chapter.content || "";
        const initialTitle = existing?.title || chapter.title;
        const initialContent = existing?.content || chapter.content || "";
        if (existing) {
          savedRef.current = { title: existing.title, content: existing.content };
          savedAtRef.current = existing.savedAt;
          setTitle(initialTitle);
          setContent(initialContent);
          setStatus("saved");
        } else {
          savedRef.current = null;
          savedAtRef.current = 0;
          setTitle(initialTitle);
          setContent(initialContent);
          setStatus("pristine");
        }

        // I：一次性消费书架接力目标。匹配章节才定位；消费后立即清除，重复进入不重复高亮。
        const handoff = consumePendingHandoffTarget(projectId, chapterId);
        if (handoff) {
          const paragraphs = splitReadAloudParagraphs(initialContent);
          const safeParagraph = Math.max(
            0,
            Math.min(handoff.paragraphIndex, Math.max(0, paragraphs.length - 1)),
          );
          const located = paragraphs[safeParagraph];
          setHandoffTarget({ ...handoff, paragraphIndex: safeParagraph });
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
        if (mountedRef.current) {
          setMissing(true);
          showToast(`读取章节失败：${describeError(loadError)}`, "danger");
        }
      } finally {
        if (mountedRef.current) setLoading(false);
      }
    })();
    return () => {
      mountedRef.current = false;
    };
  }, [projectId, chapterId, showToast]);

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
      setTitle(value);
      setTitleError(null);
      const dirty = syncDirty(value, content);
      setStatus((prev) => (dirty ? (prev === "failed" ? "failed" : "dirty") : savedRef.current ? "saved" : "pristine"));
    },
    [content, syncDirty],
  );

  const applyContent = useCallback(
    (value: string) => {
      setContent(value);
      setContentError(null);
      const dirty = syncDirty(title, value);
      setStatus((prev) => (dirty ? (prev === "failed" ? "failed" : "dirty") : savedRef.current ? "saved" : "pristine"));
    },
    [syncDirty, title],
  );

  // 用户手动改正文时：关闭上一次口述替换的一级撤销，并让听稿按修改后的当前段重读。
  const handleBodyChange = useCallback(
    (value: string) => {
      setVoiceUndo(null);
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
      const start = cursor?.start ?? content.length;
      const end = cursor?.end ?? content.length;
      const next = `${content.slice(0, start)}${insert}${content.slice(end)}`;
      applyContent(next);
      const position = start + insert.length;
      setCursor({ start: position, end: position });
      cursorRef.current = { start: position, end: position };
      showToast(`已把「${insert}」插入正文`);
    },
    [applyContent, content, cursor, showToast],
  );

  const scheduleEditProgress = useCallback(
    (paragraphIndex: number) => {
      if (!projectId || !chapterId || !editProgressInitializedRef.current) return;
      const now = Date.now();
      const wait = Math.max(0, 800 - (now - lastEditProgressAtRef.current));
      if (editProgressTimerRef.current) clearTimeout(editProgressTimerRef.current);
      editProgressTimerRef.current = setTimeout(() => {
        lastEditProgressAtRef.current = Date.now();
        void reportNovelProgress(projectId, {
          chapterId,
          chapterTitle: titleRef.current || baseRef.current.title || "",
          paragraphIndex,
          mode: "edit",
          percent: 0,
        }).catch(() => {
          // 位置上报失败不影响编辑与本机保存；outbox/网络恢复后由同步流程兜底。
        });
      }, wait);
    },
    [chapterId, projectId],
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

  const handleConfirmSettingAck = useCallback(
    async (generatedAt: number) => {
      setSettingAck(generatedAt);
      try {
        await setNovelSettingAck(projectId, generatedAt);
      } catch {
        showToast("确认状态保存失败，下次打开仍会提示更新", "danger");
      }
    },
    [projectId, showToast],
  );

  /** 本机草稿历史自动留痕：按保留设置频率（默认每 3 分钟，0=关闭）在保存后补一条 auto 版本；失败不影响草稿保存。 */
  const maybeAutoHistorySnapshot = useCallback(
    async (nextTitle: string, nextContent: string, at: number) => {
      try {
        const settings = await getNovelDraftHistorySettings();
        if (settings.autoIntervalMin <= 0) return;
        const versions = await getChapterDraftHistory(projectId, chapterId);
        const lastSavedAt = versions[0]?.savedAt ?? 0;
        if (!shouldAutoSnapshot(lastSavedAt, at, settings.autoIntervalMin)) return;
        await recordNovelDraftHistoryVersion({
          projectId,
          chapterId,
          title: nextTitle,
          content: nextContent,
          trigger: "auto",
          savedAt: at,
        });
      } catch {
        // 留痕写盘失败不拖垮保存主流程。
      }
    },
    [chapterId, projectId],
  );

  /** K：本机保存成功后，只累计相对上一保存快照的正净增；删除/持平不写、不倒扣。 */
  const recordWordsDeltaAfterLocalSave = useCallback(
    async (previousContent: string, nextContent: string) => {
      const delta = calculateVoiceWordDelta(previousContent, nextContent);
      if (delta <= 0) return;
      try {
        await recordNovelDailyWordsDelta(projectId, delta);
      } catch {
        // 每日字数 KV 失败不阻断草稿保存；下一次有净增的保存会继续累计。
      }
    },
    [projectId],
  );

  /** 校验当前输入；非法就地报错并聚焦标题，返回 false。 */
  const validate = useCallback((): boolean => {
    const trimmed = collapseTitle(title);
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
    if (normalizeNovelDraftContent(content).length > DRAFT_CONTENT_MAX) {
      setContentError("正文过长，暂未保存");
      return false;
    }
    setTitleError(null);
    setContentError(null);
    return true;
  }, [content, title]);

  /** 落盘本机草稿；成功更新快照与状态，失败保持未保存态并返回 false。 */
  const persist = useCallback(
    async (silent: boolean): Promise<boolean> => {
      if (!validate()) return false;
      const cleanedTitle = collapseTitle(title);
      const cleanedContent = normalizeNovelDraftContent(content);
      const previousSavedContent = savedRef.current?.content ?? baseContentRef.current ?? "";
      const savedAt = Date.now();
      try {
        await saveNovelEditDraft(projectId, chapterId, {
          title: cleanedTitle,
          content: cleanedContent,
          savedAt,
          baseUpdatedAt: baseRef.current.updatedAt,
          baseContent: baseContentRef.current,
        });
        if (!mountedRef.current) return true;

        // K：仅在本机保存成功后累计净增；outbox/send 流程仍在后面原样执行。
        await recordWordsDeltaAfterLocalSave(previousSavedContent, cleanedContent);

        savedRef.current = { title: cleanedTitle, content: cleanedContent };
        savedAtRef.current = savedAt;
        dirtyRef.current = false;
        setStatus("saved");
        onDataChanged?.();
        await maybeAutoHistorySnapshot(cleanedTitle, cleanedContent, savedAt);
        const pending = outboxRecordRef.current;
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
          showToast("本机草稿已更新，电脑端仍是上次发送的版本", "warn", "top");
        }
        // 已配对桌面端：保存本机草稿后自动更新同章待接收快照并入队，
        // 由前台自动同步合并防抖上传；断线时留在本机、重连后补传。
        const baseUpdatedAt =
          baseRef.current.updatedAt > 0 ? baseRef.current.updatedAt : null;
        const sameSnapshot =
          pending &&
          pending.title === cleanedTitle &&
          pending.content === cleanedContent &&
          pending.baseUpdatedAt === baseUpdatedAt;
        if (pairedRef.current && !sameSnapshot) {
          try {
            const next = await saveNovelDraftOutboxRecord(projectId, chapterId, {
              title: cleanedTitle,
              content: cleanedContent,
              draftSavedAt: savedAt,
              baseUpdatedAt,
              sentAt: savedAt,
              baseContent: baseContentRef.current,
              reviewIssueIds: reviewIssueIdsRef.current,
            });
            const record = getNovelDraftOutboxRecord(next, projectId, chapterId);
            if (record) {
              await queueNovelDraftSync(record);
              outboxRecordRef.current = record;
              if (mountedRef.current) setOutboxRecord(record);
              notifyLocalChange();
            }
          } catch {
            // 自动同步入队失败不影响本机草稿已保存；下次保存或手动发送会重试。
          }
        }
        return true;
      } catch (saveError) {
        if (mountedRef.current) {
          setStatus("failed");
          if (!silent) showToast(`保存失败：${describeError(saveError)}`, "danger");
        }
        return false;
      }
    },
    [
      chapterId,
      content,
      maybeAutoHistorySnapshot,
      onDataChanged,
      projectId,
      recordWordsDeltaAfterLocalSave,
      showToast,
      title,
      validate,
    ],
  );

  const handleSave = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    await persist(false);
    setSaving(false);
  }, [persist, saving]);

  const scheduleVoiceAutoSave = useCallback(() => {
    if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
    voiceAutosaveTimerRef.current = setTimeout(() => {
      if (dirtyRef.current) void persist(true);
    }, 1200);
  }, [persist]);

  const handleOpenVoiceDrafting = useCallback(() => {
    const fallback = { start: content.length, end: content.length };
    const selection = clampSelection(cursorRef.current ?? cursor ?? fallback, content.length);
    setVoiceSelection(selection);
    setVoiceOpen(true);
    Keyboard.dismiss();
  }, [content.length, cursor]);

  const handleVoiceInsert = useCallback(
    (
      text: string,
      mode: VoiceInsertMode,
      selection: VoiceTextSelection,
      meta?: { onDevice?: boolean },
    ) => {
      const result = insertVoiceTranscript(content, text, selection, mode);
      if (!result.insertedText) return;

      if (voiceAutosaveTimerRef.current) clearTimeout(voiceAutosaveTimerRef.current);
      const previousContent = content;
      applyContent(result.content);
      setCursor(result.selection);
      cursorRef.current = result.selection;
      if (mode === "replace") {
        setVoiceUndo({ content: previousContent, selection });
      } else {
        setVoiceUndo(null);
      }
      setVoiceOpen(false);
      showToast(
        meta?.onDevice
          ? "已插入口述内容，草稿将在联网后同步"
          : "已插入口述内容",
      );
      scheduleVoiceAutoSave();
    },
    [applyContent, content, scheduleVoiceAutoSave, showToast],
  );

  const handleUndoVoiceReplace = useCallback(() => {
    if (!voiceUndo) return;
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
          showToast("已自动保存本机草稿");
        }
        return;
      }
      if (!dirtyRef.current) return;
      void (async () => {
        const ok = await persist(true);
        if (ok) autoSavedRef.current = true;
      })();
    };
    const sub = AppState.addEventListener("change", onChange);
    return () => sub.remove();
  }, [persist, showToast]);

  const requestExit = useCallback(() => {
    if (!dirtyRef.current) {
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
    const ok = await persist(false);
    if (ok) {
      setLeaveOpen(false);
      exit();
    }
  }, [exit, persist]);

  const handleLeaveDiscard = useCallback(() => {
    // 放弃只丢未保存部分：回到已落盘草稿（或原稿基线），之前保存的草稿仍在。
    const snapshot = savedRef.current ?? baseRef.current;
    setTitle(snapshot.title);
    setContent(snapshot.content);
    dirtyRef.current = false;
    setStatus(savedRef.current ? "saved" : "pristine");
    setTitleError(null);
    setContentError(null);
    setLeaveOpen(false);
    exit();
  }, [exit]);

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
    !sendInvalidReason && savedSnapshot !== null && savedMatchesEditor && !sending;
  let sendHint = "";
  if (sendInvalidReason) sendHint = sendInvalidReason;
  else if (!savedSnapshot) sendHint = "还没有本机草稿，保存后可发送到电脑";
  else if (!savedMatchesEditor) sendHint = "有未保存修改，请先保存后再发送";
  else if (outboxRecord && draftChangedSinceSend) {
    sendHint = "点「重新发送」更新同一条待接收快照与发送时间";
  } else if (outboxRecord) {
    sendHint = "电脑端仍是上次发送的版本；再次发送只更新同一条待接收快照";
  } else {
    sendHint = "仅进入电脑端「待接收草稿」收件箱，不会直接覆盖原稿";
  }
  const sendButtonLabel = outboxRecord && draftChangedSinceSend ? "重新发送" : "发送到电脑";
  const reviewWaitingSuffix =
    outboxRecord && activeReviewIssueIds.length > 0 && !draftChangedSinceSend
      ? " · 等待电脑复核"
      : "";
  const sendTitleText = outboxRecord
    ? draftChangedSinceSend
      ? "本机草稿已更新，电脑端仍是上次发送的版本"
      : `已发送到电脑 · 待接收${formatDraftClock(outboxRecord.sentAt) ? ` · ${formatDraftClock(outboxRecord.sentAt)}` : ""}${reviewWaitingSuffix}`
    : "草稿回传电脑端 · 待接收";
  const sendSavedWords = savedSnapshot ? countNovelDraftWords(savedSnapshot.content) : 0;
  const sendSavedParas = savedSnapshot ? splitNovelDraftParagraphs(savedSnapshot.content).length : 0;
  const outboxWords = outboxRecord ? countNovelDraftWords(outboxRecord.content) : 0;
  const outboxParas = outboxRecord ? splitNovelDraftParagraphs(outboxRecord.content).length : 0;

  const openSendConfirm = useCallback(() => {
    if (!canSendDraft) {
      if (sendHint) showToast(sendHint, "warn", "top");
      return;
    }
    setSendOpen(true);
  }, [canSendDraft, sendHint, showToast]);

  const handleConfirmSend = useCallback(async () => {
    const snapshot = savedRef.current;
    if (!snapshot || sending) return;
    setSending(true);
    try {
      // 发送前留痕：把当前待发送稿记为 before_send 版本，发送成功后打「已发送到电脑」标记。
      const beforeSendAt = Date.now();
      try {
        await recordNovelDraftHistoryVersion({
          projectId,
          chapterId,
          title: snapshot.title,
          content: snapshot.content,
          trigger: "before_send",
          savedAt: beforeSendAt,
        });
      } catch {
        // 历史留痕失败不阻断发送。
      }
      const next = await saveNovelDraftOutboxRecord(projectId, chapterId, {
        title: snapshot.title,
        content: snapshot.content,
        draftSavedAt: savedAtRef.current,
        baseUpdatedAt: baseRef.current.updatedAt > 0 ? baseRef.current.updatedAt : null,
        baseContent: baseContentRef.current,
        reviewIssueIds: reviewIssueIdsRef.current,
      });
      const record = getNovelDraftOutboxRecord(next, projectId, chapterId);
      if (record) {
        await queueNovelDraftSync(record);
        outboxRecordRef.current = record;
        setOutboxRecord(record);
        notifyLocalChange();
      }
      try {
        await markNovelDraftHistorySent(projectId, chapterId, beforeSendAt);
      } catch {
        // 已发送标记失败不影响发送结果。
      }
      setSendOpen(false);
      showToast("已发送到电脑，等待电脑端接收");
    } catch {
      // 写盘失败保留确认面板与状态，不假装成功。
      showToast("本机存储不可用，草稿未发送", "danger", "top");
    } finally {
      setSending(false);
    }
  }, [chapterId, projectId, sending, showToast]);

  /** 草稿历史「恢复此版本」：面板已把恢复前当前稿备份为 before_restore；这里写入本机草稿并同步编辑器状态。 */
  const handleHistoryRestore = useCallback(
    async (nextTitle: string, nextContent: string) => {
      const cleanedTitle = collapseTitle(nextTitle);
      const cleanedContent = normalizeNovelDraftContent(nextContent);
      const previousSavedContent = savedRef.current?.content ?? baseContentRef.current ?? "";
      const at = Date.now();
      try {
        await saveNovelEditDraft(projectId, chapterId, {
          title: cleanedTitle,
          content: cleanedContent,
          savedAt: at,
          baseUpdatedAt: baseRef.current.updatedAt,
          baseContent: baseContentRef.current,
        });
      } catch {
        showToast("恢复失败：本机存储不可用", "danger", "top");
        return;
      }
      await recordWordsDeltaAfterLocalSave(previousSavedContent, cleanedContent);
      setTitle(cleanedTitle);
      setContent(cleanedContent);
      setTitleError(null);
      setContentError(null);
      savedRef.current = { title: cleanedTitle, content: cleanedContent };
      savedAtRef.current = at;
      dirtyRef.current = false;
      setStatus("saved");
      setHistoryOpen(false);
      onDataChanged?.();
      showToast("已恢复到所选版本");
      const baseUpdatedAt = baseRef.current.updatedAt > 0 ? baseRef.current.updatedAt : null;
      if (pairedRef.current) {
        try {
          const next = await saveNovelDraftOutboxRecord(projectId, chapterId, {
            title: cleanedTitle,
            content: cleanedContent,
            draftSavedAt: at,
            baseUpdatedAt,
            sentAt: at,
            baseContent: baseContentRef.current,
            reviewIssueIds: reviewIssueIdsRef.current,
          });
          const record = getNovelDraftOutboxRecord(next, projectId, chapterId);
          if (record) {
            await queueNovelDraftSync(record);
            outboxRecordRef.current = record;
            if (mountedRef.current) setOutboxRecord(record);
            notifyLocalChange();
          }
        } catch {
          // 自动回传入队失败不影响本机恢复。
        }
      }
    },
    [chapterId, onDataChanged, projectId, recordWordsDeltaAfterLocalSave, showToast],
  );

  /** 草稿历史「另存为笔记」：落本机笔记，不改当前草稿。 */
  const handleHistorySaveNote = useCallback(async (noteTitle: string, noteContent: string) => {
    await createNote({ title: noteTitle, body: noteContent });
  }, []);

  const handleConfirmWithdraw = useCallback(async () => {
    if (withdrawing) return;
    setWithdrawing(true);
    try {
      await deleteNovelDraftOutboxRecord(projectId, chapterId);
      await removeNovelDraftSync(projectId, chapterId);
      outboxRecordRef.current = null;
      setOutboxRecord(null);
      setWithdrawOpen(false);
      setStatusOpen(false);
      showToast("已撤回发送");
    } catch {
      setWithdrawOpen(false);
      showToast("本机存储不可用，未能撤回发送", "danger", "top");
    } finally {
      setWithdrawing(false);
    }
  }, [chapterId, projectId, showToast, withdrawing]);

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
        <View
          style={[styles.devicePill, { backgroundColor: "#FFFDF7", borderColor: "#E6DAC2" }]}
          accessibilityLabel={paired ? "手机编辑位置已同步" : "手机编辑位置保存在本机"}
        >
          <AppIcon name="smartphone" size={13} color={paired ? "#15803D" : "#B08968"} />
          <Text style={[styles.deviceText, { color: "#6D5C43" }]} numberOfLines={1}>
            {paired ? "已同步" : "本机"}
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
          accessibilityLabel="设定速查"
          onPress={() => setSettingOpen(true)}
          hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
          style={({ pressed }) => [styles.settingButton, { opacity: pressed ? 0.55 : 1 }]}
        >
          <AppIcon name="book-open" size={19} color={tokens.text} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="草稿历史"
          onPress={() => setHistoryOpen(true)}
          hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
          style={({ pressed }) => [styles.settingButton, { opacity: pressed ? 0.55 : 1 }]}
        >
          <AppIcon name="clock" size={19} color={tokens.text} />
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
      </View>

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
            手机端只读，不能在此关闭或标记解决；保存并发送后，该意见在本机显示「已回传待复核」。
          </Text>
        </View>
      ) : null}

      {handoffTarget && !handoffDismissed ? (
        <View
          style={[styles.handoffBanner, { backgroundColor: "#EEF2FF", borderColor: "#DFE3FB" }]}
          accessibilityRole="alert"
          accessibilityLabel={`已定位到${handoffTarget.source === "computer" ? "电脑" : "本机"}位置，${formatParagraphLabel(handoffTarget.paragraphIndex)}`}
        >
          <AppIcon name="pin" size={15} color="#4338CA" />
          <View style={styles.handoffCopy}>
            <Text style={[styles.handoffTitle, { color: "#4338CA" }]} numberOfLines={1}>
              已定位到{handoffTarget.source === "computer" ? "电脑" : "本机"}
              {handoffTarget.mode === "edit" ? "编辑" : "阅读"}位置
            </Text>
            <Text style={[styles.handoffDesc, { color: "#4338CA" }]} numberOfLines={2}>
              {bookName} · 第 {chapterNo} 章 · {formatParagraphLabel(handoffTarget.paragraphIndex)}
              ；可直接从这里续写或修改。
            </Text>
            {locatedParagraphText ? (
              <Text style={[styles.handoffExcerpt, { color: "#4338CA" }]} numberOfLines={2}>
                {locatedParagraphText}
              </Text>
            ) : null}
          </View>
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
        <View style={styles.readContext} accessibilityRole="region" accessibilityLabel="当前朗读段">
          <View style={styles.readContextHead}>
            <ReadAloudEntryGlyph size={14} color="#4338CA" />
            <Text style={styles.readContextTitle} numberOfLines={1}>
              {readAloud.status === "finished"
                ? "本章读完"
                : `第 ${Math.min(readAloud.index + 1, readAloud.total)} / ${readAloud.total} 段`}
            </Text>
            {readAloud.status === "paused" ? (
              <Text style={styles.readContextHint} numberOfLines={1}>
                {readAloud.pausedHint}
              </Text>
            ) : null}
          </View>
          {readAloud.currentParagraphText ? (
            <Text style={styles.readContextText} numberOfLines={3}>
              {readAloud.currentParagraphText}
            </Text>
          ) : null}
          {readAloud.pausedByEdit ? (
            <Text style={styles.readContextEditHint}>
              本段文字已修改，点「继续」会按新文字从本段开头重读。
            </Text>
          ) : null}
        </View>
      ) : null}

      <View style={[styles.notice, { backgroundColor: tokens.accentSoft }]}>
        <AppIcon name="info" size={14} color={tokens.accentText} />
        <Text style={[styles.noticeText, { color: tokens.accentText }]}>
          草稿保存在这台手机，<Text style={{ fontWeight: "700" }}>不会自动写回电脑原稿</Text>
          ；已配对时会自动同步到电脑「待接收草稿」。
        </Text>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          readAloud.status !== "idle" ? { paddingBottom: space.xl } : null,
        ]}
        keyboardShouldPersistTaps="handled"
      >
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
          textAlignVertical="top"
          maxLength={DRAFT_CONTENT_MAX}
          underlineColorAndroid="transparent"
          style={[styles.bodyInput, { color: tokens.text }]}
        />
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
              { color: outboxRecord ? tokens.accentText : tokens.text },
            ]}
            numberOfLines={2}
          >
            {sendTitleText}
          </Text>
          <Text
            style={[
              styles.sendSub,
              { color: draftChangedSinceSend ? tokens.warn : tokens.muted },
            ]}
            numberOfLines={2}
          >
            {sendHint}
          </Text>
        </View>
        {outboxRecord ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="查看发送状态"
            onPress={() => setStatusOpen(true)}
            style={({ pressed }) => [styles.sendLink, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[styles.sendLinkText, { color: tokens.accentText }]}>查看发送状态</Text>
          </Pressable>
        ) : null}
        <Pressable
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
        </Pressable>
      </View>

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
          <Text style={[styles.voiceHint, { color: tokens.faint }]} numberOfLines={2}>
            语音转文字{"\n"}仅存入本机草稿
          </Text>
        </View>
      </View>

      {readAloud.status !== "idle" ? (
        <ReadAloudBar
          status={readAloud.status === "playing" ? "playing" : readAloud.status === "finished" ? "finished" : "paused"}
          index={readAloud.index}
          total={readAloud.total}
          rate={readAloud.rate}
          pausedHint={readAloud.pausedHint}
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
        onClose={() => setVoiceOpen(false)}
        onInsert={handleVoiceInsert}
      />

      <BottomSheet
        visible={readAloud.engineUnavailable}
        onRequestClose={readAloud.dismissEngineUnavailable}
        accessibilityLabel="朗读引擎不可用"
      >
        <View accessibilityViewIsModal accessibilityRole="dialog" accessibilityLabel="暂无朗读引擎">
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
        <View accessibilityViewIsModal accessibilityRole="dialog" accessibilityLabel="保存草稿并退出？">
          <Text style={[styles.sheetTitle, { color: tokens.text }]}>保存草稿并退出？</Text>
          <Text style={[styles.sheetDesc, { color: tokens.muted }]}>
            《{bookName}》第 {chapterNo} 章 · {collapseTitle(title) || "未命名章节"}
            {"\n"}修改只保存在这台手机上，不会自动写回电脑原稿。
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="保存草稿并退出"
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
        <View accessibilityViewIsModal accessibilityRole="dialog" accessibilityLabel="发送到电脑待接收">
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
        visible={statusOpen && outboxRecord !== null && !withdrawOpen}
        onRequestClose={() => setStatusOpen(false)}
        accessibilityLabel="发送状态"
        maxHeightRatio={0.82}
      >
        <View accessibilityViewIsModal accessibilityRole="dialog" accessibilityLabel="发送状态">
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
          {outboxRecord ? (
            <>
              <View
                style={[
                  styles.outboxCard,
                  { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
                ]}
              >
                <View style={styles.outboxCardHead}>
                  <View style={[styles.outboxBadge, { backgroundColor: tokens.accentSoft }]}>
                    <AppIcon name="clock" size={13} color={tokens.accentText} />
                    <Text style={[styles.outboxBadgeText, { color: tokens.accentText }]}>
                      待接收
                    </Text>
                  </View>
                  <Text style={[styles.outboxTime, { color: tokens.muted }]}>
                    发送于 {formatNovelExportTime(outboxRecord.sentAt) || "刚刚"}
                  </Text>
                </View>
                <Text style={[styles.outboxTitle, { color: tokens.text }]}>
                  {outboxRecord.title}
                </Text>
                <Text style={[styles.outboxMeta, { color: tokens.muted }]}>
                  {outboxWords} 字 · {outboxParas} 段 · 本机草稿保存于{" "}
                  {formatNovelExportTime(outboxRecord.draftSavedAt) || "刚刚"}
                </Text>
                <View style={styles.outboxRowLine}>
                  <Text style={[styles.outboxRowLabel, { color: tokens.muted }]}>状态</Text>
                  <Text style={[styles.outboxRowValue, { color: tokens.textSoft }]}>
                    已发送到电脑 · 待接收（pending）
                  </Text>
                </View>
              </View>
              {draftChangedSinceSend ? (
                <View style={[styles.outboxChanged, { backgroundColor: tokens.warnSoft }]}>
                  <Text style={[styles.outboxChangedTitle, { color: tokens.warn }]}>
                    本机草稿已更新，电脑端仍是上次发送的版本
                  </Text>
                  <Text style={[styles.outboxChangedText, { color: tokens.warn }]}>
                    当前本机草稿：{savedSnapshot?.title ?? ""} · {sendSavedWords} 字。关闭本面板后点编辑器里的「重新发送」可更新同一条待接收快照。
                  </Text>
                </View>
              ) : !savedSnapshot ? (
                <View style={[styles.outboxChanged, { backgroundColor: tokens.warnSoft }]}>
                  <Text style={[styles.outboxChangedTitle, { color: tokens.warn }]}>
                    本机草稿已移除，已发送快照仍保留
                  </Text>
                  <Text style={[styles.outboxChangedText, { color: tokens.warn }]}>
                    当前没有可发送的本机草稿；保存新草稿后可再次发送，或撤回这条待接收快照。
                  </Text>
                </View>
              ) : (
                <View style={styles.outboxRowLine}>
                  <Text style={[styles.outboxRowLabel, { color: tokens.muted }]}>电脑端</Text>
                  <Text style={[styles.outboxRowValue, { color: tokens.textSoft }]}>
                    仍是这份待接收快照，未自动套用
                  </Text>
                </View>
              )}
              <View style={[styles.sendNotice, { backgroundColor: tokens.track }]}>
                <AppIcon name="info" size={14} color={tokens.faint} />
                <Text style={[styles.sendNoticeText, { color: tokens.muted }]}>
                  电脑端收到后只会落到「待接收草稿」收件箱，不会自动改原稿；你在电脑端对照后再决定套用或退回。撤回只删除本机待接收快照，不影响本机草稿、摘录、书签与阅读进度。
                </Text>
              </View>
              <View style={styles.actionRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="撤回发送"
                  onPress={() => setWithdrawOpen(true)}
                  style={({ pressed }) => [
                    styles.actionButton,
                    { backgroundColor: tokens.dangerSoft, opacity: pressed ? 0.8 : 1 },
                  ]}
                >
                  <Text style={[styles.actionButtonText, { color: tokens.danger }]}>撤回发送</Text>
                </Pressable>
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
            </>
          ) : null}
        </View>
      </BottomSheet>

      <ConfirmSheet
        visible={withdrawOpen}
        title="撤回发送？"
        message={`将撤回《${bookName}》第 ${chapterNo} 章已发送到电脑的待接收草稿；电脑端「待接收草稿」收件箱里的这条记录会被移除，本机草稿不受影响。`}
        confirmLabel="撤回发送"
        cancelLabel="保留"
        busy={withdrawing}
        onConfirm={() => void handleConfirmWithdraw()}
        onRequestClose={() => {
          if (!withdrawing) setWithdrawOpen(false);
        }}
        accessibilityLabel="撤回发送确认"
      />

      <NovelDraftHistorySheet
        visible={historyOpen}
        projectId={projectId}
        chapterId={chapterId}
        currentTitle={collapseTitle(title)}
        currentContent={normalizeNovelDraftContent(content)}
        currentSavedAt={savedAtRef.current || undefined}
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
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: space.lg, paddingBottom: space.lg },
  titleInput: {
    minHeight: 52,
    fontSize: font.section + 1,
    fontWeight: "700",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: space.sm,
  },
  fieldError: { fontSize: font.meta, marginTop: space.xs },
  bodyInput: {
    minHeight: 240,
    fontSize: font.reading,
    lineHeight: 25,
    paddingTop: space.md,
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
  outboxCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    padding: space.md,
    marginBottom: space.sm,
  },
  outboxCardHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  outboxBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.chip,
  },
  outboxBadgeText: { fontSize: font.label, fontWeight: "700" },
  outboxTime: { fontSize: font.label, fontVariant: ["tabular-nums"] },
  outboxTitle: {
    marginTop: 10,
    fontSize: font.body,
    fontWeight: "700",
    lineHeight: 21,
  },
  outboxMeta: { marginTop: 4, fontSize: font.label, lineHeight: 18 },
  outboxRowLine: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
    marginTop: 8,
  },
  outboxRowLabel: { width: 52, fontSize: font.label },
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
  handoffBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  handoffCopy: { flex: 1, minWidth: 0, gap: 2 },
  handoffTitle: { fontSize: font.meta, fontWeight: "800", lineHeight: 18 },
  handoffDesc: { fontSize: font.label, lineHeight: 17 },
  handoffExcerpt: {
    fontSize: font.label,
    lineHeight: 17,
    opacity: 0.82,
  },
  handoffClose: {
    width: 44,
    height: 44,
    marginTop: -8,
    marginRight: -10,
    alignItems: "center",
    justifyContent: "center",
  },
  readContext: {
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#E7D9BD",
    backgroundColor: "#FFF8E6",
    gap: 4,
  },
  readContextHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  readContextTitle: { fontSize: font.meta, fontWeight: "800", color: "#8A5A12" },
  readContextHint: { flex: 1, minWidth: 0, fontSize: 11, lineHeight: 15, color: "#8A6D3B", fontWeight: "700" },
  readContextText: { fontSize: font.label, lineHeight: 18, color: "#4A3F2D" },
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
