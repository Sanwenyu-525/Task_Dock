// 书架顶部“从电脑继续”紧凑卡（I）。
// 电脑章节已删除时只提示、不跳转；本机位置更新时先弹二选一，绝不静默覆盖。

import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AppIcon } from "../components/icons/AppIcon";
import { BottomSheet } from "../components/BottomSheet";
import { useTheme } from "../theme/ThemeProvider";
import type { LocalNovelProgress } from "../db/novelProgress";
import {
  chapterExists,
  formatHandoffClock,
  formatHandoffLocation,
  formatHandoffTime,
  parseCompanionHandoff,
  resolveHandoffView,
  type CompanionHandoff,
  type HandoffProgress,
} from "../lib/novelHandoff";
import type { PendingHandoffTarget } from "../lib/novelHandoffLaunch";

interface PaperPalette {
  card: string;
  border: string;
  ink: string;
  sub: string;
  faint: string;
  accent: string;
  accentText: string;
  accentSoft: string;
  warnBg: string;
  warnBorder: string;
  warnText: string;
  cacheBg: string;
  cacheBorder: string;
  cacheText: string;
  optionBg: string;
  selectedBorder: string;
}

function paperPalette(scheme: "light" | "dark"): PaperPalette {
  if (scheme === "dark") {
    return {
      card: "#241d12",
      border: "#3b3020",
      ink: "#f4e8d0",
      sub: "#c4b18d",
      faint: "#9c8a68",
      accent: "#a5b4fc",
      accentText: "#1f2440",
      accentSoft: "#2c2a44",
      warnBg: "#332414",
      warnBorder: "#5a3d1d",
      warnText: "#f0c383",
      cacheBg: "#2d2517",
      cacheBorder: "#4a3c27",
      cacheText: "#d8bd8a",
      optionBg: "#211a10",
      selectedBorder: "#818cf8",
    };
  }
  return {
    card: "#fffdf7",
    border: "#e7dcc6",
    ink: "#33281a",
    sub: "#8a7859",
    faint: "#a08d6c",
    accent: "#4f46e5",
    accentText: "#ffffff",
    accentSoft: "#eef2ff",
    warnBg: "#fdf6ec",
    warnBorder: "#f0ddbd",
    warnText: "#92601a",
    cacheBg: "#fdf3e3",
    cacheBorder: "#f3d3a3",
    cacheText: "#92601a",
    optionBg: "#fffdf7",
    selectedBorder: "#4f46e5",
  };
}

export interface NovelContinueCardProps {
  projectId: string;
  /** 已解析的 handoff；若只传 snapshot，组件会自行解析。 */
  handoff?: CompanionHandoff | null;
  snapshot?: { payload: string; generatedAt?: number } | null;
  localProgress?: LocalNovelProgress | null;
  offline?: boolean;
  /** 最近一次同步时间（通常为 companion.generatedAt），离线时显示 HH:mm。 */
  syncedAt?: number | null;
  now?: number;
  /** 没有电脑进度时是否显示“电脑端暂无进度”一行；默认收起。 */
  showEmpty?: boolean;
  onContinueComputer?: (target: PendingHandoffTarget) => void;
  onStayLocal?: (target: PendingHandoffTarget) => void;
  onDismiss?: () => void;
}

function toTarget(
  projectId: string,
  progress: HandoffProgress,
  source: "computer" | "local",
): PendingHandoffTarget {
  return {
    projectId,
    chapterId: progress.chapterId,
    paragraphIndex: progress.paragraphIndex,
    mode: progress.mode,
    source,
  };
}

export function NovelContinueCard({
  projectId,
  handoff: handoffProp,
  snapshot,
  localProgress,
  offline = false,
  syncedAt,
  now = Date.now(),
  showEmpty = false,
  onContinueComputer,
  onStayLocal,
  onDismiss,
}: NovelContinueCardProps) {
  const { scheme } = useTheme();
  const c = paperPalette(scheme);
  const [choiceOpen, setChoiceOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const handoff = useMemo<CompanionHandoff>(() => {
    if (handoffProp) return handoffProp;
    if (snapshot?.payload) {
      try {
        return parseCompanionHandoff(JSON.parse(snapshot.payload));
      } catch {
        return { computer: null, phone: null, chapters: [] };
      }
    }
    return { computer: null, phone: null, chapters: [] };
  }, [handoffProp, snapshot]);

  const effectiveSyncedAt = syncedAt ?? snapshot?.generatedAt ?? null;
  const view = useMemo(
    () =>
      resolveHandoffView({
        handoff,
        now,
        localUpdatedAt: localProgress?.updatedAt ?? null,
      }),
    [handoff, now, localProgress?.updatedAt],
  );

  useEffect(() => {
    setDismissed(false);
    setChoiceOpen(false);
  }, [projectId, handoff.computer?.updatedAt]);

  if (!handoff.computer) {
    if (!showEmpty) return null;
    return (
      <View style={[styles.collapsed, { borderColor: c.border, backgroundColor: c.card }]}>
        <AppIcon name="book-open" size={15} color={c.faint} />
        <Text style={[styles.collapsedText, { color: c.faint }]}>电脑端暂无进度</Text>
      </View>
    );
  }

  const computer = handoff.computer;
  const timeLabel = formatHandoffTime(computer.updatedAt, now);
  const locationLabel =
    view.locationLabel ??
    formatHandoffLocation(computer, handoff.chapters);

  const handleDismiss = () => {
    setDismissed(true);
    onDismiss?.();
  };

  if (view.chapterMissing) {
    return (
      <View style={[styles.card, styles.warningCard, { backgroundColor: c.warnBg, borderColor: c.warnBorder }]}>
        <View style={styles.topLine}>
          <AppIcon name="warning" size={15} color={c.warnText} />
          <Text style={[styles.topText, { color: c.warnText }]}>电脑进度不可用</Text>
        </View>
        <Text style={[styles.location, { color: c.ink }]}>电脑上次所在章节已不存在</Text>
        <Text style={[styles.time, { color: c.faint }]} numberOfLines={2}>
          {timeLabel}
          {computer.chapterTitle ? ` · 原章节：${computer.chapterTitle}` : ""}
        </Text>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="知道了"
            onPress={handleDismiss}
            style={({ pressed }) => [
              styles.ghostButton,
              { borderColor: c.border, opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <Text style={[styles.ghostText, { color: c.sub }]}>知道了</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (dismissed) return null;

  const localChapterExists = localProgress
    ? chapterExists(handoff, localProgress.chapterId)
    : false;
  const localLocation = localProgress
    ? formatHandoffLocation(localProgress, handoff.chapters)
    : null;

  const emitComputer = () => {
    setChoiceOpen(false);
    onContinueComputer?.(toTarget(projectId, computer, "computer"));
  };

  const handlePrimaryPress = () => {
    if (view.hasNewerLocal && localProgress && localChapterExists) {
      setChoiceOpen(true);
      return;
    }
    emitComputer();
  };

  const emitLocal = () => {
    if (!localProgress || !localChapterExists) return;
    setChoiceOpen(false);
    onStayLocal?.(toTarget(projectId, localProgress, "local"));
  };

  return (
    <>
      <View
        style={[
          styles.card,
          { backgroundColor: c.card, borderColor: c.border },
          offline ? styles.offlineCard : null,
        ]}
      >
        <View style={styles.topLine}>
          <AppIcon name={offline ? "cloudOff" : "send"} size={14} color={c.sub} />
          <Text style={[styles.topText, { color: c.sub }]}>
            {offline ? "离线缓存 · 电脑上次停在" : "电脑上次停在"}
          </Text>
        </View>

        <Text style={[styles.location, { color: c.ink }]} numberOfLines={2}>
          {locationLabel ?? "位置信息不完整"}
        </Text>
        <Text style={[styles.time, { color: c.faint }]} numberOfLines={2}>
          {timeLabel || "时间未知"}
          {offline && effectiveSyncedAt
            ? ` · 上次同步 ${formatHandoffClock(effectiveSyncedAt)}`
            : ""}
        </Text>

        {offline ? (
          <View style={[styles.cacheBox, { backgroundColor: c.cacheBg, borderColor: c.cacheBorder }]}>
            <AppIcon name="cloudOff" size={13} color={c.cacheText} />
            <Text style={[styles.cacheText, { color: c.cacheText }]}>
              当前离线，显示的是缓存位置；恢复在线后刷新。
            </Text>
          </View>
        ) : null}

        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="从电脑继续"
            onPress={handlePrimaryPress}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: c.accent, opacity: pressed ? 0.88 : 1 },
            ]}
          >
            <AppIcon name="book-open" size={15} color={c.accentText} />
            <Text style={[styles.primaryText, { color: c.accentText }]}>从电脑继续</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="暂不继续"
            onPress={handleDismiss}
            style={({ pressed }) => [
              styles.ghostButton,
              { borderColor: c.border, opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <Text style={[styles.ghostText, { color: c.sub }]}>暂不</Text>
          </Pressable>
        </View>
      </View>

      <BottomSheet
        visible={choiceOpen}
        onRequestClose={() => setChoiceOpen(false)}
        accessibilityLabel="选择继续位置"
      >
        <Text style={[styles.sheetTitle, { color: c.ink }]}>选择继续位置</Text>
        <Text style={[styles.sheetSubtitle, { color: c.sub }]}>
          手机上有更新的阅读位置。选择后不会覆盖另一端的进度，可在同步后再切换。
        </Text>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="从电脑位置继续"
          onPress={emitComputer}
          style={({ pressed }) => [
            styles.choiceOption,
            {
              backgroundColor: c.optionBg,
              borderColor: c.selectedBorder,
              opacity: pressed ? 0.86 : 1,
            },
          ]}
        >
          <View style={styles.choiceTop}>
            <Text style={[styles.choiceTitle, { color: c.ink }]}>从电脑继续</Text>
            <AppIcon name="check" size={16} color={c.accent} />
          </View>
          <Text style={[styles.choiceDetail, { color: c.sub }]} numberOfLines={2}>
            {locationLabel ?? "电脑位置"} · {timeLabel}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localChapterExists ? "留在手机位置继续" : "手机章节已不存在"}
          disabled={!localChapterExists}
          onPress={emitLocal}
          style={({ pressed }) => [
            styles.choiceOption,
            {
              backgroundColor: c.optionBg,
              borderColor: c.border,
              opacity: !localChapterExists ? 0.55 : pressed ? 0.86 : 1,
            },
          ]}
        >
          <View style={styles.choiceTop}>
            <Text style={[styles.choiceTitle, { color: c.ink }]}>留在手机位置</Text>
          </View>
          <Text style={[styles.choiceDetail, { color: c.sub }]} numberOfLines={2}>
            {localChapterExists
              ? `${localLocation ?? "手机位置"} · ${formatHandoffTime(localProgress?.updatedAt ?? 0, now)}`
              : "手机上次所在章节已不存在，无法直接跳转"}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="取消选择"
          onPress={() => setChoiceOpen(false)}
          style={({ pressed }) => [
            styles.cancelButton,
            { borderColor: c.border, opacity: pressed ? 0.72 : 1 },
          ]}
        >
          <Text style={[styles.cancelText, { color: c.sub }]}>取消</Text>
        </Pressable>
      </BottomSheet>
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    width: "100%",
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingTop: 13,
    paddingBottom: 12,
  },
  offlineCard: {},
  warningCard: {},
  collapsed: {
    width: "100%",
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  collapsedText: {
    fontSize: 12,
    fontWeight: "600",
  },
  topLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  topText: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: "700",
  },
  location: {
    marginTop: 7,
    fontSize: 14.5,
    lineHeight: 21,
    fontWeight: "800",
    letterSpacing: -0.1,
  },
  time: {
    marginTop: 3,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: "500",
  },
  cacheBox: {
    marginTop: 9,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  cacheText: {
    flex: 1,
    fontSize: 10.5,
    lineHeight: 15,
    fontWeight: "600",
  },
  actions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 11,
  },
  primaryButton: {
    minHeight: 44,
    flex: 1,
    borderRadius: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 14,
  },
  primaryText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "800",
  },
  ghostButton: {
    minHeight: 44,
    borderRadius: 11,
    borderWidth: 1,
    paddingHorizontal: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  ghostText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  sheetTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "800",
    marginTop: 2,
  },
  sheetSubtitle: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 7,
    marginBottom: 14,
  },
  choiceOption: {
    borderWidth: 1.5,
    borderRadius: 14,
    paddingHorizontal: 13,
    paddingVertical: 12,
    minHeight: 58,
    marginBottom: 10,
  },
  choiceTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  choiceTitle: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "800",
  },
  choiceDetail: {
    marginTop: 5,
    fontSize: 11.5,
    lineHeight: 17,
    fontWeight: "500",
  },
  cancelButton: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  cancelText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
});
