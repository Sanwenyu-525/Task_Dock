// 目录抽屉「书签」页签的列表（纯展示）：按章节顺序展示章节、章内位置百分比与时间；
// 空态提示「还没有书签」；点条目由调用方跳回该章并恢复章内位置；删除按钮独立 44dp 可点区，由调用方二次确认。
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { NovelBookmarkListEntry } from "../lib/novelBookmarks";
import { formatChapterNo, formatNovelUpdatedAt } from "../lib/novelFormat";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { AppIcon } from "./icons/AppIcon";

export function NovelBookmarksList({
  entries,
  now,
  busy = false,
  onJump,
  onAskDelete,
}: {
  entries: NovelBookmarkListEntry[];
  now: number;
  busy?: boolean;
  onJump: (entry: NovelBookmarkListEntry) => void;
  onAskDelete: (entry: NovelBookmarkListEntry) => void;
}) {
  const { tokens } = useTheme();

  if (entries.length === 0) {
    return (
      <View style={styles.empty} accessibilityLabel="还没有书签">
        <View style={[styles.emptyOrb, { backgroundColor: tokens.accentSoft }]}>
          <AppIcon name="star" size={22} color={tokens.accentText} />
        </View>
        <Text style={[styles.emptyTitle, { color: tokens.text }]}>还没有书签</Text>
        <Text style={[styles.emptyHint, { color: tokens.muted }]}>
          阅读时点底栏的书签按钮，记下这一章的位置，下次从这里继续读。
        </Text>
      </View>
    );
  }

  return (
    <View>
      <View style={styles.hintRow}>
        <AppIcon name="info" size={13} color={tokens.faint} />
        <Text style={[styles.hintText, { color: tokens.muted }]}>
          仅本机书签，点击可续读该位置。
        </Text>
      </View>
      {entries.map((entry) => {
        const time = formatNovelUpdatedAt(entry.savedAt, now);
        const meta = time ? `${time} 标记` : "已标记";
        return (
          <View
            key={entry.chapterId}
            style={[styles.row, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`跳回${formatChapterNo(entry.chapterNo)} ${entry.chapterTitle}，位置 ${entry.percentText}`}
              disabled={busy}
              accessibilityState={{ disabled: busy }}
              onPress={() => { if (!busy) onJump(entry); }}
              style={({ pressed }) => [styles.main, { opacity: pressed ? 0.7 : 1 }]}
            >
              <Text style={[styles.chapterTitle, { color: tokens.text }]} numberOfLines={1}>
                {formatChapterNo(entry.chapterNo)} · {entry.chapterTitle}
              </Text>
              <View style={styles.metaRow}>
                <View style={[styles.percentTag, { backgroundColor: tokens.accentSoft }]}>
                  <AppIcon name="star" size={13} color={tokens.accentText} />
                  <Text style={[styles.percentText, { color: tokens.accentText }]}>
                    位置 {entry.percentText}
                  </Text>
                </View>
                <Text style={[styles.meta, { color: tokens.muted }]} numberOfLines={1}>
                  {meta}
                </Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="删除这条书签"
              disabled={busy}
              accessibilityState={{ disabled: busy }}
              onPress={() => { if (!busy) onAskDelete(entry); }}
              style={({ pressed }) => [styles.deleteButton, { opacity: busy ? 0.5 : pressed ? 0.55 : 1 }]}
            >
              <AppIcon name="delete" size={16} color={tokens.muted} />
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
    borderRadius: radius.row,
  },
  main: {
    flex: 1,
    minWidth: 0,
    gap: 6,
    paddingLeft: space.md,
    paddingRight: space.xs,
    paddingVertical: 11,
  },
  chapterTitle: { fontSize: font.meta, fontWeight: "600" },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  percentTag: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.chip },
  percentText: { fontSize: font.tab, fontWeight: "600" },
  meta: { fontSize: font.tab },
  deleteButton: {
    width: 44,
    minHeight: 44,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
  },
});