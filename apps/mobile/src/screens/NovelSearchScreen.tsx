// 小说搜索（本地只读副本）：全部作品 / 单本范围，按作品分组展示作品、卷名、章节与正文命中。
// 入口在书架、目录页与阅读页；点击章节结果带查找词进入阅读页，点击作品 / 卷名进入该作品目录。
// 最近搜索只存本机 kv；搜索本身不写业务表、不产生 outbox、不发起任何网络请求。
import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { BackButton } from "../components/BackButton";
import { Chip } from "../components/Chip";
import { NovelHighlightText } from "../components/NovelHighlightText";
import { SearchField } from "../components/SearchField";
import { AppIcon } from "../components/icons/AppIcon";
import {
  addNovelSearchHistory,
  clearNovelSearchHistory,
  getNovelSearchHistory,
  listNovelProjects,
  searchNovels,
  type NovelProject,
} from "../db/novels";
import { describeError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import {
  normalizeNovelQuery,
  NOVEL_SEARCH_SUGGESTIONS,
  type NovelSearchResult,
  type NovelSearchRow,
} from "../lib/novelSearch";
import { novelCoverChar, novelTone } from "../lib/novelFormat";
import type { Nav } from "../lib/nav";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space, type Palette } from "../theme/tokens";

/** 路由缓存快照：从结果进阅读 / 目录再返回时恢复搜索词、范围与结果滚动。 */
export interface NovelSearchSnapshot {
  query: string;
  scope: string;
  scrollY: number;
}

const SEARCH_DEBOUNCE_MS = 180;

function coverTone(tokens: Palette, id: string): { bg: string; fg: string } {
  const tone = novelTone(id);
  if (tone === 2) return { bg: tokens.accentAltSoft, fg: tokens.accentText };
  if (tone === 3) return { bg: tokens.warnSoft, fg: tokens.warn };
  return { bg: tokens.tileBase, fg: tokens.accentText };
}

function tagPalette(tokens: Palette, tag: string): { bg: string; fg: string } {
  if (tag === "正文") return { bg: tokens.okSoft, fg: tokens.ok };
  if (tag === "卷名") return { bg: tokens.track, fg: tokens.muted };
  return { bg: tokens.accentWash, fg: tokens.accentText };
}

export function NovelSearchScreen({
  initialScopeProjectId,
  version = 0,
  nav,
  onBack,
  restoredState = null,
  onPersistState,
}: {
  initialScopeProjectId?: string;
  version?: number;
  nav: Nav;
  onBack?: () => void;
  restoredState?: NovelSearchSnapshot | null;
  onPersistState?: (snapshot: NovelSearchSnapshot) => void;
}) {
  const { tokens } = useTheme();
  const insets = useWindowInsets();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollYRef = useRef(restoredState?.scrollY ?? 0);
  const pendingScrollRef = useRef<number | null>(restoredState?.scrollY ?? null);
  const persistRef = useRef(onPersistState);
  persistRef.current = onPersistState;
  const snapshotRef = useRef<NovelSearchSnapshot>({
    query: restoredState?.query ?? "",
    scope: restoredState?.scope ?? (initialScopeProjectId || "all"),
    scrollY: restoredState?.scrollY ?? 0,
  });

  const [query, setQuery] = useState(snapshotRef.current.query);
  const [scope, setScope] = useState(snapshotRef.current.scope);
  const [projects, setProjects] = useState<NovelProject[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [booting, setBooting] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [resultState, setResultState] = useState<{
    query: string;
    scope: string;
    data: NovelSearchResult;
  } | null>(null);

  const activeQuery = normalizeNovelQuery(query);
  snapshotRef.current = { query, scope, scrollY: scrollYRef.current };

  // 离开页面（被阅读页 / 目录页盖住）时把当前搜索状态交给 App 的路由缓存。
  useEffect(
    () => () => {
      persistRef.current?.(snapshotRef.current);
    },
    [],
  );

  // 读取范围（书架同序，含已归档）与最近搜索；同步版本变化时静默刷新。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [list, storedHistory] = await Promise.all([
          listNovelProjects(),
          getNovelSearchHistory(),
        ]);
        if (cancelled) return;
        setProjects(list);
        setHistory(storedHistory);
        setLoadError(null);
        setScope((previous) =>
          previous === "all" || list.some((project) => project.id === previous) ? previous : "all",
        );
      } catch (error) {
        if (!cancelled) setLoadError(`读取搜索范围失败：${describeError(error)}`);
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [version]);

  // 输入 / 范围 / 同步版本变化后做一次本地查询；旧请求与防抖计时器都取消，避免旧结果覆盖新结果。
  useEffect(() => {
    if (booting) return;
    if (!activeQuery) {
      setSearchError(null);
      setResultState(null);
      return;
    }
    let cancelled = false;
    const requestScope = scope === "all" ? null : scope;
    setSearchError(null);
    const timer = setTimeout(() => {
      void searchNovels(activeQuery, { scopeProjectId: requestScope })
        .then((data) => {
          if (cancelled) return;
          setResultState({ query: activeQuery, scope, data });
        })
        .catch((error) => {
          if (cancelled) return;
          setSearchError(describeError(error));
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeQuery, scope, version, booting, retryNonce]);

  const currentResult =
    resultState && resultState.query === activeQuery && resultState.scope === scope
      ? resultState.data
      : null;
  const scopeProject =
    scope !== "all" ? projects.find((project) => project.id === scope) ?? null : null;

  const handleBack = useCallback(() => {
    if (onBack) onBack();
    else nav.back();
  }, [nav, onBack]);

  const resetScroll = useCallback(() => {
    pendingScrollRef.current = null;
    scrollYRef.current = 0;
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, []);

  const handleQueryChange = useCallback(
    (text: string) => {
      resetScroll();
      setQuery(text);
    },
    [resetScroll],
  );

  const applyQuery = useCallback(
    (nextQuery: string) => {
      resetScroll();
      setQuery(nextQuery);
    },
    [resetScroll],
  );

  const changeScope = useCallback(
    (nextScope: string) => {
      if (nextScope !== "all" && !projects.some((project) => project.id === nextScope)) return;
      resetScroll();
      setScope(nextScope);
    },
    [projects, resetScroll],
  );

  const rememberSearch = useCallback((value: string) => {
    void addNovelSearchHistory(value)
      .then((next) => setHistory(next))
      .catch(() => undefined);
  }, []);

  const handleClearHistory = useCallback(() => {
    void clearNovelSearchHistory()
      .then(() => setHistory([]))
      .catch((error) => setLoadError(`清空最近搜索失败：${describeError(error)}`));
  }, []);

  const handleOpenRow = useCallback(
    (row: NovelSearchRow) => {
      if (!activeQuery) return;
      rememberSearch(activeQuery);
      if (row.kind === "chapter" && row.chapterId) {
        nav.push("novel_reader", undefined, undefined, undefined, {
          projectId: row.projectId,
          chapterId: row.chapterId,
          findQuery: activeQuery,
          findIndex: 0,
        });
        return;
      }
      nav.push("novels", undefined, undefined, undefined, { projectId: row.projectId });
    },
    [activeQuery, nav, rememberSearch],
  );

  const handleScroll = useCallback((y: number) => {
    scrollYRef.current = y;
    snapshotRef.current = { ...snapshotRef.current, scrollY: y };
  }, []);

  const handleContentSizeChange = useCallback(() => {
    const pending = pendingScrollRef.current;
    if (pending == null) return;
    // 非空查询要等结果真正渲染完再恢复，避免在加载态就把滚动位置消耗掉。
    if (activeQuery && !currentResult) return;
    pendingScrollRef.current = null;
    scrollRef.current?.scrollTo({ y: Math.max(0, pending), animated: false });
  }, [activeQuery, currentResult]);

  const renderQuickChip = (
    label: string,
    icon: "search" | "clock",
    onPress: () => void,
    accessibilityLabel: string,
  ) => (
    <Pressable
      key={`${icon}-${label}`}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      hitSlop={{ top: 5, bottom: 5 }}
      style={({ pressed }) => [
        styles.quickChip,
        {
          backgroundColor: tokens.card,
          borderColor: tokens.cardBorder,
          opacity: pressed ? 0.72 : 1,
        },
      ]}
    >
      <AppIcon name={icon} size={13} color={tokens.faint} />
      <Text style={[styles.quickChipText, { color: tokens.textSoft }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );

  const renderEmptyQuery = () => {
    const suggestions = NOVEL_SEARCH_SUGGESTIONS.filter((item) => !history.includes(item));
    return (
      <View style={styles.emptyWrap}>
        <View style={[styles.emptyOrb, { backgroundColor: tokens.accentWash }]}>
          <AppIcon name="search" size={24} color={tokens.accent} />
        </View>
        <Text style={[styles.emptyTitle, { color: tokens.text }]}>搜一本书，或搜一段话</Text>
        <Text style={[styles.emptyHint, { color: tokens.muted }]}>
          按书名、卷名、章节名和正文查找；已同步的内容离线也能搜，不会改动原稿。
        </Text>

        {suggestions.length > 0 ? (
          <View style={styles.quickBlock}>
            <View style={styles.quickTitleRow}>
              <Text style={[styles.quickTitle, { color: tokens.muted }]}>试试搜</Text>
            </View>
            <View style={styles.quickChips}>
              {suggestions.map((item) =>
                renderQuickChip(item, "search", () => applyQuery(item), `搜索 ${item}`),
              )}
            </View>
          </View>
        ) : null}

        {history.length > 0 ? (
          <View style={styles.quickBlock}>
            <View style={styles.quickTitleRow}>
              <Text style={[styles.quickTitle, { color: tokens.muted }]}>最近搜索</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="清空最近搜索"
                onPress={handleClearHistory}
                hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
                style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1 }]}
              >
                <Text style={[styles.quickClear, { color: tokens.accentText }]}>清空</Text>
              </Pressable>
            </View>
            <View style={styles.quickChips}>
              {history.map((item) =>
                renderQuickChip(item, "clock", () => applyQuery(item), `搜索最近记录 ${item}`),
              )}
            </View>
          </View>
        ) : null}

        <View style={styles.searchHint}>
          <AppIcon name="info" size={14} color={tokens.faint} />
          <Text style={[styles.searchHintText, { color: tokens.muted }]}>
            只搜索本机已同步的内容，离线可用；不会联网，也不会写回电脑端。
          </Text>
        </View>
      </View>
    );
  };

  const renderNoResult = () => (
    <View style={styles.noResultWrap}>
      <View style={[styles.noResultOrb, { backgroundColor: tokens.accentWash }]}>
        <AppIcon name="search" size={25} color={tokens.accent} />
      </View>
      <Text style={[styles.noResultTitle, { color: tokens.text }]}>
        没有找到“{activeQuery}”
      </Text>
      <Text style={[styles.noResultHint, { color: tokens.muted }]}>
        {scopeProject
          ? `《${scopeProject.name}》里没有匹配内容。换个更短的关键词，或到全部作品中再搜一次。`
          : "换个更短的关键词试试，比如只输入两个字。"}
      </Text>
      {scopeProject ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="在全部作品中搜索"
          onPress={() => changeScope("all")}
          style={({ pressed }) => [
            styles.secondaryButton,
            {
              backgroundColor: tokens.card,
              borderColor: tokens.cardBorderStrong,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <Text style={[styles.secondaryButtonText, { color: tokens.accentText }]}>
            在全部作品中搜索
          </Text>
        </Pressable>
      ) : null}
    </View>
  );

  const renderSearchError = () => (
    <View style={styles.noResultWrap}>
      <View style={[styles.noResultOrb, { backgroundColor: tokens.dangerSoft }]}>
        <AppIcon name="search" size={25} color={tokens.danger} />
      </View>
      <Text style={[styles.noResultTitle, { color: tokens.text }]}>搜索失败</Text>
      <Text style={[styles.noResultHint, { color: tokens.muted }]}>{searchError}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="重试搜索"
        onPress={() => setRetryNonce((value) => value + 1)}
        style={({ pressed }) => [
          styles.secondaryButton,
          {
            backgroundColor: tokens.card,
            borderColor: tokens.cardBorderStrong,
            opacity: pressed ? 0.8 : 1,
          },
        ]}
      >
        <Text style={[styles.secondaryButtonText, { color: tokens.accentText }]}>重试</Text>
      </Pressable>
    </View>
  );

  const renderResultRow = (row: NovelSearchRow, index: number) => {
    const isChapter = row.kind === "chapter" && Boolean(row.chapterId);
    const accessibilityLabel = isChapter
      ? `打开 ${row.title}，${row.loc}，命中 ${row.count} 处`
      : row.kind === "book"
        ? `打开《${row.title}》目录`
        : `打开《${scopeProject?.name ?? row.loc.split(" · ")[0]}》目录，卷名 ${row.title} 命中 ${row.count} 处`;
    return (
      <Pressable
        key={`${row.kind}-${row.chapterId ?? index}-${index}`}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={() => handleOpenRow(row)}
        style={({ pressed }) => [
          styles.resultRow,
          {
            backgroundColor: tokens.card,
            borderColor: tokens.cardBorder,
            opacity: pressed ? 0.86 : 1,
          },
        ]}
      >
        <View style={styles.resultTop}>
          <View style={styles.tags}>
            {row.tags.map((tag) => {
              const tone = tagPalette(tokens, tag);
              return (
                <View key={tag} style={[styles.tag, { backgroundColor: tone.bg }]}>
                  <Text style={[styles.tagText, { color: tone.fg }]}>{tag}</Text>
                </View>
              );
            })}
          </View>
          <Text style={[styles.resultLoc, { color: tokens.muted }]} numberOfLines={1}>
            {row.loc}
          </Text>
          <Text style={[styles.resultCount, { color: tokens.accentText }]}>{row.count} 处</Text>
        </View>
        <NovelHighlightText
          text={row.title}
          query={activeQuery}
          style={[styles.resultTitle, { color: tokens.text }]}
        />
        {row.snippet ? (
          <NovelHighlightText
            text={row.snippet}
            query={activeQuery}
            style={[styles.resultSnippet, { color: tokens.muted }]}
            numberOfLines={2}
          />
        ) : null}
      </Pressable>
    );
  };

  const renderResult = (result: NovelSearchResult) => (
    <View>
      <Text style={[styles.summary, { color: tokens.muted }]}>
        找到{" "}
        <Text style={[styles.summaryStrong, { color: tokens.text }]}>{result.total} 处</Text>
        {result.chapterCount > 0 ? ` · ${result.chapterCount} 章` : ""}
        {scope === "all" && result.bookCount > 0 ? ` · ${result.bookCount} 部作品` : ""}
      </Text>
      {result.truncated ? (
        <View style={[styles.truncatedNote, { backgroundColor: tokens.warnSoft }]}>
          <AppIcon name="info" size={14} color={tokens.warn} />
          <Text style={[styles.truncatedText, { color: tokens.warn }]}>
            结果较多，仅展示前 {result.shownRows} 条；缩小关键词可以更快定位。
          </Text>
        </View>
      ) : null}
      {result.groups.map((group) => {
        const tone = coverTone(tokens, group.project.id);
        return (
          <View key={group.project.id} style={styles.group}>
            <View style={styles.groupHead}>
              <View
                style={[
                  styles.groupCover,
                  { backgroundColor: tone.bg, borderColor: tokens.tileBorder },
                ]}
              >
                <Text style={[styles.groupCoverChar, { color: tone.fg }]}>
                  {novelCoverChar(group.project.name)}
                </Text>
              </View>
              <Text style={[styles.groupName, { color: tokens.text }]} numberOfLines={1}>
                {group.project.name}
              </Text>
              {group.project.status !== "active" ? (
                <View style={[styles.badge, { backgroundColor: tokens.track }]}>
                  <Text style={[styles.badgeText, { color: tokens.muted }]}>已归档</Text>
                </View>
              ) : null}
              <Text style={[styles.groupCount, { color: tokens.muted }]}>{group.total} 处</Text>
            </View>
            <View style={styles.rowList}>
              {group.rows.map((row, index) => renderResultRow(row, index))}
            </View>
          </View>
        );
      })}
    </View>
  );

  const renderBody = () => {
    if (booting) return <ActivityIndicator style={styles.loading} color={tokens.accent} />;
    if (!activeQuery) return renderEmptyQuery();
    if (searchError) return renderSearchError();
    if (!currentResult) {
      // 防抖等待或查询尚未返回：输入非空后直接进入加载态，避免闪回空查询提示。
      return <ActivityIndicator style={styles.loading} color={tokens.accent} />;
    }
    if (currentResult.total === 0) return renderNoResult();
    return renderResult(currentResult);
  };

  return (
    <View style={styles.container}>
      <View style={styles.topBar}>
        <BackButton onPress={handleBack} label="返回上一页" />
        <View style={styles.searchBox}>
          <SearchField
            value={query}
            onChangeText={handleQueryChange}
            placeholder="搜书名、章节或正文"
            accessibilityLabel="搜索书名、章节或正文"
            autoFocus={!restoredState}
          />
        </View>
      </View>

      {booting ? (
        <ActivityIndicator style={styles.loading} color={tokens.accent} />
      ) : (
        <ScrollView
          ref={scrollRef}
          style={styles.scroll}
          contentContainerStyle={[
            styles.content,
            { paddingBottom: space.xl + insets.bottom },
          ]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          onScroll={(event) => handleScroll(event.nativeEvent.contentOffset.y)}
          scrollEventThrottle={32}
          onContentSizeChange={handleContentSizeChange}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.scopeRow}
            accessibilityRole="tablist"
            accessibilityLabel="搜索范围"
          >
            <Chip
              label="全部作品"
              active={scope === "all"}
              onPress={() => changeScope("all")}
              accessibilityLabel="搜索全部作品"
            />
            {projects.map((project) => (
              <Chip
                key={project.id}
                label={project.name}
                active={scope === project.id}
                onPress={() => changeScope(project.id)}
                accessibilityLabel={`搜索《${project.name}》`}
                maxWidth={148}
              />
            ))}
          </ScrollView>

          {loadError ? (
            <Text style={[styles.loadError, { color: tokens.danger }]}>{loadError}</Text>
          ) : null}

          {renderBody()}
        </ScrollView>
      )}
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
    paddingTop: 2,
    paddingBottom: 10,
  },
  searchBox: { flex: 1, minWidth: 0 },
  scroll: { flex: 1 },
  content: {
    paddingHorizontal: space.lg,
    paddingTop: 0,
  },
  loading: { marginTop: space.xxl },
  scopeRow: { gap: space.sm, paddingBottom: 2 },
  loadError: { fontSize: font.meta, marginTop: space.sm },
  emptyWrap: {
    alignItems: "center",
    paddingTop: 24,
    paddingHorizontal: 4,
  },
  emptyOrb: {
    width: 56,
    height: 56,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 13,
  },
  emptyTitle: {
    fontSize: 16.5,
    fontWeight: "700",
    textAlign: "center",
    marginBottom: 6,
  },
  emptyHint: {
    fontSize: font.meta,
    lineHeight: 22,
    textAlign: "center",
    maxWidth: 278,
  },
  quickBlock: { width: "100%", marginTop: 22 },
  quickTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 2,
    paddingBottom: 8,
    minHeight: 26,
  },
  quickTitle: { fontSize: font.label, fontWeight: "600" },
  quickClear: { fontSize: font.label, fontWeight: "600", paddingVertical: 4 },
  quickChips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  quickChip: {
    height: 34,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: space.md,
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
  },
  quickChipText: { fontSize: 12.5, fontWeight: "500", flexShrink: 1 },
  searchHint: {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: 14,
    paddingHorizontal: 4,
  },
  searchHintText: { flex: 1, fontSize: font.label, lineHeight: 19 },
  noResultWrap: {
    alignItems: "center",
    paddingTop: 48,
    paddingHorizontal: space.md,
  },
  noResultOrb: {
    width: 62,
    height: 62,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  noResultTitle: {
    fontSize: 16.5,
    fontWeight: "700",
    textAlign: "center",
    marginBottom: 7,
  },
  noResultHint: {
    fontSize: font.meta,
    lineHeight: 22,
    textAlign: "center",
    maxWidth: 266,
  },
  secondaryButton: {
    marginTop: 18,
    minHeight: 44,
    paddingHorizontal: space.lg,
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryButtonText: { fontSize: font.meta, fontWeight: "600" },
  summary: { marginTop: 14, marginHorizontal: 2, fontSize: 12.5 },
  summaryStrong: { fontWeight: "700" },
  truncatedNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: space.sm,
    borderRadius: radius.control,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  truncatedText: { flex: 1, fontSize: font.label, lineHeight: 18, fontWeight: "500" },
  group: { marginTop: 14 },
  groupHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: 2,
    paddingBottom: space.sm,
  },
  groupCover: {
    width: 26,
    height: 26,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  groupCoverChar: { fontSize: 14, fontWeight: "600", fontFamily: "serif" },
  groupName: { flexShrink: 1, fontSize: font.body, fontWeight: "700" },
  badge: { borderRadius: radius.chip, paddingHorizontal: 7, paddingVertical: 2 },
  badgeText: { fontSize: 11, fontWeight: "600" },
  groupCount: {
    marginLeft: "auto",
    fontSize: 11.5,
    fontVariant: ["tabular-nums"],
  },
  rowList: { gap: space.sm },
  resultRow: {
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 13,
    paddingTop: 11,
    paddingBottom: 12,
  },
  resultTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  tags: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  tag: {
    height: 19,
    paddingHorizontal: 6,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  tagText: { fontSize: 10.5, fontWeight: "700", lineHeight: 14 },
  resultLoc: { flex: 1, minWidth: 0, fontSize: 11.5 },
  resultCount: {
    flexShrink: 0,
    fontSize: 11.5,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  resultTitle: { marginTop: 6, fontSize: font.reading, fontWeight: "600", lineHeight: 22 },
  resultSnippet: { marginTop: 4, fontSize: 12.5, lineHeight: 21 },
});