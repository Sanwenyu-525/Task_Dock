// 小说正文阅读（只读正文 + 本机阅读偏好）：字号 / 行距 / 四款内嵌开源字体 + 按书恢复阅读位置。
// 章节顺序沿用目录的扁平数组；「上一章 / 下一章」按该顺序移动。
// 打开或翻章时把「章节 + 章内比例」记到本机 kv（只影响本机续读，不上传、不产生同步写操作）。
// 从搜索结果进入时带 findQuery / findIndex：高亮标题与正文全部命中，↑↓ 在当前章内循环跳转。
// 摘录与想法（v1.7）：点正文段落弹出底部面板，摘录原文快照 + 可选想法，只存本机 kv（novel.annotations.v1）。
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
} from "react-native";

import { useToast } from "../feedback/ToastProvider";
import { BackButton } from "../components/BackButton";
import { BottomSheet } from "../components/BottomSheet";
import { ConfirmSheet } from "../components/ConfirmSheet";
import { NovelAnnotationSheet, type AnnotationSheetMode } from "../components/NovelAnnotationSheet";
import { NovelBookmarksList } from "../components/NovelBookmarksList";
import { NovelChapterList } from "../components/NovelChapterList";
import { NovelExportSheet } from "../components/NovelExportSheet";
import { NovelHighlightText } from "../components/NovelHighlightText";
import { NovelNotesList } from "../components/NovelNotesList";
import { NovelReaderSettingsSheet } from "../components/NovelReaderSettingsSheet";
import { NovelReviewSheet } from "../components/NovelReviewSheet";
import { NovelSelectableParagraph } from "../components/NovelSelectableParagraph";
import { NovelSettingSheet } from "../components/NovelSettingSheet";
import { ReadAloudBar, ReadAloudEntryGlyph } from "../components/ReadAloudBar";
import { AppIcon } from "../components/icons/AppIcon";
import { reportNovelProgress } from "../db/novelProgress";
import {
  deleteNovelAnnotation,
  deleteNovelBookmark,
  deleteNovelEditDraft,
  getNovel,
  getNovelAnnotations,
  getNovelBookmarks,
  getNovelChapter,
  getNovelCompanionSnapshot,
  getNovelDraftOutbox,
  getNovelEditDrafts,
  getNovelReaderSettings,
  getNovelReadingPosition,
  getNovelReviewSeen,
  getNovelSettingAck,
  listNovelChapters,
  listNovelVolumes,
  saveNovelAnnotation,
  saveNovelBookmark,
  saveNovelReviewSeen,
  setNovelReaderSettings,
  setNovelReadingPosition,
  setNovelSettingAck,
  type NovelChapter,
  type NovelChapterMeta,
  type NovelProject,
  type NovelVolumeMeta,
} from "../db/novels";
import { writeClipboard, shareOutText } from "../features/tools/shared/nativeTools";
import { describeError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import {
  ANNOTATION_EXCERPT_MAX,
  ANNOTATION_NOTE_MAX,
  annotationMatchesParagraph,
  countNovelAnnotationsForBook,
  getNovelAnnotation,
  listNovelBookAnnotations,
  normalizeAnnotationExcerpt,
  normalizeAnnotationNote,
  normalizeNovelAnnotations,
  type NovelAnnotationListEntry,
  type NovelAnnotationMap,
} from "../lib/novelAnnotations";
import {
  countNovelBookmarksForBook,
  getNovelBookmark,
  listNovelBookBookmarks,
  normalizeNovelBookmarks,
  type NovelBookmarkListEntry,
  type NovelBookmarkMap,
} from "../lib/novelBookmarks";
import { buildNovelBookExport, type NovelExportData } from "../lib/novelExport";
import {
  countNovelDraftWords,
  getNovelDraft,
  splitNovelDraftParagraphs,
  type NovelEditDraft,
} from "../lib/novelEditDrafts";
import {
  formatChapterNo,
  formatNovelUpdatedAt,
  formatNovelWords,
  splitNovelParagraphs,
} from "../lib/novelFormat";
import { consumePendingHandoffTarget } from "../lib/novelHandoffLaunch";
import { useReaderReadAloud } from "../lib/useReaderReadAloud";
import {
  buildReviewSeen,
  deriveReviewPhoneStatus,
  diffReviewSeen,
  filterChapterReviewIssues,
  locateReviewParagraph,
  parseNovelCompanionSnapshot,
  type CompanionData,
  type CompanionEntry,
  type CompanionReviewIssue,
  type ReviewSeenMap,
} from "../lib/novelCompanion";
import type { NovelDraftOutboxMap } from "../lib/novelDraftOutbox";
import {
  DEFAULT_NOVEL_READER_SETTINGS,
  normalizeNovelReaderSettings,
  novelReaderFontFamily,
  novelReaderLineHeight,
  novelReaderTitleFontSize,
  type NovelReaderSettings,
} from "../lib/novelReaderSettings";
import {
  formatNovelProgressPercent,
  normalizeNovelProgressPercent,
  novelScrollOffsetForPercent,
  novelScrollRatio,
} from "../lib/novelReadingProgress";
import {
  buildNovelFindInfo,
  normalizeNovelQuery,
  wrapNovelHitIndex,
} from "../lib/novelSearch";
import type { Nav } from "../lib/nav";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

const PROGRESS_SAVE_DELAY_MS = 160;

/** 路线缓存快照：从阅读页进搜索再返回时恢复当前章、滚动位置与查找命中态。 */
export interface NovelReaderSnapshot {
  projectId: string;
  chapterId: string | null;
  scrollY: number;
  findQuery: string;
  findIndex: number;
}

export function NovelReaderScreen({
  projectId,
  initialChapterId,
  initialFindQuery,
  initialFindIndex = 0,
  nav,
  version = 0,
  onBack,
  restoredState = null,
  onPersistState,
}: {
  projectId: string;
  /** 从目录点进来时指定的章节；缺省时按「上次读到 / 第一章」决定 */
  initialChapterId?: string;
  /** 从搜索结果进入时带上的查找词与初始命中序号 */
  initialFindQuery?: string;
  initialFindIndex?: number;
  nav: Nav;
  version?: number;
  onBack?: () => void;
  restoredState?: NovelReaderSnapshot | null;
  onPersistState?: (snapshot: NovelReaderSnapshot) => void;
}) {
  const { tokens } = useTheme();
  const { showToast } = useToast();
  const insets = useWindowInsets();
  const { height: windowHeight } = useWindowDimensions();
  // 抽屉列表的滚动上限：为拖拽区、标题栏和底部安全区留出余量，小屏/大字号也不超出弹层 82% 高度。
  const sheetListMaxHeight = Math.max(120, Math.round(windowHeight * 0.82) - 176);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const restored = restoredState && restoredState.projectId === projectId ? restoredState : null;
  const initialQuery = normalizeNovelQuery(
    restored ? restored.findQuery : initialFindQuery ?? "",
  );
  const initialIndex = Math.max(
    0,
    Math.trunc((restored ? restored.findIndex : initialFindIndex) || 0),
  );
  const findQueryRef = useRef(initialQuery);

  const [project, setProject] = useState<NovelProject | null>(null);
  const [volumes, setVolumes] = useState<NovelVolumeMeta[]>([]);
  const [chapters, setChapters] = useState<NovelChapterMeta[]>([]);
  const [chapterId, setChapterId] = useState<string | null>(
    restored?.chapterId ?? initialChapterId ?? null,
  );
  const [chapter, setChapter] = useState<NovelChapter | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<NovelReaderSettings>(DEFAULT_NOVEL_READER_SETTINGS);
  const [progressPercent, setProgressPercent] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [findQuery, setFindQuery] = useState(initialQuery);
  const [findIndex, setFindIndex] = useState(initialIndex);
  const [draft, setDraft] = useState<NovelEditDraft | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  // 摘录与想法（仅本机 kv）：全部摘录、目录抽屉页签、打开中的段落面板与删除确认
  const [annotations, setAnnotations] = useState<NovelAnnotationMap>({});
  const [sheetTab, setSheetTab] = useState<"toc" | "notes" | "bookmarks">("toc");
  const [notesEntries, setNotesEntries] = useState<NovelAnnotationListEntry[]>([]);
  // 书签与章节标记（本机 kv）：当前作品书签、目录抽屉「书签」页签与删除确认
  const [bookmarks, setBookmarks] = useState<NovelBookmarkMap>({});
  const [bookmarkDelete, setBookmarkDelete] = useState<NovelBookmarkListEntry | null>(null);
  const [bookmarkDeleting, setBookmarkDeleting] = useState(false);
  // 摘录导出面板（v1.9）：打开时生成一次 Markdown 快照
  const [exportOpen, setExportOpen] = useState(false);
  const [exportData, setExportData] = useState<NovelExportData | null>(null);
  // 设定速查（E）/ 审校批注（G）：电脑端只读快照、本机 ack 与 seen、已回传意见
  const [companion, setCompanion] = useState<CompanionData | null>(null);
  const [settingAck, setSettingAck] = useState<number | null>(null);
  const [reviewSeen, setReviewSeen] = useState<ReviewSeenMap | null>(null);
  const [settingOpen, setSettingOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewFocusId, setReviewFocusId] = useState<string | null>(null);
  const [returnedIssueIds, setReturnedIssueIds] = useState<ReadonlySet<string>>(new Set());
  const [highlightPara, setHighlightPara] = useState<number | null>(null);
  const pendingLocateParaRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // I 接力：消费 C 写入的跨屏目标；顶部提示条可收起，定位高亮在切章前保留。
  const [handoffBanner, setHandoffBanner] = useState<{
    paragraphIndex: number;
    source: "computer" | "local" | string;
    mode: "read" | "edit" | string;
  } | null>(null);
  const [handoffBannerVisible, setHandoffBannerVisible] = useState(false);
  const [handoffHighlightIndex, setHandoffHighlightIndex] = useState<number | null>(null);
  const [visibleParagraphIndex, setVisibleParagraphIndex] = useState(0);
  const blockHeightsRef = useRef<Record<number, number>>({});
  const ignoreProgressUntilRef = useRef(0);
  const lastReportedParagraphRef = useRef(-1);
  // 长按划词选区（v2.0）：原始段落说明文字下标 + 是否拖拽中（拖拽时禁用正文滚动）
  const [selection, setSelection] = useState<{
    chapterId: string;
    paraIndex: number;
    start: number;
    end: number;
  } | null>(null);
  const [selectionDragging, setSelectionDragging] = useState(false);
  const [paraTarget, setParaTarget] = useState<{
    chapterId: string;
    paraIndex: number;
    excerpt: string;
    initialMode?: AnnotationSheetMode;
    /** 自由划词面板点「重新划词」时恢复的原文范围 */
    reselectStart?: number;
    reselectEnd?: number;
    /** 选择菜单「摘录」进入时标记（同一段重新划词时用于区分会话） */
    source?: "tap" | "free" | "reselect";
  } | null>(null);
  const [annotationDelete, setAnnotationDelete] = useState<{
    chapterId: string;
    paraIndex: number;
    from: "sheet" | "list";
  } | null>(null);
  const [annotationDeleting, setAnnotationDeleting] = useState(false);
  /** 面板里正在输入的想法（只写引用不触发阅读页重渲染；删除确认取消回到面板时用它恢复输入） */
  const annotationNoteRef = useRef("");
  findQueryRef.current = findQuery;

  // 路由状态缓存与滚动 / 命中布局引用
  const scrollYRef = useRef(restored?.scrollY ?? 0);
  const restoreScrollPendingRef = useRef<number | null>(restored ? restored.scrollY : null);
  const pendingPercentRestoreRef = useRef<number | null>(null);
  const pendingFindScrollRef = useRef(!restored && initialQuery.length > 0);
  const pendingBlockRef = useRef<number | null>(null);
  const blockOffsetsRef = useRef<Record<number, number>>({});
  /** 从「摘录与想法」列表点条目跳到另一章时，待新章正文布局后滚到的段落序号 */
  const pendingParagraphJumpRef = useRef<number | null>(null);
  const contentHeightRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const chapterIdRef = useRef<string | null>(chapterId);
  chapterIdRef.current = chapterId;
  const activeChapterIdRef = useRef<string | null>(null);
  const progressPercentRef = useRef(0);
  const progressChapterIdRef = useRef<string | null>(chapterId);
  const progressInitializedRef = useRef(false);
  const settingsInitializedRef = useRef(false);
  const progressSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistRef = useRef(onPersistState);
  persistRef.current = onPersistState;
  const snapshotRef = useRef<NovelReaderSnapshot>({
    projectId,
    chapterId: restored?.chapterId ?? initialChapterId ?? null,
    scrollY: restored?.scrollY ?? 0,
    findQuery: initialQuery,
    findIndex: initialIndex,
  });
  useEffect(
    () => () => {
      persistRef.current?.(snapshotRef.current);
    },
    [],
  );

  // 元数据：项目 / 卷 / 章列表 / 本机阅读位置与偏好。同步版本变化时静默重取（保留当前章与进度）。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [projectData, volumeList, chapterList, savedPosition, savedSettings] = await Promise.all([
          getNovel(projectId),
          listNovelVolumes(projectId),
          listNovelChapters(projectId),
          getNovelReadingPosition(projectId),
          getNovelReaderSettings(),
        ]);
        if (cancelled) return;
        setNow(Date.now());
        setMetaLoading(false);
        if (!settingsInitializedRef.current) {
          settingsInitializedRef.current = true;
          setSettings(savedSettings);
        }
        if (!projectData) {
          setMissing(true);
          setProject(null);
          return;
        }
        setMissing(false);
        setProject(projectData);
        setVolumes(volumeList);
        setChapters(chapterList);

        const ids = new Set(chapterList.map((item) => item.id));
        const current = chapterIdRef.current;
        const hasCurrent = !!current && ids.has(current);
        const savedChapter =
          savedPosition && ids.has(savedPosition.chapterId) ? savedPosition : null;
        let nextChapterId: string | null;
        if (hasCurrent) nextChapterId = current;
        else if (initialChapterId && ids.has(initialChapterId)) nextChapterId = initialChapterId;
        else if (savedChapter) nextChapterId = savedChapter.chapterId;
        else nextChapterId = chapterList[0]?.id ?? null;
        setChapterId(nextChapterId);

        if (!progressInitializedRef.current) {
          progressInitializedRef.current = true;
          if (restored) {
            // 从搜索返回：滚动位置由 route snapshot 的像素值恢复，这里只补初始百分比显示。
            const pct =
              savedChapter && savedChapter.chapterId === nextChapterId
                ? normalizeNovelProgressPercent(savedChapter.percent)
                : 0;
            progressChapterIdRef.current = nextChapterId;
            progressPercentRef.current = pct;
            setProgressPercent(pct);
          } else if (
            !initialChapterId &&
            savedChapter &&
            nextChapterId === savedChapter.chapterId &&
            !initialQuery
          ) {
            // 续读：回到上次章节，内容布局完成后按章内比例恢复滚动并重算百分比。
            const pct = normalizeNovelProgressPercent(savedChapter.percent);
            progressChapterIdRef.current = savedChapter.chapterId;
            progressPercentRef.current = pct;
            pendingPercentRestoreRef.current = pct;
            setProgressPercent(pct);
          } else {
            // 目录点章 / 搜索命中 / 新作品：从章首开始。
            progressChapterIdRef.current = nextChapterId;
            progressPercentRef.current = 0;
            setProgressPercent(0);
            if (nextChapterId) {
              void setNovelReadingPosition(projectId, nextChapterId, 0).catch(() => undefined);
            }
          }
        } else if (nextChapterId !== current) {
          // 同步更新导致当前章失效：回退到可用章节并回到章首。
          progressChapterIdRef.current = nextChapterId;
          progressPercentRef.current = 0;
          pendingPercentRestoreRef.current = null;
          setProgressPercent(0);
          if (nextChapterId) {
            void setNovelReadingPosition(projectId, nextChapterId, 0).catch(() => undefined);
          }
        }
      } catch (loadError) {
        if (!cancelled) {
          setMetaLoading(false);
          setError(describeError(loadError));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, version, initialChapterId, initialQuery]);

  // 当前章正文：按 id 单章读取，不把整本正文加载进内存。
  useEffect(() => {
    if (!chapterId) {
      setChapter(null);
      setChapterLoading(false);
      return;
    }
    let cancelled = false;
    setChapterLoading(true);
    (async () => {
      try {
        const data = await getNovelChapter(chapterId);
        if (cancelled) return;
        setChapter(data);
      } catch (loadError) {
        if (!cancelled) setError(describeError(loadError));
      } finally {
        if (!cancelled) setChapterLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chapterId, version]);

  // 本机草稿：按 projectId + chapterId 读取；版本变化（编辑器保存 / 还原）后重载。
  useEffect(() => {
    if (!chapterId) {
      setDraft(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const drafts = await getNovelEditDrafts();
        if (cancelled) return;
        setDraft(getNovelDraft(drafts, projectId, chapterId) ?? null);
      } catch {
        if (!cancelled) setDraft(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chapterId, projectId, version]);

  // 本机摘录与想法：全量读取，按作品 + 章节白名单收敛；同步版本变化时重载。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stored = await getNovelAnnotations();
        if (!cancelled) setAnnotations(stored);
      } catch {
        if (!cancelled) setAnnotations({});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, version]);

  // 本机书签：全量读取；同步版本变化时重载。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stored = await getNovelBookmarks();
        if (!cancelled) setBookmarks(stored);
      } catch {
        if (!cancelled) setBookmarks({});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, version]);

  // 设定快照 / 设定 ack / 审校 seen / 本机 outbox 关联意见：只读缓存，失败均静默降级。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [snapshotRow, ack, seen, outbox] = await Promise.all([
        getNovelCompanionSnapshot(projectId).catch(() => null),
        getNovelSettingAck(projectId).catch(() => null),
        getNovelReviewSeen(projectId).catch(() => null),
        getNovelDraftOutbox().catch(() => ({}) as NovelDraftOutboxMap),
      ]);
      if (cancelled) return;
      setCompanion(snapshotRow ? parseNovelCompanionSnapshot(snapshotRow.payload) : null);
      setSettingAck(ack);
      setReviewSeen(seen);
      const ids = new Set<string>();
      const book = outbox?.[projectId];
      if (book) {
        for (const record of Object.values(book)) {
          for (const issueId of record.reviewIssueIds ?? []) ids.add(issueId);
        }
      }
      setReturnedIssueIds(ids);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, version]);

  // 首次拿到审校快照且本机无 seen 时，静默建立基线，避免把全部历史意见当更新横幅。
  useEffect(() => {
    if (!companion || reviewSeen !== null) return;
    const seeded = buildReviewSeen(companion.reviewIssues);
    setReviewSeen(seeded);
    void saveNovelReviewSeen(projectId, seeded).catch(() => undefined);
  }, [companion, reviewSeen, projectId]);

  const index = useMemo(
    () => chapters.findIndex((item) => item.id === chapterId),
    [chapters, chapterId],
  );
  const currentNo = index >= 0 ? index + 1 : 1;
  const previous = index > 0 ? chapters[index - 1] : null;
  const next = index >= 0 && index < chapters.length - 1 ? chapters[index + 1] : null;
  const chapterMeta = useMemo(
    () => chapters.find((item) => item.id === chapterId) ?? null,
    [chapters, chapterId],
  );
  // 切章时旧 chapter 仍留在 state 里，只有 id 与当前 chapterId 一致才允许渲染，避免闪现上一章正文。
  const activeChapter = chapter && chapter.id === chapterId ? chapter : null;
  const paragraphs = useMemo(
    () =>
      draft
        ? splitNovelDraftParagraphs(draft.content)
        : activeChapter
          ? splitNovelParagraphs(activeChapter.content)
          : [],
    [draft, activeChapter],
  );
  const displayTitle = draft?.title ?? activeChapter?.title ?? chapterMeta?.title ?? "";
  const displayWords = draft
    ? countNovelDraftWords(draft.content)
    : (activeChapter?.wordCount ?? chapterMeta?.wordCount ?? 0);
  const displayUpdatedAt =
    activeChapter?.updatedAt ?? chapterMeta?.updatedAt ?? project?.updatedAt ?? 0;
  const findInfo = useMemo(
    () => buildNovelFindInfo(displayTitle, paragraphs, findQuery),
    [displayTitle, paragraphs, findQuery],
  );
  const activeHitIndex = findInfo.total > 0 ? wrapNovelHitIndex(findIndex, findInfo.total) : -1;
  const activeBlock = activeHitIndex >= 0 ? findInfo.hitBlocks[activeHitIndex] : null;

  // ── 设定速查 E / 审校批注 G 派生数据 ──────────────────────────────────────
  const chapterReviewIssues = useMemo(
    () =>
      companion && chapterId
        ? filterChapterReviewIssues(companion.reviewIssues, chapterId)
        : [],
    [companion, chapterId],
  );
  const unresolvedReviewCount = useMemo(
    () =>
      chapterReviewIssues.filter(
        (issue) => deriveReviewPhoneStatus(issue, returnedIssueIds) !== "resolved",
      ).length,
    [chapterReviewIssues, returnedIssueIds],
  );
  const resolvedReviewCount = chapterReviewIssues.length - unresolvedReviewCount;
  /** 段落 -> 该段可定位意见（边注数字；同段多条合并计数，点按打开第一条）。 */
  const issueParagraphMap = useMemo(() => {
    const map = new Map<number, { issue: CompanionReviewIssue; count: number }>();
    for (const issue of chapterReviewIssues) {
      const index = locateReviewParagraph(issue, paragraphs);
      if (index < 0) continue;
      const existing = map.get(index);
      if (existing) existing.count += 1;
      else map.set(index, { issue, count: 1 });
    }
    return map;
  }, [chapterReviewIssues, paragraphs]);
  const reviewUpdateCount = useMemo(
    () => (companion ? diffReviewSeen(companion.reviewIssues, reviewSeen).updates.length : 0),
    [companion, reviewSeen],
  );

  // 摘录与想法：只保留当前作品、当前目录仍存在的章节；页签徽标按收敛后的条数计。
  const scopedAnnotations = useMemo(() => {
    const chapterIds = new Set(chapters.map((item) => item.id));
    return normalizeNovelAnnotations(annotations, {
      projectIds: new Set([projectId]),
      chapters: { [projectId]: chapterIds },
    });
  }, [annotations, chapters, projectId]);
  const annotationCount = useMemo(
    () => countNovelAnnotationsForBook(scopedAnnotations, projectId),
    [scopedAnnotations, projectId],
  );
  // 书签按当前作品 + 目录章节白名单收敛；底部按钮与抽屉页签共用。
  const scopedBookmarks = useMemo(() => {
    const chapterIds = new Set(chapters.map((item) => item.id));
    return normalizeNovelBookmarks(bookmarks, {
      projectIds: new Set([projectId]),
      chapters: { [projectId]: chapterIds },
    });
  }, [bookmarks, chapters, projectId]);
  const bookmarkCount = useMemo(
    () => countNovelBookmarksForBook(scopedBookmarks, projectId),
    [scopedBookmarks, projectId],
  );
  const currentBookmark = useMemo(
    () => (chapterId ? getNovelBookmark(scopedBookmarks, projectId, chapterId) : null),
    [scopedBookmarks, projectId, chapterId],
  );
  const bookmarkEntries = useMemo(
    () => listNovelBookBookmarks(scopedBookmarks, projectId, chapters),
    [scopedBookmarks, projectId, chapters],
  );
  // 当前章每一段的匹配摘录（快照与有效段落一致才高亮 / 显示想法条）。
  const paragraphAnnotations = useMemo(
    () =>
      paragraphs.map((paragraph, paragraphIndex) => {
        const found = getNovelAnnotation(
          scopedAnnotations,
          projectId,
          chapterId ?? "",
          paragraphIndex,
        );
        return found && annotationMatchesParagraph(found, paragraph) ? found : null;
      }),
    [paragraphs, scopedAnnotations, projectId, chapterId],
  );
  // 面板当前打开段落对应的已有摘录（匹配当前有效正文才算已有）。
  const paraExisting = useMemo(() => {
    if (!paraTarget || paraTarget.chapterId !== chapterId) return null;
    const paragraph = paragraphs[paraTarget.paraIndex];
    const found = getNovelAnnotation(
      scopedAnnotations,
      projectId,
      paraTarget.chapterId,
      paraTarget.paraIndex,
    );
    return found && annotationMatchesParagraph(found, paragraph) ? found : null;
  }, [paraTarget, chapterId, paragraphs, scopedAnnotations, projectId]);
  const readerTypography = useMemo(() => {
    const titleFontSize = novelReaderTitleFontSize(settings.fontSize);
    return {
      title: {
        fontFamily: novelReaderFontFamily(settings.fontFamily),
        fontSize: titleFontSize,
        lineHeight: Math.round(titleFontSize * 1.35),
        // 内嵌字体只带 Regular，显式 normal 避免 RN 查找不存在的 _bold 文件后回退系统字体
        fontWeight: "normal" as const,
      },
      paragraph: {
        fontFamily: novelReaderFontFamily(settings.fontFamily),
        fontSize: settings.fontSize,
        lineHeight: novelReaderLineHeight(settings.fontSize, settings.lineHeight),
      },
    };
  }, [settings]);

  activeChapterIdRef.current = activeChapter?.id ?? null;
  snapshotRef.current = {
    projectId,
    chapterId,
    scrollY: scrollYRef.current,
    findQuery,
    findIndex: activeHitIndex >= 0 ? activeHitIndex : 0,
  };

  const previousChapterIdRef = useRef<string | null>(chapterId);
  // 切章：回到顶部、收起抽屉、清掉旧命中布局；有关键词时在新章重新定位第一处命中。
  // 注意：首次进入「续读章节」时也会触发这里，但 pendingPercentRestoreRef 要保留给正文布局后恢复。
  useEffect(() => {
    if (previousChapterIdRef.current === chapterId) return;
    previousChapterIdRef.current = chapterId;
    setSheetOpen(false);
    setSettingsOpen(false);
    setParaTarget(null);
    setAnnotationDelete(null);
    setSelection(null);
    setSelectionDragging(false);
    blockOffsetsRef.current = {};
    blockHeightsRef.current = {};
    setHandoffBanner(null);
    setHandoffBannerVisible(false);
    setHandoffHighlightIndex(null);
    setVisibleParagraphIndex(0);
    ignoreProgressUntilRef.current = 0;
    lastReportedParagraphRef.current = -1;
    pendingBlockRef.current = null;
    restoreScrollPendingRef.current = null;
    pendingFindScrollRef.current = findQueryRef.current.length > 0;
    setFindIndex(0);
    scrollYRef.current = 0;
    contentHeightRef.current = 0;
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    // 从「摘录与想法」列表跳到另一章的某段：等新章正文布局后滚到该段（handleBlockLayout 触发）。
    const jumpPara = pendingParagraphJumpRef.current;
    pendingParagraphJumpRef.current = null;
    if (jumpPara != null) pendingBlockRef.current = jumpPara;
  }, [chapterId]);

  const flushProgressNow = useCallback(() => {
    if (progressSaveTimerRef.current) {
      clearTimeout(progressSaveTimerRef.current);
      progressSaveTimerRef.current = null;
    }
    const id = progressChapterIdRef.current;
    if (!progressInitializedRef.current || !id) return;
    void setNovelReadingPosition(projectId, id, progressPercentRef.current).catch(() => undefined);
  }, [projectId]);

  const scheduleProgressPersist = useCallback(() => {
    if (progressSaveTimerRef.current) clearTimeout(progressSaveTimerRef.current);
    progressSaveTimerRef.current = setTimeout(() => {
      progressSaveTimerRef.current = null;
      const id = progressChapterIdRef.current;
      if (!progressInitializedRef.current || !id) return;
      void setNovelReadingPosition(projectId, id, progressPercentRef.current).catch(() => undefined);
    }, PROGRESS_SAVE_DELAY_MS);
  }, [projectId]);

  const persistProgressOnUnmount = useCallback(() => {
    if (progressSaveTimerRef.current) {
      clearTimeout(progressSaveTimerRef.current);
      progressSaveTimerRef.current = null;
    }
    const id = progressChapterIdRef.current;
    if (!progressInitializedRef.current || !id) return;
    void setNovelReadingPosition(projectId, id, progressPercentRef.current).catch(() => undefined);
  }, [projectId]);

  useEffect(
    () => () => {
      persistProgressOnUnmount();
    },
    [persistProgressOnUnmount],
  );

  const captureProgress = useCallback(
    (offsetY: number, contentHeight?: number, viewportHeight?: number) => {
      const activeId = activeChapterIdRef.current;
      if (!activeId || activeId !== chapterIdRef.current) return;
      const height = contentHeight ?? contentHeightRef.current;
      const viewport = viewportHeight ?? viewportHeightRef.current;
      if (!(height > 0) || !(viewport > 0)) return;
      const pct = normalizeNovelProgressPercent(novelScrollRatio(offsetY, height, viewport));
      progressChapterIdRef.current = activeId;
      progressPercentRef.current = pct;
      progressInitializedRef.current = true;
      setProgressPercent((prev) => (prev === pct ? prev : pct));
      scheduleProgressPersist();
    },
    [scheduleProgressPersist],
  );

  // 恢复待处理的初始滚动（搜索返回的像素位置 / 续读的章内比例），并立即重算进度。
  const tryRestorePendingScroll = useCallback(
    (contentHeight: number) => {
      const activeId = activeChapterIdRef.current;
      if (!activeId || activeId !== chapterIdRef.current) return false;
      const viewport = viewportHeightRef.current;
      if (!(viewport > 0) || !(contentHeight > 0)) return false;
      const pendingPercent = pendingPercentRestoreRef.current;
      const pendingY = restoreScrollPendingRef.current;
      if (pendingPercent == null && pendingY == null) return false;
      pendingPercentRestoreRef.current = null;
      restoreScrollPendingRef.current = null;
      pendingFindScrollRef.current = false;
      pendingBlockRef.current = null;
      const target =
        pendingPercent != null
          ? novelScrollOffsetForPercent(pendingPercent, contentHeight, viewport)
          : Math.max(0, pendingY as number);
      scrollYRef.current = target;
      snapshotRef.current = { ...snapshotRef.current, scrollY: target };
      scrollRef.current?.scrollTo({ y: target, animated: false });
      captureProgress(target, contentHeight, viewport);
      return true;
    },
    [captureProgress],
  );

  const handleScroll = useCallback(
    (event: NativeScrollEvent) => {
      const y = Math.max(0, event.contentOffset.y);
      scrollYRef.current = y;
      snapshotRef.current = { ...snapshotRef.current, scrollY: y };
      const height = event.contentSize?.height ?? contentHeightRef.current;
      const viewport = event.layoutMeasurement?.height ?? viewportHeightRef.current;
      if (height > 0) contentHeightRef.current = height;
      if (viewport > 0) viewportHeightRef.current = viewport;
      captureProgress(y, height, viewport);

      if (paragraphs.length > 0 && viewport > 0) {
        let candidate = paragraphs.length - 1;
        for (let index = 0; index < paragraphs.length; index += 1) {
          const top = blockOffsetsRef.current[index] ?? 0;
          const blockHeight = blockHeightsRef.current[index] ?? 0;
          if (top + blockHeight > y + 12 && top < y + viewport - 12) {
            candidate = index;
            break;
          }
        }
        setVisibleParagraphIndex((current) => (current === candidate ? current : candidate));
      }
    },
    [captureProgress, paragraphs.length],
  );

  const handleContentSizeChange = useCallback(
    (_width: number, height: number) => {
      contentHeightRef.current = height;
      if (tryRestorePendingScroll(height)) return;
      captureProgress(scrollYRef.current, height, viewportHeightRef.current);
    },
    [captureProgress, tryRestorePendingScroll],
  );

  const handleViewportLayout = useCallback(
    (event: LayoutChangeEvent) => {
      viewportHeightRef.current = event.nativeEvent.layout.height;
      const height = contentHeightRef.current;
      if (height > 0 && tryRestorePendingScroll(height)) return;
      captureProgress(scrollYRef.current, height, event.nativeEvent.layout.height);
    },
    [captureProgress, tryRestorePendingScroll],
  );

  const scrollToFindBlock = useCallback(
    (block: number, animated: boolean) => {
      const offset = blockOffsetsRef.current[block];
      if (offset == null) {
        pendingBlockRef.current = block;
        return;
      }
      pendingBlockRef.current = null;
      pendingFindScrollRef.current = false;
      pendingPercentRestoreRef.current = null;
      const target = Math.max(0, offset - 64);
      scrollYRef.current = target;
      snapshotRef.current = { ...snapshotRef.current, scrollY: target };
      scrollRef.current?.scrollTo({ y: target, animated });
      if (contentHeightRef.current > 0 && viewportHeightRef.current > 0) {
        captureProgress(target, contentHeightRef.current, viewportHeightRef.current);
      }
    },
    [captureProgress],
  );

  const scrollToParagraphIndex = useCallback(
    (index: number, animated = true) => {
      if (!Number.isInteger(index) || index < 0) return;
      const offset = blockOffsetsRef.current[index];
      if (offset == null) {
        // 章节尚未布局 / 段落切换：等 onLayout 后由 handleBlockLayout 兜底。
        pendingLocateParaRef.current = index;
        setHighlightPara(index);
        return;
      }
      pendingLocateParaRef.current = null;
      const target = Math.max(0, offset - 72);
      scrollYRef.current = target;
      snapshotRef.current = { ...snapshotRef.current, scrollY: target };
      scrollRef.current?.scrollTo({ y: target, animated });
      if (contentHeightRef.current > 0 && viewportHeightRef.current > 0) {
        captureProgress(target, contentHeightRef.current, viewportHeightRef.current);
      }
      setHighlightPara(index);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => setHighlightPara(null), 2600);
    },
    [captureProgress],
  );

  const handleBlockLayout = useCallback(
    (block: number, event: LayoutChangeEvent) => {
      blockOffsetsRef.current[block] = event.nativeEvent.layout.y;
      blockHeightsRef.current[block] = event.nativeEvent.layout.height;
      if (pendingBlockRef.current === block) scrollToFindBlock(block, false);
      if (pendingLocateParaRef.current === block) scrollToParagraphIndex(block, false);
    },
    [scrollToFindBlock, scrollToParagraphIndex],
  );

  // 切章后段落序号失效：清掉定位高亮与待滚动序号。
  useEffect(() => {
    pendingLocateParaRef.current = null;
    setHighlightPara(null);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
  }, [chapterId]);

  const handleReadAloudIndexChange = useCallback(
    (nextIndex: number) => {
      scrollToParagraphIndex(nextIndex, true);
    },
    [scrollToParagraphIndex],
  );

  const readAloud = useReaderReadAloud({
    paragraphs,
    onIndexChange: handleReadAloudIndexChange,
    onError: () => showToast("朗读中断，请稍后重试", "warn"),
  });

  // 切章 / 离开阅读页时停止系统 TTS，并清除朗读状态。
  useEffect(() => {
    readAloud.exit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);

  // I：段落滚动变化节流上报。percent 按「当前段序号 + 1 / 总段数」的整数百分比。
  useEffect(() => {
    if (!chapterId || paragraphs.length === 0) return;
    if (Date.now() < ignoreProgressUntilRef.current) {
      lastReportedParagraphRef.current = visibleParagraphIndex;
      return;
    }
    if (lastReportedParagraphRef.current === visibleParagraphIndex) return;

    const timer = setTimeout(() => {
      const paragraphIndex = Math.max(
        0,
        Math.min(visibleParagraphIndex, paragraphs.length - 1),
      );
      lastReportedParagraphRef.current = paragraphIndex;
      const percent = Math.round(((paragraphIndex + 1) / paragraphs.length) * 100);
      void reportNovelProgress(projectId, {
        chapterId,
        chapterTitle: displayTitle,
        paragraphIndex,
        mode: "read",
        percent,
      }).catch(() => undefined);
    }, 450);

    return () => clearTimeout(timer);
  }, [
    chapterId,
    displayTitle,
    paragraphs.length,
    projectId,
    visibleParagraphIndex,
  ]);

  // I：消费 C 写入的接力目标；消费后立即清除，避免再次进入重复定位。
  useEffect(() => {
    if (!chapterId || paragraphs.length === 0) return;
    const target = consumePendingHandoffTarget(projectId, chapterId);
    if (!target) return;

    const rawIndex = Number(target.paragraphIndex);
    const paragraphIndex = Number.isFinite(rawIndex)
      ? Math.max(0, Math.min(Math.trunc(rawIndex), paragraphs.length - 1))
      : 0;

    setHandoffBanner({
      paragraphIndex,
      source: target.source,
      mode: target.mode,
    });
    setHandoffBannerVisible(true);
    setHandoffHighlightIndex(paragraphIndex);
    ignoreProgressUntilRef.current = Date.now() + 900;
    lastReportedParagraphRef.current = paragraphIndex;
    scrollToParagraphIndex(paragraphIndex, true);
  }, [
    chapterId,
    paragraphs.length,
    projectId,
    scrollToParagraphIndex,
  ]);

  const handleOpenReadAloud = useCallback(() => {
    if (paragraphs.length === 0) {
      showToast("本章暂无正文可朗读", "warn");
      return;
    }
    void readAloud.start(visibleParagraphIndex);
  }, [paragraphs.length, readAloud.start, showToast, visibleParagraphIndex]);

  // 新进入的查找词 / 翻章保留的关键词：内容布局完成后滚到第一处命中。
  useEffect(() => {
    if (!pendingFindScrollRef.current) return;
    if (restoreScrollPendingRef.current != null) return;
    if (!activeChapter) return;
    if (activeHitIndex < 0 || activeBlock == null) {
      pendingFindScrollRef.current = false;
      return;
    }
    scrollToFindBlock(activeBlock, false);
  }, [activeChapter, activeBlock, activeHitIndex, scrollToFindBlock]);

  // 正文完成渲染后的兜底恢复（onContentSizeChange 之外的保险）。
  useEffect(() => {
    if (!activeChapter) return;
    if (restoreScrollPendingRef.current == null && pendingPercentRestoreRef.current == null) return;
    const timer = setTimeout(() => {
      const height = contentHeightRef.current;
      if (height > 0) tryRestorePendingScroll(height);
    }, 0);
    return () => clearTimeout(timer);
  }, [activeChapter, tryRestorePendingScroll]);

  const stepHit = useCallback(
    (delta: number) => {
      if (findInfo.total <= 0) return;
      const nextIndex = wrapNovelHitIndex(activeHitIndex + delta, findInfo.total);
      setFindIndex(nextIndex);
      const block = findInfo.hitBlocks[nextIndex];
      if (block == null) return;
      pendingFindScrollRef.current = false;
      scrollToFindBlock(block, true);
    },
    [activeHitIndex, findInfo, scrollToFindBlock],
  );

  const closeFind = useCallback(() => {
    setFindQuery("");
    setFindIndex(0);
    pendingFindScrollRef.current = false;
    pendingBlockRef.current = null;
  }, []);

  const handleBack = useCallback(() => {
    flushProgressNow();
    if (onBack) onBack();
    else nav.back();
  }, [flushProgressNow, nav, onBack]);

  const clearSelection = useCallback(() => {
    setSelection(null);
    setSelectionDragging(false);
  }, []);

  // 点目录 / 上一章 / 下一章：显式切章从章首开始，并先落盘上一章进度。
  const changeChapter = useCallback(
    (id: string) => {
      if (id === chapterIdRef.current) {
        setSheetOpen(false);
        return;
      }
      flushProgressNow();
      progressChapterIdRef.current = id;
      progressPercentRef.current = 0;
      progressInitializedRef.current = true;
      pendingPercentRestoreRef.current = null;
      restoreScrollPendingRef.current = null;
      setProgressPercent(0);
      setSettingsOpen(false);
      setSheetOpen(false);
      setParaTarget(null);
      setAnnotationDelete(null);
      setChapterId(id);
      void setNovelReadingPosition(projectId, id, 0).catch(() => undefined);
    },
    [flushProgressNow, projectId],
  );

  const openToc = useCallback(() => {
    clearSelection();
    setSettingsOpen(false);
    setSheetTab("toc");
    setSheetOpen(true);
  }, [clearSelection]);

  const openSettings = useCallback(() => {
    clearSelection();
    setSheetOpen(false);
    setSettingsOpen(true);
  }, [clearSelection]);

  const applySettings = useCallback((next: NovelReaderSettings) => {
    const normalized = normalizeNovelReaderSettings(next);
    setSettings(normalized);
    void setNovelReaderSettings(normalized).catch(() => undefined);
  }, []);

  const resetSettings = useCallback(() => {
    setSettings(DEFAULT_NOVEL_READER_SETTINGS);
    void setNovelReaderSettings(DEFAULT_NOVEL_READER_SETTINGS).catch(() => undefined);
    showToast("已恢复默认阅读设置");
  }, [showToast]);

  const openSearch = useCallback(() => {
    flushProgressNow();
    setSettingsOpen(false);
    setSheetOpen(false);
    nav.push("novel_search", undefined, undefined, undefined, { projectId });
  }, [flushProgressNow, nav, projectId]);

  const openEditor = useCallback(
    (reviewIssue?: CompanionReviewIssue | null) => {
      if (!chapterId) return;
      flushProgressNow();
      clearSelection();
      // 进入编辑器前清空查找条：草稿与原稿错位，避免命中高亮跟着草稿走。
      closeFind();
      nav.push("novel_editor", undefined, undefined, undefined, {
        projectId,
        chapterId,
        novelReviewIssueId: reviewIssue?.id,
        novelReviewIssueTitle: reviewIssue?.title,
        novelReviewEvidence: reviewIssue?.evidence,
        novelReviewSuggestion: reviewIssue?.suggestedAction,
      });
    },
    [chapterId, clearSelection, closeFind, flushProgressNow, nav, projectId],
  );

  // 从审校面板进编辑器：关闭面板并携带意见上下文。
  const handleEditIssue = useCallback(
    (issue: CompanionReviewIssue) => {
      setReviewOpen(false);
      openEditor(issue);
    },
    [openEditor],
  );

  // 审校意见定位：优先 paragraphIndex，否则按 evidence 兜底；找不到给明确提示。
  const handleLocateIssue = useCallback(
    (issue: CompanionReviewIssue) => {
      setReviewOpen(false);
      const index = locateReviewParagraph(issue, paragraphs);
      if (index < 0) {
        showToast("当前章节正文里没有定位到这条意见的原文", "warn");
        return;
      }
      scrollToParagraphIndex(index);
    },
    [paragraphs, scrollToParagraphIndex, showToast],
  );

  // 设定条目定位：按名称 / 别名在本章正文查找。
  const handleLocateEntry = useCallback(
    (entry: CompanionEntry) => {
      setSettingOpen(false);
      const keywords = [entry.name, ...entry.aliases].filter(Boolean);
      const index = paragraphs.findIndex((paragraph) =>
        keywords.some((keyword) => paragraph.includes(keyword)),
      );
      if (index < 0) {
        showToast(`本章正文未提及「${entry.name}」`, "warn");
        return;
      }
      scrollToParagraphIndex(index);
    },
    [paragraphs, scrollToParagraphIndex, showToast],
  );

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

  const handleAckReviewSeen = useCallback(async () => {
    if (!companion) return;
    const seeded = buildReviewSeen(companion.reviewIssues);
    setReviewSeen(seeded);
    try {
      await saveNovelReviewSeen(projectId, seeded);
    } catch {
      // 仅本机已读状态写失败，不影响查看意见；下次仍会提示。
    }
  }, [companion, projectId]);

  // 打开发审校面板前刷新 outbox 关联（从编辑器发送返回后状态可即时更新）。
  const refreshReturnedIssueIds = useCallback(async () => {
    try {
      const outbox = await getNovelDraftOutbox();
      const ids = new Set<string>();
      const book = outbox?.[projectId];
      if (book) {
        for (const record of Object.values(book)) {
          for (const issueId of record.reviewIssueIds ?? []) ids.add(issueId);
        }
      }
      setReturnedIssueIds(ids);
    } catch {
      // 保留旧集合。
    }
  }, [projectId]);

  const openReviewSheet = useCallback(() => {
    setReviewFocusId(null);
    setReviewOpen(true);
    void refreshReturnedIssueIds();
  }, [refreshReturnedIssueIds]);

  const openReviewIssue = useCallback(
    (issueId: string) => {
      setReviewFocusId(issueId);
      setReviewOpen(true);
      void refreshReturnedIssueIds();
    },
    [refreshReturnedIssueIds],
  );

  const confirmRestore = useCallback(async () => {
    if (!chapterId) return;
    try {
      await deleteNovelEditDraft(projectId, chapterId);
      setDraft(null);
      setRestoreOpen(false);
      showToast("已还原为电脑原稿");
    } catch (restoreError) {
      showToast(`本机存储不可用，未能还原原稿：${describeError(restoreError)}`, "danger");
    }
  }, [chapterId, projectId, showToast]);

  // ── 摘录与想法（仅本机 kv；不写原稿、不入同步） ─────────────────────────────

  // 目录抽屉「摘录与想法」页签的列表：仅在该页签打开时读取草稿与相关章节正文，按有效正文判定「原段落已变化」。
  useEffect(() => {
    if (!sheetOpen || sheetTab !== "notes") return;
    let cancelled = false;
    (async () => {
      try {
        const bookStore = scopedAnnotations[projectId] ?? {};
        const annotatedChapterIds = Object.keys(bookStore);
        const effective: Record<string, { title: string; paragraphs: string[] }> = {};
        if (annotatedChapterIds.length > 0) {
          const draftsMap = await getNovelEditDrafts();
          const bookDrafts = draftsMap[projectId] ?? {};
          for (const id of annotatedChapterIds) {
            const chapterDraft = bookDrafts[id];
            if (chapterDraft) {
              effective[id] = {
                title: chapterDraft.title,
                paragraphs: splitNovelDraftParagraphs(chapterDraft.content),
              };
              continue;
            }
            if (id === activeChapter?.id) {
              effective[id] = { title: activeChapter.title, paragraphs };
              continue;
            }
            const data = await getNovelChapter(id);
            if (data) {
              effective[id] = { title: data.title, paragraphs: splitNovelParagraphs(data.content) };
            }
          }
        }
        if (cancelled) return;
        setNotesEntries(listNovelBookAnnotations(scopedAnnotations, projectId, chapters, effective));
      } catch {
        if (!cancelled) setNotesEntries([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sheetOpen, sheetTab, scopedAnnotations, projectId, chapters, version, activeChapter, paragraphs]);

  const handleNoteChange = useCallback((note: string) => {
    annotationNoteRef.current = note;
  }, []);

  // 打开搜索命中高亮时收起划词选区，关闭查找后不残留旧选区。
  useEffect(() => {
    if (findQuery && selection) {
      setSelection(null);
      setSelectionDragging(false);
    }
  }, [findQuery, selection]);

  const handleSelectionChange = useCallback(
    (paraIndex: number, range: { start: number; end: number }) => {
      if (!chapterId) return;
      setSelection((previous) => {
        if (
          previous &&
          previous.chapterId === chapterId &&
          previous.paraIndex === paraIndex &&
          previous.start === range.start &&
          previous.end === range.end
        ) {
          return previous;
        }
        return { chapterId, paraIndex, start: range.start, end: range.end };
      });
    },
    [chapterId],
  );

  const handleCopySelection = useCallback(
    async (paraIndex: number, start: number, end: number) => {
      const paragraph = paragraphs[paraIndex] ?? "";
      const text = paragraph.slice(Math.max(0, start), Math.min(paragraph.length, end)).trim();
      if (!text) return;
      try {
        await writeClipboard(text);
        clearSelection();
        showToast("已复制选中文字");
      } catch (copyError) {
        showToast(`复制失败：${describeError(copyError)}`, "danger", "top");
      }
    },
    [clearSelection, paragraphs, showToast],
  );

  const handleExtractSelection = useCallback(
    (paraIndex: number, start: number, end: number) => {
      if (!chapterId) return;
      const paragraph = paragraphs[paraIndex] ?? "";
      const rawSlice = paragraph.slice(Math.max(0, start), Math.min(paragraph.length, end));
      const excerpt = normalizeAnnotationExcerpt(rawSlice);
      if (!excerpt) {
        showToast("所选文字为空，换一段再试试", "warn", "top");
        return;
      }
      const existing = getNovelAnnotation(scopedAnnotations, projectId, chapterId, paraIndex);
      const matching = existing && annotationMatchesParagraph(existing, paragraph) ? existing : null;
      annotationNoteRef.current = matching ? matching.note : "";
      setSheetOpen(false);
      setSettingsOpen(false);
      setSelection(null);
      setSelectionDragging(false);
      setParaTarget({
        chapterId,
        paraIndex,
        excerpt,
        initialMode: "free",
        reselectStart: Math.max(0, start),
        reselectEnd: Math.min(paragraph.length, end),
        source: "free",
      });
    },
    [chapterId, paragraphs, projectId, scopedAnnotations, showToast],
  );

  const openParaSheet = useCallback(
    (paraIndex: number) => {
      if (!chapterId) return;
      // 选区激活时点正文其它位置只清选区，不误弹面板（原型 v2.0）。
      if (selection) {
        clearSelection();
        return;
      }
      const paragraph = paragraphs[paraIndex];
      if (paragraph === undefined) return;
      const fullExcerpt = normalizeAnnotationExcerpt(paragraph);
      if (!fullExcerpt) return;
      const existing = getNovelAnnotation(scopedAnnotations, projectId, chapterId, paraIndex);
      const matching = existing && annotationMatchesParagraph(existing, paragraph) ? existing : null;
      annotationNoteRef.current = matching ? matching.note : "";
      setSheetOpen(false);
      setSettingsOpen(false);
      setParaTarget({
        chapterId,
        paraIndex,
        excerpt: matching ? matching.excerpt : fullExcerpt,
        source: "tap",
      });
    },
    [chapterId, clearSelection, paragraphs, projectId, scopedAnnotations, selection],
  );

  const closeParaSheet = useCallback(() => {
    setParaTarget(null);
    setAnnotationDelete(null);
    annotationNoteRef.current = "";
  }, []);

  const handleRequestReselect = useCallback(() => {
    const target = paraTarget;
    if (!target) return;
    if (target.reselectStart != null && target.reselectEnd != null) {
      setSelection({
        chapterId: target.chapterId,
        paraIndex: target.paraIndex,
        start: target.reselectStart,
        end: target.reselectEnd,
      });
      setSelectionDragging(false);
    }
    setParaTarget(null);
    setAnnotationDelete(null);
    annotationNoteRef.current = "";
  }, [paraTarget]);

  const handleSaveAnnotation = useCallback(
    async (noteInput: string, excerptInput: string) => {
      if (!paraTarget) return;
      const note = normalizeAnnotationNote(noteInput);
      if (note.length > ANNOTATION_NOTE_MAX) {
        showToast(`想法最多 ${ANNOTATION_NOTE_MAX} 字`, "warn", "top");
        return;
      }
      const excerpt = normalizeAnnotationExcerpt(excerptInput);
      if (!excerpt) {
        showToast("摘录不能为空", "warn", "top");
        return;
      }
      if (excerpt.length > ANNOTATION_EXCERPT_MAX) {
        showToast(`摘录最多 ${ANNOTATION_EXCERPT_MAX} 字`, "warn", "top");
        return;
      }
      try {
        const next = await saveNovelAnnotation(projectId, paraTarget.chapterId, paraTarget.paraIndex, {
          excerpt,
          note,
          savedAt: Date.now(),
        });
        // 只有写盘成功才更新内存态并关闭面板；失败保留面板与输入（见 catch）。
        setAnnotations(next);
        setParaTarget(null);
        setSelection(null);
        setSelectionDragging(false);
        annotationNoteRef.current = "";
        showToast(note ? "想法已保存在本机" : "摘录已保存在本机");
      } catch {
        showToast("本机存储不可用，摘录未保存", "danger", "top");
      }
    },
    [closeParaSheet, paraTarget, projectId, showToast],
  );

  const askDeleteAnnotationFromSheet = useCallback(() => {
    if (!paraTarget) return;
    setAnnotationDelete({
      chapterId: paraTarget.chapterId,
      paraIndex: paraTarget.paraIndex,
      from: "sheet",
    });
  }, [paraTarget]);

  const askDeleteAnnotationFromList = useCallback((entry: NovelAnnotationListEntry) => {
    setAnnotationDelete({ chapterId: entry.chapterId, paraIndex: entry.paraIndex, from: "list" });
  }, []);

  const cancelDeleteAnnotation = useCallback(() => {
    if (annotationDeleting) return;
    setAnnotationDelete(null);
  }, [annotationDeleting]);

  const confirmDeleteAnnotation = useCallback(async () => {
    const target = annotationDelete;
    if (!target) return;
    setAnnotationDeleting(true);
    try {
      const next = await deleteNovelAnnotation(projectId, target.chapterId, target.paraIndex);
      setAnnotations(next);
      setAnnotationDelete(null);
      if (target.from === "sheet") {
        setParaTarget(null);
        annotationNoteRef.current = "";
      }
      showToast("已删除摘录");
    } catch {
      // 写盘失败：回到面板（保留未保存输入）或列表（保留原摘录），不假装删除成功。
      setAnnotationDelete(null);
      showToast("本机存储不可用，未能删除摘录", "danger", "top");
    } finally {
      setAnnotationDeleting(false);
    }
  }, [annotationDelete, projectId, showToast]);

  const jumpToAnnotation = useCallback(
    (entry: NovelAnnotationListEntry) => {
      if (entry.stale) {
        showToast("原段落已变化，摘录仍保留在列表", "info", "top");
        return;
      }
      setSheetOpen(false);
      setSettingsOpen(false);
      closeFind();
      if (entry.chapterId === chapterIdRef.current) {
        pendingBlockRef.current = entry.paraIndex;
        scrollToFindBlock(entry.paraIndex, true);
        return;
      }
      pendingParagraphJumpRef.current = entry.paraIndex;
      changeChapter(entry.chapterId);
    },
    [changeChapter, closeFind, scrollToFindBlock, showToast],
  );

  const deleteChapterNo = useMemo(() => {
    if (!annotationDelete) return 1;
    const found = chapters.findIndex((item) => item.id === annotationDelete.chapterId);
    return found >= 0 ? found + 1 : 1;
  }, [annotationDelete, chapters]);

  // ── 书签与章节标记（仅本机 kv） ────────────────────────────────────────────
  const handleToggleBookmark = useCallback(async () => {
    if (!chapterId) return;
    try {
      if (currentBookmark) {
        const next = await deleteNovelBookmark(projectId, chapterId);
        setBookmarks(next);
        showToast("已移除书签");
        return;
      }
      const next = await saveNovelBookmark(
        projectId,
        chapterId,
        normalizeNovelProgressPercent(progressPercent) ?? 0,
      );
      setBookmarks(next);
      showToast("已添加书签");
    } catch (bookmarkError) {
      showToast(`本机存储不可用，未能保存书签：${describeError(bookmarkError)}`, "danger", "top");
    }
  }, [chapterId, currentBookmark, progressPercent, projectId, showToast]);

  const askDeleteBookmark = useCallback((entry: NovelBookmarkListEntry) => {
    setBookmarkDelete(entry);
  }, []);

  const cancelDeleteBookmark = useCallback(() => {
    if (bookmarkDeleting) return;
    setBookmarkDelete(null);
  }, [bookmarkDeleting]);

  const confirmDeleteBookmark = useCallback(async () => {
    const target = bookmarkDelete;
    if (!target) return;
    setBookmarkDeleting(true);
    try {
      const next = await deleteNovelBookmark(projectId, target.chapterId);
      setBookmarks(next);
      setBookmarkDelete(null);
      showToast("已删除书签");
    } catch (bookmarkError) {
      setBookmarkDelete(null);
      showToast(`本机存储不可用，未能删除书签：${describeError(bookmarkError)}`, "danger", "top");
    } finally {
      setBookmarkDeleting(false);
    }
  }, [bookmarkDelete, projectId, showToast]);

  const jumpToBookmark = useCallback(
    (entry: NovelBookmarkListEntry) => {
      const pct = normalizeNovelProgressPercent(entry.percent) ?? 0;
      setSheetOpen(false);
      setSettingsOpen(false);
      setParaTarget(null);
      setAnnotationDelete(null);
      clearSelection();
      closeFind();
      if (entry.chapterId === chapterIdRef.current) {
        progressChapterIdRef.current = entry.chapterId;
        progressPercentRef.current = pct;
        setProgressPercent(pct);
        const height = contentHeightRef.current;
        const viewport = viewportHeightRef.current;
        if (height > 0 && viewport > 0) {
          const target = novelScrollOffsetForPercent(pct, height, viewport);
          scrollYRef.current = target;
          snapshotRef.current = { ...snapshotRef.current, scrollY: target };
          scrollRef.current?.scrollTo({ y: target, animated: true });
          captureProgress(target, height, viewport);
        } else {
          pendingPercentRestoreRef.current = pct;
        }
        showToast(`已跳回书签 · ${formatChapterNo(entry.chapterNo)} ${entry.percentText}`);
        return;
      }
      flushProgressNow();
      progressChapterIdRef.current = entry.chapterId;
      progressPercentRef.current = pct;
      progressInitializedRef.current = true;
      pendingPercentRestoreRef.current = pct;
      pendingParagraphJumpRef.current = null;
      setProgressPercent(pct);
      setChapterId(entry.chapterId);
      void setNovelReadingPosition(projectId, entry.chapterId, pct).catch(() => undefined);
      showToast(`已跳回书签 · ${formatChapterNo(entry.chapterNo)} ${entry.percentText}`);
    },
    [captureProgress, clearSelection, closeFind, flushProgressNow, projectId, showToast],
  );

  // ── 摘录 Markdown 导出与分享（v1.9） ───────────────────────────────────────
  const openExport = useCallback(() => {
    if (!project) return;
    setSheetOpen(false);
    setExportData(buildNovelBookExport(project.name, notesEntries, Date.now()));
    setExportOpen(true);
  }, [notesEntries, project]);

  const closeExport = useCallback(() => {
    setExportOpen(false);
    setSheetOpen(true);
    setSheetTab("notes");
  }, []);

  const handleCopyExport = useCallback(async () => {
    if (!exportData || exportData.empty) return;
    try {
      await writeClipboard(exportData.markdown);
      showToast("Markdown 已复制");
    } catch (copyError) {
      showToast(`复制失败：${describeError(copyError)}`, "danger", "top");
    }
  }, [exportData, showToast]);

  const handleShareExport = useCallback(async () => {
    if (!exportData || exportData.empty || !project) return;
    try {
      await shareOutText(exportData.markdown, `《${project.name}》摘录与想法`);
    } catch (shareError) {
      showToast(`打开分享面板失败：${describeError(shareError)}`, "danger", "top");
    }
  }, [exportData, project, showToast]);

  const headerBar = (
    <View style={styles.topBar}>
      <BackButton onPress={handleBack} label="返回目录" />
      <View style={styles.topTitle}>
        <Text style={[styles.topBook, { color: tokens.textSoft }]} numberOfLines={1}>
          {project?.name ?? ""}
        </Text>
        <View style={styles.topChapterRow}>
          <Text style={[styles.topChapter, { color: tokens.muted }]} numberOfLines={1}>
            {chapterId ? formatChapterNo(currentNo) : ""}
          </Text>
          <View style={styles.deviceStatus} accessibilityLabel="当前阅读位置保存在本机">
            <AppIcon name="smartphone" size={11} color={tokens.faint} />
            <Text style={[styles.deviceStatusText, { color: tokens.faint }]} numberOfLines={1}>
              本机
            </Text>
          </View>
        </View>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={paragraphs.length === 0 ? "本章暂无正文可朗读" : "听稿"}
        accessibilityState={{ disabled: paragraphs.length === 0 }}
        onPress={handleOpenReadAloud}
        hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
        style={({ pressed }) => [
          styles.listenButton,
          {
            backgroundColor: tokens.accentSoft,
            opacity: pressed ? 0.72 : paragraphs.length === 0 ? 0.45 : 1,
          },
        ]}
      >
        <ReadAloudEntryGlyph size={15} color={tokens.accentText} />
        <Text style={[styles.listenButtonText, { color: tokens.accentText }]}>听稿</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="设定速查"
        onPress={() => setSettingOpen(true)}
        hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
        style={({ pressed }) => [styles.settingIconButton, { opacity: pressed ? 0.55 : 1 }]}
      >
        <AppIcon name="book-open" size={19} color={tokens.text} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="搜索本书"
        onPress={openSearch}
        hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
        style={({ pressed }) => [styles.readerSearchButton, { opacity: pressed ? 0.55 : 1 }]}
      >
        <AppIcon name="search" size={20} color={tokens.text} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="编辑本章"
        onPress={() => openEditor()}
        hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
        style={({ pressed }) => [styles.readerSearchButton, { opacity: pressed ? 0.55 : 1 }]}
      >
        <AppIcon name="edit" size={20} color={tokens.text} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="阅读设置"
        onPress={openSettings}
        hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
        style={({ pressed }) => [
          styles.aaButton,
          {
            backgroundColor: pressed ? tokens.accentSoft : tokens.card,
            borderColor: tokens.cardBorderStrong,
          },
        ]}
      >
        <Text style={[styles.aaButtonText, { color: tokens.text }]}>Aa</Text>
      </Pressable>
      {chapters.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开目录"
          onPress={openToc}
          style={({ pressed }) => [
            styles.tocButton,
            {
              backgroundColor: tokens.card,
              borderColor: tokens.cardBorder,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <AppIcon name="list" size={17} color={tokens.accentText} />
          <Text style={[styles.tocButtonText, { color: tokens.accentText }]}>目录</Text>
        </Pressable>
      ) : null}
    </View>
  );

  if (metaLoading) {
    return (
      <View style={styles.container}>
        {headerBar}
        <ActivityIndicator style={styles.loading} color={tokens.accent} />
      </View>
    );
  }

  if (missing || !project) {
    return (
      <View style={styles.container}>
        <View style={styles.topBar}>
          <BackButton onPress={handleBack} label="返回目录" />
          <View style={styles.topTitle} />
        </View>
        <View style={styles.centerWrap}>
          <Text style={[styles.centerTitle, { color: tokens.text }]}>这本小说已不在书架上</Text>
          <Text style={[styles.centerHint, { color: tokens.muted }]}>
            可能已在电脑端移出小说空间，返回书架看看其它作品。
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={handleBack}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Text style={[styles.primaryButtonText, { color: tokens.onAccent }]}>返回书架</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (chapters.length === 0 || !chapterId) {
    return (
      <View style={styles.container}>
        {headerBar}
        <View style={styles.centerWrap}>
          <Text style={[styles.centerTitle, { color: tokens.text }]}>这本小说还没有章节</Text>
          <Text style={[styles.centerHint, { color: tokens.muted }]}>
            在电脑端写好的章节，同步后会出现在这里。
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {headerBar}

      {findQuery ? (
        <View
          style={[
            styles.findBar,
            { backgroundColor: tokens.accentWash, borderBottomColor: tokens.separator },
          ]}
          accessibilityLabel={`搜索命中：${findQuery}`}
        >
          <AppIcon name="search" size={15} color={tokens.accentText} />
          <Text style={[styles.findTerm, { color: tokens.accentText }]} numberOfLines={1}>
            “{findQuery}”
          </Text>
          <Text
            style={[
              styles.findCount,
              { color: findInfo.total > 0 ? tokens.accentText : tokens.muted },
            ]}
            numberOfLines={1}
          >
            {findInfo.total > 0 ? `${activeHitIndex + 1} / ${findInfo.total}` : "本章无匹配"}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="上一处命中"
            accessibilityState={{ disabled: findInfo.total < 2 }}
            disabled={findInfo.total < 2}
            onPress={() => stepHit(-1)}
            hitSlop={{ left: 2, right: 2 }}
            style={({ pressed }) => [
              styles.findButton,
              { opacity: findInfo.total < 2 ? 0.32 : pressed ? 0.55 : 1 },
            ]}
          >
            <AppIcon name="chevronUp" size={20} color={tokens.accentText} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="下一处命中"
            accessibilityState={{ disabled: findInfo.total < 2 }}
            disabled={findInfo.total < 2}
            onPress={() => stepHit(1)}
            hitSlop={{ left: 2, right: 2 }}
            style={({ pressed }) => [
              styles.findButton,
              { opacity: findInfo.total < 2 ? 0.32 : pressed ? 0.55 : 1 },
            ]}
          >
            <AppIcon name="chevronDown" size={20} color={tokens.accentText} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭搜索高亮"
            onPress={closeFind}
            hitSlop={{ left: 2, right: 2 }}
            style={({ pressed }) => [styles.findButton, { opacity: pressed ? 0.55 : 1 }]}
          >
            <AppIcon name="close" size={18} color={tokens.accentText} />
          </Pressable>
        </View>
      ) : null}

      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="本章阅读进度"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(progressPercent * 100) }}
        style={[styles.readerProgress, { backgroundColor: tokens.track }]}
      >
        <View
          style={[
            styles.readerProgressFill,
            {
              width: `${Math.round(progressPercent * 100)}%`,
              backgroundColor: tokens.accentFill,
            },
          ]}
        />
      </View>

      {draft ? (
        <View
          accessibilityRole="status"
          accessibilityLabel="本机草稿 · 尚未同步到电脑"
          style={[
            styles.draftBar,
            { backgroundColor: tokens.track, borderBottomColor: tokens.separator },
          ]}
        >
          <Text style={[styles.draftBarText, { color: tokens.textSoft }]} numberOfLines={1}>
            <Text style={{ fontWeight: "700", color: tokens.text }}>本机草稿</Text> · 尚未同步到电脑
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="继续编辑"
            onPress={() => openEditor()}
            hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
            style={({ pressed }) => [styles.draftBarButton, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[styles.draftBarButtonText, { color: tokens.accentText }]}>继续编辑</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="还原原稿"
            onPress={() => setRestoreOpen(true)}
            hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
            style={({ pressed }) => [styles.draftBarButton, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[styles.draftBarButtonText, { color: tokens.muted }]}>还原原稿</Text>
          </Pressable>
        </View>
      ) : null}

      {chapterReviewIssues.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            unresolvedReviewCount > 0
              ? `本章审校意见，${unresolvedReviewCount} 条待处理`
              : "本章审校意见，均已解决"
          }
          onPress={openReviewSheet}
          style={({ pressed }) => [
            styles.reviewEntryBar,
            {
              backgroundColor: tokens.accentWash,
              borderBottomColor: tokens.separator,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <AppIcon name="note" size={15} color={tokens.accentText} />
          <Text style={[styles.reviewEntryText, { color: tokens.accentText }]} numberOfLines={1}>
            审校{unresolvedReviewCount > 0 ? ` ${unresolvedReviewCount}` : ""}
          </Text>
          {resolvedReviewCount > 0 ? (
            <Text style={[styles.reviewEntryResolved, { color: tokens.muted }]} numberOfLines={1}>
              {resolvedReviewCount} 条已解决
            </Text>
          ) : null}
          {reviewUpdateCount > 0 ? (
            <View style={[styles.reviewUpdateDot, { backgroundColor: tokens.danger }]} />
          ) : null}
          <AppIcon name="chevronRight" size={15} color={tokens.accentText} />
        </Pressable>
      ) : null}

      {handoffBanner && handoffBannerVisible ? (
        <View
          accessibilityRole="status"
          accessibilityLabel="已定位到接力段落"
          style={[
            styles.handoffBanner,
            {
              backgroundColor: tokens.accentWash,
              borderBottomColor: tokens.separator,
            },
          ]}
        >
          <AppIcon name="smartphone" size={15} color={tokens.accentText} />
          <Text style={[styles.handoffBannerText, { color: tokens.accentText }]} numberOfLines={1}>
            {handoffBanner.source === "computer"
              ? `已定位到电脑阅读位置 · 第 ${handoffBanner.paragraphIndex + 1} 段`
              : `已定位到本机阅读位置 · 第 ${handoffBanner.paragraphIndex + 1} 段`}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭接力提示"
            onPress={() => setHandoffBannerVisible(false)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={({ pressed }) => [styles.handoffClose, { opacity: pressed ? 0.55 : 1 }]}
          >
            <AppIcon name="close" size={15} color={tokens.accentText} />
          </Pressable>
        </View>
      ) : null}

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          readAloud.active ? styles.scrollContentWhenReading : null,
        ]}
        showsVerticalScrollIndicator={false}
        accessibilityLabel="正文"
        scrollEnabled={!selectionDragging}
        onScroll={(event) => handleScroll(event.nativeEvent)}
        scrollEventThrottle={32}
        onContentSizeChange={handleContentSizeChange}
        onLayout={handleViewportLayout}
        onScrollBeginDrag={() => {
          if (selection) clearSelection();
        }}
      >
        <View
          style={[
            styles.readerCard,
            { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
          ]}
        >
          {error ? (
            <Text style={[styles.errorText, { color: tokens.danger }]}>读取正文失败：{error}</Text>
          ) : null}
          {chapterLoading && !activeChapter ? (
            <ActivityIndicator style={styles.chapterLoading} color={tokens.accent} />
          ) : (
            <>
              <Text style={[styles.kicker, { color: tokens.accentText }]}>
                {formatChapterNo(currentNo)}
              </Text>
              {findQuery ? (
                <NovelHighlightText
                  text={displayTitle}
                  query={findQuery}
                  startIndex={0}
                  activeIndex={activeHitIndex}
                  emphasize={false}
                  accessibilityRole="header"
                  style={[styles.chapterTitle, readerTypography.title, { color: tokens.text }]}
                  onLayout={(event) => handleBlockLayout(-1, event)}
                />
              ) : (
                <Text
                  accessibilityRole="header"
                  style={[styles.chapterTitle, readerTypography.title, { color: tokens.text }]}
                >
                  {displayTitle}
                </Text>
              )}
              <Text style={[styles.chapterMeta, { color: tokens.muted }]}>
                {draft
                  ? `${displayWords} 字 · 本机草稿，尚未同步`
                  : `${formatNovelWords(displayWords)} · ${formatNovelUpdatedAt(displayUpdatedAt, now)} 更新`}
              </Text>
              <View style={[styles.rule, { backgroundColor: tokens.separator }]} />

              {paragraphs.length === 0 ? (
                <Text style={[styles.emptyBody, { color: tokens.muted }]}>
                  {chapterLoading ? "正在载入正文…" : "这一章正文还是空的，点右上角编辑继续写。"}
                </Text>
              ) : (
                paragraphs.map((paragraph, paragraphIndex) => {
                  const annotation = paragraphAnnotations[paragraphIndex] ?? null;
                  const marked = annotation !== null;
                  const note = annotation?.note ?? "";
                  const isSpeaking =
                    readAloud.active && readAloud.index === paragraphIndex;
                  if (!findQuery) {
                    const activeSelection =
                      selection &&
                      chapterId &&
                      selection.chapterId === chapterId &&
                      selection.paraIndex === paragraphIndex
                        ? { start: selection.start, end: selection.end }
                        : null;
                    const paraIssue = issueParagraphMap.get(paragraphIndex) ?? null;
                    const isSpeaking =
                      readAloud.active && readAloud.index === paragraphIndex;
                    const isHandoffLocated = handoffHighlightIndex === paragraphIndex;
                    const paraHighlighted =
                      highlightPara === paragraphIndex || isHandoffLocated;
                    return (
                      <View
                        key={`${chapterId}-${paragraphIndex}`}
                        style={[
                          styles.paragraphRow,
                          paraHighlighted
                            ? {
                                backgroundColor: tokens.accentSoft,
                                borderRadius: radius.row,
                                borderLeftWidth: 3,
                                borderLeftColor: tokens.accentFill,
                              }
                            : null,
                          isSpeaking ? styles.readAloudParagraph : null,
                        ]}
                      >
                        <View style={styles.paragraphMain}>
                          <NovelSelectableParagraph
                            paragraph={paragraph}
                            paragraphIndex={paragraphIndex}
                            paragraphStyle={readerTypography.paragraph}
                            annotation={annotation}
                            activeSelection={activeSelection}
                            onLayout={(event) => handleBlockLayout(paragraphIndex, event)}
                            onPressParagraph={() => openParaSheet(paragraphIndex)}
                            onClearSelection={clearSelection}
                            onSelectionChange={(range) => handleSelectionChange(paragraphIndex, range)}
                            onSelectionDraggingChange={setSelectionDragging}
                            onCopySelection={(start, end) =>
                              void handleCopySelection(paragraphIndex, start, end)
                            }
                            onExtractSelection={(start, end) =>
                              handleExtractSelection(paragraphIndex, start, end)
                            }
                          />
                        </View>
                        {paraIssue ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`第 ${paragraphIndex + 1} 段有 ${paraIssue.count} 条审校意见，点击查看`}
                            onPress={() => openReviewIssue(paraIssue.issue.id)}
                            hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
                            style={({ pressed }) => [
                              styles.issueMark,
                              {
                                backgroundColor:
                                  deriveReviewPhoneStatus(paraIssue.issue, returnedIssueIds) ===
                                  "resolved"
                                    ? tokens.track
                                    : tokens.dangerSoft,
                                opacity: pressed ? 0.65 : 1,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.issueMarkText,
                                {
                                  color:
                                    deriveReviewPhoneStatus(paraIssue.issue, returnedIssueIds) ===
                                    "resolved"
                                      ? tokens.muted
                                      : tokens.danger,
                                },
                              ]}
                            >
                              {paraIssue.count > 1 ? paraIssue.count : "!"}
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    );
                  }
                  return (
                    <View
                      key={`${chapterId}-${paragraphIndex}`}
                      style={{ marginBottom: note ? 15 : 12 }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`第 ${paragraphIndex + 1} 段，点击摘录或写想法`}
                        accessibilityHint="打开摘录与想法面板"
                        onPress={() => openParaSheet(paragraphIndex)}
                        onLayout={(event) => handleBlockLayout(paragraphIndex, event)}
                        style={({ pressed }) => [
                          styles.paragraphHit,
                          marked
                            ? [
                                styles.paragraphMarked,
                                {
                                  backgroundColor: tokens.accentSoft,
                                  borderLeftColor: tokens.accentFill,
                                },
                                note ? styles.paragraphMarkedWithNote : null,
                              ]
                            : null,
                          isSpeaking ? styles.readAloudParagraph : null,
                          pressed ? styles.paragraphPressed : null,
                        ]}
                      >
                        <NovelHighlightText
                          text={paragraph}
                          prefix="　　"
                          query={findQuery}
                          startIndex={findInfo.paragraphs[paragraphIndex]?.startIndex ?? 0}
                          activeIndex={activeHitIndex}
                          emphasize={false}
                          style={[readerTypography.paragraph, { color: tokens.text }]}
                        />
                      </Pressable>
                      {note ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`编辑这段的想法：${note}`}
                          onPress={() => openParaSheet(paragraphIndex)}
                          style={({ pressed }) => [
                            styles.noteBar,
                            {
                              backgroundColor: tokens.track,
                              borderLeftColor: tokens.accentFill,
                            },
                            pressed ? styles.paragraphPressed : null,
                          ]}
                        >
                          <AppIcon name="edit" size={13} color={tokens.muted} />
                          <Text
                            style={[styles.noteBarText, { color: tokens.textSoft }]}
                            numberOfLines={2}
                          >
                            {note}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  );
                })
              )}

              <View style={styles.endRow}>
                <View style={[styles.endLine, { backgroundColor: tokens.separator }]} />
                <Text style={[styles.endText, { color: tokens.faint }]}>本章完</Text>
                <View style={[styles.endLine, { backgroundColor: tokens.separator }]} />
              </View>
            </>
          )}
        </View>
      </ScrollView>

      <View
        style={[
          styles.bottomBar,
          {
            backgroundColor: tokens.bgAccent,
            borderTopColor: tokens.separator,
            paddingBottom: readAloud.active ? space.sm : space.sm + insets.bottom,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="上一章"
          accessibilityState={{ disabled: !previous }}
          disabled={!previous}
          onPress={() => previous && changeChapter(previous.id)}
          style={({ pressed }) => [
            styles.prevButton,
            { opacity: !previous ? 0.32 : pressed ? 0.6 : 1 },
          ]}
        >
          <AppIcon name="back" size={17} color={tokens.textSoft} />
          <Text style={[styles.bottomButtonText, { color: tokens.textSoft }]}>上一章</Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`打开目录，当前第 ${currentNo} 章，共 ${chapters.length} 章，已读 ${formatNovelProgressPercent(progressPercent)}`}
          onPress={openToc}
          style={({ pressed }) => [styles.centerButton, { opacity: pressed ? 0.7 : 1 }]}
        >
          <View style={styles.centerButtonLabel}>
            <AppIcon name="list" size={16} color={tokens.accentText} />
            <Text style={[styles.centerButtonText, { color: tokens.accentText }]}>目录</Text>
          </View>
          <Text style={[styles.progressText, { color: tokens.muted }]}>
            {currentNo} / {chapters.length} · {formatNovelProgressPercent(progressPercent)}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下一章"
          accessibilityState={{ disabled: !next }}
          disabled={!next}
          onPress={() => next && changeChapter(next.id)}
          style={({ pressed }) => [
            styles.nextButton,
            { opacity: !next ? 0.32 : pressed ? 0.6 : 1 },
          ]}
        >
          <Text style={[styles.bottomButtonText, { color: tokens.textSoft }]}>下一章</Text>
          <AppIcon name="chevronRight" size={17} color={tokens.textSoft} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={currentBookmark ? "移出书签" : "加入书签"}
          accessibilityState={{ selected: currentBookmark !== null }}
          onPress={() => void handleToggleBookmark()}
          style={({ pressed }) => [
            styles.bookmarkButton,
            {
              backgroundColor: currentBookmark ? tokens.accentSoft : "transparent",
              opacity: pressed ? 0.6 : 1,
            },
          ]}
        >
          <AppIcon
            name="star"
            size={18}
            color={currentBookmark ? tokens.accentText : tokens.muted}
          />
          <Text
            style={[
              styles.bookmarkButtonText,
              { color: currentBookmark ? tokens.accentText : tokens.muted },
            ]}
            numberOfLines={1}
          >
            {currentBookmark ? "已加书签" : "加书签"}
          </Text>
        </Pressable>
      </View>

      {readAloud.active && readAloud.status !== "idle" ? (
        <ReadAloudBar
          status={readAloud.status}
          index={readAloud.index}
          total={readAloud.total}
          rate={readAloud.rate}
          pausedHint={
            readAloud.status === "paused"
              ? "已暂停 · 继续从当前段朗读"
              : undefined
          }
          bottomInset={insets.bottom}
          onToggle={readAloud.toggle}
          onPrev={readAloud.prev}
          onNext={readAloud.next}
          onCycleRate={readAloud.cycleRate}
          onExit={readAloud.exit}
        />
      ) : null}

      <BottomSheet
        visible={sheetOpen && annotationDelete === null && bookmarkDelete === null}
        onRequestClose={() => setSheetOpen(false)}
        accessibilityLabel={
          sheetTab === "notes" ? "摘录与想法" : sheetTab === "bookmarks" ? "书签与章节标记" : "章节目录"
        }
        maxHeightRatio={0.82}
      >
        <View style={styles.sheetHead}>
          <View style={styles.sheetHeadText}>
            <Text style={[styles.sheetTitle, { color: tokens.text }]}>
              {sheetTab === "notes" ? "摘录与想法" : sheetTab === "bookmarks" ? "书签" : "目录"}
            </Text>
            <Text style={[styles.sheetSub, { color: tokens.muted }]} numberOfLines={1}>
              {sheetTab === "bookmarks"
                ? `${project.name} · ${bookmarkCount} 个书签 · 仅保存在本机`
                : `${project.name} · ${chapters.length} 章 · ${formatNovelWords(project.wordCount)}`}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              sheetTab === "notes"
                ? "关闭摘录与想法"
                : sheetTab === "bookmarks"
                  ? "关闭书签"
                  : "关闭目录"
            }
            onPress={() => setSheetOpen(false)}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={({ pressed }) => [styles.sheetClose, { opacity: pressed ? 0.6 : 1 }]}
          >
            <AppIcon name="close" size={20} color={tokens.muted} />
          </Pressable>
        </View>
        <View
          accessibilityRole="tablist"
          accessibilityLabel="目录、摘录与书签"
          style={[styles.sheetTabs, { borderBottomColor: tokens.separator }]}
        >
          <Pressable
            accessibilityRole="tab"
            accessibilityLabel="目录"
            accessibilityState={{ selected: sheetTab === "toc" }}
            onPress={() => setSheetTab("toc")}
            style={styles.sheetTab}
          >
            <Text
              style={[
                styles.sheetTabText,
                { color: sheetTab === "toc" ? tokens.accentText : tokens.muted },
              ]}
            >
              目录
            </Text>
            {sheetTab === "toc" ? (
              <View style={[styles.sheetTabLine, { backgroundColor: tokens.accentFill }]} />
            ) : null}
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityLabel={`摘录与想法${annotationCount > 0 ? `，共 ${annotationCount} 条` : ""}`}
            accessibilityState={{ selected: sheetTab === "notes" }}
            onPress={() => setSheetTab("notes")}
            style={styles.sheetTab}
          >
            <Text
              style={[
                styles.sheetTabText,
                { color: sheetTab === "notes" ? tokens.accentText : tokens.muted },
              ]}
            >
              摘录与想法
            </Text>
            {annotationCount > 0 ? (
              <View style={[styles.sheetTabCount, { backgroundColor: tokens.track }]}>
                <Text style={[styles.sheetTabCountText, { color: tokens.textSoft }]}>
                  {annotationCount}
                </Text>
              </View>
            ) : null}
            {sheetTab === "notes" ? (
              <View style={[styles.sheetTabLine, { backgroundColor: tokens.accentFill }]} />
            ) : null}
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityLabel={`书签${bookmarkCount > 0 ? `，共 ${bookmarkCount} 个` : ""}`}
            accessibilityState={{ selected: sheetTab === "bookmarks" }}
            onPress={() => setSheetTab("bookmarks")}
            style={styles.sheetTab}
          >
            <Text
              style={[
                styles.sheetTabText,
                { color: sheetTab === "bookmarks" ? tokens.accentText : tokens.muted },
              ]}
            >
              书签
            </Text>
            {bookmarkCount > 0 ? (
              <View style={[styles.sheetTabCount, { backgroundColor: tokens.track }]}>
                <Text style={[styles.sheetTabCountText, { color: tokens.textSoft }]}>
                  {bookmarkCount}
                </Text>
              </View>
            ) : null}
            {sheetTab === "bookmarks" ? (
              <View style={[styles.sheetTabLine, { backgroundColor: tokens.accentFill }]} />
            ) : null}
          </Pressable>
        </View>
        <ScrollView
          style={{ maxHeight: sheetListMaxHeight, flexShrink: 1 }}
          contentContainerStyle={styles.sheetScrollContent}
          showsVerticalScrollIndicator={false}
        >
          {sheetTab === "notes" ? (
            <NovelNotesList
              entries={notesEntries}
              now={now}
              onJump={jumpToAnnotation}
              onAskDelete={askDeleteAnnotationFromList}
              onExport={openExport}
            />
          ) : sheetTab === "bookmarks" ? (
            <NovelBookmarksList
              entries={bookmarkEntries}
              now={now}
              onJump={jumpToBookmark}
              onAskDelete={askDeleteBookmark}
            />
          ) : (
            <NovelChapterList
              volumes={volumes}
              chapters={chapters}
              currentId={chapterId}
              compact
              drafts={draft && chapterId ? { [chapterId]: draft } : undefined}
              onOpen={changeChapter}
            />
          )}
        </ScrollView>
      </BottomSheet>

      <NovelAnnotationSheet
        visible={paraTarget !== null && annotationDelete === null}
        sessionKey={
          paraTarget
            ? `${paraTarget.chapterId}:${paraTarget.paraIndex}:${paraTarget.source ?? "tap"}:${paraTarget.reselectStart ?? ""}:${paraTarget.reselectEnd ?? ""}`
            : ""
        }
        bookName={project.name}
        chapterNo={currentNo}
        paraIndex={paraTarget?.paraIndex ?? 0}
        paragraph={
          paraTarget && paraTarget.chapterId === chapterId
            ? (paragraphs[paraTarget.paraIndex] ?? "")
            : ""
        }
        excerpt={paraTarget?.excerpt ?? ""}
        initialNote={annotationNoteRef.current}
        hasExisting={paraExisting !== null}
        initialMode={paraTarget?.initialMode}
        onNoteChange={handleNoteChange}
        onSave={(noteText, excerptText) => void handleSaveAnnotation(noteText, excerptText)}
        onCancel={closeParaSheet}
        onAskDelete={askDeleteAnnotationFromSheet}
        onRequestReselect={
          paraTarget?.reselectStart != null ? handleRequestReselect : undefined
        }
      />

      <NovelExportSheet
        visible={exportOpen}
        bookName={project.name}
        data={
          exportData ?? { markdown: "", chapters: 0, excerpts: 0, notes: 0, empty: true }
        }
        onCopy={() => void handleCopyExport()}
        onShare={() => void handleShareExport()}
        onClose={closeExport}
      />

      <NovelReaderSettingsSheet
        visible={settingsOpen}
        projectName={project.name}
        settings={settings}
        onChange={applySettings}
        onReset={resetSettings}
        onClose={() => setSettingsOpen(false)}
      />

      <NovelSettingSheet
        visible={settingOpen}
        onClose={() => setSettingOpen(false)}
        mode="reader"
        chapterId={chapterId}
        chapterTitle={displayTitle}
        data={companion}
        generatedAt={companion?.generatedAt ?? 0}
        ackGeneratedAt={settingAck}
        onConfirmAck={handleConfirmSettingAck}
        onLocateEntry={handleLocateEntry}
        onOpenSyncCenter={() => {
          setSettingOpen(false);
          nav.push("sync");
        }}
      />

      <NovelReviewSheet
        visible={reviewOpen}
        onClose={() => setReviewOpen(false)}
        chapterId={chapterId}
        chapterTitle={displayTitle}
        data={companion}
        returnedIssueIds={returnedIssueIds}
        seen={reviewSeen}
        onAckSeen={() => void handleAckReviewSeen()}
        initialIssueId={reviewFocusId}
        onLocateIssue={handleLocateIssue}
        onEditIssue={handleEditIssue}
      />

      <BottomSheet
        visible={readAloud.engineDialogVisible}
        onRequestClose={readAloud.dismissEngineDialog}
        accessibilityLabel="朗读不可用说明"
      >
        <Text style={[styles.engineTitle, { color: tokens.text }]}>暂时无法朗读</Text>
        <Text style={[styles.engineBody, { color: tokens.muted }]}>
          {readAloud.engineReason || "当前设备没有可用的系统语音引擎。"}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="知道了"
          onPress={readAloud.dismissEngineDialog}
          style={({ pressed }) => [
            styles.engineButton,
            { backgroundColor: tokens.accentFill, opacity: pressed ? 0.82 : 1 },
          ]}
        >
          <Text style={[styles.engineButtonText, { color: tokens.onAccent }]}>知道了</Text>
        </Pressable>
      </BottomSheet>

      <ConfirmSheet
        visible={restoreOpen}
        title="还原为电脑原稿？"
        message={`将移除《${project.name}》本章的本机草稿，恢复显示电脑端同步来的内容。此操作不可撤销。`}
        confirmLabel="还原原稿"
        cancelLabel="保留草稿"
        onConfirm={() => void confirmRestore()}
        onRequestClose={() => setRestoreOpen(false)}
        accessibilityLabel="还原原稿确认"
      />

      <ConfirmSheet
        visible={annotationDelete !== null}
        title="删除这条摘录？"
        message={`将移除《${project.name}》${formatChapterNo(deleteChapterNo)} 第 ${(annotationDelete?.paraIndex ?? 0) + 1} 段的本机摘录与想法，不影响电脑原稿。`}
        confirmLabel="删除摘录"
        cancelLabel="保留"
        busy={annotationDeleting}
        onConfirm={() => void confirmDeleteAnnotation()}
        onRequestClose={cancelDeleteAnnotation}
        accessibilityLabel="删除摘录确认"
      />

      <ConfirmSheet
        visible={bookmarkDelete !== null}
        title="删除这条书签？"
        message={`将移除《${project.name}》${formatChapterNo(bookmarkDelete?.chapterNo ?? 1)} 的书签，不影响正文、阅读进度或电脑原稿。`}
        confirmLabel="删除书签"
        cancelLabel="保留"
        busy={bookmarkDeleting}
        onConfirm={() => void confirmDeleteBookmark()}
        onRequestClose={cancelDeleteBookmark}
        accessibilityLabel="删除书签确认"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  loading: { marginTop: space.xl },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingTop: space.xs,
    paddingBottom: space.sm,
  },
  topTitle: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "baseline", gap: 7 },
  topBook: { fontSize: font.body, fontWeight: "600", flexShrink: 1 },
  topChapterRow: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  topChapter: { fontSize: 11.5, flexShrink: 1 },
  deviceStatus: { flexDirection: "row", alignItems: "center", gap: 2 },
  deviceStatusText: { fontSize: 10.5, lineHeight: 14 },
  listenButton: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 17,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    marginRight: 2,
  },
  listenButtonText: { fontSize: 12.5, fontWeight: "700" },
  readerSearchButton: {
    width: 40,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  settingIconButton: {
    width: 38,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  reviewEntryBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: space.md,
    minHeight: 44,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  reviewEntryText: { fontSize: font.meta, fontWeight: "700" },
  reviewEntryResolved: { flex: 1, minWidth: 0, fontSize: font.label },
  reviewUpdateDot: { width: 7, height: 7, borderRadius: 4 },
  handoffBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: space.md,
    minHeight: 40,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  handoffBannerText: { flex: 1, minWidth: 0, fontSize: font.meta, fontWeight: "600" },
  handoffClose: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  paragraphRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    borderRadius: radius.row,
  },
  readAloudParagraph: {
    backgroundColor: "#E0E7FF",
    borderColor: "#A5B4FC",
    borderLeftWidth: 3,
    borderRadius: radius.row,
  },
  paragraphMain: { flex: 1, minWidth: 0 },
  issueMark: {
    minWidth: 20,
    height: 20,
    marginTop: 6,
    paddingHorizontal: 5,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  issueMarkText: { fontSize: 11, fontWeight: "800", lineHeight: 15 },
  aaButton: {
    width: 38,
    height: 36,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  aaButtonText: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  readerProgress: {
    height: 3,
    overflow: "hidden",
  },
  readerProgressFill: {
    height: 3,
  },
  draftBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  draftBarText: { flex: 1, minWidth: 0, fontSize: font.meta },
  draftBarButton: {
    minHeight: 36,
    paddingHorizontal: space.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  draftBarButtonText: { fontSize: font.meta, fontWeight: "600" },
  tocButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 34,
    paddingHorizontal: 11,
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tocButtonText: { fontSize: 12.5, fontWeight: "600" },
  findBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 12,
    paddingRight: 4,
    minHeight: 46,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  findTerm: { flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: "700" },
  findCount: {
    flexShrink: 0,
    fontSize: 12,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  findButton: {
    width: 40,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 14, paddingBottom: space.lg },
  scrollContentWhenReading: { paddingBottom: 36 },
  readerCard: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    paddingVertical: 22,
  },
  errorText: { fontSize: font.meta, marginBottom: space.md },
  chapterLoading: { marginVertical: space.xxl },
  kicker: { fontSize: 12, fontWeight: "700", letterSpacing: 1.9 },
  chapterTitle: {
    marginTop: 6,
    letterSpacing: -0.2,
  },
  chapterMeta: { marginTop: 9, fontSize: 12 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 18 },
  paragraphHit: {
    minHeight: 44,
    justifyContent: "center",
  },
  paragraphMarked: {
    borderLeftWidth: 2,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    paddingVertical: 5,
    paddingHorizontal: 10,
    marginLeft: -10,
    marginRight: -4,
  },
  paragraphMarkedWithNote: { marginBottom: 6 },
  paragraphPressed: { opacity: 0.72 },
  noteBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderLeftWidth: 2,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
  },
  noteBarText: {
    flex: 1,
    minWidth: 0,
    fontSize: font.label,
    lineHeight: 19,
  },
  emptyBody: { fontSize: font.body, lineHeight: 26 },
  endRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    marginTop: 14,
  },
  endLine: { width: 28, height: StyleSheet.hairlineWidth },
  endText: { fontSize: 11.5, letterSpacing: 1.4 },
  bottomBar: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: space.sm,
  },
  prevButton: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  nextButton: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 3,
  },
  bottomButtonText: { fontSize: font.meta, fontWeight: "600" },
  centerButton: {
    flex: 1.15,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    gap: 1,
  },
  centerButtonLabel: { flexDirection: "row", alignItems: "center", gap: 4 },
  centerButtonText: { fontSize: 12.5, fontWeight: "600" },
  progressText: { fontSize: 11, fontVariant: ["tabular-nums"] },
  bookmarkButton: {
    width: 48,
    minHeight: 48,
    marginLeft: 2,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
    gap: 1,
  },
  bookmarkButtonText: { fontSize: font.tab, fontWeight: "600" },
  centerWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.xl,
    gap: 8,
    paddingBottom: 60,
  },
  centerTitle: { fontSize: font.section, fontWeight: "700" },
  centerHint: { fontSize: 13.5, lineHeight: 23, textAlign: "center", maxWidth: 290 },
  primaryButton: {
    marginTop: space.sm,
    minHeight: 46,
    borderRadius: radius.control,
    paddingHorizontal: space.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryButtonText: { fontSize: font.body, fontWeight: "600" },
  engineTitle: { fontSize: font.section, fontWeight: "700", paddingBottom: space.xs },
  engineBody: { fontSize: font.meta, lineHeight: 20, paddingBottom: space.md },
  engineButton: {
    minHeight: 46,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  engineButtonText: { fontSize: font.body, fontWeight: "700" },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingLeft: 20,
    paddingRight: 10,
    paddingBottom: space.sm,
  },
  sheetHeadText: { flex: 1, minWidth: 0 },
  sheetTitle: { fontSize: font.section, fontWeight: "700" },
  sheetSub: { marginTop: 2, fontSize: 12 },
  sheetClose: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetScrollContent: { paddingHorizontal: 14, paddingTop: 2, paddingBottom: 30 },
  sheetTabs: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetTab: {
    minHeight: 44,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  sheetTabText: { fontSize: font.meta, fontWeight: "600" },
  sheetTabCount: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: radius.chip,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetTabCountText: { fontSize: font.tab, fontWeight: "700" },
  sheetTabLine: {
    position: "absolute",
    left: 10,
    right: 10,
    bottom: -1,
    height: 2,
    borderRadius: 2,
  },
});