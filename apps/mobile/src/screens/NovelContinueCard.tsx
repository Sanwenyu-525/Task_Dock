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

import { novelCompanionPalette } from "../theme/novelCompanionPalette";
import { radius, type ColorScheme, type Palette } from "../theme/tokens";

function handoffPalette(scheme: ColorScheme, theme: Palette) {
  const p = novelCompanionPalette(scheme, theme);
  return {
    card: p.accentSoft, border: p.accentBorder, ink: p.text,
    sub: p.textSoft, faint: p.muted,
    collapsedBg: p.card, collapsedBorder: p.cardBorder,
    accent: p.accentFill, accentText: p.onAccent, topAccent: p.accentText,
    accentSoft: p.accentSoft, ghostBg: p.card, ghostBorder: p.cardBorder,
    ghostText: p.textSoft, warnBg: p.warnSoft, warnBorder: p.warnBorder,
    warnText: p.warn, cacheBg: p.warnSoft, cacheBorder: p.warnBorder,
    cacheText: p.muted, sheetSub: p.textSoft, optionTitle: p.text,
    optionSub: p.muted, time: p.muted, optionBg: p.card,
    selectedBorder: p.selectedAccentBorder, optionBorder: p.cardBorder,
    cancelBg: p.searchFace,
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
  /** Cached evidence may remain visible, but cannot launch a journey while a read is unconfirmed. */
  handoffBlocked?: boolean;
  handoffChecking?: boolean;
  chapterDirectoryVerified?: boolean;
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
  handoffBlocked = false,
  handoffChecking = false,
  chapterDirectoryVerified = true,
  onContinueComputer,
  onStayLocal,
  onDismiss,
}: NovelContinueCardProps) {
  const { scheme, tokens } = useTheme();
  const c = handoffPalette(scheme, tokens);
  const [choiceOpen, setChoiceOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const continuationDisabled = handoffBlocked || handoffChecking || !chapterDirectoryVerified;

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
  // A choice must be repeated against fresh locations, not silently accept a
  // newly arrived position or an unreadable local location behind an open sheet.
  useEffect(() => {
    setChoiceOpen(false);
  }, [handoffBlocked, chapterDirectoryVerified,
    handoff.computer?.chapterId, handoff.computer?.paragraphIndex, handoff.computer?.mode,
    localProgress?.updatedAt, localProgress?.chapterId, localProgress?.paragraphIndex, localProgress?.mode]);

  if (!handoff.computer) {
    if (!showEmpty) return null;
    return (
      <View style={[styles.collapsed, { borderColor: c.collapsedBorder, backgroundColor: c.collapsedBg }]}>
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

  if (view.chapterMissing && chapterDirectoryVerified) {
    return (
      <View style={[styles.card, styles.warningCard, { backgroundColor: c.warnBg, borderColor: c.warnBorder }]}>
        <View style={styles.topLine}>
          <AppIcon name="warning" size={15} color={c.warnText} />
          <Text style={[styles.topText, { color: c.warnText }]}>电脑进度不可用</Text>
        </View>
        <Text style={[styles.location, { color: c.warnText }]}>电脑上次所在章节已不存在</Text>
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
    if (continuationDisabled) return;
    setChoiceOpen(false);
    onContinueComputer?.(toTarget(projectId, computer, "computer"));
  };

  const handlePrimaryPress = () => {
    if (continuationDisabled) return;
    if (view.hasNewerLocal && localProgress && localChapterExists) {
      setChoiceOpen(true);
      return;
    }
    emitComputer();
  };

  const emitLocal = () => {
    if (continuationDisabled || !localProgress || !localChapterExists) return;
    setChoiceOpen(false);
    onStayLocal?.(toTarget(projectId, localProgress, "local"));
  };

  return (
    <>
      <View
        style={[
          styles.card,
          { backgroundColor: c.card, borderColor: c.border },
          offline
            ? {
                borderStyle: "dashed",
                backgroundColor: c.cacheBg,
                borderColor: c.cacheBorder,
              }
            : null,
        ]}
      >
        <View style={styles.topLine}>
          <AppIcon name={offline ? "cloudOff" : "send"} size={15} color={offline ? c.time : c.topAccent} />
          <Text style={[styles.topText, { color: offline ? c.time : c.topAccent }]}>
            {offline ? "离线缓存 · 电脑上次停在" : "电脑上次停在"}
          </Text>
        </View>

        <Text style={[styles.location, offline && styles.offlineLocation, { color: c.ink }]} numberOfLines={2}>
          {locationLabel ?? "位置信息不完整"}
        </Text>
        <Text style={[styles.time, { color: c.time }]} numberOfLines={2}>
          {timeLabel || "时间未知"}
          {offline && effectiveSyncedAt
            ? ` · 上次同步 ${formatHandoffClock(effectiveSyncedAt)}`
            : ""}
        </Text>

        {offline ? (
          <View style={styles.cacheBox}>
            <AppIcon name="cloudOff" size={13} color={c.cacheText} />
            <Text style={[styles.cacheText, { color: c.cacheText }]}>
              当前离线，显示的是缓存位置；恢复在线后刷新。
            </Text>
          </View>
        ) : null}

        {handoffBlocked || !chapterDirectoryVerified ? (
          <View style={styles.cacheBox}>
            <AppIcon name="warning" size={13} color={c.cacheText} />
            <Text style={[styles.cacheText, { color: c.cacheText }]}>
              {localLocation ? `上次确认手机位置：${localLocation}。` : "当前位置尚未完整核对。"}重新读取后才能继续接力。
            </Text>
          </View>
        ) : null}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="从电脑继续"
            disabled={continuationDisabled}
            onPress={handlePrimaryPress}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: c.accent, opacity: continuationDisabled ? 0.55 : pressed ? 0.88 : 1 },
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
              { backgroundColor: c.ghostBg, borderColor: c.ghostBorder, opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <Text style={[styles.ghostText, { color: c.ghostText }]}>暂不</Text>
          </Pressable>
        </View>
      </View>

      <BottomSheet
        visible={choiceOpen && !handoffBlocked && chapterDirectoryVerified}
        onRequestClose={() => setChoiceOpen(false)}
        accessibilityLabel="选择继续位置"
      >
        <Text style={[styles.sheetTitle, { color: c.ink }]}>本机也有更新的位置</Text>
        <Text style={[styles.sheetSubtitle, { color: c.sheetSub }]}>
          {handoffChecking ? "正在重新核对接力位置，请稍候。" : "从电脑继续不会覆盖你在手机上的阅读/修改进度。请选择这次要接上的位置。"}
        </Text>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="从电脑位置继续"
          disabled={continuationDisabled}
          onPress={emitComputer}
          style={({ pressed }) => [
            styles.choiceOption,
            {
              backgroundColor: c.accentSoft,
              borderColor: c.selectedBorder,
              opacity: continuationDisabled ? 0.55 : pressed ? 0.86 : 1,
            },
          ]}
        >
          <View style={styles.choiceMain}>
            <Text style={[styles.choiceTitle, { color: c.optionTitle }]}>从电脑继续</Text>
            <Text style={[styles.choiceDetail, { color: c.optionSub }]} numberOfLines={2}>
              {locationLabel ?? "电脑位置"} · {timeLabel}
            </Text>
          </View>
          <AppIcon name="chevronRight" size={17} color={c.optionSub} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localChapterExists ? "留在手机位置继续" : "手机章节已不存在"}
          disabled={continuationDisabled || !localChapterExists}
          onPress={emitLocal}
          style={({ pressed }) => [
            styles.choiceOption,
            {
              backgroundColor: c.optionBg,
              borderColor: c.optionBorder,
              opacity: continuationDisabled || !localChapterExists ? 0.55 : pressed ? 0.86 : 1,
            },
          ]}
        >
          <View style={styles.choiceMain}>
            <Text style={[styles.choiceTitle, { color: c.optionTitle }]}>留在手机位置</Text>
            <Text style={[styles.choiceDetail, { color: c.optionSub }]} numberOfLines={2}>
              {localChapterExists
                ? `${localLocation ?? "手机位置"} · ${formatHandoffTime(localProgress?.updatedAt ?? 0, now)}`
                : "手机上次所在章节已不存在，无法直接跳转"}
            </Text>
          </View>
          <AppIcon name="chevronRight" size={17} color={c.optionSub} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="取消选择"
          onPress={() => setChoiceOpen(false)}
          style={({ pressed }) => [
            styles.cancelButton,
            { backgroundColor: c.cancelBg, opacity: pressed ? 0.72 : 1 },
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
    borderRadius: radius.row,
    paddingHorizontal: 14,
    paddingTop: 13,
    paddingBottom: 13,
  },
  warningCard: {},
  collapsed: {
    width: "100%",
    minHeight: 44,
    borderWidth: 1,
    borderRadius: radius.control,
    paddingHorizontal: 13,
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
    gap: 8,
  },
  topText: {
    flex: 1,
    minWidth: 0,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: "800",
  },
  location: {
    marginTop: 7,
    marginBottom: 2,
    fontSize: 13.5,
    lineHeight: 21,
    fontWeight: "800",
  },
  offlineLocation: { fontSize: 12.5 },
  time: {
    marginTop: 0,
    marginBottom: 11,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: "500",
  },
  cacheBox: {
    marginTop: 2,
    marginBottom: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  cacheText: {
    flex: 1,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: "400",
  },
  actions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 0,
  },
  primaryButton: {
    minHeight: 44,
    flex: 1,
    borderRadius: radius.control,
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
    flex: 1,
    borderRadius: radius.control,
    borderWidth: 1,
    paddingHorizontal: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  ghostText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "800",
  },
  sheetTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "800",
    marginTop: 0,
    marginBottom: 6,
  },
  sheetSubtitle: {
    fontSize: 12.5,
    lineHeight: 21,
    marginTop: 0,
    marginBottom: 15,
  },
  choiceOption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: radius.row,
    paddingHorizontal: 13,
    paddingVertical: 12,
    minHeight: 56,
    marginBottom: 9,
  },
  choiceMain: {
    flex: 1,
    minWidth: 0,
  },
  choiceTitle: {
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "800",
  },
  choiceDetail: {
    marginTop: 2,
    fontSize: 11.5,
    lineHeight: 17,
    fontWeight: "400",
  },
  cancelButton: {
    minHeight: 44,
    borderRadius: radius.control,
    borderWidth: 0,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  cancelText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
});
