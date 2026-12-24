// 书架顶部每日写作目标行 + 电脑/手机字数明细底部面板（K）。
// 目标、休息日和电脑字数均来自电脑端 companion；本组件没有任何设置/保存控件。

import { Pressable, StyleSheet, Text, View } from "react-native";
import { AppIcon } from "../components/icons/AppIcon";
import { BottomSheet } from "../components/BottomSheet";
import { useTheme } from "../theme/ThemeProvider";
import {
  formatDailyGoalSummary,
  formatDailyWords,
  getDailyGoalStatus,
  type DailyGoal,
} from "../lib/novelDailyGoal";

interface PaperPalette {
  card: string;
  border: string;
  track: string;
  ink: string;
  sub: string;
  faint: string;
  accent: string;
  accentSoft: string;
  ok: string;
  rest: string;
  infoBg: string;
  infoBorder: string;
  sourceBg: string;
  pcDot: string;
  phoneDot: string;
}

function paperPalette(scheme: "light" | "dark"): PaperPalette {
  if (scheme === "dark") {
    return {
      card: "#241d12",
      border: "#3b3020",
      track: "#3a2f1f",
      ink: "#f4e8d0",
      sub: "#c4b18d",
      faint: "#9c8a68",
      accent: "#a5b4fc",
      accentSoft: "#2c2a44",
      ok: "#86efac",
      rest: "#d8c79f",
      infoBg: "#2d2618",
      infoBorder: "#4a3c27",
      sourceBg: "#1d170e",
      pcDot: "#6366f1",
      phoneDot: "#d6a74a",
    };
  }
  return {
    card: "#fffdf7",
    border: "#e7dcc6",
    track: "#ece1cb",
    ink: "#33281a",
    sub: "#8a7859",
    faint: "#a08d6c",
    accent: "#4f46e5",
    accentSoft: "#eef2ff",
    ok: "#16a34a",
    rest: "#9a7b4f",
    infoBg: "#f1e7d3",
    infoBorder: "#e4d6bc",
    sourceBg: "#f8f1e3",
    pcDot: "#6366f1",
    phoneDot: "#d6a74a",
  };
}

export interface NovelDailyGoalRowProps {
  goal: DailyGoal;
  onPress: () => void;
  accessibilityLabel?: string;
}

export function NovelDailyGoalRow({ goal, onPress, accessibilityLabel }: NovelDailyGoalRowProps) {
  const { scheme } = useTheme();
  const c = paperPalette(scheme);
  const summary = formatDailyGoalSummary(goal);
  const stateColor =
    summary.status === "achieved"
      ? c.ok
      : summary.status === "rest"
        ? c.rest
        : summary.status === "unset"
          ? c.faint
          : c.sub;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `今日写作目标，${summary.stateLabel}，点按查看明细`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: c.card,
          borderColor: c.border,
          opacity: pressed ? 0.86 : 1,
        },
      ]}
    >
      <View style={styles.rowTop}>
        <Text style={[styles.label, { color: c.sub }]}>今日</Text>
        <Text style={[styles.number, { color: c.ink }]}>{summary.valueLabel}</Text>
        {summary.denominatorLabel ? (
          <Text style={[styles.denominator, { color: c.faint }]}>{summary.denominatorLabel}</Text>
        ) : null}
        <Text style={[styles.state, { color: stateColor }]} numberOfLines={1}>
          {summary.stateLabel}
        </Text>
      </View>
      {summary.barTone !== "empty" ? (
        <View style={[styles.barTrack, { backgroundColor: c.track }]}>
          <View
            style={[
              styles.barFill,
              {
                width: `${Math.round(summary.ratio * 100)}%`,
                backgroundColor:
                  summary.barTone === "done"
                    ? c.ok
                    : summary.barTone === "rest"
                      ? c.rest
                      : c.accent,
              },
            ]}
          />
        </View>
      ) : (
        <View style={styles.emptyBarPlaceholder} />
      )}
      <View style={styles.hintRow}>
        <AppIcon name="info" size={12} color={c.faint} />
        <Text style={[styles.hint, { color: c.faint }]} numberOfLines={1}>
          {summary.hint}
        </Text>
        <AppIcon name="chevronDown" size={13} color={c.faint} />
      </View>
    </Pressable>
  );
}

export interface NovelDailyGoalSheetProps {
  visible: boolean;
  onClose: () => void;
  goal: DailyGoal | null;
}

export function NovelDailyGoalSheet({ visible, onClose, goal }: NovelDailyGoalSheetProps) {
  const { scheme } = useTheme();
  const c = paperPalette(scheme);
  const status = goal ? getDailyGoalStatus(goal) : "unset";
  const summary = goal ? formatDailyGoalSummary(goal) : null;
  const stateColor =
    status === "achieved" ? c.ok : status === "rest" ? c.rest : status === "unset" ? c.faint : c.sub;
  const restDaysText = goal?.restDays?.length
    ? goal.restDays
        .slice()
        .sort((a, b) => a - b)
        .map((day) => ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][day])
        .join("、")
    : "无";

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={onClose}
      accessibilityLabel="今日写作目标明细"
    >
      <View style={styles.sheetHeader}>
        <Text style={[styles.sheetTitle, { color: c.ink }]}>今日写作目标</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭目标明细"
          onPress={onClose}
          hitSlop={10}
          style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.65 : 1 }]}
        >
          <AppIcon name="close" size={18} color={c.sub} />
        </Pressable>
      </View>

      {goal && summary ? (
        <>
          <View style={styles.totalRow}>
            <Text style={[styles.totalNumber, { color: c.ink }]}>{summary.valueLabel}</Text>
            {summary.denominatorLabel ? (
              <Text style={[styles.totalDen, { color: c.faint }]}>{summary.denominatorLabel}</Text>
            ) : null}
            <Text style={[styles.totalUnit, { color: c.faint }]}>字</Text>
          </View>
          <Text style={[styles.sheetState, { color: stateColor }]}>{summary.stateLabel}</Text>

          <View style={styles.sourceGrid}>
            <View style={[styles.sourceCard, { backgroundColor: c.sourceBg, borderColor: c.border }]}>
              <View style={styles.sourceTop}>
                <AppIcon name="desktop" size={15} color={c.pcDot} />
                <Text style={[styles.sourceLabel, { color: c.sub }]}>电脑端保存</Text>
              </View>
              <Text style={[styles.sourceValue, { color: c.ink }]}>
                {formatDailyWords(goal.todayWords.computer)}
                <Text style={[styles.sourceUnit, { color: c.faint }]}> 字</Text>
              </Text>
            </View>
            <View style={[styles.sourceCard, { backgroundColor: c.sourceBg, borderColor: c.border }]}>
              <View style={styles.sourceTop}>
                <AppIcon name="smartphone" size={15} color={c.phoneDot} />
                <Text style={[styles.sourceLabel, { color: c.sub }]}>手机端同步</Text>
              </View>
              <Text style={[styles.sourceValue, { color: c.ink }]}>
                {formatDailyWords(goal.todayWords.phone)}
                <Text style={[styles.sourceUnit, { color: c.faint }]}> 字</Text>
              </Text>
            </View>
          </View>

          <View style={[styles.noteBox, { backgroundColor: c.infoBg, borderColor: c.infoBorder }]}>
            <AppIcon name="info" size={15} color={c.sub} />
            <Text style={[styles.noteText, { color: c.sub }]}>
              {status === "unset"
                ? "电脑端尚未设定每日目标；目标与休息日由电脑端设定，手机仅展示，不能修改。"
                : status === "rest"
                  ? `今天是休息日，不计入目标达成；已写字数仍按电脑端与手机端来源保留。目标与休息日由电脑端设定，手机仅展示。`
                  : `电脑端设定的目标为 ${formatDailyWords(goal.target ?? 0)} 字/日，每周休息日：${restDaysText}。目标与休息日由电脑端设定，手机仅展示，不能修改。`}
            </Text>
          </View>

          {status !== "unset" ? (
            <View style={[styles.ruleBox, { borderColor: c.border }]}>
              <Text style={[styles.ruleTitle, { color: c.ink }]}>计数口径</Text>
              <Text style={[styles.ruleText, { color: c.sub }]}>
                按当天各端保存后的净增正文字数分别累计；手机口述插入、本机草稿保存计入手机来源，删除内容不产生倒扣。跨天自动归零。
              </Text>
            </View>
          ) : null}
        </>
      ) : (
        <View style={styles.emptySheet}>
          <AppIcon name="focus" size={28} color={c.faint} />
          <Text style={[styles.emptyTitle, { color: c.ink }]}>暂无目标数据</Text>
          <Text style={[styles.emptyText, { color: c.sub }]}>
            电脑端设定目标并同步后，会在这里显示。
          </Text>
        </View>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  row: {
    width: "100%",
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 11,
    minHeight: 44,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 5,
  },
  label: {
    fontSize: 12,
    fontWeight: "700",
    marginRight: 1,
  },
  number: {
    fontSize: 21,
    lineHeight: 25,
    fontWeight: "800",
    letterSpacing: -0.2,
  },
  denominator: {
    fontSize: 12,
    fontWeight: "600",
  },
  state: {
    marginLeft: "auto",
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "700",
    flexShrink: 1,
    textAlign: "right",
  },
  barTrack: {
    height: 6,
    borderRadius: 999,
    marginTop: 9,
    overflow: "hidden",
  },
  barFill: {
    height: 6,
    borderRadius: 999,
  },
  emptyBarPlaceholder: {
    height: 6,
    marginTop: 9,
  },
  hintRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 8,
  },
  hint: {
    flex: 1,
    fontSize: 10.5,
    lineHeight: 14,
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
  },
  sheetTitle: {
    fontSize: 16,
    lineHeight: 21,
    fontWeight: "800",
  },
  closeButton: {
    width: 44,
    height: 44,
    marginRight: -8,
    alignItems: "center",
    justifyContent: "center",
  },
  totalRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 5,
    marginTop: 8,
  },
  totalNumber: {
    fontSize: 30,
    lineHeight: 36,
    fontWeight: "800",
    letterSpacing: -0.4,
  },
  totalDen: {
    fontSize: 13,
    fontWeight: "700",
  },
  totalUnit: {
    fontSize: 12,
    fontWeight: "600",
  },
  sheetState: {
    marginTop: 4,
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: "700",
  },
  sourceGrid: {
    flexDirection: "row",
    gap: 9,
    marginTop: 16,
  },
  sourceCard: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    minHeight: 76,
  },
  sourceTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  sourceLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "700",
  },
  sourceValue: {
    marginTop: 8,
    fontSize: 19,
    lineHeight: 23,
    fontWeight: "800",
  },
  sourceUnit: {
    fontSize: 11,
    fontWeight: "600",
  },
  noteBox: {
    flexDirection: "row",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 10,
    marginTop: 14,
  },
  noteText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 18,
    fontWeight: "500",
  },
  ruleBox: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    marginTop: 10,
  },
  ruleTitle: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "800",
    marginBottom: 4,
  },
  ruleText: {
    fontSize: 11,
    lineHeight: 17,
  },
  emptySheet: {
    alignItems: "center",
    paddingVertical: 28,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: "800",
  },
  emptyText: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
  },
});
