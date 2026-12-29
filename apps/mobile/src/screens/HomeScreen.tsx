// 首页 / 工作台（A 组重构）：品牌区 → 欢迎区 → 今日概览 → 当前进度 → 待处理任务 →
// 快捷入口 → 最近动态。
//
// 数据边界：所有数字来自本机 tasks / notes / captures / capture_assets 表；
// 移动端没有项目、看板、Agent、进度百分比字段，因此不显示「进行中项目」、
// 不推算任务进度，完成率只表达「已完成 / 全部任务」的真实比例。
//
// 2026-11-17 整改：
// - 四个数据源分别加载、分别失败：一个源读失败不再把整页打成错误态；
// - 读失败/未读到的源不显示 0，避免把「未知」说成「没有」；
// - 完成率口径统一为「全部任务」，文案不再写成「今日任务完成度」。
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";

import { BrandMark } from "../components/BrandMark";
import { EmptyState } from "../components/EmptyState";
import { GlassCard } from "../components/GlassCard";
import { HeaderIconButton } from "../components/HeaderIconButton";
import { IconTile } from "../components/IconTile";
import { AppIcon, type IconName } from "../components/icons/AppIcon";
import { MetricTile } from "../components/MetricTile";
import { PressableScale } from "../components/PressableScale";
import { ProgressBar } from "../components/ProgressBar";
import { SearchField } from "../components/SearchField";
import { SectionHeader } from "../components/SectionHeader";
import { useToast } from "../feedback/ToastProvider";
import { WorkbenchEntryRail } from "../components/entry/WorkbenchEntryRail";
import { listAssets } from "../db/captureAssets";
import { listCaptures } from "../db/captures";
import { listNotes } from "../db/notes";
import { listTasks } from "../db/tasks";
import { decodeRecentTitle } from "../lib/recentTitle";
import { searchHomeContent } from "../lib/homeSearch";
import {
  completionOf,
  countTasks,
  formatDue,
  formatRelative,
  sortTasks,
} from "../domain/taskQuery";
import type { Capture, Note, Task } from "../domain/types";
import { homeGreeting } from "../domain/workspace";
import {
  commitEntryMove,
  commitEntryOrder,
  commitEntryVisibility,
  resetEntryLayout,
  useEntryLayout,
} from "../lib/entryLayoutStore";
import {
  entriesForIds,
  entryTargetOf,
  type EntryId,
  type MobileEntry,
} from "../lib/entryRegistry";
import { describeError } from "../lib/errors";
import type { AppNav } from "../lib/nav";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

/** 卡片内只显示一字优先级标签，完整语义由任务页承担 */
const PRIORITY_SHORT: Record<number, string> = { 1: "低", 2: "中", 3: "高" };

/** 首页四个独立数据源：任何一个失败都只影响它自己那部分展示 */
type HomeSource = "tasks" | "notes" | "captures" | "assets";

const HOME_SOURCES: HomeSource[] = ["tasks", "notes", "captures", "assets"];

/** 局部失败卡片：说明哪个数据没读到、原因，并给出只重试该数据的入口 */
function SourceErrorCard({
  label,
  message,
  retrying,
  onRetry,
}: {
  label: string;
  message: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { tokens } = useTheme();
  return (
    <GlassCard style={styles.sourceErrorCard}>
      <View style={styles.sourceErrorHead}>
        <AppIcon name="warning" color={tokens.warn} size={18} />
        <Text style={[styles.sourceErrorTitle, { color: tokens.text }]}>
          {label}读取失败
        </Text>
      </View>
      <Text style={[styles.sourceErrorHint, { color: tokens.muted }]}>{message}</Text>
      <PressableScale
        onPress={onRetry}
        accessibilityLabel={`重试读取${label}`}
        disabled={retrying}
        style={styles.retryPress}
        contentStyle={[styles.retry, { backgroundColor: tokens.accentFill }]}
      >
        {retrying ? (
          <ActivityIndicator size="small" color={tokens.onAccent} />
        ) : (
          <Text style={[styles.retryText, { color: tokens.onAccent }]}>重试</Text>
        )}
      </PressableScale>
    </GlassCard>
  );
}

type ActivityKind = "task" | "note" | "capture";

interface ActivityEntry {
  id: string;
  kind: ActivityKind;
  title: string;
  snippet: string;
  at: number;
}

const ACTIVITY_ICON: Record<ActivityKind, IconName> = {
  task: "tasks",
  note: "note",
  capture: "inbox",
};

function activityKindLabel(kind: ActivityKind): string {
  return kind === "task" ? "任务" : kind === "note" ? "笔记" : "速记";
}

/** 最近动态与首页搜索结果共用的列表行：图标 + 标题 + 摘要 + 相对时间 */
function ActivityRows({
  entries,
  now,
  onOpen,
}: {
  entries: ActivityEntry[];
  now: number;
  onOpen: (entry: ActivityEntry) => void;
}) {
  const { tokens } = useTheme();
  return (
    <>
      {entries.map((entry, index) => (
        <View key={`${entry.kind}-${entry.id}`}>
          {index > 0 ? (
            <View style={[styles.divider, { backgroundColor: tokens.separator }]} />
          ) : null}
          <PressableScale
            onPress={() => onOpen(entry)}
            accessibilityLabel={`${activityKindLabel(entry.kind)}：${entry.title}`}
            style={styles.activityPress}
            contentStyle={styles.activityRow}
          >
            <IconTile name={ACTIVITY_ICON[entry.kind]} size={36} />
            <View style={styles.activityBody}>
              <Text numberOfLines={1} style={[styles.activityTitle, { color: tokens.text }]}>
                {entry.title}
              </Text>
              {entry.snippet ? (
                <Text numberOfLines={1} style={[styles.activitySnippet, { color: tokens.muted }]}>
                  {entry.snippet}
                </Text>
              ) : null}
            </View>
            <Text style={[styles.activityTime, { color: tokens.muted }]}>
              {formatRelative(entry.at, now)}
            </Text>
          </PressableScale>
        </View>
      ))}
    </>
  );
}

export function HomeScreen({
  version,
  nav,
}: {
  version: number;
  nav: AppNav;
  /** 收集箱徽标计数：主归属在工作区，首页不再铺收集箱磁贴；保留入参契约不破坏 Shell 接线 */
  inboxCount?: number;
}) {
  const { tokens } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  // ≤340dp（320dp 窄屏）概览磁贴改两行两列；只改布局比例，不整体缩小字号
  const statsTwoCol = width < 480;
  // 概览磁贴：两列且字号正常时数字放在图标右侧；大字号或四列窄格回退为图标在上，避免数字被截断
  const statLayout = statsTwoCol && fontScale <= 1.15 ? "row" : "stack";

  const [tasks, setTasks] = useState<Task[]>([]);
  /**
   * null = 这个数据源还没成功读到过。
   * 不能先塞空数组：那样「读取失败」和「确实没有笔记/速记」在界面上完全一样，
   * 用户会把未知当成 0。
   */
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [captures, setCaptures] = useState<Capture[] | null>(null);
  const [stashCount, setStashCount] = useState<number | null>(null);
  /** 每个数据源各自的失败原因；成功一次就清掉自己那一项 */
  const [sourceErrors, setSourceErrors] = useState<Partial<Record<HomeSource, string>>>({});
  const [retrying, setRetrying] = useState<Partial<Record<HomeSource, boolean>>>({});
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  /** 防止较慢的旧请求覆盖较新的 version 刷新结果；卸载后不再写状态 */
  const requestSeq = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestSeq.current += 1;
    };
  }, []);

  /**
   * 按数据源分别加载：每个源自己 try/catch，任何一个失败都不会中断其他源。
   * 旧实现是一个 Promise.all + 单一 error 状态——素材表读失败会把整个首页打成错误页。
   */
  const refresh = useCallback(async (sources: HomeSource[] = HOME_SOURCES) => {
    const request = ++requestSeq.current;
    const stale = () => !mounted.current || request !== requestSeq.current;

    const load = async <T,>(
      key: HomeSource,
      run: () => Promise<T>,
      apply: (value: T) => void,
    ) => {
      try {
        const value = await run();
        if (stale()) return;
        apply(value);
        setSourceErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
      } catch (reason) {
        if (stale()) return;
        const message = describeError(reason);
        setSourceErrors((prev) => ({ ...prev, [key]: message }));
      }
    };

    await Promise.all([
      sources.includes("tasks")
        ? load("tasks", listTasks, (value) => setTasks(value))
        : Promise.resolve(),
      sources.includes("notes")
        ? load("notes", listNotes, (value) => setNotes(value))
        : Promise.resolve(),
      sources.includes("captures")
        ? load("captures", listCaptures, (value) => setCaptures(value))
        : Promise.resolve(),
      sources.includes("assets")
        ? load("assets", () => listAssets("saved"), (value) => setStashCount(value.length))
        : Promise.resolve(),
    ]);

    if (stale()) return;
    setNow(Date.now());
    setLoading(false);
  }, []);

  /** 只重试失败的那一个源，不清空其他已成功的数据 */
  const retrySource = useCallback(
    async (key: HomeSource) => {
      setRetrying((prev) => ({ ...prev, [key]: true }));
      await refresh([key]);
      if (!mounted.current) return;
      setRetrying((prev) => ({ ...prev, [key]: false }));
    },
    [refresh],
  );

  useEffect(() => {
    void refresh();
  }, [refresh, version]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const counts = useMemo(() => countTasks(tasks, now), [tasks, now]);
  /**
   * 完成率口径：全部任务。分子=全部已完成，分母=全部任务。
   * 空任务时返回 0，不做除法（避免 0/0 = NaN 把进度条画坏）。
   */
  const { ratio: completionRatio, percent: completionPercent } = completionOf(counts);

  const pendingTop3 = useMemo(
    () => sortTasks(tasks.filter((task) => task.status === "pending")).slice(0, 3),
    [tasks],
  );

  /** 最近动态：任务 / 笔记 / 采集记录按更新时间合并，取前 5 条；不混入文件互传等其它实体 */
  const activity = useMemo<ActivityEntry[]>(() => {
    const taskEntries: ActivityEntry[] = tasks.map((task) => ({
      id: task.id,
      kind: "task",
      title: decodeRecentTitle(task.title.trim() || "未命名任务"),
      snippet: decodeRecentTitle(task.description.trim().replace(/\s+/g, " ").slice(0, 60)),
      at: task.updatedAt,
    }));
    const noteEntries: ActivityEntry[] = (notes ?? []).map((note) => {
      const body = note.body.trim();
      return {
        id: note.id,
        kind: "note",
        title: decodeRecentTitle(note.title.trim() || body.split("\n")[0]?.slice(0, 24) || "无标题笔记"),
        snippet: decodeRecentTitle(body.replace(/\s+/g, " ").slice(0, 60)),
        at: note.updatedAt,
      };
    });
    const captureEntries: ActivityEntry[] = (captures ?? []).map((capture) => ({
      id: capture.id,
      kind: "capture",
      title: decodeRecentTitle(capture.content.split("\n")[0]?.slice(0, 24) || "速记"),
      snippet: decodeRecentTitle(capture.content.replace(/\s+/g, " ").slice(0, 60)),
      at: capture.createdAt,
    }));
    return [...taskEntries, ...noteEntries, ...captureEntries]
      .sort((a, b) => b.at - a.at)
      .slice(0, 5);
  }, [tasks, notes, captures]);

  /** 最近动态的源里有没有读失败：有就要在列表下方说明"这里只显示了一部分" */
  const activityError = sourceErrors.notes ?? sourceErrors.captures ?? null;
  const activitySourceMissing =
    notes === null || captures === null ? "部分数据未读取成功" : null;

  const openActivity = useCallback(
    (entry: ActivityEntry) => {
      if (entry.kind === "task") {
        nav.push("task_detail", undefined, undefined, entry.id);
        return;
      }
      if (entry.kind === "note") {
        nav.push("note_editor", entry.id);
        return;
      }
      nav.push("inbox");
    },
    [nav],
  );

  const openTaskDetail = useCallback(
    (task: Task) => nav.push("task_detail", undefined, undefined, task.id),
    [nav],
  );

  // —— 首页内全局搜索 ——
  // 点放大镜不再跳任务页：在本页展开搜索框，搜任务 / 笔记 / 速记并直接打开结果。
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const trimmedSearch = searchQuery.trim();
  const searchHits = useMemo<ActivityEntry[]>(
    () => (searchOpen ? searchHomeContent(tasks, notes, captures, searchQuery) : []),
    [captures, notes, searchOpen, searchQuery, tasks],
  );
  const openSearch = useCallback(() => {
    setSearchQuery("");
    setSearchOpen(true);
  }, []);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
  }, []);
  // 搜索框挂载后下一帧再补一次 focus：与键盘弹出时机对齐（autoFocus 在部分机型上会被行切换吞掉）
  useEffect(() => {
    if (!searchOpen) return;
    const raf = requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [searchOpen]);

  // —— 工作台入口（可自定义）——
  // 显示哪些入口、什么顺序全部来自 lib/entryLayoutStore（本机 kv 持久化）；
  // 页面不再自己维护入口数组，长按磁贴进入编辑态，「管理」进独立管理页。
  const layout = useEntryLayout();
  // 暂未开放（entryTargetOf 为 null）的入口不能出现在首页快捷入口区：
  // 否则点按无反馈，用户会误以为功能坏了。它们只在「全部功能」里以「暂未开放」展示。
  const visibleEntries = useMemo(
    () => entriesForIds(layout.config.visible).filter((entry) => entryTargetOf(entry) !== null),
    [layout.config.visible],
  );
  const [editingEntries, setEditingEntries] = useState(false);
  const [entryDragActive, setEntryDragActive] = useState(false);

  const { showToast: showEntryToast } = useToast();

  const openEntry = useCallback(
    (entry: MobileEntry) => {
      const launch = entryTargetOf(entry);
      if (!launch) {
        // 防御性兜底：正常情况下暂未开放入口已被过滤出轨道；万一配置/注册表不同步，
        // 也必须给出明确反馈，而不是静默无响应。
        showEntryToast(
          `「${entry.label}」暂未开放：${entry.reason ?? "移动端暂无可用入口"}`,
          "warn",
        );
        return;
      }
      if (launch.kind === "route") nav.push(launch.route);
      else if (launch.kind === "tab") nav.openTab(launch.tab);
      else nav.openCreateTask();
    },
    [nav, showEntryToast],
  );

  const reorderEntries = useCallback(
    async (nextOrder: EntryId[]) => {
      try {
        await commitEntryOrder(nextOrder);
      } catch (error) {
        showEntryToast(`顺序未保存：${describeError(error)}`, "danger");
      }
    },
    [showEntryToast],
  );

  const removeEntry = useCallback(
    async (entry: MobileEntry) => {
      try {
        await commitEntryVisibility(entry.id as EntryId, false);
        showEntryToast(`已移除「${entry.label}」，仍可在全部功能里找回`);
        if (visibleEntries.length <= 1) setEditingEntries(false);
      } catch (error) {
        showEntryToast(`未保存：${describeError(error)}`, "danger");
      }
    },
    [showEntryToast, visibleEntries.length],
  );

  const moveEntry = useCallback(
    async (entry: MobileEntry, delta: number) => {
      try {
        await commitEntryMove(entry.id as EntryId, delta);
      } catch (error) {
        showEntryToast(`顺序未保存：${describeError(error)}`, "danger");
      }
    },
    [showEntryToast],
  );

  const restoreDefaultEntries = useCallback(async () => {
    try {
      await resetEntryLayout();
      showEntryToast("已恢复默认布局");
    } catch (error) {
      showEntryToast(`恢复失败：${describeError(error)}`, "danger");
    }
  }, [showEntryToast]);

  const badgeForEntry = useCallback(
    // 素材数还没读到时不显示徽标：宁可没有角标，也不显示一个假的 0
    (id: string) => (id === "stash" && stashCount != null ? stashCount : undefined),
    [stashCount],
  );

  return (
    <View style={styles.root}>
      {/* 品牌区：BrandMark + 名称 + 搜索 + 通知铃铛；点搜索在首页内展开全局搜索框 */}
      <View style={styles.header}>
        {searchOpen ? (
          <>
            <View style={styles.searchBox}>
              <SearchField
                inputRef={searchInputRef}
                autoFocus
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="搜索任务、笔记、速记"
                accessibilityLabel="在首页搜索任务、笔记和速记"
              />
            </View>
            <PressableScale
              onPress={closeSearch}
              accessibilityLabel="取消搜索"
              contentStyle={styles.searchCancel}
            >
              <Text style={[styles.searchCancelText, { color: tokens.accentText }]}>取消</Text>
            </PressableScale>
          </>
        ) : (
          <>
            <BrandMark size={36} />
            <View style={styles.headerTitle}>
              <Text numberOfLines={1} style={[styles.headerTitleText, { color: tokens.text }]}>
                工作台
              </Text>
            </View>
            <HeaderIconButton
              icon="search"
              accessibilityLabel="搜索"
              accessibilityHint="在首页搜索任务、笔记和速记"
              onPress={openSearch}
            />
            <HeaderIconButton
              icon="bell"
              accessibilityLabel="通知"
              onPress={() => nav.push("notifications")}
            />
          </>
        )}
      </View>

      {searchOpen ? (
        <ScrollView
          contentContainerStyle={styles.searchContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {trimmedSearch.length === 0 ? null : searchHits.length === 0 ? (
            <EmptyState
              icon="search"
              title="没有找到相关内容"
              hint="换个关键词试试"
            />
          ) : (
            <>
              <Text style={[styles.searchHint, { color: tokens.muted }]}>
                找到 {searchHits.length} 条
              </Text>
              <View style={styles.activityList}>
                <ActivityRows entries={searchHits} now={now} onOpen={openActivity} />
              </View>
            </>
          )}
        </ScrollView>
      ) : (
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        // 编辑态拖拽磁贴时先关掉页面滚动，避免手势与滚动争抢
        scrollEnabled={!entryDragActive}
      >
        {/* 欢迎区：通栏蓝青渐变 + 品牌块，只承担问候与一句话价值主张 */}
        <View
          style={[
            styles.hero,
            {
              backgroundImage: `linear-gradient(118deg, ${tokens.card} 0%, ${tokens.accentWash} 52%, ${tokens.accentWashAlt} 100%)`,
            },
          ]}
        >
          <View
            pointerEvents="none"
            style={[styles.heroOrbLarge, { backgroundColor: tokens.accentWashAlt }]}
          />
          <View
            pointerEvents="none"
            style={[styles.heroOrbSmall, { backgroundColor: tokens.accentSoft }]}
          />
          <View style={styles.heroText}>
            <Text numberOfLines={2} style={[styles.greeting, { color: tokens.text }]}>
              {homeGreeting(new Date(now).getHours())}
            </Text>
          </View>
          {/* 一键扫码：直接进入配对新设备的扫码取景，不用再走「设备 → 配对新设备」 */}
          <PressableScale
            onPress={() => nav.push("pairing")}
            accessibilityLabel="扫描二维码"
            accessibilityHint="打开配对新设备，直接扫描电脑端二维码"
            style={styles.heroScanPress}
            contentStyle={[
              styles.heroScan,
              { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
            ]}
          >
            <AppIcon name="scan" size={18} color={tokens.accentText} />
            <Text style={[styles.heroScanText, { color: tokens.accentText }]}>扫码</Text>
          </PressableScale>
        </View>

        {loading ? (
          <ActivityIndicator style={styles.loading} color={tokens.accent} />
        ) : null}

        {!loading && sourceErrors.tasks ? (
          // 任务数据没读到：只让依赖任务的三块（概览/进度/待处理）降级为局部错误，
          // 快捷入口与最近动态仍按各自数据源正常展示，不再整页错误。
          <SourceErrorCard
            label="任务"
            message={sourceErrors.tasks}
            retrying={retrying.tasks === true}
            onRetry={() => void retrySource("tasks")}
          />
        ) : null}

        {!loading && !sourceErrors.tasks ? (
          <>
            {/* 今日概览：待处理 / 今日到期 / 已完成 / 完成率，全部来自 tasks 表真实计数 */}
            <View style={styles.section}>
              <SectionHeader icon="stats" title="今日概览" />
              <View style={styles.statsRow}>
                <View style={[styles.statCell, statsTwoCol ? styles.statCellHalf : null]}>
                  <MetricTile
                    variant="stat"
                    statLayout={statLayout}
                    icon="pendingTasks"
                    value={counts.pending}
                    label="待处理任务"
                    tone="accent"
                  />
                </View>
                <View style={[styles.statCell, statsTwoCol ? styles.statCellHalf : null]}>
                  <MetricTile
                    variant="stat"
                    statLayout={statLayout}
                    icon="calendar"
                    value={counts.dueToday}
                    label="今日到期"
                    tone="alt"
                  />
                </View>
                <View style={[styles.statCell, statsTwoCol ? styles.statCellHalf : null]}>
                  <MetricTile
                    variant="stat"
                    statLayout={statLayout}
                    icon="success"
                    value={counts.completed}
                    label="已完成"
                    tone="ok"
                  />
                </View>
                <View style={[styles.statCell, statsTwoCol ? styles.statCellHalf : null]}>
                  <MetricTile
                    variant="stat"
                    statLayout={statLayout}
                    icon="stats"
                    value={completionPercent}
                    label="完成率"
                    tone="neutral"
                  />
                </View>
              </View>
            </View>

            {/* 当前进度：真实完成率进度条；整卡进任务页，不进入任何项目空间 */}
            <PressableScale
              onPress={() => nav.openTab("tasks")}
              accessibilityLabel={`任务完成率 ${completionPercent}%，共 ${counts.total} 项，已完成 ${counts.completed} 项`}
              accessibilityHint="打开任务页查看全部任务"
              style={styles.progressPress}
              contentStyle={styles.progressCard}
            >
              <View style={styles.progressHeader}>
                <AppIcon name="stats" color={tokens.accent} size={18} />
                <Text style={[styles.progressTitle, { color: tokens.text }]}>当前进度</Text>
                <View style={styles.progressAction}>
                  <Text style={[styles.progressActionText, { color: tokens.accentText }]}>
                    查看全部
                  </Text>
                  <AppIcon name="chevronRight" color={tokens.accent} size={14} />
                </View>
              </View>
              <ProgressBar value={completionRatio} label={`${completionPercent}%`} />
              <Text style={[styles.progressHint, { color: tokens.muted }]}>
                共 {counts.total} 项
              </Text>
            </PressableScale>

            {/* 待处理任务：前 3 条真实未完成任务，轻点进详情；右侧查看全部回任务页 */}
            <View style={styles.section}>
              <SectionHeader
                icon="tasks"
                title={counts.pending > 0 ? `待处理任务 · ${counts.pending}` : "待处理任务"}
                actionLabel="查看全部"
                onAction={() => nav.openTab("tasks")}
              />
              {pendingTop3.length === 0 ? (
                <Text style={[styles.emptyText, { color: tokens.muted }]}>
                  暂无待办任务
                </Text>
              ) : (
                <GlassCard style={styles.listCard}>
                  {pendingTop3.map((task, index) => {
                    const overdue = task.dueAt != null && task.dueAt < now;
                    const due = formatDue(task.dueAt, now);
                    return (
                      <View key={task.id}>
                        {index > 0 ? (
                          <View style={[styles.divider, { backgroundColor: tokens.separator }]} />
                        ) : null}
                        <PressableScale
                          onPress={() => openTaskDetail(task)}
                          accessibilityLabel={`任务：${task.title}`}
                          accessibilityHint="轻点查看任务详情"
                          style={styles.pendingPress}
                          contentStyle={styles.pendingRow}
                        >
                          <View style={styles.pendingMain}>
                            <Text
                              numberOfLines={2}
                              style={[styles.pendingTitle, { color: tokens.text }]}
                            >
                              {task.title}
                            </Text>
                            <View style={styles.metaRow}>
                              {task.priority > 0 ? (
                                <View
                                  style={[
                                    styles.metaChip,
                                    {
                                      backgroundColor:
                                        task.priority >= 3 ? tokens.dangerSoft : tokens.warnSoft,
                                    },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.metaText,
                                      {
                                        color:
                                          task.priority >= 3 ? tokens.danger : tokens.warn,
                                      },
                                    ]}
                                  >
                                    {PRIORITY_SHORT[task.priority]}
                                  </Text>
                                </View>
                              ) : null}
                              {task.category ? (
                                <View
                                  style={[
                                    styles.metaChip,
                                    { backgroundColor: tokens.accentSoft },
                                  ]}
                                >
                                  <Text
                                    numberOfLines={1}
                                    style={[styles.metaText, { color: tokens.accentText }]}
                                  >
                                    {task.category}
                                  </Text>
                                </View>
                              ) : null}
                              {due ? (
                                <View
                                  style={[
                                    styles.metaChip,
                                    {
                                      backgroundColor: overdue
                                        ? tokens.warnSoft
                                        : tokens.accentSoft,
                                    },
                                  ]}
                                >
                                  <AppIcon
                                    name="clock"
                                    color={overdue ? tokens.warn : tokens.accentText}
                                    size={12}
                                  />
                                  <Text
                                    style={[
                                      styles.metaText,
                                      { color: overdue ? tokens.warn : tokens.accentText },
                                    ]}
                                  >
                                    {due}
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                          </View>
                          <AppIcon name="chevronRight" color={tokens.faint} size={16} />
                        </PressableScale>
                      </View>
                    );
                  })}
                </GlassCard>
              )}
            </View>

          </>
        ) : null}

        {!loading ? (
          <>
            {/* 快捷入口：入口与顺序由用户配置决定；长按磁贴或点「管理」进入编辑/管理 */}
            <View style={styles.section}>
              <SectionHeader
                icon="tools"
                title={editingEntries ? "快捷入口 · 编辑中" : "快捷入口"}
                actionLabel={editingEntries ? "完成" : "管理"}
                onAction={
                  editingEntries
                    ? () => setEditingEntries(false)
                    : () => nav.push("entry_manager")
                }
              />
              {visibleEntries.length === 0 ? (
                <GlassCard style={styles.entryEmptyCard}>
                  <EmptyState
                    icon="tools"
                    title="工作台还没有入口"
                    hint="从「全部功能」添加常用入口"
                  />
                  <View style={styles.entryEmptyActions}>
                    <PressableScale
                      onPress={() => nav.push("all_features")}
                      accessibilityLabel="打开全部功能"
                      style={styles.entryEmptyActionPress}
                      contentStyle={[
                        styles.entryEmptyPrimary,
                        { backgroundColor: tokens.accentFill },
                      ]}
                      scaleTo={0.97}
                    >
                      <Text style={[styles.entryEmptyPrimaryLabel, { color: tokens.onAccent }]}>
                        全部功能
                      </Text>
                    </PressableScale>
                    <PressableScale
                      onPress={() => void restoreDefaultEntries()}
                      accessibilityLabel="恢复默认布局"
                      style={styles.entryEmptyActionPress}
                      contentStyle={[
                        styles.entryEmptySecondary,
                        { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
                      ]}
                      scaleTo={0.97}
                    >
                      <Text
                        style={[styles.entryEmptySecondaryLabel, { color: tokens.accentText }]}
                      >
                        恢复默认
                      </Text>
                    </PressableScale>
                  </View>
                </GlassCard>
              ) : (
                <WorkbenchEntryRail
                  entries={visibleEntries}
                  editing={editingEntries}
                  // 通栏宽度：轨道自己再按左右内边距算磁贴尺寸，首帧就用窗口宽度兜底
                  contentWidth={width}
                  badgeFor={badgeForEntry}
                  onOpen={openEntry}
                  onLongPress={() => setEditingEntries(true)}
                  onReorder={(nextOrder) => void reorderEntries(nextOrder)}
                  onRemove={(entry) => void removeEntry(entry)}
                  onMove={(entry, delta) => void moveEntry(entry, delta)}
                  onDragActiveChange={setEntryDragActive}
                />
              )}
              {/* 素材库数量是独立数据源：失败时不能把「未读到」显示成 0，给出局部提示与重试 */}
              {sourceErrors.assets ? (
                <View style={styles.inlineError}>
                  <Text style={[styles.inlineErrorText, { color: tokens.warn }]}>
                    素材库数量读取失败：{sourceErrors.assets}
                  </Text>
                  <PressableScale
                    onPress={() => void retrySource("assets")}
                    accessibilityLabel="重试读取素材库数量"
                    disabled={retrying.assets === true}
                    contentStyle={[styles.inlineRetry, { backgroundColor: tokens.accentFill }]}
                  >
                    {retrying.assets === true ? (
                      <ActivityIndicator size="small" color={tokens.onAccent} />
                    ) : (
                      <Text style={[styles.inlineRetryText, { color: tokens.onAccent }]}>重试</Text>
                    )}
                  </PressableScale>
                </View>
              ) : null}
              {/* 编辑提示放在轨道下方：进入编辑态时轨道位置保持不变，磁贴不会被文案顶下去 */}
              {editingEntries && visibleEntries.length > 0 ? (
                <Text style={[styles.entryHint, { color: tokens.muted }]}>
                  拖动排序，改完点「完成」
                </Text>
              ) : null}
            </View>

            {/* 最近动态：任务 / 笔记 / 采集合并的真实时间线，纯列表行 */}
            <View style={styles.section}>
              <SectionHeader icon="activity" title="最近动态" />
              {activity.length === 0 ? (
                <Text style={[styles.emptyText, { color: tokens.muted }]}>
                  暂无动态
                </Text>
              ) : (
                <View style={styles.activityList}>
                  <ActivityRows entries={activity} now={now} onOpen={openActivity} />
                </View>
              )}

              {/* 最近动态是任务/笔记/速记的合并视图：某个源读失败时，
                  列表照常显示已读到的部分，但要说明这里并不完整，并提供重试 */}
              {activityError ? (
                <Text style={[styles.activityPartial, { color: tokens.warn }]}>
                  {activitySourceMissing ? "最近动态不完整：" : ""}
                  {activityError}
                </Text>
              ) : null}
              {activityError ? (
                <PressableScale
                  onPress={() => {
                    if (sourceErrors.notes) void retrySource("notes");
                    if (sourceErrors.captures) void retrySource("captures");
                  }}
                  accessibilityLabel="重试读取最近动态"
                  disabled={retrying.notes === true || retrying.captures === true}
                  style={styles.retryPress}
                  contentStyle={[styles.retry, { backgroundColor: tokens.accentFill }]}
                >
                  {retrying.notes === true || retrying.captures === true ? (
                    <ActivityIndicator size="small" color={tokens.onAccent} />
                  ) : (
                    <Text style={[styles.retryText, { color: tokens.onAccent }]}>
                      重试最近动态
                    </Text>
                  )}
                </PressableScale>
              ) : null}
            </View>
          </>
        ) : null}
      </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
  },
  headerTitle: { flex: 1, gap: 1 },
  searchBox: { flex: 1 },
  searchCancel: {
    minHeight: 44,
    paddingHorizontal: space.xs,
    justifyContent: "center",
    alignItems: "center",
  },
  searchCancelText: { fontSize: font.body, fontWeight: "600" },
  searchContent: {
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.xxl,
    gap: space.md,
  },
  searchHint: { fontSize: font.meta, lineHeight: 20 },
  headerTitleText: {
    fontSize: font.page,
    fontWeight: "800",
    letterSpacing: -0.4,
    lineHeight: font.page + 6,
  },
  content: {
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.xxl,
    gap: space.lg,
  },
  section: { gap: space.md },
  hero: {
    // 通栏：抵消页面左右内边距，让浅蓝渐变贴住屏幕两侧
    marginHorizontal: -space.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.lg - 2,
    minHeight: 118,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    overflow: "hidden",
  },
  heroOrbLarge: {
    position: "absolute",
    right: -44,
    top: -64,
    width: 190,
    height: 190,
    borderRadius: radius.chip,
    opacity: 0.7,
  },
  heroOrbSmall: {
    position: "absolute",
    right: 104,
    bottom: -48,
    width: 108,
    height: 108,
    borderRadius: radius.chip,
  },
  heroText: { flex: 1, gap: 6 },
  heroScanPress: { flexShrink: 0 },
  heroScan: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  heroScanText: { fontSize: font.meta, fontWeight: "700" },
  greeting: {
    fontSize: font.hero,
    fontWeight: "800",
    letterSpacing: -0.6,
    lineHeight: font.hero + 8,
  },
  loading: { marginTop: space.xl },
  sourceErrorCard: { padding: space.lg, gap: space.sm },
  sourceErrorHead: { flexDirection: "row", alignItems: "center", gap: space.xs },
  sourceErrorTitle: { fontSize: font.title, fontWeight: "700", flexShrink: 1 },
  sourceErrorHint: { fontSize: font.meta, lineHeight: 19 },
  retryPress: { alignSelf: "flex-start", marginTop: space.xs, minHeight: 44, justifyContent: "center" },
  retry: {
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: space.lg,
    borderRadius: radius.chip,
  },
  retryText: { fontSize: font.body, fontWeight: "700" },
  statsRow: { flexDirection: "row", flexWrap: "wrap", gap: space.sm, alignItems: "stretch" },
  statCell: { flexGrow: 0, flexShrink: 1, flexBasis: "23%" },
  statCellHalf: { flexBasis: "48%" },
  progressPress: {},
  progressCard: {
    padding: space.lg,
    gap: space.sm + 2,
  },
  progressHeader: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 24 },
  progressTitle: {
    fontSize: font.section,
    fontWeight: "700",
    letterSpacing: -0.2,
    lineHeight: 20,
  },
  progressAction: {
    marginLeft: "auto",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    minHeight: 24,
  },
  progressActionText: { fontSize: font.meta, fontWeight: "600", lineHeight: 18 },
  progressHint: { fontSize: font.label, lineHeight: 17 },
  listCard: { paddingHorizontal: space.md, paddingVertical: space.xxs },
  pendingPress: {},
  pendingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 58,
    paddingVertical: space.sm + 2,
  },
  pendingMain: { flex: 1, gap: 3 },
  pendingTitle: { fontSize: font.title, fontWeight: "600", lineHeight: 22 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: space.xs, flexWrap: "wrap" },
  metaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.chip,
  },
  metaText: { fontSize: font.label, fontWeight: "600" },
  emptyText: { fontSize: font.meta, lineHeight: 20, paddingVertical: space.xs },
  activityPartial: { fontSize: font.meta, lineHeight: 19, paddingTop: space.xs },
  entryHint: { fontSize: font.label, lineHeight: 16 },
  entryEmptyCard: { paddingVertical: space.xs },
  entryEmptyActions: {
    flexDirection: "row",
    justifyContent: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
  },
  entryEmptyActionPress: { flexGrow: 0 },
  entryEmptyPrimary: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space.lg,
    borderRadius: 999,
  },
  entryEmptyPrimaryLabel: { fontSize: font.body, fontWeight: "600" },
  entryEmptySecondary: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space.lg,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  entryEmptySecondaryLabel: { fontSize: font.body, fontWeight: "600" },
  inlineError: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.xs,
  },
  inlineErrorText: { flex: 1, fontSize: font.label, lineHeight: 16 },
  inlineRetry: {
    minHeight: 44,
    minWidth: 56,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.chip,
    paddingHorizontal: space.sm,
  },
  inlineRetryText: { fontSize: font.label, fontWeight: "700" },
  activityList: {},
  divider: { height: StyleSheet.hairlineWidth },
  activityPress: {},
  activityRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 58,
    paddingVertical: space.sm + 2,
  },
  activityBody: { flex: 1, gap: 2 },
  activityTitle: { fontSize: font.body, fontWeight: "600" },
  activitySnippet: { fontSize: font.label },
  activityTime: { fontSize: font.label, flexShrink: 0 },
});
