// 统一采集中心：拍照 / 相册 / 文件 / 文本 / 语音速记共用一条「暂存 → 预览 → 统一保存」流程。
//
// 为什么是一个页面而不是四个工具页：
// - 用户不用为每种来源各学一套保存流程；采集入口（工具页、系统分享、桌面快捷方式）都落到这里；
// - 暂存项已经落库（`capture_stash`），应用被杀后下一次打开还能恢复，不会「刚拍的照片丢了」；
// - 保存目标（收集箱 / 任务 / 笔记）在底部一次选完，附件随归属一起转正（见 db/captureSave.ts）。
//
// 边界：
// - 不接管桌面端的大工作台；不放「开发中」占位按钮，每个按钮都有真实行为；
// - 图片/音频只在本机处理，不上传；需要送电脑时走既有文件互传通道（同步页可开自动传送）；
// - 语音两种方式互斥：录音保留原始音频（转写靠手动补要点），转文字走系统 SpeechRecognizer
//   直接写进正文、不生成音频文件；二者不能同时占用麦克风，切换时先停另一方；
// - 系统识别能力按机型探测（Android 13+ 才有纯离线识别），探测不到就禁用该方式并说明原因，
//   绝不把「没识别出内容」写成一段编造的文字。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Image,
  Linking,
  PermissionsAndroid,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { File } from "expo-file-system";

import VoiceRecorder, { voiceRecorderAvailable } from "../../modules/voice-recorder";
import {
  cancelSpeechListening,
  getSpeechCapabilities,
  listenOnce,
  speechRecognitionAvailable,
  stopSpeechListening,
  type SpeechCapabilities,
} from "../../modules/speech-recognition";
import type { ShareIntentPayload } from "../../modules/share-intent";
import { AppBar } from "../components/AppBar";
import { Badge } from "../components/Badge";
import { GlassCard } from "../components/GlassCard";
import { iconTileRadius } from "../components/IconTile";
import { PermissionSheet } from "../components/PermissionSheet";
import { PressableScale } from "../components/PressableScale";
import {
  QuickTaskConfirmSheet,
  type QuickTaskConfirmValue,
} from "../components/QuickTaskConfirmSheet";
import { SegmentedControl } from "../components/SegmentedControl";
import { useToast } from "../feedback/ToastProvider";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { AppIcon, type IconName } from "../components/icons/AppIcon";
import {
  addStashItem,
  listStash,
  removeStashItem,
  removeStashItems,
  stashTotalBytes,
  updateStashItem,
} from "../db/captureStash";
import {
  saveCapture,
  type SaveCaptureTaskFields,
  type SaveDestination,
} from "../db/captureSave";
import { getSetting } from "../db/kv";
import { loadConnection } from "../db/syncConnection";
import { requestAutoSync } from "../lib/sync/autoSync";
import { transferAttachmentsByIds } from "../lib/sync/attachmentTransfer";
import {
  MAX_CAPTURE_ITEMS,
  deleteStoredFileQuietly,
  fileUriFromPath,
  pathFromFileUri,
  persistIntoCaptureStore,
} from "../lib/capture/storage";
import { describeQuotaRejection, planCaptureBatch } from "../lib/capture/limits";
import { pendingTaskGroupTitle } from "./taskGroups";
import { clearCaptureDraft, loadCaptureDraft, saveCaptureDraft } from "../lib/capture/draft";
import { formatBytes, formatDuration } from "../lib/capture/summary";
import { describeError } from "../lib/errors";
import { newId } from "../lib/id";
import { useWindowInsets } from "../lib/insets";
import { classifyVoiceError, isVoiceCancellationError } from "../lib/voiceDrafting";
import type { CaptureIntent, Nav, RouteKey } from "../lib/nav";
import { consumePendingShare, subscribePendingShare } from "../lib/pendingShare";
import { notifyWidgetDataChanged } from "../lib/widgetSnapshot";
import { SNOOZE_SETTING_KEY } from "../notifications/reminderEngine";
import { scheduleReminder } from "../notifications/reminders";
import { offerImageDraft, offerLinkDraft, offerSnippetDraft, offerTextDraft } from "../features/tools/shareIntake";
import { sendToolFileToDesktop } from "../features/tools/shared/sendToDesktop";
import { describeRecurrence, parseRecurrence } from "../domain/recurrence";
import { buildQuickTaskDraft, type QuickTaskDraft } from "../domain/quickTaskParse";
import { formatDue } from "../domain/taskQuery";
import type { CaptureSource, StashedItem } from "../domain/types";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

type Mode = "compose" | "camera" | "voice";

const DESTINATION_OPTIONS: { value: SaveDestination; label: string }[] = [
  { value: "capture", label: "收集箱" },
  { value: "task", label: "任务" },
  { value: "note", label: "笔记" },
];

const SOURCE_LABEL: Record<CaptureSource, string> = {
  manual: "手动",
  camera: "相机",
  album: "相册",
  share: "系统分享",
  voice: "录音",
  file: "文件",
};

/** 语音页的两种方式：录音保留音频；转文字不产生音频文件。 */
const VOICE_TABS: { value: "record" | "dictate"; label: string; disabled?: boolean }[] = [
  { value: "record", label: "录音保存" },
  { value: "dictate", label: "转成文字", disabled: !speechRecognitionAvailable },
];

/** 采集意图 → 初始页面模式；「说一句」要有系统语音识别才直接进语音页，否则退回正文输入 */
function modeForIntent(next: CaptureIntent): Mode {
  if (next === "camera") return "camera";
  if (next === "voice") return "voice";
  if (next === "quick_task") return speechRecognitionAvailable ? "voice" : "compose";
  return "compose";
}

/** 「说一句」直接落在「转成文字」分段；其它语音入口保持默认的「录音保存」 */
function voiceTabForIntent(next: CaptureIntent): "record" | "dictate" {
  return next === "quick_task" && speechRecognitionAvailable ? "dictate" : "record";
}

/** 任务去向：既有「直接写任务」与新的「说一句，成一条」都落在任务 */
function destinationForIntent(next: CaptureIntent): SaveDestination {
  return next === "task" || next === "quick_task" ? "task" : "capture";
}

const QUICK_TASK_NO_SPEECH_COPY = "本机不支持语音识别，可直接打字。";

/** 一句话解析结果的一行摘要（给正文输入区的实时预览用）；没有结构化信息时返回 null */
function quickDraftSummary(draft: QuickTaskDraft, now: number): string | null {
  if (!draft.structured) return null;
  const parts: string[] = [];
  const due = draft.dueAt != null ? formatDue(draft.dueAt, now) : null;
  if (due) parts.push(due);
  if (draft.dueAt != null && !draft.parsed.hasExplicitTime) parts.push("默认上午 9 点");
  const rule = parseRecurrence(draft.recurrenceRule);
  if (rule) parts.push(describeRecurrence(rule));
  if (draft.dueInPast) {
    parts.push("时间已过");
  } else if (draft.remindAt != null) {
    parts.push(
      draft.advanceMinutes != null ? `提前 ${draft.advanceMinutes} 分钟提醒` : "到点提醒",
    );
  } else if (draft.reminderInPast) {
    parts.push("提前提醒时间已过");
  }
  return parts.join(" · ");
}

function itemIcon(item: StashedItem): IconName {
  if (item.kind === "image") return "fileImage";
  if (item.kind === "audio") return "fileAudio";
  return "fileGeneric";
}

/** 分享文本是否是一个可以直接保存为资料/GitHub 的链接（只认 http/https）。 */
function isHttpLink(text: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(text.trim());
}

/**
 * 原生模块拒绝调用时，Expo 会把整段 `Call to function ... rejected. → Caused by:
 * java.lang.IllegalStateException: xxx` 塞进 Error.message。用户在屏幕上只需要
 * 最后那段业务原因，这里剥掉调用栈前缀，避免 toast 里出现内部函数名。
 */
function voiceErrorText(error: unknown): string {
  const raw = describeError(error);
  const tail = raw.split("Caused by:").pop() ?? raw;
  const business = tail.split("IllegalStateException:").pop() ?? tail;
  const cleaned = business.replace(/\s+/g, " ").trim();
  return (cleaned || "录音模块调用失败").slice(0, 60);
}

export function CaptureScreen({
  nav,
  onDataChanged,
  intent = "capture",
  intentNonce,
}: {
  nav: Nav;
  onDataChanged: () => void;
  intent?: CaptureIntent;
  /** 采集中心已打开时收到新快捷动作：序号变化代表用户重新选择了模式 */
  intentNonce?: number;
}) {
  const { tokens } = useTheme();
  const insets = useWindowInsets();
  const [permission, requestPermission] = useCameraPermissions();
  /** 采集会话幂等键：整屏生命周期内复用，重复点保存不会落两条收集箱记录 */
  const sessionId = useRef(newId("cap"));
  const appliedIntentNonce = useRef(intentNonce ?? 0);
  const [mode, setMode] = useState<Mode>(() => modeForIntent(intent));
  const [text, setText] = useState("");
  const [items, setItems] = useState<StashedItem[]>([]);
  const [destination, setDestination] = useState<SaveDestination>(() =>
    destinationForIntent(intent),
  );
  /** 「说一句，成一条」确认卡：解析出结构化信息时先给用户确认再创建 */
  const [taskConfirmOpen, setTaskConfirmOpen] = useState(false);
  const [pendingTask, setPendingTask] = useState<QuickTaskDraft | null>(null);
  /** 当前入口是不是「说一句，成一条」：只影响标题/占位文案，不影响保存逻辑 */
  const [quickEntry, setQuickEntry] = useState(intent === "quick_task");
  const [sendToDesktop, setSendToDesktop] = useState(false);
  const [paired, setPaired] = useState(false);
  const [staging, setStaging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  /** 刚创建的任务：结果卡据此显示标题、「已加入任务页」说明与「查看任务」入口 */
  const [savedTask, setSavedTask] = useState<{
    id: string;
    title: string;
    dueAt: number | null;
  } | null>(null);
  /** 记录因超限/权限被拒绝的分享项，必须显示给用户，不能静默吞掉 */
  const [rejected, setRejected] = useState<string[]>([]);
  const [recording, setRecording] = useState(false);
  const [recordStartedAt, setRecordStartedAt] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  /** 系统分享进来的内容：给「分享快捷处理」用；只保留本次分享，不覆盖用户输入 */
  const [shareQuick, setShareQuick] = useState<{
    text: string;
    imageUri: string | null;
    imageName: string;
    mime: string;
  } | null>(null);
  const [shareSending, setShareSending] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceResultId, setVoiceResultId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [shotBusy, setShotBusy] = useState(false);
  const cameraRef = useRef<CameraView>(null);
  const [transcripts, setTranscripts] = useState<Record<string, string>>({});
  /** 语音页的两种模式：录音保存音频 / 直接转成文字（互斥，不能同时占用麦克风） */
  const [voiceTab, setVoiceTab] = useState<"record" | "dictate">(() =>
    voiceTabForIntent(intent),
  );
  const [dictating, setDictating] = useState(false);
  const [dictateBusy, setDictateBusy] = useState(false);
  const [dictatePartial, setDictatePartial] = useState("");
  const [speechCap, setSpeechCap] = useState<SpeechCapabilities | null>(null);
  /** 麦克风 / 相机被系统永久关闭（不再询问）时的应用内兜底弹层 */
  const [micHelpOpen, setMicHelpOpen] = useState(false);
  const [cameraHelpOpen, setCameraHelpOpen] = useState(false);

  const { showToast } = useToast();

  // 采集中心已打开时再次收到快捷动作（热启动）：切到用户这次选择的模式。
  // 不能只依赖首次挂载的 intent，也不能因为「页面已存在」就静默忽略。
  useEffect(() => {
    if (intentNonce === undefined) return;
    if (intentNonce === appliedIntentNonce.current) return;
    appliedIntentNonce.current = intentNonce;
    const nextMode = modeForIntent(intent);
    setMode(nextMode);
    setDestination(destinationForIntent(intent));
    setVoiceTab(voiceTabForIntent(intent));
    setQuickEntry(intent === "quick_task");
    setTaskConfirmOpen(false);
    setPendingTask(null);
    setResult(null);
    setSavedTask(null);
    if (intent === "quick_task" && !speechRecognitionAvailable) {
      showToast(QUICK_TASK_NO_SPEECH_COPY, "warn");
    }
  }, [intent, intentNonce, showToast]);

  // 首次从「说一句」进入但设备没有语音识别：提示一次，引导直接用键盘打字（同样会识别时间）
  const quickNoSpeechNotified = useRef(false);
  useEffect(() => {
    if (intent !== "quick_task" || speechRecognitionAvailable) return;
    if (quickNoSpeechNotified.current) return;
    quickNoSpeechNotified.current = true;
    showToast(QUICK_TASK_NO_SPEECH_COPY, "warn");
  }, [intent, showToast]);

  // 暂存项的可信计数：批量导入连续 await 期间 React state 不会及时更新，
  // 只读 state 会把 7 项 + 5 张全部入库再隐藏。ref 与 state 同步推进，
  // 数据库还有一层 addStashItem 守卫（并发点击也守得住）。
  const itemsRef = useRef<StashedItem[]>([]);
  const replaceItems = useCallback((next: StashedItem[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);
  const pushItem = useCallback((item: StashedItem) => {
    itemsRef.current = [...itemsRef.current, item];
    setItems(itemsRef.current);
  }, []);

  /** 把一批来源文件按配额加入本次采集；返回成功数量，失败逐项提示。 */
  const stageFiles = useCallback(
    async (
      files: readonly { uri: string; size: number | null; type?: string | null; name?: string | null }[],
      kindOf: (file: { type?: string | null }) => StashedItem["kind"],
      source: CaptureSource,
      extra: (stored: { size: number }) => {
        width?: number | null;
        height?: number | null;
        durationMs?: number | null;
      } = () => ({}),
    ): Promise<number> => {
      const current = itemsRef.current;
      const plan = planCaptureBatch({
        itemCount: current.length,
        usedBytes: stashTotalBytes(current),
        candidates: files.map((file) => ({ size: file.size, name: file.name ?? "" })),
      });
      for (const rejection of plan.rejected) {
        setRejected((prev) => [
          ...prev,
          `${rejection.name || "文件"}：${describeQuotaRejection(rejection.reason)}`,
        ]);
      }
      let added = 0;
      for (const accept of plan.accepted) {
        const file = files[accept.index];
        let stored: Awaited<ReturnType<typeof persistIntoCaptureStore>> | null = null;
        try {
          stored = await persistIntoCaptureStore(
            { uri: file.uri, size: file.size, type: file.type, name: file.name ?? null },
            { kind: kindOf(file), usedBytes: stashTotalBytes(itemsRef.current) },
          );
          const staged = await addStashItem({
            kind: kindOf(file),
            mime: stored.mime,
            name: stored.name,
            localUri: stored.localUri,
            size: stored.size,
            source,
            ...extra(stored),
          });
          pushItem(staged);
          added += 1;
        } catch (error) {
          // 落库失败时清掉刚复制出的私有文件，避免留下无业务引用的孤儿；
          // 配额失败发生在复制之前，persistIntoCaptureStore 内部已自清半成品。
          if (stored?.localUri) deleteStoredFileQuietly(stored.localUri);
          setRejected((prev) => [...prev, `${file.name ?? "文件"}：${describeError(error)}`]);
        }
      }
      if (plan.rejected.length > 0 || added < plan.accepted.length) {
        showToast(
          `${added} 项已加入，${plan.rejected.length + (plan.accepted.length - added)} 项未加入`,
          "warn",
        );
      }
      return added;
    },
    [pushItem, showToast],
  );

  // ── 暂存恢复 + 分享载荷接入 ───────────────────────────────────────────
  const stagePayload = useCallback(
    async (payload: ShareIntentPayload): Promise<number> => {
      const reasons = (payload.rejected ?? []).map((item) => `${item.name}：${item.reason}`);
      const incoming = (payload.items ?? []).map((item) => ({
        ...item,
        localUri: fileUriFromPath(item.path),
      }));
      const plan = planCaptureBatch({
        itemCount: itemsRef.current.length,
        usedBytes: stashTotalBytes(itemsRef.current),
        candidates: incoming.map((item) => ({ size: item.size, name: item.name })),
      });
      // 未接收的分享副本必须清掉：原生已把它们复制进私有目录，留在磁盘就是无引用文件
      for (const rejection of plan.rejected) {
        const item = incoming[rejection.index];
        deleteStoredFileQuietly(item.localUri);
        reasons.push(`${item.name || "文件"}：${describeQuotaRejection(rejection.reason)}`);
      }
      let added = 0;
      for (const accept of plan.accepted) {
        const item = incoming[accept.index];
        try {
          const staged = await addStashItem({
            kind: item.kind,
            mime: item.mime,
            name: item.name,
            localUri: item.localUri,
            size: item.size,
            source: "share",
          });
          pushItem(staged);
          added += 1;
        } catch (error) {
          deleteStoredFileQuietly(item.localUri);
          reasons.push(`${item.name || "文件"}：${describeError(error)}`);
        }
      }
      if (reasons.length > 0) setRejected((prev) => [...prev, ...reasons]);
      if (payload.text) setText((prev) => (prev.trim() ? `${prev}\n${payload.text}` : payload.text ?? ""));
      const firstImage = incoming.find((item) => item.kind === "image");
      if (payload.text || added > 0) {
        setShareQuick({
          text: payload.text ?? "",
          imageUri: firstImage?.localUri ?? null,
          imageName: firstImage?.name ?? "分享图片",
          mime: firstImage?.mime ?? "image/jpeg",
        });
      }
      return added;
    },
    [pushItem],
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [stashed, connection, draft] = await Promise.all([
          listStash(),
          loadConnection(),
          loadCaptureDraft(),
        ]);
        if (!active) return;
        replaceItems(stashed);
        setTranscripts(
          Object.fromEntries(
            stashed.filter((item) => item.transcript).map((item) => [item.id, item.transcript ?? ""]),
          ),
        );
        setPaired(Boolean(connection));
        // 草稿先于分享载荷恢复：分享文本只能追加在用户已有输入之后，不能覆盖
        if (draft) {
          setText(draft.text);
          if (intent !== "task") setDestination(draft.destination);
        }
        const payload = consumePendingShare();
        if (payload) {
          await stagePayload(payload);
          // 分享文本在进入页面时先落一次草稿：即使用户立刻被杀进程，也不会只剩暂存附件。
          // 附件由 stagePayload 写入 capture_stash，本身已持久化。
          const baseText = draft?.text ?? "";
          const mergedText = payload.text
            ? baseText.trim()
              ? `${baseText}\n${payload.text}`
              : payload.text
            : baseText;
          await saveCaptureDraft({
            text: mergedText,
            destination: draft?.destination ?? "capture",
          }).catch(() => undefined);
        }
      } catch (error) {
        if (active) showToast(`读取本机采集失败：${describeError(error)}`, "danger");
      } finally {
        if (active) setLoaded(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [intent, replaceItems, showToast, stagePayload]);

  // 运行中又收到系统分享：直接追加到当前采集，不新开页面、不丢已有输入
  useEffect(
    () =>
      subscribePendingShare(() => {
        const payload = consumePendingShare();
        if (payload) void stagePayload(payload);
      }),
    [stagePayload],
  );

  // 草稿防抖落盘：每敲一个字就写 SQLite 会产生高频写；700ms 合并一次，
  // 离开页面/保存时另有显式落盘（见 leave/handleSave），短时间 killed 也最多丢最后 0.7s。
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => {
      void saveCaptureDraft({ text, destination }).catch(() => undefined);
    }, 700);
    return () => clearTimeout(timer);
  }, [destination, loaded, text]);

  // ── 录音计时（仅在录音期间存在定时器，离开即清理）─────────────────────
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setElapsedMs(Date.now() - recordStartedAt), 500);
    return () => clearInterval(timer);
  }, [recording, recordStartedAt]);

  const stopRecordingSafely = useCallback(
    (discard: boolean) => {
      if (!voiceRecorderAvailable) {
        setRecording(false);
        return;
      }
      try {
        if (discard) VoiceRecorder?.cancelRecording();
      } catch {
        // 取消失败不影响页面状态复位
      }
      setRecording(false);
      setElapsedMs(0);
      setRecordStartedAt(0);
    },
    [],
  );

  // 离开屏幕：录音必须停下，否则麦克风/文件句柄会一直被占用。
  // 依赖必须是「空数组 + ref」：把 recording 放进依赖会让 stopRecordingSafely 在
  // setRecording(false) 之后立刻触发清理，进而 cancelRecording 把刚录好的文件删掉。
  const recordingRef = useRef(false);
  useEffect(() => {
    recordingRef.current = recording;
  }, [recording]);
  useEffect(
    () => () => {
      if (recordingRef.current) stopRecordingSafely(true);
      try {
        VoiceRecorder?.stopPlayback();
      } catch {
        // 模块缺失或已释放
      }
      // 离开页面时必须释放麦克风，否则识别服务会一直占用录音通道。
      cancelSpeechListening();
    },
    [stopRecordingSafely],
  );

  const dirty = text.trim().length > 0 || items.length > 0;

  const leave = useCallback(() => {
    if (recording) stopRecordingSafely(true);
    // 离开前把当前文字落成草稿：附件已在暂存表，文字不能只活在组件 state 里
    void saveCaptureDraft({ text, destination }).catch(() => undefined);
    // 暂存项已落库，退出不是丢弃：保留在暂存区，下次进入可以继续
    nav.back();
  }, [destination, nav, recording, stopRecordingSafely, text]);

  const confirmDiscard = useCallback(() => {
    Alert.alert(`清空列表中的 ${items.length} 项？`, "只删除当前列表内容，不影响已保存文件。", [
      { text: "保留", style: "cancel" },
      {
        text: "清空",
        style: "destructive",
        onPress: () => {
          void (async () => {
            try {
              if (recording) stopRecordingSafely(true);
              // 只删当前列表里用户看到的这几项，不整表清空：另一采集会话或系统分享
              // 中途接入的暂存行不属于本次「清空」范围。
              await removeStashItems(items.map((item) => item.id));
              replaceItems([]);
              setText("");
              setTranscripts({});
              await clearCaptureDraft();
              showToast("已清空本次采集", "info");
            } catch (error) {
              showToast(`清空失败：${describeError(error)}`, "danger");
            }
          })();
        },
      },
    ]);
  }, [recording, showToast, stopRecordingSafely]);

  // 硬件返回：相机/录音模式先退回编辑态；录音中先取消而不是直接离开
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (mode === "camera") {
        setMode("compose");
        return true;
      }
      if (mode === "voice") {
        if (recording) {
          stopRecordingSafely(true);
          showToast("已取消本次录音", "info");
          return true;
        }
        if (dictating) {
          // 识别中按返回：放弃本次识别，别把麦克风留在占用状态。
          cancelSpeechListening();
          setDictating(false);
          setDictatePartial("");
          showToast("已取消语音识别", "info");
          return true;
        }
        if (playingId) {
          try {
            VoiceRecorder?.stopPlayback();
          } catch {
            // 播放器已释放
          }
          setPlayingId(null);
        }
        setVoiceResultId(null);
        setElapsedMs(0);
        setMode("compose");
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [dictating, mode, playingId, recording, showToast, stopRecordingSafely]);

  // ── 采集动作 ─────────────────────────────────────────────────────────
  const stagePersisted = useCallback(
    async (
      file: { localUri: string; name: string; mime: string; size: number },
      kind: StashedItem["kind"],
      source: CaptureSource,
      extra: { width?: number | null; height?: number | null; durationMs?: number | null } = {},
    ) => {
      // 单件也走同一配额判定：itemsRef 是同步推进的计数，不读可能过期的 state
      const plan = planCaptureBatch({
        itemCount: itemsRef.current.length,
        usedBytes: stashTotalBytes(itemsRef.current),
        candidates: [{ size: file.size, name: file.name }],
      });
      if (plan.accepted.length === 0) {
        const rejection = plan.rejected[0];
        deleteStoredFileQuietly(file.localUri);
        const reason = rejection ? describeQuotaRejection(rejection.reason) : "超出本次采集上限";
        setRejected((prev) => [...prev, `${file.name || "文件"}：${reason}`]);
        showToast(reason, "warn");
        return null;
      }
      try {
        const staged = await addStashItem({
          kind,
          mime: file.mime,
          name: file.name,
          localUri: file.localUri,
          size: file.size,
          source,
          width: extra.width ?? null,
          height: extra.height ?? null,
          durationMs: extra.durationMs ?? null,
        });
        pushItem(staged);
        showToast("已加入本次采集", "success");
        return staged;
      } catch (error) {
        deleteStoredFileQuietly(file.localUri);
        showToast(`加入采集失败：${describeError(error)}`, "danger");
        return null;
      }
    },
    [pushItem, showToast],
  );

  const takePhoto = useCallback(async () => {
    if (!cameraRef.current || shotBusy || staging) return;
    setShotBusy(true);
    try {
      // 采集不再静默降质：0.95 接近原图，上传体积由 50MB 上限兜底；
      // 需要更小副本时由用户在整理页明确裁剪/压缩，不默认损失原图。
      const shot = await cameraRef.current.takePictureAsync({ quality: 0.95 });
      if (!shot?.uri) throw new Error("相机没有返回照片");
      const stored = await persistIntoCaptureStore(
        { uri: shot.uri, size: null, type: "image/jpeg", name: "photo.jpg" },
        { kind: "image", name: "photo.jpg", usedBytes: stashTotalBytes(itemsRef.current) },
      );
      // 相机把原图写在缓存目录：复制进私有存储后再删缓存，避免缓存越积越大
      deleteStoredFileQuietly(shot.uri);
      await stagePersisted(stored, "image", "camera", { width: shot.width, height: shot.height });
    } catch (error) {
      showToast(`拍照失败：${describeError(error)}`, "danger");
    } finally {
      setShotBusy(false);
    }
  }, [shotBusy, showToast, stagePersisted, staging]);

  const pickImages = useCallback(async () => {
    if (staging) return;
    setStaging(true);
    try {
      const picked = await File.pickFileAsync({ multipleFiles: true, mimeTypes: ["image/*"] });
      if (picked.canceled || !picked.result) return;
      const files = Array.isArray(picked.result) ? picked.result : [picked.result];
      // 真实剩余名额由 itemsRef + 数据库计数决定；超出的图片不会先入库再被隐藏
      const capacity = MAX_CAPTURE_ITEMS - itemsRef.current.length;
      if (capacity <= 0) {
        showToast(`一次最多 ${MAX_CAPTURE_ITEMS} 项，请先保存或删除部分内容`, "warn");
        return;
      }
      await stageFiles(
        files.map((file) => ({
          uri: file.uri,
          size: file.size,
          type: file.type,
          name: file.uri.split("/").pop() ?? null,
        })),
        () => "image",
        "album",
      );
    } catch (error) {
      showToast(`选择图片失败：${describeError(error)}`, "danger");
    } finally {
      setStaging(false);
    }
  }, [showToast, stageFiles, staging]);

  const pickFiles = useCallback(async () => {
    if (staging) return;
    setStaging(true);
    try {
      const picked = await File.pickFileAsync({ multipleFiles: true, mimeTypes: ["*/*"] });
      if (picked.canceled || !picked.result) return;
      const files = Array.isArray(picked.result) ? picked.result : [picked.result];
      if (MAX_CAPTURE_ITEMS - itemsRef.current.length <= 0) {
        showToast(`一次最多 ${MAX_CAPTURE_ITEMS} 项，请先保存或删除部分内容`, "warn");
        return;
      }
      await stageFiles(
        files.map((file) => ({
          uri: file.uri,
          size: file.size,
          type: file.type,
          name: file.uri.split("/").pop() ?? null,
        })),
        (file) =>
          file.type?.startsWith("image/")
            ? "image"
            : file.type?.startsWith("audio/")
              ? "audio"
              : "file",
        "file",
      );
    } catch (error) {
      showToast(`选择文件失败：${describeError(error)}`, "danger");
    } finally {
      setStaging(false);
    }
  }, [showToast, stageFiles, staging]);

  /** 麦克风权限被系统永久拒绝（不再询问）：弹应用自己的 PermissionSheet，主操作先给键盘输入；
   * 「去系统设置开启」只做兜底（系统已不再弹授权窗，应用无法再次呼叫系统权限弹窗）。 */
  const showMicSettingsAlert = useCallback(() => setMicHelpOpen(true), []);

  /** 麦克风永久拒绝弹层的首选替代路径：切回正文键盘输入，不需要任何权限 */
  const useKeyboardInstead = useCallback(() => {
    setMicHelpOpen(false);
    setMode("compose");
  }, []);

  const startRecording = useCallback(async () => {
    if (recording || voiceBusy) return;
    if (!voiceRecorderAvailable) {
      showToast("当前版本不支持录音，请更新应用", "warn");
      return;
    }
    setVoiceBusy(true);
    try {
      const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        if (granted === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) showMicSettingsAlert();
        else showToast("没有麦克风权限，再点一次可重新授权", "warn");
        return;
      }
      const started = VoiceRecorder?.startRecording(`voice_${sessionId.current}`);
      if (!started) throw new Error("录音模块没有返回结果");
      setRecording(true);
      setRecordStartedAt(Date.now());
      setElapsedMs(0);
      setVoiceResultId(null);
      setMode("voice");
    } catch (error) {
      showToast(`开始录音失败：${voiceErrorText(error)}`, "danger");
    } finally {
      setVoiceBusy(false);
    }
  }, [recording, sessionId, showMicSettingsAlert, showToast, voiceBusy]);

  const finishRecording = useCallback(async () => {
    if (!recording || !VoiceRecorder || voiceBusy) return;
    setVoiceBusy(true);
    try {
      const stopped = VoiceRecorder.stopRecording();
      setRecording(false);
      const duration = formatDuration(stopped.durationMs) ?? "0:00";
      // 录音先用私有存储里的临时文件，这里复制进统一的采集附件目录：
      // 附件行只引用 `files/capture/`，试听、发送到电脑、清理都走同一条路径。
      const persisted = await persistIntoCaptureStore(
        {
          uri: fileUriFromPath(stopped.path),
          size: stopped.size,
          type: "audio/mp4",
          name: `语音 ${duration}.m4a`,
        },
        { kind: "audio", name: `语音 ${duration}`, usedBytes: items.reduce((sum, item) => sum + item.size, 0) },
      );
      const staged = await stagePersisted(persisted, "audio", "voice", {
        durationMs: stopped.durationMs,
      });
      try {
        VoiceRecorder.deleteFile(stopped.path);
      } catch {
        // 临时文件清理失败不影响已保存的副本
      }
      setElapsedMs(staged ? stopped.durationMs : 0);
      setRecordStartedAt(0);
      setVoiceResultId(staged?.id ?? null);
      // 停在语音结果页，让用户直接试听、删除、重录或保存；不再自动跳回编辑态。
      setMode("voice");
    } catch (error) {
      setRecording(false);
      setElapsedMs(0);
      setRecordStartedAt(0);
      showToast(`结束录音失败：${voiceErrorText(error)}`, "danger");
    } finally {
      setVoiceBusy(false);
    }
  }, [items, recording, showToast, stagePersisted, voiceBusy]);

  const cancelRecording = useCallback(() => {
    stopRecordingSafely(true);
    setRecording(false);
    setElapsedMs(0);
    setRecordStartedAt(0);
    setVoiceBusy(false);
    setMode("voice");
    showToast("已取消录音，临时文件已删除", "info");
  }, [showToast, stopRecordingSafely]);

  // ── 语音转文字（系统 SpeechRecognizer，与录音互斥）───────────────────
  /** 重新探测语音识别能力；授权/收回或从系统设置返回后，旧的 permission=false 不能继续沿用 */
  const refreshSpeechCap = useCallback(async (): Promise<SpeechCapabilities | null> => {
    const capabilities = await getSpeechCapabilities();
    setSpeechCap(capabilities);
    return capabilities;
  }, []);

  // 进入语音页、切到「转成文字」都重新探测：能力里带麦克风权限状态，
  // 只在进页面时探测一次，会把授权前的「缺少麦克风权限」一直留在界面上
  // （录音保存已获授权可用，但转成文字仍显示缺权限）。
  useEffect(() => {
    if (mode !== "voice" || voiceTab !== "dictate") return;
    let active = true;
    void getSpeechCapabilities().then((capabilities) => {
      if (active) setSpeechCap(capabilities);
    });
    return () => {
      active = false;
    };
  }, [mode, voiceTab]);

  // 从系统设置开完麦克风权限回到前台：复验一次能力，状态即时跟上。
  useEffect(() => {
    if (mode !== "voice") return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void refreshSpeechCap();
    });
    return () => subscription.remove();
  }, [mode, refreshSpeechCap]);

  const startDictation = useCallback(async () => {
    if (dictating || dictateBusy) return;
    if (!speechRecognitionAvailable) {
      showToast("当前版本不支持语音识别，请更新应用", "warn");
      return;
    }
    // 麦克风只能被一方占用：录音还在跑时先按「取消」处理，不并行。
    if (recording) stopRecordingSafely(true);
    setDictateBusy(true);
    setDictatePartial("");
    try {
      const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
      // 权限结果可能刚变化（首次允许 / 仅本次允许被收回）：立刻重探能力，别让旧快照继续显示缺权限。
      await refreshSpeechCap();
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        if (granted === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) showMicSettingsAlert();
        else showToast("没有麦克风权限，再点一次可重新授权", "warn");
        return;
      }
      setDictating(true);
      const result = await listenOnce({ language: "zh-CN", onPartial: setDictatePartial });
      const spoken = result.text.trim();
      if (!spoken) {
        showToast("没听清，请再说一次", "warn");
        return;
      }
      // 直接写进采集正文：用户点「转成文字」要的就是这段文字。
      const combined = text.trim() ? `${text.trimEnd()}\n${spoken}` : spoken;
      setText(combined);
      setMode("compose");
      // 「说一句，成一条」：识别出结构化信息直接弹确认卡，省掉再点一次「创建任务」
      if (destination === "task") {
        const draft = buildQuickTaskDraft(combined, Date.now());
        if (draft.structured) {
          setPendingTask(draft);
          setTaskConfirmOpen(true);
          return;
        }
      }
      showToast(
        result.onDevice ? "已转成文字（本机离线识别）" : "已转成文字（经过系统语音服务）",
        "success",
      );
    } catch (error) {
      // 取消不是错误；其余错误先重探能力，再按统一分类给可执行文案（权限/服务权限/不可用/超时/网络）。
      if (!isVoiceCancellationError(error)) {
        const latest = await refreshSpeechCap();
        const classified = classifyVoiceError(error, latest);
        showToast(`语音识别失败：${classified.message}`, "danger");
      }
    } finally {
      setDictating(false);
      setDictateBusy(false);
      setDictatePartial("");
    }
  }, [destination, dictateBusy, dictating, recording, refreshSpeechCap, showMicSettingsAlert, showToast, stopRecordingSafely, text]);

  /** 用户点「说完了」：停止采集，系统仍会回传最终识别结果。 */
  const finishDictation = useCallback(() => {
    stopSpeechListening();
  }, []);

  const cancelDictation = useCallback(() => {
    cancelSpeechListening();
    setDictating(false);
    setDictatePartial("");
  }, []);

  const handlePlay = useCallback(
    async (item: StashedItem) => {
      if (!VoiceRecorder) {
        showToast("当前构建未包含播放模块", "warn");
        return;
      }
      try {
        if (playingId === item.id) {
          VoiceRecorder.stopPlayback();
          setPlayingId(null);
          return;
        }
        VoiceRecorder.play(pathFromFileUri(item.localUri));
        setPlayingId(item.id);
      } catch (error) {
        setPlayingId(null);
        showToast(`试听失败：${voiceErrorText(error)}`, "danger");
      }
    },
    [playingId, showToast],
  );

  const handleRemove = useCallback(
    async (item: StashedItem): Promise<boolean> => {
      try {
        if (playingId === item.id) {
          VoiceRecorder?.stopPlayback();
          setPlayingId(null);
        }
        await removeStashItem(item.id);
        replaceItems(itemsRef.current.filter((row) => row.id !== item.id));
        setTranscripts((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        return true;
      } catch (error) {
        showToast(`删除失败：${describeError(error)}`, "danger");
        return false;
      }
    },
    [playingId, showToast],
  );

  const handleTranscript = useCallback(
    (item: StashedItem, value: string) => {
      setTranscripts((prev) => ({ ...prev, [item.id]: value }));
    },
    [],
  );

  const voiceResult = useMemo(
    () => (voiceResultId ? items.find((item) => item.id === voiceResultId) ?? null : null),
    [items, voiceResultId],
  );

  const deleteVoiceResult = useCallback(async () => {
    if (!voiceResult || voiceBusy) return;
    setVoiceBusy(true);
    try {
      const removed = await handleRemove(voiceResult);
      if (removed) {
        setVoiceResultId(null);
        setElapsedMs(0);
        showToast("已删除本次录音", "success");
      }
    } finally {
      setVoiceBusy(false);
    }
  }, [handleRemove, showToast, voiceBusy, voiceResult]);

  const restartVoice = useCallback(async () => {
    if (voiceBusy) return;
    if (voiceResult) {
      const removed = await handleRemove(voiceResult);
      if (!removed) return;
    }
    setVoiceResultId(null);
    setElapsedMs(0);
    await startRecording();
  }, [handleRemove, startRecording, voiceBusy, voiceResult]);

  const persistTranscript = useCallback(
    async (item: StashedItem, value: string) => {
      try {
        await updateStashItem(item.id, { transcript: value.trim() ? value : null });
      } catch {
        // 转写是可选内容：落库失败不阻塞保存，主流程仍可用
      }
    },
    [],
  );

  // ── 统一保存 ─────────────────────────────────────────────────────────
  const canSave = !saving && (text.trim().length > 0 || items.length > 0);

  /**
   * 真正落库并清理草稿。taskOverride 来自「说一句」确认卡（标题/时间/提醒/重复）；
   * 不传时保持旧行为：任务只存正文与首行标题，不排提醒。
   * 写库与提醒排期严格分开：任务已落库后排期失败只提示，不回滚任务、不报「保存失败」。
   */
  const performSave = useCallback(
    async (taskOverride?: SaveCaptureTaskFields): Promise<boolean> => {
      setSaving(true);
      try {
        // 批注过的语音要点并入正文：用户不写正文时，转写就是内容本身
        const transcriptText = Object.values(transcripts)
          .map((value) => value.trim())
          .filter(Boolean)
          .join("\n");
        const effectiveText = text.trim() || transcriptText;
        const saved = await saveCapture({
          destination,
          text: effectiveText,
          items,
          clientId: sessionId.current,
          task: taskOverride,
        });

        let message =
          destination === "capture"
            ? "已保存到收集箱"
            : destination === "task"
              ? taskOverride?.dueAt != null
                ? `已创建任务 · ${formatDue(taskOverride.dueAt, Date.now()) ?? "已过期"}`
                : "已创建任务"
              : "已保存为笔记";
        if (items.length > 0) {
          // 文本与附件生命周期不同：文本走同步（可能还没上传成功），附件留在本机等待传送
          message += ` · ${items.length} 个附件留在本机`;
        }
        if (saved.duplicated) message = "这条内容已经保存过，没有重复创建记录";

        // 新建成功且未重复的任务：结果卡与 Toast 都要明确说明「已创建」、任务在哪、怎么去看
        const createdTask =
          destination === "task" && saved.taskId && !saved.duplicated
            ? { id: saved.taskId, title: saved.content, dueAt: taskOverride?.dueAt ?? null }
            : null;

        // 提醒排期：任务已经落库，排期失败只记原因提示，不影响保存结果
        let reminderFailure: string | null = null;
        if (
          destination === "task" &&
          taskOverride?.remindAt != null &&
          saved.taskId &&
          !saved.duplicated
        ) {
          try {
            const snooze = (await getSetting(SNOOZE_SETTING_KEY)) !== "0";
            const scheduled = await scheduleReminder(
              saved.taskId,
              taskOverride.title.trim() || saved.content,
              taskOverride.remindAt,
              snooze,
            );
            if (!scheduled) reminderFailure = "系统通知权限未开启";
          } catch (error) {
            reminderFailure = describeError(error);
          }
        }
        if (reminderFailure && !saved.duplicated) {
          message += `；提醒未排期：${reminderFailure}`;
        }

        if (sendToDesktop && saved.attachmentIds.length > 0) {
          // 只发送「本次保存」产生的附件 id：历史积压交给同步页/后台批量，
          // 否则刚拍的两张会排在 10 个历史附件后面，用户以为没发出去。
          const outcome = await transferAttachmentsByIds(saved.attachmentIds);
          if (outcome.unavailable) {
            message += `；发送到电脑需要先配对：${outcome.message ?? "尚未配对"}`;
          } else {
            if (outcome.sent > 0) message += `；已发送 ${outcome.sent} 个本次附件到电脑`;
            if (outcome.failed > 0) {
              message += `；${outcome.failed} 个发送失败：${outcome.errors.slice(0, 2).join("；")}`;
            }
            if (outcome.skipped > 0) {
              // 同一附件已有自动同步任务在传：跳过是预期行为，不是失败
              message += `；${outcome.skipped} 个正在传输，未重复发送`;
            }
            const pending = saved.attachmentIds.length - outcome.handledIds.length - outcome.skipped;
            if (pending > 0) {
              message += `；${pending} 个未处理，可在同步页重试`;
            }
          }
        } else if (items.length > 0) {
          message += "；附件仅存本机，不会自动上传";
        }

        setResult(message);
        setSavedTask(createdTask);
        setTaskConfirmOpen(false);
        setPendingTask(null);
        replaceItems([]);
        setText("");
        setTranscripts({});
        setRejected([]);
        setSendToDesktop(false);
        setVoiceResultId(null);
        setElapsedMs(0);
        setPlayingId(null);
        try {
          VoiceRecorder?.stopPlayback();
        } catch {
          // 播放器已释放
        }
        await clearCaptureDraft().catch(() => undefined);
        sessionId.current = newId("cap");
        if (destination === "task" && saved.taskId) notifyWidgetDataChanged();
        // 变更信号由 db/captureSave 在事务提交后统一发出，这里只表达「用户刚保存完，尽快同步」。
        requestAutoSync("manual_after_save");
        onDataChanged();
        setMode("compose");
        if (reminderFailure) {
          showToast(`任务已创建，但提醒未排期：${reminderFailure}`, "warn");
        } else if (destination === "task") {
          showToast(
            createdTask ? `已创建任务：${createdTask.title}` : "这条任务已经创建过，没有重复创建",
            createdTask ? "success" : "info",
          );
        }
        return true;
      } catch (error) {
        showToast(`保存失败：${describeError(error)}`, "danger");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [
      destination,
      items,
      onDataChanged,
      sendToDesktop,
      sessionId,
      showToast,
      text,
      transcripts,
    ],
  );

  const handleSave = useCallback(async () => {
    if (saving) return;
    if (!canSave) {
      showToast("请输入内容或添加附件", "warn");
      return;
    }
    if (recording) {
      showToast("请先结束录音，再保存", "warn");
      return;
    }
    // 「保存到任务」且识别到时间/重复/提前提醒：先弹确认卡，确认后才落库
    if (destination === "task") {
      const transcriptText = Object.values(transcripts)
        .map((value) => value.trim())
        .filter(Boolean)
        .join("\n");
      const effectiveText = text.trim() || transcriptText;
      const draft = buildQuickTaskDraft(effectiveText, Date.now());
      if (draft.structured) {
        setPendingTask(draft);
        setTaskConfirmOpen(true);
        return;
      }
    }
    await performSave();
  }, [canSave, destination, performSave, recording, saving, showToast, text, transcripts]);

  /** 确认卡「创建任务」：按用户确认后的标题/提醒开关落库并排期 */
  const handleQuickTaskConfirm = useCallback(
    async (value: QuickTaskConfirmValue) => {
      if (!pendingTask || saving) return;
      const transcriptText = Object.values(transcripts)
        .map((row) => row.trim())
        .filter(Boolean)
        .join("\n");
      const effectiveText = text.trim() || transcriptText;
      await performSave({
        title: value.title,
        description: pendingTask.description.trim() || effectiveText,
        dueAt: pendingTask.dueAt,
        remindAt: value.remindAt,
        advanceMinutes: value.advanceMinutes,
        recurrenceRule: pendingTask.recurrenceRule,
      });
    },
    [pendingTask, performSave, saving, text, transcripts],
  );

  /** 确认卡「返回修改」：保持原句不动，回到正文继续改 */
  const closeTaskConfirm = useCallback(() => {
    if (saving) return;
    setTaskConfirmOpen(false);
    setPendingTask(null);
    setMode("compose");
  }, [saving]);

  /** 相机权限被系统永久拒绝（不再询问）：弹应用自己的 PermissionSheet，主操作先给相册选图；
   * 「去系统设置开启」只做兜底（系统已不再弹授权窗，应用无法再次呼叫系统权限弹窗）。 */
  const showCameraSettingsAlert = useCallback(() => setCameraHelpOpen(true), []);

  /** 相机永久拒绝弹层的首选替代路径：从相册选图，不需要相机权限 */
  const pickFromAlbumInstead = useCallback(() => {
    setCameraHelpOpen(false);
    void pickImages();
  }, [pickImages]);

  const openCamera = useCallback(async () => {
    if (!permission?.granted) {
      const response = await requestPermission();
      if (!response.granted) {
        if (response.canAskAgain === false) showCameraSettingsAlert();
        else showToast("没有相机权限，再点一次可重新授权", "warn");
        return;
      }
    }
    setMode("camera");
  }, [permission?.granted, requestPermission, showCameraSettingsAlert, showToast]);

  const totalBytes = useMemo(() => items.reduce((sum, item) => sum + item.size, 0), [items]);
  const totalDuration = useMemo(
    () => items.reduce((sum, item) => sum + (item.durationMs ?? 0), 0),
    [items],
  );

  /** 「保存到任务」时的实时解析预览：正文里出现了时间/重复/提前提醒才显示，避免噪音 */
  const quickPreview = useMemo(() => {
    if (destination !== "task") return null;
    const raw = text.trim();
    if (!raw) return null;
    const at = Date.now();
    const summary = quickDraftSummary(buildQuickTaskDraft(raw, at), at);
    return summary ? `识别到：${summary}` : null;
  }, [destination, text]);

  // ── 系统分享快捷处理（J）：不替换采集流程，只在分享来源的会话里提供入口 ──
  const openSharedTextTool = (route: RouteKey, mode: "snippet" | "text") => {
    const value = shareQuick?.text?.trim() ?? "";
    if (!value) {
      showToast("这次分享没有可处理的文本", "warn");
      return;
    }
    if (mode === "snippet") offerSnippetDraft(value);
    else offerTextDraft(value);
    nav.push(route);
  };

  const openSharedLinkTool = (route: RouteKey) => {
    const value = shareQuick?.text?.trim() ?? "";
    if (!isHttpLink(value)) {
      showToast("分享内容不是 http/https 链接", "warn");
      return;
    }
    offerLinkDraft(value);
    nav.push(route);
  };

  const openSharedImageTool = (route: RouteKey) => {
    if (!shareQuick?.imageUri) {
      showToast("这次分享没有图片", "warn");
      return;
    }
    offerImageDraft(shareQuick.imageUri, shareQuick.imageName);
    nav.push(route);
  };

  const sendSharedImage = async () => {
    if (!shareQuick?.imageUri || shareSending) return;
    setShareSending(true);
    try {
      const outcome = await sendToolFileToDesktop({
        uri: shareQuick.imageUri,
        fileName: shareQuick.imageName,
        mime: shareQuick.mime,
      });
      showToast(outcome.message, outcome.ok ? "success" : "warn");
    } catch (error) {
      showToast(`发送失败：${describeError(error)}`, "danger");
    } finally {
      setShareSending(false);
    }
  };

  const sharedText = shareQuick?.text.trim() ?? "";
  const sharedIsLink = isHttpLink(sharedText);
  const showShareQuick = Boolean(shareQuick && (sharedText || shareQuick.imageUri));
  /** 任务已创建的结果卡：去掉结果文案里的「已创建任务」前缀，避免与卡片标题重复 */
  const savedTaskDetail =
    savedTask && result ? result.replace(/^已创建任务\s*(?:·\s*)?/, "").trim() : "";

  return (
    <View style={styles.container} testID="capture-screen">
      <AppBar
        title={
          mode === "camera"
            ? "拍照采集"
            : quickEntry && destination === "task"
              ? "说一句建任务"
              : mode === "voice"
                ? "语音速记"
                : "快速采集"
        }
        badge={
          mode === "compose" && items.length > 0 ? (
            <Badge label={`${items.length} 项`} tone="active" />
          ) : undefined
        }
        onBack={() => {
          if (mode === "voice") {
            if (recording) {
              cancelRecording();
              setMode("compose");
              return;
            }
            if (playingId) {
              try {
                VoiceRecorder?.stopPlayback();
              } catch {
                // 播放器已释放
              }
              setPlayingId(null);
            }
            // 离开语音页只收起结果视图；录音仍在采集列表/本机素材库里。
            setVoiceResultId(null);
            setElapsedMs(0);
            setMode("compose");
            return;
          }
          if (mode !== "compose") {
            setMode("compose");
            return;
          }
          leave();
        }}
        right={
          mode === "compose" ? (
            <PressableScale
              onPress={confirmDiscard}
              accessibilityLabel="清空本次采集"
              disabled={!dirty}
              contentStyle={styles.headerAction}
            >
              <Text style={[styles.headerActionText, { color: dirty ? tokens.danger : tokens.faint }]}>
                清空
              </Text>
            </PressableScale>
          ) : undefined
        }
      />

      {mode === "camera" ? (
        <View style={[styles.cameraWrap, { paddingBottom: space.lg + insets.bottom }]}>
          <View style={[styles.cameraStage, { backgroundColor: tokens.ink }]}>
            {permission?.granted ? (
              <CameraView ref={cameraRef} style={StyleSheet.absoluteFill} facing="back" />
            ) : (
              <View style={styles.cameraPermission}>
                <Text style={[styles.cameraPermissionText, { color: tokens.inkText }]}>
                  需要相机权限才能拍照采集
                </Text>
                <PressableScale
                  onPress={() => void requestPermission()}
                  accessibilityLabel="允许使用相机"
                  contentStyle={[styles.cameraButton, { backgroundColor: tokens.accentFill }]}
                >
                  <Text style={[styles.cameraButtonText, { color: tokens.onAccent }]}>允许使用相机</Text>
                </PressableScale>
              </View>
            )}
            {shotBusy ? (
              <View style={styles.cameraBusy}>
                <ActivityIndicator color={tokens.onAccent} />
              </View>
            ) : null}
          </View>
          <View style={styles.cameraBar}>
            <PressableScale
              onPress={() => setMode("compose")}
              accessibilityLabel="返回编辑"
              contentStyle={[styles.cameraSecondary, { borderColor: tokens.cardBorder }]}
            >
              <Text style={[styles.cameraSecondaryText, { color: tokens.textSoft }]}>完成</Text>
            </PressableScale>
            <PressableScale
              onPress={() => void takePhoto()}
              accessibilityLabel="拍照"
              disabled={shotBusy}
              contentStyle={[styles.shutter, { backgroundColor: tokens.accentFill, opacity: shotBusy ? 0.5 : 1 }]}
            >
              <AppIcon name="scan" size={24} color={tokens.onAccent} />
            </PressableScale>
            <View style={styles.cameraCount}>
              <Text style={[styles.cameraCountText, { color: tokens.textSoft }]}>
                {items.filter((item) => item.source === "camera").length} 张
              </Text>
            </View>
          </View>
          <Text style={[styles.cameraHint, { color: tokens.faint }]}>
            每按一次记一张，最多 {MAX_CAPTURE_ITEMS} 张
          </Text>
        </View>
      ) : null}

      {mode === "voice" ? (
        <ScrollView
          contentContainerStyle={[styles.voiceWrap, { paddingBottom: space.lg + insets.bottom }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <SegmentedControl
            options={VOICE_TABS}
            value={voiceTab}
            onChange={(next) => {
              cancelDictation();
              setVoiceTab(next);
            }}
            onDisabledPress={() =>
              showToast(
                speechCap?.reason ?? "本机无语音识别，可改用录音保存",
                "warn",
              )
            }
            accessibilityLabel="语音方式"
            emphasis="accent"
          />
          <GlassCard style={styles.voiceCard}>
            {voiceTab === "record" ? (
              <>
            <PressableScale onPress={() => {
                if (recording) void finishRecording();
                else if (voiceResult) void handlePlay(voiceResult);
                else void startRecording();
              }}
              accessibilityLabel={
                recording
                  ? "停止录音并保留"
                  : voiceResult
                    ? playingId === voiceResult.id
                      ? "暂停试听"
                      : "试听录音"
                    : "开始录音"
              }
              accessibilityState={{ disabled: voiceBusy || saving }}
              disabled={voiceBusy || saving}
              style={styles.voiceMicPress}
              contentStyle={[
                styles.voiceMic,
                {
                  backgroundColor: tokens.accentFill,
                  opacity: voiceBusy || saving ? 0.72 : 1,
                },
              ]}
            >
              {voiceBusy && !recording ? (
                <ActivityIndicator color={tokens.onAccent} size="large" />
              ) : recording ? (
                <View style={[styles.voiceStopGlyph, { backgroundColor: tokens.onAccent }]} />
              ) : (
                <AppIcon
                  name={voiceResult ? "activity" : "mic"}
                  color={tokens.onAccent}
                  size={46}
                />
              )}
            </PressableScale>
            <Text style={[styles.voiceTimer, { color: tokens.text }]} accessibilityRole="timer">
              {formatDuration(recording ? elapsedMs : voiceResult?.durationMs ?? elapsedMs) ?? "0:00"}
            </Text>
            <Text
              style={[
                styles.voiceState,
                { color: recording || voiceResult ? tokens.text : tokens.muted },
              ]}
            >
              {recording
                ? "正在录音…再点一次停止"
                : voiceBusy
                  ? "正在保存录音…"
                  : voiceResult
                    ? playingId === voiceResult.id
                      ? "正在试听录音"
                      : "录音已完成"
                    : "点麦克风开始录音"}
            </Text>
            <Text style={[styles.voiceHelper, { color: tokens.faint }]}>
              {recording
                ? "停止后自动保存到本机"
                : voiceResult
                  ? "已保存到本机素材库"
                  : "点击后才会开始录音"}
            </Text>

            {recording ? (
              <PressableScale
                onPress={cancelRecording}
                accessibilityLabel="取消并删除本次录音"
                style={styles.voiceCancelPress}
                contentStyle={styles.voiceCancelButton}
              >
                <Text style={[styles.voiceCancelText, { color: tokens.danger }]}>取消并删除</Text>
              </PressableScale>
            ) : null}

            {voiceResult ? (
              <View style={[styles.voiceResult, { borderColor: tokens.separator }]}>
                <View style={styles.voiceResultHead}>
                  <View style={[styles.voiceResultIcon, { backgroundColor: tokens.okSoft }]}>
                    <AppIcon name="fileAudio" color={tokens.ok} size={20} />
                  </View>
                  <View style={styles.voiceResultText}>
                    <Text numberOfLines={1} style={[styles.voiceResultName, { color: tokens.text }]}>
                      {voiceResult.name}
                    </Text>
                    <Text numberOfLines={1} style={[styles.voiceResultMeta, { color: tokens.muted }]}>
                      录音已完成 · {formatBytes(voiceResult.size)} · 本机素材库
                    </Text>
                  </View>
                </View>
                <View style={styles.voiceResultActions}>
                  <PressableScale
                    onPress={() => void handlePlay(voiceResult)}
                    accessibilityLabel={playingId === voiceResult.id ? "暂停试听录音" : "试听录音"}
                    style={styles.voiceActionSlot}
                    contentStyle={[styles.voiceAction, { backgroundColor: tokens.accentSoft }]}
                  >
                    <Text style={[styles.voiceActionText, { color: tokens.accentText }]}>
                      {playingId === voiceResult.id ? "暂停试听" : "试听"}
                    </Text>
                  </PressableScale>
                  <PressableScale
                    onPress={() => void restartVoice()}
                    accessibilityLabel="删除当前录音并重新录制"
                    disabled={voiceBusy}
                    style={styles.voiceActionSlot}
                    contentStyle={[styles.voiceAction, { backgroundColor: tokens.track }]}
                  >
                    <Text style={[styles.voiceActionText, { color: tokens.textSoft }]}>重新录制</Text>
                  </PressableScale>
                  <PressableScale
                    onPress={() => void deleteVoiceResult()}
                    accessibilityLabel="删除本次录音"
                    disabled={voiceBusy}
                    style={styles.voiceActionSlot}
                    contentStyle={[styles.voiceAction, { backgroundColor: tokens.track }]}
                  >
                    <Text style={[styles.voiceActionText, { color: tokens.danger }]}>删除</Text>
                  </PressableScale>
                  <PressableScale
                    onPress={() => void handleSave()}
                    accessibilityLabel="保存本次录音"
                    disabled={voiceBusy || saving}
                    style={styles.voiceActionSlot}
                    contentStyle={[
                      styles.voiceAction,
                      { backgroundColor: saving ? tokens.track : tokens.accentFill },
                    ]}
                  >
                    {saving ? (
                      <ActivityIndicator color={tokens.onAccent} size="small" />
                    ) : (
                      <Text style={[styles.voiceActionText, { color: tokens.onAccent }]}>
                        {destination === "capture"
                          ? "保存"
                          : destination === "task"
                            ? "创建任务"
                            : "保存为笔记"}
                      </Text>
                    )}
                  </PressableScale>
                </View>
              </View>
            ) : null}
              </>
            ) : (
              <>
                <PressableScale
                  onPress={() => {
                    if (dictating) finishDictation();
                    else void startDictation();
                  }}
                  accessibilityLabel={dictating ? "说完了" : "开始语音转文字"}
                  accessibilityState={{ disabled: dictateBusy }}
                  disabled={dictateBusy}
                  style={styles.voiceMicPress}
                  contentStyle={[
                    styles.voiceMic,
                    { backgroundColor: tokens.accentFill, opacity: dictateBusy ? 0.72 : 1 },
                  ]}
                >
                  {dictateBusy ? (
                    <ActivityIndicator color={tokens.onAccent} size="large" />
                  ) : dictating ? (
                    <View style={[styles.voiceStopGlyph, { backgroundColor: tokens.onAccent }]} />
                  ) : (
                    <AppIcon name="mic" color={tokens.onAccent} size={46} />
                  )}
                </PressableScale>
                <Text style={[styles.voiceState, { color: dictating ? tokens.text : tokens.muted }]}>
                  {dictating
                    ? "正在听…说完再点一次"
                    : dictateBusy
                      ? "正在准备语音识别…"
                      : quickEntry && destination === "task"
                        ? "点麦克风说一句"
                        : "点麦克风开始说话"}
                </Text>
                <Text style={[styles.voiceHelper, { color: tokens.faint }]}>
                  {speechCap
                    ? speechCap.onDevice
                      ? "离线识别 · 仅在本机"
                      : speechCap.reason ?? "识别结果会经过系统语音服务"
                    : "正在检查语音能力…"}
                </Text>
                {dictatePartial ? (
                  <View style={[styles.dictatePreview, { backgroundColor: tokens.track }]}>
                    <Text numberOfLines={5} style={[styles.dictatePreviewText, { color: tokens.text }]}>
                      {dictatePartial}
                    </Text>
                  </View>
                ) : null}
                {dictating ? (
                  <PressableScale
                    onPress={cancelDictation}
                    accessibilityLabel="取消语音识别"
                    style={styles.voiceCancelPress}
                    contentStyle={styles.voiceCancelButton}
                  >
                    <Text style={[styles.voiceCancelText, { color: tokens.danger }]}>取消识别</Text>
                  </PressableScale>
                ) : null}
              </>
            )}
          </GlassCard>
          <Text style={[styles.voiceHint, { color: tokens.faint }]}>
            录音只存本机；转文字由系统识别。
          </Text>
        </ScrollView>
      ) : null}

      {mode === "compose" ? (
        <ScrollView
          contentContainerStyle={[styles.content, { paddingBottom: 160 + insets.bottom }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {result ? (
            <GlassCard style={[styles.resultCard, { borderColor: tokens.ok }]}>
              <View style={styles.resultRow}>
                <AppIcon name="success" size={18} color={tokens.ok} />
                <Text style={[styles.resultText, { color: tokens.text }]}>
                  {savedTask ? "任务已创建" : result}
                </Text>
              </View>
              {savedTask ? (
                <>
                  <Text numberOfLines={2} style={[styles.resultTaskTitle, { color: tokens.text }]}>
                    {savedTask.title}
                  </Text>
                  {savedTaskDetail ? (
                    <Text style={[styles.resultTaskMeta, { color: tokens.textSoft }]}>
                      {savedTaskDetail}
                    </Text>
                  ) : null}
                  <Text style={[styles.resultTaskMeta, { color: tokens.muted }]}>
                    {`已加入「任务」页的「${pendingTaskGroupTitle(savedTask.dueAt, Date.now())}」分组。`}
                  </Text>
                </>
              ) : null}
              <View style={styles.resultActions}>
                {savedTask ? (
                  <PressableScale
                    onPress={() => nav.push("task_detail", undefined, undefined, savedTask.id)}
                    accessibilityLabel="查看任务"
                    accessibilityHint="打开刚创建的任务详情"
                    contentStyle={[styles.resultPrimary, { backgroundColor: tokens.accentFill }]}
                  >
                    <Text style={[styles.resultPrimaryText, { color: tokens.onAccent }]}>查看任务</Text>
                  </PressableScale>
                ) : null}
                <PressableScale
                  onPress={() => {
                    setResult(null);
                    setSavedTask(null);
                  }}
                  accessibilityLabel="继续采集"
                  contentStyle={
                    savedTask
                      ? [styles.resultGhost, { borderColor: tokens.cardBorder }]
                      : [styles.resultPrimary, { backgroundColor: tokens.accentFill }]
                  }
                >
                  <Text
                    style={[
                      styles.resultPrimaryText,
                      { color: savedTask ? tokens.accentText : tokens.onAccent },
                    ]}
                  >
                    继续采集
                  </Text>
                </PressableScale>
                <PressableScale
                  onPress={() => nav.back()}
                  accessibilityLabel="完成并返回"
                  contentStyle={styles.resultSecondary}
                >
                  <Text style={[styles.resultSecondaryText, { color: tokens.accentText }]}>完成</Text>
                </PressableScale>
              </View>
            </GlassCard>
          ) : null}

          {!loaded ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={tokens.accent} />
              <Text style={[styles.loadingText, { color: tokens.muted }]}>正在恢复上次未保存的采集…</Text>
            </View>
          ) : null}

          {rejected.length > 0 ? (
            <GlassCard style={[styles.rejectedCard, { borderColor: tokens.warn }]}>
              <View style={styles.resultRow}>
                <AppIcon name="warning" size={18} color={tokens.warn} />
                <Text style={[styles.resultText, { color: tokens.text }]}>
                  {rejected.length} 项分享内容没有接入
                </Text>
              </View>
              {rejected.map((reason, index) => (
                <Text key={`${reason}-${index}`} style={[styles.rejectReason, { color: tokens.muted }]}>
                  · {reason}
                </Text>
              ))}
            </GlassCard>
          ) : null}

          {showShareQuick && shareQuick ? (
            <GlassCard style={[styles.shareCard, { borderColor: tokens.accent }]}>
              <View style={styles.shareHead}>
                <AppIcon name="share" size={18} color={tokens.accent} />
                <View style={styles.shareHeadText}>
                  <Text style={[styles.shareTitle, { color: tokens.text }]}>分享内容快捷处理</Text>
                  <Text style={[styles.shareHint, { color: tokens.muted }]}>
                    内容已在本机，处理不会上传
                  </Text>
                </View>
              </View>

              {sharedText ? (
                <View style={[styles.shareGroup, { borderTopColor: tokens.separator }]}>
                  <Text style={[styles.shareLabel, { color: tokens.textSoft }]} numberOfLines={1}>
                    {sharedIsLink ? "链接" : "文本"} · {sharedText.length} 字符
                  </Text>
                  <View style={styles.shareActions}>
                    {sharedIsLink ? (
                      <>
                        <ShareQuickButton icon="folder" label="项目资料" onPress={() => openSharedLinkTool("tool_docs")} />
                        <ShareQuickButton icon="code" label="GitHub" onPress={() => openSharedLinkTool("tool_github")} />
                      </>
                    ) : (
                      <>
                        <ShareQuickButton icon="snippet" label="常用片段" onPress={() => openSharedTextTool("tool_snippets", "snippet")} />
                        <ShareQuickButton icon="json" label="JSON 格式化" onPress={() => openSharedTextTool("tool_json", "text")} />
                        <ShareQuickButton icon="fileText" label="文本编解码" onPress={() => openSharedTextTool("tool_text_codec", "text")} />
                      </>
                    )}
                    <ShareQuickButton
                      icon="note"
                      label="保存为笔记"
                      onPress={() => {
                        setDestination("note");
                        showToast("已切到「保存为笔记」，请在底部保存", "info");
                      }}
                    />
                  </View>
                </View>
              ) : null}

              {shareQuick.imageUri ? (
                <View style={[styles.shareGroup, { borderTopColor: tokens.separator }]}>
                  <Text style={[styles.shareLabel, { color: tokens.textSoft }]}>
                    图片 · {shareQuick.imageName}
                  </Text>
                  <View style={styles.shareActions}>
                    <ShareQuickButton icon="gauge" label="压缩图片" onPress={() => openSharedImageTool("tool_image_compress")} />
                    <ShareQuickButton icon="sparkles" label="提取颜色" onPress={() => openSharedImageTool("tool_color_picker")} />
                    <ShareQuickButton
                      icon="desktop"
                      label={shareSending ? "发送中…" : "发送到电脑"}
                      onPress={() => void sendSharedImage()}
                    />
                  </View>
                  <Text style={[styles.shareHint, { color: tokens.muted }]}>
                    通过已配对的文件互传发送
                  </Text>
                </View>
              ) : null}
            </GlassCard>
          ) : null}

          <GlassCard style={styles.composer}>
            <TextInput
              underlineColorAndroid="transparent"
              value={text}
              onChangeText={setText}
              multiline
              placeholder={
                quickEntry && destination === "task"
                  ? "说一句，比如「明天下午三点交房租」"
                  : "记一句，或添加照片、录音、文件"
              }
              placeholderTextColor={tokens.faint}
              style={[styles.input, { color: tokens.text, borderColor: tokens.cardBorder }]}
              accessibilityLabel="采集内容"
              textAlignVertical="top"
              maxLength={4000}
            />
            <Text style={[styles.counter, { color: tokens.faint }]}>{text.length}/4000</Text>
          </GlassCard>

          {items.length > 0 ? (
            <View style={styles.itemList}>
              {items.map((item) => {
                const transcript = transcripts[item.id] ?? item.transcript ?? "";
                return (
                  <GlassCard key={item.id} style={styles.itemCard}>
                    <View style={styles.itemRow}>
                      {item.kind === "image" ? (
                        <Image
                          source={{ uri: item.localUri }}
                          style={styles.thumb}
                          accessibilityLabel={item.name || "采集图片"}
                        />
                      ) : (
                        <View style={[styles.fileTile, { backgroundColor: tokens.accentWash }]}>
                          <AppIcon name={itemIcon(item)} size={22} color={tokens.accentText} />
                        </View>
                      )}
                      <View style={styles.itemMeta}>
                        <Text numberOfLines={1} style={[styles.itemName, { color: tokens.text }]}>
                          {item.name || (item.kind === "image" ? "照片" : "附件")}
                        </Text>
                        <Text style={[styles.itemSub, { color: tokens.faint }]}>
                          {SOURCE_LABEL[item.source]}
                          {item.size > 0 ? ` · ${formatBytes(item.size)}` : ""}
                          {item.kind === "audio"
                            ? ` · ${formatDuration(item.durationMs) ?? "时长未知"}`
                            : ""}
                        </Text>
                      </View>
                      {item.kind === "audio" && item.source === "voice" ? (
                        <PressableScale
                          onPress={() => void handlePlay(item)}
                          accessibilityLabel={playingId === item.id ? "停止试听" : "试听录音"}
                          contentStyle={[styles.itemAction, { borderColor: tokens.cardBorder }]}
                        >
                          <AppIcon
                            name={playingId === item.id ? "close" : "activity"}
                            size={18}
                            color={tokens.accentText}
                          />
                        </PressableScale>
                      ) : null}
                      <PressableScale
                        onPress={() => void handleRemove(item)}
                        accessibilityLabel="删除这一项"
                        contentStyle={[styles.itemAction, { borderColor: tokens.cardBorder }]}
                      >
                        <AppIcon name="delete" size={18} color={tokens.danger} />
                      </PressableScale>
                    </View>
                    {item.kind === "audio" ? (
                      <View style={styles.transcriptBox}>
                        <Text style={[styles.transcriptLabel, { color: tokens.muted }]}>
                          语音要点
                        </Text>
                        <TextInput
                          underlineColorAndroid="transparent"
                          value={transcript}
                          onChangeText={(value) => handleTranscript(item, value)}
                          onBlur={() => void persistTranscript(item, transcript)}
                          multiline
                          placeholder="写下要点（可选）"
                          placeholderTextColor={tokens.faint}
                          style={[
                            styles.transcriptInput,
                            { color: tokens.text, borderColor: tokens.cardBorder },
                          ]}
                          accessibilityLabel="语音要点"
                        />
                      </View>
                    ) : null}
                  </GlassCard>
                );
              })}
              <Text style={[styles.summaryLine, { color: tokens.faint }]}>
                共 {items.length} 项
                {totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : ""}
                {totalDuration > 0 ? ` · 语音 ${formatDuration(totalDuration)}` : ""}
              </Text>
            </View>
          ) : null}

          <View style={styles.pickerRow}>
            <PressableScale
              onPress={() => void openCamera()}
              accessibilityLabel="拍照"
              style={styles.pickerPress}
              contentStyle={[styles.picker, { backgroundColor: tokens.accentWash }]}
            >
              <AppIcon name="scan" size={20} color={tokens.accentText} />
              <Text style={[styles.pickerText, { color: tokens.accentText }]}>拍照</Text>
            </PressableScale>
            <PressableScale
              onPress={() => void pickImages()}
              accessibilityLabel="从相册选择图片"
              disabled={staging}
              style={styles.pickerPress}
              contentStyle={[styles.picker, { backgroundColor: tokens.accentWash }]}
            >
              <AppIcon name="fileImage" size={20} color={tokens.accentText} />
              <Text style={[styles.pickerText, { color: tokens.accentText }]}>相册</Text>
            </PressableScale>
            <PressableScale
              onPress={() => {
                setResult(null);
                setSavedTask(null);
                setVoiceResultId(null);
                setElapsedMs(0);
                setMode("voice");
              }}
              accessibilityLabel="语音速记"
              style={styles.pickerPress}
              contentStyle={[styles.picker, { backgroundColor: tokens.accentWash }]}
            >
              <AppIcon name="activity" size={20} color={tokens.accentText} />
              <Text style={[styles.pickerText, { color: tokens.accentText }]}>语音</Text>
            </PressableScale>
            <PressableScale
              onPress={() => void pickFiles()}
              accessibilityLabel="选择文件"
              disabled={staging}
              style={styles.pickerPress}
              contentStyle={[styles.picker, { backgroundColor: tokens.accentWash }]}
            >
              <AppIcon name="folder" size={20} color={tokens.accentText} />
              <Text style={[styles.pickerText, { color: tokens.accentText }]}>文件</Text>
            </PressableScale>
          </View>

          <GlassCard style={styles.saveBox}>
            <Text style={[styles.saveLabel, { color: tokens.textSoft }]}>保存到</Text>
            <SegmentedControl
              options={DESTINATION_OPTIONS}
              value={destination}
              onChange={setDestination}
              accessibilityLabel="保存目标"
            />
            {destination === "task" ? (
              quickPreview ? (
                <Text
                  style={[styles.saveHint, styles.saveHintQuick, { color: tokens.accentText }]}
                  accessibilityLiveRegion="polite"
                >
                  {quickPreview}
                </Text>
              ) : (
                <Text style={[styles.saveHint, { color: tokens.faint }]}>
                  首行作标题
                </Text>
              )
            ) : null}
            {destination === "note" ? (
              <Text style={[styles.saveHint, { color: tokens.faint }]}>
                附件随笔记保存在本机
              </Text>
            ) : null}
          </GlassCard>
        </ScrollView>
      ) : null}

      {mode === "compose" ? (
        <View
          style={[
            styles.footer,
            {
              borderColor: tokens.separator,
              backgroundColor: tokens.bg,
              paddingBottom: space.md + insets.bottom,
            },
          ]}
        >
          <View style={styles.sendRow}>
            <View style={styles.sendText}>
              <Text style={[styles.sendLabel, { color: tokens.textSoft }]}>同时发送到电脑</Text>
              <Text style={[styles.sendHint, { color: tokens.faint }]}>
                {paired ? "通过安全连接发送" : "需先配对电脑"}
              </Text>
            </View>
            <ToggleSwitch
              value={sendToDesktop}
              onChange={setSendToDesktop}
              disabled={items.length === 0}
              accessibilityLabel="同时发送到电脑"
            />
          </View>
          <PressableScale
            onPress={() => void handleSave()}
            accessibilityLabel="保存这次采集"
            disabled={!canSave}
            contentStyle={[
              styles.saveButton,
              { backgroundColor: canSave ? tokens.accentFill : tokens.track },
            ]}
          >
            {saving ? (
              <ActivityIndicator color={tokens.onAccent} />
            ) : (
              <Text style={[styles.saveButtonText, { color: canSave ? tokens.onAccent : tokens.muted }]}>
                {destination === "capture"
                  ? "保存到收集箱"
                  : destination === "task"
                    ? "创建任务"
                    : "保存为笔记"}
              </Text>
            )}
          </PressableScale>
        </View>
      ) : null}

      <QuickTaskConfirmSheet
        visible={taskConfirmOpen && pendingTask != null}
        draft={pendingTask}
        busy={saving}
        onConfirm={(value) => void handleQuickTaskConfirm(value)}
        onRequestClose={closeTaskConfirm}
      />

      <PermissionSheet
        visible={micHelpOpen}
        title="麦克风权限已关闭"
        message="系统不再弹出麦克风授权询问。"
        primaryLabel="先用键盘输入"
        onPrimary={useKeyboardInstead}
        fallbackLabel="去系统设置开启麦克风"
        onFallback={() => {
          setMicHelpOpen(false);
          void Linking.openSettings();
        }}
        onRequestClose={() => setMicHelpOpen(false)}
        accessibilityLabel="麦克风权限兜底选项"
      />

      <PermissionSheet
        visible={cameraHelpOpen}
        title="相机权限已关闭"
        message="系统不再弹出相机授权询问。"
        primaryLabel="从相册选图"
        onPrimary={pickFromAlbumInstead}
        fallbackLabel="去系统设置开启相机"
        onFallback={() => {
          setCameraHelpOpen(false);
          void Linking.openSettings();
        }}
        onRequestClose={() => setCameraHelpOpen(false)}
        accessibilityLabel="相机权限兜底选项"
      />
    </View>
  );
}

function ShareQuickButton({
  icon,
  label,
  onPress,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
}) {
  const { tokens } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      accessibilityLabel={label}
      contentStyle={[
        styles.shareAction,
        { backgroundColor: tokens.accentWash, borderColor: tokens.cardBorder },
      ]}
    >
      <AppIcon name={icon} size={16} color={tokens.accentText} />
      <Text style={[styles.shareActionText, { color: tokens.accentText }]}>{label}</Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },  headerAction: { minHeight: 40, paddingHorizontal: space.sm, justifyContent: "center" },
  headerActionText: { fontSize: font.meta, fontWeight: "600" },
  content: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: 160,
    gap: space.md,
  },
  loadingRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  loadingText: { fontSize: font.meta },
  resultCard: { padding: space.md, gap: space.sm, borderWidth: 1 },
  resultRow: { flexDirection: "row", alignItems: "center", gap: space.xs },
  resultText: { flex: 1, fontSize: font.body, lineHeight: 20 },
  resultTaskTitle: { fontSize: font.title, fontWeight: "700", lineHeight: 22 },
  resultTaskMeta: { fontSize: font.label, lineHeight: 17 },
  resultActions: { flexDirection: "row", alignItems: "center", gap: space.md },
  resultGhost: {
    minHeight: 40,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  resultPrimary: {
    minHeight: 40,
    paddingHorizontal: space.lg,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  resultPrimaryText: { fontSize: font.body, fontWeight: "600" },
  resultSecondary: { minHeight: 40, justifyContent: "center" },
  resultSecondaryText: { fontSize: font.body, fontWeight: "600" },
  rejectedCard: { padding: space.md, gap: space.xs, borderWidth: 1 },
  rejectReason: { fontSize: font.label, lineHeight: 17 },
  shareCard: { padding: space.md, gap: space.sm, borderWidth: 1 },
  shareHead: { flexDirection: "row", alignItems: "flex-start", gap: space.sm },
  shareHeadText: { flex: 1, gap: 2 },
  shareTitle: { fontSize: font.body, fontWeight: "700" },
  shareHint: { fontSize: font.label, lineHeight: 17 },
  shareGroup: { gap: space.xs, paddingTop: space.xs, borderTopWidth: StyleSheet.hairlineWidth },
  shareLabel: { fontSize: font.label },
  shareActions: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  shareAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  shareActionText: { fontSize: font.meta, fontWeight: "600" },
  composer: { padding: space.md, gap: space.xs },
  input: {
    minHeight: 96,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.control,
    padding: space.md,
    fontSize: font.reading,
    lineHeight: 22,
  },
  counter: { fontSize: font.label, textAlign: "right" },
  itemList: { gap: space.sm },
  itemCard: { padding: space.sm, gap: space.sm },
  itemRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  thumb: { width: 52, height: 52, borderRadius: radius.tile, backgroundColor: "#00000010" },
  fileTile: {
    width: 52,
    height: 52,
    borderRadius: radius.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  itemMeta: { flex: 1, gap: 2 },
  itemName: { fontSize: font.body, fontWeight: "600" },
  itemSub: { fontSize: font.label },
  itemAction: {
    width: 38,
    height: 38,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  transcriptBox: { gap: space.xs },
  transcriptLabel: { fontSize: font.label },
  transcriptInput: {
    minHeight: 56,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.control,
    padding: space.sm,
    fontSize: font.body,
  },
  summaryLine: { fontSize: font.label, textAlign: "right" },
  pickerRow: { flexDirection: "row", gap: space.sm },
  // 等宽四列：flex 必须在外层 Pressable 上，写进 contentStyle 只会让内层按内容宽度排列
  pickerPress: { flex: 1 },
  picker: {
    minHeight: 64,
    borderRadius: radius.row,
    alignItems: "center",
    justifyContent: "center",
    gap: space.xxs,
  },
  pickerText: { fontSize: font.meta, fontWeight: "600" },
  saveBox: { padding: space.md, gap: space.sm },
  saveLabel: { fontSize: font.meta, fontWeight: "600" },
  saveHint: { fontSize: font.label, lineHeight: 17 },
  saveHintQuick: { fontWeight: "600" },
  footer: {
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: space.sm,
  },
  sendRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  sendText: { flex: 1, gap: 2 },
  sendLabel: { fontSize: font.meta, fontWeight: "600" },
  sendHint: { fontSize: font.label, lineHeight: 16 },
  saveButton: {
    minHeight: 48,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  saveButtonText: { fontSize: font.title, fontWeight: "700" },
  cameraWrap: { flex: 1, paddingBottom: space.lg },
  cameraStage: { flex: 1, marginHorizontal: space.lg, borderRadius: radius.card, overflow: "hidden" },
  cameraBusy: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  cameraPermission: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space.md,
    padding: space.lg,
  },
  cameraPermissionText: { fontSize: font.body, textAlign: "center" },
  cameraButton: {
    minHeight: 44,
    paddingHorizontal: space.lg,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  cameraButtonText: { fontSize: font.body, fontWeight: "600" },
  cameraBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.xl,
    paddingTop: space.lg,
  },
  cameraSecondary: {
    minWidth: 72,
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  cameraSecondaryText: { fontSize: font.body, fontWeight: "600" },
  shutter: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  cameraCount: { minWidth: 72, alignItems: "flex-end" },
  cameraCountText: { fontSize: font.meta },
  cameraHint: { fontSize: font.label, textAlign: "center", paddingTop: space.sm },
  voiceWrap: { flexGrow: 1, padding: space.lg, gap: space.md },
  voiceCard: {
    width: "100%",
    paddingHorizontal: space.lg,
    paddingVertical: space.xl,
    alignItems: "center",
    gap: space.xs,
  },
  voiceMicPress: { alignSelf: "center", marginBottom: space.xs },
  voiceMic: {
    width: 104,
    height: 104,
    borderRadius: 52,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceStopGlyph: {
    width: 28,
    height: 28,
    borderRadius: 6,
  },
  voiceTimer: { fontSize: font.display, fontWeight: "700", fontVariant: ["tabular-nums"] },
  voiceState: { fontSize: font.body, fontWeight: "600", textAlign: "center" },
  voiceHelper: { fontSize: font.meta, lineHeight: 18, textAlign: "center", paddingHorizontal: space.sm },
  voiceCancelPress: { minHeight: 44, justifyContent: "center", marginTop: space.xxs },
  voiceCancelButton: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  voiceCancelText: { fontSize: font.meta, fontWeight: "600" },
  voiceResult: {
    width: "100%",
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: space.sm,
    paddingTop: space.md,
    gap: space.sm,
  },
  voiceResultHead: { flexDirection: "row", alignItems: "center", gap: space.sm },
  voiceResultIcon: {
    width: 36,
    height: 36,
    borderRadius: iconTileRadius(36),
    alignItems: "center",
    justifyContent: "center",
  },
  voiceResultText: { flex: 1, minWidth: 0, gap: 2 },
  voiceResultName: { fontSize: font.body, fontWeight: "700" },
  voiceResultMeta: { fontSize: font.label },
  voiceResultActions: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  voiceActionSlot: { flexBasis: "48%", flexGrow: 1, minWidth: 0 },
  voiceAction: {
    minHeight: 44,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.sm,
  },
  voiceActionText: { fontSize: font.meta, fontWeight: "700", textAlign: "center" },
  voiceHint: { fontSize: font.label, lineHeight: 18 },
  dictatePreview: {
    width: "100%",
    marginTop: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.control,
  },
  dictatePreviewText: { fontSize: font.body, lineHeight: 22 },
});
