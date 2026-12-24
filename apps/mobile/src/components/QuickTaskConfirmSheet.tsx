// 「说一句，成一条」确认卡：把解析结果先给用户看一眼，确认后才创建任务。
//
// 只做展示与确认（标题可改、提醒可开关）；解析与默认提醒规则在 domain/quickTaskParse.ts，
// 写库与排期由调用方（CaptureScreen）负责。样式全部走 tokens，不写颜色字面量。
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { describeRecurrence, parseRecurrence } from "../domain/recurrence";
import type { QuickTaskDraft } from "../domain/quickTaskParse";
import { formatDue } from "../domain/taskQuery";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { BottomSheet } from "./BottomSheet";
import { PressableScale } from "./PressableScale";
import { ToggleSwitch } from "./ToggleSwitch";

export interface QuickTaskConfirmValue {
  title: string;
  remindAt: number | null;
  advanceMinutes: number | null;
}

/** 解析文本里声明的提前分钟数（>0 才有效） */
function advanceOf(draft: QuickTaskDraft): number | null {
  const raw = draft.parsed.advanceMinutes;
  return raw != null && raw > 0 ? raw : null;
}

/** 提醒的「基准时刻」：说了提前就 due - advance，否则就是 due；截止已过则没有可排的提醒 */
function reminderBase(draft: QuickTaskDraft): number | null {
  if (draft.dueAt == null || draft.dueInPast) return null;
  const advance = advanceOf(draft);
  return advance != null ? draft.dueAt - advance * 60_000 : draft.dueAt;
}

export function QuickTaskConfirmSheet({
  visible,
  draft,
  busy = false,
  now,
  onConfirm,
  onRequestClose,
}: {
  visible: boolean;
  draft: QuickTaskDraft | null;
  /** 保存进行中：按钮显示加载并禁止重复点击 */
  busy?: boolean;
  /** 当前时间（测试可注入，缺省取系统时钟） */
  now?: number;
  onConfirm: (value: QuickTaskConfirmValue) => void;
  onRequestClose: () => void;
}) {
  const { tokens } = useTheme();
  const [title, setTitle] = useState("");
  const [remindOn, setRemindOn] = useState(false);

  // 每次打开确认卡都用解析草稿重置：标题回到识别结果、提醒默认开启（若可排期）
  useEffect(() => {
    if (!visible || !draft) return;
    setTitle(draft.title);
    const base = reminderBase(draft);
    const current = now ?? Date.now();
    setRemindOn(base != null && base > current);
  }, [visible, draft, now]);

  if (!draft) return null;

  const at = now ?? Date.now();
  const dueLabel =
    draft.dueAt != null ? (formatDue(draft.dueAt, at) ?? "已过期") : "未识别到时间";
  const dateOnlyHint =
    draft.dueAt != null && !draft.parsed.hasExplicitTime
      ? "没识别到具体几点，默认上午 9:00"
      : null;
  const rule = parseRecurrence(draft.recurrenceRule);
  const repeatLabel = rule ? describeRecurrence(rule) : null;

  const advance = advanceOf(draft);
  const base = reminderBase(draft);
  const reminderDisabled = base == null || base <= at;
  const reminderLabel =
    base == null
      ? "不设置提醒"
      : advance != null
        ? `提前 ${advance} 分钟 · ${formatDue(base, at) ?? "已过期"}`
        : `到点提醒 · ${formatDue(base, at) ?? "已过期"}`;
  const reminderHint =
    draft.dueInPast
      ? "截止时间已经过去；仍可创建任务，但不会排提醒"
      : reminderDisabled
        ? "提醒时间已经过去，不会排提醒"
        : null;
  const matchedLabel = draft.parsed.matched.length > 0 ? draft.parsed.matched.join("、") : null;

  const handleConfirm = () => {
    const trimmed = title.trim() || draft.title || draft.source;
    const useReminder = remindOn && base != null && base > at;
    onConfirm({
      title: trimmed,
      remindAt: useReminder ? base : null,
      advanceMinutes: useReminder ? advance : null,
    });
  };

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={onRequestClose}
      keyboardAware
      maxHeightRatio={0.86}
      accessibilityLabel="确认任务"
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        bounces={false}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.title, { color: tokens.text }]}>确认任务</Text>
        <Text style={[styles.subtitle, { color: tokens.muted }]}>
          看一眼识别结果，没问题再创建；不满意就返回改原话
        </Text>

        <Text style={[styles.fieldLabel, { color: tokens.muted }]}>任务标题</Text>
        <TextInput
          value={title}
          onChangeText={setTitle}
          accessibilityLabel="任务标题"
          placeholder="要做什么？"
          placeholderTextColor={tokens.faint}
          underlineColorAndroid="transparent"
          selectionColor={tokens.accentFill}
          style={[
            styles.titleInput,
            {
              backgroundColor: tokens.bgAccent,
              borderColor: tokens.cardBorder,
              color: tokens.text,
            },
          ]}
        />

        <View
          style={[
            styles.summary,
            { backgroundColor: tokens.bgAccent, borderColor: tokens.cardBorder },
          ]}
        >
          <View style={styles.row}>
            <Text style={[styles.rowLabel, { color: tokens.muted }]}>截止</Text>
            <View style={styles.rowValueWrap}>
              <Text style={[styles.rowValue, { color: tokens.text }]}>{dueLabel}</Text>
              {dateOnlyHint ? (
                <Text style={[styles.rowHint, { color: tokens.muted }]}>{dateOnlyHint}</Text>
              ) : null}
            </View>
          </View>

          {repeatLabel ? (
            <View style={styles.row}>
              <Text style={[styles.rowLabel, { color: tokens.muted }]}>重复</Text>
              <View style={styles.rowValueWrap}>
                <Text style={[styles.rowValue, { color: tokens.text }]}>{repeatLabel}</Text>
              </View>
            </View>
          ) : null}

          <View style={styles.row}>
            <Text style={[styles.rowLabel, { color: tokens.muted }]}>提醒</Text>
            <View style={[styles.rowValueWrap, styles.reminderRow]}>
              <View style={styles.reminderText}>
                <Text style={[styles.rowValue, { color: tokens.text }]}>{reminderLabel}</Text>
                {reminderHint ? (
                  <Text style={[styles.rowHint, { color: tokens.warn }]}>{reminderHint}</Text>
                ) : null}
              </View>
              <ToggleSwitch
                value={remindOn && !reminderDisabled}
                onChange={setRemindOn}
                disabled={busy || reminderDisabled}
                accessibilityLabel="提醒开关"
              />
            </View>
          </View>

          {matchedLabel ? (
            <Text
              style={[
                styles.matched,
                { color: tokens.faint, borderTopColor: tokens.separator },
              ]}
            >
              识别自原话：{matchedLabel}
            </Text>
          ) : null}
        </View>

        <View style={styles.actions}>
          <PressableScale
            onPress={handleConfirm}
            accessibilityRole="button"
            accessibilityLabel="创建任务"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            style={styles.actionPress}
            contentStyle={[
              styles.action,
              { backgroundColor: busy ? tokens.track : tokens.accentFill },
            ]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={tokens.onAccent} />
            ) : (
              <Text style={[styles.actionText, { color: tokens.onAccent }]}>创建任务</Text>
            )}
          </PressableScale>
          <PressableScale
            onPress={onRequestClose}
            accessibilityRole="button"
            accessibilityLabel="返回修改"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            style={styles.actionPress}
            contentStyle={[styles.action, { backgroundColor: tokens.track }]}
          >
            <Text style={[styles.actionText, { color: tokens.text }]}>返回修改</Text>
          </PressableScale>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: font.section, fontWeight: "700" },
  subtitle: {
    fontSize: font.meta,
    lineHeight: 19,
    paddingTop: 2,
    paddingBottom: space.md,
  },
  fieldLabel: { fontSize: font.label, fontWeight: "600" },
  titleInput: {
    marginTop: space.xs,
    marginBottom: space.md,
    minHeight: 48,
    borderWidth: 1,
    borderRadius: radius.control,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    fontSize: font.reading,
  },
  summary: {
    borderWidth: 1,
    borderRadius: radius.control,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingVertical: space.sm,
    gap: space.md,
  },
  rowLabel: {
    width: 32,
    fontSize: font.label,
    fontWeight: "600",
    lineHeight: 20,
  },
  rowValueWrap: { flex: 1 },
  rowValue: { fontSize: font.body, lineHeight: 20 },
  rowHint: { marginTop: 2, fontSize: font.label, lineHeight: 17 },
  reminderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
  },
  reminderText: { flex: 1 },
  matched: {
    marginTop: space.xs,
    paddingTop: space.sm,
    paddingBottom: space.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    fontSize: font.label,
    lineHeight: 17,
  },
  actions: {
    flexDirection: "row",
    gap: space.sm,
    marginTop: space.lg,
    paddingBottom: space.xs,
  },
  actionPress: { flex: 1 },
  action: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.row,
  },
  actionText: { fontSize: font.body, fontWeight: "600" },
});