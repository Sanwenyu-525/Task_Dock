// 目录抽屉「摘录与想法」页签的列表（纯展示）：按章节顺序展示章节、原文摘录、想法、时间；
// 空态提示「还没有摘录或想法」；原段落已变化的条目保留并标「原段落已变化」。
// 点条目由调用方定位正文段落（stale 时只提示不跳）；删除按钮独立 44dp 可点区，由调用方弹二次确认。
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { NovelAnnotationListEntry } from "../lib/novelAnnotations";
import { formatNovelUpdatedAt } from "../lib/novelFormat";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { AppIcon } from "./icons/AppIcon";

export function NovelNotesList({
  entries,
  now,
  onJump,
  onAskDelete,
  onExport,
}: {
  entries: NovelAnnotationListEntry[];
  /** 时间格式化的「现在」（页面统一取一次，避免每行各自取时） */
  now: number;
  onJump: (entry: NovelAnnotationListEntry) => void;
  onAskDelete: (entry: NovelAnnotationListEntry) => void;
  /** 打开摘录 Markdown 导出面板（v1.9） */
  onExport?: () => void;
}) {
  const { tokens } = useTheme();

  if (entries.length === 0) {
    return (
      <View style={styles.empty} accessibilityLabel="还没有摘录或想法">
        <View style={[styles.emptyOrb, { backgroundColor: tokens.accentSoft }]}>
          <AppIcon name="edit" size={22} color={tokens.accentText} />
        </View>
        <Text style={[styles.emptyTitle, { color: tokens.text }]}>还没有摘录或想法</Text>
        <Text style={[styles.emptyHint, { color: tokens.muted }]}>
          回到正文，点任意段落即可摘录原文，或写下此刻的想法。
        </Text>
      </View>
    );
  }

  return (
    <View>
      <View style={styles.hintRow}>
        <AppIcon name="info" size={13} color={tokens.faint} />
        <Text style={[styles.hintText, { color: tokens.muted }]}>
          摘录与想法只保存在这台手机，不会写回电脑原稿；点条目可定位到正文段落。
        </Text>
        {onExport ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="导出摘录与想法"
            onPress={onExport}
            style={({ pressed }) => [
              styles.exportButton,
              {
                backgroundColor: tokens.card,
                borderColor: tokens.cardBorderStrong,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <AppIcon name="download" size={14} color={tokens.accentText} />
            <Text style={[styles.exportText, { color: tokens.accentText }]}>导出</Text>
          </Pressable>
        ) : null}
      </View>
      {entries.map((entry) => {
        const time = formatNovelUpdatedAt(entry.savedAt, now);
        const meta = `${entry.note ? "摘录与想法" : "仅摘录"}${time ? ` · ${time}` : ""}`;
        return (
          <View
            key={`${entry.chapterId}-${entry.paraIndex}`}
            style={[
              styles.row,
              { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`定位到第 ${entry.paraIndex + 1} 段摘录${
                entry.stale ? "，原段落已变化" : ""
              }`}
              onPress={() => onJump(entry)}
              style={({ pressed }) => [styles.main, { opacity: pressed ? 0.7 : 1 }]}
            >
              <View style={styles.locRow}>
                <Text style={[styles.locText, { color: tokens.muted }]} numberOfLines={1}>
                  <Text style={{ fontWeight: "600", color: tokens.textSoft }}>
                    {`第 ${entry.chapterNo} 章 · ${entry.chapterTitle}`}
                  </Text>
                </Text>
                {entry.stale ? (
                  <View style={[styles.staleTag, { backgroundColor: tokens.warnSoft }]}>
                    <Text style={[styles.staleText, { color: tokens.warn }]}>原段落已变化</Text>
                  </View>
                ) : null}
              </View>
              <Text
                style={[styles.quote, { color: tokens.text }]}
                numberOfLines={2}
              >
                {`“${entry.excerpt}”`}
              </Text>
              {entry.note ? (
                <Text
                  style={[
                    styles.thought,
                    { color: tokens.textSoft, borderLeftColor: tokens.accentFill },
                  ]}
                  numberOfLines={2}
                >
                  {entry.note}
                </Text>
              ) : null}
              <Text style={[styles.meta, { color: tokens.muted }]}>{meta}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="删除这条摘录与想法"
              onPress={() => onAskDelete(entry)}
              style={({ pressed }) => [styles.deleteButton, { opacity: pressed ? 0.55 : 1 }]}
            >
              <Text style={[styles.deleteText, { color: tokens.muted }]}>删除</Text>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  hintRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    paddingHorizontal: 4,
    paddingTop: space.xs,
    paddingBottom: 10,
  },
  hintText: { flex: 1, minWidth: 0, fontSize: font.label, lineHeight: 18 },
  exportButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    minHeight: 44,
    paddingHorizontal: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.control,
  },
  exportText: { fontSize: font.label, fontWeight: "600" },
  empty: {
    alignItems: "center",
    paddingHorizontal: 18,
    paddingTop: 40,
    paddingBottom: space.section,
  },
  emptyOrb: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: { marginTop: space.sm, fontSize: font.body, fontWeight: "700" },
  emptyHint: {
    marginTop: 5,
    maxWidth: 250,
    fontSize: font.meta,
    lineHeight: 21,
    textAlign: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: space.xs,
    marginBottom: 10,
    paddingRight: space.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
  },
  main: {
    flex: 1,
    minWidth: 0,
    gap: 5,
    paddingLeft: space.md,
    paddingRight: space.xs,
    paddingVertical: 9,
  },
  locRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  locText: { maxWidth: "100%", fontSize: font.label },
  staleTag: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.chip },
  staleText: { fontSize: font.tab, fontWeight: "600" },
  quote: { fontSize: font.meta, lineHeight: 21 },
  thought: {
    paddingLeft: 7,
    borderLeftWidth: 2,
    fontSize: font.label,
    lineHeight: 19,
  },
  meta: { fontSize: font.tab },
  deleteButton: {
    width: 44,
    minHeight: 44,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
  },
  deleteText: { fontSize: font.label },
});