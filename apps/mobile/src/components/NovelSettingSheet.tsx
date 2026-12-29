// 设定速查面板（功能 E）：电脑端只读快照的手机浏览。
// 顶部同步状态 / 更新确认 / 未同步空态；搜索 + 分类页签；本章出场优先分组；
// 人物详情可单步跳转关系；阅读模式「定位到本章」，编辑模式「提及到正文」。
// 全程只读：不提供编辑、删除，不反向写回电脑。
import { useEffect, useMemo, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput as RNTextInput,
  View,
} from "react-native";

import {
  COMPANION_KINDS,
  COMPANION_KIND_LABEL,
  countCompanionKind,
  formatCompanionTime,
  groupCompanionEntries,
  isSettingSnapshotUpdated,
  searchCompanionEntries,
  settingChangeCount,
  type CompanionData,
  type CompanionEntry,
  type CompanionKind,
} from "../lib/novelCompanion";
import { novelCompanionPalette } from "../theme/novelCompanionPalette";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { AppIcon, type IconName } from "./icons/AppIcon";
import { BottomSheet } from "./BottomSheet";

type TabKey = "all" | CompanionKind;
const categoryIcon: Record<CompanionKind, IconName> = {
  character: "users", location: "pin", worldview: "book-open", timeline: "clock",
};

export interface NovelSettingSheetProps {
  visible: boolean;
  onClose: () => void;
  /** reader=定位到本章；editor=提及到正文 */
  mode?: "reader" | "editor";
  chapterId?: string | null;
  chapterTitle?: string;
  /** 已解析的快照；null 表示从未同步 */
  data: CompanionData | null;
  generatedAt?: number;
  ackGeneratedAt?: number | null;
  /** Opaque identity of the captured local snapshot/source; not just its timestamp. */
  snapshotIdentity?: object | null;
  /** 确认更新只读快照：父组件写 kv ack 并刷新状态 */
  onConfirmAck?: (generatedAt: number) => void;
  /** 阅读模式定位：由父组件关面板、滚动并高亮；未提及由父组件提示 */
  onLocateEntry?: (entry: CompanionEntry) => void;
  /** 编辑模式插入名称 */
  onMention?: (text: string) => void;
  /** 未同步空态的「去同步中心」 */
  onOpenSyncCenter?: () => void;
}

export function NovelSettingSheet({
  visible,
  onClose,
  mode = "reader",
  chapterId,
  chapterTitle,
  data,
  generatedAt = 0,
  ackGeneratedAt = null,
  snapshotIdentity = null,
  onConfirmAck,
  onLocateEntry,
  onMention,
  onOpenSyncCenter,
}: NovelSettingSheetProps) {
  const { tokens: theme, scheme } = useTheme();
  const tokens = novelCompanionPalette(scheme, theme);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<TabKey>("all");
  const [othersExpanded, setOthersExpanded] = useState(false);
  const [detailStack, setDetailStack] = useState<string[]>([]);
  const [ackIntent, setAckIntent] = useState<{
    data: CompanionData;
    generatedAt: number;
    snapshotIdentity: object | null;
  } | null>(null);
  const [confirmationReset, setConfirmationReset] = useState(false);
  const ackConfirm = !!ackIntent && ackIntent.data === data && ackIntent.generatedAt === generatedAt &&
    ackIntent.snapshotIdentity === snapshotIdentity;
  useEffect(() => {
    if (ackIntent && !ackConfirm) {
      setAckIntent(null);
      setConfirmationReset(true);
    }
  }, [ackIntent, ackConfirm]);

  useEffect(() => {
    if (visible) {
      setQuery("");
      setTab("all");
      setOthersExpanded(false);
      setDetailStack([]);
      setAckIntent(null);
      setConfirmationReset(false);
    }
  }, [visible]);

  const entries = data?.entries ?? [];
  const currentChapter = chapterId ?? null;

  const counts = useMemo(
    () => ({
      character: countCompanionKind(data, "character"),
      location: countCompanionKind(data, "location"),
      worldview: countCompanionKind(data, "worldview"),
      timeline: countCompanionKind(data, "timeline"),
    }),
    [data],
  );

  const updatePending =
    !!data && isSettingSnapshotUpdated(data, ackGeneratedAt) && generatedAt > 0;
  const changeCount = settingChangeCount(data);

  const currentIds = useMemo(() => {
    if (!data || !currentChapter) return null;
    const cast = data.chapterCast[currentChapter];
    if (!cast) return null;
    return new Set([...cast.characterIds, ...cast.locationIds, ...cast.worldviewIds]);
  }, [data, currentChapter]);

  const searchResults = useMemo(() => {
    if (!query.trim()) return [];
    return searchCompanionEntries(entries, query, tab === "all" ? undefined : tab);
  }, [entries, query, tab]);

  const grouped = useMemo(() => {
    if (query.trim()) return null;
    const scoped = tab === "all" ? entries : entries.filter((e) => e.kind === tab);
    return groupCompanionEntries(scoped, currentChapter ?? "", data);
  }, [entries, query, tab, currentChapter, data]);

  const detailEntry = useMemo(() => {
    const id = detailStack[detailStack.length - 1];
    return entries.find((e) => e.id === id) ?? null;
  }, [detailStack, entries]);

  const currentEntries = useMemo(() => {
    if (!currentChapter || !data) return [];
    return groupCompanionEntries(entries, currentChapter, data).current;
  }, [entries, currentChapter, data]);

  const openDetail = (id: string) => setDetailStack((stack) => [...stack, id]);
  const backDetail = () =>
    setDetailStack((stack) => (stack.length > 0 ? stack.slice(0, -1) : stack));

  const renderEntryRow = (entry: CompanionEntry) => {
    const isCurrent =
      !!currentChapter &&
      (currentIds
        ? currentIds.has(entry.id) ||
          (entry.kind === "timeline" && entry.chapterIds.includes(currentChapter))
        : entry.chapterIds.includes(currentChapter));
    return (
      <Pressable
        key={entry.id}
        accessibilityRole="button"
        accessibilityLabel={`${COMPANION_KIND_LABEL[entry.kind]} ${entry.name}，查看详情`}
        onPress={() => openDetail(entry.id)}
        style={({ pressed }) => [
          styles.entryCard,
          {
            backgroundColor: tokens.card,
            borderColor: tokens.cardBorder,
            opacity: pressed ? 0.75 : 1,
          },
        ]}
      >
        <View style={styles.entryHead}>
          <Text style={[styles.entryName, { color: tokens.text }]} numberOfLines={1}>
            {entry.name}
          </Text>
          {isCurrent ? (
            <View style={[styles.currentTag, { backgroundColor: tokens.accentWash, borderColor: tokens.cardBorderStrong }]}>
              <Text style={[styles.currentTagText, { color: tokens.accentText }]}>本章出场</Text>
            </View>
          ) : null}
        </View>
        <View style={styles.entryHead}>
          <View
            style={[
              styles.kindTag,
              { backgroundColor: tokens.accentSoft, borderColor: tokens.cardBorderStrong },
            ]}
          >
            <Text style={[styles.kindTagText, { color: tokens.accentText }]}>
              {COMPANION_KIND_LABEL[entry.kind]}
            </Text>
          </View>
          {entry.faction || entry.timeLabel ? (
            <Text style={[styles.entryMeta, { color: tokens.muted }]} numberOfLines={1}>
              {entry.faction || entry.timeLabel}
            </Text>
          ) : null}
        </View>
        {entry.summary ? (
          <Text style={[styles.entrySummary, { color: tokens.muted }]} numberOfLines={2}>
            {entry.summary}
          </Text>
        ) : null}
        {entry.aliases.length > 0 ? (
          <Text style={[styles.entryAliases, { color: tokens.faint }]} numberOfLines={1}>
            别名：{entry.aliases.join("、")}
          </Text>
        ) : null}
      </Pressable>
    );
  };

  const renderSection = (title: string, list: CompanionEntry[]) => {
    if (list.length === 0) return null;
    return (
      <View style={styles.section}>
        <View style={styles.sectionHeading}>
          <Text style={[styles.sectionTitle, { color: tokens.muted }]} numberOfLines={1}>{title}</Text>
          <View style={[styles.sectionRule, { backgroundColor: tokens.cardBorder }]} />
        </View>
        {list.map(renderEntryRow)}
      </View>
    );
  };

  const renderDetail = (entry: CompanionEntry) => {
    const isCharacter = entry.kind === "character";
    const chapterLabels = entry.chapterIds
      .map((cid) => entry.chapterTitles[cid])
      .filter(Boolean);
    return (
      <View style={styles.detailWrap}>
        <View style={styles.detailHead}>
          <View style={styles.detailTitleRow}>
            <View
              style={[
                styles.kindTag,
                { backgroundColor: tokens.accentSoft, borderColor: tokens.cardBorderStrong },
              ]}
            >
              <Text style={[styles.kindTagText, { color: tokens.accentText }]}>
                {COMPANION_KIND_LABEL[entry.kind]}
              </Text>
            </View>
            <Text style={[styles.detailName, { color: tokens.text }]} numberOfLines={2}>
              {entry.name}
            </Text>
          </View>
          {entry.aliases.length > 0 ? (
            <View style={styles.chipRow}>
              {entry.aliases.map((alias) => (
                <View
                  key={alias}
                  style={[styles.aliasChip, { backgroundColor: tokens.track }]}
                >
                  <Text style={[styles.aliasChipText, { color: tokens.textSoft }]}>{alias}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {entry.faction ? (
            <Text style={[styles.detailLine, { color: tokens.textSoft }]}>
              身份/阵营：{entry.faction}
            </Text>
          ) : null}
          {entry.timeLabel ? (
            <Text style={[styles.detailLine, { color: tokens.textSoft }]}>
              时间：{entry.timeLabel}
            </Text>
          ) : null}
        </View>

        {entry.detail ? (
          <Text style={[styles.detailBody, { color: tokens.text }]}>{entry.detail}</Text>
        ) : null}

        {isCharacter && entry.personality.length > 0 ? (
          <View style={styles.block}>
            <Text style={[styles.blockTitle, { color: tokens.textSoft }]}>性格要点</Text>
            <View style={styles.chipRow}>
              {entry.personality.map((item) => (
                <View key={item} style={[styles.aliasChip, { backgroundColor: tokens.track }]}>
                  <Text style={[styles.aliasChipText, { color: tokens.textSoft }]}>{item}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {isCharacter && entry.relations.length > 0 ? (
          <View style={styles.block}>
            <Text style={[styles.blockTitle, { color: tokens.textSoft }]}>关系</Text>
            <View style={styles.relationList}>
              {entry.relations.map((relation) => {
                const target = entries.find((e) => e.id === relation.targetId);
                const pressable = !!target;
                return (
                  <Pressable
                    key={`${relation.targetId}-${relation.type}`}
                    accessibilityRole="button"
                    accessibilityLabel={
                      pressable
                        ? `查看关系对象 ${relation.targetName}`
                        : relation.targetName
                    }
                    disabled={!pressable}
                    onPress={() => pressable && openDetail(relation.targetId)}
                    style={({ pressed }) => [
                      styles.relationRow,
                      {
                        backgroundColor: tokens.card,
                        borderColor: tokens.cardBorder,
                        opacity: pressable && pressed ? 0.7 : 1,
                      },
                    ]}
                  >
                    <View style={styles.relationMain}>
                      <Text style={[styles.relationName, { color: tokens.text }]} numberOfLines={1}>
                        {relation.targetName}
                      </Text>
                      {relation.type ? (
                        <Text
                          style={[styles.relationType, { color: tokens.accentText }]}
                          numberOfLines={1}
                        >
                          {relation.type}
                        </Text>
                      ) : null}
                      {relation.description ? (
                        <Text
                          style={[styles.relationDesc, { color: tokens.muted }]}
                          numberOfLines={2}
                        >
                          {relation.description}
                        </Text>
                      ) : null}
                    </View>
                    {pressable ? (
                      <AppIcon name="chevronRight" size={16} color={tokens.faint} />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        <View style={styles.block}>
          <Text style={[styles.blockTitle, { color: tokens.textSoft }]}>
            {isCharacter ? "首次出场 / 关联章节" : "关联章节"}
          </Text>
          {chapterLabels.length > 0 ? (
            <View style={styles.chipRow}>
              {chapterLabels.map((title) => (
                <View key={title} style={[styles.chapterChip, { backgroundColor: tokens.track }]}>
                  <Text style={[styles.chapterChipText, { color: tokens.textSoft }]} numberOfLines={1}>
                    {title}
                  </Text>
                </View>
              ))}
            </View>
          ) : (
            <Text style={[styles.detailLine, { color: tokens.faint }]}>暂无关联章节信息</Text>
          )}
        </View>

        <View style={styles.readonlyNote}>
          <AppIcon name="lock" size={13} color={tokens.faint} />
          <Text style={[styles.readonlyText, { color: tokens.faint }]}>
            手机端为只读快照，修改请回到电脑端「本书资料」。
          </Text>
        </View>

      </View>
    );
  };

  const renderDetailFooter = (entry: CompanionEntry) => {
    if (mode === "reader" && !currentChapter) return null;
    return (
      <View style={[styles.detailFooter, { borderTopColor: tokens.separator }]}>
        {mode === "reader" && currentChapter ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`在正文中定位 ${entry.name}`}
            onPress={() => onLocateEntry?.(entry)}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <AppIcon name="focus" size={16} color={tokens.onAccent} />
            <Text style={[styles.primaryButtonText, { color: tokens.onAccent }]}>
              定位到本章
            </Text>
          </Pressable>
        ) : null}
        {mode === "editor" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`把 ${entry.name} 提及到正文`}
            onPress={() => onMention?.(entry.name)}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <AppIcon name="edit" size={16} color={tokens.onAccent} />
            <Text style={[styles.primaryButtonText, { color: tokens.onAccent }]}>
              提及到正文
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  const renderList = () => {
    if (!data) {
      return (
        <View style={styles.emptyWrap}>
          <AppIcon name="book-open" size={34} color={tokens.faint} />
          <Text style={[styles.emptyTitle, { color: tokens.text }]}>尚未同步电脑设定</Text>
          <Text style={[styles.emptyHint, { color: tokens.muted }]}>
            在电脑端工作台打开一次小说并更新手机快照后，设定会同步到这里。
          </Text>
          {onOpenSyncCenter ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="去同步中心"
              onPress={onOpenSyncCenter}
              style={({ pressed }) => [
                styles.secondaryButton,
                { borderColor: tokens.cardBorderStrong, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <Text style={[styles.secondaryButtonText, { color: tokens.accentText }]}>
                去同步中心
              </Text>
            </Pressable>
          ) : null}
        </View>
      );
    }

    if (entries.length === 0) {
      return (
        <View style={styles.emptyWrap}>
          <AppIcon name="book-open" size={34} color={tokens.faint} />
          <Text style={[styles.emptyTitle, { color: tokens.text }]}>这本小说还没有设定</Text>
          <Text style={[styles.emptyHint, { color: tokens.muted }]}>
            电脑端「本书资料」中新增人物、地点、世界观或时间线后，同步快照即可查看。
          </Text>
        </View>
      );
    }

    if (query.trim()) {
      return (
        <View style={styles.listWrap}>
          {searchResults.length === 0 ? (
            <Text style={[styles.noResult, { color: tokens.muted }]}>
              没有找到与“{query.trim()}”相关的设定
            </Text>
          ) : (
            searchResults.map(renderEntryRow)
          )}
        </View>
      );
    }

    if (!grouped) return null;
    const showOthers = tab !== "all" || othersExpanded;
    return (
      <View style={styles.listWrap}>
        {mode === "editor" && currentEntries.length > 0 ? (
          <View style={styles.castBlock}>
            <Text style={[styles.blockTitle, { color: tokens.textSoft }]}>
              当前章节出场设定
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.castChips}
            >
              {currentEntries.map((entry) => (
                <Pressable
                  key={`cast-${entry.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`查看本章出场的${entry.name}`}
                  onPress={() => openDetail(entry.id)}
                  style={({ pressed }) => [
                    styles.castChip,
                    {
                      backgroundColor: tokens.accentSoft,
                      borderColor: tokens.cardBorderStrong,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.castChipText, { color: tokens.accentText }]} numberOfLines={1}>
                    {entry.name}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}

        {grouped.current.length > 0 ? (
          renderSection(
            currentChapter && chapterTitle
              ? `本章出场 · ${chapterTitle}`
              : "本章出场",
            grouped.current,
          )
        ) : null}

        {tab === "all" && grouped.others.length > 0 && !othersExpanded ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`查看全书其他 ${grouped.others.length} 条设定`}
            onPress={() => setOthersExpanded(true)}
            style={({ pressed }) => [
              styles.expandButton,
              { borderColor: tokens.cardBorderStrong, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Text style={[styles.expandText, { color: tokens.accentText }]}>
              查看全书其他 {grouped.others.length} 条
            </Text>
            <AppIcon name="chevronDown" size={15} color={tokens.accentText} />
          </Pressable>
        ) : null}

        {showOthers && grouped.others.length > 0
          ? renderSection(
              tab === "all" ? "全书其他" : `${COMPANION_KIND_LABEL[tab]} · 其他`,
              grouped.others,
            )
          : null}

        {tab === "all" && othersExpanded && grouped.others.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="收起全书其他设定"
            onPress={() => setOthersExpanded(false)}
            style={({ pressed }) => [styles.collapseButton, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Text style={[styles.collapseText, { color: tokens.muted }]}>收起</Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={onClose}
      accessibilityLabel="设定速查"
      maxHeightRatio={0.88}
      keyboardAware
    >
      <View style={styles.sheetHead}>
        <View style={styles.sheetHeadText}>
          <Text style={[styles.sheetTitle, { color: tokens.text }]}>设定速查</Text>
          {chapterTitle && currentChapter ? (
            <Text style={[styles.sheetSub, { color: tokens.muted }]} numberOfLines={1}>
              {chapterTitle}
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭设定速查"
          onPress={onClose}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.6 : 1 }]}
        >
          <AppIcon name="close" size={20} color={tokens.muted} />
        </Pressable>
      </View>

      {detailEntry ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={detailStack.length > 1 ? "返回原条目" : "返回列表"}
            onPress={backDetail}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={({ pressed }) => [styles.backRow, { opacity: pressed ? 0.6 : 1 }]}
          >
            <AppIcon name="back" size={16} color={tokens.accentText} />
            <Text style={[styles.backText, { color: tokens.accentText }]}>
              {detailStack.length > 1 ? "返回原条目" : "返回列表"}
            </Text>
          </Pressable>
        <ScrollView
          style={styles.detailScroll}
          contentContainerStyle={styles.detailScrollContent}
          showsVerticalScrollIndicator={false}
        >
          {renderDetail(detailEntry)}
        </ScrollView>
        {renderDetailFooter(detailEntry)}
        </>
      ) : (
        <>
          {data ? (
            <View style={styles.statusBlock}>
              {updatePending ? (
                ackConfirm ? (
                  <View
                    style={[
                      styles.ackConfirm,
                      {
                        backgroundColor: tokens.warnSoft,
                        borderColor: tokens.cardBorderStrong,
                      },
                    ]}
                  >
                    <Text style={[styles.ackTitle, { color: tokens.warn }]}>
                      确认更新只读快照？
                    </Text>
                    <Text style={[styles.ackMessage, { color: tokens.textSoft }]}>
                      只会用电脑端最新设定替换本机缓存，不会改动正文、草稿或本机批注。
                    </Text>
                    <View style={styles.ackActions}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="取消更新"
                        onPress={() => setAckIntent(null)}
                        style={({ pressed }) => [
                          styles.ackCancel,
                          { borderColor: tokens.cardBorderStrong, opacity: pressed ? 0.7 : 1 },
                        ]}
                      >
                        <Text style={[styles.ackCancelText, { color: tokens.textSoft }]}>
                          取消
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="确认更新快照"
                        onPress={() => {
                          if (ackConfirm && ackIntent) onConfirmAck?.(ackIntent.generatedAt);
                          setAckIntent(null);
                          setConfirmationReset(false);
                        }}
                        style={({ pressed }) => [
                          styles.ackConfirmButton,
                          { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
                        ]}
                      >
                        <Text style={[styles.ackConfirmText, { color: tokens.onAccent }]}>
                          更新
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`电脑设定有更新${changeCount > 0 ? `，${changeCount} 项` : ""}，点击更新`}
                    onPress={() => {
                      if (data) setAckIntent({ data, generatedAt, snapshotIdentity });
                      setConfirmationReset(false);
                    }}
                    style={({ pressed }) => [
                      styles.updateBanner,
                      {
                        backgroundColor: tokens.warnSoft,
                        borderColor: tokens.cardBorderStrong,
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <AppIcon name="refresh" size={15} color={tokens.warn} />
                    <Text style={[styles.updateText, { color: tokens.warn }]} numberOfLines={1}>
                      {confirmationReset ? "快照已变化，请重新确认" : "电脑设定有更新"}
                      {!confirmationReset && changeCount > 0 ? `（${changeCount} 项）` : ""}
                    </Text>
                    <View style={[styles.updateButton, { backgroundColor: tokens.warn }]}>
                      <Text style={[styles.updateButtonText, { color: tokens.onAccent }]}>
                        更新
                      </Text>
                    </View>
                  </Pressable>
                )
              ) : (
                <View style={styles.syncRow}>
                  <View style={[styles.syncDot, { backgroundColor: tokens.ok }]} />
                  <Text style={[styles.syncText, { color: tokens.textSoft }]} numberOfLines={1}>
                    已同步电脑设定
                    {generatedAt > 0 ? ` · ${formatCompanionTime(generatedAt)}` : ""}
                    {" · 离线可用"}
                  </Text>
                </View>
              )}
              <Text style={[styles.countLine, { color: tokens.muted }]} numberOfLines={1}>
                人物 {counts.character} / 地点 {counts.location} / 世界观 {counts.worldview} / 时间线{" "}
                {counts.timeline}
              </Text>
            </View>
          ) : null}

          <View
            style={[styles.searchBox, { backgroundColor: tokens.searchFace, borderColor: tokens.cardBorder }]}
          >
            <AppIcon name="search" size={16} color={tokens.muted} />
            <TextInputShim
              value={query}
              onChangeText={setQuery}
              placeholder="搜索名称、别名、简介…"
              placeholderColor={tokens.faint}
              textColor={tokens.text}
            />
          </View>

          <View
            accessibilityLabel="设定分类"
            style={styles.tabs}
          >
            {COMPANION_KINDS.map((kind) => {
              const selected = tab === kind;
              const ink = selected ? tokens.onAccent : tokens.textSoft;
              return (
                <Pressable
                  key={kind}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${COMPANION_KIND_LABEL[kind]}，${counts[kind]} 条`}
                  onPress={() => {
                    setTab(selected ? "all" : kind);
                    setOthersExpanded(false);
                  }}
                  style={({ pressed }) => [styles.tabButton, {
                    backgroundColor: selected ? tokens.accentFill : tokens.track,
                    borderColor: selected ? tokens.accentFill : tokens.cardBorder,
                    opacity: pressed ? 0.78 : 1,
                  }]}
                >
                  <AppIcon name={categoryIcon[kind]} size={14} color={ink} />
                  <Text style={[styles.tabText, { color: ink }]}>{COMPANION_KIND_LABEL[kind]}</Text>
                  <Text style={[styles.tabCount, { color: ink }]}>{counts[kind]}</Text>
                </Pressable>
              );
            })}
            {tab !== "all" ? (
              <Pressable accessibilityRole="button" accessibilityLabel="返回本章总览"
                onPress={() => { setTab("all"); setOthersExpanded(false); }}
                style={({ pressed }) => [styles.tabButton, {
                  borderColor: tokens.cardBorder, backgroundColor: tokens.track, opacity: pressed ? 0.78 : 1,
                }]}>
                <Text style={[styles.tabText, { color: tokens.textSoft }]}>本章总览</Text>
              </Pressable>
            ) : null}
          </View>

          <ScrollView
            style={styles.listScroll}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {renderList()}
          </ScrollView>
        </>
      )}
    </BottomSheet>
  );
}

// 单独包一层 TextInput，统一无障碍与样式。
function TextInputShim({
  value,
  onChangeText,
  placeholder,
  placeholderColor,
  textColor,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  placeholderColor: string;
  textColor: string;
}) {
  return (
    <RNTextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={placeholderColor}
      accessibilityLabel="搜索设定"
      accessibilityRole="search"
      style={[styles.searchInput, { color: textColor }]}
      underlineColorAndroid="transparent"
      returnKeyType="search"
    />
  );
}

const styles = StyleSheet.create({
  sheetHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.sm,
    paddingBottom: space.sm,
  },
  sheetHeadText: { flex: 1, minWidth: 0 },
  sheetTitle: { fontSize: font.section, fontWeight: "700" },
  sheetSub: { marginTop: 2, fontSize: font.label },
  closeButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },

  statusBlock: { gap: 4, marginBottom: space.sm },
  syncRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24 },
  syncDot: { width: 7, height: 7, borderRadius: 4 },
  syncText: { flex: 1, minWidth: 0, fontSize: font.label },
  countLine: { fontSize: font.label, paddingLeft: 13 },
  updateBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  updateText: { flex: 1, minWidth: 0, fontSize: font.meta, fontWeight: "600" },
  updateButton: {
    minHeight: 32,
    paddingHorizontal: space.md,
    borderRadius: radius.chip,
    alignItems: "center",
    justifyContent: "center",
  },
  updateButtonText: { fontSize: font.label, fontWeight: "700" },
  ackConfirm: {
    gap: 8,
    padding: space.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  ackTitle: { fontSize: font.meta, fontWeight: "700" },
  ackMessage: { fontSize: font.label, lineHeight: 18 },
  ackActions: { flexDirection: "row", gap: 8, marginTop: 2 },
  ackCancel: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  ackCancelText: { fontSize: font.body, fontWeight: "600" },
  ackConfirmButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  ackConfirmText: { fontSize: font.body, fontWeight: "700" },

  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: space.sm,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: font.meta, paddingVertical: 8 },
  tabs: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    marginBottom: space.sm,
  },
  tabButton: {
    minHeight: 44,
    paddingHorizontal: 13,
    borderWidth: 1,
    borderRadius: radius.chip,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  tabText: { fontSize: 12, fontWeight: "700" },
  tabCount: { fontSize: 12, fontWeight: "700", opacity: 0.75 },

  listScroll: { maxHeight: 460 },
  listContent: { paddingBottom: space.xl, gap: space.sm },
  listWrap: { gap: space.sm, paddingBottom: space.xl },
  section: { gap: 8, marginTop: space.xs },
  sectionHeading: { flexDirection: "row", alignItems: "center", gap: 7, marginHorizontal: 2 },
  sectionTitle: { flexShrink: 1, fontSize: 11.5, fontWeight: "800" },
  sectionRule: { flex: 1, minWidth: 12, height: StyleSheet.hairlineWidth },
  entryCard: {
    borderWidth: 1,
    borderRadius: radius.row,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 5,
  },
  entryHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  kindTag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
  },
  kindTagText: { fontSize: font.tab, fontWeight: "700" },
  entryName: { flex: 1, minWidth: 0, fontSize: 14, fontWeight: "800" },
  entryMeta: { flex: 1, fontSize: 11, lineHeight: 17 },
  currentTag: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.chip, borderWidth: 1 },
  currentTagText: { fontSize: 10, fontWeight: "800" },
  entrySummary: { fontSize: font.meta, lineHeight: 19 },
  entryAliases: { fontSize: font.label, lineHeight: 17 },

  expandButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: "dashed",
  },
  expandText: { fontSize: font.meta, fontWeight: "600" },
  collapseButton: { minHeight: 40, alignItems: "center", justifyContent: "center" },
  collapseText: { fontSize: font.label, fontWeight: "600" },

  castBlock: { gap: 6, marginBottom: space.sm },
  castChips: { gap: 8, paddingVertical: 2 },
  castChip: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    maxWidth: 180,
  },
  castChipText: { fontSize: font.label, fontWeight: "600" },

  emptyWrap: { alignItems: "center", paddingVertical: space.xxl, gap: 10, paddingHorizontal: space.xl },
  emptyTitle: { fontSize: font.title, fontWeight: "700" },
  emptyHint: { fontSize: font.meta, lineHeight: 20, textAlign: "center" },
  secondaryButton: {
    minHeight: 44,
    paddingHorizontal: space.xl,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  secondaryButtonText: { fontSize: font.body, fontWeight: "700" },
  noResult: { fontSize: font.meta, textAlign: "center", paddingVertical: space.xl },

  detailScroll: { flexShrink: 1, minHeight: 0 },
  detailFooter: { flexShrink: 0, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  detailScrollContent: { paddingBottom: space.xl },
  backRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
    paddingRight: space.md,
  },
  backText: { fontSize: font.meta, fontWeight: "600" },
  detailWrap: { gap: space.md, paddingTop: 2 },
  detailHead: { gap: 8 },
  detailTitleRow: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  detailName: { flex: 1, minWidth: 160, fontSize: font.section, fontWeight: "700" },
  detailLine: { fontSize: font.meta, lineHeight: 20 },
  detailBody: { fontSize: font.reading, lineHeight: 24 },
  block: { gap: 8 },
  blockTitle: { fontSize: font.label, fontWeight: "700" },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  aliasChip: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: radius.chip },
  aliasChipText: { fontSize: font.label, fontWeight: "600" },
  chapterChip: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: radius.chip, maxWidth: 220 },
  chapterChipText: { fontSize: font.label, fontWeight: "600" },
  relationList: { gap: 8 },
  relationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    padding: space.md,
  },
  relationMain: { flex: 1, minWidth: 0, gap: 3 },
  relationName: { fontSize: font.body, fontWeight: "700" },
  relationType: { fontSize: font.label, fontWeight: "700" },
  relationDesc: { fontSize: font.label, lineHeight: 18 },
  readonlyNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    padding: 10,
    borderRadius: radius.control,
    backgroundColor: "transparent",
  },
  readonlyText: { flex: 1, fontSize: font.label, lineHeight: 18 },
  primaryButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: radius.control,
  },
  primaryButtonText: { fontSize: font.body, fontWeight: "700" },
});
