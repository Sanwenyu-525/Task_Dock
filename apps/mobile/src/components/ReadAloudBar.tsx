// 阅读页底部紧凑朗读播放条。视觉对照 prototypes/novel-mobile/features/read-aloud-proofing：
// 暖纸白底色、细分隔线、左侧状态与段数，右侧语速 pill 和播放控制。
// 本组件只负责展示与事件回调；朗读状态机在 useReaderReadAloud。
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { AppIcon } from "./icons/AppIcon";
import { formatReadAloudRate, type ReadAloudSpeed } from "../lib/readAloud";

export type ReadAloudBarStatus = "playing" | "paused" | "finished";

export interface ReadAloudBarProps {
  status: ReadAloudBarStatus;
  index: number;
  total: number;
  rate: ReadAloudSpeed;
  pausedHint?: string;
  bottomInset: number;
  onToggle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onCycleRate: () => void;
  onExit: () => void;
  style?: StyleProp<ViewStyle>;
}

const COLORS = {
  paper: "#FFFDF7",
  border: "#E7DCC4",
  text: "#332B1E",
  muted: "#8A7D66",
  accent: "#4F46E5",
  accentText: "#4338CA",
  accentSoft: "#EEF2FF",
  disabled: "#C9BFA9",
  pressed: "#F4ECD9",
};

/** 顶栏「听稿」入口的小型扬声器图形；未新增共享图标资源。 */
export function ReadAloudEntryGlyph({ size = 16, color = COLORS.accent }: { size?: number; color?: string }) {
  return (
    <View style={{ width: size, height: size }} accessible={false}>
      <View
        style={{
          position: "absolute",
          left: 0,
          top: size * 0.31,
          width: size * 0.27,
          height: size * 0.38,
          borderRadius: Math.max(1, size * 0.06),
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: "absolute",
          left: size * 0.24,
          top: size * 0.27,
          width: 0,
          height: 0,
          borderTopWidth: size * 0.23,
          borderBottomWidth: size * 0.23,
          borderLeftWidth: size * 0.31,
          borderTopColor: "transparent",
          borderBottomColor: "transparent",
          borderLeftColor: color,
        }}
      />
      <View
        style={{
          position: "absolute",
          left: size * 0.57,
          top: size * 0.28,
          width: size * 0.22,
          height: size * 0.44,
          borderRightWidth: Math.max(1, size * 0.08),
          borderColor: color,
          borderTopRightRadius: size * 0.24,
          borderBottomRightRadius: size * 0.24,
        }}
      />
    </View>
  );
}

function SkipGlyph({ direction, color }: { direction: "prev" | "next"; color: string }) {
  const flip = direction === "next";
  return (
    <View style={[styles.skipGlyph, flip && { transform: [{ scaleX: -1 }] }]}>
      <View style={[styles.skipBar, { backgroundColor: color }]} />
      <View accessible={false} style={[styles.skipTriangle, { borderRightColor: color }]} />
    </View>
  );
}

export function ReadAloudBar({
  status,
  index,
  total,
  rate,
  pausedHint,
  bottomInset,
  onToggle,
  onPrev,
  onNext,
  onCycleRate,
  onExit,
  style,
}: ReadAloudBarProps) {
  const hasParagraphs = total > 0;
  const prevDisabled = !hasParagraphs || index <= 0;
  const nextDisabled = !hasParagraphs || index >= total - 1;

  const statusText =
    status === "finished"
      ? "本章读完"
      : status === "paused"
        ? pausedHint || "已暂停"
        : "朗读中";

  const segmentText = hasParagraphs ? `${Math.min(index + 1, total)} / ${total}` : "0 / 0";
  const controlColor = (disabled: boolean) => (disabled ? COLORS.disabled : COLORS.text);

  return (
    <View
      role="region"
      accessibilityLabel="朗读播放条"
      style={[styles.bar, { paddingBottom: 10 + Math.max(0, bottomInset) }, style]}
    >
      <View style={styles.info}>
        <Text style={styles.status} numberOfLines={2} allowFontScaling={false}>
          {statusText}
        </Text>
        <Text style={styles.segment} allowFontScaling={false}>
          {segmentText}
        </Text>
      </View>

      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="上一段"
          accessibilityState={{ disabled: prevDisabled }}
          disabled={prevDisabled}
          onPress={onPrev}
          hitSlop={8}
          style={({ pressed }) => [
            styles.iconButton,
            { opacity: prevDisabled ? 0.35 : pressed ? 0.55 : 1 },
          ]}
        >
          <SkipGlyph direction="prev" color={controlColor(prevDisabled)} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={status === "playing" ? "暂停朗读" : "继续朗读"}
          accessibilityState={{ disabled: !hasParagraphs }}
          disabled={!hasParagraphs}
          onPress={onToggle}
          hitSlop={8}
          style={({ pressed }) => [
            styles.playButton,
            { opacity: pressed ? 0.82 : 1 },
          ]}
        >
          {status === "playing" ? (
            <View style={styles.pauseGlyph}>
              <View style={styles.pauseBar} />
              <View style={styles.pauseBar} />
            </View>
          ) : (
            <View accessible={false} style={styles.playTriangle} />
          )}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下一段"
          accessibilityState={{ disabled: nextDisabled }}
          disabled={nextDisabled}
          onPress={onNext}
          hitSlop={8}
          style={({ pressed }) => [
            styles.iconButton,
            { opacity: nextDisabled ? 0.35 : pressed ? 0.55 : 1 },
          ]}
        >
          <SkipGlyph direction="next" color={controlColor(nextDisabled)} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`朗读语速，当前 ${formatReadAloudRate(rate)}`}
          onPress={onCycleRate}
          hitSlop={8}
          style={({ pressed }) => [styles.ratePill, { opacity: pressed ? 0.72 : 1 }]}
        >
          <Text style={styles.rateText} allowFontScaling={false}>
            {formatReadAloudRate(rate)}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="退出朗读"
          onPress={onExit}
          hitSlop={8}
          style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.55 : 1 }]}
        >
          <AppIcon name="close" size={16} color={COLORS.muted} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingTop: 8,
    backgroundColor: COLORS.paper,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.border,
  },
  info: {
    flex: 1,
    minWidth: 0,
    gap: 2,
    paddingHorizontal: 2,
  },
  status: {
    color: COLORS.accentText,
    fontSize: 11.5,
    lineHeight: 15.5,
    fontWeight: "700",
  },
  segment: {
    color: COLORS.muted,
    fontSize: 10.5,
    lineHeight: 14,
    fontVariant: ["tabular-nums"],
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  skipGlyph: {
    width: 18,
    height: 18,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  skipBar: {
    width: 2,
    height: 13,
    borderRadius: 1,
  },
  skipTriangle: {
    width: 0, height: 0, borderRightWidth: 9, borderTopWidth: 6, borderBottomWidth: 6,
    borderTopColor: "transparent", borderBottomColor: "transparent",
  },
  playButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: 2,
  },
  playTriangle: {
    width: 0, height: 0, borderLeftWidth: 13, borderTopWidth: 8, borderBottomWidth: 8,
    borderLeftColor: "#ffffff", borderTopColor: "transparent", borderBottomColor: "transparent",
    marginLeft: 2,
  },
  pauseGlyph: {
    flexDirection: "row",
    gap: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  pauseBar: {
    width: 3,
    height: 15,
    borderRadius: 1.5,
    backgroundColor: "#FFFFFF",
  },
  ratePill: {
    minWidth: 46,
    height: 44,
    paddingHorizontal: 9,
    borderRadius: 12,
    backgroundColor: COLORS.accentSoft,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 4,
  },
  rateText: {
    color: COLORS.accentText,
    fontSize: 12,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});
