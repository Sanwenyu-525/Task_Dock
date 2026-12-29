// 小说正文阅读（只读正文 + 本机阅读偏好）：字号 / 行距 / 四款内嵌开源字体 + 按书恢复阅读位置。
// 章节顺序沿用目录的扁平数组；「上一章 / 下一章」按该顺序移动。
// 打开或翻章时把「章节 + 章内比例」记到本机 kv（只影响本机续读，不上传、不产生同步写操作）。
// 从搜索结果进入时带 findQuery / findIndex：高亮标题与正文全部命中，↑↓ 在当前章内循环跳转。
// 摘录与想法（v1.7）：点正文段落弹出底部面板，摘录原文快照 + 可选想法，只存本机 kv（novel.annotations.v1）。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  findNodeHandle,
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
import { NovelNotesList, type NovelNotesDraft } from "../components/NovelNotesList";
import { NovelAnnotationRecoveryPanel } from "../components/NovelAnnotationRecoveryPanel";
import { NovelReaderSettingsSheet } from "../components/NovelReaderSettingsSheet";
import { NovelPageViewport, type NovelPageContentContext } from "../components/NovelPageViewport";
import { normalizeNovelPageMode } from "../lib/novelPageInteraction";
import { useReaderPageHost } from "../lib/useReaderPageHost";
import { useReaderSheetScroll, type ReaderSheetTab } from "../lib/useReaderSheetScroll";
import { readerAnchorAtScrollY, type ReaderPaginationResult, type MeasuredReaderParagraph, type MeasuredReaderDecoration } from "../lib/novelPagination";
import { PARAGRAPH_INDENT } from "../lib/novelSelection";
import { summarizeSavedNovelMarkers, visibleSavedNovelMarkerRanges, type NovelMarkerChapterContext } from "../lib/novelSavedMarkerRanges";
import { nativeNovelCurlAvailable } from "../../modules/novel-page-curl";
import { nativeNovelBounds,nativeNovelPageLayoutAvailable,nativeNovelScrollOffset } from "../../modules/novel-text-layout";
import { NovelDraftReceiptHistory } from "../components/NovelDraftReceiptHistory";
import { NovelReviewSheet } from "../components/NovelReviewSheet";
import { NovelSelectableParagraph,type ParagraphSelectionProbe,type SelectionHandleEdge } from "../components/NovelSelectableParagraph";
import {chapterSelectionRange,selectionRangeForParagraph,exactChapterSelectionText,moveChapterSelectionPoint,selectionEdgeScrollStep,type ChapterSelectionPoint,type ChapterSelectionRange} from "../lib/novelSelection";
import { NovelSettingSheet } from "../components/NovelSettingSheet";
import { ReadAloudBar, ReadAloudEntryGlyph } from "../components/ReadAloudBar";
import { AppIcon } from "../components/icons/AppIcon";
import { captureNovelProgressPermit, reportNovelProgress, type NovelProgressPermit } from "../db/novelProgress";
import { sendExistingAnnotationToComputer, submitNovelIntakeToComputer } from "../lib/novelIntakeFlow";
import { novelProgressFailureLabel, novelProgressOutcomeLabel } from "../lib/novelProgressFeedback";
import { loadNovelMirrorDestination } from "../db/sync";
import { connectionSignal, loadConnection } from "../db/syncConnection";
import { isLegacyConnection } from "../lib/sync/connectionState";
import { novelDraftDestination } from "../lib/sync/novelDraftDestination";
import { sha256Hex } from "../lib/sync/sha256";
import { decodeUTF8 } from "tweetnacl-util";
import { saveScopedAnnotation, deleteScopedAnnotation, readReaderAnnotations, updateScopedAnnotationNote, resolveScopedAnnotation, annotationPermitBinding } from "../db/novelAnnotationSync";
import {
  captureNovelReadingEvent,
  captureNovelReadingSession,
  createNovelCompanionScope,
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
  type NovelCompanionScope,
  type NovelDraftRestoreScope,
  type NovelChapter,
  type NovelChapterMeta,
  type NovelProject,
  type NovelReadingEvent,
  type NovelReadingSession,
  type NovelVolumeMeta,
} from "../db/novels";
import { writeClipboard, shareOutText } from "../features/tools/shared/nativeTools";
import { describeError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import {
  ANNOTATION_EXCERPT_MAX,
  ANNOTATION_NOTE_MAX,
  countNovelAnnotationsForBook,
  getNovelAnnotation,
  listNovelBookAnnotations,
  normalizeAnnotationNote,
  normalizeParagraphText,
  normalizeNovelAnnotations,
  type NovelAnnotation,
  type NovelAnnotationKind,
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
import { classifyNovelMarker } from "../lib/novelMarkerClassification";
import {
  countNovelDraftWords,
  getNovelDraft,
  sameNovelEditDraftVersion,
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
import { formatChapterLabel, formatParagraphLabel } from "../lib/novelHandoff";
import { useReaderReadAloud } from "../lib/useReaderReadAloud";
import {
  buildReviewSeen,
  collectSubmittedReviewIssueIds,
  deriveReviewPhoneStatus,
  diffReviewSeen,
  filterChapterReviewIssues,
  locateReviewParagraph,
  normalizeEvidenceKey,
  parseNovelCompanionSnapshot,
  type CompanionData,
  type CompanionEntry,
  type CompanionReviewIssue,
  type ReviewSeenMap,
} from "../lib/novelCompanion";
import {
  draftOutboxRecordMatchesDraft,
  getNovelDraftOutboxRecord,
} from "../lib/novelDraftOutbox";
import {
  DEFAULT_NOVEL_READER_SETTINGS,
  normalizeNovelReaderSettings,
  type NovelReaderSettings,
} from "../lib/novelReaderSettings";
import { novelReadingSurface, novelReadingTypography } from "../lib/novelReadingSurface";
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
import { novelMarkerTone } from "../theme/novelMarkerTone";
import { font, radius, space } from "../theme/tokens";

const PROGRESS_SAVE_DELAY_MS = 160;
// Preferences are machine-local, not per book. Serialize writes across
// Reader mounts, and skip superseded queued slider values. A reopened
// Reader waits for the last requested save before reading preferences.
let readerSettingQueue:Promise<void>=Promise.resolve();
let readerSettingSequence=0;
function persistReaderSettingsSoon(value:NovelReaderSettings){
  const sequence=++readerSettingSequence;
  const completion=readerSettingQueue.then(async()=>{
    if(sequence!==readerSettingSequence)return false;
    await setNovelReaderSettings(value);
    return true;
  });
  readerSettingQueue=completion.then(()=>undefined,()=>undefined);
  return {sequence,completion};
}

type ReaderSource = {
  projectId:string;chapterId:string;version:number;chapter:NovelChapter|null;draft:NovelEditDraft|null;
  signal:AbortSignal;permit:NovelProgressPermit|null;
};
function sameReaderScope(a:ReaderSource|null,b:ReaderSource|null):boolean{
  return !!a && !!b && a.projectId===b.projectId && a.chapterId===b.chapterId &&
    a.signal===b.signal && !a.signal.aborted && a.signal===connectionSignal();
}
/** Sync versions also advance for annotations, progress and unrelated data.
 * Only a genuinely different displayed source/authority may reset the
 * paragraph delivery cursor, not a newly allocated copy of identical text. */
function sameReaderProgressSource(a:ReaderSource|null,b:ReaderSource|null):boolean{
  return sameReaderScope(a,b) && !!a?.chapter && !!b?.chapter &&
    Boolean(a.draft)===Boolean(b.draft) &&
    (a.draft?.content??a.chapter.content)===(b.draft?.content??b.chapter.content) &&
    (a.draft?.title??a.chapter.title)===(b.draft?.title??b.chapter.title) &&
    annotationPermitBinding(a.permit)===annotationPermitBinding(b.permit);
}

/** 路线缓存快照：从阅读页进搜索再返回时恢复当前章、滚动位置与查找命中态。 */
export interface NovelReaderSnapshot {
  projectId: string;
  chapterId: string | null;
  scrollY: number;
  findQuery: string;
  findIndex: number;
  /** R14：捕捉快照时的真实来源 signal，只在内存路由栈保存，绝不落库。 */
  sourceSignal?: AbortSignal;
}

interface BookmarkViewOwner {
  projectId:string;
  version:number;
  sourceSignal:AbortSignal;
  /** The active reader route, distinct from a selected row in the book's list. */
  readerChapterId:string;
}
function isLocalBookmarkConflict(error:unknown):boolean {
  return error instanceof Error && [
    "本机此章书签已被其他操作更新，请重新核对；原有数据已保留",
    "该位置的本机书签已被其他操作更新，请重新核对后保存",
    "本机书签正在被其他操作更新，请重试；未覆盖已有数据",
  ].includes(error.message);
}

const pageSourceEpochs=new WeakMap<AbortSignal,number>();
let nextPageSourceEpoch=0;
function pageSourceEpoch(signal:AbortSignal|undefined):number {
  if(!signal)return 0;
  let id=pageSourceEpochs.get(signal);
  if(id===undefined){id=++nextPageSourceEpoch;pageSourceEpochs.set(signal,id);}
  return id;
}
/** Historical/unknown types cannot prove a separate same-range record, but
 * verified opposite kinds may coexist in a scoped multi-record paragraph. */
function markerKindMayConflict(record: NovelAnnotation, kind: NovelAnnotationKind | undefined): boolean {
  return record.kindUnverified === true || record.kind === undefined || kind === undefined || record.kind === kind;
}
/** Choosing a text range and function is not choosing an arbitrary record. */
export function resolveReaderSelectionAnnotation(
  chapter: Readonly<Record<string, NovelAnnotation>> | undefined,
  paraIndex: number,
  paragraph: string,
  excerpt: string,
  sourceBinding: string | null,
  requestedKind: NovelAnnotationKind,
  context?: NovelMarkerChapterContext,
): { kind: "edit"; annotation: NovelAnnotation } | { kind: "create"; scoped: boolean } | { kind: "choose" | "repeat" } {
  const text = normalizeParagraphText(paragraph);
  const first = text.indexOf(excerpt);
  if (!excerpt || first < 0 || first !== text.lastIndexOf(excerpt) ||
      (context && visibleSavedNovelMarkerRanges({excerpt,note:"",savedAt:0},paragraph,context).length === 0)) return { kind: "repeat" };
  const key = String(paraIndex);
  const records = Object.entries(chapter ?? {}).filter(([recordKey, annotation]) =>
    (recordKey === key || recordKey.startsWith(key + "|")) && !annotation.conflict?.localDeleted,
  ).map(([, annotation]) => annotation);
  const matching = records.filter(annotation => annotation.excerpt === excerpt && markerKindMayConflict(annotation, requestedKind));
  if (matching.length > 1) return { kind: "choose" };
  if (matching.length === 1) {
    const annotation = matching[0];
    // Selecting a new function isn't consent to classify a historical record.
    if (annotation.kind !== requestedKind || annotation.kindUnverified || annotation.syncState === "unverified" ||
        annotation.conflict || (annotation.id && (!sourceBinding || annotation.sourceBinding !== sourceBinding))) return { kind: "choose" };
    return { kind: "edit", annotation };
  }
  // Legacy local records have a single slot per paragraph; never replace or claim that slot.
  if (records.some(annotation => !annotation.id || !sourceBinding || annotation.sourceBinding !== sourceBinding)) {
    return { kind: "choose" };
  }
  return { kind: "create", scoped: Boolean(sourceBinding) };
}

/** A paragraph with unresolved review issues must not appear fully resolved. */
export function buildReaderReviewParagraphMap(
  issues: readonly CompanionReviewIssue[],
  paragraphs: readonly string[],
  returnedIssueIds: ReadonlySet<string>,
): Map<number, { issue: CompanionReviewIssue; count: number }> {
  const map = new Map<number, { issue: CompanionReviewIssue; count: number }>();
  for (const issue of issues) {
    // Source without text evidence remains accessible in the chapter list,
    // but must not advertise a verified inline correspondence.
    if(!normalizeEvidenceKey(issue.evidence))continue;
    const index = locateReviewParagraph(issue, paragraphs);
    if (index < 0) continue;
    const existing = map.get(index);
    if (!existing) map.set(index, { issue, count: 1 });
    else {
      existing.count += 1;
      if (deriveReviewPhoneStatus(existing.issue, returnedIssueIds) === "resolved" &&
          deriveReviewPhoneStatus(issue, returnedIssueIds) !== "resolved") {
        existing.issue = issue;
      }
    }
  }
  return map;
}

interface NovelReaderProps {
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
}

/** A live Reader belongs to one connection generation. A newly paired
 * desktop may reuse chapter IDs, but never the old chapter intent or pixels. */
export function NovelReaderScreen(props: NovelReaderProps) {
  const { tokens } = useTheme();
  const { showToast } = useToast();
  const [owner, setOwner] = useState(() => ({ signal: connectionSignal(), revision: 0 }));
  const [invalidated, setInvalidated] = useState(false);
  const draftReader = useRef<(() => string[]) | null>(null);
  const [detachedNotes, setDetachedNotes] = useState<string[]>([]);
  const preserveDraft = useCallback(() => {
    const recovered = draftReader.current?.() ?? [];
    if (recovered.length) setDetachedNotes(earlier => Array.from(new Set([...earlier, ...recovered])));
  }, []);
  useLayoutEffect(() => {
    const signal = owner.signal;
    const next = connectionSignal();
    if (next !== signal) {
      preserveDraft();
      setOwner(previous => previous.signal === signal ? { signal: next, revision: previous.revision + 1 } : previous);
      setInvalidated(false);
      return;
    }
    const invalidate = () => {
      preserveDraft();
      // Wait for the committed data version to reopen the new source. Until
      // then the previous source's body and native gesture owners are gone.
      setInvalidated(true);
    };
    if (signal.aborted) invalidate();
    else signal.addEventListener("abort", invalidate, { once: true });
    return () => signal.removeEventListener("abort", invalidate);
  }, [owner.signal, props.version, preserveDraft]);
  const back = props.onBack ?? (() => props.nav.back());
  const waiting = invalidated || owner.signal.aborted || owner.signal !== connectionSignal();
  const recovery = detachedNotes.length > 0 ? (
    <View style={[styles.sourceRecovery, { backgroundColor: tokens.warnSoft }]}>
      <Text style={[styles.sourceRecoveryText, { color: tokens.text }]}>旧阅读来源有未保存的批注输入，未关联到当前作品。</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="复制旧来源未保存的批注输入"
        style={styles.sourceRecoveryAction} onPress={() => {
          void writeClipboard(detachedNotes.join("\n\n")).then(
            () => showToast("未保存内容已复制"),
            error => showToast(`复制失败：${describeError(error)}`, "danger", "top"),
          );
        }}>
        <Text style={{ color: tokens.accentText }}>复制输入</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="放弃旧来源未保存的批注输入"
        style={styles.sourceRecoveryAction} onPress={() => setDetachedNotes([])}>
        <Text style={{ color: tokens.muted }}>放弃</Text>
      </Pressable>
    </View>
  ) : null;
  return (
    <View style={styles.container}>
      {recovery}
      {waiting ? (
        <View style={styles.container}>
          <View style={styles.topBar}><BackButton onPress={back} label="返回目录" /></View>
          <View style={styles.centerWrap}>
            <Text style={[styles.centerTitle, { color: tokens.text }]}>阅读来源已变化</Text>
            <Text style={[styles.centerHint, { color: tokens.muted }]}>等待新来源同步，或返回书架重新选择。</Text>
          </View>
        </View>
      ) : <NovelReaderSourceView key={owner.revision} {...props}
        sourceSignal={owner.signal} draftReader={draftReader}
        initialChapterId={owner.revision === 0 ? props.initialChapterId : undefined}
        initialFindQuery={owner.revision === 0 ? props.initialFindQuery : undefined}
        initialFindIndex={owner.revision === 0 ? props.initialFindIndex : undefined}
        restoredState={owner.revision === 0 ? props.restoredState : null} />}
    </View>
  );
}

function NovelReaderSourceView({
  projectId,
  initialChapterId,
  initialFindQuery,
  initialFindIndex = 0,
  nav,
  version = 0,
  onBack,
  restoredState = null,
  onPersistState,
  sourceSignal, draftReader,
}: NovelReaderProps & { sourceSignal: AbortSignal; draftReader: { current: (() => string[]) | null } }) {
  const { tokens } = useTheme();
  const { showToast } = useToast();
  const insets = useWindowInsets();
  const { height: windowHeight } = useWindowDimensions();
  // 抽屉列表的滚动上限：为拖拽区、标题栏和底部安全区留出余量，小屏/大字号也不超出弹层 82% 高度。
  const sheetListMaxHeight = Math.max(120, Math.round(windowHeight * 0.82) - 176);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const pageHeadingRef=useRef<ComponentRef<typeof View>>(null), pageFooterRef=useRef<ComponentRef<typeof View>>(null);
  const pageTailRef=useRef(0);
  const pagePendingRef=useRef<()=>boolean>(()=>false);
  const pageScrollNoticeRef=useRef<(top:number)=>void>(()=>undefined);
  const pageLocateRef=useRef<(dragging?:boolean)=>void>(()=>undefined);
  const pageManualEndRef=useRef<()=>void>(()=>undefined);
  const pageStagingRef=useRef<()=>boolean>(()=>false);
  const pagePlanRef=useRef<ReaderPaginationResult|null>(null);
  const [pageMetrics,setPageMetrics]=useState({width:0,height:0,contentHeight:0});
  const restoredCandidate = restoredState && restoredState.projectId === projectId ? restoredState : null;
  // R14：旧快照必须属于当前仍未中止的同一来源；换配对/来源变更后不得把旧章、
  // 旧像素或旧查找词带进新来源的同 ID 作品。
  const restored =
    restoredCandidate && restoredCandidate.sourceSignal &&
    !restoredCandidate.sourceSignal.aborted && restoredCandidate.sourceSignal === connectionSignal()
      ? restoredCandidate : null;
  const restoredSourceRejected = !!restoredCandidate && !restored;
  const effectiveInitialChapterId = restoredSourceRejected ? undefined : initialChapterId;
  const initialQuery = normalizeNovelQuery(
    restored ? restored.findQuery : restoredSourceRejected ? "" : initialFindQuery ?? "",
  );
  const initialIndex = Math.max(
    0,
    Math.trunc((restored ? restored.findIndex : restoredSourceRejected ? 0 : initialFindIndex) || 0),
  );
  const findQueryRef = useRef(initialQuery);

  const [project, setProject] = useState<NovelProject | null>(null);
  const [volumes, setVolumes] = useState<NovelVolumeMeta[]>([]);
  const [chapters, setChapters] = useState<NovelChapterMeta[]>([]);
  const [chapterId, setChapterId] = useState<string | null>(
    restored?.chapterId ?? effectiveInitialChapterId ?? null,
  );
  // The source and its permission are one immutable load result. Never bind
  // a delayed paragraph report to a subsequently paired computer.
  const [readerSource,setReaderSource]=useState<ReaderSource|null>(null);
  const scopedSource = readerSource?.projectId === projectId && readerSource.chapterId === chapterId &&
    !readerSource.signal.aborted && readerSource.signal===connectionSignal()?readerSource:null;
  // A displayed previous version is read-only until the current sync snapshot
  // is confirmed. Selection gestures are local, not writes, and can continue
  // on exactly that still-visible source.
  const displaySourceRef=useRef(scopedSource);displaySourceRef.current=scopedSource;
  const currentSource = scopedSource?.version === version ? scopedSource : null;
  const currentSourceRef = useRef(currentSource);
  currentSourceRef.current = currentSource;
  const readVersionRef=useRef(version);readVersionRef.current=version;
  const [metaLoading, setMetaLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [missing, setMissing] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [metaRetry, setMetaRetry] = useState(0);
  const [chapterRetry, setChapterRetry] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [settings, setSettings] = useState<NovelReaderSettings>(DEFAULT_NOVEL_READER_SETTINGS);
  const settingsRef=useRef(settings);settingsRef.current=settings;
  const latestSettingWriteRef=useRef(0);
  const [settingsSaveStatus,setSettingsSaveStatus]=useState<"saving"|"saved"|"failed">("saved");
  const [progressPercent, setProgressPercent] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [findQuery, setFindQuery] = useState(initialQuery);
  const [findIndex, setFindIndex] = useState(initialIndex);
  const draft = scopedSource?.draft ?? null;
  const [restoreTarget, setRestoreTarget] = useState<NovelDraftRestoreScope | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const restoreBusyRef = useRef(false);
  // 摘录与想法（仅本机 kv）：全部摘录、目录抽屉页签、打开中的段落面板与删除确认
  const [annotations, setAnnotations] = useState<NovelAnnotationMap>({});
  const annotationsSourceRef=useRef<AbortSignal|null>(null);
  const [annotationRead, setAnnotationRead] = useState<{
    projectId: string; version: number; sourceSignal:AbortSignal; status: "loading" | "ready" | "error";
  } | null>(null);
  const annotationStatus = annotationRead?.projectId === projectId && annotationRead.version === version &&
    annotationRead.sourceSignal===connectionSignal() && !annotationRead.sourceSignal.aborted
    ? annotationRead.status : "loading";
  const [annotationRetry, setAnnotationRetry] = useState(0);
  const [sheetTab, setSheetTab] = useState<ReaderSheetTab>("toc");
  const sheetSignal = sourceSignal;
  const notesDraftOwnerRef = useRef<{ projectId: string; signal: AbortSignal; draft: NovelNotesDraft | null }>({ projectId, signal: sheetSignal, draft: null });
  if (notesDraftOwnerRef.current.projectId !== projectId || notesDraftOwnerRef.current.signal !== sheetSignal) {
    notesDraftOwnerRef.current = { projectId, signal: sheetSignal, draft: null };
  }
  const notesDraftOwner = notesDraftOwnerRef.current;
  const [, notifyNotesDraftClosed] = useState(0);
  const retainNotesDraft = (previous: NovelNotesDraft | null, next: NovelNotesDraft | null): boolean => {
    if (notesDraftOwnerRef.current !== notesDraftOwner || notesDraftOwner.signal.aborted ||
        notesDraftOwner.signal !== connectionSignal() || notesDraftOwner.draft !== previous ||
        (previous && next && previous.entry !== next.entry)) return false;
    notesDraftOwner.draft = next;
    // A completed write from a closed tab may clear the same retained input;
    // notify its reopened instance, without rerendering Reader on each key.
    if (previous && next === null) notifyNotesDraftClosed(value => value + 1);
    return true;
  };
  const [notesResult, setNotesResult] = useState<{
    projectId: string; version: number; sourceSignal:AbortSignal; annotations: NovelAnnotationMap;
    chapters: NovelChapterMeta[]; paragraphs: string[]; entries: NovelAnnotationListEntry[];
  } | null>(null);
  // 书签与章节标记（本机 kv）：当前作品书签、目录抽屉「书签」页签与删除确认
  const [bookmarks, setBookmarks] = useState<NovelBookmarkMap>({});
  const [bookmarkRead, setBookmarkRead] = useState<{
    projectId: string; version: number; sourceSignal:AbortSignal; status: "loading" | "ready" | "error";
  } | null>(null);
  const bookmarkStatus = bookmarkRead?.projectId === projectId && bookmarkRead.version === version &&
    bookmarkRead.sourceSignal===currentSource?.signal && !bookmarkRead.sourceSignal.aborted
    ? bookmarkRead.status : "loading";
  const [bookmarkRetry, setBookmarkRetry] = useState(0);
  const bookmarkReadSequence = useRef(0);
  const bookmarkViewRef = useRef({ projectId, version, sourceSignal:currentSource?.signal,readerChapterId:currentSource?.chapterId });
  bookmarkViewRef.current = { projectId, version, sourceSignal:currentSource?.signal,readerChapterId:currentSource?.chapterId };
  const [bookmarkDelete, setBookmarkDelete] = useState<(NovelBookmarkListEntry & BookmarkViewOwner) | null>(null);
  const bookmarkDeleteRef=useRef(bookmarkDelete);bookmarkDeleteRef.current=bookmarkDelete;
  const bookmarkWriteRef = useRef(false);
  const [bookmarkOperation, setBookmarkOperation] = useState<"save" | "remove" | "delete" | null>(null);
  const bookmarkDeleting = bookmarkOperation === "delete";
  // 摘录导出面板（v1.9）：打开时生成一次 Markdown 快照
  const [exportOpen, setExportOpen] = useState(false);
  const [exportData, setExportData] = useState<NovelExportData | null>(null);
  const exportOwnerRef = useRef<{ data: NovelExportData; projectId: string; bookName: string; signal: AbortSignal } | null>(null);
  const exportActionRef = useRef<"copy" | "share" | null>(null);
  const [exportOperation, setExportOperation] = useState<"copy" | "share" | null>(null);
  const exportVisible = exportOpen && exportOwnerRef.current?.data === exportData && exportOwnerRef.current?.projectId === projectId &&
    exportOwnerRef.current?.signal === connectionSignal() && !exportOwnerRef.current?.signal.aborted;
  const exportVisibleRef = useRef(exportVisible); exportVisibleRef.current = exportVisible;
  useEffect(() => {
    if (exportOpen && !exportVisible) { exportOwnerRef.current = null; setExportData(null); setExportOpen(false); }
  }, [exportOpen, exportVisible]);
  // 设定速查（E）/ 审校批注（G）：电脑端只读快照、本机 ack 与 seen、本机已提交意见
  const [companionRead, setCompanionRead] = useState<{
    projectId: string;
    version:number;
    signal: AbortSignal;
    data: CompanionData;
    scope: NovelCompanionScope | null;
    ack: number | null;
    seen: ReviewSeenMap | null;
  } | null>(null);
  const [companionRetry,setCompanionRetry]=useState(0);
  const [companionReadStatus,setCompanionReadStatus]=useState<{
    projectId:string;version:number;signal:AbortSignal;status:"loading"|"ready"|"error";
  }|null>(null);
  const readStatus=companionReadStatus?.projectId===projectId && companionReadStatus.version===version &&
    companionReadStatus.signal===connectionSignal() && !companionReadStatus.signal.aborted
    ? companionReadStatus.status:"loading";
  const currentCompanion = companionRead?.projectId === projectId && !companionRead.signal.aborted &&
    companionRead.signal===connectionSignal()?companionRead:null;
  const companionFresh=!!currentCompanion && currentCompanion.version===version && readStatus==="ready";
  const companionFreshRef=useRef(companionFresh);companionFreshRef.current=companionFresh;
  const companion = currentCompanion?.data ?? null;
  const settingAck = currentCompanion?.ack ?? null;
  const reviewSeen = currentCompanion?.seen ?? null;
  const companionScope = companionFresh?currentCompanion?.scope??null:null;
  const companionScopeRef = useRef<NovelCompanionScope | null>(null);
  companionScopeRef.current = companionScope;
  const [settingOpen, setSettingOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewFocusId, setReviewFocusId] = useState<string | null>(null);
  const [submittedReview, setSubmittedReview] = useState<{
    projectId: string; signal: AbortSignal; destination:string; version:number; verified:boolean; ids: ReadonlySet<string>;
  } | null>(null);
  const reviewOwnerRef = useRef<{ projectId: string; signal: AbortSignal; destination: string; version:number } | null>(null);
  const reviewSubmissionEpoch = useRef(0);
  const returnedIssueIds = useMemo(() => submittedReview?.projectId === projectId && !submittedReview.signal.aborted &&
    submittedReview.signal===currentCompanion?.signal && submittedReview.destination===currentCompanion?.scope?.destination
    ? submittedReview.ids : new Set<string>(), [submittedReview, projectId,currentCompanion?.signal,currentCompanion?.scope?.destination]);
  const returnedStatusVerified=companionFresh && (!currentCompanion?.scope || (
    submittedReview?.projectId===projectId && submittedReview.signal===currentCompanion.signal &&
    submittedReview.destination===currentCompanion.scope.destination && submittedReview.version===version && submittedReview.verified
  ));
  const [highlightPara, setHighlightPara] = useState<number | null>(null);
  const pendingLocateParaRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // I 接力：消费 C 写入的跨屏目标；顶部提示条可收起，定位高亮在切章前保留。
  const [handoffBanner, setHandoffBanner] = useState<{
    paragraphIndex: number;
    requestedParagraphIndex: number;
    source: "computer" | "local" | string;
    mode: "read" | "edit" | string;
  } | null>(null);
  const [handoffBannerVisible, setHandoffBannerVisible] = useState(false);
  const [handoffHighlightIndex, setHandoffHighlightIndex] = useState<number | null>(null);
  const [visibleParagraphIndex, setVisibleParagraphIndex] = useState(0);
  const blockHeightsRef = useRef<Record<number, number>>({});
  const ignoreProgressUntilRef = useRef(0);
  const lastReportedParagraphRef = useRef(-1);
  const lastProgressSourceRef = useRef<typeof currentSource>(null);
  const latestParagraphRef = useRef(visibleParagraphIndex);
  latestParagraphRef.current = visibleParagraphIndex;
  type ProgressAttempt = {
    id: number; source: NonNullable<typeof currentSource>; paragraphIndex: number;
    chapterTitle: string; percent: number;
  };
  const progressSequence = useRef(0);
  const progressMountedRef = useRef(true);
  const progressAttemptRef = useRef<ProgressAttempt | null>(null);
  const progressWarningRef = useRef<ProgressAttempt["source"] | null>(null);
  const [positionProblem, setPositionProblem] = useState<(ProgressAttempt & { label: string }) | null>(null);
  const [positionRetrying, setPositionRetrying] = useState<ProgressAttempt | null>(null);
  useEffect(() => {
    progressMountedRef.current = true;
    return () => {
      progressMountedRef.current = false;
      ++progressSequence.current;
      progressAttemptRef.current = null;
    };
  }, []);
  // 长按划词选区（v2.0）：原始段落说明文字下标 + 是否拖拽中（拖拽时禁用正文滚动）
  const [selection, setSelection] = useState<{
    chapterId: string;
    projectId:string;
    paraIndex:number;
    start:number;
    end:number;
    endParaIndex:number;
    exact:boolean;
    menuParaIndex:number;
    sourceSignal:AbortSignal;
    sourceContent:string;
    sourceMode:NovelMarkerChapterContext["mode"];
  } | null>(null);
  const selectionRef=useRef(selection);selectionRef.current=selection;
  const selectionProbes=useRef(new Map<number,ParagraphSelectionProbe>());
  const handleDragRef=useRef<{edge:SelectionHandleEdge;originIndex:number;fixed:ChapterSelectionPoint;lastIndex:number;
    sourceSignal:AbortSignal;sourceContent:string;sourceMode:NovelMarkerChapterContext["mode"];chapterId:string;projectId:string;exact:boolean;x:number;y:number;changed:number;busy:boolean;ending:boolean;
    viewport:{top:number;height:number}|null;timer:ReturnType<typeof setInterval>|null}|null>(null);
  const [dragOrigin,setDragOrigin]=useState<{edge:SelectionHandleEdge;index:number}|null>(null);
  const [selectionDragging, setSelectionDragging] = useState(false);
  const [paraTarget, setParaTarget] = useState<{
    projectId: string;
    chapterId: string;
    paragraph: string;
    initialAnnotation: NovelAnnotation | null;
    /** Fixed for typed records; undefined is an unclassified historical record. */
    kind?: NovelAnnotationKind;
    /** A new scoped record may coexist with other excerpts in this paragraph. */
    createScopedBinding?: string;
    createLocalSelection?: boolean;
    sourceSignal?: AbortSignal;
    sourceContent: string;
    sourceMode: NovelMarkerChapterContext["mode"];
    paraIndex: number;
    excerpt: string;
    initialMode?: AnnotationSheetMode;
    /** 自由划词面板点「重新划词」时恢复的原文范围 */
    reselectStart?: number;
    reselectEnd?: number;
    reselectExact?:boolean;
    /** Reselection attempted an already occupied range; keep the old draft read-only. */
    reselectConflict?: string;
    /** 选择菜单「摘录」进入时标记（同一段重新划词时用于区分会话） */
    source?: "tap" | "free" | "reselect" | "annotation";
  } | null>(null);
  const paraTargetRef = useRef(paraTarget);
  paraTargetRef.current = paraTarget;
  const annotationWriteRef = useRef(false);
  const [annotationSaving, setAnnotationSaving] = useState(false);
  const [annotationDelete, setAnnotationDelete] = useState<{
    chapterId: string;
    paraIndex: number;
    from: "sheet" | "list";
    id?: string; savedAt?: number; sourceSignal?: AbortSignal; projectId: string; sourceBinding?:string; localRecordVersion?:string; scopedRecordVersion?:string;
  } | null>(null);
  const annotationDeleteRef = useRef(annotationDelete);
  annotationDeleteRef.current = annotationDelete;
  const [annotationDeleting, setAnnotationDeleting] = useState(false);
  /** 面板里正在输入的想法（只写引用不触发阅读页重渲染；删除确认取消回到面板时用它恢复输入） */
  const annotationNoteRef = useRef("");
  const reselectDraftRef = useRef<{ target: NonNullable<typeof paraTarget>; note: string } | null>(null);
  findQueryRef.current = findQuery;
  useLayoutEffect(() => {
    const readDetached = () => {
      const notes: string[] = [];
      const row = notesDraftOwnerRef.current.draft;
      if (row && row.note.trim() && row.note !== row.entry.note) notes.push(row.note);
      const target = paraTargetRef.current;
      const pending = reselectDraftRef.current;
      if (target && annotationNoteRef.current.trim() && annotationNoteRef.current !== target.initialAnnotation?.note) notes.push(annotationNoteRef.current);
      if (pending && pending.note.trim() && pending.note !== pending.target.initialAnnotation?.note) notes.push(pending.note);
      return notes;
    };
    draftReader.current = readDetached;
    return () => { if (draftReader.current === readDetached) draftReader.current = null; };
  }, [draftReader]);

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
  // Ordinary chapter/percentage persistence is local-only. Keep the verified
  // reading session and each event immutable, separate from the paragraph
  // handoff permit above. Never reacquire an identity when a timer fires.
  type ReadingPosition = {
    session: NovelReadingSession; chapterId: string; percent: number;
    event: NovelReadingEvent;
  };
  const readingContextRef = useRef<{
    projectId: string; signal: AbortSignal; session: NovelReadingSession | null;
  } | null>(null);
  const pendingReadingPositionRef = useRef<(ReadingPosition & { writeOnLoad: boolean }) | null>(null);
  const confirmedReadingPositionRef = useRef<ReadingPosition | null>(null);
  const lastReadingWriteRef = useRef<{ position: ReadingPosition; status: "pending" | "done" | "failed" } | null>(null);
  const [readingSourceChanged, setReadingSourceChanged] = useState(false);
  const progressInitializedRef = useRef(false);
  const settingsInitializedRef = useRef(false);
  const progressSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistRef = useRef(onPersistState);
  persistRef.current = onPersistState;
  const snapshotRef = useRef<NovelReaderSnapshot>({
    projectId,
    chapterId: restored?.chapterId ?? effectiveInitialChapterId ?? null,
    scrollY: restored?.scrollY ?? 0,
    findQuery: initialQuery,
    findIndex: initialIndex,
    sourceSignal,
  });
  useEffect(
    () => () => {
      persistRef.current?.(snapshotRef.current);
    },
    [],
  );
  const restoredSourceNoticeShown = useRef(false);
  useEffect(() => {
    if (!restoredSourceRejected || restoredSourceNoticeShown.current) return;
    restoredSourceNoticeShown.current = true;
    showToast("阅读来源已变化，请返回书架重新打开", "warn");
  }, [restoredSourceRejected, showToast]);

  const persistReadingPosition = useCallback((position: ReadingPosition) => {
    if (position.session.signal.aborted) return;
    const prior = lastReadingWriteRef.current;
    if (prior?.position === position && prior.status !== "failed") return;
    const attempt: NonNullable<typeof lastReadingWriteRef.current> = { position, status: "pending" };
    lastReadingWriteRef.current = attempt;
    void setNovelReadingPosition(position.session.projectId, position.chapterId, position.percent,
      position.session, position.event).then(
      () => { attempt.status = "done"; },
      () => { attempt.status = "failed"; },
    );
  }, []);

  const flushProgressNow = useCallback(() => {
    if (progressSaveTimerRef.current) {
      clearTimeout(progressSaveTimerRef.current);
      progressSaveTimerRef.current = null;
    }
    const position = confirmedReadingPositionRef.current;
    if (position) persistReadingPosition(position);
  }, [persistReadingPosition]);
  useEffect(() => () => flushProgressNow(), [flushProgressNow]);

  const scheduleProgressPersist = useCallback((position: ReadingPosition) => {
    if (progressSaveTimerRef.current) clearTimeout(progressSaveTimerRef.current);
    progressSaveTimerRef.current = setTimeout(() => {
      progressSaveTimerRef.current = null;
      if (confirmedReadingPositionRef.current === position) persistReadingPosition(position);
    }, PROGRESS_SAVE_DELAY_MS);
  }, [persistReadingPosition]);

  // All explicit chapter entrances use the same pending-intent path. A selection
  // is an event now, not when a delayed chapter read eventually finishes.
  const chooseReadingPosition = useCallback((id: string, percent: number) => {
    flushProgressNow();
    confirmedReadingPositionRef.current = null;
    pendingReadingPositionRef.current = null;
    const context = readingContextRef.current;
    if (context?.projectId === projectId && context.session && !context.signal.aborted) {
      pendingReadingPositionRef.current = { session: context.session, chapterId: id, percent,
        event: captureNovelReadingEvent(projectId, context.signal), writeOnLoad: true };
    }
    // An old native layout/scroll handler must not record the previous chapter
    // after the switch intent, even before React publishes the next render.
    chapterIdRef.current = id;
  }, [flushProgressNow, projectId]);

  // 元数据：项目 / 卷 / 章列表 / 本机阅读位置与偏好。同步版本变化时静默重取（保留当前章与进度）。
  useEffect(() => {
    let cancelled = false;
    const signal = sourceSignal;
    if (signal.aborted || signal !== connectionSignal()) return;
    const openingEvent = captureNovelReadingEvent(projectId, signal);
    const previous = readingContextRef.current;
    if (previous && (previous.projectId !== projectId || previous.signal !== signal)) {
      flushProgressNow();
      confirmedReadingPositionRef.current = null;
      pendingReadingPositionRef.current = null;
      readingContextRef.current = null;
      progressInitializedRef.current = false;
    }
    (async () => {
      try {
        const [projectData, volumeList, chapterList, savedPosition, savedSettings, session] = await Promise.all([
          getNovel(projectId,signal),
          listNovelVolumes(projectId,signal),
          listNovelChapters(projectId,signal),
          getNovelReadingPosition(projectId,signal),
          readerSettingQueue.then(()=>getNovelReaderSettings()).catch(()=>null),
          captureNovelReadingSession(projectId, signal).catch(() => null),
        ]);
        if (cancelled) return;
        if (signal.aborted || connectionSignal() !== signal) {
          setReadingSourceChanged(true);
          setMetaLoading(false);
          return;
        }
        setReadingSourceChanged(false);
        setMetaError(null);
        setNow(Date.now());
        setMetaLoading(false);
        if (!settingsInitializedRef.current && savedSettings) {
          settingsInitializedRef.current = true;
          setSettings(normalizeNovelReaderSettings(savedSettings));
        }
        if (!projectData || projectData.id !== projectId) {
          setMissing(true);
          setProject(null);
          return;
        }
        readingContextRef.current = { projectId, signal, session };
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
        else if (effectiveInitialChapterId && ids.has(effectiveInitialChapterId)) nextChapterId = effectiveInitialChapterId;
        else if (savedChapter) nextChapterId = savedChapter.chapterId;
        else nextChapterId = chapterList[0]?.id ?? null;
        setChapterId(nextChapterId);
        const rememberOpening = (percent: number, writeOnLoad: boolean) => {
          pendingReadingPositionRef.current = session && nextChapterId ? {
            session, chapterId: nextChapterId, percent, event: openingEvent, writeOnLoad,
          } : null;
        };

        if (!progressInitializedRef.current) {
          progressInitializedRef.current = true;
          if (restored) {
            // 从搜索返回：滚动位置由 route snapshot 的像素值恢复，这里只补初始百分比显示。
            const pct =
              savedChapter && savedChapter.chapterId === nextChapterId
                ? normalizeNovelProgressPercent(savedChapter.percent)
                : 0;
            setProgressPercent(pct);
            rememberOpening(pct, false);
          } else if (
            !effectiveInitialChapterId &&
            savedChapter &&
            nextChapterId === savedChapter.chapterId &&
            !initialQuery
          ) {
            // 续读：回到上次章节，内容布局完成后按章内比例恢复滚动并重算百分比。
            const pct = normalizeNovelProgressPercent(savedChapter.percent);
            pendingPercentRestoreRef.current = pct;
            setProgressPercent(pct);
            rememberOpening(pct, false);
          } else {
            // 目录点章 / 搜索命中 / 新作品：从章首开始。
            setProgressPercent(0);
            rememberOpening(0, true);
          }
        } else if (nextChapterId !== current) {
          // 同步更新导致当前章失效：回退到可用章节并回到章首。
          flushProgressNow();
          confirmedReadingPositionRef.current = null;
          pendingPercentRestoreRef.current = null;
          setProgressPercent(0);
          rememberOpening(0, true);
        }
      } catch (loadError) {
        if (!cancelled && !signal.aborted && connectionSignal() === signal) {
          setMetaLoading(false);
          setMetaError(describeError(loadError));
        } else if (!cancelled) {
          setReadingSourceChanged(true);
          setMetaLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, version, metaRetry, effectiveInitialChapterId, initialQuery, flushProgressNow, sourceSignal]);

  // Load original and local draft together. A draft/outbox read error must
  // not be treated as proof that the displayed source is an authorized mirror.
  useEffect(() => {
    setChapterError(null);
    if (!chapterId) {
      setReaderSource(null);
      setChapterLoading(false);
      return;
    }
    let cancelled = false;
    const signal = sourceSignal;
    if (signal.aborted || signal !== connectionSignal()) return;
    setChapterLoading(true);
    void (async () => {
      try {
        const [data, drafts, outbox, permit] = await Promise.all([
          getNovelChapter(chapterId, { projectId, signal }),
          getNovelEditDrafts().catch(() => null),
          getNovelDraftOutbox().catch(() => null),
          captureNovelProgressPermit(signal).catch(() => null),
        ]);
        if (cancelled || signal.aborted || connectionSignal() !== signal) return;
        const chapter = data?.projectId === projectId && data.id === chapterId ? data : null;
        // Keep private drafts on disk, but don't present a vanished chapter
        // as a current editable chapter just because its local draft remains.
        const draft = chapter && drafts ? getNovelDraft(drafts, projectId, chapterId) ?? null : null;
        const prior = outbox ? getNovelDraftOutboxRecord(outbox, projectId, chapterId) : null;
        const trustedDraft = !!permit && !!prior && !prior.held &&
          prior.destination === novelDraftDestination(permit.connection) &&
          draftOutboxRecordMatchesDraft(prior, draft);
        const trusted = !!chapter && !!drafts && !!permit && !signal.aborted &&
          (!draft || trustedDraft);
        setReaderSource({ projectId, chapterId, version, chapter, draft, signal, permit: trusted ? permit : null });
      } catch (loadError) {
        if (!cancelled && !signal.aborted && connectionSignal() === signal) setChapterError(describeError(loadError));
      } finally {
        if (!cancelled) setChapterLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [chapterId, projectId, version, chapterRetry, sourceSignal]);

  // Only a successfully loaded real chapter can confirm an opening/switch
  // intent; the metadata promise and chapter's actual source must agree.
  useEffect(() => {
    const position = pendingReadingPositionRef.current;
    const context = readingContextRef.current;
    if (!position || !context || !currentSource?.chapter || currentSourceRef.current !== currentSource ||
        position.session.signal.aborted || context.signal !== position.session.signal ||
        currentSource.signal !== position.session.signal || currentSource.projectId !== position.session.projectId ||
        currentSource.chapterId !== position.chapterId || chapterIdRef.current !== position.chapterId) return;
    pendingReadingPositionRef.current = null;
    confirmedReadingPositionRef.current = position;
    if (position.writeOnLoad) persistReadingPosition(position);
  }, [currentSource, project, chapters, persistReadingPosition]);

  // 本机摘录与想法：读取失败不是空列表，不允许依据未知旧数据新建或覆盖。
  useEffect(() => {
    let cancelled = false;
    const signal=sourceSignal;
    if (signal.aborted || signal !== connectionSignal()) return;
    const isCurrent=()=>!cancelled && !signal.aborted && signal===connectionSignal() && readVersionRef.current===version;
    setAnnotationRead({ projectId, version,sourceSignal:signal,status: "loading" });
    (async () => {
      try {
        const permit = await captureNovelProgressPermit(signal);
        const stored = await readReaderAnnotations(await getNovelAnnotations({projectIds:new Set([projectId])},true), permit, projectId);
        if (isCurrent()) {
          annotationsSourceRef.current=signal;
          setAnnotations(stored);
          setAnnotationRead({ projectId, version,sourceSignal:signal,status: "ready" });
        }
      } catch {
        if (isCurrent()) setAnnotationRead({ projectId, version,sourceSignal:signal,status: "error" });
      }
    })();
    return () => { cancelled = true; };
  }, [projectId, version, annotationRetry, sourceSignal]);

  // 本机书签读取失败与空记录不同；失败时保留上次快照，不依据未知状态覆盖旧位置。
  useEffect(() => {
    let cancelled = false;
    const request = ++bookmarkReadSequence.current;
    const sourceSignal=currentSource?.signal;
    if(!sourceSignal||sourceSignal.aborted||sourceSignal!==connectionSignal())return;
    const isCurrent = () => !cancelled && bookmarkReadSequence.current === request &&
      !sourceSignal.aborted && sourceSignal===connectionSignal() && currentSourceRef.current?.signal===sourceSignal;
    setBookmarkRead({ projectId, version,sourceSignal,status: "loading" });
    (async () => {
      try {
        const stored = await getNovelBookmarks(undefined,true);
        if (isCurrent()) {
          setBookmarks(stored);
          setBookmarkRead({ projectId, version,sourceSignal,status: "ready" });
        }
      } catch {
        if (isCurrent()) setBookmarkRead({ projectId, version,sourceSignal,status: "error" });
      }
    })();
    return () => { cancelled = true; };
  }, [projectId, version, bookmarkRetry,currentSource?.signal]);

  // A live sync refresh is not proof that a cached review was unsubmitted
  // or removed. Keep only the last same-source read, label it as stale and
  // never authorize a write/link from an unconfirmed version.
  useEffect(() => {
    let cancelled = false;
    const signal = sourceSignal;
    if (signal.aborted || signal !== connectionSignal()) return;
    const epoch = ++reviewSubmissionEpoch.current;
    reviewOwnerRef.current = null;
    setCompanionReadStatus({projectId,version,signal,status:"loading"});
    setSubmittedReview(previous=>previous?.projectId===projectId && previous.signal===signal ? {...previous,verified:false}:null);
    const invalidate = () => {
      companionScopeRef.current = null;
      setCompanionRead(previous => previous?.signal === signal ? null : previous);
      reviewOwnerRef.current = null;
      ++reviewSubmissionEpoch.current;
      setSubmittedReview(null);
    };
    signal.addEventListener("abort", invalidate, { once: true });
    const isCurrent = () => !cancelled && !signal.aborted && connectionSignal() === signal &&
      reviewSubmissionEpoch.current === epoch && readVersionRef.current===version;
    void (async () => {
      const [snapshotResult,outboxResult,connectionResult,mirrorResult] = await Promise.allSettled([
        getNovelCompanionSnapshot(projectId),getNovelDraftOutbox(),loadConnection(),loadNovelMirrorDestination(),
      ]);
      if (!isCurrent()) return;
      if(snapshotResult.status==="rejected" || connectionResult.status==="rejected" || mirrorResult.status==="rejected"){
        // Failed reads are not a successful empty review list.
        companionScopeRef.current=null;
        setCompanionReadStatus({projectId,version,signal,status:"error"});
        return;
      }
      const snapshotRow=snapshotResult.value,connection=connectionResult.value,mirrorDestination=mirrorResult.value;
      const scope = createNovelCompanionScope(projectId, snapshotRow, connection, mirrorDestination, signal);
      // A genuinely unpaired phone may view its own old cache read-only. A
      // changed/unknown paired destination must never display an old mirror.
      const localData = !scope && connection === null && snapshotRow?.projectId === projectId
        ? parseNovelCompanionSnapshot(snapshotRow.payload) : null;
      const data = scope?.data ?? (localData?.projectId === projectId ? localData : null);
      if (!data) {
        companionScopeRef.current = null;
        setCompanionRead(null);
        setSubmittedReview(null);
        setCompanionReadStatus({projectId,version,signal,status:"ready"});
        return;
      }
      let ack: number | null = null;
      let seen: ReviewSeenMap | null = null;
      if (scope) {
        const [ackResult, seenResult] = await Promise.allSettled([
          getNovelSettingAck(projectId, scope), getNovelReviewSeen(projectId, scope),
        ]);
        if (!isCurrent()) return;
        ack = ackResult.status === "fulfilled" ? ackResult.value : null;
        seen = seenResult.status === "fulfilled" ? seenResult.value : null;
        // Once, for a confirmed first read of this source only. A failed read
        // or write is not proof that old review issues have been seen.
        if (seenResult.status === "fulfilled" && seen === null) {
          const seeded = buildReviewSeen(scope.data.reviewIssues);
          try { await saveNovelReviewSeen(projectId, seeded, scope); seen = seeded; }
          catch { /* local baseline remains uninitialized; no retry loop */ }
        }
      }
      if (!isCurrent()) return;
      companionScopeRef.current = scope;
      setCompanionRead({ projectId,version,signal,data,scope,ack,seen });
      setCompanionReadStatus({projectId,version,signal,status:"ready"});
      if (scope) {
        reviewOwnerRef.current = {...scope,version};
        if(outboxResult.status==="fulfilled"){
          setSubmittedReview({projectId,signal,destination:scope.destination,version,verified:true,
            ids:collectSubmittedReviewIssueIds(outboxResult.value,projectId,scope.destination,mirrorDestination)});
        }else{
          setSubmittedReview(previous=>previous?.projectId===projectId && previous.signal===signal &&
            previous.destination===scope.destination ? {...previous,verified:false}:null);
        }
      } else setSubmittedReview(null);
    })();
    return () => {
      cancelled = true;
      signal.removeEventListener("abort", invalidate);
      companionScopeRef.current = null;
      reviewOwnerRef.current = null;
      ++reviewSubmissionEpoch.current;
    };
  }, [projectId, version,companionRetry,sourceSignal]);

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
  // Keep the last source of this chapter during a refresh, never another chapter or project.
  const activeChapter = scopedSource?.chapter ?? null;
  const paragraphs = useMemo(
    () =>
      draft
        ? splitNovelDraftParagraphs(draft.content)
        : activeChapter
          ? splitNovelParagraphs(activeChapter.content)
          : [],
    [draft, activeChapter],
  );
  const selectionContent=draft?.content??activeChapter?.content??"";
  const markerMode: NovelMarkerChapterContext["mode"] = draft ? "editor" : "reader";
  const selectionContentRef=useRef(selectionContent);selectionContentRef.current=selectionContent;
  const markerModeRef=useRef(markerMode);markerModeRef.current=markerMode;
  const paragraphsRef=useRef(paragraphs);paragraphsRef.current=paragraphs;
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
  /** 段落边注统计全部意见；有未解决意见时优先打开该意见。 */
  const issueParagraphMap = useMemo(
    () => buildReaderReviewParagraphMap(chapterReviewIssues, paragraphs, returnedIssueIds),
    [chapterReviewIssues, paragraphs, returnedIssueIds],
  );
  const reviewUpdateCount = useMemo(
    () => (companion ? diffReviewSeen(companion.reviewIssues, reviewSeen).updates.length : 0),
    [companion, reviewSeen],
  );

  // 摘录与想法：只保留当前作品、当前目录仍存在的章节；页签徽标按收敛后的条数计。
  const scopedAnnotations = useMemo(() => {
    const chapterIds = new Set(chapters.map((item) => item.id));
    if(!annotationsSourceRef.current || annotationsSourceRef.current.aborted || annotationsSourceRef.current!==connectionSignal())return {};
    return normalizeNovelAnnotations(annotations, {
      projectIds: new Set([projectId]),
      chapters: { [projectId]: chapterIds },
    },true);
  }, [annotations, chapters, projectId,scopedSource?.signal]);
  const cachedNotes = notesResult?.projectId===projectId && notesResult.sourceSignal===scopedSource?.signal &&
    !notesResult.sourceSignal.aborted ? notesResult : null;
  const notesEntries = cachedNotes?.version === version &&
    cachedNotes.annotations === scopedAnnotations && cachedNotes.chapters === chapters &&
    cachedNotes.paragraphs === paragraphs ? cachedNotes.entries : null;
  const notesReady = annotationStatus==="ready" && !!currentSource && notesEntries!==null;
  const visibleNotes = notesEntries??cachedNotes?.entries??null;
  const sheetScroll = useReaderSheetScroll({ open: sheetOpen, tab: sheetTab, projectId, sourceSignal: sheetSignal, chapterId,
    contentReady: sheetTab === "toc" ? !metaLoading : sheetTab === "notes" ? visibleNotes !== null : bookmarkStatus === "ready" });
  const requireCurrentNotes=()=>{
    if(notesReady)return true;
    showToast(annotationStatus==="error"?"摘录读取失败，当前输入仍保留，请重新读取":"正在更新摘录，当前输入仍保留，请稍候","info","top");
    if(annotationStatus==="error")setAnnotationRetry(value=>value+1);
    return false;
  };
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
    },false,true);
  }, [bookmarks, chapters, projectId]);
  const bookmarkSnapshotRef = useRef({ status: bookmarkStatus, records: scopedBookmarks });
  bookmarkSnapshotRef.current = { status: bookmarkStatus, records: scopedBookmarks };
  // Actions bind to the view that painted this exact row, not to whatever
  // chapter or computer happens to be active when a delayed press arrives.
  const bookmarkListOwner: BookmarkViewOwner | null = currentSource?.chapter ? {
    projectId, version, sourceSignal: currentSource.signal, readerChapterId: currentSource.chapterId,
  } : null;
  const bookmarkCount = useMemo(
    () => bookmarkStatus === "ready" ? countNovelBookmarksForBook(scopedBookmarks, projectId) : 0,
    [bookmarkStatus, scopedBookmarks, projectId],
  );
  const currentBookmark = useMemo(
    () => (bookmarkStatus === "ready" && chapterId ? getNovelBookmark(scopedBookmarks, projectId, chapterId) : null),
    [bookmarkStatus, scopedBookmarks, projectId, chapterId],
  );
  const bookmarkBusy = bookmarkOperation !== null;
  const bookmarkActionLabel = bookmarkOperation === "save" ? "正在保存书签" : bookmarkBusy ? "正在移除书签"
    : bookmarkStatus === "error" ? "重新读取本机书签" : bookmarkStatus === "loading" ? "正在读取书签"
      : currentBookmark ? "移出书签" : "加入书签";
  const bookmarkActionText = bookmarkOperation === "save" ? "保存中" : bookmarkBusy ? "移除中"
    : bookmarkStatus === "error" ? "重读书签" : bookmarkStatus === "loading" ? "读取中"
      : currentBookmark ? "已加书签" : "加书签";
  const bookmarkEntries = useMemo(
    () => listNovelBookBookmarks(scopedBookmarks, projectId, chapters),
    [scopedBookmarks, projectId, chapters],
  );
  // 当前章按段保留全部可见记录；组件只对能够唯一核对的范围着色。
  const paragraphAnnotations = useMemo(() => {
    const rows: NovelAnnotation[][] = paragraphs.map(() => []);
    const chapter = scopedAnnotations[projectId]?.[chapterId ?? ""] ?? {};
    for (const [key, annotation] of Object.entries(chapter)) {
      const index = Number(key.split("|")[0]);
      if (rows[index] && !annotation.conflict?.localDeleted) rows[index].push(annotation);
    }
    return rows;
  }, [paragraphs, scopedAnnotations, projectId, chapterId]);
  const paragraphMarkerSummaries = useMemo(
    () => paragraphAnnotations.map((records,index)=>summarizeSavedNovelMarkers(records,paragraphs[index]??"",
      {content:selectionContent,paragraphIndex:index,mode:markerMode})),
    [paragraphAnnotations, paragraphs, selectionContent, markerMode],
  );
  // 本轮面板初始对象不可在正文刷新后偷偷切换为另一条记录。
  const paraExisting = paraTarget?.initialAnnotation ?? null;
  const paraDestination = paraTarget?.createScopedBinding || paraExisting?.id ? "paired" : "local";
  const paraRecords = paraTarget ? scopedAnnotations[paraTarget.projectId]?.[paraTarget.chapterId] : undefined;
  const paraCurrentRecord = !paraTarget ? null : paraExisting?.id
    ? paraRecords?.[`${paraTarget.paraIndex}|${paraExisting.id}`] ?? null
    : paraExisting ? paraRecords?.[String(paraTarget.paraIndex)] ?? null
    : paraTarget.createScopedBinding ? null
    : getNovelAnnotation(scopedAnnotations, paraTarget.projectId, paraTarget.chapterId, paraTarget.paraIndex) ?? null;
  const paraBinding = paraTarget?.createScopedBinding || paraExisting?.sourceBinding;
  const paraBlocked = !paraTarget ? null :
    paraTarget.reselectConflict ? paraTarget.reselectConflict :
    paraTarget.projectId !== projectId || paraTarget.chapterId !== chapterId ||
    !paraTarget.sourceSignal || paraTarget.sourceSignal.aborted || paraTarget.sourceSignal !== connectionSignal() ||
    paraTarget.sourceContent !== selectionContent || paraTarget.sourceMode !== markerMode || paragraphs[paraTarget.paraIndex] !== paraTarget.paragraph
      ? "原文或来源已变化，当前输入仍保留，请复制后重新选择。"
      : chapterError || annotationStatus === "error" ? "正文或摘录读取失败，当前输入仍保留。"
      : !currentSource || annotationStatus !== "ready" ? "正在更新正文和摘录，当前输入仍保留。"
      : (paraDestination === "paired" && (!currentSource.permit || !paraBinding || annotationPermitBinding(currentSource.permit) !== paraBinding))
        ? "批注来源无法核对，当前输入仍保留。"
      : (paraExisting === null) !== (paraCurrentRecord === null) || (paraCurrentRecord && paraExisting && (
        paraCurrentRecord.id !== paraExisting.id || paraCurrentRecord.localRecordVersion !== paraExisting.localRecordVersion ||
        paraCurrentRecord.scopedRecordVersion !== paraExisting.scopedRecordVersion || paraCurrentRecord.savedAt !== paraExisting.savedAt ||
        paraCurrentRecord.excerpt !== paraExisting.excerpt || paraCurrentRecord.note !== paraExisting.note ||
         paraCurrentRecord.kind !== paraExisting.kind || paraCurrentRecord.kindUnverified !== paraExisting.kindUnverified))
        ? "原记录已变化，当前输入仍保留，请复制后重新核对。"
      : paraExisting && (paraExisting.kindUnverified || paraExisting.syncState === "unverified" || !(paraExisting.id ? paraExisting.scopedRecordVersion : paraExisting.localRecordVersion))
        ? "记录版本无法核对，当前输入仍保留。" : null;
  const readerTypography = useMemo(() => novelReadingTypography(settings), [settings]);

  activeChapterIdRef.current = activeChapter?.id ?? null;
  const readingContext = readingContextRef.current;
  snapshotRef.current = {
    projectId,
    chapterId,
    scrollY: scrollYRef.current,
    findQuery,
    findIndex: activeHitIndex >= 0 ? activeHitIndex : 0,
    sourceSignal:
      readingContext?.projectId === projectId && !readingContext.signal.aborted
        ? readingContext.signal
        : snapshotRef.current.sourceSignal,
  };

  const previousChapterIdRef = useRef({ projectId, chapterId });
  // 切章：回到顶部、收起抽屉、清掉旧命中布局；有关键词时在新章重新定位第一处命中。
  // 注意：首次进入「续读章节」时也会触发这里，但 pendingPercentRestoreRef 要保留给正文布局后恢复。
  useEffect(() => {
    if (previousChapterIdRef.current.projectId === projectId && previousChapterIdRef.current.chapterId === chapterId) return;
    previousChapterIdRef.current = { projectId, chapterId };
    setSheetOpen(false);
    setSettingsOpen(false);
    setParaTarget(null);
    setAnnotationDelete(null);
    setBookmarkDelete(null);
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
  }, [chapterId, projectId]);

  const recordVisibleReadingPosition = useCallback((id: string, percent: number) => {
    const context = readingContextRef.current;
    if (!currentSource?.chapter || currentSourceRef.current !== currentSource ||
        currentSource.chapterId !== id || chapterIdRef.current !== id || currentSource.projectId !== projectId ||
        !context?.session || context.projectId !== projectId || context.signal !== currentSource.signal || context.signal.aborted) return;
    const prior = confirmedReadingPositionRef.current;
    if (prior?.chapterId === id && prior.percent === percent && prior.session.signal === context.signal &&
        prior.session.projectId === projectId) return;
    // A layout matching the original pending entrance uses that entrance's
    // ticket; it must not outrank later navigation just because layout was slow.
    const pending = pendingReadingPositionRef.current;
    const position: ReadingPosition = pending?.chapterId === id && pending.percent === percent &&
      pending.session.signal === context.signal && pending.session.projectId === projectId
      ? pending : { session: context.session, chapterId: id, percent, event: captureNovelReadingEvent(projectId, context.signal) };
    pendingReadingPositionRef.current = null;
    confirmedReadingPositionRef.current = position;
    scheduleProgressPersist(position);
  }, [currentSource, projectId, scheduleProgressPersist]);

  const isCurrentReadingLayout = useCallback(() =>
    !sourceSignal.aborted && sourceSignal === connectionSignal() &&
    chapterIdRef.current === chapterId && currentSourceRef.current === currentSource && (!currentSource ||
      (currentSource.chapterId === chapterIdRef.current && currentSource.projectId === projectId)),
  [currentSource, projectId, sourceSignal, chapterId]);

  const captureProgress = useCallback(
    (offsetY: number, contentHeight?: number, viewportHeight?: number) => {
      if(pageStagingRef.current())return;
      const activeId = activeChapterIdRef.current;
      if (!activeId || activeId !== chapterIdRef.current || !currentSource || currentSource.chapterId !== activeId ||
          currentSourceRef.current !== currentSource) return;
      const height = contentHeight ?? contentHeightRef.current;
      const viewport = viewportHeight ?? viewportHeightRef.current;
      if (!(height > 0) || !(viewport > 0)) return;
      const pct = normalizeNovelProgressPercent(novelScrollRatio(offsetY, height, viewport));
      progressInitializedRef.current = true;
      setProgressPercent((prev) => (prev === pct ? prev : pct));
      recordVisibleReadingPosition(activeId, pct);
    },
    [currentSource, recordVisibleReadingPosition],
  );

  // 恢复待处理的初始滚动（搜索返回的像素位置 / 续读的章内比例），并立即重算进度。
  const tryRestorePendingScroll = useCallback(
    (contentHeight: number) => {
      const activeId = activeChapterIdRef.current;
      if (!activeId || activeId !== chapterIdRef.current || !currentSource || !isCurrentReadingLayout()) return false;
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
    [captureProgress, currentSource, isCurrentReadingLayout],
  );

  const handleScroll = useCallback(
    (event: NativeScrollEvent) => {
      if (!isCurrentReadingLayout()) return;
      const y = Math.max(0, event.contentOffset.y);
      // A page turn is speculative until the real native offset round-trips.
      if(pagePendingRef.current())return;
      scrollYRef.current = y;
      snapshotRef.current = { ...snapshotRef.current, scrollY: y };
      const height = event.contentSize?.height==null ? contentHeightRef.current : Math.max(0,event.contentSize.height-pageTailRef.current);
      const viewport = event.layoutMeasurement?.height ?? viewportHeightRef.current;
      if (height > 0) contentHeightRef.current = height;
      if (viewport > 0) viewportHeightRef.current = viewport;
      captureProgress(y, height, viewport);
      pageScrollNoticeRef.current(y);

      if (paragraphs.length > 0 && viewport > 0) {
        // Native row layouts can arrive after the first scroll event. Never
        // turn a missing measurement into a confirmed jump to the last paragraph.
        let candidate: number | null = null;
        for (let index = 0; index < paragraphs.length; index += 1) {
          const top = blockOffsetsRef.current[index];
          const blockHeight = blockHeightsRef.current[index];
          if (top == null || !(blockHeight > 0)) continue;
          if (top + blockHeight > y + 12 && top < y + viewport - 12) {
            candidate = index;
            break;
          }
        }
        const last = paragraphs.length - 1;
        const lastTop = blockOffsetsRef.current[last], lastHeight = blockHeightsRef.current[last];
        if (candidate == null && lastTop != null && lastHeight > 0 && y >= lastTop + lastHeight) {
          candidate = last; // footer below a measured final paragraph
        } else if (candidate == null && blockOffsetsRef.current[0] != null &&
                   y + viewport <= blockOffsetsRef.current[0]) {
          candidate = 0; // chapter title before the first measured paragraph
        }
        if (candidate != null) setVisibleParagraphIndex(candidate);
      }
    },
    [captureProgress, isCurrentReadingLayout, paragraphs.length],
  );

  const handleContentSizeChange = useCallback(
    (_width: number, rawHeight: number) => {
      if (!isCurrentReadingLayout()) return;
      const height=Math.max(0,rawHeight-pageTailRef.current);
      contentHeightRef.current = height;
      if(nativeNovelPageLayoutAvailable)setPageMetrics(prev=>Math.abs(prev.contentHeight-height)<0.5?prev:{...prev,contentHeight:height});
      if (tryRestorePendingScroll(height)) return;
      if(pagePendingRef.current())return;
      captureProgress(scrollYRef.current, height, viewportHeightRef.current);
    },
    [captureProgress, isCurrentReadingLayout, tryRestorePendingScroll],
  );

  const handleViewportLayout = useCallback(
    (event: LayoutChangeEvent) => {
      if (!isCurrentReadingLayout()) return;
      viewportHeightRef.current = event.nativeEvent.layout.height;
      const {width,height:viewportHeight}=event.nativeEvent.layout;
      if(nativeNovelPageLayoutAvailable)setPageMetrics(prev=>prev.width===width && prev.height===viewportHeight?prev:{...prev,width,height:viewportHeight});
      const height = contentHeightRef.current;
      if (height > 0 && tryRestorePendingScroll(height)) return;
      if(pagePendingRef.current())return;
      captureProgress(scrollYRef.current, height, event.nativeEvent.layout.height);
    },
    [captureProgress, isCurrentReadingLayout, tryRestorePendingScroll],
  );

  const scrollToFindBlock = useCallback(
    (block: number, animated: boolean) => {
      if(pageStagingRef.current())return;
      if (!isCurrentReadingLayout()) return;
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
      pageLocateRef.current();
      scrollRef.current?.scrollTo({ y: target, animated });
      if (contentHeightRef.current > 0 && viewportHeightRef.current > 0) {
        captureProgress(target, contentHeightRef.current, viewportHeightRef.current);
      }
    },
    [captureProgress, isCurrentReadingLayout],
  );

  const scrollToParagraphIndex = useCallback(
    (index: number, animated = true) => {
      if(pageStagingRef.current())return;
      if (!isCurrentReadingLayout() || !Number.isInteger(index) || index < 0) return;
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
      pageLocateRef.current();
      scrollRef.current?.scrollTo({ y: target, animated });
      if (contentHeightRef.current > 0 && viewportHeightRef.current > 0) {
        captureProgress(target, contentHeightRef.current, viewportHeightRef.current);
      }
      setHighlightPara(index);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => setHighlightPara(null), 2600);
    },
    [captureProgress, isCurrentReadingLayout],
  );

  const handleBlockLayout = useCallback(
    (block: number, event: LayoutChangeEvent) => {
      if (!isCurrentReadingLayout()) return;
      // All measurement owners are direct siblings inside readerCard, the
      // first child of ScrollView (no top inset). Nested text reports row-local y.
      blockOffsetsRef.current[block] = event.nativeEvent.layout.y;
      blockHeightsRef.current[block] = event.nativeEvent.layout.height;
      if (pendingBlockRef.current === block) scrollToFindBlock(block, false);
      if (pendingLocateParaRef.current === block) scrollToParagraphIndex(block, false);
    },
    [isCurrentReadingLayout, scrollToFindBlock, scrollToParagraphIndex],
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

  // Changing actual text/source invalidates an ongoing reading stream;
  // unrelated annotation/progress versions leave the same stream untouched.
  useEffect(() => {
    readAloud.exit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId,scopedSource?.signal,selectionContent,markerMode]);

  /** A retry is the exact same loaded source and current paragraph, not a new
   * authorization. Later automatic reports may supersede an older request, but
   * only the latest visible request can affect feedback. */
  const reportPosition = useCallback((source: ProgressAttempt["source"], paragraphIndex: number,
    chapterTitle: string, percent: number, retry = false) => {
    if (!progressMountedRef.current || !sameReaderProgressSource(currentSourceRef.current,source) || latestParagraphRef.current !== paragraphIndex ||
        (retry && source.signal.aborted)) return;
    const previous = progressAttemptRef.current;
    if (previous && sameReaderProgressSource(previous.source,source) && previous.paragraphIndex === paragraphIndex) return;
    const attempt = { id: ++progressSequence.current, source, paragraphIndex, chapterTitle, percent };
    progressAttemptRef.current = attempt;
    lastReportedParagraphRef.current = paragraphIndex;
    if (retry) setPositionRetrying(attempt);
    const isLatest = () => progressMountedRef.current && progressSequence.current === attempt.id &&
      sameReaderProgressSource(displaySourceRef.current,source) && latestParagraphRef.current === paragraphIndex && !source.signal.aborted;
    void reportNovelProgress(source.projectId, {
      chapterId: source.chapterId,
      chapterTitle,
      paragraphIndex,
      mode: "read",
      percent,
    }, source.permit ?? undefined).then(outcome => {
      if (!isLatest()) return;
      setPositionProblem(null);
      progressWarningRef.current = null;
      if (retry) showToast(novelProgressOutcomeLabel(outcome, "read"), "info", "top");
    }).catch(error => {
      if (!isLatest()) return;
      const label = novelProgressFailureLabel(error);
      setPositionProblem({ ...attempt, label });
      if (retry || !sameReaderProgressSource(progressWarningRef.current,source)) {
        progressWarningRef.current = source;
        showToast(`${label}，可在更多阅读操作重试。`, "warn", "top");
      }
    }).finally(() => {
      if (progressAttemptRef.current?.id === attempt.id) progressAttemptRef.current = null;
      if (retry && progressMountedRef.current) setPositionRetrying(current => current?.id === attempt.id ? null : current);
    });
  }, [showToast]);

  useEffect(() => {
    if (!currentSource) return;
    const source = currentSource;
    const invalidate = () => {
      setPositionProblem(previous => previous?.source.signal === source.signal ? null : previous);
      setPositionRetrying(previous => previous?.source.signal === source.signal ? null : previous);
      if (progressAttemptRef.current?.source.signal === source.signal) {
        ++progressSequence.current;
        progressAttemptRef.current = null;
      }
    };
    source.signal.addEventListener("abort", invalidate, { once: true });
    if (source.signal.aborted) invalidate();
    return () => source.signal.removeEventListener("abort", invalidate);
  }, [currentSource]);

  // I：段落滚动变化节流上报。只对自然的新位置自动上报，失败不无限重试。
  useEffect(() => {
    if (!chapterId || !currentSource || chapterLoading || paragraphs.length === 0) return;
    if (!sameReaderProgressSource(lastProgressSourceRef.current,currentSource)) {
      lastReportedParagraphRef.current = -1;
    }
    lastProgressSourceRef.current = currentSource;
    if (Date.now() < ignoreProgressUntilRef.current) {
      lastReportedParagraphRef.current = visibleParagraphIndex;
      return;
    }
    if (lastReportedParagraphRef.current === visibleParagraphIndex) return;

    const source = currentSource;
    const timer = setTimeout(() => {
      if (currentSourceRef.current !== source) return;
      const paragraphIndex = Math.max(0, Math.min(visibleParagraphIndex, paragraphs.length - 1));
      if (Date.now() < ignoreProgressUntilRef.current) return;
      const percent = Math.round(((paragraphIndex + 1) / paragraphs.length) * 100);
      reportPosition(source, paragraphIndex, displayTitle, percent);
    }, 450);

    return () => clearTimeout(timer);
  }, [chapterId, chapterLoading, currentSource, displayTitle, paragraphs.length, visibleParagraphIndex, reportPosition]);

  // I：消费 C 写入的接力目标；消费后立即清除，避免再次进入重复定位。
  // R14：只接受与本次已加载正文同一来源 signal、且为阅读模式的目标。
  useEffect(() => {
    if (!chapterId || paragraphs.length === 0) return;
    if (!currentSource?.chapter || currentSource.projectId !== projectId ||
        currentSource.chapterId !== chapterId) return;
    const target = consumePendingHandoffTarget(projectId, chapterId, currentSource.signal, "read");
    if (!target) return;

    const rawIndex = Number(target.paragraphIndex);
    const paragraphIndex = Number.isFinite(rawIndex)
      ? Math.max(0, Math.min(Math.trunc(rawIndex), paragraphs.length - 1))
      : 0;

    setHandoffBanner({
      paragraphIndex,
      requestedParagraphIndex: Number.isFinite(rawIndex) ? Math.max(0, Math.trunc(rawIndex)) : 0,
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
    currentSource,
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

  const endHandleDrag=useCallback(()=>{
    const drag=handleDragRef.current;handleDragRef.current=null;
    if(drag?.timer)clearInterval(drag.timer);
    setDragOrigin(null);setSelectionDragging(false);
  },[]);
  const clearSelection = useCallback(() => {
    endHandleDrag();selectionRef.current=null;setSelection(null);
  }, [endHandleDrag]);
  const registerSelectionProbe=useCallback((index:number,probe:ParagraphSelectionProbe|null)=>{
    if(probe)selectionProbes.current.set(index,probe);else selectionProbes.current.delete(index);
  },[]);
  const selectionScopeRef=useRef({signal:scopedSource?.signal,content:selectionContent,mode:markerMode,chapterId,projectId});
  useEffect(()=>{
    const previous = selectionScopeRef.current;
    const changed = previous.signal!==scopedSource?.signal || previous.content!==selectionContent || previous.mode!==markerMode ||
      previous.chapterId!==chapterId || previous.projectId!==projectId;
    selectionScopeRef.current = {signal:scopedSource?.signal,content:selectionContent,mode:markerMode,chapterId,projectId};
    if (changed) {
      clearSelection();
      const pending = reselectDraftRef.current;
      if (pending) {
        const sameScope = pending.target.projectId === projectId && pending.target.chapterId === chapterId &&
          pending.target.sourceSignal === scopedSource?.signal && !scopedSource?.signal.aborted;
        if (!sameScope) reselectDraftRef.current = null;
        // Restore the old read-only draft if it was the active reading task.
        // If a different overlay is already in use, retain it for the next
        // annotation entrance, rather than stacking another modal.
        else if (!sheetOpen && !settingsOpen && !moreOpen && !paraTarget && !settingOpen && !reviewOpen && !exportOpen && !restoreTarget && !annotationDelete && !bookmarkDelete) {
          reselectDraftRef.current = null;
          annotationNoteRef.current = pending.note;
          setParaTarget(pending.target);
        }
      }
    }
  },[scopedSource?.signal,selectionContent,markerMode,chapterId,projectId,clearSelection,sheetOpen,settingsOpen,moreOpen,paraTarget,settingOpen,reviewOpen,exportOpen,restoreTarget,annotationDelete,bookmarkDelete]);
  useEffect(()=>()=>{const drag=handleDragRef.current;handleDragRef.current=null;if(drag?.timer)clearInterval(drag.timer)},[]);
  useEffect(()=>{if(!selection && handleDragRef.current)endHandleDrag()},[selection,endHandleDrag]);

  // 点目录 / 上一章 / 下一章：显式切章从章首开始，并先落盘上一章进度。
  const changeChapter = useCallback(
    (id: string) => {
      if(sourceSignal.aborted || sourceSignal !== connectionSignal() || pageStagingRef.current())return;
      if (id === chapterIdRef.current) {
        setSheetOpen(false);
        return;
      }
      chooseReadingPosition(id, 0);
      progressInitializedRef.current = true;
      pendingPercentRestoreRef.current = null;
      restoreScrollPendingRef.current = null;
      setProgressPercent(0);
      setSettingsOpen(false);
      setSheetOpen(false);
      setParaTarget(null);
      setAnnotationDelete(null);
      setChapterId(id);
    },
    [chooseReadingPosition, sourceSignal],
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
    settingsInitializedRef.current=true;
    settingsRef.current=normalized;
    setSettings(normalized);
    setSettingsSaveStatus("saving");
    const {sequence,completion}=persistReaderSettingsSoon(normalized);
    latestSettingWriteRef.current=sequence;
    const current=()=>progressMountedRef.current && latestSettingWriteRef.current===sequence && readerSettingSequence===sequence;
    void completion.then(saved=>{
      if(saved&&current())setSettingsSaveStatus("saved");
    },()=>{
      if(current()){
        setSettingsSaveStatus("failed");
        showToast("阅读偏好尚未保存，当前设置仍然生效","warn","top");
      }
    });
  }, [showToast]);

  const resetSettings = useCallback(() => {
    applySettings(DEFAULT_NOVEL_READER_SETTINGS);
  }, [applySettings]);

  const openSearch = useCallback(() => {
    flushProgressNow();
    setSettingsOpen(false);
    setSheetOpen(false);
    nav.push("novel_search", undefined, undefined, undefined, { projectId });
  }, [flushProgressNow, nav, projectId]);

  const openEditor = useCallback(
    (reviewIssue?: CompanionReviewIssue | null) => {
      if (!chapterId || !currentSourceRef.current?.chapter || currentSourceRef.current.signal.aborted) {
        showToast("正文正在更新，请稍候再编辑","info","top");
        return;
      }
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
    [chapterId, clearSelection, closeFind, flushProgressNow, nav, projectId,showToast],
  );

  // 从审校面板进编辑器：关闭面板并携带意见上下文。
  const handleEditIssue = useCallback(
    (issue: CompanionReviewIssue) => {
      if(!companionFreshRef.current || !currentSourceRef.current?.chapter ||
        issue.chapterId!==chapterId || issue.projectId!==projectId ||
        !companion?.reviewIssues.includes(issue)){
        showToast("审校意见正在更新，请重新核对后再关联修改","warn","top");
        return;
      }
      setReviewOpen(false);
      openEditor(issue);
    },
    [openEditor,chapterId,projectId,companion,showToast],
  );

  // 只用真实证据唯一定位；缺少证据时明确提示仅按记录段号，失败保留详情。
  const handleLocateIssue = useCallback(
    (issue: CompanionReviewIssue) => {
      if(!currentSourceRef.current || currentSourceRef.current.signal.aborted ||
        issue.projectId!==projectId || issue.chapterId!==chapterId){
        showToast("正文正在更新，请稍候再定位","info","top");
        return;
      }
      const index = locateReviewParagraph(issue, paragraphs);
      if (index < 0) {
        showToast("原文证据不存在或定位不唯一，意见仍保留在当前面板", "warn");
        return;
      }
      if(!normalizeEvidenceKey(issue.evidence))showToast("仅按记录段号定位，尚无原文证据", "info");
      setReviewOpen(false);
      scrollToParagraphIndex(index);
    },
    [paragraphs, scrollToParagraphIndex, showToast,projectId,chapterId],
  );

  // 设定条目定位：按名称 / 别名在本章正文查找。
  const handleLocateEntry = useCallback(
    (entry: CompanionEntry) => {
      if(!currentSourceRef.current || currentSourceRef.current.signal.aborted){
        showToast("正文正在更新，请稍候再定位","info","top");return;
      }
      const keywords = [entry.name, ...entry.aliases].filter(Boolean);
      const index = paragraphs.findIndex((paragraph) =>
        keywords.some((keyword) => paragraph.includes(keyword)),
      );
      if (index < 0) {
        showToast(`本章正文未提及「${entry.name}」`, "warn");
        return;
      }
      setSettingOpen(false);
      scrollToParagraphIndex(index);
    },
    [paragraphs, scrollToParagraphIndex, showToast],
  );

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

  const handleAckReviewSeen = useCallback(async () => {
    const scope = companionScope;
    if (!scope || scope.signal.aborted || companionScopeRef.current !== scope) {
      showToast("审校快照来源未核实或已变化，请同步后重试", "warn");
      return;
    }
    const seen = buildReviewSeen(scope.data.reviewIssues);
    try {
      await saveNovelReviewSeen(projectId, seen, scope);
      if (companionScopeRef.current === scope && !scope.signal.aborted) {
        setCompanionRead(previous => previous?.scope === scope ? { ...previous, seen } : previous);
      }
    } catch {
      if (companionScopeRef.current === scope && !scope.signal.aborted) showToast("审校已读状态保存失败，请重试", "danger");
    }
  }, [companionScope, projectId, showToast]);

  // 从编辑返回前重新核对，不能把旧镜像上的意见认领到下一台电脑。
  const refreshReturnedIssueIds = useCallback(async () => {
    const owner = reviewOwnerRef.current;
    if (!owner || owner.projectId !== projectId || owner.signal.aborted || connectionSignal() !== owner.signal ||
        owner.version!==readVersionRef.current) return;
    setSubmittedReview(previous=>previous?.signal===owner.signal && previous.destination===owner.destination
      ? {...previous,verified:false}:previous);
    const epoch = ++reviewSubmissionEpoch.current;
    try {
      const [outbox, connection, mirrorDestination] = await Promise.all([
        getNovelDraftOutbox(), loadConnection(), loadNovelMirrorDestination(),
      ]);
      const destination = !isLegacyConnection(connection) ? novelDraftDestination(connection) : null;
      if (owner.signal.aborted || reviewOwnerRef.current !== owner || reviewSubmissionEpoch.current !== epoch ||
          destination !== owner.destination || mirrorDestination !== owner.destination) return;
      setSubmittedReview({projectId,signal:owner.signal,destination,version:owner.version,verified:true,
        ids:collectSubmittedReviewIssueIds(outbox,projectId,destination,mirrorDestination)});
    } catch {
      // Keep the prior same-source cache, but its unverified flag prevents a false current status.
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

  const openRestore = useCallback(() => {
    const source = currentSourceRef.current;
    if (restoreBusyRef.current || !source?.chapter || !source.draft ||
        source.projectId !== projectId || source.chapterId !== chapterId ||
        source.signal.aborted || connectionSignal() !== source.signal) return;
    setRestoreTarget({
      projectId: source.projectId, chapterId: source.chapterId, signal: source.signal,
      expectedDraft: { ...source.draft },
    });
  }, [chapterId, projectId]);

  const confirmRestore = useCallback(async () => {
    const target = restoreTarget;
    if (!target || restoreBusyRef.current) return;
    const source = currentSourceRef.current;
    if (!source?.chapter || source.projectId !== target.projectId || source.chapterId !== target.chapterId ||
        source.signal !== target.signal || target.signal.aborted || connectionSignal() !== target.signal ||
        !sameNovelEditDraftVersion(source.draft, target.expectedDraft)) {
      setRestoreTarget(null);
      showToast("章节或本机草稿已变化，请重新核对再还原", "warn");
      return;
    }
    restoreBusyRef.current = true;
    setRestoreBusy(true);
    try {
      await deleteNovelEditDraft(target.projectId, target.chapterId, target);
      // A later refresh may produce a new source object for the same draft.
      // Remove only the exact displayed snapshot that was actually confirmed.
      setReaderSource(previous =>
        previous && previous.projectId === target.projectId && previous.chapterId === target.chapterId &&
        previous.signal === target.signal && sameNovelEditDraftVersion(previous.draft, target.expectedDraft)
          ? { ...previous, draft: null, permit: null } : previous);
      setRestoreTarget(null);
      if (currentSourceRef.current === source && !target.signal.aborted) showToast("已还原为电脑原稿");
    } catch (restoreError) {
      setRestoreTarget(null);
      showToast(`未能还原原稿：${describeError(restoreError)}`, "danger");
    } finally {
      restoreBusyRef.current = false;
      setRestoreBusy(false);
    }
  }, [restoreTarget, showToast]);

  // ── 摘录与想法（仅本机 kv；不写原稿、不入同步） ─────────────────────────────

  // 目录抽屉「摘录与想法」页签的列表：仅在该页签打开时读取草稿与相关章节正文，按有效正文判定「原段落已变化」。
  useEffect(() => {
    if (!sheetOpen || sheetTab !== "notes" || annotationStatus !== "ready") return;
    let cancelled = false;
    const noteContext = readingContextRef.current;
    const signal = currentSource?.signal ?? (noteContext?.projectId === projectId ? noteContext.signal : undefined);
    if (!signal || signal.aborted || connectionSignal() !== signal) return;
    (async () => {
      const bookStore = scopedAnnotations[projectId] ?? {};
      const annotatedChapterIds = Object.keys(bookStore);
      const effective: Record<string, { title: string; paragraphs: string[]; content: string; mode: NovelMarkerChapterContext["mode"] }> = {};
      if (annotatedChapterIds.length > 0) {
        const draftsMap = await getNovelEditDrafts().catch(() => null);
        const bookDrafts = draftsMap?.[projectId] ?? {};
        for (const id of annotatedChapterIds) {
          // 当前实际显示的正文可核对；其它章无法读取草稿或原文时仍保留快照，不能当作空列表。
          if (id === chapterId && currentSource && (draft || activeChapter)) {
            effective[id] = { title: displayTitle, paragraphs, content:selectionContent, mode:markerMode };
            continue;
          }
          if (!draftsMap) continue;
          const chapterDraft = bookDrafts[id];
          if (chapterDraft) {
            effective[id] = { title: chapterDraft.title, paragraphs: splitNovelDraftParagraphs(chapterDraft.content), content:chapterDraft.content, mode:"editor" };
            continue;
          }
          const data = await getNovelChapter(id, { projectId, signal }).catch(() => null);
          if (cancelled || signal.aborted || connectionSignal() !== signal) return;
          if (data?.projectId === projectId && data.id === id) {
            effective[id] = { title: data.title, paragraphs: splitNovelParagraphs(data.content), content:data.content, mode:"reader" };
          }
        }
      }
      if (cancelled || signal.aborted || connectionSignal() !== signal) return;
      const entries = listNovelBookAnnotations(scopedAnnotations, projectId, chapters, effective)
        .map((entry) => {
          const chapterText = effective[entry.chapterId];
          if (!chapterText) return { ...entry, unverified: true };
          const paragraph = chapterText.paragraphs[entry.paraIndex];
          return !entry.stale && paragraph !== undefined && visibleSavedNovelMarkerRanges(entry,paragraph,{content:chapterText.content,paragraphIndex:entry.paraIndex,mode:chapterText.mode}).length === 0
            ? { ...entry, unverified: true } : entry;
        });
      setNotesResult({ projectId, version, sourceSignal:signal,annotations: scopedAnnotations, chapters, paragraphs, entries });
    })();
    return () => { cancelled = true; };
  }, [sheetOpen, sheetTab, annotationStatus, scopedAnnotations, projectId, chapters, version,
    activeChapter, chapterId, currentSource, draft, displayTitle, paragraphs, selectionContent, markerMode]);

  const handleNoteChange = useCallback((note: string) => {
    annotationNoteRef.current = note;
  }, []);

  // 打开搜索命中高亮时收起划词选区，关闭查找后不残留旧选区。
  useEffect(() => {
    if (findQuery) clearSelection();
  }, [findQuery, clearSelection]);

  const handleSelectionChange=useCallback((paraIndex:number,range:{start:number;end:number},exact:boolean,
    expectedSignal:AbortSignal|undefined,expectedContent:string,expectedMode:NovelMarkerChapterContext["mode"])=>{
    const source=displaySourceRef.current;
    if(!chapterId || !source || source.signal.aborted || source.chapter?.id!==chapterId || source.projectId!==projectId ||
      source.signal!==expectedSignal || selectionContentRef.current!==expectedContent || markerModeRef.current!==expectedMode)return;
    const selected=chapterSelectionRange(paragraphsRef.current,{paraIndex,offset:range.start},{paraIndex,offset:range.end});
    if(!selected)return;
    const next={chapterId,projectId,paraIndex,endParaIndex:paraIndex,start:selected.start.offset,end:selected.end.offset,
      exact,menuParaIndex:paraIndex,sourceSignal:source.signal,sourceContent:selectionContentRef.current,sourceMode:expectedMode};
    selectionRef.current=next;setSelection(next);
  },[chapterId,projectId]);
  const updateHandlePoint=useCallback(async function update(){
    const drag=handleDragRef.current;
    if(!drag || drag.busy || drag.sourceSignal.aborted || drag.sourceContent!==selectionContentRef.current || drag.sourceMode!==markerModeRef.current ||
      displaySourceRef.current?.signal!==drag.sourceSignal || displaySourceRef.current?.chapter?.id!==drag.chapterId || displaySourceRef.current?.projectId!==drag.projectId)return;
    drag.busy=true;const revision=drag.changed;
    try{
      const probes=selectionProbes.current;
      let index=drag.lastIndex;
      let best:{index:number;distance:number;probe:ParagraphSelectionProbe}|null=null;
      for(let step=0;step<48;step++){
        const probe=probes.get(index);if(!probe)break;
        const box=await probe.bounds();
        if(handleDragRef.current!==drag || drag.sourceSignal.aborted || drag.sourceContent!==selectionContentRef.current || drag.sourceMode!==markerModeRef.current)return;
        if(!box)break;
        const distance=drag.y<box.y?box.y-drag.y:drag.y>box.y+box.height?drag.y-box.y-box.height:0;
        if(!best || distance<best.distance)best={index,distance,probe};
        if(distance===0 || !drag.exact)break;
        const direction=drag.y<box.y?-1:1;const next=index+direction;
        if(best.index!==index || next<0 || next>=paragraphsRef.current.length)break;
        index=next;
      }
      if(!best)return;
      const result=await best.probe.point(drag.x,drag.y);
      if(!result || handleDragRef.current!==drag || revision!==drag.changed || drag.sourceSignal.aborted ||
        displaySourceRef.current?.signal!==drag.sourceSignal || displaySourceRef.current?.chapter?.id!==drag.chapterId || displaySourceRef.current?.projectId!==drag.projectId || drag.sourceContent!==selectionContentRef.current || drag.sourceMode!==markerModeRef.current)return;
      if(drag.exact && !result.exact)return;
      const range=chapterSelectionRange(paragraphsRef.current,drag.fixed,{paraIndex:best.index,offset:result.offset});
      const old=selectionRef.current;
      if(!range || !old || old.sourceSignal!==drag.sourceSignal)return;
      drag.lastIndex=best.index;
      const next={...old,paraIndex:range.start.paraIndex,start:range.start.offset,endParaIndex:range.end.paraIndex,
        end:range.end.offset,menuParaIndex:best.index,exact:drag.exact && result.exact};
      selectionRef.current=next;setSelection(next);
    }catch{/* Detached native node or changed layout: retain last verified selection. */}finally{
      drag.busy=false;
      if(handleDragRef.current===drag){
        if(revision!==drag.changed)void update();
        else if(drag.ending)endHandleDrag();
      }
    }
  },[endHandleDrag]);
  const moveHandle=useCallback((x:number,y:number)=>{
    const drag=handleDragRef.current;if(!drag || drag.ending)return;
    drag.x=x;drag.y=y;drag.changed++;void updateHandlePoint();
  },[updateHandlePoint]);
  const startHandle=useCallback((edge:SelectionHandleEdge,index:number,x:number,y:number)=>{
    const old=selectionRef.current;
    if(!old || old.sourceSignal.aborted || displaySourceRef.current?.signal!==old.sourceSignal || displaySourceRef.current?.projectId!==old.projectId || displaySourceRef.current?.chapter?.id!==old.chapterId ||
      old.sourceContent!==selectionContentRef.current || old.sourceMode!==markerModeRef.current)return;
    endHandleDrag();
    const fixed=edge==="start"?{paraIndex:old.endParaIndex,offset:old.end}:{paraIndex:old.paraIndex,offset:old.start};
    const drag={edge,originIndex:index,fixed,lastIndex:index,sourceSignal:old.sourceSignal,sourceContent:old.sourceContent,sourceMode:old.sourceMode,projectId:old.projectId,chapterId:old.chapterId,
      exact:old.exact,x,y,changed:0,busy:false,ending:false,viewport:null as {top:number;height:number}|null,timer:null as ReturnType<typeof setInterval>|null};
    handleDragRef.current=drag;setDragOrigin({edge,index});setSelectionDragging(true);
    scrollRef.current?.measure?.((_x,_y,_w,height,_pageX,pageY)=>{
      if(handleDragRef.current===drag && Number.isFinite(pageY) && height>0)drag.viewport={top:pageY,height};
    });
    drag.timer=setInterval(()=>{
      if(handleDragRef.current!==drag || drag.sourceSignal.aborted || drag.sourceContent!==selectionContentRef.current || drag.sourceMode!==markerModeRef.current || displaySourceRef.current?.projectId!==drag.projectId || displaySourceRef.current?.chapter?.id!==drag.chapterId){endHandleDrag();return;}
      const viewport=drag.viewport;if(!viewport || drag.busy)return;
      const next=selectionEdgeScrollStep(drag.y,viewport,scrollYRef.current,contentHeightRef.current);
      if(next!==scrollYRef.current){scrollYRef.current=next;scrollRef.current?.scrollTo({y:next,animated:false});drag.changed++;void updateHandlePoint();}
    },50);
  },[endHandleDrag,updateHandlePoint]);

  const adjustHandle=useCallback((edge:SelectionHandleEdge,delta:number)=>{
    const old=selectionRef.current;
    if(!old || old.sourceSignal.aborted || old.sourceSignal!==displaySourceRef.current?.signal || displaySourceRef.current?.projectId!==old.projectId || displaySourceRef.current?.chapter?.id!==old.chapterId ||
      old.sourceContent!==selectionContentRef.current || old.sourceMode!==markerModeRef.current || handleDragRef.current)return;
    const start={paraIndex:old.paraIndex,offset:old.start},end={paraIndex:old.endParaIndex,offset:old.end};
    const nextPoint=moveChapterSelectionPoint(paragraphsRef.current,edge==="start"?start:end,delta);
    if(!nextPoint)return;
    const range=chapterSelectionRange(paragraphsRef.current,edge==="start"?nextPoint:start,edge==="end"?nextPoint:end);
    if(!range)return;
    const next={...old,paraIndex:range.start.paraIndex,start:range.start.offset,endParaIndex:range.end.paraIndex,end:range.end.offset,menuParaIndex:nextPoint.paraIndex};
    selectionRef.current=next;setSelection(next);
  },[]);
  const finishHandle=useCallback(()=>{
    const drag=handleDragRef.current;if(!drag)return;
    if(drag.timer){clearInterval(drag.timer);drag.timer=null;}
    drag.ending=true;
    if(!drag.busy)endHandleDrag();
  },[endHandleDrag]);
  const handleCopySelection = useCallback(
    async (_paraIndex: number, _start: number, _end: number) => {
      const selected=selectionRef.current;
      if(!selected || selected.sourceSignal.aborted || selected.sourceContent!==selectionContentRef.current || selected.sourceMode!==markerModeRef.current ||
        displaySourceRef.current?.signal!==selected.sourceSignal || displaySourceRef.current?.projectId!==selected.projectId || displaySourceRef.current?.chapter?.id!==selected.chapterId)return;
      const range={start:{paraIndex:selected.paraIndex,offset:selected.start},end:{paraIndex:selected.endParaIndex,offset:selected.end}};
      const text=exactChapterSelectionText(selected.sourceContent,paragraphsRef.current,range);
      if(text===null){showToast("原文范围已变化，请重新选择","warn","top");return;}
      if(!text)return;
      try {
        await writeClipboard(text);
        if(selectionRef.current===selected && !selected.sourceSignal.aborted){clearSelection();showToast("已复制选中文字");}
      } catch (copyError) {
        showToast(`复制失败：${describeError(copyError)}`, "danger", "top");
      }
    },
    [clearSelection, paragraphs, showToast],
  );

  const copyAnnotationDraft = useCallback(async (note: string) => {
    try { await writeClipboard(note); showToast("未保存内容已复制"); }
    catch (error) { showToast(`复制失败：${describeError(error)}`, "danger", "top"); }
  }, [showToast]);

  const requireAnnotations = useCallback(() => {
    if (annotationStatus === "ready" && currentSourceRef.current && !currentSourceRef.current.signal.aborted) return true;
    if (annotationStatus === "error") {
      showToast("本机摘录读取失败，请重新点击重试", "danger", "top");
      setAnnotationRetry((value) => value + 1);
    } else showToast("正在读取本机摘录，请稍后重试", "info", "top");
    return false;
  }, [annotationStatus, showToast]);

  const revealOccupiedAnnotation = useCallback(() => {
    // v1 每段只有一条本机摘录。改稿后的旧快照仍有价值，不允许把它作为空白槽覆盖。
    clearSelection();
    setSettingsOpen(false);
    setSheetTab("notes");
    setSheetOpen(true);
    showToast("此段已有多条或定位待核对的记录，请在摘录列表选择具体记录", "info", "top");
  }, [clearSelection, showToast]);

  const handleExtractSelection = useCallback(
    (paraIndex: number, start: number, end: number, annotate=false) => {
      if (!chapterId || annotationWriteRef.current || !requireAnnotations()) return;
      const selected=selectionRef.current;
      if(!selected || selected.sourceSignal.aborted || currentSourceRef.current?.signal!==selected.sourceSignal || selected.sourceContent!==selectionContentRef.current || selected.sourceMode!==markerModeRef.current || currentSourceRef.current?.projectId!==selected.projectId || currentSourceRef.current?.chapter?.id!==selected.chapterId)return;
      if(selected.paraIndex!==selected.endParaIndex){showToast("跨段文字可复制；摘录或批注请选择同一段","info","top");return;}
      paraIndex=selected.paraIndex;start=selected.start;end=selected.end;
      const paragraph = paragraphs[paraIndex] ?? "";
      const rawSlice = paragraph.slice(Math.max(0, start), Math.min(paragraph.length, end));
      const excerpt = normalizeParagraphText(rawSlice);
      if (excerpt.length>ANNOTATION_EXCERPT_MAX) {
        showToast(`请选择不超过 ${ANNOTATION_EXCERPT_MAX} 字的同一段文字`,"warn","top");
        return;
      }
      if (!excerpt) {
        showToast("所选文字为空，换一段再试试", "warn", "top");
        return;
      }
      const permit = currentSourceRef.current?.permit;
      const sourceBinding = permit ? annotationPermitBinding(permit) : null;
      const chapterRecords = scopedAnnotations[projectId]?.[chapterId];
      const requestedKind: NovelAnnotationKind = annotate ? "annotation" : "excerpt";
      const pending = reselectDraftRef.current;
      const choice = resolveReaderSelectionAnnotation(chapterRecords, paraIndex, paragraph, excerpt, sourceBinding,
        pending?.target.kind ?? requestedKind, {content:selectionContent,paragraphIndex:paraIndex,mode:markerMode});
      if (choice.kind === "repeat") {
        showToast("所选文字定位不唯一，请选取能够唯一定位的片段", "info", "top");
        return;
      }
      if (pending && pending.target.projectId === projectId && pending.target.chapterId === chapterId &&
          pending.target.sourceSignal === selected.sourceSignal && pending.target.sourceContent === selectionContent &&
          pending.target.sourceMode === markerMode && pending.target.paraIndex === paraIndex) {
        const target = pending.target;
        const occupiedByOther = Object.entries(chapterRecords ?? {}).some(([key, record]) =>
          key.split("|")[0] === String(paraIndex) && record.excerpt === excerpt && !record.conflict?.localDeleted && markerKindMayConflict(record,target.kind) &&
          (!target.initialAnnotation || record.id !== target.initialAnnotation.id ||
            record.localRecordVersion !== target.initialAnnotation.localRecordVersion || record.scopedRecordVersion !== target.initialAnnotation.scopedRecordVersion));
        const blocked = occupiedByOther || (!target.initialAnnotation && choice.kind === "choose");
        reselectDraftRef.current = null;
        annotationNoteRef.current = pending.note;
        clearSelection();
        setParaTarget(blocked ? { ...target, reselectConflict: "新选区已有其他记录，原输入仍保留，请复制后重新核对。" } : {
          ...target, excerpt, initialMode: "free", source: "reselect",
          reselectStart: start, reselectEnd: end, reselectExact: selected.exact,
        });
        return;
      }
      if (pending) {
        reselectDraftRef.current = null;
        if (pending.note && pending.target.sourceSignal === selected.sourceSignal && pending.target.projectId === projectId && pending.target.chapterId === chapterId) {
          annotationNoteRef.current = pending.note;
          clearSelection();
          setParaTarget({ ...pending.target, reselectConflict: "新选区不在原段落，原输入仍保留，请复制后重新选择。" });
          return;
        }
      }
      if (choice.kind === "choose") {
        clearSelection();
        setSettingsOpen(false);
        setSheetTab("notes");
        setSheetOpen(true);
        showToast("此段已有摘录或批注，请在列表核对具体记录；原有记录不会被覆盖", "info", "top");
        return;
      }
      const matching = choice.kind === "edit" ? choice.annotation : null;
      const createScopedBinding = choice.kind === "create" && choice.scoped && sourceBinding ? sourceBinding : undefined;
      annotationNoteRef.current = matching ? matching.note : "";
      setSheetOpen(false);
      setSettingsOpen(false);
      clearSelection();
      setParaTarget({
        projectId,
        chapterId,
        paraIndex,
        paragraph,
        initialAnnotation: matching,
        kind: requestedKind,
        createScopedBinding,
        createLocalSelection: choice.kind === "create" && !choice.scoped,
        sourceSignal: currentSourceRef.current?.signal,
        sourceContent:selectionContent,sourceMode:markerMode,
        excerpt,
        initialMode: "free",
        reselectStart: Math.max(0, start),
        reselectEnd: Math.min(paragraph.length, end),reselectExact:selected.exact,
        source: annotate?"annotation":"free",
      });
    },
    [chapterId, clearSelection, paragraphs, projectId, requireAnnotations, scopedAnnotations, showToast, selectionContent, markerMode],
  );

  const openParaSheet = useCallback(
    (paraIndex: number) => {
      if (!chapterId || annotationWriteRef.current) return;
      // 选区激活时点正文其它位置只清选区，不误弹面板（原型 v2.0）。
      if (selection) {
        clearSelection();
        return;
      }
      if (!requireAnnotations()) return;
      const pending = reselectDraftRef.current;
      if (pending) {
        reselectDraftRef.current = null;
        if (pending.note && pending.target.sourceSignal === currentSourceRef.current?.signal && pending.target.projectId === projectId && pending.target.chapterId === chapterId) {
          annotationNoteRef.current = pending.note;
          setParaTarget(pending.target);
          return;
        }
      }
      const paragraph = paragraphs[paraIndex];
      if (paragraph === undefined) return;
      const fullExcerpt = normalizeParagraphText(paragraph);
      if (!fullExcerpt) return;
      const records = paragraphAnnotations[paraIndex] ?? [];
      if (records.length > 1 || records.some(record => record.conflict || record.kindUnverified || record.syncState === "unverified" || visibleSavedNovelMarkerRanges(record, paragraph, {content:selectionContent,paragraphIndex:paraIndex,mode:markerMode}).length === 0)) {
        revealOccupiedAnnotation();
        return;
      }
      const matching = records[0] ?? null;
      const binding = annotationPermitBinding(currentSourceRef.current?.permit ?? null);
      annotationNoteRef.current = matching ? matching.note : "";
      setSheetOpen(false);
      setSettingsOpen(false);
      setParaTarget({
        projectId,
        chapterId,
        paraIndex,
        paragraph,
        initialAnnotation: matching,
        kind: matching ? matching.kind : "excerpt",
        createScopedBinding: !matching && binding ? binding : undefined,
        createLocalSelection: !matching && !binding,
        sourceSignal: currentSourceRef.current?.signal,
        sourceContent:selectionContent,sourceMode:markerMode,
        excerpt: matching ? matching.excerpt : fullExcerpt,
        // A whole-paragraph tap may need a shorter continuous free selection.
        ...(!matching ? { reselectStart: 0, reselectEnd: paragraph.length, reselectExact: true } : {}),
        source: "tap",
      });
    },
    [chapterId, clearSelection, paragraphs, projectId, requireAnnotations, revealOccupiedAnnotation, paragraphAnnotations, selection, selectionContent, markerMode],
  );

  const chooseLegacyParaKind = useCallback((target: typeof paraTarget, kind: NovelAnnotationKind | undefined) => {
    if (paraTargetRef.current !== target || !target?.initialAnnotation || target.initialAnnotation.kind || target.initialAnnotation.kindUnverified || annotationWriteRef.current) return;
    if (!target.sourceSignal || target.sourceSignal.aborted || target.sourceSignal !== currentSourceRef.current?.signal) return;
    setParaTarget(current => current === target ? { ...target, kind } : current);
  }, []);

  const closeParaSheet = useCallback(() => {
    if (annotationWriteRef.current) return;
    reselectDraftRef.current = null;
    setParaTarget(null);
    setAnnotationDelete(null);
    annotationNoteRef.current = "";
  }, []);

  const handleRequestReselect = useCallback(() => {
    const target = paraTarget;
    if (!target || annotationWriteRef.current || paraBlocked) return;
    if (target.reselectStart != null && target.reselectEnd != null && target.sourceSignal && !target.sourceSignal.aborted && target.sourceSignal===currentSourceRef.current?.signal && selectionContentRef.current===target.sourceContent && markerMode===target.sourceMode && paragraphsRef.current[target.paraIndex]===target.paragraph) {
      reselectDraftRef.current = { target, note: annotationNoteRef.current };
      const next = {
        chapterId: target.chapterId,projectId:target.projectId,
        paraIndex: target.paraIndex,endParaIndex:target.paraIndex,
        start: target.reselectStart,
        end: target.reselectEnd,
        exact:target.reselectExact??false,menuParaIndex:target.paraIndex,sourceSignal:target.sourceSignal!,sourceContent:selectionContentRef.current,sourceMode:target.sourceMode,
      };
      selectionRef.current = next;
      setSelection(next);
      setSelectionDragging(false);
    } else {
      showToast("原文范围已变化，当前批注输入仍保留，请先复制内容再重新选择", "warn", "top");
      return;
    }
    setParaTarget(null);
    setAnnotationDelete(null);
    annotationNoteRef.current = "";
  }, [paraTarget,paraBlocked,markerMode,showToast]);

  const handleSaveAnnotation = useCallback(
    async (noteInput: string, excerptInput: string) => {
      if (!paraTarget || annotationWriteRef.current || !requireAnnotations()) return;
      if (paraBlocked) { showToast(paraBlocked, "warn", "top"); return; }
      const target = paraTarget;
      if (target.projectId !== projectId || target.chapterId !== chapterId ||
          !currentSource || currentSourceRef.current !== currentSource || readVersionRef.current !== version ||
          target.sourceSignal !== currentSource.signal || currentSource.signal.aborted ||
          target.sourceContent !== selectionContentRef.current || target.sourceMode !== markerModeRef.current || paragraphsRef.current[target.paraIndex] !== target.paragraph) {
        showToast("正文已变化，当前输入仍保留，请重新核对原文后再保存", "warn", "top");
        return;
      }
      const initial = target.initialAnnotation;
      const records = scopedAnnotations[target.projectId]?.[target.chapterId];
      const key = String(target.paraIndex);
      const existing = initial?.id
        ? records?.[`${key}|${initial.id}`] ?? null
        : initial ? records?.[key] ?? null
        : target.createScopedBinding ? null
        : getNovelAnnotation(scopedAnnotations, target.projectId, target.chapterId, target.paraIndex) ?? null;
      if (target.createScopedBinding &&
          (!currentSource.permit || annotationPermitBinding(currentSource.permit) !== target.createScopedBinding)) {
        showToast("批注来源已变化，当前输入仍保留，请重新核对后再保存", "warn", "top");
        return;
      }
      if ((existing === null) !== (initial === null) || (existing && initial &&
          (existing.id !== initial.id || existing.localRecordVersion !== initial.localRecordVersion || existing.scopedRecordVersion !== initial.scopedRecordVersion || existing.savedAt !== initial.savedAt || existing.excerpt !== initial.excerpt || existing.note !== initial.note || existing.kind !== initial.kind || existing.kindUnverified !== initial.kindUnverified))) {
        showToast("本机此段摘录已变化，当前输入仍保留，请重新核对旧摘录", "warn", "top");
        return;
      }
      if (initial?.id && !initial.scopedRecordVersion) {
        showToast("批注版本无法核对，当前输入仍保留，请重新读取后再试", "warn", "top");
        return;
      }
      const note = normalizeAnnotationNote(noteInput);
      if ((!initial && !target.kind) || initial?.kindUnverified || (initial?.kind && initial.kind !== target.kind)) return;
      if (target.kind==="annotation" && !note) {showToast("请输入批注内容","warn","top");return;}
      if (note.length > ANNOTATION_NOTE_MAX) {
        showToast(`想法最多 ${ANNOTATION_NOTE_MAX} 字`, "warn", "top");
        return;
      }
      const excerpt = normalizeParagraphText(excerptInput);
      if (!excerpt) {
        showToast("摘录不能为空", "warn", "top");
        return;
      }
      if (excerpt.length > ANNOTATION_EXCERPT_MAX) {
        showToast(`摘录最多 ${ANNOTATION_EXCERPT_MAX} 字`, "warn", "top");
        return;
      }
      const initialKey = initial ? (initial.id ? `${key}|${initial.id}` : key) : null;
      if ((target.createScopedBinding || existing?.id) && Object.entries(records ?? {}).some(([recordKey, record]) =>
          recordKey !== initialKey && recordKey.split("|")[0] === key && record.excerpt === excerpt && !record.conflict?.localDeleted && markerKindMayConflict(record,target.kind))) {
        showToast("所选原文已有另一条记录，当前输入仍保留，请重新核对", "warn", "top");
        return;
      }
      if (visibleSavedNovelMarkerRanges({excerpt,note,savedAt:0},target.paragraph,
          {content:selectionContent,paragraphIndex:target.paraIndex,mode:markerMode}).length === 0) {
        showToast("摘录定位不唯一，请选取能够唯一定位的片段；未保存", "warn", "top");
        return;
      }
      annotationWriteRef.current = true;
      setAnnotationSaving(true);
      let committed = false;
      try {
        const permit=currentSource.permit;
        if (existing?.id && (!permit || existing.sourceBinding!==annotationPermitBinding(permit))) throw new Error("批注来源已变化");
        const scopedSave = Boolean(permit && (target.createScopedBinding || existing?.id));
        const savedAt = Math.max(Date.now(), (initial?.savedAt ?? existing?.savedAt ?? 0) + 1);
        let savedId: string | undefined;
        if (permit && scopedSave) {
          savedId = await saveScopedAnnotation(permit,{projectId:target.projectId,chapterId:target.chapterId,
            paragraphIndex:target.paraIndex,excerpt,note,...(target.kind ? {kind:target.kind} : {}),anchorHash:sha256Hex(decodeUTF8(excerpt)),chapterHash:currentSource.chapter && !currentSource.draft ? sha256Hex(decodeUTF8(currentSource.chapter.content)) : null,timestamp:savedAt},
            initial?.id ? {id:initial.id,timestamp:initial.savedAt,versionToken:initial.scopedRecordVersion!} : null);
        } else {
          if (initial && !initial.localRecordVersion) {
            showToast("本机摘录版本无法核对，当前输入仍保留，请重新读取后再试", "warn", "top");
            return;
          }
          await saveNovelAnnotation(target.projectId, target.chapterId, target.paraIndex, {
          excerpt,
          note,
          ...(target.kind ? {kind:target.kind} : {}),
            savedAt,
          }, initial ? initial.localRecordVersion! : null, currentSource.signal);
        }
        committed = true;
        // 同时进入电脑端「手机批注」收件箱；未配对或投递失败不回滚已保存的本机摘录。
        const intake = await submitNovelIntakeToComputer({
          projectId: target.projectId, chapterId: target.chapterId, paragraphIndex: target.paraIndex,
          excerpt, idea: note, savedAt,
        }, scopedSave ? permit : null);
        // A local-only draft limits writes, not safe reads of the already verified mirror records.
        const readPermit = await captureNovelProgressPermit(currentSource.signal);
        const next=await readReaderAnnotations(await getNovelAnnotations({projectIds:new Set([target.projectId])},true),readPermit,target.projectId);
        // 只有已提交的写入才关闭面板，且读回失败不能被误报为写入失败。
        if (!sameReaderScope(displaySourceRef.current,currentSource) || paraTargetRef.current !== target) return;
        if(readVersionRef.current===version){annotationsSourceRef.current=currentSource.signal;setAnnotations(next);}
        else setAnnotationRetry(value=>value+1);
        setParaTarget(null);
        setSelection(null);
        setSelectionDragging(false);
        annotationNoteRef.current = "";
        const saved = next[target.projectId]?.[target.chapterId]?.[savedId ? `${key}|${savedId}` : key];
        const label = target.kind === "annotation" ? "批注" : target.kind === "excerpt" ? "摘录" : "历史记录";
        const savedMessage = saved?.kindDelivery === "waiting-capability" ? `${label}已保存在本机，等待电脑支持类型同步`
          : scopedSave ? `${label}已保存在本机，等待同步` : `${label}已保存在本机`;
        if (intake.status === "failed") {
          showToast(`${savedMessage}；发送到电脑手机批注收件箱未完成：${intake.message}`, "warn", "top");
        } else {
          showToast(intake.status === "queued" ? `${savedMessage}；已加入电脑手机批注收件箱发送队列` : savedMessage);
        }
      } catch (error) {
        if (paraTargetRef.current === target && sameReaderScope(displaySourceRef.current,currentSource)) {
          if (committed) {
            if(readVersionRef.current===version)setAnnotationRead({ projectId, version,sourceSignal:currentSource.signal,status: "error" });
            else setAnnotationRetry(value=>value+1);
            setParaTarget(null);
            setSelection(null);
            setSelectionDragging(false);
            annotationNoteRef.current = "";
            showToast("已保存在本机，暂无法读取记录，请重新读取", "warn", "top");
          } else if (error instanceof Error && ["本机此段摘录已被其他操作更新，请重新核对；原有数据已保留","Annotation changed"].includes(error.message)) {
            showToast("本机此段摘录已变化，当前输入仍保留，请重新核对旧摘录", "warn", "top");
          } else showToast("本机存储不可用，摘录未保存", "danger", "top");
        }
      } finally {
        annotationWriteRef.current = false;
        setAnnotationSaving(false);
      }
    },
    [chapterId, currentSource, paragraphs, paraTarget, paraBlocked, projectId, requireAnnotations, scopedAnnotations, showToast, version, selectionContent, markerMode],
  );

  const askDeleteAnnotationFromSheet = useCallback(() => {
    if (!paraTarget || annotationWriteRef.current || !requireAnnotations()) return;
    if (paraBlocked) { showToast(paraBlocked, "warn", "top"); return; }
    setAnnotationDelete({
      chapterId: paraTarget.chapterId,
      paraIndex: paraTarget.paraIndex,
      from: "sheet",
      id:paraTarget.initialAnnotation?.id, savedAt:paraTarget.initialAnnotation?.savedAt, sourceSignal:paraTarget.sourceSignal, projectId:paraTarget.projectId, sourceBinding:paraTarget.initialAnnotation?.sourceBinding, localRecordVersion:paraTarget.initialAnnotation?.localRecordVersion, scopedRecordVersion:paraTarget.initialAnnotation?.scopedRecordVersion,
    });
  }, [paraTarget, paraBlocked, requireAnnotations, showToast]);

  const askDeleteAnnotationFromList = useCallback((entry: NovelAnnotationListEntry) => {
    if (annotationWriteRef.current || entry.kindUnverified || entry.syncState === "unverified" || !requireAnnotations()) return;
    setAnnotationDelete({ chapterId: entry.chapterId, paraIndex: entry.paraIndex, from: "list", id:entry.id, savedAt:entry.savedAt, sourceSignal:currentSourceRef.current?.signal, projectId,sourceBinding:entry.sourceBinding,localRecordVersion:entry.localRecordVersion,scopedRecordVersion:entry.scopedRecordVersion });
  }, [requireAnnotations,projectId]);

  const updateAnnotationFromList = useCallback(async (entry:NovelAnnotationListEntry, noteInput:string, chosenKind?:NovelAnnotationKind):Promise<boolean>=>{
    const source=currentSourceRef.current, permit=source?.permit;
    if(!source || source.signal.aborted || source.signal !== connectionSignal() || source.projectId!==projectId || annotationWriteRef.current ||
       entry.kindUnverified || entry.syncState === "unverified" || entry.conflict || (entry.kind && chosenKind && entry.kind!==chosenKind)) return false;
    const versionToken = entry.id ? entry.scopedRecordVersion : entry.localRecordVersion;
    if(!versionToken || (entry.id && (!permit || entry.sourceBinding!==annotationPermitBinding(permit)))){
      showToast("记录版本或来源无法核对，当前输入仍保留，请重新读取后再试","warn","top");
      return false;
    }
    const note = normalizeAnnotationNote(noteInput), kind = entry.kind ?? chosenKind;
    if(kind === "annotation" && !note){ showToast("请输入批注内容","warn","top"); return false; }
    if(note.length > ANNOTATION_NOTE_MAX){ showToast(`内容最多 ${ANNOTATION_NOTE_MAX} 字`,"warn","top"); return false; }
    if (!entry.kind && chosenKind && Object.entries(scopedAnnotations[projectId]?.[entry.chapterId] ?? {}).some(([key,record]) =>
      key.split("|")[0]===String(entry.paraIndex) && key!==(entry.id?`${entry.paraIndex}|${entry.id}`:String(entry.paraIndex)) &&
      record.excerpt===entry.excerpt && !record.conflict?.localDeleted && markerKindMayConflict(record,chosenKind))) {
      showToast("同一原文已有该类型或待核对记录，当前输入仍保留","warn","top"); return false;
    }
    annotationWriteRef.current=true;
    let committed = false;
    const isCurrent = () => sameReaderScope(displaySourceRef.current,source);
    try {
      if (entry.id && permit) {
        if(chosenKind) await updateScopedAnnotationNote(permit,projectId,entry.id,entry.savedAt,note,versionToken,chosenKind);
        else await updateScopedAnnotationNote(permit,projectId,entry.id,entry.savedAt,note,versionToken);
      } else {
        await saveNovelAnnotation(projectId,entry.chapterId,entry.paraIndex,{excerpt:entry.excerpt,note,savedAt:Math.max(Date.now(),entry.savedAt+1),...(kind?{kind}:{})},versionToken,source.signal);
      }
      committed = true;
      const listChanged = entry.note !== note || Boolean(chosenKind && entry.kind !== chosenKind);
      const listIntake = listChanged ? await submitNovelIntakeToComputer({
        projectId, chapterId: entry.chapterId, paragraphIndex: entry.paraIndex,
        excerpt: entry.excerpt, idea: note, savedAt: Math.max(Date.now(), entry.savedAt + 1),
      }, entry.id ? permit : null) : { status: "skipped" as const };
      const readPermit = await captureNovelProgressPermit(source.signal);
      const next = await readReaderAnnotations(await getNovelAnnotations({projectIds:new Set([source.projectId])},true),readPermit,source.projectId);
      if (isCurrent()) {
        if(readVersionRef.current===version){annotationsSourceRef.current=source.signal;setAnnotations(next);}
        else setAnnotationRetry(value=>value+1);
        const saved = next[projectId]?.[entry.chapterId]?.[entry.id ? `${entry.paraIndex}|${entry.id}` : String(entry.paraIndex)];
        const savedMessage = saved?.kindDelivery === "waiting-capability" ? "已保存在本机，等待电脑支持类型同步" : entry.id ? "已保存在本机，等待同步" : "已保存在本机";
        if (listIntake.status === "failed") showToast(`${savedMessage}；发送到电脑手机批注收件箱未完成：${listIntake.message}`, "warn", "top");
        else showToast(listIntake.status === "queued" ? `${savedMessage}；已加入电脑手机批注收件箱发送队列` : savedMessage);
      }
      return true;
    } catch {
      if (isCurrent()) {
        if (committed) {
          if(readVersionRef.current===version)setAnnotationRead({projectId,version,sourceSignal:source.signal,status:"error"});
          else setAnnotationRetry(value=>value+1);
          showToast("想法已保存在本机，暂无法读取记录，请重新读取","warn","top");
        } else showToast("批注已变化，输入仍保留，请刷新后再试","warn","top");
      }
      return committed;
    } finally { annotationWriteRef.current=false; }
  },[projectId,version,showToast,scopedAnnotations]);
  const resolveAnnotationFromList = useCallback(async (entry:NovelAnnotationListEntry, choice:"local"|"remote"):Promise<boolean>=>{
    const source=currentSourceRef.current, permit=source?.permit;
    if(!source || !permit || !entry.id || !entry.conflict || entry.kindUnverified || entry.syncState === "unverified" || entry.sourceBinding!==annotationPermitBinding(permit) || source.projectId!==projectId || annotationWriteRef.current) return false;
    annotationWriteRef.current=true;
    let committed = false;
    const isCurrent = () => sameReaderScope(displaySourceRef.current,source);
    try {
      await resolveScopedAnnotation(permit,projectId,entry.id,entry.conflict.token,choice);
      committed = true;
      const next = await readReaderAnnotations(await getNovelAnnotations({projectIds:new Set([source.projectId])},true),permit,source.projectId);
      if (isCurrent()) {
        if(readVersionRef.current===version){annotationsSourceRef.current=source.signal;setAnnotations(next);}
        else setAnnotationRetry(value=>value+1);
        showToast(choice==="local" ? "已保留本机版本，将自动同步" : "已采用电脑版本");
      }
      return true;
    } catch {
      if (isCurrent()) {
        if (committed) {
          if(readVersionRef.current===version)setAnnotationRead({projectId,version,sourceSignal:source.signal,status:"error"});
          else setAnnotationRetry(value=>value+1);
          showToast("已保存冲突处理结果，暂无法读取记录，请重新读取","warn","top");
        } else showToast("冲突版本已变化，请重新核对","warn","top");
      }
      return committed;
    } finally { annotationWriteRef.current=false; }
  },[projectId,version,showToast]);

  const sendAnnotationFromList = useCallback(async (entry: NovelAnnotationListEntry): Promise<void> => {
    const source = currentSourceRef.current;
    if (!requireAnnotations() || !source || source.projectId !== projectId || annotationWriteRef.current) return;
    annotationWriteRef.current = true;
    try {
      const result = await sendExistingAnnotationToComputer({
        projectId, chapterId: entry.chapterId, paragraphIndex: entry.paraIndex,
        excerpt: entry.excerpt, idea: entry.note, savedAt: entry.savedAt,
      }, source.permit ?? null);
      if (result.status === "unpaired") showToast("请先连接已配对的电脑，再发送到手机批注收件箱", "warn", "top");
      else if (result.status === "queued") showToast("已加入电脑手机批注收件箱发送队列");
      else if (result.status === "already") {
        if (result.receiptStatus === "materialized") showToast("电脑已收入资料");
        else if (result.receiptStatus === "ignored") showToast("电脑已忽略这条批注");
        else if (result.receiptStatus === "unavailable") showToast("电脑端版本较旧，未提供这条批注的处理状态", "warn", "top");
        else showToast("已发送，等待电脑端在手机批注收件箱处理");
      } else showToast(`发送到电脑手机批注收件箱未完成：${result.message}`, "warn", "top");
    } finally { annotationWriteRef.current = false; }
  }, [projectId, requireAnnotations, showToast]);

  const cancelDeleteAnnotation = useCallback(() => {
    if (annotationDeleting || annotationWriteRef.current) return;
    setAnnotationDelete(null);
  }, [annotationDeleting]);

  const confirmDeleteAnnotation = useCallback(async () => {
    const target = annotationDelete;
    if (!target || annotationWriteRef.current || !requireAnnotations()) return;
    if (!currentSource || target.projectId !== projectId || target.sourceSignal !== currentSource.signal ||
        currentSource.signal.aborted || currentSourceRef.current !== currentSource) return;
    const isCurrent = () => annotationDeleteRef.current === target &&
      sameReaderScope(displaySourceRef.current,currentSource);
    annotationWriteRef.current=true;
    setAnnotationDeleting(true);
    let committed = false;
    try {
      const permit=currentSource.permit ?? null;
      if (target.id) {
        if (!permit || target.savedAt === undefined || target.sourceBinding!==annotationPermitBinding(permit)) throw new Error("批注来源已变化");
        if(!target.scopedRecordVersion){
          if(isCurrent()){
            setAnnotationDelete(null);
            showToast("批注版本无法核对，未删除，请重新读取后再试","warn","top");
          }
          return;
        }
        await deleteScopedAnnotation(permit,projectId,target.id,target.savedAt,target.scopedRecordVersion);
      } else {
        if (!target.localRecordVersion) {
          if (isCurrent()) {
            setAnnotationDelete(null);
            showToast("本机摘录版本无法核对，未删除，请重新读取后再试", "warn", "top");
          }
          return;
        }
        await deleteNovelAnnotation(projectId, target.chapterId, target.paraIndex, target.localRecordVersion, currentSource.signal);
      }
      committed = true;
      const readPermit = await captureNovelProgressPermit(currentSource.signal);
      const next=await readReaderAnnotations(await getNovelAnnotations({projectIds:new Set([target.projectId])},true),readPermit,target.projectId);
      if (!isCurrent()) return;
      if(readVersionRef.current===version){annotationsSourceRef.current=currentSource.signal;setAnnotations(next);}
      else setAnnotationRetry(value=>value+1);
      setAnnotationDelete(null);
      if (target.from === "sheet") {
        setParaTarget(null);
        annotationNoteRef.current = "";
      }
      showToast(target.id ? "已在本机删除，等待同步" : "已删除摘录");
    } catch (error) {
      // 写盘失败：回到原面板（保留未保存输入）或列表（保留原摘录），不假装删除成功。
      if (isCurrent()) {
        setAnnotationDelete(null);
        if (committed) {
          if(readVersionRef.current===version)setAnnotationRead({ projectId, version,sourceSignal:currentSource.signal,status: "error" });
          else setAnnotationRetry(value=>value+1);
          if (target.from === "sheet") {
            setParaTarget(null);
            annotationNoteRef.current = "";
          }
          showToast("已在本机删除，暂无法读取记录，请重新读取", "warn", "top");
        } else if (error instanceof Error && ["本机此段摘录已被其他操作更新，请重新核对；原有数据已保留","Annotation changed"].includes(error.message)) {
          showToast("本机此段摘录已变化，未删除，请重新核对", "warn", "top");
        } else showToast("本机存储不可用，未能删除摘录", "danger", "top");
      }
    } finally {
      annotationWriteRef.current=false;
      setAnnotationDeleting(false);
    }
  }, [annotationDelete, currentSource, projectId, requireAnnotations, showToast, version]);

  const jumpToAnnotation = useCallback(
    (entry: NovelAnnotationListEntry) => {
      if (entry.unverified || entry.stale) {
        showToast(entry.unverified ? "原段落暂无法核对，摘录仍保留在列表" : "原段落已变化，摘录仍保留在列表", "info", "top");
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
  const requireBookmarks = useCallback(() => {
    if (bookmarkStatus === "ready") return true;
    if (bookmarkStatus === "error") {
      setBookmarkRetry((value) => value + 1);
      showToast("本机书签读取失败，请重新点击重试", "danger", "top");
    }
    return false;
  }, [bookmarkStatus, showToast]);

  const isBookmarkViewCurrent=useCallback((target:BookmarkViewOwner)=>{
    const view=bookmarkViewRef.current;
    return view.projectId===target.projectId&&view.version===target.version&&view.sourceSignal===target.sourceSignal&&view.readerChapterId===target.readerChapterId&&currentSourceRef.current?.chapterId===target.readerChapterId&&
      currentSourceRef.current?.signal===target.sourceSignal&&!target.sourceSignal.aborted&&connectionSignal()===target.sourceSignal;
  },[]);
  const publishBookmarkWrite = useCallback((next: NovelBookmarkMap, target:BookmarkViewOwner) => {
    if (!isBookmarkViewCurrent(target)) {
      // The accepted old-route write may still be visible in this book's
      // latest directory. Re-read under the current route; never publish the
      // old completion map or its toast to a different chapter/source.
      const latest=bookmarkViewRef.current;
      if(latest.projectId===target.projectId&&latest.sourceSignal===target.sourceSignal&&
          currentSourceRef.current?.signal===target.sourceSignal&&!target.sourceSignal.aborted)
        setBookmarkRetry(value=>value+1);
      return false;
    }
    // 已提交的完整本机记录优先于写入前发起、仍未返回的旧读取。
    bookmarkReadSequence.current += 1;
    setBookmarks(next);
    setBookmarkRead({projectId:target.projectId,version:target.version,sourceSignal:target.sourceSignal,status:"ready"});
    return true;
  }, [isBookmarkViewCurrent]);

  const handleToggleBookmark = useCallback(async () => {
    const source=currentSourceRef.current;
    if (!chapterId || !source || source !== currentSource || source.projectId!==projectId || source.chapterId!==chapterId ||
        source.signal.aborted || source.signal!==connectionSignal() || pageStagingRef.current() ||
        bookmarkWriteRef.current || !requireBookmarks()) return;
    const target:BookmarkViewOwner={projectId,version,sourceSignal:source.signal,readerChapterId:source.chapterId};
    const removing = currentBookmark !== null;
    if(removing&&!currentBookmark.localRecordVersion){
      showToast("本机书签版本无法核对，未删除，请重新读取后再试","warn","top");
      setBookmarkRetry(value=>value+1);return;
    }
    bookmarkWriteRef.current = true;
    setBookmarkOperation(removing ? "remove" : "save");
    try {
      const next = removing
        ? await deleteNovelBookmark(projectId, chapterId,currentBookmark.localRecordVersion!,source.signal)
        : await saveNovelBookmark(projectId, chapterId, normalizeNovelProgressPercent(progressPercent) ?? 0,Date.now(),null,source.signal);
      if (publishBookmarkWrite(next, target)) showToast(removing ? "已移除书签" : "已添加书签");
    } catch (bookmarkError) {
      if (isBookmarkViewCurrent(target)) {
        if(isLocalBookmarkConflict(bookmarkError)){
          showToast("本机书签已变化，未修改，请重新核对","warn","top");setBookmarkRetry(value=>value+1);
        }else showToast(`本机存储不可用，未能${removing ? "移除" : "保存"}书签：${describeError(bookmarkError)}`, "danger", "top");
      }
    } finally {
      bookmarkWriteRef.current = false;
      setBookmarkOperation(null);
    }
  }, [chapterId, currentSource, currentBookmark, progressPercent, projectId,version,publishBookmarkWrite,isBookmarkViewCurrent,requireBookmarks,showToast]);

  const verifyBookmarkRow = useCallback((entry: NovelBookmarkListEntry, owner: BookmarkViewOwner | null) => {
    if (!owner || !isBookmarkViewCurrent(owner) || pageStagingRef.current() || bookmarkWriteRef.current || bookmarkSnapshotRef.current.status !== "ready") return false;
    const existing = getNovelBookmark(bookmarkSnapshotRef.current.records, owner.projectId, entry.chapterId);
    if (!existing || existing.localRecordVersion !== entry.localRecordVersion || existing.savedAt !== entry.savedAt || existing.percent !== entry.percent) {
      showToast("书签已变化，请重新核对", "warn", "top");
      setBookmarkRetry(value => value + 1);
      return false;
    }
    return true;
  }, [isBookmarkViewCurrent, showToast]);

  const askDeleteBookmark = useCallback((entry: NovelBookmarkListEntry, owner: BookmarkViewOwner | null) => {
    if (!owner || !verifyBookmarkRow(entry, owner)) return;
    if(!entry.localRecordVersion){
      showToast("本机书签版本无法核对，未删除，请重新读取后再试","warn","top");setBookmarkRetry(value=>value+1);return;
    }
    setBookmarkDelete({ ...entry, ...owner });
  }, [verifyBookmarkRow,showToast]);

  const cancelDeleteBookmark = useCallback(() => {
    if (bookmarkWriteRef.current) return;
    setBookmarkDelete(null);
  }, []);

  const confirmDeleteBookmark = useCallback(async () => {
    const target = bookmarkDelete;
    if (!target || pageStagingRef.current() || bookmarkWriteRef.current || !requireBookmarks()) return;
    // 用户确认的是列表当时显示的原始版本，不是刷新后同章任意新书签。
    const existing = getNovelBookmark(scopedBookmarks, target.projectId, target.chapterId);
    if (!isBookmarkViewCurrent(target) || !existing || !target.localRecordVersion ||
        existing.localRecordVersion!==target.localRecordVersion || existing.savedAt!==target.savedAt || existing.percent!==target.percent) {
      setBookmarkDelete(null);
      showToast("书签已变化，请重新核对后删除", "warn", "top");setBookmarkRetry(value=>value+1);
      return;
    }
    bookmarkWriteRef.current = true;
    setBookmarkOperation("delete");
    try {
      const next = await deleteNovelBookmark(target.projectId,target.chapterId,target.localRecordVersion,target.sourceSignal);
      if (publishBookmarkWrite(next,target)&&bookmarkDeleteRef.current===target) {
        setBookmarkDelete(null);
        showToast("已删除书签");
      }
    } catch (bookmarkError) {
      if (isBookmarkViewCurrent(target)&&bookmarkDeleteRef.current===target) {
        if(isLocalBookmarkConflict(bookmarkError)){
          setBookmarkDelete(null);showToast("本机书签已变化，未删除，请重新核对","warn","top");setBookmarkRetry(value=>value+1);
        }else showToast(`本机存储不可用，未能删除书签：${describeError(bookmarkError)}`, "danger", "top");
      }
    } finally {
      bookmarkWriteRef.current = false;
      setBookmarkOperation(null);
    }
  }, [bookmarkDelete,publishBookmarkWrite,isBookmarkViewCurrent,requireBookmarks,scopedBookmarks,showToast]);

  const jumpToBookmark = useCallback(
    (entry: NovelBookmarkListEntry, owner: BookmarkViewOwner | null) => {
      if (!verifyBookmarkRow(entry, owner)) return;
      pageLocateRef.current();
      const pct = normalizeNovelProgressPercent(entry.percent) ?? 0;
      setSheetOpen(false);
      setSettingsOpen(false);
      setParaTarget(null);
      setAnnotationDelete(null);
      clearSelection();
      closeFind();
      if (entry.chapterId === chapterIdRef.current) {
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
          recordVisibleReadingPosition(entry.chapterId, pct);
        }
        return;
      }
      chooseReadingPosition(entry.chapterId, pct);
      progressInitializedRef.current = true;
      pendingPercentRestoreRef.current = pct;
      pendingParagraphJumpRef.current = null;
      setProgressPercent(pct);
      setChapterId(entry.chapterId);
    },
    [captureProgress, clearSelection, closeFind, chooseReadingPosition, recordVisibleReadingPosition, verifyBookmarkRow],
  );

  // ── 摘录 Markdown 导出与分享（v1.9） ───────────────────────────────────────
  const openExport = useCallback(() => {
    if (!project || !notesReady || !notesEntries || !currentSource || currentSourceRef.current !== currentSource ||
        currentSource.signal.aborted || currentSource.signal !== connectionSignal()) return;
    const data = buildNovelBookExport(project.name, notesEntries, Date.now());
    exportOwnerRef.current = { data, projectId, bookName: project.name, signal: currentSource.signal };
    setSheetOpen(false);
    setExportData(data);
    setExportOpen(true);
  }, [notesReady, notesEntries, project, currentSource, projectId]);

  const closeExport = useCallback(() => {
    const owner = exportOwnerRef.current;
    exportVisibleRef.current = false;
    exportOwnerRef.current = null;
    setExportOpen(false);
    // Keep the exact preview through BottomSheet's exit animation. Its owner
    // is revoked immediately, so no late click can export it again.
    if (owner?.projectId === projectId && owner.signal === connectionSignal() && !owner.signal.aborted) {
      setSheetOpen(true);
      setSheetTab("notes");
    }
  }, [projectId]);

  const runExportAction = useCallback(async (kind: "copy" | "share") => {
    const owner = exportOwnerRef.current;
    const stillVisible = () => !!owner && progressMountedRef.current && exportVisibleRef.current && exportOwnerRef.current === owner &&
      owner.projectId === projectId && owner.signal === connectionSignal() && !owner.signal.aborted;
    if (!owner || owner.data !== exportData || owner.data.empty || exportActionRef.current || !stillVisible()) return;
    exportActionRef.current = kind;
    setExportOperation(kind);
    try {
      if (kind === "copy") {
        await writeClipboard(owner.data.markdown);
        if (stillVisible()) showToast("Markdown 已复制");
      } else await shareOutText(owner.data.markdown, `《${owner.bookName}》摘录与想法`);
    } catch (error) {
      if (stillVisible()) showToast(`${kind === "copy" ? "复制失败" : "打开分享面板失败"}：${describeError(error)}`, "danger", "top");
    } finally {
      exportActionRef.current = null;
      if (progressMountedRef.current) setExportOperation(null);
    }
  }, [exportData, projectId, showToast]);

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
        accessibilityLabel="更多阅读操作"
        onPress={() => setMoreOpen(true)}
        hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
        style={({ pressed }) => [
          styles.moreButton,
          { backgroundColor: pressed ? tokens.accentSoft : "transparent" },
        ]}
      >
        <AppIcon name="more" size={21} color={tokens.text} />
      </Pressable>
    </View>
  );

  const currentPositionProblem = positionProblem && sameReaderProgressSource(positionProblem.source,currentSource) &&
    positionProblem.paragraphIndex === visibleParagraphIndex && !positionProblem.source.signal.aborted
    ? positionProblem : null;
  const retryingPosition = !!currentPositionProblem && !!positionRetrying &&
    sameReaderProgressSource(positionRetrying.source,currentPositionProblem.source) && positionRetrying.paragraphIndex === currentPositionProblem.paragraphIndex &&
    progressAttemptRef.current?.id === positionRetrying.id;
  const moreMenu = moreOpen ? (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭更多阅读操作"
        onPress={() => setMoreOpen(false)}
        style={styles.moreBackdrop}
      />
      <View
        style={[
          styles.moreMenu,
          { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
        ]}
      >
        {currentPositionProblem ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重试接力位置"
            accessibilityHint={currentPositionProblem.label}
            disabled={retryingPosition}
            onPress={() => reportPosition(currentPositionProblem.source, currentPositionProblem.paragraphIndex,
              currentPositionProblem.chapterTitle, currentPositionProblem.percent, true)}
            style={({ pressed }) => [styles.moreItem, { opacity: retryingPosition || pressed ? 0.6 : 1 }]}
          >
            <AppIcon name="refresh" size={18} color={tokens.warn} />
            <Text style={[styles.moreItemText, { color: tokens.text }]}>
              {retryingPosition ? "正在更新接力位置…" : "重试接力位置"}
            </Text>
          </Pressable>
        ) : null}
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
          accessibilityLabel="搜索本书"
          onPress={() => {
            setMoreOpen(false);
            openSearch();
          }}
          style={({ pressed }) => [styles.moreItem, { opacity: pressed ? 0.6 : 1 }]}
        >
          <AppIcon name="search" size={18} color={tokens.text} />
          <Text style={[styles.moreItemText, { color: tokens.text }]}>搜索本书</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="查看本章审校意见"
          onPress={()=>{setMoreOpen(false);openReviewSheet();}}
          style={({pressed})=>[styles.moreItem,{opacity:pressed?0.6:1}]}>
          <AppIcon name="note" size={18} color={novelMarkerTone(tokens,"review").ink}/>
          <Text style={[styles.moreItemText,{color:tokens.text}]}>审校意见{chapterReviewIssues.length? ` · ${chapterReviewIssues.length}`:""}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="编辑本章"
          onPress={() => {
            setMoreOpen(false);
            openEditor();
          }}
          style={({ pressed }) => [styles.moreItem, { opacity: pressed ? 0.6 : 1 }]}
        >
          <AppIcon name="edit" size={18} color={tokens.text} />
          <Text style={[styles.moreItemText, { color: tokens.text }]}>编辑本章</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="阅读设置"
          onPress={() => {
            setMoreOpen(false);
            openSettings();
          }}
          style={({ pressed }) => [styles.moreItem, { opacity: pressed ? 0.6 : 1 }]}
        >
          <AppIcon name="settings" size={18} color={tokens.text} />
          <Text style={[styles.moreItemText, { color: tokens.text }]}>阅读设置</Text>
        </Pressable>
      </View>
    </>
  ) : null;

  // Native paging is opt-in. Old binaries without real curl never present
  // guessed line breaks or an animation as a real page.
  const requestedPageMode=normalizeNovelPageMode(settings.pageMode);
  const pageMode=nativeNovelPageLayoutAvailable && (requestedPageMode!=="curl" || nativeNovelCurlAvailable) ? requestedPageMode:"scroll";
  const pageSourceKey=useMemo(()=>JSON.stringify([projectId,chapterId,pageSourceEpoch(scopedSource?.signal),markerMode,sha256Hex(decodeUTF8(selectionContent))]),
    [projectId,chapterId,selectionContent,markerMode,scopedSource?.signal]);
  const pageBlockers={selection:!!selection||selectionDragging,search:!!findQuery,readAloud:readAloud.active,
    overlay:sheetOpen||settingsOpen||moreOpen||!!restoreTarget||!!paraTarget||!!annotationDelete||!!bookmarkDelete||exportOpen||settingOpen||reviewOpen||
      !currentSource||currentSource.signal.aborted||chapterLoading||!!metaError||!!chapterError};
  const pageGeneration=JSON.stringify([pageSourceKey,pageMode,settings.fontSize,settings.lineHeight,settings.fontFamily,pageMetrics,
    displayTitle,highlightPara,handoffHighlightIndex,paragraphMarkerSummaries.map(item=>item.noteBarText),Array.from(issueParagraphMap.entries()).map(([i,v])=>[i,v.count]),!!findQuery]);
  const getPageScrollTag=()=>scrollRef.current?.getScrollableNode?.()??null;
  const pageHost=useReaderPageHost({
    sourceKey:pageSourceKey,generation:pageGeneration,mode:pageMode,blockers:pageBlockers,
    measure:async()=>{
      const source=currentSourceRef.current;
      const content=scrollRef.current?.getInnerViewNode?.()??null;
      if(!source||source.signal.aborted||source!==currentSource||!Number.isSafeInteger(content)||
          content===null||paragraphs.length===0||paragraphs.length>512||selectionContent.length>300000||
          !(pageMetrics.width>0&&pageMetrics.height>0&&pageMetrics.contentHeight>0))return null;
      const owner={sourceKey:pageSourceKey,generation:pageGeneration};
      const before=await nativeNovelBounds(findNodeHandle(pageHeadingRef.current)??null,content);
      const end=await nativeNovelBounds(findNodeHandle(pageFooterRef.current)??null,content);
      if(!before||!end||source.signal.aborted||currentSourceRef.current!==source)return null;
      const measuredParagraphs:MeasuredReaderParagraph[]=[];
      const decorations:MeasuredReaderDecoration[]=[
        {...owner,id:"heading",beforeParagraph:0,top:before.top,bottom:before.bottom},
        {...owner,id:"end",beforeParagraph:paragraphs.length,top:end.top,bottom:end.bottom},
      ];
      for(let base=0;base<paragraphs.length;base+=8){
        const results=await Promise.all(paragraphs.slice(base,base+8).map((_,i)=>selectionProbes.current.get(base+i)?.pageLayout(content)??null));
        if(source.signal.aborted||currentSourceRef.current!==source)return null;
        for(let i=0;i<results.length;i++){
          const result=results[i],paragraphIndex=base+i;
          if(!result)return null;
          measuredParagraphs.push({...owner,paragraphIndex,indent:PARAGRAPH_INDENT,displayText:result.text.displayText,lines:result.text.lines});
          if(result.note)decorations.push({...owner,id:"note:"+paragraphIndex,beforeParagraph:paragraphIndex+1,top:result.note.top,bottom:result.note.bottom});
        }
      }
      return {...owner,paragraphs,measuredParagraphs,decorations,viewport:{width:pageMetrics.width,height:pageMetrics.height},contentHeight:pageMetrics.contentHeight};
    },
    scrollTo:(top)=>{
      if(!currentSource||currentSource.signal.aborted||currentSourceRef.current!==currentSource||!scrollRef.current)return false;
      scrollRef.current.scrollTo({y:top,animated:false});return true;
    },
    readOffset:()=>nativeNovelScrollOffset(getPageScrollTag()),
    getOffset:()=>scrollYRef.current,
    onUnconfirmed:()=>showToast("翻页位置未确认，阅读进度仍保留在原位置；请重新定位或滑动正文","warn","top"),
    onCommit:(top)=>{
      if(!currentSource||currentSource.signal.aborted||currentSourceRef.current!==currentSource)return;
      scrollYRef.current=top;snapshotRef.current={...snapshotRef.current,scrollY:top};
      captureProgress(top,contentHeightRef.current,viewportHeightRef.current);
      const current=pagePlanRef.current;
      const at=current?.status==="ready"?readerAnchorAtScrollY(current,top):null;
      if(at?.kind==="text")setVisibleParagraphIndex(at.paragraphIndex);
      else if(at?.kind==="chapterStart")setVisibleParagraphIndex(0);
      else if(at?.kind==="chapterEnd")setVisibleParagraphIndex(Math.max(0,paragraphs.length-1));
      else if(at?.kind==="decoration")setVisibleParagraphIndex(Math.min(Math.max(0,at.beforeParagraph-1),Math.max(0,paragraphs.length-1)));
    },
  });
  pagePendingRef.current=pageHost.observesWithoutCommit;
  pageScrollNoticeRef.current=pageHost.notifyNativeScroll;
  pageLocateRef.current=pageHost.clearAnchorForManualLocate;
  pageManualEndRef.current=pageHost.endManualScroll;
  pageStagingRef.current=pageHost.isStaging;
  pagePlanRef.current=pageHost.plan;
  if (metaLoading) {
    return (
      <View style={styles.container}>
        {headerBar}
        <ActivityIndicator style={styles.loading} color={tokens.accent} />
      </View>
    );
  }

  const retryMetadata = () => {
    if (!project) setMetaLoading(true);
    setMetaRetry(attempt => attempt + 1);
  };
  const metaErrorNotice = metaError ? (
    <Pressable accessibilityRole="button" accessibilityLabel="重新读取作品目录" onPress={retryMetadata}>
      <Text style={[styles.errorText, { color: tokens.danger }]}>读取目录失败：{metaError} · 点此重试</Text>
    </Pressable>
  ) : null;
  if (missing || !project) {
    return (
      <View style={styles.container}>
        <View style={styles.topBar}>
          <BackButton onPress={handleBack} label="返回目录" />
          <View style={styles.topTitle} />
        </View>
        <View style={styles.centerWrap}>
          <Text style={[styles.centerTitle, { color: tokens.text }]}>{readingSourceChanged ? "阅读来源已变化" : metaError ? "暂时无法读取作品目录" : "这本小说已不在书架上"}</Text>
          <Text style={[styles.centerHint, { color: tokens.muted }]}>
            {readingSourceChanged ? "请返回书架，重新打开当前来源的作品。" : metaError ?? "可能已在电脑端移出小说空间，返回书架看看其它作品。"}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={metaError && !readingSourceChanged ? "重新读取作品目录" : "返回书架"}
            onPress={metaError && !readingSourceChanged ? retryMetadata : handleBack}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Text style={[styles.primaryButtonText, { color: tokens.onAccent }]}>{metaError && !readingSourceChanged ? "重试" : "返回书架"}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (chapters.length === 0 || !chapterId) {
    return (
      <View style={styles.container}>
        {headerBar}
        <ScrollView contentContainerStyle={{padding:16}}>
        {metaErrorNotice ?? <View style={styles.centerWrap}>
          <Text style={[styles.centerTitle, { color: tokens.text }]}>这本小说还没有章节</Text>
          <Text style={[styles.centerHint, { color: tokens.muted }]}>
            在电脑端写好的章节，同步后会出现在这里。
          </Text>
        </View>}
        <NovelAnnotationRecoveryPanel projectId={projectId} sourceSignal={readingContextRef.current?.signal} version={version} />
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {headerBar}
      {moreMenu}
      {metaErrorNotice}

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
          role="status"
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
            onPress={openRestore}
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
              backgroundColor: novelMarkerTone(tokens,unresolvedReviewCount>0?"review":"resolvedReview").fill,
              borderBottomColor: tokens.separator,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <AppIcon name="note" size={15} color={novelMarkerTone(tokens,"review").ink} />
          <Text style={[styles.reviewEntryText, { color: novelMarkerTone(tokens,unresolvedReviewCount>0?"review":"resolvedReview").ink }]} numberOfLines={1}>
            审校意见{unresolvedReviewCount > 0 ? ` ${unresolvedReviewCount}` : ""}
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
          role="status"
          accessibilityLabel="已定位到接力段落"
          style={[
            styles.handoffBanner,
            { backgroundColor: "#EEF2FF", borderColor: "#DFE3FB" },
          ]}
        >
          <AppIcon name="pin" size={15} color="#4338CA" />
          <Text style={[styles.handoffBannerText, { color: "#4338CA" }]} numberOfLines={1}>
            {handoffBanner.source === "computer" ? "已定位到电脑位置" : "已定位到本机位置"} ·{" "}
            {formatChapterLabel(displayTitle, currentNo)} ·{" "}
            {formatParagraphLabel(handoffBanner.requestedParagraphIndex)}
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

      {(() => {
        const renderContent=({scrollEnabled,tailPadding}:NovelPageContentContext)=>{
          pageTailRef.current=tailPadding;
          return <ScrollView
        ref={scrollRef}
        style={novelReadingSurface.scroll}
        contentContainerStyle={[
          novelReadingSurface.scrollContent,
          readAloud.active ? styles.scrollContentWhenReading : null,
        ]}
        showsVerticalScrollIndicator={false}
        accessibilityLabel="正文"
        scrollEnabled={scrollEnabled&&!selectionDragging}
        removeClippedSubviews={false}
        onScroll={(event) => handleScroll(event.nativeEvent)}
        scrollEventThrottle={32}
        onContentSizeChange={handleContentSizeChange}
        onLayout={handleViewportLayout}
        onScrollBeginDrag={() => {
          if(!pageStagingRef.current())pageLocateRef.current(true);
          if (selection) clearSelection();
        }}
        onTouchCancel={()=>pageManualEndRef.current()}
        onScrollEndDrag={()=>pageManualEndRef.current()}
        onMomentumScrollEnd={()=>pageManualEndRef.current()}
      >
        <View
          style={[
            novelReadingSurface.readerCard,
            { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
          ]}
        >
          {chapterError ? (
            <Pressable accessibilityRole="button" accessibilityLabel="重新读取正文" onPress={() => setChapterRetry(attempt => attempt + 1)}>
              <Text style={[styles.errorText, { color: tokens.danger }]}>读取正文失败：{chapterError} · 点此重试</Text>
            </Pressable>
          ) : null}
          {chapterError && !activeChapter ? null : chapterLoading && !activeChapter ? (
            <ActivityIndicator style={styles.chapterLoading} color={tokens.accent} />
          ) : (
            <>
              <View ref={pageHeadingRef} collapsable={false} onLayout={(event) => handleBlockLayout(-1, event)}>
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
              </View>

              {paragraphs.length === 0 ? (
                <Text style={[styles.emptyBody, { color: tokens.muted }]}>
                  {chapterLoading ? "正在载入正文…" : "这一章正文还是空的，点右上角编辑继续写。"}
                </Text>
              ) : (
                paragraphs.map((paragraph, paragraphIndex) => {
                  const savedRecords = paragraphAnnotations[paragraphIndex] ?? [];
                  const summary = paragraphMarkerSummaries[paragraphIndex];
                  const savedTone = summary.ranges.length > 0
                    ? novelMarkerTone(tokens, summary.rangeKind)
                    : null;
                  const singleLocated = savedRecords.length === 1 && summary.unlocatedCount === 0 && summary.single?.provenance === "explicit" && summary.single.kind === "annotation";
                  const note = summary.noteBarText;
                  const noteTone = novelMarkerTone(tokens,summary.noteKind);
                  const isSpeaking =
                    readAloud.active && readAloud.index === paragraphIndex;
                  if (!findQuery) {
                    const scopedSelection=selection && projectId===selection.projectId && chapterId===selection.chapterId &&
                      selection.sourceSignal===scopedSource?.signal && !selection.sourceSignal.aborted &&
                      selection.sourceContent===selectionContent && selection.sourceMode===markerMode ? selection:null;
                    const range:ChapterSelectionRange|null=scopedSelection?{start:{paraIndex:scopedSelection.paraIndex,offset:scopedSelection.start},end:{paraIndex:scopedSelection.endParaIndex,offset:scopedSelection.end}}:null;
                    const activeSelection=range?selectionRangeForParagraph(range,paragraphIndex,paragraph):null;
                    const handleOffsets=range?{start:range.start.paraIndex===paragraphIndex?range.start.offset:undefined,end:range.end.paraIndex===paragraphIndex?range.end.offset:undefined}:undefined;
                    const paraIssue = issueParagraphMap.get(paragraphIndex) ?? null;
                    const reviewTone = paraIssue ? novelMarkerTone(tokens,
                      deriveReviewPhoneStatus(paraIssue.issue, returnedIssueIds) === "resolved" ? "resolvedReview" : "review") : null;
                    const isSpeaking =
                      readAloud.active && readAloud.index === paragraphIndex;
                    const isHandoffLocated = handoffHighlightIndex === paragraphIndex;
                    const paraHighlighted =
                      highlightPara === paragraphIndex || isHandoffLocated;
                    return (
                      <View
                        key={`${pageSourceKey}-${paragraphIndex}`}
                        onLayout={(event) => handleBlockLayout(paragraphIndex, event)}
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
                            annotations={savedRecords}
                            markerContext={{content:selectionContent,paragraphIndex,mode:markerMode}}
                            activeSelection={activeSelection}
                            handleOffsets={handleOffsets}
                            selectionMenuVisible={scopedSelection?.menuParaIndex===paragraphIndex}
                            selectionIsDragging={selectionDragging}
                            selectionExact={scopedSelection?.exact??false}
                            onRegisterSelectionProbe={registerSelectionProbe}
                            onHandleStart={startHandle}
                            onHandleMove={moveHandle}
                            onHandleEnd={finishHandle}
                            onHandleAdjust={adjustHandle}
                            retainedHandle={dragOrigin?.index===paragraphIndex?dragOrigin.edge:undefined}
                            onSelectionUnavailable={()=>showToast("当前正文布局已变化，请重新长按选择","info","top")}
                            onPressParagraph={() => openParaSheet(paragraphIndex)}
                            onClearSelection={clearSelection}
                            onSelectionChange={(range,exact) => handleSelectionChange(paragraphIndex, range,exact??false,scopedSource?.signal,selectionContent,markerMode)}
                            onSelectionDraggingChange={setSelectionDragging}
                            onCopySelection={(start, end) =>
                              void handleCopySelection(paragraphIndex, start, end)
                            }
                            onExtractSelection={(start, end) =>
                              handleExtractSelection(paragraphIndex, start, end)
                            }
                            onAnnotateSelection={(start,end)=>handleExtractSelection(paragraphIndex,start,end,true)}
                          />
                        </View>
                        {paraIssue && reviewTone ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`第 ${paragraphIndex + 1} 段有 ${paraIssue.count} 条审校意见，点击查看`}
                            onPress={() => paraIssue.count>1?openReviewSheet():openReviewIssue(paraIssue.issue.id)}
                            hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
                            style={({ pressed }) => [
                              styles.issueMark,
                              {
                                backgroundColor: reviewTone.fill,
                                opacity: pressed ? 0.65 : 1,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.issueMarkText,
                                {
                                  color: reviewTone.ink,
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
                      key={`${pageSourceKey}-${paragraphIndex}`}
                      onLayout={(event) => handleBlockLayout(paragraphIndex, event)}
                      style={{ marginBottom: note ? 15 : 12 }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`第 ${paragraphIndex + 1} 段${summary.label ? `，已有${summary.label}` : ""}，点击摘录或写想法`}
                        accessibilityHint="打开摘录与想法面板"
                        onPress={() => openParaSheet(paragraphIndex)}
                        style={({ pressed }) => [
                          styles.paragraphHit,
                          savedTone
                            ? [
                                styles.paragraphMarked,
                                {
                                  // Search owns exact match highlights; the saved marker uses only a rail.
                                  borderLeftColor: savedTone.ink,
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
                          accessibilityLabel={singleLocated ? `编辑这段的批注：${note}` : `查看这段的摘录与批注：${note}`}
                          onPress={() => openParaSheet(paragraphIndex)}
                          style={({ pressed }) => [
                            styles.noteBar,
                            {
                              backgroundColor: noteTone.fill,
                              borderLeftColor: noteTone.ink,
                            },
                            pressed ? styles.paragraphPressed : null,
                          ]}
                        >
                          <AppIcon name={noteTone.icon} size={13} color={noteTone.ink} />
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

              <View ref={pageFooterRef} collapsable={false} style={styles.endRow}>
                <View style={[styles.endLine, { backgroundColor: tokens.separator }]} />
                <Text style={[styles.endText, { color: tokens.faint }]}>本章完</Text>
                <View style={[styles.endLine, { backgroundColor: tokens.separator }]} />
              </View>
            </>
          )}
        </View>
        {tailPadding>0 ? <View accessible={false} importantForAccessibility="no-hide-descendants" style={{height:tailPadding}}/>:null}
      </ScrollView>;
        };
        return nativeNovelPageLayoutAvailable ?
          <NovelPageViewport mode={pageMode} plan={pageHost.plan} anchor={pageHost.anchor} observedTop={pageHost.observedTop}
            activeSourceKey={pageSourceKey} activeGeneration={pageGeneration} blockers={pageBlockers}
            renderContent={renderContent} onPageTurn={pageHost.onPageTurn}
            curlHost={nativeNovelCurlAvailable?{getNativeScrollTag:getPageScrollTag,stage:pageHost.stageCurl,finish:pageHost.finishCurl}:undefined}/> :
          renderContent({scrollEnabled:true,tailPadding:0});
      })()}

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
          accessibilityLabel={bookmarkActionLabel}
          accessibilityState={{ selected: currentBookmark !== null, busy: bookmarkBusy, disabled: bookmarkBusy || bookmarkStatus === "loading" }}
          disabled={bookmarkBusy || bookmarkStatus === "loading"}
          onPress={() => void handleToggleBookmark()}
          style={({ pressed }) => [
            styles.bookmarkButton,
            {
              backgroundColor: currentBookmark ? tokens.accentSoft : "transparent",
              opacity: bookmarkBusy || bookmarkStatus === "loading" ? 0.65 : pressed ? 0.6 : 1,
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
            {bookmarkActionText}
          </Text>
        </Pressable>
      </View>

      {readAloud.active && readAloud.status !== "idle" ? (
        <ReadAloudBar
          status={readAloud.status}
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

      <BottomSheet
        visible={sheetOpen && annotationDelete === null && bookmarkDelete === null}
        // The notes tab includes a real inline TextInput. The existing
        // keyboard-aware modal avoids covering its save/cancel controls.
        keyboardAware={sheetTab === "notes"}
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
                ? `${project.name} · ${bookmarkStatus === "ready" ? `${bookmarkCount} 个书签` : bookmarkStatus === "error" ? "本机书签读取失败" : "正在读取书签"} · 仅保存在本机`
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
          key={sheetScroll.key}
          ref={sheetScroll.scrollRef}
          onLayout={sheetScroll.onLayout}
          onContentSizeChange={sheetScroll.onContentSizeChange}
          onScroll={sheetScroll.onScroll}
          onScrollBeginDrag={sheetScroll.onScrollBeginDrag}
          onScrollEndDrag={sheetScroll.onScroll}
          onMomentumScrollEnd={sheetScroll.onScroll}
          scrollEventThrottle={16}
          style={{ maxHeight: sheetListMaxHeight, flexShrink: 1, minHeight: 0 }}
          contentContainerStyle={styles.sheetScrollContent}
          keyboardShouldPersistTaps={sheetTab === "notes" ? "handled" : "never"}
          keyboardDismissMode={sheetTab === "notes" ? "on-drag" : "none"}
          showsVerticalScrollIndicator={false}
        >
          {sheetTab === "notes" ? (
            visibleNotes !== null ? (
              <>
              {!notesReady ? <Pressable accessibilityRole="button" accessibilityLabel="重新读取本机摘录"
                onPress={()=>setAnnotationRetry(value=>value+1)}>
                <Text style={[styles.emptyBody,{color:tokens.muted}]}>{annotationStatus==="error"?"摘录读取失败，输入仍保留 · 点击重试":"正在更新摘录，输入仍保留"}</Text>
              </Pressable>:null}
              <NovelNotesList
                sourceSignal={sheetSignal}
                entries={visibleNotes}
                now={now}
                ready={notesReady}
                retainedDraft={notesDraftOwner.draft}
                onDraftChange={retainNotesDraft}
                onCopyDraft={copyAnnotationDraft}
                onJump={entry=>{if(requireCurrentNotes())jumpToAnnotation(entry)}}
                onAskDelete={entry=>{if(requireCurrentNotes())askDeleteAnnotationFromList(entry)}}
                onEditNote={(entry,note,kind)=>requireCurrentNotes()?updateAnnotationFromList(entry,note,kind):Promise.resolve(false)}
                onResolveConflict={(entry,choice)=>requireCurrentNotes()?resolveAnnotationFromList(entry,choice):Promise.resolve(false)}
                onSendToComputer={entry=>{if(requireCurrentNotes())void sendAnnotationFromList(entry)}}
                onExport={()=>{if(requireCurrentNotes())openExport()}}
              />
              <NovelAnnotationRecoveryPanel projectId={projectId} sourceSignal={readingContextRef.current?.signal} version={version} />
              </>
            ) : annotationStatus !== "error" ? (
              <ActivityIndicator style={styles.chapterLoading} color={tokens.accent} accessibilityLabel="正在读取本机摘录" />
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重新读取本机摘录"
                onPress={() => setAnnotationRetry((value) => value + 1)}
                style={{ minHeight: 44, justifyContent: "center" }}
              >
                <Text style={[styles.emptyBody, { color: tokens.danger }]}>本机摘录读取失败，点击重试</Text>
              </Pressable>
            )
          ) : sheetTab === "bookmarks" ? (
            bookmarkStatus === "ready" ? (
              <NovelBookmarksList
                entries={bookmarkEntries}
                now={now}
                busy={bookmarkBusy}
                onJump={entry => jumpToBookmark(entry, bookmarkListOwner)}
                onAskDelete={entry => askDeleteBookmark(entry, bookmarkListOwner)}
              />
            ) : bookmarkStatus === "loading" ? (
              <ActivityIndicator style={styles.chapterLoading} color={tokens.accent} accessibilityLabel="正在读取本机书签" />
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重新读取本机书签"
                onPress={() => setBookmarkRetry((value) => value + 1)}
                style={{ minHeight: 44, justifyContent: "center" }}
              >
                <Text style={[styles.emptyBody, { color: tokens.danger }]}>本机书签读取失败，点击重试</Text>
              </Pressable>
            )
          ) : (
            <NovelChapterList
              volumes={volumes}
              chapters={chapters}
              currentId={chapterId}
              compact
              drafts={draft && chapterId ? { [chapterId]: draft } : undefined}
              onOpen={changeChapter}
              onCurrentChapterLayout={sheetScroll.onCurrentChapterLayout}
            />
          )}
        </ScrollView>
      </BottomSheet>

      <NovelAnnotationSheet
        visible={paraTarget !== null && annotationDelete === null}
        sessionKey={
          paraTarget
            ? `${paraTarget.projectId}:${paraTarget.chapterId}:${paraTarget.paraIndex}:${paraTarget.source ?? "tap"}:${paraTarget.reselectStart ?? ""}:${paraTarget.reselectEnd ?? ""}`
            : ""
        }
        bookName={project.name}
        chapterNo={currentNo}
        paraIndex={paraTarget?.paraIndex ?? 0}
        paragraph={paraTarget?.paragraph ?? ""}
        excerpt={paraTarget?.excerpt ?? ""}
        initialNote={annotationNoteRef.current}
        hasExisting={paraExisting !== null}
        saving={annotationSaving}
        initialMode={paraTarget?.initialMode}
        intent={paraTarget?.kind}
        legacy={!!paraExisting && !paraExisting.kind && !paraExisting.kindUnverified}
        legacyLabel={paraExisting ? classifyNovelMarker(paraExisting).label : undefined}
        onKindChange={kind=>chooseLegacyParaKind(paraTarget,kind)}
        waitingKindCapability={paraExisting?.kindDelivery === "waiting-capability"}
        destination={paraDestination}
        blockedMessage={paraBlocked}
        onRetryRead={chapterError || annotationStatus === "error" ? () => {
          if (chapterError) setChapterRetry(value => value + 1);
          if (annotationStatus === "error") setAnnotationRetry(value => value + 1);
        } : undefined}
        onCopyDraft={copyAnnotationDraft}
        onNoteChange={handleNoteChange}
        onSave={(noteText, excerptText) => void handleSaveAnnotation(noteText, excerptText)}
        onCancel={closeParaSheet}
        onAskDelete={askDeleteAnnotationFromSheet}
        onRequestReselect={
          paraTarget?.reselectStart != null ? handleRequestReselect : undefined
        }
      />

      <NovelExportSheet
        visible={exportVisible}
        bookName={project.name}
        data={
          exportData ?? { markdown: "", chapters: 0, totalRecords:0, excerpts: 0, annotations:0, legacy:0, unknown:0, thoughts:0, empty: true }
        }
        operation={exportOperation}
        onCopy={() => void runExportAction("copy")}
        onShare={() => void runExportAction("share")}
        onClose={closeExport}
      />

      <NovelReaderSettingsSheet
        visible={settingsOpen}
        projectName={project.name}
        settings={settings}
        pageModesAvailable={nativeNovelPageLayoutAvailable}
        curlAvailable={nativeNovelPageLayoutAvailable&&nativeNovelCurlAvailable}
        saveStatus={settingsSaveStatus}
        onRetrySave={()=>applySettings(settingsRef.current)}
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
        snapshotIdentity={companionScope}
        onConfirmAck={handleConfirmSettingAck}
        onLocateEntry={handleLocateEntry}
        onOpenSyncCenter={() => {
          setSettingOpen(false);
          nav.push("sync");
        }}
      />

      <NovelReviewSheet
        sourceSignal={sheetSignal}
        visible={reviewOpen}
        onClose={() => setReviewOpen(false)}
        chapterId={chapterId}
        chapterTitle={displayTitle}
        data={companion}
        returnedIssueIds={returnedIssueIds}
        receiptHistory={reviewOpen && currentSource?.chapter && companionScope && chapterId &&
          currentSource.signal === companionScope.signal && companionScope.signal === sheetSignal && !sheetSignal.aborted ?
          <NovelDraftReceiptHistory projectId={projectId} chapterId={chapterId} signal={sheetSignal}
            destination={companionScope.destination} pairingId={currentSource.permit?.connection.pairingId} /> : null}
        returnedStatusVerified={Boolean(returnedStatusVerified)}
        readStatus={readStatus}
        onRetryRead={()=>setCompanionRetry(value=>value+1)}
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
        visible={restoreTarget !== null}
        title="还原为电脑原稿？"
        message={`将移除《${project.name}》「${restoreTarget?.expectedDraft.title ?? ""}」的本机草稿，恢复显示电脑端同步来的内容。此操作不可撤销。`}
        confirmLabel="还原原稿"
        cancelLabel="保留草稿"
        busy={restoreBusy}
        onConfirm={() => void confirmRestore()}
        onRequestClose={() => { if (!restoreBusyRef.current) setRestoreTarget(null); }}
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
  sourceRecovery: { flexDirection: "row", alignItems: "center", paddingHorizontal: space.md, gap: space.xs },
  sourceRecoveryText: { flex: 1, fontSize: font.label },
  sourceRecoveryAction: { minHeight: 44, justifyContent: "center", paddingHorizontal: space.xs },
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
  moreButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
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
    minWidth: 168,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingVertical: 4,
    elevation: 6,
    shadowColor: "#000000",
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  moreItem: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
  },
  moreItemText: { fontSize: 13.5, fontWeight: "600" },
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
    gap: 9,
    marginHorizontal: 12,
    marginTop: 6,
    marginBottom: 4,
    paddingLeft: 11,
    paddingRight: 2,
    minHeight: 46,
    borderRadius: 11,
    borderWidth: 1,
  },
  handoffBannerText: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 18, fontWeight: "700" },
  handoffClose: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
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
  scrollContentWhenReading: { paddingBottom: 36 },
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