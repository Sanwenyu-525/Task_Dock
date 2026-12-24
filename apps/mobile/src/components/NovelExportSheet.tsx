// 摘录导出与分享面板（v1.9）：展示 Markdown 预览、章数 / 摘录数 / 想法统计；
// 底部两等宽按钮「复制 Markdown」/「系统分享」，空态禁用并提示「本书还没有摘录」。
// 纯展示组件：剪贴板与系统分享由调用方（阅读页）执行，失败只 toast 不抛错。
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";

import type { NovelExportData } from "../lib/novelExport";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { BottomSheet } from "./BottomSheet";
import { AppIcon } from "./icons/AppIcon";

export function NovelExportSheet({
  visible,
  bookName,
  data,
  onCopy,
  onShare,
  onClose,
}: {
  visible: boolean;
  bookName: string;
  data: NovelExportData;
  onCopy: () => void;
  onShare: () => void;
  onClose: () => void;
}) {
  const { tokens } = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const previewMaxHeight = Math.max(160, Math.round(windowHeight * 0.86) - 320);
  const disabled = data.empty;

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={onClose}
      maxHeightRatio={0.86}
      accessibilityLabel="导出摘录与想法"
    >
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text accessibilityRole="header" style={[styles.title, { color: tokens.text }]}>
            导出摘录与想法
          </Text>
          <Text style={[styles.subtitle, { color: tokens.muted }]} numberOfLines={1}>
            {bookName} · Markdown 预览
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭导出面板"
          onPress={onClose}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.6 : 1 }]}
        >
          <AppIcon name="close" size={20} color={tokens.muted} />
        </Pressable>
      </View>

      {data.empty ? (
        <View style={styles.empty} accessibilityLabel="本书还没有可导出的摘录">
          <View style={[styles.emptyOrb, { backgroundColor: tokens.accentSoft }]}>
            <AppIcon name="download" size={22} color={tokens.accentText} />
          </View>
          <Text style={[styles.emptyTitle, { color: tokens.text }]}>本书还没有摘录</Text>
          <Text style={[styles.emptyHint, { color: tokens.muted }]}>
            回到正文点任意段落摘录原文或写下想法，导出的内容会按章节自动整理成 Markdown。
          </Text>
        </View>
      ) : (
        <>
          <View style={styles.statsRow}>
            <View style={[styles.statChip, { backgroundColor: tokens.accentSoft }]}>
              <Text style={[styles.statText, { color: tokens.accentText }]}>{data.chapters} 章</Text>
            </View>
            <View style={[styles.statChip, { backgroundColor: tokens.accentSoft }]}>
              <Text style={[styles.statText, { color: tokens.accentText }]}>
                {data.excerpts} 条摘录
              </Text>
            </View>
            <View style={[styles.statChip, { backgroundColor: tokens.track }]}>
              <Text style={[styles.statText, { color: tokens.textSoft }]}>{data.notes} 条想法</Text>
            </View>
          </View>
          <ScrollView
            style={{ maxHeight: previewMaxHeight, flexShrink: 1 }}
            contentContainerStyle={[
              styles.preview,
              { backgroundColor: tokens.track, borderColor: tokens.cardBorder },
            ]}
            showsVerticalScrollIndicator
          >
            <Text selectable style={[styles.previewText, { color: tokens.textSoft }]}>
              {data.markdown}
            </Text>
          </ScrollView>
          <View style={styles.hintRow}>
            <AppIcon name="info" size={13} color={tokens.faint} />
            <Text style={[styles.hintText, { color: tokens.muted }]}>
              导出只读本机摘录与想法，不会修改原稿或同步到电脑。
            </Text>
          </View>
        </>
      )}

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="复制 Markdown"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onCopy}
          style={({ pressed }) => [
            styles.actionButton,
            {
              backgroundColor: disabled ? tokens.track : tokens.accentFill,
              opacity: disabled ? 0.6 : pressed ? 0.85 : 1,
            },
          ]}
        >
          <Text style={[styles.actionText, { color: disabled ? tokens.muted : tokens.onAccent }]}>
            复制 Markdown
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="系统分享"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onShare}
          style={({ pressed }) => [
            styles.actionButton,
            styles.secondaryButton,
            {
              backgroundColor: tokens.card,
              borderColor: tokens.cardBorderStrong,
              opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
            },
          ]}
        >
          <Text style={[styles.actionText, { color: disabled ? tokens.muted : tokens.textSoft }]}>
            系统分享
          </Text>
        </Pressable>
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingLeft: 2,
    paddingBottom: space.sm,
  },
  headText: { flex: 1, minWidth: 0 },
  title: { fontSize: font.section, fontWeight: "700" },
  subtitle: { marginTop: 2, fontSize: font.label },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  statsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.sm,
    marginTop: space.xs,
    marginBottom: space.sm,
  },
  statChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.chip },
  statText: { fontSize: font.label, fontWeight: "600", fontVariant: ["tabular-nums"] },
  preview: {
    padding: space.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.control,
  },
  previewText: { fontSize: font.label, lineHeight: 20 },
  hintRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: space.sm,
    paddingHorizontal: 2,
  },
  hintText: { flex: 1, minWidth: 0, fontSize: font.label, lineHeight: 18 },
  empty: {
    alignItems: "center",
    paddingHorizontal: 18,
    paddingTop: 28,
    paddingBottom: 30,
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
    maxWidth: 260,
    fontSize: font.meta,
    lineHeight: 21,
    textAlign: "center",
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: space.md,
  },
  actionButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryButton: { borderWidth: StyleSheet.hairlineWidth },
  actionText: { fontSize: font.body, fontWeight: "700" },
});