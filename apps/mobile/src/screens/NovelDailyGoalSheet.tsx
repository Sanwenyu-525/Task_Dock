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

// K uses the same read-only companion surface as E/G/H, not the warm editor paper.
import { novelCompanionPalette } from "../theme/novelCompanionPalette";
import type { ColorScheme, Palette } from "../theme/tokens";

function goalPalette(scheme: ColorScheme, theme: Palette) {
  const p = novelCompanionPalette(scheme, theme);
  return {
    card: p.card, border: p.cardBorder, track: p.cardBorder,
    ink: p.text, sub: p.muted, faint: p.muted,
    accent: p.accentFill, ok: p.ok, rest: p.muted, restTrack: p.faint,
    infoBg: p.searchFace, infoBorder: p.cardBorder, sourceBg: p.card,
    pcDot: p.info, phoneDot: p.accentFill,
    ruleTitle: p.textSoft, noteText: p.textSoft, noteIcon: p.muted,
  };
}

export interface NovelDailyGoalRowProps {
  goal: DailyGoal;
  onPress: () => void;
  accessibilityLabel?: string;
  /** True only for retained, previously confirmed values, never a fabricated zero. */
  stale?: boolean;
}

export function NovelDailyGoalRow({ goal, onPress, accessibilityLabel, stale = false }: NovelDailyGoalRowProps) {
  const { scheme, tokens } = useTheme();
  const c = goalPalette(scheme, tokens);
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
      accessibilityLabel={accessibilityLabel ?? `今日写作进度，${stale ? "上次确认：" : ""}${summary.stateLabel}，点按查看明细`}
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
          {stale ? "上次确认：" : ""}{summary.stateLabel}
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
                      ? c.restTrack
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
          {stale ? "统计未更新，点按查看上次确认明细" : summary.hint}
        </Text>
        <AppIcon name="chevronRight" size={12} color={c.faint} />
      </View>
    </Pressable>
  );
}

export interface NovelDailyGoalSheetProps {
  visible: boolean;
  onClose: () => void;
  goal: DailyGoal | null;
  stale?: boolean;
}

export function NovelDailyGoalSheet({ visible, onClose, goal, stale = false }: NovelDailyGoalSheetProps) {
  const { scheme, tokens } = useTheme();
  const c = goalPalette(scheme, tokens);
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
      accessibilityLabel="今日写作进度明细"
    >
      <View style={styles.sheetHeader}>
        <Text style={[styles.sheetTitle, { color: c.ink }]}>今日写作进度</Text>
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
              <Text style={[styles.totalDen, { color: c.sub }]}>{summary.denominatorLabel}</Text>
            ) : null}
          </View>
          <Text style={[styles.sheetState, { color: stateColor }]}>{stale ? "上次确认：" : ""}{summary.stateLabel}</Text>

          <View style={styles.sourceGrid}>
            <View style={[styles.sourceCard, { backgroundColor: c.sourceBg, borderColor: c.border }]}>
              <View style={styles.sourceTop}>
                <View style={[styles.sourceDot, { backgroundColor: c.pcDot }]} />
                <Text style={[styles.sourceLabel, { color: c.sub }]}>电脑端</Text>
              </View>
              <Text style={[styles.sourceValue, { color: c.ink }]}>
                {formatDailyWords(goal.todayWords.computer)}
                <Text style={[styles.sourceUnit, { color: c.faint }]}> 字</Text>
              </Text>
            </View>
            <View style={[styles.sourceCard, { backgroundColor: c.sourceBg, borderColor: c.border }]}>
              <View style={styles.sourceTop}>
                <View style={[styles.sourceDot, { backgroundColor: c.phoneDot }]} />
                <Text style={[styles.sourceLabel, { color: c.sub }]}>手机端</Text>
              </View>
              <Text style={[styles.sourceValue, { color: c.ink }]}>
                {formatDailyWords(goal.todayWords.phone)}
                <Text style={[styles.sourceUnit, { color: c.faint }]}> 字</Text>
              </Text>
            </View>
          </View>

          {stale ? (
            <View accessibilityRole="alert" style={[styles.noteBox, { backgroundColor: c.infoBg, borderColor: c.infoBorder }]}>
              <Text style={[styles.noteText, { color: c.noteText }]}>今日统计尚未重新核对，以上为本自然日上次确认的字数。</Text>
            </View>
          ) : null}
          <View style={[styles.noteBox, { backgroundColor: c.infoBg, borderColor: c.infoBorder }]}>
            <AppIcon name="info" size={15} color={c.noteIcon} />
            <Text style={[styles.noteText, { color: c.noteText }]}>
              {status === "unset"
                ? "电脑端尚未设置每日目标；在电脑端设定并保存后，会同步到手机。"
                : `每日目标 ${formatDailyWords(goal.target ?? 0)} 字，每周休息日：${restDaysText}。目标与休息日由电脑端设定，手机仅展示，不能修改。`}
            </Text>
          </View>

          {status !== "unset" ? (
            <View style={styles.ruleBox}>
              <Text style={[styles.ruleTitle, { color: c.ruleTitle }]}>计数口径</Text>
              <Text style={[styles.ruleText, { color: c.sub }]}>
                {"• 按各端保存后的净增正文字数分别累计，再相加；同一设备同一次保存不重复计数。\n"}
                {"• 手机口述插入、本机草稿保存计入手机来源；删除不产生倒扣。\n"}
                {"• 跨天自动归零。"}
              </Text>
            </View>
          ) : null}
          <Text style={[styles.readOnlyFoot, { color: c.faint }]}>
            手机端为只读进度，目标设置请在电脑端完成。
          </Text>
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
    paddingTop: 13,
    paddingBottom: 12,
    minHeight: 44,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 7,
  },
  label: {
    fontSize: 11.5,
    fontWeight: "700",
  },
  number: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  denominator: {
    fontSize: 11.5,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  state: {
    marginLeft: "auto",
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "800",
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
    gap: 5,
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
    fontVariant: ["tabular-nums"],
  },
  totalDen: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "500",
  },
  sheetState: {
    marginTop: 6,
    marginBottom: 12,
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: "700",
  },
  sourceGrid: {
    flexDirection: "row",
    gap: 9,
    marginTop: 10,
  },
  sourceCard: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    minHeight: 64,
  },
  sourceTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  sourceDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  sourceLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "700",
  },
  sourceValue: {
    marginTop: 4,
    fontSize: 19,
    lineHeight: 23,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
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
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 10,
  },
  noteText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 18,
    fontWeight: "500",
  },
  ruleBox: {
    marginTop: 12,
  },
  ruleTitle: {
    fontSize: 11.5,
    lineHeight: 18,
    fontWeight: "800",
    marginBottom: 4,
  },
  ruleText: {
    fontSize: 11,
    lineHeight: 18.7,
  },
  readOnlyFoot: {
    marginTop: 12,
    fontSize: 11,
    lineHeight: 16,
    textAlign: "center",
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
