// 小说空间（只读）：书架 + 内嵌卷章目录。
// 稿子来自桌面端同步（novel_project / novel_volume / novel_chapter），本页没有任何
// 新建 / 编辑 / 删除 / 排序入口，只能看。书架卡片上的备注一行截断，空备注不占位。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { BackButton } from "../components/BackButton";
import { Chip } from "../components/Chip";
import { NovelChapterList } from "../components/NovelChapterList";
import { AppIcon } from "../components/icons/AppIcon";
import { readAutoSyncState } from "../db/autoSyncState";
import {
  getNovel,
  getNovelCompanionSnapshot,
  getNovelEditDrafts,
  getNovelReadingPosition,
  listNovelChapters,
  listNovelProjects,
  listNovelVolumes,
  type NovelChapterMeta,
  type NovelProject,
  type NovelVolumeMeta,
} from "../db/novels";
import { getLocalNovelProgress, type LocalNovelProgress } from "../db/novelProgress";
import { getNovelDailyGoalView, type NovelDailyGoalView } from "../db/novelDailyGoal";
import {
  isNovelShelfOffline,
  readNovelNetworkState,
  type NovelNetworkState,
} from "../lib/novelOffline";
import {
  parseCompanionHandoff,
  type CompanionHandoff,
  type HandoffChapter,
} from "../lib/novelHandoff";
import {
  setPendingHandoffTarget,
  type PendingHandoffTarget,
} from "../lib/novelHandoffLaunch";
import { NovelContinueCard } from "./NovelContinueCard";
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

interface ShelfExtra {
  chapters: HandoffChapter[];
  handoff: CompanionHandoff | null;
  snapshotGeneratedAt: number | null;
  localProgress: LocalNovelProgress | null;
  goal: NovelDailyGoalView | null;
}

interface ShelfProjectData {
  progress: ShelfProgress | null;
  extra: ShelfExtra;
}

function fulfilledValue<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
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

export function NovelsScreen({
  version = 0,
  nav,
  onBack,
  initialProjectId,
  restoredState = null,
  onPersistState,
}: {
  version?: number;
  nav: Nav;
  onBack?: () => void;
  /** 从搜索结果点「作品 / 卷名」打开时直接进这本的目录；返回直接弹回搜索 */
  initialProjectId?: string;
  restoredState?: NovelsScreenSnapshot | null;
  onPersistState?: (snapshot: NovelsScreenSnapshot) => void;
}) {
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
  const [goalSheetProjectId, setGoalSheetProjectId] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState(0);
  const [syncFailures, setSyncFailures] = useState(0);
  const [networkState, setNetworkState] = useState<NovelNetworkState>(() =>
    readNovelNetworkState(),
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ShelfFilter>(restoredState?.filter ?? "all");
  const [now, setNow] = useState(() => Date.now());

  // 目录（内嵌视图）状态：null = 正在书架；非 null = 正在看这本书的目录
  const [selectedId, setSelectedId] = useState<string | null>(
    restoredState?.selectedId ?? initialProjectId ?? null,
  );
  const [toc, setToc] = useState<TocState | null>(null);
  const [tocLoading, setTocLoading] = useState(
    Boolean(restoredState?.selectedId ?? initialProjectId),
  );
  const [tocMissing, setTocMissing] = useState(false);
  const snapshotRef = useRef<NovelsScreenSnapshot>({ selectedId, filter });
  snapshotRef.current = { selectedId, filter };

  // 被搜索 / 阅读页盖住时缓存当前视图，返回后恢复书架筛选或目录位置。
  useEffect(
    () => () => {
      persistRef.current?.(snapshotRef.current);
    },
    [],
  );

  const refreshShelf = useCallback(async () => {
    setLoadError(null);
    // 原生网络模块只读当前能力；缺失/异常时 helper 已降级为 unknown，不阻断书架。
    setNetworkState(readNovelNetworkState());
    try {
      const [list, syncState] = await Promise.all([
        listNovelProjects(),
        readAutoSyncState().catch(() => null),
      ]);
      setProjects(list);
      // 本机阅读进度：按书读取保存的章节 + 章内比例，校验章节仍存在后映射成「第 N 章」。
      // 接力位置、每日目标和本地字数即使旧阅读位置缺失也继续加载，避免书架顶部卡片被连带隐藏。
      const entries = await Promise.all(
        list.map(async (project): Promise<ShelfProjectData | null> => {
          const [positionResult, chaptersResult, snapshotResult, localResult, goalResult] =
            await Promise.allSettled([
              getNovelReadingPosition(project.id),
              listNovelChapters(project.id),
              getNovelCompanionSnapshot(project.id),
              getLocalNovelProgress(project.id),
              getNovelDailyGoalView(project.id),
            ]);

          const position = fulfilledValue(positionResult);
          const chapterMetas = fulfilledValue(chaptersResult) ?? [];
          const snapshot = fulfilledValue(snapshotResult);
          const localProgress = fulfilledValue(localResult);
          const goal = fulfilledValue(goalResult);

          let progress: ShelfProgress | null = null;
          if (position) {
            const chapterIndex = chapterMetas.findIndex(
              (item) => item.id === position.chapterId,
            );
            if (chapterIndex >= 0) {
              progress = { chapterNo: chapterIndex + 1, percent: position.percent };
            }
          }

          const snapshotHandoff = snapshot
            ? parseCompanionHandoff(snapshot.payload)
            : { computer: null, phone: null, chapters: [] };
          // 当前章节表是删除状态的权威来源；快照里残留的已删章节不能让接力卡误判为可跳转。
          const chapters: HandoffChapter[] = chapterMetas.map((chapter) => ({
            id: chapter.id,
            title: chapter.title,
          }));
          const handoff: CompanionHandoff = {
            ...snapshotHandoff,
            chapters: chapters.length > 0 ? chapters : snapshotHandoff.chapters,
          };

          return {
            progress,
            extra: {
              chapters,
              handoff,
              snapshotGeneratedAt: snapshot?.generatedAt ?? null,
              localProgress,
              goal,
            },
          };
        }),
      );
      const nextProgress: Record<string, ShelfProgress> = {};
      const nextExtras: Record<string, ShelfExtra> = {};
      entries.forEach((entry, index) => {
        if (!entry) return;
        const projectId = list[index]?.id;
        if (!projectId) return;
        if (entry.progress) nextProgress[projectId] = entry.progress;
        nextExtras[projectId] = entry.extra;
      });
      setProgressByProject(nextProgress);
      setExtraByProject(nextExtras);
      setGoalSheetProjectId(null);
      setLastSyncAt(syncState?.lastSuccessAt ?? 0);
      setSyncFailures(syncState?.failures ?? 0);
    } catch (error) {
      setLoadError(describeError(error));
    } finally {
      setNow(Date.now());
      setLoading(false);
    }
  }, []);

  const refreshToc = useCallback(async (projectId: string, silent: boolean) => {
    if (!silent) setTocLoading(true);
    try {
      const [project, volumes, chapters, position, drafts] = await Promise.all([
        getNovel(projectId),
        listNovelVolumes(projectId),
        listNovelChapters(projectId),
        getNovelReadingPosition(projectId),
        getNovelEditDrafts(),
      ]);
      if (!project) {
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
      setLoadError(describeError(error));
    } finally {
      setTocLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId === null) void refreshShelf();
  }, [refreshShelf, version, selectedId]);

  useEffect(() => {
    if (selectedId === null) return;
    setTocMissing(false);
    // version 变化（同步到了新稿子）时静默刷新，不闪加载态、不丢掉正在看的目录。
    void refreshToc(selectedId, toc !== null && toc.project.id === selectedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随选中项目 / 同步版本刷新，避免 toc 自身更新反复触发
  }, [refreshToc, selectedId, version]);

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
    if (initialProjectId) {
      onBack?.();
      return;
    }
    if (selectedId !== null) {
      setSelectedId(null);
      setToc(null);
      setTocMissing(false);
      return;
    }
    onBack?.();
  }, [initialProjectId, onBack, selectedId]);

  const openSearch = useCallback(
    (scopeProjectId?: string) => {
      nav.push(
        "novel_search",
        undefined,
        undefined,
        undefined,
        scopeProjectId ? { projectId: scopeProjectId } : undefined,
      );
    },
    [nav],
  );

  const openChapter = useCallback(
    (projectId: string, chapterId: string) => {
      // 目录页点开章节时先把本地「上次读到」标记前移，返回目录立刻能看到新位置。
      setToc((prev) =>
        prev && prev.project.id === projectId
          ? { ...prev, lastReadId: chapterId, lastReadPercent: 0 }
          : prev,
      );
      nav.push("novel_reader", undefined, undefined, undefined, { projectId, chapterId });
    },
    [nav],
  );

  // 「继续阅读」不传 initialChapterId：阅读页按本机保存的章节 + 章内比例恢复位置。
  const openContinue = useCallback(
    (projectId: string) => {
      nav.push("novel_reader", undefined, undefined, undefined, { projectId });
    },
    [nav],
  );

  // 书架接力卡：先写一次性 pending target，再按 mode 进阅读/编辑页。
  // 章节 id 仍作为路由参数；paragraphIndex/mode 由 Reader/Editor 消费 pending target。
  const launchHandoff = useCallback(
    (target: PendingHandoffTarget) => {
      setPendingHandoffTarget(target);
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

  const renderHeader = (title: string, subtitle: string, right?: ReactNode) => (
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
        {right ? <View style={styles.headerRight}>{right}</View> : null}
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

  const readOnlyTip = (
    <View style={[styles.tip, { backgroundColor: tokens.accentSoft }]}>
      <AppIcon name="info" size={15} color={tokens.accentText} />
      <Text style={[styles.tipText, { color: tokens.accentText }]}>
        只读看稿 · 电脑端同步过来的稿件，手机上只看不改
      </Text>
    </View>
  );

  // ── 目录视图 ────────────────────────────────────────────────────────────
  if (selectedId !== null) {
    if (tocLoading && !toc) {
      return (
        <View style={styles.container}>
          {renderHeader("小说", "加载目录…")}
          <ActivityIndicator style={styles.loading} color={tokens.accent} />
        </View>
      );
    }

    if (tocMissing || !toc) {
      return (
        <View style={styles.container}>
          {renderHeader("小说", "目录", syncPill)}
          <View style={styles.missingWrap}>
            <View style={[styles.orb, { backgroundColor: tokens.accentWash }]}>
              <AppIcon name="archive" size={30} color={tokens.accent} />
            </View>
            <Text style={[styles.emptyTitle, { color: tokens.text }]}>这本小说已不在书架上</Text>
            <Text style={[styles.emptyHint, { color: tokens.muted }]}>
              可能已在电脑端移出小说空间，或同步后已归档。返回书架看看其它作品。
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (initialProjectId) {
                  onBack?.();
                  return;
                }
                setSelectedId(null);
                setToc(null);
                setTocMissing(false);
              }}
              style={({ pressed }) => [
                styles.primaryButton,
                { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
              ]}
            >
              <Text style={[styles.primaryButtonText, { color: tokens.onAccent }]}>
                {initialProjectId ? "返回上一页" : "返回书架"}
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
    const continueTitle = continueDraft?.title ?? continueChapter.title;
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
          contentContainerStyle={[styles.tocContent, { paddingBottom: space.xl + insets.bottom }]}
          showsVerticalScrollIndicator={false}
        >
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

  // ── 书架视图 ────────────────────────────────────────────────────────────
  const renderShelf = () => {
    if (loading) {
      return (
        <View style={[styles.container, { backgroundColor: shelfBackground }]}>
          {renderHeader("小说", "只读 · 来自电脑端")}
          <ActivityIndicator style={styles.loading} color={tokens.accent} />
        </View>
      );
    }

    if (projects.length === 0) {
      return (
        <View style={[styles.container, { backgroundColor: shelfBackground }]}>
          {renderHeader("小说", "0 部 · 只读 · 来自电脑端", syncPill)}
          <ScrollView contentContainerStyle={styles.shelfContent}>
            {readOnlyTip}
            {loadError ? (
              <Text style={[styles.errorText, { color: tokens.danger }]}>
                读取小说失败：{loadError}
              </Text>
            ) : null}
            <View style={styles.emptyWrap}>
              <View style={[styles.orb, { backgroundColor: tokens.accentWash }]}>
                <AppIcon name="book-open" size={32} color={tokens.accent} />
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
    const goalExtra = goalSheetProjectId
      ? extraByProject[goalSheetProjectId] ?? null
      : null;

    return (
      <View style={[styles.container, { backgroundColor: shelfBackground }]}>
        {renderHeader(
          "小说",
          `${projects.length} 部 · 只读 · 来自电脑端`,
          <View style={styles.headerActions}>
            <HeaderSearchButton label="搜索小说" onPress={() => openSearch()} />
            {syncPill}
          </View>,
        )}
        <ScrollView
          contentContainerStyle={[styles.shelfContent, { paddingBottom: space.xl + insets.bottom }]}
          showsVerticalScrollIndicator={false}
        >
          {readOnlyTip}
          {loadError ? (
            <Text style={[styles.errorText, { color: tokens.danger }]}>
              读取小说失败：{loadError}
            </Text>
          ) : null}

          <View style={styles.chips} accessibilityRole="tablist" accessibilityLabel="小说筛选">
            {FILTERS.map((item) => (
              <Chip
                key={item.key}
                label={`${item.label} ${counts[item.key]}`}
                active={filter === item.key}
                accessibilityLabel={`筛选 ${item.label}，共 ${counts[item.key]} 部`}
                onPress={() => setFilter(item.key)}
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
                onPress={() => setFilter("all")}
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
                const extra = extraByProject[project.id] ?? null;
                return (
                  <View key={project.id} style={styles.shelfProjectBlock}>
                    {extra?.goal ? (
                      <NovelDailyGoalRow
                        goal={extra.goal}
                        onPress={() => setGoalSheetProjectId(project.id)}
                      />
                    ) : null}
                    {extra ? (
                      <NovelContinueCard
                        projectId={project.id}
                        handoff={extra.handoff}
                        syncedAt={extra.snapshotGeneratedAt}
                        localProgress={extra.localProgress}
                        offline={shelfOffline}
                        onContinueComputer={launchHandoff}
                        onStayLocal={launchHandoff}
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
                      setSelectedId(project.id);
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
          visible={goalSheetProjectId !== null}
          onClose={() => setGoalSheetProjectId(null)}
          goal={goalExtra?.goal ?? null}
        />
      </View>
    );
  };

  return renderShelf();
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