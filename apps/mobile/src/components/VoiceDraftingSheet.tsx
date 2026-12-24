// J 口述续写面板：真实 SpeechRecognizer 转写。
// 取消/关闭只释放麦克风并退出，不调用插入回调；插入、替换、文末追加由编辑器落地。
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Linking,
  PermissionsAndroid,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { BottomSheet } from "./BottomSheet";
import { AppIcon } from "./icons/AppIcon";
import { useToast } from "../feedback/ToastProvider";
import { createNote } from "../db/notes";
import { useWindowInsets } from "../lib/insets";
import { countNovelDraftWords } from "../lib/novelEditDrafts";
import {
  cancelSpeechListening,
  getSpeechCapabilities,
  listenOnce,
  stopSpeechListening,
  type SpeechCapabilities,
} from "../../modules/speech-recognition";
import {
  buildVoiceInspirationBody,
  buildVoiceInspirationTitle,
  classifyVoiceError,
  formatVoiceDuration,
  hasNonCollapsedSelection,
  isVoiceCancellationError,
  normalizeVoiceTranscript,
  voiceDraftReducer,
  type VoiceDraftState,
  type VoiceInsertMode,
  type VoiceTextSelection,
} from "../lib/voiceDrafting";

interface VoiceDraftingSheetProps {
  visible: boolean;
  chapterTitle?: string;
  content?: string;
  selection?: VoiceTextSelection;
  onClose: () => void;
  onInsert: (
    text: string,
    mode: VoiceInsertMode,
    selection: VoiceTextSelection,
    meta?: { onDevice?: boolean },
  ) => void;
  onSavedInspiration?: (title: string) => void;
}

const COLORS = {
  paper: "#FBF8F1",
  field: "#F7F1E4",
  card: "#FFFDF8",
  line: "#E7DDCB",
  strongLine: "#D8CAB2",
  ink: "#2C2620",
  soft: "#5D5346",
  muted: "#8B7F6D",
  faint: "#B0A592",
  accent: "#4F46E5",
  accentText: "#4338CA",
  accentSoft: "#ECE9FF",
  danger: "#B91C1C",
  dangerBg: "#FDECEC",
  track: "#F0E8D9",
  warnBg: "#FDF3E3",
  warnText: "#B45309",
};

const BAR_COUNT = 7;

export function VoiceDraftingSheet({
  visible,
  chapterTitle,
  content = "",
  selection,
  onClose,
  onInsert,
  onSavedInspiration,
}: VoiceDraftingSheetProps) {
  const { showToast } = useToast();
  const insets = useWindowInsets();
  const bottomSpace = Math.max(insets.bottom, 12) + 12;

  const [state, dispatch] = useReducer(
    voiceDraftReducer,
    { start: 0, end: 0 },
    (initialSelection): VoiceDraftState => ({
      phase: "idle",
      partial: "",
      transcript: "",
      elapsedMs: 0,
      errorCode: null,
      errorMessage: "",
      onDevice: false,
      selection: initialSelection,
    }),
  );
  const [savingInspiration, setSavingInspiration] = useState(false);
  const generationRef = useRef(0);
  const onCloseRef = useRef(onClose);
  const selectionRef = useRef(selection);
  const chapterTitleRef = useRef(chapterTitle);
  onCloseRef.current = onClose;
  selectionRef.current = selection;
  chapterTitleRef.current = chapterTitle;

  const waveValues = useRef(
    Array.from({ length: BAR_COUNT }, () => new Animated.Value(0.35)),
  ).current;

  const startListening = async (generation: number) => {
    let capabilities: SpeechCapabilities | null = null;
    try {
      capabilities = await getSpeechCapabilities();
    } catch {
      capabilities = null;
    }
    if (generation !== generationRef.current) return;

    if (!capabilities || !capabilities.available) {
      dispatch({
        type: "FAIL",
        code: "unavailable",
        message: capabilities?.reason || "当前设备没有可用的语音识别服务",
      });
      return;
    }

    if (!capabilities.permission) {
      let granted: string = PermissionsAndroid.RESULTS.DENIED;
      try {
        granted = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        );
      } catch {
        granted = PermissionsAndroid.RESULTS.DENIED;
      }
      if (generation !== generationRef.current) return;
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        dispatch({
          type: "FAIL",
          code: "permission",
          message: "需要麦克风权限才能口述",
        });
        return;
      }
    }

    dispatch({ type: "START" });
    try {
      const result = await listenOnce({
        language: "zh-CN",
        maxDurationMs: 60_000,
        onPartial: (text) => {
          if (generation === generationRef.current) {
            dispatch({ type: "PARTIAL", text });
          }
        },
      });
      if (generation !== generationRef.current) return;
      dispatch({
        type: "FINISH",
        text: result.text,
        onDevice: result.onDevice,
      });
    } catch (error) {
      if (generation !== generationRef.current) return;
      if (isVoiceCancellationError(error)) {
        dispatch({ type: "CLOSE" });
        return;
      }
      const classified = classifyVoiceError(error, capabilities);
      dispatch({ type: "FAIL", code: classified.code, message: classified.message });
    }
  };

  useEffect(() => {
    if (!visible) return;
    const generation = ++generationRef.current;
    const initial = selectionRef.current ?? { start: 0, end: 0 };
    dispatch({ type: "OPEN", selection: initial });
    void startListening(generation);
    return () => {
      if (generation === generationRef.current) {
        cancelSpeechListening();
      }
    };
    // 仅在面板打开时启动；重试由 retry 显式调用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => {
    if (state.phase !== "listening") return;
    const startedAt = Date.now() - state.elapsedMs;
    const timer = setInterval(() => {
      dispatch({ type: "TICK", elapsedMs: Date.now() - startedAt });
    }, 250);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase]);

  useEffect(() => {
    if (state.phase !== "listening") {
      waveValues.forEach((value) => value.stopAnimation());
      return;
    }
    const loops = waveValues.map((value, index) =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(value, {
            toValue: 1,
            duration: 480 + index * 45,
            useNativeDriver: true,
          }),
          Animated.timing(value, {
            toValue: 0.35,
            duration: 480 + index * 45,
            useNativeDriver: true,
          }),
        ]),
      ),
    );
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [state.phase, waveValues]);

  const close = () => {
    generationRef.current += 1;
    cancelSpeechListening();
    dispatch({ type: "CLOSE" });
    onCloseRef.current();
  };

  const handleStop = () => {
    if (state.phase !== "listening" && state.phase !== "processing") return;
    dispatch({ type: "STOP" });
    stopSpeechListening();
  };

  const handleRetry = () => {
    const generation = ++generationRef.current;
    dispatch({ type: "RETRY" });
    void startListening(generation);
  };

  const handleOpenSettings = async () => {
    try {
      await Linking.openSettings();
    } catch {
      showToast("无法打开系统设置，请手动开启麦克风权限", "danger");
    }
  };

  const handleSaveInspiration = async () => {
    const text = normalizeVoiceTranscript(state.transcript);
    if (!text || savingInspiration) return;
    setSavingInspiration(true);
    const title = buildVoiceInspirationTitle(chapterTitleRef.current);
    try {
      await createNote({
        title,
        body: buildVoiceInspirationBody(text, chapterTitleRef.current),
      });
      showToast(`已存为灵感：${title}`);
      onSavedInspiration?.(title);
    } catch {
      showToast("灵感保存失败，请稍后重试", "danger");
    } finally {
      setSavingInspiration(false);
    }
  };

  const selectedText = useMemo(() => {
    if (!hasNonCollapsedSelection(state.selection)) return "";
    return content.slice(state.selection.start, state.selection.end);
  }, [content, state.selection]);
  const selectedWords = countNovelDraftWords(selectedText);
  const hasSelection = hasNonCollapsedSelection(state.selection);
  const isListening = state.phase === "listening" || state.phase === "processing";

  const renderListening = () => (
    <View>
      <View style={styles.titleRow}>
        <AppIcon name="mic" size={18} color={COLORS.ink} />
        <Text style={styles.title}>正在听写</Text>
      </View>
      <Text style={styles.subtitle}>停止后可确认文字再插入；取消不会改动草稿</Text>

      <View style={styles.waveRow}>
        <View style={styles.wave}>
          {waveValues.map((value, index) => (
            <Animated.View
              key={index}
              style={[
                styles.waveBar,
                { transform: [{ scaleY: value }] },
              ]}
            />
          ))}
        </View>
        <View style={styles.timerPill}>
          <Text style={styles.timerText}>{formatVoiceDuration(state.elapsedMs)}</Text>
        </View>
      </View>

      <View style={styles.transcriptCard}>
        <Text style={styles.transcriptText}>
          {state.partial || "正在听，请开始口述…"}
        </Text>
      </View>

      <View style={styles.buttonRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="取消口述"
          onPress={close}
          style={({ pressed }) => [styles.secondaryButton, { opacity: pressed ? 0.72 : 1 }]}
        >
          <Text style={styles.secondaryText}>✕ 取消</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="停止口述并预览"
          onPress={handleStop}
          disabled={state.phase === "processing"}
          style={({ pressed }) => [
            styles.stopButton,
            { opacity: state.phase === "processing" ? 0.6 : pressed ? 0.85 : 1 },
          ]}
        >
          <Text style={styles.stopText}>
            {state.phase === "processing" ? "识别中…" : "■ 停止"}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  const renderPreview = () => (
    <View>
      <Text style={styles.titleCenter}>转写完成</Text>
      <Text style={styles.subtitleCenter}>可先检查文字，再选择插入方式</Text>

      <View style={styles.transcriptCard}>
        <Text style={styles.transcriptText}>{state.transcript}</Text>
      </View>

      <Text style={styles.resultMeta}>转写结果 · 确认后写入正文</Text>

      {hasSelection ? (
        <View style={styles.selectionHint}>
          <Text style={styles.selectionHintText}>
            将替换所选 {selectedWords} 字
          </Text>
          <Text style={styles.selectionHintMuted}>确认后写入正文，可撤销</Text>
        </View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={hasSelection ? "替换所选文字" : "插入光标处"}
        onPress={() =>
          onInsert(
            state.transcript,
            hasSelection ? "replace" : "cursor",
            state.selection,
            { onDevice: state.onDevice },
          )
        }
        style={({ pressed }) => [styles.primaryButton, { opacity: pressed ? 0.86 : 1 }]}
      >
        <Text style={styles.primaryText}>
          ＋ {hasSelection ? "替换所选" : "插入光标处"}
        </Text>
      </Pressable>

      <View style={styles.secondaryRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="插入到文末"
          onPress={() =>
            onInsert(state.transcript, "end", state.selection, {
              onDevice: state.onDevice,
            })
          }
          style={({ pressed }) => [styles.softButton, { opacity: pressed ? 0.72 : 1 }]}
        >
          <Text style={styles.softText}>＋ 插入到文末</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="存为灵感"
          onPress={handleSaveInspiration}
          disabled={savingInspiration}
          style={({ pressed }) => [styles.softButton, { opacity: savingInspiration ? 0.6 : pressed ? 0.72 : 1 }]}
        >
          <Text style={styles.softText}>
            {savingInspiration ? "保存中…" : "▤ 存为灵感"}
          </Text>
        </Pressable>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="重新听写"
        onPress={handleRetry}
        style={({ pressed }) => [styles.retryButton, { opacity: pressed ? 0.65 : 1 }]}
      >
        <Text style={styles.retryText}>↻ 重新听写</Text>
      </Pressable>

      {state.onDevice ? (
        <Text style={styles.offlineNote}>已使用本机识别；草稿保存后会在联网时同步。</Text>
      ) : null}
    </View>
  );

  const renderError = () => {
    const isNoMatch = state.errorCode === "no_match" || state.errorCode === "timeout";
    const title = isNoMatch
      ? "没听清，再试一次"
      : state.errorCode === "network"
        ? "网络连接不可用"
        : "语音识别失败";
    const description = isNoMatch
      ? "没有识别到有效内容，本次不会改动正文。"
      : state.errorMessage || "请检查麦克风与网络后再试一次；本次不会改动正文。";
    return (
      <View>
        <View style={styles.errorIcon}>
          <AppIcon name="warning" size={28} color={COLORS.warnText} />
        </View>
        <Text style={styles.titleCenter}>{title}</Text>
        <Text style={styles.subtitleCenter}>{description}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="再试一次"
          onPress={handleRetry}
          style={({ pressed }) => [styles.primaryButton, { opacity: pressed ? 0.86 : 1 }]}
        >
          <Text style={styles.primaryText}>再试一次</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="取消口述"
          onPress={close}
          style={({ pressed }) => [styles.ghostButton, { opacity: pressed ? 0.7 : 1 }]}
        >
          <Text style={styles.ghostText}>取消</Text>
        </Pressable>
      </View>
    );
  };

  const renderPermission = () => (
    <View>
      <View style={[styles.errorIcon, { backgroundColor: COLORS.dangerBg }]}>
        <AppIcon name="mic" size={28} color={COLORS.danger} />
      </View>
      <Text style={styles.titleCenter}>需要麦克风权限才能口述</Text>
      <Text style={styles.subtitleCenter}>
        请在系统设置中允许 TaskDock 使用麦克风，然后返回重试。
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="去设置"
        onPress={handleOpenSettings}
        style={({ pressed }) => [styles.primaryButton, { opacity: pressed ? 0.86 : 1 }]}
      >
        <Text style={styles.primaryText}>去设置</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="取消口述"
        onPress={close}
        style={({ pressed }) => [styles.ghostButton, { opacity: pressed ? 0.7 : 1 }]}
      >
        <Text style={styles.ghostText}>取消</Text>
      </Pressable>
    </View>
  );

  const renderUnavailable = () => (
    <View>
      <View style={styles.errorIcon}>
        <AppIcon name="warning" size={28} color={COLORS.warnText} />
      </View>
      <Text style={styles.titleCenter}>当前设备无法口述</Text>
      <Text style={styles.subtitleCenter}>{state.errorMessage}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="知道了"
        onPress={close}
        style={({ pressed }) => [styles.primaryButton, { opacity: pressed ? 0.86 : 1 }]}
      >
        <Text style={styles.primaryText}>知道了</Text>
      </Pressable>
    </View>
  );

  const renderChecking = () => (
    <View style={styles.checking}>
      <ActivityIndicator color={COLORS.accent} />
      <Text style={styles.subtitleCenter}>正在准备麦克风…</Text>
    </View>
  );

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={close}
      accessibilityLabel="口述续写"
      maxHeightRatio={0.78}
    >
      <View style={[styles.paper, { paddingBottom: bottomSpace }]}>
        <View style={styles.grabber} />
        {state.phase === "checking"
          ? renderChecking()
          : isListening
            ? renderListening()
            : state.phase === "preview"
              ? renderPreview()
              : state.phase === "permission"
                ? renderPermission()
                : state.phase === "unavailable"
                  ? renderUnavailable()
                  : renderError()}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  paper: {
    marginHorizontal: -16,
    marginTop: -48,
    paddingHorizontal: 18,
    paddingTop: 10,
    backgroundColor: COLORS.paper,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  grabber: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#E3D8C2",
    alignSelf: "center",
    marginBottom: 12,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  title: {
    fontSize: 16.5,
    lineHeight: 23,
    fontWeight: "800",
    color: COLORS.ink,
  },
  titleCenter: {
    fontSize: 16.5,
    lineHeight: 23,
    fontWeight: "800",
    color: COLORS.ink,
    textAlign: "center",
  },
  subtitle: {
    marginTop: 4,
    fontSize: 11.5,
    lineHeight: 17,
    color: COLORS.muted,
    textAlign: "center",
  },
  subtitleCenter: {
    marginTop: 4,
    marginBottom: 14,
    fontSize: 11.5,
    lineHeight: 17,
    color: COLORS.muted,
    textAlign: "center",
  },
  waveRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    marginVertical: 14,
  },
  wave: {
    height: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  waveBar: {
    width: 4,
    height: 28,
    borderRadius: 999,
    backgroundColor: COLORS.accent,
  },
  timerPill: {
    minWidth: 64,
    height: 28,
    paddingHorizontal: 12,
    borderRadius: 999,
    backgroundColor: COLORS.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  timerText: {
    color: COLORS.accentText,
    fontSize: 13,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  transcriptCard: {
    minHeight: 118,
    maxHeight: 200,
    backgroundColor: COLORS.field,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.line,
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 12,
    marginBottom: 10,
  },
  transcriptText: {
    color: COLORS.ink,
    fontSize: 14,
    lineHeight: 27,
  },
  resultMeta: {
    marginBottom: 10,
    color: COLORS.muted,
    fontSize: 11.5,
    fontWeight: "700",
  },
  buttonRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 14,
  },
  primaryButton: {
    minHeight: 48,
    borderRadius: 13,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    marginTop: 12,
  },
  primaryText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "800",
  },
  secondaryButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: 13,
    backgroundColor: COLORS.track,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryText: {
    color: COLORS.soft,
    fontSize: 14,
    fontWeight: "800",
  },
  stopButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: 13,
    backgroundColor: COLORS.dangerBg,
    alignItems: "center",
    justifyContent: "center",
  },
  stopText: {
    color: COLORS.danger,
    fontSize: 14,
    fontWeight: "800",
  },
  secondaryRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 9,
  },
  softButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: COLORS.track,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  softText: {
    color: COLORS.soft,
    fontSize: 13,
    fontWeight: "800",
  },
  retryButton: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  retryText: {
    color: COLORS.accentText,
    fontSize: 13,
    fontWeight: "700",
  },
  selectionHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 10,
    flexWrap: "wrap",
  },
  selectionHintText: {
    color: COLORS.accentText,
    backgroundColor: COLORS.accentSoft,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 12,
    fontWeight: "800",
  },
  selectionHintMuted: {
    color: COLORS.muted,
    fontSize: 12,
  },
  offlineNote: {
    marginTop: 6,
    color: COLORS.muted,
    fontSize: 11,
    lineHeight: 16,
    textAlign: "center",
  },
  errorIcon: {
    width: 60,
    height: 60,
    borderRadius: 18,
    backgroundColor: COLORS.warnBg,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    marginBottom: 12,
  },
  ghostButton: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  ghostText: {
    color: COLORS.accentText,
    fontSize: 14,
    fontWeight: "700",
  },
  checking: {
    minHeight: 150,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
});
