// 摘录与想法底部面板（v1.8 按句裁剪 + v1.9 自由划词）：
// 点正文段落弹出，标题「摘录这一段」/ 已有摘录「摘录与想法」；顶部两段切换「按句裁剪 / 自由划词」。
// 按句裁剪：每句一行（≥44dp）可勾选，只保存一段连续、有据的原文；超限或不连续时保留所选范围供调整。
// 自由划词：展示所选连续文字与 N / 120 字计数，可「重新划词」回到正文恢复当前选区。
// 摘录为原文快照（≤120 字）；想法可选（≤500 字）。本组件只负责展示与输入，写盘与业务状态由阅读页处理。
import { useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";

import {
  ANNOTATION_EXCERPT_MAX,
  ANNOTATION_NOTE_MAX,
  deriveSentenceSelection,
  normalizeParagraphText,
  normalizeAnnotationNote,
  splitParagraphSentences,
  type NovelAnnotationKind,
} from "../lib/novelAnnotations";
import { formatChapterNo } from "../lib/novelFormat";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { BottomSheet } from "./BottomSheet";
import { AppIcon } from "./icons/AppIcon";
import { NovelMarkerKindChoice } from "./NovelMarkerKindChoice";

export type AnnotationSheetMode = "sentence" | "free";

/** Preserve actual normalized whitespace between adjacent original sentences.
 * A juxtaposition of non-adjacent sentences is not a contiguous source quote. */
function selectedSentenceRange(paragraph: string, sentences: readonly string[], flags: readonly boolean[]): string | null {
  const selected = flags.flatMap((flag, index) => flag ? [index] : []);
  if (!selected.length) return "";
  if (selected.at(-1)! - selected[0] + 1 !== selected.length) return null;
  const text = normalizeParagraphText(paragraph);
  let offset = 0;
  let start = -1;
  let end = -1;
  for (let index = 0; index < sentences.length; index += 1) {
    const at = text.indexOf(sentences[index], offset);
    if (at < 0) return null;
    offset = at + sentences[index].length;
    if (index === selected[0]) start = at;
    if (index === selected.at(-1)) { end = offset; break; }
  }
  return start >= 0 && end > start ? text.slice(start, end) : null;
}

export function NovelAnnotationSheet({
  visible,
  sessionKey,
  bookName,
  chapterNo,
  paraIndex,
  paragraph,
  excerpt,
  initialNote,
  hasExisting,
  saving = false,
  initialMode,
  intent,
  legacy = false,
  legacyLabel,
  onKindChange,
  waitingKindCapability = false,
  destination="local",
  blockedMessage = null,
  onRetryRead,
  onCopyDraft,
  onNoteChange,
  onSave,
  onCancel,
  onAskDelete,
  onRequestReselect,
}: {
  visible: boolean;
  /** 当前打开的段落会话标识（章节 + 段落序号 + 入口模式）；变化时才重置勾选与输入 */
  sessionKey: string;
  bookName: string;
  chapterNo: number;
  paraIndex: number;
  /** 当前段落的有效原文 */
  paragraph: string;
  /** 初始摘录快照（整段 / 已有摘录 / 自由划词选中文字） */
  excerpt: string;
  /** 打开面板时的想法初值：已有摘录为已存想法，新建为空；取消删除确认回到面板时恢复未保存输入 */
  initialNote: string;
  /** 该段已有匹配的摘录与想法：决定标题与是否显示「删除摘录」 */
  hasExisting: boolean;
  /** 本机写入未返回：锁定当前表单与取消，避免丢弃随后输入或重复提交。 */
  saving?: boolean;
  /** 指定入口模式；缺省按摘录能否按句还原决定 */
  initialMode?: AnnotationSheetMode;
  intent?:NovelAnnotationKind;
  legacy?: boolean;
  legacyLabel?:string;
  onKindChange?: (kind:NovelAnnotationKind|undefined) => void;
  waitingKindCapability?: boolean;
  destination?:"local"|"paired";
  /** A refreshing or changed source cannot be silently turned into a local write. */
  blockedMessage?: string | null;
  onRetryRead?: () => void;
  onCopyDraft?: (note: string) => void;
  /** 输入想法时同步给调用方（只写引用，不触发阅读页重渲染） */
  onNoteChange: (note: string) => void;
  onSave: (note: string, excerpt: string) => void;
  onCancel: () => void;
  onAskDelete: () => void;
  /** 自由划词模式点「重新划词」：关闭面板并恢复正文选区 */
  onRequestReselect?: () => void;
}) {
  const { tokens } = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const bodyMaxHeight = Math.max(64, Math.round(windowHeight * 0.86) - 230);
  const [note, setNote] = useState(initialNote);
  const [mode, setMode] = useState<AnnotationSheetMode>("sentence");
  const [sentences, setSentences] = useState<string[]>([]);
  const [sentenceFlags, setSentenceFlags] = useState<boolean[]>([]);
  const [freeExcerpt, setFreeExcerpt] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);

  // 关闭段落时调用方清空 sessionKey。删除确认仅暂时隐藏同一会话，不重置草稿、模式和句子勾选。
  const openKey = sessionKey || null;
  const [lastOpenKey, setLastOpenKey] = useState<string | null>(null);
  if (openKey !== lastOpenKey) {
    setLastOpenKey(openKey);
    if (openKey !== null) {
      const nextSentences = splitParagraphSentences(paragraph);
      const allSelected = nextSentences.map(() => true);
      const normalized = normalizeParagraphText(excerpt);
      const candidateFlags = deriveSentenceSelection(nextSentences, normalized);
      // The legacy derivation tolerates truncated-prefix snapshots. Do not
      // expand one to full sentences when opening a saved exact selection.
      const flags = candidateFlags && selectedSentenceRange(paragraph, nextSentences, candidateFlags) === normalized
        ? candidateFlags : normalized === normalizeParagraphText(paragraph) ? allSelected : null;
      setSentences(nextSentences);
      setSentenceFlags(flags ?? nextSentences.map(() => false));
      setMode(initialMode ?? (flags ? "sentence" : "free"));
      setFreeExcerpt(normalized);
      setNote(initialNote);
      setErrorText(null);
    }
  }

  const activeKind = legacy ? intent : intent ?? "excerpt";
  const isAnnotation = activeKind === "annotation";
  const noteCount = normalizeAnnotationNote(note).length;
  const saveLabel = saving ? "保存中" : hasExisting ? "保存修改" : isAnnotation?"保存批注":"保存摘录";
  const selectedSentenceCount = sentenceFlags.filter(Boolean).length;
  const sentenceExcerpt = selectedSentenceRange(paragraph, sentences, sentenceFlags);
  const activeExcerpt = mode === "sentence" ? sentenceExcerpt ?? "" : freeExcerpt;
  const activeRawLength = activeExcerpt.length;
  const overLimit = activeRawLength > ANNOTATION_EXCERPT_MAX;
  const nonContinuous = mode === "sentence" && sentenceExcerpt === null;
  const writeDisabled = saving || !!blockedMessage;

  const handleChangeText = (value: string) => {
    if (saving) return;
    setNote(value);
    onNoteChange(value);
  };

  const toggleSentence = (index: number) => {
    if (saving) return;
    setSentenceFlags((previous) =>
      previous.map((selected, i) => (i === index ? !selected : selected)),
    );
    setErrorText(null);
  };

  const switchMode = (nextMode: AnnotationSheetMode) => {
    if (saving || nextMode === mode) return;
    if (nextMode === "free") {
      if (sentenceExcerpt) setFreeExcerpt(sentenceExcerpt);
    } else {
      const flags = deriveSentenceSelection(sentences, freeExcerpt);
      setSentenceFlags(flags && selectedSentenceRange(paragraph, sentences, flags) === freeExcerpt
        ? flags : sentences.map(() => false));
    }
    setMode(nextMode);
    setErrorText(null);
  };

  const handleSave = () => {
    if (writeDisabled) return;
    if (nonContinuous) { setErrorText("请选择连续的原文句子，不能拼接不相邻的内容"); return; }
    if (overLimit) { setErrorText(`所选原文超过 ${ANNOTATION_EXCERPT_MAX} 字，请缩小范围后保存`); return; }
    if (mode === "sentence" && selectedSentenceCount === 0) {
      setErrorText("请至少选择一句再保存");
      return;
    }
    if (isAnnotation && !normalizeAnnotationNote(note)) {setErrorText("请输入批注内容");return;}
    if (!activeExcerpt) {
      setErrorText(mode === "sentence" ? "请至少选择一句再保存" : "请先划选要摘录的文字");
      return;
    }
    setErrorText(null);
    onSave(note, activeExcerpt);
  };

  const cancel = () => { if (!saving) onCancel(); };

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={cancel}
      keyboardAware
      maxHeightRatio={0.86}
      accessibilityLabel="摘录与想法"
    >
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text
            accessibilityRole="header"
            style={[styles.title, { color: tokens.text }]}
            numberOfLines={1}
          >
            {legacy ? "编辑历史记录" : isAnnotation?(hasExisting?"编辑批注":"添加批注"):(hasExisting ? "编辑摘录" : "摘录这一段")}
          </Text>
          <Text style={[styles.subtitle, { color: tokens.muted }]} numberOfLines={1}>
            {bookName} · {formatChapterNo(chapterNo)} · 第 {paraIndex + 1} 段
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭摘录与想法"
          disabled={saving}
          accessibilityState={{ disabled: saving }}
          onPress={cancel}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.6 : 1 }]}
        >
          <AppIcon name="close" size={20} color={tokens.muted} />
        </Pressable>
      </View>

      <ScrollView
        style={{ maxHeight: bodyMaxHeight, flexShrink: 1, minHeight: 0 }}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      >
        {legacy && onKindChange ? <View>
          <Text style={[styles.metaText,{color:tokens.muted,marginBottom:space.xs}]}>{legacyLabel ?? "历史类型未确认"} · 仅主动确认后改变类型</Text>
          <NovelMarkerKindChoice value={intent} disabled={writeDisabled} onChange={onKindChange}/>
        </View> : null}
        <View
          accessibilityRole="tablist"
          accessibilityLabel="摘录方式"
          style={[styles.modeTabs, { backgroundColor: tokens.track }]}
        >
          {(
            [
              { key: "sentence", label: "按句裁剪" },
              { key: "free", label: "自由划词" },
            ] as const
          ).map((tab) => {
            const selected = mode === tab.key;
            return (
              <Pressable
                key={tab.key}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                disabled={saving}
                accessibilityState={{ selected, disabled: saving }}
                onPress={() => switchMode(tab.key)}
                style={[
                  styles.modeTab,
                  selected ? { backgroundColor: tokens.card } : null,
                ]}
              >
                <Text
                  style={[
                    styles.modeTabText,
                    { color: selected ? tokens.accentText : tokens.muted },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {mode === "sentence" ? (
          <View>
            <View style={styles.sentenceHead}>
              <Text style={[styles.sectionLabel, { color: tokens.textSoft }]}>
                选择要摘录的句子
              </Text>
              <Text style={[styles.sentenceCount, { color: tokens.muted }]}>
                已选 {selectedSentenceCount} / {sentences.length} 句
              </Text>
            </View>
            {sentences.map((sentence, index) => {
              const selected = sentenceFlags[index] ?? false;
              return (
                <Pressable
                  key={`${index}-${sentence}`}
                  accessibilityRole="checkbox"
                  accessibilityLabel={`第 ${index + 1} 句，${selected ? "已选，点击取消摘录" : "未选，点击恢复摘录"}`}
                  disabled={saving}
                  accessibilityState={{ checked: selected, disabled: saving }}
                  onPress={() => toggleSentence(index)}
                  style={({ pressed }) => [
                    styles.sentenceRow,
                    {
                      backgroundColor: selected ? tokens.accentSoft : tokens.card,
                      borderColor: selected ? tokens.accent : tokens.cardBorder,
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.checkbox,
                      {
                        backgroundColor: selected ? tokens.accentFill : "transparent",
                        borderColor: selected ? tokens.accentFill : tokens.cardBorderStrong,
                      },
                    ]}
                  >
                    {selected ? <AppIcon name="check" size={13} color={tokens.onAccent} /> : null}
                  </View>
                  <Text style={[styles.sentenceText, { color: tokens.text }]}>{sentence}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : (
          <View>
            <View style={styles.freeHead}>
              <Text style={[styles.sectionLabel, { color: tokens.textSoft }]}>自由划词</Text>
              <Text
                style={[
                  styles.sentenceCount,
                  { color: overLimit ? tokens.warn : tokens.muted },
                ]}
              >
                {activeRawLength} / {ANNOTATION_EXCERPT_MAX} 字
              </Text>
            </View>
            <View style={[styles.excerptBox, { backgroundColor: tokens.track }]}>
              <Text style={[styles.quoteMark, { color: tokens.accentFill }]}>“</Text>
              <Text style={[styles.excerptText, { color: tokens.textSoft }]}>
                {activeExcerpt || "还没有划选文字"}
              </Text>
            </View>
          </View>
        )}
        {overLimit || nonContinuous ? (
          <Text style={[styles.limitHint, { color: tokens.warn }]}>
            {nonContinuous ? "请选择连续的原文句子" : `所选原文超过 ${ANNOTATION_EXCERPT_MAX} 字，请缩小范围`}
          </Text>
        ) : null}
        {onRequestReselect && (mode === "free" || overLimit || nonContinuous) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新划词"
            disabled={writeDisabled}
            accessibilityState={{ disabled: writeDisabled }}
            onPress={onRequestReselect}
            style={({ pressed }) => [
              styles.reselectButton,
              {
                backgroundColor: tokens.card,
                borderColor: tokens.cardBorderStrong,
                opacity: pressed ? 0.75 : 1,
              },
            ]}
          >
            <Text style={[styles.reselectText, { color: tokens.accentText }]}>重新划词</Text>
          </Pressable>
        ) : null}

        {errorText ? (
          <Text role="alert" style={[styles.errorText, { color: tokens.danger }]}>
            {errorText}
          </Text>
        ) : null}

        <Text style={[styles.noteLabel, { color: tokens.textSoft }]}>
          {isAnnotation?`批注内容（最多 ${ANNOTATION_NOTE_MAX} 字）`:legacy && !activeKind ? `历史附记（可选，最多 ${ANNOTATION_NOTE_MAX} 字）` : `想法（可选，最多 ${ANNOTATION_NOTE_MAX} 字）`}
        </Text>
        <TextInput
          key={sessionKey}
          accessibilityLabel={isAnnotation?"批注内容":legacy && !activeKind ? "历史附记" : "想法"}
          autoFocus={visible && isAnnotation && !legacy}
          value={note}
          editable={!saving}
          onChangeText={handleChangeText}
          multiline
          maxLength={ANNOTATION_NOTE_MAX}
          placeholder={isAnnotation?"写下这处文字的批注…":legacy && !activeKind ? "补充历史附记…" : "写下此刻的想法…"}
          placeholderTextColor={tokens.faint}
          underlineColorAndroid="transparent"
          textAlignVertical="top"
          style={[
            styles.input,
            {
              backgroundColor: tokens.card,
              borderColor: tokens.cardBorderStrong,
              color: tokens.text,
            },
          ]}
        />
        <View style={styles.metaRow}>
          <Text style={[styles.metaText, { color: tokens.muted }]}>摘录为原文快照，不改动电脑原稿</Text>
          <Text
            style={[styles.metaCount, { color: tokens.muted }]}
            accessibilityLabel={`已写 ${noteCount} 字，最多 ${ANNOTATION_NOTE_MAX} 字`}
          >
            {noteCount} / {ANNOTATION_NOTE_MAX}
          </Text>
        </View>

        <View style={styles.hintRow}>
          <AppIcon name="info" size={14} color={blockedMessage ? tokens.warn : tokens.faint} />
          <Text role={blockedMessage ? "alert" : undefined} style={[styles.hintText, { color: blockedMessage ? tokens.warn : tokens.muted }]}>
            {blockedMessage ?? (waitingKindCapability ? "已保存在本机，等待电脑支持类型同步。" : destination === "paired" ? "先保存到本机，连接支持同步的电脑后自动同步。" : "只保存在这台手机，不自动绑定或同步。")}
          </Text>
        </View>
        {blockedMessage ? (
          <View style={styles.recoveryRow}>
            {onRetryRead ? <Pressable accessibilityRole="button" accessibilityLabel="重新读取批注" onPress={onRetryRead} style={styles.recoveryButton}>
              <Text style={[styles.recoveryText, { color: tokens.accentText }]}>重试读取</Text>
            </Pressable> : null}
            {noteCount > 0 && onCopyDraft ? <Pressable accessibilityRole="button" accessibilityLabel="复制未保存内容" onPress={() => onCopyDraft(note)} style={styles.recoveryButton}>
              <Text style={[styles.recoveryText, { color: tokens.accentText }]}>复制未保存内容</Text>
            </Pressable> : null}
          </View>
        ) : null}

        {hasExisting ? (
          <View style={styles.deleteRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="删除这条摘录与想法"
              disabled={writeDisabled}
              accessibilityState={{ disabled: writeDisabled }}
              onPress={onAskDelete}
              style={({ pressed }) => [styles.deleteButton, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Text style={[styles.deleteText, { color: tokens.danger }]}>{isAnnotation?"删除批注":legacy?"删除历史记录":"删除摘录"}</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={saveLabel}
          disabled={writeDisabled}
          accessibilityState={{ disabled: writeDisabled, busy: saving }}
          onPress={handleSave}
          style={({ pressed }) => [
            styles.actionButton,
            { backgroundColor: writeDisabled ? tokens.track : tokens.accentFill, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Text style={[styles.actionText, styles.saveText, { color: writeDisabled ? tokens.muted : tokens.onAccent }]}>
            {saveLabel}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="取消"
          disabled={saving}
          accessibilityState={{ disabled: saving }}
          onPress={cancel}
          style={({ pressed }) => [
            styles.actionButton,
            styles.cancelButton,
            {
              backgroundColor: tokens.card,
              borderColor: tokens.cardBorderStrong,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <Text style={[styles.actionText, { color: tokens.textSoft }]}>取消</Text>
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
    paddingRight: 0,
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
  body: { paddingHorizontal: 2, paddingBottom: space.xs },
  modeTabs: {
    flexDirection: "row",
    padding: 3,
    borderRadius: radius.control,
    marginBottom: space.md,
  },
  modeTab: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.control - 2,
  },
  modeTabText: { fontSize: font.meta, fontWeight: "600" },
  sentenceHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    marginBottom: space.xs,
    paddingHorizontal: 2,
  },
  freeHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    marginBottom: space.xs,
    paddingHorizontal: 2,
  },
  sectionLabel: { fontSize: font.label, fontWeight: "600" },
  sentenceCount: { fontSize: font.label, fontVariant: ["tabular-nums"] },
  sentenceRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.sm,
    minHeight: 44,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    marginBottom: space.xs,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  checkbox: {
    width: 20,
    height: 20,
    marginTop: 1,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  sentenceText: { flex: 1, minWidth: 0, fontSize: font.meta, lineHeight: 22 },
  excerptBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    borderRadius: radius.control,
  },
  quoteMark: {
    flexShrink: 0,
    marginTop: -2,
    fontSize: font.page,
    lineHeight: 24,
    fontWeight: "700",
  },
  excerptText: {
    flex: 1,
    minWidth: 0,
    fontSize: font.meta,
    lineHeight: 23,
  },
  limitHint: { marginTop: 6, paddingHorizontal: 2, fontSize: font.label, lineHeight: 18 },
  reselectButton: {
    alignSelf: "flex-start",
    minHeight: 44,
    marginTop: space.xs,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  reselectText: { fontSize: font.meta, fontWeight: "600" },
  errorText: { marginTop: space.sm, paddingHorizontal: 2, fontSize: font.label, lineHeight: 18 },
  noteLabel: {
    marginTop: 14,
    marginBottom: 6,
    marginHorizontal: 2,
    fontSize: font.label,
    fontWeight: "600",
  },
  input: {
    minHeight: 92,
    maxHeight: 160,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: font.meta,
    lineHeight: 22,
  },
  metaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 10,
    marginTop: 6,
    marginHorizontal: 2,
  },
  metaText: { flex: 1, minWidth: 0, fontSize: font.label },
  metaCount: { fontSize: font.label, fontVariant: ["tabular-nums"] },
  hintRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 2,
  },
  hintText: { flex: 1, minWidth: 0, fontSize: font.label, lineHeight: 18 },
  recoveryRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm },
  recoveryButton: { minHeight: 44, justifyContent: "center", paddingHorizontal: 6 },
  recoveryText: { fontSize: font.label, fontWeight: "600" },
  deleteRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    marginTop: 2,
  },
  deleteButton: {
    minHeight: 44,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  deleteText: { fontSize: font.meta, fontWeight: "600" },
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
  cancelButton: { borderWidth: StyleSheet.hairlineWidth },
  actionText: { fontSize: font.body, fontWeight: "700" },
  saveText: { fontWeight: "700" },
});