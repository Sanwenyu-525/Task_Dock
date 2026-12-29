// 小说空间（只读）：书架 + 内嵌卷章目录。
// 稿子来自桌面端同步（novel_project / novel_volume / novel_chapter），本页没有任何
// 新建 / 编辑 / 删除 / 排序入口，只能看。书架卡片上的备注一行截断，空备注不占位。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type ComponentRef } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { BackButton } from "../components/BackButton";
import { Chip } from "../components/Chip";
import { NovelChapterList } from "../components/NovelChapterList";
import { AppIcon } from "../components/icons/AppIcon";
import { readAutoSyncState } from "../db/autoSyncState";
import {
  getNovel,
  getNovelEditDrafts,
  getNovelReadingPosition,
  listNovelChapters,
  listNovelProjects,
  listNovelVolumes,
  type NovelChapterMeta,
  type NovelProject,
  type NovelVolumeMeta,
} from "../db/novels";
import type { LocalNovelProgress, NovelMirrorField } from "../db/novelProgress";
import { connectionSignal } from "../db/syncConnection";
import { readNovelShelfCompanionForCurrentMirror, type NovelDailyGoalView } from "../db/novelDailyGoal";
import { getLocalDayKey } from "../lib/novelDailyGoal";
import {
  isNovelShelfOffline,
  readNovelNetworkState,
  type NovelNetworkState,
} from "../lib/novelOffline";
import {
  type CompanionHandoff,
  type HandoffChapter,
} from "../lib/novelHandoff";
import {
  setPendingHandoffTarget,
  type PendingHandoffTarget,
} from "../lib/novelHandoffLaunch";
import { NovelContinueCard } from "./NovelContinueCard";
import { NovelLocalDraftRecoverySheet } from "./NovelLocalDraftRecoverySheet";
import { NovelDailyGoalRow, NovelDailyGoalSheet } from "./NovelDailyGoalSheet";
import type { NovelEditDraft } from "../lib/novelEditDrafts";
import { describeError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import {
  formatChapterNo,
  formatNovelUpdatedAt,
  formatNovelWords,
  novelCoverChar,
  novelStatusLabel,
  novelTone,
} from "../lib/novelFormat";
import { formatNovelProgressPercent } from "../lib/novelReadingProgress";
import type { Nav } from "../lib/nav";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space, type Palette } from "../theme/tokens";

type ShelfFilter = "all" | "active" | "archived";

/** 路线缓存快照：从搜索 / 阅读返回时恢复书架筛选或正在看的目录。 */
export interface NovelsScreenSnapshot {
  selectedId: string | null;
  filter: ShelfFilter;
  shelfScrollY?: number;
  tocScrollY?: number;
  /** Route snapshots are in-memory and must not rebind to another pairing. */
  sourceSignal?: AbortSignal;
}

interface TocState {
  project: NovelProject;
  volumes: NovelVolumeMeta[];
  chapters: NovelChapterMeta[];
  lastReadId: string | null;
  lastReadPercent: number | null;
  drafts: Record<string, NovelEditDraft>;
}

interface ShelfProgress {
  chapterNo: number;
  percent: number;
}

type ShelfReadStatus = "ready" | "failed" | "unverified";
interface ShelfField<T> {
  status: ShelfReadStatus;
  value: T;
  /** A ready null is a confirmed absence; an unconfirmed null is not. */
  hasConfirmed: boolean;
}
interface HandoffSnapshot {
  handoff: CompanionHandoff;
  generatedAt: number | null;
}
interface ShelfExtra {
  signal: AbortSignal;
  source: "local" | "mirror" | null;
  destination: string | null;
  goalDay: string;
  chapters: ShelfField<HandoffChapter[]>;
  handoff: ShelfField<HandoffSnapshot | null>;
  localProgress: ShelfField<LocalNovelProgress | null>;
  goal: ShelfField<NovelDailyGoalView | null>;
}

function readShelfField<T>(field: NovelMirrorField<T> | undefined, previous: ShelfField<T> | undefined,
  empty: T, unavailable: "failed" | "unverified" = "failed"): ShelfField<T> {
  if (field?.status === "ready") return { status: "ready", value: field.value, hasConfirmed: true };
  return { status: field?.status === "failed" ? "failed" : unavailable,
    value: previous?.hasConfirmed ? previous.value : empty, hasConfirmed: previous?.hasConfirmed ?? false };
}
function shelfHandoff(extra: ShelfExtra): CompanionHandoff | null {
  // Chapter existence is always determined by the actual current directory,
  // never by the auxiliary snapshot's cached chapter list.
  return extra.handoff.value ? { ...extra.handoff.value.handoff, chapters: extra.chapters.value } : null;
}
function handoffReady(extra: ShelfExtra): boolean {
  return !extra.signal.aborted && extra.signal === connectionSignal() && extra.chapters.status === "ready" &&
    extra.handoff.status === "ready" && extra.localProgress.status === "ready";
}
function shelfReadProblems(extra: ShelfExtra, today: string): string[] {
  const fields = [
    ["今日写作统计", extra.goalDay === today ? extra.goal : { status: "unverified", hasConfirmed: false } as const],
    ["本机接力位置", extra.localProgress],
    ["电脑接力快照", extra.handoff], ["章节目录", extra.chapters],
  ] as const;
  return fields.flatMap(([label, field]) => field.status === "ready" ? [] : [
    `${label}${field.status === "failed" ? "读取失败" : "尚未核验"}，${field.hasConfirmed ? "显示上次确认的信息" : "暂无已确认数据"}。`,
  ]);
}

const FILTERS: { key: ShelfFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "active", label: "进行中" },
  { key: "archived", label: "已归档" },
];

/** 顶部同步胶囊文案：今天只给时刻（已同步 14:32），更早带日期。 */
function syncPillText(lastSyncAt: number, now: number): string {
  if (!lastSyncAt) return "尚未同步";
  const label = formatNovelUpdatedAt(lastSyncAt, now);
  if (!label) return "尚未同步";
  return label.startsWith("今天 ") ? `已同步 ${label.slice(3)}` : `已同步 ${label}`;
}

function coverTone(tokens: Palette, id: string): { bg: string; fg: string } {
  const tone = novelTone(id);
  if (tone === 2) return { bg: tokens.accentAltSoft, fg: tokens.accentText };
  if (tone === 3) return { bg: tokens.warnSoft, fg: tokens.warn };
  return { bg: tokens.tileBase, fg: tokens.accentText };
}

function HeaderSearchButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { tokens } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
      style={({ pressed }) => [styles.headerSearchButton, { opacity: pressed ? 0.55 : 1 }]}
    >
      <AppIcon name="search" size={20} color={tokens.text} />
    </Pressable>
  );
}

interface NovelsScreenProps {
  version?: number;
  nav: Nav;
  onBack?: () => void;
  /** 从搜索结果点「作品 / 卷名」打开时直接进这本的目录；返回直接弹回搜索 */
  initialProjectId?: string;
  restoredState?: NovelsScreenSnapshot | null;
  onPersistState?: (snapshot: NovelsScreenSnapshot) => void;
}

export function NovelsScreen(props:NovelsScreenProps) {
  const [owner,setOwner]=useState(()=>({signal:connectionSignal(),revision:0}));
  const sourceSignal=owner.signal;
  // Pairing invalidation clears old data in the source subview immediately.
  // Only the next catalogue-version refresh (the engine's committed data
  // signal) may start reading the new mirror.
  useEffect(()=>{
    const next=connectionSignal();
    if(next!==sourceSignal)setOwner(current=>current.signal===sourceSignal
      ? {signal:next,revision:current.revision+1}:current);
  },[sourceSignal,props.version]);
  const candidate=owner.revision===0?props.restoredState:null;
  const restored=candidate?.sourceSignal===sourceSignal && !sourceSignal.aborted && sourceSignal===connectionSignal()?candidate:null;
  const fresh=owner.revision!==0 || (!!candidate && !restored) || sourceSignal.aborted || sourceSignal!==connectionSignal();
  return <NovelsSourceView key={owner.revision} {...props} restoredState={restored}
    initialProjectId={fresh?undefined:props.initialProjectId} independentCatalog={!!props.initialProjectId} sourceSignal={sourceSignal}/>;
}

function NovelsSourceView({
  version = 0,
  nav,
  onBack,
  initialProjectId,
  restoredState = null,
  onPersistState, independentCatalog, sourceSignal,
}: NovelsScreenProps & {independentCatalog:boolean;sourceSignal:AbortSignal}) {
  const { tokens, scheme } = useTheme();
  const insets = useWindowInsets();
  // 书架接力/目标原型使用暖纸底；目录页仍沿用应用既有阅读背景。
  const shelfBackground = scheme === "dark" ? "#17130d" : "#f6efe1";
  const shelfCard = scheme === "dark" ? "#241d12" : "#fffdf7";
  const shelfBorder = scheme === "dark" ? "#3b3020" : "#e7dcc6";
  const persistRef = useRef(onPersistState);
  persistRef.current = onPersistState;

  // 书架状态
  const [projects, setProjects] = useState<NovelProject[]>([]);
  const [progressByProject, setProgressByProject] = useState<Record<string, ShelfProgress>>({});
  const [extraByProject, setExtraByProject] = useState<Record<string, ShelfExtra>>({});
  const extraRef = useRef<Record<string, ShelfExtra>>({});
  const shelfReadBusy = useRef(false);
  const [shelfRefreshing, setShelfRefreshing] = useState(false);
  const [shelfRetry, setShelfRetry] = useState(0);
  const [goalSheetProjectId, setGoalSheetProjectId] = useState<string | null>(null);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState(0);
  const [syncFailures, setSyncFailures] = useState(0);
  const [networkState, setNetworkState] = useState<NovelNetworkState>(() =>
    readNovelNetworkState(),
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ShelfFilter>(restoredState?.filter ?? "all");
  const [now, setNow] = useState(() => Date.now());
  const currentShelfDay = getLocalDayKey();

  // 目录（内嵌视图）状态：null = 正在书架；非 null = 正在看这本书的目录
  const [selectedId, setSelectedId] = useState<string | null>(
    restoredState?.selectedId ?? initialProjectId ?? null,
  );
  const [toc, setToc] = useState<TocState | null>(null);
  const [tocLoading, setTocLoading] = useState(
    Boolean(restoredState?.selectedId ?? initialProjectId),
  );
  const [tocMissing, setTocMissing] = useState(false);
  const [tocError,setTocError]=useState<string|null>(null);
  const [tocRetry,setTocRetry]=useState(0);
  const scrollRef=useRef<ComponentRef<typeof ScrollView>>(null);
  const normalizeOffset=(value:number|undefined)=>Number.isFinite(value)?Math.max(0,value!):0;
  const shelfScrollYRef=useRef(normalizeOffset(restoredState?.shelfScrollY));
  const tocScrollYRef=useRef(normalizeOffset(restoredState?.tocScrollY));
  const viewRef=useRef(selectedId);
  const pendingScrollRef=useRef<{view:string|null;y:number}|null>(
    restoredState?{view:selectedId,y:selectedId?tocScrollYRef.current:shelfScrollYRef.current}:null);
  const snapshotRef = useRef<NovelsScreenSnapshot>({ selectedId, filter, sourceSignal });
  snapshotRef.current = { selectedId, filter, sourceSignal };
  const scrollCurrent=(view:string|null)=>!sourceSignal.aborted && sourceSignal===connectionSignal() && viewRef.current===view;
  const scrollProps=(view:string|null)=>({
    ref:scrollRef,
    style:{flex:1},
    scrollEventThrottle:32,
    onScroll:({nativeEvent}: {nativeEvent:{contentOffset:{y:number}}})=>{
      if(!scrollCurrent(view) || pendingScrollRef.current?.view===view)return;
      const y=normalizeOffset(nativeEvent.contentOffset.y);
      if(view)tocScrollYRef.current=y;else shelfScrollYRef.current=y;
    },
    onContentSizeChange:(_width:number,height:number)=>{
      const pending=pendingScrollRef.current;
      if(!scrollCurrent(view)||!pending||pending.view!==view||height<=0||!scrollRef.current)return;
      pendingScrollRef.current=null;
      scrollRef.current.scrollTo({y:pending.y,animated:false});
    },
  });
  const switchView=useCallback((next:string|null)=>{
    if(sourceSignal.aborted || sourceSignal!==connectionSignal())return;
    if(next===viewRef.current)return;
    viewRef.current=next;
    if(next)tocScrollYRef.current=0;
    pendingScrollRef.current={view:next,y:next?0:shelfScrollYRef.current};
    setTocError(null);
    setSelectedId(next);
  },[sourceSignal]);
  const changeFilter=useCallback((next:ShelfFilter)=>{
    if(sourceSignal.aborted || sourceSignal!==connectionSignal() || next===filter)return;
    pendingScrollRef.current=null;
    shelfScrollYRef.current=0;
    scrollRef.current?.scrollTo({y:0,animated:false});
    setFilter(next);
  },[filter,sourceSignal]);

  useEffect(() => {
    if (selectedId !== null) setRecoveryOpen(false);
  }, [selectedId]);

  // Date change is local and does not initiate sync. A single midnight wake
  // hides yesterday's confirmed counts and requests today's local snapshot.
  useEffect(() => {
    if (selectedId !== null) return;
    const nextDay = new Date(Date.now());
    nextDay.setHours(24, 0, 0, 0);
    const timer = setTimeout(() => {
      setNow(Date.now());
      setShelfRetry(count => count + 1);
    }, Math.max(1, nextDay.getTime() - Date.now() + 20));
    return () => clearTimeout(timer);
  }, [selectedId, currentShelfDay]);

  // 被搜索 / 阅读页盖住时缓存当前视图，返回后恢复书架筛选或目录位置。
  useEffect(
    () => () => {
      persistRef.current?.({...snapshotRef.current,shelfScrollY:shelfScrollYRef.current,tocScrollY:tocScrollYRef.current});
    },
    [],
  );

  const refreshShelf = useCallback(async (signal: AbortSignal, isCurrent: () => boolean) => {
    shelfReadBusy.current = true;
    setShelfRefreshing(true);
    setLoadError(null);
    setNetworkState(readNovelNetworkState());
    const readAt = Date.now();
    try {
      const [list, syncState] = await Promise.all([
        listNovelProjects(signal),
        readAutoSyncState().catch(() => null),
      ]);
      if (!isCurrent()) return;
      setProjects(list);
      // The companion fields are read together under one verified mirror and
      // database snapshot. A failed field is never equivalent to a real zero/null.
      const entries = await Promise.all(list.map(async (project) => {
        const [positionResult, chaptersResult, companionResult] = await Promise.allSettled([
          getNovelReadingPosition(project.id,signal),
          listNovelChapters(project.id,signal),
          readNovelShelfCompanionForCurrentMirror(project.id, readAt),
        ]);
        return { projectId: project.id, positionResult, chaptersResult, companionResult };
      }));
      if (!isCurrent()) return;
      const today = getLocalDayKey();
      const readDay = getLocalDayKey(readAt);
      const nextProgress: Record<string, ShelfProgress> = {};
      const nextExtras: Record<string, ShelfExtra> = {};
      entries.forEach(({ projectId, positionResult, chaptersResult, companionResult }) => {
        const read = companionResult.status === "fulfilled" ? companionResult.value : null;
        const ready = read?.status === "ready" ? read : null;
        const unavailable = read?.status === "unverified" ? "unverified" : "failed";
        const prior = extraRef.current[projectId];
        // No retained values across a different connection signal or confirmed
        // destination. With a same-signal read error, earlier data is only a cache.
        const previous = prior?.signal === signal && (!ready ||
          (prior.source === ready.source && prior.destination === ready.destination)) ? prior : undefined;
        const chapterMetas = chaptersResult.status === "fulfilled" ? chaptersResult.value : null;
        const chapterField: NovelMirrorField<HandoffChapter[]> = chapterMetas !== null
          ? { status: "ready", value: chapterMetas.map(chapter => ({id: chapter.id, title: chapter.title})) }
          : { status: "failed", message: "章节目录读取失败" };
        // A previous day's count cannot become a cached confirmation for today.
        const previousGoal = previous?.goalDay === today ? previous.goal : undefined;
        const validGoal = readDay === today && ready?.goal.status === "ready" &&
          (!ready.goal.value || ready.goal.value.date === today);
        const goalField = readDay !== today || (ready?.goal.status === "ready" && !validGoal)
          ? { status: "failed" as const, message: "今日日期已变化，请重新读取" }
          : ready?.goal;
        const position = positionResult.status === "fulfilled" ? positionResult.value : null;
        const chapterIndex = position && chapterMetas ? chapterMetas.findIndex(item => item.id === position.chapterId) : -1;
        if (position && chapterIndex >= 0) nextProgress[projectId] = { chapterNo: chapterIndex + 1, percent: position.percent };
        nextExtras[projectId] = {
          signal,
          source: ready?.source ?? previous?.source ?? null,
          destination: ready ? ready.destination : previous?.destination ?? null,
          goalDay: today,
          chapters: readShelfField(chapterField, previous?.chapters, []),
          handoff: readShelfField<HandoffSnapshot | null>(ready?.handoff, previous?.handoff, null, unavailable),
          localProgress: readShelfField(ready?.localProgress, previous?.localProgress, null, unavailable),
          goal: readShelfField(goalField, previousGoal, null, unavailable),
        };
      });
      // Update the decision authority synchronously before a stale card or sheet
      // callback could run. The state is the rendered copy of this same snapshot.
      extraRef.current = nextExtras;
      setExtraByProject(nextExtras);
      setProgressByProject(nextProgress);
      setGoalSheetProjectId(previous => previous && nextExtras[previous]?.goal.value ? previous : null);
      setLastSyncAt(syncState?.lastSuccessAt ?? 0);
      setSyncFailures(syncState?.failures ?? 0);
    } catch (error) {
      if (isCurrent()) {
        setLoadError(describeError(error));
        // A failed project-list refresh cannot verify previous handoff targets.
        const stale: Record<string, ShelfExtra> = {};
        const today = getLocalDayKey();
        for (const [id, prior] of Object.entries(extraRef.current)) {
          if (prior.signal !== signal) continue;
          stale[id] = { ...prior,
            chapters: readShelfField(undefined, prior.chapters, []),
            handoff: readShelfField(undefined, prior.handoff, null),
            localProgress: readShelfField(undefined, prior.localProgress, null),
            goal: readShelfField(undefined, prior.goalDay === today ? prior.goal : undefined, null),
            goalDay: today,
          };
        }
        extraRef.current = stale;
        setExtraByProject(stale);
        setGoalSheetProjectId(previous => previous && stale[previous]?.goal.value ? previous : null);
      }
    } finally {
      if (isCurrent()) {
        shelfReadBusy.current = false;
        setShelfRefreshing(false);
        setNow(Date.now());
        setLoading(false);
      }
    }
  }, []);

  const retryShelf = useCallback(() => {
    if (shelfReadBusy.current) return;
    shelfReadBusy.current = true;
    setShelfRefreshing(true);
    setShelfRetry(count => count + 1);
  }, []);

  const refreshToc = useCallback(async (projectId: string, signal:AbortSignal, silent: boolean, isCurrent: () => boolean) => {
    if (!silent) setTocLoading(true);
    try {
      const [project, volumes, chapters, position, drafts] = await Promise.all([
        getNovel(projectId,signal),
        listNovelVolumes(projectId,signal),
        listNovelChapters(projectId,signal),
        getNovelReadingPosition(projectId,signal),
        getNovelEditDrafts(),
      ]);
      if (!isCurrent()) return;
      setTocError(null);
      if (!project || project.id !== projectId) {
        setToc(null);
        setTocMissing(true);
        return;
      }
      setTocMissing(false);
      // 上次读到的章节已被删 / 不存在时按「从第一章开始」处理，不保留悬空 id。
      const validLastRead =
        position && chapters.some((chapter) => chapter.id === position.chapterId)
          ? position.chapterId
          : null;
      setToc({
        project,
        volumes,
        chapters,
        lastReadId: validLastRead,
        lastReadPercent:
          validLastRead && position && position.chapterId === validLastRead
            ? position.percent
            : null,
        drafts: drafts[projectId] ?? {},
      });
    } catch (error) {
      if (isCurrent()) setTocError(describeError(error));
    } finally {
      if (isCurrent()) setTocLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId !== null) return;
    let cancelled = false;
    const signal = sourceSignal;
    const isCurrent = () => !cancelled && !signal.aborted && signal===connectionSignal();
    const invalidate = () => {
      // Once an authorization changes, stale progress/goal/handoff cannot
      // describe the newly paired computer while the next mirror is loading.
      setProjects([]);
      setProgressByProject({});
      extraRef.current = {};
      setExtraByProject({});
      shelfReadBusy.current = false;
      setShelfRefreshing(false);
      setGoalSheetProjectId(null);
      setLastSyncAt(0);
      setSyncFailures(0);
      setLoading(false);
    };
    signal.addEventListener("abort", invalidate, { once: true });
    void refreshShelf(signal, isCurrent);
    return () => {
      cancelled = true;
      signal.removeEventListener("abort", invalidate);
    };
  }, [refreshShelf, version, selectedId, shelfRetry,sourceSignal]);

  useEffect(() => {
    if (selectedId === null) return;
    let cancelled = false;
    const signal = sourceSignal;
    const isCurrent = () => !cancelled && !signal.aborted && signal===connectionSignal();
    const invalidate = () => {
      setToc(null);
      setTocLoading(false);
      setTocError("阅读来源已变化，等待目录更新");
      setProjects([]);
      // The shelf can be revisited before its new query finishes.
      setProgressByProject({});
      extraRef.current = {};
      setExtraByProject({});
      shelfReadBusy.current = false;
      setShelfRefreshing(false);
      setGoalSheetProjectId(null);
      setLastSyncAt(0);
      setSyncFailures(0);
    };
    signal.addEventListener("abort", invalidate, { once: true });
    setTocMissing(false);
    // version 变化（同步到了新稿子）时静默刷新，不闪加载态、不丢掉正在看的目录。
    void refreshToc(selectedId, signal, toc !== null && toc.project.id === selectedId, isCurrent);
    return () => {
      cancelled = true;
      signal.removeEventListener("abort", invalidate);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随选中项目 / 同步版本刷新，避免 toc 自身更新反复触发
  }, [refreshToc, selectedId, version,tocRetry,sourceSignal]);

  const activeCount = useMemo(
    () => projects.filter((project) => project.status === "active").length,
    [projects],
  );
  const archivedCount = projects.length - activeCount;
  // 明确无网络，或同步仍有失败，都展示离线缓存；网络探测失败时不覆盖同步失败信号。
  const shelfOffline = isNovelShelfOffline(syncFailures, networkState.type);
  const visibleProjects = useMemo(
    () =>
      filter === "all" ? projects : projects.filter((project) => project.status === filter),
    [projects, filter],
  );

  const handleBack = useCallback(() => {
    // 从搜索结果点进来的目录是独立一页：返回直接弹回搜索结果，不落到另一个书架视图。
    if (independentCatalog) {
      onBack?.();
      return;
    }
    if (selectedId !== null) {
      switchView(null);
      setToc(null);
      setTocMissing(false);
      return;
    }
    onBack?.();
  }, [independentCatalog, onBack, selectedId,switchView]);

  const openSearch = useCallback(
    (scopeProjectId?: string) => {
      if(sourceSignal.aborted || sourceSignal!==connectionSignal())return;
      nav.push(
        "novel_search",
        undefined,
        undefined,
        undefined,
        scopeProjectId ? { projectId: scopeProjectId } : undefined,
      );
    },
    [nav,sourceSignal],
  );

  const openChapter = useCallback(
    (projectId: string, chapterId: string) => {
      if(sourceSignal.aborted || sourceSignal!==connectionSignal())return;
      // 目录页点开章节时先把本地「上次读到」标记前移，返回目录立刻能看到新位置。
      setToc((prev) =>
        prev && prev.project.id === projectId
          ? { ...prev, lastReadId: chapterId, lastReadPercent: 0 }
          : prev,
      );
      nav.push("novel_reader", undefined, undefined, undefined, { projectId, chapterId });
    },
    [nav,sourceSignal],
  );

  // 「继续阅读」不传 initialChapterId：阅读页按本机保存的章节 + 章内比例恢复位置。
  const openContinue = useCallback(
    (projectId: string) => {
      if(sourceSignal.aborted || sourceSignal!==connectionSignal())return;
      nav.push("novel_reader", undefined, undefined, undefined, { projectId });
    },
    [nav,sourceSignal],
  );

  // 书架接力卡：先写一次性 pending target，再按 mode 进阅读/编辑页。
  // 章节 id 仍作为路由参数；paragraphIndex/mode 由 Reader/Editor 消费 pending target。
  const launchHandoff = useCallback(
    (target: PendingHandoffTarget, decided: ShelfExtra) => {
      const current = extraRef.current[target.projectId];
      // The choice is only valid against the actual data the card presented.
      if (shelfReadBusy.current || current !== decided || !handoffReady(current) || !current.chapters.value.some(chapter => chapter.id === target.chapterId)) return;
      const location = target.source === "computer" ? current.handoff.value?.handoff.computer : current.localProgress.value;
      if (!location || location.chapterId !== target.chapterId || location.paragraphIndex !== target.paragraphIndex || location.mode !== target.mode) return;
      setPendingHandoffTarget(target, current.signal);
      if (target.mode === "edit") {
        nav.push("novel_editor", undefined, undefined, undefined, {
          projectId: target.projectId,
          chapterId: target.chapterId,
        });
      } else {
        nav.push("novel_reader", undefined, undefined, undefined, {
          projectId: target.projectId,
          chapterId: target.chapterId,
        });
      }
    },
    [nav],
  );

  const renderHeader = (title: string, subtitle: string, right?: ReactNode, shelf = false) => (
    <View style={styles.header}>
      <View style={styles.titleRow}>
        {onBack || selectedId !== null ? <BackButton onPress={handleBack} /> : null}
        <View style={styles.titleBlock}>
          <Text
            accessibilityRole="header"
            style={[
              styles.screenTitle,
              selectedId !== null ? styles.tocTitle : null,
              { color: tokens.text },
            ]}
            numberOfLines={1}
          >
            {title}
          </Text>
          <Text style={[styles.subtitle, { color: tokens.muted }]} numberOfLines={1}>
            {subtitle}
          </Text>
        </View>
        {right ? <View style={[styles.headerRight, shelf ? styles.shelfHeaderRight : null]}>{right}</View> : null}
      </View>
    </View>
  );

  const syncPill = (
    <View
      style={[
        styles.syncPill,
        {
          backgroundColor: tokens.card,
          borderColor: tokens.cardBorder,
          opacity: lastSyncAt > 0 ? 1 : 0.92,
        },
      ]}
      accessibilityLabel={`同步状态：${syncPillText(lastSyncAt, now)}`}
    >
      <View
        style={[
          styles.syncDot,
          { backgroundColor: lastSyncAt > 0 ? tokens.accent : tokens.faint },
        ]}
      />
      <Text style={[styles.syncText, { color: tokens.muted }]}>{syncPillText(lastSyncAt, now)}</Text>
    </View>
  );

  // ── 目录视图 ────────────────────────────────────────────────────────────
  if (selectedId !== null) {
    if (tocLoading && (!toc || toc.project.id !== selectedId)) {
      return (
        <View style={styles.container}>
          {renderHeader("小说", "加载目录…")}
          <ActivityIndicator style={styles.loading} color={tokens.accent} />
        </View>
      );
    }

    if (tocMissing || !toc || toc.project.id !== selectedId) {
      return (
        <View style={styles.container}>
          {renderHeader("小说", "目录", syncPill)}
          <View style={styles.missingWrap}>
            <View style={[styles.orb, { backgroundColor: tokens.accentWash }]}>
              <AppIcon name="archive" size={30} color={tokens.accent} />
            </View>
            <Text style={[styles.emptyTitle, { color: tokens.text }]}>{tocError?"暂时无法读取章节目录":"这本小说已不在书架上"}</Text>
            <Text style={[styles.emptyHint, { color: tokens.muted }]}>
              {tocError??"可能已在电脑端移出小说空间，或同步后已归档。返回书架看看其它作品。"}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tocError?"重新读取章节目录":independentCatalog?"返回上一页":"返回书架"}
              onPress={() => {
                if(tocError){setTocRetry(value=>value+1);return;}
                if (independentCatalog) {
                  onBack?.();
                  return;
                }
                switchView(null);
                setToc(null);
                setTocMissing(false);
              }}
              style={({ pressed }) => [
                styles.primaryButton,
                { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
              ]}
            >
              <Text style={[styles.primaryButtonText, { color: tokens.onAccent }]}>
                {tocError?"重试":independentCatalog?"返回上一页":"返回书架"}
              </Text>
            </Pressable>
          </View>
        </View>
      );
    }

    const { project, volumes, chapters } = toc;
    const lastReadChapter =
      (toc.lastReadId ? chapters.find((chapter) => chapter.id === toc.lastReadId) : null) ?? null;
    const continueChapter = lastReadChapter ?? chapters[0] ?? null;
    const continueDraft = continueChapter ? toc.drafts[continueChapter.id] : undefined;
    const continueTitle = continueDraft?.title ?? continueChapter?.title ?? "";
    const continueNo = continueChapter
      ? chapters.findIndex((chapter) => chapter.id === continueChapter.id) + 1
      : 0;
    const subtitle = `${project.volumeCount} 卷 · ${project.chapterCount} 章 · ${formatNovelWords(
      project.wordCount,
    )} · 只读`;

    return (
      <View style={styles.container}>
        {renderHeader(
          project.name,
          subtitle,
          <View style={styles.headerActions}>
            <HeaderSearchButton label="搜索本书" onPress={() => openSearch(project.id)} />
            {project.status === "active" ? null : (
              <View style={[styles.badge, { backgroundColor: tokens.track }]}>
                <Text style={[styles.badgeText, { color: tokens.muted }]}>已归档</Text>
              </View>
            )}
          </View>,
        )}
        <ScrollView
          key={project.id}
          {...scrollProps(project.id)}
          accessibilityLabel="章节目录"
          contentContainerStyle={[styles.tocContent, { paddingBottom: space.xl + insets.bottom }]}
          showsVerticalScrollIndicator={false}
        >
          {tocError ? <Pressable accessibilityRole="button" accessibilityLabel="重新读取章节目录"
            onPress={()=>setTocRetry(value=>value+1)}>
            <Text style={[styles.errorText,{color:tokens.danger}]}>读取目录失败：{tocError} · 点此重试</Text>
          </Pressable>:null}
          {continueChapter ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`继续阅读 ${formatChapterNo(continueNo)} ${continueTitle}${
                lastReadChapter && toc.lastReadPercent != null
                  ? `，已读 ${formatNovelProgressPercent(toc.lastReadPercent)}`
                  : ""
              }`}
              onPress={() => {
                if (lastReadChapter) openContinue(project.id);
                else openChapter(project.id, continueChapter.id);
              }}
              style={({ pressed }) => [
                styles.continueCard,
                {
                  backgroundColor: tokens.card,
                  borderColor: tokens.cardBorderStrong,
                  opacity: pressed ? 0.86 : 1,
                },
              ]}
            >
              <View style={[styles.continueIcon, { backgroundColor: tokens.accentSoft }]}>
                <AppIcon name="book-open" size={21} color={tokens.accentText} />
              </View>
              <View style={styles.continueText}>
                <Text style={[styles.continueKicker, { color: tokens.muted }]} numberOfLines={1}>
                  {lastReadChapter ? "上次读到" : "从第一章开始"}
                  {lastReadChapter && toc.lastReadPercent != null ? " · " : ""}
                  {lastReadChapter && toc.lastReadPercent != null ? (
                    <Text style={{ color: tokens.accentText, fontWeight: "600" }}>
                      {formatNovelProgressPercent(toc.lastReadPercent)}
                    </Text>
                  ) : null}
                </Text>
                <Text style={[styles.continueTitle, { color: tokens.text }]} numberOfLines={1}>
                  {formatChapterNo(continueNo)} · {continueTitle}
                </Text>
              </View>
              <View style={styles.continueCta}>
                <Text style={[styles.continueCtaText, { color: tokens.accentText }]}>继续阅读</Text>
                <AppIcon name="chevronRight" size={14} color={tokens.accentText} />
              </View>
            </Pressable>
          ) : null}

          {chapters.length === 0 ? (
            <View style={[styles.emptyChapters, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}>
              <Text style={[styles.emptyTitle, { color: tokens.text }]}>这本小说还没有章节</Text>
              <Text style={[styles.emptyHint, { color: tokens.muted }]}>
                在电脑端写好的卷和章节，同步后会出现在这里。
              </Text>
            </View>
          ) : (
            <NovelChapterList
              volumes={volumes}
              chapters={chapters}
              lastReadId={toc.lastReadId}
              drafts={toc.drafts}
              onOpen={(chapterId) => openChapter(project.id, chapterId)}
            />
          )}
          <View style={{ height: space.sm }} />
        </ScrollView>
      </View>
    );
  }

  // 本机草稿与镜像书架数量、筛选、同步状态无关：所有书架状态共用入口。
  const renderShelfHeader = (subtitle: string, right?: ReactNode) => renderHeader("小说", subtitle, (
    <View style={styles.shelfHeaderActions}>
      {right}
      <Pressable accessibilityRole="button" accessibilityLabel="本机草稿"
        onPress={() => { setGoalSheetProjectId(null); setRecoveryOpen(true); }}
        style={({ pressed }) => [styles.recoveryButton, { opacity: pressed ? 0.65 : 1 }]}>
        <AppIcon name="fileDoc" size={18} color={tokens.accentText} />
        <Text style={[styles.recoveryButtonText, { color: tokens.accentText }]}>本机草稿</Text>
      </Pressable>
    </View>
  ), true);

  // ── 书架视图 ────────────────────────────────────────────────────────────
  const renderShelf = () => {
    if (loading) {
      return (
        <View style={[styles.container, { backgroundColor: shelfBackground }]}>
          {renderShelfHeader("只读 · 来自电脑端")}
          <ActivityIndicator style={styles.loading} color={tokens.accent} />
        </View>
      );
    }

    if (projects.length === 0) {
      return (
        <View style={[styles.container, { backgroundColor: shelfBackground }]}>
          {renderShelfHeader(loadError ? "作品读取未确认" : "0 部 · 只读 · 来自电脑端", syncPill)}
          <ScrollView contentContainerStyle={styles.shelfContent}>
                        {loadError ? (
              <Text style={[styles.errorText, { color: tokens.danger }]}>
                读取小说失败：{loadError}
              </Text>
            ) : null}
            <View style={styles.emptyWrap}>
              <View style={[styles.orb, { backgroundColor: tokens.accentWash }]}>
                <AppIcon name="book-text" size={32} color={tokens.accent} />
              </View>
              <Text style={[styles.emptyTitle, styles.emptyTitleCentered, { color: tokens.text }]}>
                还没有收到小说
              </Text>
              <Text style={[styles.emptyHint, styles.emptyHintCentered, { color: tokens.muted }]}>
                在电脑端打开「允许手机连接」并完成一次同步，小说会出现在这里。手机端只读，不会改动原稿。
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="去同步中心"
                onPress={() => nav.push("sync")}
                style={({ pressed }) => [
                  styles.primaryButton,
                  { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Text style={[styles.primaryButtonText, { color: tokens.onAccent }]}>去同步中心</Text>
              </Pressable>
              <Text style={[styles.emptyFoot, { color: tokens.faint }]}>
                配对完成后，任务、笔记、小说会一起同步过来
              </Text>
            </View>
          </ScrollView>
        </View>
      );
    }

    const counts: Record<ShelfFilter, number> = {
      all: projects.length,
      active: activeCount,
      archived: archivedCount,
    };
    const currentSignal = connectionSignal();
    const goalExtra = goalSheetProjectId ? extraByProject[goalSheetProjectId] : null;
    const visibleGoalExtra = goalExtra && goalExtra.signal === currentSignal && !currentSignal.aborted &&
      goalExtra.goalDay === currentShelfDay ? goalExtra : null;
    const renderRetry = () => (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="重新读取写作进度与接力"
        disabled={shelfRefreshing}
        onPress={retryShelf}
        style={({ pressed }) => [styles.ghostButton, { borderColor: tokens.cardBorder, backgroundColor: tokens.card, opacity: shelfRefreshing || pressed ? 0.65 : 1 }]}
      >
        <Text style={[styles.ghostButtonText, { color: tokens.accentText }]}>{shelfRefreshing ? "正在重新读取…" : "重新读取写作进度与接力"}</Text>
      </Pressable>
    );

    return (
      <View style={[styles.container, { backgroundColor: shelfBackground }]}>
        {renderShelfHeader(
          `${projects.length} 部 · 只读 · 来自电脑端`,
          <>
            <HeaderSearchButton label="搜索小说" onPress={() => openSearch()} />
            {syncPill}
          </>,
        )}
        <ScrollView
          key="shelf"
          {...scrollProps(null)}
          accessibilityLabel="小说书架"
          contentContainerStyle={[styles.shelfContent, { paddingBottom: space.xl + insets.bottom }]}
          showsVerticalScrollIndicator={false}
        >
          {loadError ? (
            <View>
              <Text style={[styles.errorText, { color: tokens.danger }]}>读取小说失败：{loadError}</Text>
              {renderRetry()}
            </View>
          ) : null}

          <View style={styles.chips} accessibilityRole="tablist" accessibilityLabel="小说筛选">
            {FILTERS.map((item) => (
              <Chip
                key={item.key}
                label={`${item.label} ${counts[item.key]}`}
                active={filter === item.key}
                accessibilityLabel={`筛选 ${item.label}，共 ${counts[item.key]} 部`}
                onPress={() => changeFilter(item.key)}
              />
            ))}
          </View>

          {visibleProjects.length === 0 ? (
            <View style={styles.emptyWrap}>
              <View style={[styles.orb, { backgroundColor: tokens.accentWash }]}>
                <AppIcon name="archive" size={30} color={tokens.accent} />
              </View>
              <Text style={[styles.emptyTitle, styles.emptyTitleCentered, { color: tokens.text }]}>
                这个分类下没有作品
              </Text>
              <Text style={[styles.emptyHint, styles.emptyHintCentered, { color: tokens.muted }]}>
                {filter === "active"
                  ? "已归档的小说保留在「全部」里，切回去看看。"
                  : "进行中的小说都在「全部」里，切回去看看。"}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="切回全部小说"
                onPress={() => changeFilter("all")}
                style={({ pressed }) => [
                  styles.ghostButton,
                  { borderColor: tokens.cardBorder, backgroundColor: tokens.card, opacity: pressed ? 0.8 : 1 },
                ]}
              >
                <Text style={[styles.ghostButtonText, { color: tokens.accentText }]}>切回「全部」</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.bookList}>
              {visibleProjects.map((project) => {
                const tone = coverTone(tokens, project.id);
                const isActive = project.status === "active";
                const progress = progressByProject[project.id] ?? null;
                const observed = extraByProject[project.id];
                const extra = observed?.signal === currentSignal && !currentSignal.aborted ? observed : null;
                const goal = extra?.goalDay === currentShelfDay ? extra.goal.value : null;
                const problems = extra ? shelfReadProblems(extra, currentShelfDay) : [];
                return (
                  <View key={project.id} style={styles.shelfProjectBlock}>
                    {problems.length > 0 && extra ? (
                      <View accessibilityRole="alert">
                        {problems.map(problem => <Text key={problem} style={[styles.errorText, { color: tokens.warn }]}>{problem}</Text>)}
                        {renderRetry()}
                      </View>
                    ) : null}
                    {goal && extra ? (
                      <NovelDailyGoalRow
                        goal={goal}
                        stale={extra.goal.status !== "ready"}
                        onPress={() => {
                          const current = extraRef.current[project.id];
                          if (current === extra && !current.signal.aborted && current.signal === connectionSignal() &&
                              current.goalDay === getLocalDayKey() && current.goal.value) setGoalSheetProjectId(project.id);
                          else retryShelf();
                        }}
                      />
                    ) : null}
                    {extra ? (
                      <NovelContinueCard
                        projectId={project.id}
                        handoff={shelfHandoff(extra)}
                        syncedAt={extra.handoff.value?.generatedAt}
                        localProgress={extra.localProgress.value}
                        chapterDirectoryVerified={extra.chapters.status === "ready"}
                        handoffBlocked={!handoffReady(extra)}
                        handoffChecking={shelfRefreshing}
                        offline={shelfOffline}
                        onContinueComputer={target => launchHandoff(target, extra)}
                        onStayLocal={target => launchHandoff(target, extra)}
                      />
                    ) : null}
                    <Pressable
                      accessibilityRole="button"
                    accessibilityLabel={`打开《${project.name}》目录，${project.volumeCount} 卷 ${
                      project.chapterCount
                    } 章${progress ? `，已读到${formatChapterNo(progress.chapterNo)}，${formatNovelProgressPercent(progress.percent)}` : ""}`}
                    accessibilityHint="进入只读卷章目录"
                    onPress={() => {
                      setToc(null);
                      setTocMissing(false);
                      switchView(project.id);
                    }}
                    style={({ pressed }) => [
                      styles.bookCard,
                      {
                        backgroundColor: shelfCard,
                        borderColor: shelfBorder,
                        opacity: pressed ? 0.88 : 1,
                      },
                    ]}
                  >
                    <View style={[styles.cover, { backgroundColor: tone.bg, borderColor: tokens.tileBorder }]}>
                      <Text style={[styles.coverChar, { color: tone.fg }]}>
                        {novelCoverChar(project.name)}
                      </Text>
                    </View>

                    <View style={styles.bookMain}>
                      <View style={styles.bookTitleRow}>
                        <Text style={[styles.bookTitle, { color: tokens.text }]} numberOfLines={1}>
                          {project.name}
                        </Text>
                        <View
                          style={[
                            styles.badge,
                            { backgroundColor: isActive ? tokens.accentSoft : tokens.track },
                          ]}
                        >
                          <Text
                            style={[
                              styles.badgeText,
                              { color: isActive ? tokens.accentText : tokens.muted },
                            ]}
                          >
                            {novelStatusLabel(project.status)}
                          </Text>
                        </View>
                      </View>

                      <Text style={[styles.bookMeta, { color: tokens.muted }]} numberOfLines={1}>
                        {project.volumeCount} 卷 · {project.chapterCount} 章 ·{" "}
                        {formatNovelWords(project.wordCount)}
                      </Text>

                      {progress ? (
                        <View style={styles.bookProgress}>
                          <View style={[styles.bookProgressTrack, { backgroundColor: tokens.track }]}>
                            <View
                              style={[
                                styles.bookProgressFill,
                                {
                                  width: `${Math.round(progress.percent * 100)}%`,
                                  backgroundColor: tokens.accentFill,
                                },
                              ]}
                            />
                          </View>
                          <Text
                            style={[styles.bookProgressText, { color: tokens.muted }]}
                            numberOfLines={1}
                          >
                            读到 {formatChapterNo(progress.chapterNo)} ·{" "}
                            {formatNovelProgressPercent(progress.percent)}
                          </Text>
                        </View>
                      ) : null}

                      <Text style={[styles.bookLast, { color: tokens.muted }]} numberOfLines={1}>
                        最近更新：
                        <Text style={{ color: tokens.textSoft, fontWeight: "500" }}>
                          {project.lastChapterId
                            ? `${formatChapterNo(project.lastChapterNo)} · ${project.lastChapterTitle}`
                            : "暂无章节"}
                        </Text>
                      </Text>

                      <View style={styles.bookFoot}>
                        <AppIcon name="clock" size={12} color={tokens.faint} />
                        <Text style={[styles.bookFootText, { color: tokens.faint }]} numberOfLines={1}>
                          {formatNovelUpdatedAt(project.updatedAt, now)} 更新
                        </Text>
                      </View>

                      {project.note.trim().length > 0 ? (
                        <View style={[styles.bookNote, { backgroundColor: tokens.accentWash }]}>
                          <Text style={[styles.bookNoteLabel, { color: tokens.accentText }]}>备注</Text>
                          <Text style={[styles.bookNoteText, { color: tokens.textSoft }]} numberOfLines={1}>
                            {project.note.trim()}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    <AppIcon name="chevronRight" size={18} color={tokens.faint} />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
        <NovelDailyGoalSheet
          visible={!recoveryOpen && goalSheetProjectId !== null && !!visibleGoalExtra?.goal.value}
          onClose={() => setGoalSheetProjectId(null)}
          goal={visibleGoalExtra?.goal.value ?? null}
          stale={visibleGoalExtra?.goal.status !== "ready"}
        />
      </View>
    );
  };

  return (
    <>
      {renderShelf()}
      <NovelLocalDraftRecoverySheet visible={recoveryOpen} onClose={() => setRecoveryOpen(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  loading: { marginTop: space.xl },
  header: {
    paddingTop: space.sm,
    paddingHorizontal: space.lg,
    paddingBottom: space.xs,
  },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: space.sm },
  titleBlock: { flex: 1, minWidth: 0, gap: 1 },
  headerRight: { paddingTop: 2 },
  shelfHeaderRight: { maxWidth: "66%", flexShrink: 0 },
  shelfHeaderActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 4 },
  recoveryButton: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44, paddingHorizontal: 4 },
  recoveryButtonText: { fontSize: font.meta, fontWeight: "600" },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 4 },
  headerSearchButton: {
    width: 40,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  screenTitle: {
    fontSize: font.page,
    fontWeight: "800",
    letterSpacing: -0.5,
    lineHeight: font.page + 7,
  },
  tocTitle: { fontSize: 22 },
  subtitle: { fontSize: font.meta },
  syncPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.chip,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  syncDot: { width: 6, height: 6, borderRadius: 3 },
  syncText: { fontSize: 11.5, fontWeight: "600" },
  shelfContent: {
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
  },
  tocContent: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
  },
  tip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: radius.control,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  tipText: { flex: 1, fontSize: 12.5, lineHeight: 19, fontWeight: "500" },
  errorText: { fontSize: font.meta, marginTop: space.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginTop: space.md },
  bookList: { marginTop: space.md, gap: space.md },
  shelfProjectBlock: { marginTop: space.md, gap: 10 },
  bookCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.md,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
  },
  cover: {
    width: 58,
    height: 78,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  coverChar: { fontSize: 27, fontWeight: "800", fontFamily: "serif" },
  bookMain: { flex: 1, minWidth: 0, gap: 3 },
  bookTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  bookTitle: { flexShrink: 1, fontSize: font.section, fontWeight: "700", letterSpacing: -0.1 },
  badge: { borderRadius: radius.chip, paddingHorizontal: 7, paddingVertical: 2 },
  badgeText: { fontSize: 11, fontWeight: "600" },
  bookMeta: { fontSize: 12.5 },
  bookProgress: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 1,
    marginBottom: 1,
  },
  bookProgressTrack: {
    flex: 1,
    minWidth: 22,
    height: 3,
    borderRadius: 999,
    overflow: "hidden",
  },
  bookProgressFill: { height: 3 },
  bookProgressText: {
    flexShrink: 0,
    fontSize: 11,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  bookLast: { fontSize: 12.5 },
  bookFoot: { flexDirection: "row", alignItems: "center", gap: 4 },
  bookFootText: { fontSize: 12 },
  bookNote: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 2,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 7,
  },
  bookNoteLabel: { fontSize: 10.5, fontWeight: "700" },
  bookNoteText: { flex: 1, fontSize: font.label },
  continueCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  continueIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  continueText: { flex: 1, minWidth: 0, gap: 1 },
  continueKicker: { fontSize: 11.5 },
  continueTitle: { fontSize: font.reading, fontWeight: "700" },
  continueCta: { flexDirection: "row", alignItems: "center", gap: 1 },
  continueCtaText: { fontSize: 12.5, fontWeight: "600" },
  emptyChapters: {
    marginTop: space.lg,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.section,
    alignItems: "center",
    gap: 6,
  },
  emptyWrap: {
    alignItems: "center",
    paddingTop: 44,
    paddingHorizontal: space.sm,
    gap: 8,
  },
  missingWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.xl,
    gap: 8,
    paddingBottom: 60,
  },
  orb: {
    width: 84,
    height: 84,
    borderRadius: 42,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  emptyTitle: { fontSize: font.section, fontWeight: "700" },
  emptyTitleCentered: { textAlign: "center" },
  emptyHint: { fontSize: 13.5, lineHeight: 23, maxWidth: 290 },
  emptyHintCentered: { textAlign: "center" },
  primaryButton: {
    marginTop: space.sm,
    minHeight: 46,
    borderRadius: radius.control,
    paddingHorizontal: space.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryButtonText: { fontSize: font.body, fontWeight: "600" },
  ghostButton: {
    marginTop: space.sm,
    minHeight: 42,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  ghostButtonText: { fontSize: font.body, fontWeight: "600" },
  emptyFoot: { fontSize: 12, marginTop: 2, textAlign: "center" },
});