// 卷章目录列表：内嵌目录页与阅读页的「目录抽屉」共用同一份渲染，
// 保证两处的分组、序号、字数与「上次读到 / 当前」标记完全一致。
// 纯展示组件：只读数据，不读写数据库，章节顺序由调用方保证（先卷内、后未分卷）。
import { useRef } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";

import type { NovelChapterMeta, NovelVolumeMeta } from "../db/novels";
import { countNovelDraftWords, type NovelEditDraft } from "../lib/novelEditDrafts";
import { formatChapterNo, formatChapterOrdinal, formatNovelWords } from "../lib/novelFormat";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { AppIcon } from "./icons/AppIcon";

interface VolumeGroup {
  key: string;
  title: string;
  chapters: NovelChapterMeta[];
}

export function NovelChapterList({
  volumes,
  chapters,
  currentId = null,
  lastReadId = null,
  compact = false,
  drafts,
  onOpen,
  onCurrentChapterLayout,
}: {
  volumes: NovelVolumeMeta[];
  chapters: NovelChapterMeta[];
  /** 当前正在读的章节（抽屉里高亮）；目录页不传 */
  currentId?: string | null;
  /** 上次读到的章节（目录页打「上次读到」标签）；与 currentId 相同则不显示 */
  lastReadId?: string | null;
  /** 紧凑模式（阅读页抽屉）：去掉卡片边框、行高更矮、当前章节浅蓝底 */
  compact?: boolean;
  /** 本机草稿：chapterId → 草稿；草稿章显示草稿标题与暖色「草稿」标签，不再叠加「上次读到」 */
  drafts?: Record<string, NovelEditDraft>;
  onOpen: (chapterId: string) => void;
  /** Exact visually measured current row relative to the containing ScrollView content. */
  onCurrentChapterLayout?: (top: number, height: number) => void;
}) {
  const { tokens } = useTheme();

  // 目录顺序：章节已按卷 sort_order → 章 sort_order 排好；卷内按 volumeId 归组，未分卷/已删卷的章排最后。
  const volumeIds = new Set(volumes.map((volume) => volume.id));
  const groups: VolumeGroup[] = volumes.map((volume) => ({
    key: volume.id,
    title: volume.title,
    chapters: chapters.filter((chapter) => chapter.volumeId === volume.id),
  }));
  const loose = chapters.filter(
    (chapter) => !chapter.volumeId || !volumeIds.has(chapter.volumeId),
  );
  if (loose.length > 0) {
    groups.push({ key: "__loose__", title: "未分卷", chapters: loose });
  }

  // 章节序号跨卷连续：按 chapters 原始顺序编号，而不是按分组后的局部顺序。
  const ordinalOf = new Map(chapters.map((chapter, index) => [chapter.id, index + 1]));
  const currentGroupKey = groups.find(group => group.chapters.some(chapter => chapter.id === currentId))?.key;
  const layoutOwner = JSON.stringify([currentId, currentGroupKey]);
  const layoutRef = useRef<{ owner: string; root?: number; section?: number; body?: number; row?: number; height?: number }>({ owner: layoutOwner });
  if (layoutRef.current.owner !== layoutOwner) layoutRef.current = { owner: layoutOwner };
  const measure = (part: "root" | "section" | "body" | "row", { nativeEvent }: LayoutChangeEvent) => {
    if (!onCurrentChapterLayout || !currentGroupKey || layoutRef.current.owner !== layoutOwner) return;
    const { y, height } = nativeEvent.layout;
    if (!Number.isFinite(y)) return;
    const layout = layoutRef.current;
    layout[part] = y;
    if (part === "row") layout.height = height;
    // Each onLayout y is relative to its immediate parent, not the scroll
    // content. Section and card offsets matter for later volumes.
    if (layout.root !== undefined && layout.section !== undefined && layout.body !== undefined && layout.row !== undefined &&
        layout.height !== undefined && Number.isFinite(layout.height) && layout.height > 0) {
      onCurrentChapterLayout(layout.root + layout.section + layout.body + layout.row, layout.height);
    }
  };

  return (
    <View onLayout={onCurrentChapterLayout ? event => measure("root", event) : undefined}>
      {groups.map((group, groupIndex) => (
        <View
          key={group.key}
          onLayout={onCurrentChapterLayout && group.key === currentGroupKey ? event => measure("section", event) : undefined}
          style={[
            styles.section,
            compact ? styles.sectionCompact : null,
            groupIndex === 0 ? styles.sectionFirst : null,
          ]}
        >
          <View
            style={[
              styles.volHead,
              compact ? styles.volHeadCompact : null,
              compact && groupIndex === 0 ? styles.volHeadFirst : null,
            ]}
          >
            <View style={[styles.volBar, { backgroundColor: tokens.accent }]} />
            <Text style={[styles.volTitle, { color: tokens.text }]} numberOfLines={1}>
              {group.title}
            </Text>
            <Text style={[styles.volCount, { color: tokens.muted }]}>{group.chapters.length} 章</Text>
          </View>

          <View
            onLayout={onCurrentChapterLayout && group.key === currentGroupKey ? event => measure("body", event) : undefined}
            style={
              compact
                ? undefined
                : [styles.chapterCard, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]
            }
          >
            {group.chapters.map((chapter, chapterIndex) => {
              const ordinal = ordinalOf.get(chapter.id) ?? chapterIndex + 1;
              const draft = drafts?.[chapter.id];
              const rowTitle = draft?.title ?? chapter.title;
              const isCurrent = currentId === chapter.id;
              const isDraft = Boolean(draft);
              const isLast = lastReadId === chapter.id && !isCurrent && !isDraft;
              const rowWords = draft ? countNovelDraftWords(draft.content) : chapter.wordCount;
              const showSeparator = !compact && chapterIndex > 0;
              return (
                <Pressable
                  key={chapter.id}
                  onLayout={onCurrentChapterLayout && isCurrent ? event => measure("row", event) : undefined}
                  accessibilityRole="button"
                  accessibilityLabel={`${formatChapterNo(ordinal)} ${rowTitle}${
                    isDraft ? "，本机草稿" : isLast ? "，上次读到" : isCurrent ? "，当前章节" : ""
                  }`}
                  accessibilityState={{ selected: isCurrent }}
                  onPress={() => onOpen(chapter.id)}
                  style={({ pressed }) => [
                    styles.row,
                    compact ? styles.rowCompact : null,
                    // 目录抽屉（紧凑模式）当前章节选中行改为直角矩形；非选中行与卡片保持原样
                    compact && isCurrent ? styles.rowCompactCurrent : null,
                    showSeparator ? [styles.rowSeparator, { borderTopColor: tokens.separator }] : null,
                    isCurrent ? { backgroundColor: tokens.accentSoft } : null,
                    pressed ? { opacity: 0.72 } : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.rowNum,
                      { color: isCurrent ? tokens.accentText : tokens.faint },
                    ]}
                  >
                    {formatChapterOrdinal(ordinal)}
                  </Text>
                  <View style={styles.rowMain}>
                    <Text
                      style={[
                        styles.rowName,
                        {
                          color: isCurrent || isLast ? tokens.accentText : tokens.text,
                          fontWeight: isCurrent ? "700" : isLast || isDraft ? "600" : "500",
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {rowTitle}
                    </Text>
                    {isDraft ? (
                      <View style={[styles.tag, { backgroundColor: tokens.warnSoft }]}>
                        <Text style={[styles.tagText, { color: tokens.warn }]}>草稿</Text>
                      </View>
                    ) : null}
                    {isLast ? (
                      <View style={[styles.tag, { backgroundColor: tokens.accentSoft }]}>
                        <Text style={[styles.tagText, { color: tokens.accentText }]}>上次读到</Text>
                      </View>
                    ) : null}
                    {isCurrent ? (
                      <View style={[styles.tag, { backgroundColor: tokens.accentFill }]}>
                        <Text style={[styles.tagText, { color: tokens.onAccent }]}>当前</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={[styles.rowWc, { color: tokens.muted }]}>
                    {formatNovelWords(rowWords)}
                  </Text>
                  <AppIcon name="chevronRight" size={16} color={tokens.faint} />
                </Pressable>
              );
            })}
            {group.chapters.length === 0 ? (
              <Text style={[styles.emptyVolume, { color: tokens.faint }]}>这一卷还没有章节</Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: space.section },
  sectionCompact: { marginTop: space.lg },
  sectionFirst: { marginTop: 0 },
  volHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 2,
    paddingBottom: space.sm,
  },
  volHeadCompact: { paddingHorizontal: 6, paddingTop: 6, paddingBottom: space.sm },
  volHeadFirst: { paddingTop: 2 },
  volBar: { width: 3, height: 14, borderRadius: 2 },
  volTitle: { flex: 1, fontSize: font.body + 0.5, fontWeight: "700" },
  volCount: { fontSize: font.label },
  chapterCard: {
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: 48,
    paddingHorizontal: space.md,
    paddingVertical: 9,
  },
  rowCompact: {
    minHeight: 46,
    borderRadius: radius.control,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  rowCompactCurrent: { borderRadius: 0 },
  rowSeparator: { borderTopWidth: StyleSheet.hairlineWidth },
  rowNum: {
    width: 24,
    fontSize: font.label,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  rowMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  rowName: { flexShrink: 1, fontSize: font.body + 0.5 },
  tag: { borderRadius: radius.chip, paddingHorizontal: 7, paddingVertical: 2 },
  tagText: { fontSize: 11, fontWeight: "700" },
  rowWc: { fontSize: 11.5, fontVariant: ["tabular-nums"] },
  emptyVolume: { fontSize: font.label, paddingHorizontal: space.md, paddingVertical: space.md },
});