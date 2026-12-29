// 口述续写（J）的纯函数层：选区/插入/替换/文末追加、灵感标题、错误分类、字数增量。
// 不依赖 React Native、语音模块或数据库；组件只负责真实识别与副作用。

import { countNovelDraftWords } from "./novelEditDrafts";

export interface VoiceTextSelection {
  start: number;
  end: number;
}

export type VoiceInsertMode = "cursor" | "replace" | "end";

export interface VoiceInsertResult {
  content: string;
  selection: VoiceTextSelection;
  insertedText: string;
  replacedText: string;
  insertedWords: number;
  netWords: number;
}

export type VoiceRecognitionErrorCode =
  | "permission"
  | "service_permission"
  | "unavailable"
  | "no_match"
  | "timeout"
  | "network"
  | "cancelled"
  | "unknown";

export interface VoiceErrorLike {
  code?: unknown;
  message?: unknown;
}

export type VoiceDraftPhase =
  | "idle"
  | "checking"
  | "listening"
  | "processing"
  | "preview"
  | "error"
  | "permission"
  | "unavailable";

export interface VoiceDraftState {
  phase: VoiceDraftPhase;
  partial: string;
  transcript: string;
  elapsedMs: number;
  errorCode: VoiceRecognitionErrorCode | null;
  errorMessage: string;
  onDevice: boolean;
  selection: VoiceTextSelection;
}

export type VoiceDraftAction =
  | { type: "OPEN"; selection: VoiceTextSelection }
  | { type: "START" }
  | { type: "PARTIAL"; text: string }
  | { type: "COMMIT"; text: string }
  | { type: "TICK"; elapsedMs: number }
  | { type: "STOP" }
  | { type: "FINISH"; text: string; onDevice: boolean }
  | { type: "FAIL"; code: VoiceRecognitionErrorCode; message: string }
  | { type: "RETRY" }
  | { type: "CLOSE" };

export function clampSelection(
  selection: VoiceTextSelection | undefined | null,
  contentLength: number,
): VoiceTextSelection {
  const length = Math.max(0, Math.floor(contentLength));
  const rawStart = Number.isFinite(selection?.start) ? Number(selection?.start) : length;
  const rawEnd = Number.isFinite(selection?.end) ? Number(selection?.end) : rawStart;
  const start = Math.min(length, Math.max(0, Math.floor(rawStart)));
  const end = Math.min(length, Math.max(start, Math.floor(rawEnd)));
  return { start, end };
}

export function hasNonCollapsedSelection(selection: VoiceTextSelection): boolean {
  return selection.end > selection.start;
}

/** 语音文本只做换行与首尾空白归一化，不压缩中文/英文词间空格。 */
export function normalizeVoiceTranscript(text: unknown): string {
  return String(text ?? "").replace(/\r\n?/g, "\n").trim();
}

/**
 * 合并连续识别的相邻两段文本。
 *
 * 每段最终结果只包含该段自己的内容（Android 的 partial 是当前段的前缀，
 * 不能与已提交段直接拼接，否则会重复）。中文之间不插空格；仅当边界两侧
 * 都是 ASCII 字母/数字时补一个空格，避免英文单词被粘连。
 */
export function joinVoiceSegments(previous: unknown, next: unknown): string {
  const a = normalizeVoiceTranscript(previous);
  const b = normalizeVoiceTranscript(next);
  if (!a) return b;
  if (!b) return a;
  const last = a[a.length - 1];
  const first = b[0];
  const asciiWord = /[A-Za-z0-9]/;
  if (asciiWord.test(last) && asciiWord.test(first)) {
    return `${a} ${b}`;
  }
  return a + b;
}

/**
 * 分段连续识别时，哪些错误属于“这一段没听清/超时”，可以自动重启下一段。
 * 权限、网络、麦克风占用等致命错误不自动重试，交给 UI 分类与用户操作。
 */
export function isRestartableDictationError(error: unknown): boolean {
  if (isVoiceCancellationError(error)) return false;
  const classified = classifyVoiceError(error, {
    available: true,
    permission: true,
  });
  return classified.code === "no_match" || classified.code === "timeout";
}

function normalizeForEndAppend(content: string): string {
  return content.replace(/\s+$/,"");
}

/**
 * 按模式把转写插入正文。
 * - cursor：插入当前选区起点；折叠选区等同于光标插入。
 * - replace：替换非折叠选区；若选区折叠则退化为光标插入。
 * - end：非空正文后补两个换行再追加，保证段落分隔。
 */
export function insertVoiceTranscript(
  content: string,
  transcript: string,
  selection?: VoiceTextSelection | null,
  mode: VoiceInsertMode = "cursor",
): VoiceInsertResult {
  const original = String(content ?? "");
  const text = normalizeVoiceTranscript(transcript);
  const safeSelection = clampSelection(selection, original.length);
  const oldWords = countNovelDraftWords(original);

  if (!text) {
    return {
      content: original,
      selection: safeSelection,
      insertedText: "",
      replacedText: "",
      insertedWords: 0,
      netWords: 0,
    };
  }

  let nextContent: string;
  let nextStart: number;
  let nextEnd: number;
  let replacedText = "";

  if (mode === "end") {
    const trimmed = normalizeForEndAppend(original);
    const separator = trimmed ? "\n\n" : "";
    nextContent = `${trimmed}${separator}${text}`;
    nextStart = nextContent.length;
    nextEnd = nextStart;
  } else if (mode === "replace" && hasNonCollapsedSelection(safeSelection)) {
    replacedText = original.slice(safeSelection.start, safeSelection.end);
    nextContent =
      original.slice(0, safeSelection.start) +
      text +
      original.slice(safeSelection.end);
    nextStart = safeSelection.start + text.length;
    nextEnd = nextStart;
  } else {
    const start = safeSelection.start;
    nextContent = original.slice(0, start) + text + original.slice(safeSelection.end);
    nextStart = start + text.length;
    nextEnd = nextStart;
  }

  return {
    content: nextContent,
    selection: { start: nextStart, end: nextEnd },
    insertedText: text,
    replacedText,
    insertedWords: countNovelDraftWords(text),
    netWords: countNovelDraftWords(nextContent) - oldWords,
  };
}

/** 相对旧正文的纯字数净增；删除/替换导致减少时返回负数，调用方只累计 >0。 */
export function calculateVoiceWordDelta(oldContent: string, nextContent: string): number {
  return countNovelDraftWords(nextContent) - countNovelDraftWords(oldContent);
}

export function formatVoiceDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 灵感标题：口述片段·章节名 HH:mm；章节名为空时使用“未命名章节”。 */
export function buildVoiceInspirationTitle(
  chapterTitle: string | undefined | null,
  now: number = Date.now(),
): string {
  const name = String(chapterTitle ?? "").replace(/\s+/g, " ").trim() || "未命名章节";
  const date = new Date(Number.isFinite(now) ? now : Date.now());
  return `口述片段·${name} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function buildVoiceInspirationBody(
  transcript: string,
  chapterTitle?: string | null,
  now: number = Date.now(),
): string {
  const title = String(chapterTitle ?? "").replace(/\s+/g, " ").trim() || "未命名章节";
  const date = new Date(Number.isFinite(now) ? now : Date.now());
  const timestamp = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  return [
    "【口述续写】",
    `章节：${title}`,
    `时间：${timestamp}`,
    "",
    normalizeVoiceTranscript(transcript),
  ].join("\n");
}

const PERMISSION_CODES = new Set(["E_PERMISSION", "permission", "insufficient_permissions", "E_INSUFFICIENT_PERMISSIONS"]);
const UNAVAILABLE_CODES = new Set(["E_UNAVAILABLE", "unavailable", "E_CONTEXT", "E_CREATE", "language-unsupported", "language-unavailable"]);
const NO_MATCH_CODES = new Set(["no-match", "no_match", "error_no_match", "E_NO_MATCH"]);
const TIMEOUT_CODES = new Set(["timeout", "network-timeout", "E_TIMEOUT", "speech-timeout"]);
const NETWORK_CODES = new Set(["network", "network-timeout", "E_NETWORK", "server", "server-disconnected"]);
const CANCEL_CODES = new Set(["cancelled", "cancel", "E_CANCELLED"]);

function errorText(error: unknown): { code: string; message: string } {
  const record = (error ?? {}) as VoiceErrorLike & { code?: string; message?: string };
  const code = String(record.code ?? "").trim().toLowerCase();
  const message =
    typeof record.message === "string" && record.message.trim()
      ? record.message.trim()
      : error instanceof Error
        ? error.message
        : "";
  return { code, message };
}

export function isVoiceCancellationError(error: unknown): boolean {
  const { code, message } = errorText(error);
  return CANCEL_CODES.has(code) || /cancel|取消|已取消/i.test(message);
}

/**
 * 分类原生语音错误。取消不属于失败态：组件应直接关闭且不改草稿。
 * 权限/不可用/空识别/超时/网络都有独立文案与动作。
 */
export function classifyVoiceError(
  error: unknown,
  capabilities?: { permission?: boolean; available?: boolean; reason?: string | null } | null,
): { code: VoiceRecognitionErrorCode; message: string } {
  const { code, message } = errorText(error);
  const lowerCode = code.toLowerCase();
  const lowerMessage = message.toLowerCase();

  if (isVoiceCancellationError(error)) {
    return { code: "cancelled", message: message || "已取消语音识别" };
  }
  if (capabilities?.permission === false) {
    return { code: "permission", message: "需要麦克风权限才能口述" };
  }
  if (
    PERMISSION_CODES.has(code) ||
    lowerCode.includes("permission") ||
    /权限/.test(message)
  ) {
    // TaskDock 自身已有麦克风权限时，系统识别服务报权限不足通常意味着
    // 该服务（如 vivo 助理）未被允许使用麦克风，不能再引导去 TaskDock 设置页。
    if (capabilities?.permission === true) {
      return {
        code: "service_permission",
        message: "TaskDock 已获麦克风权限，但系统语音识别服务未被允许使用麦克风",
      };
    }
    return { code: "permission", message: "需要麦克风权限才能口述" };
  }
  if (
    UNAVAILABLE_CODES.has(code) ||
    lowerCode.includes("unavailable") ||
    lowerCode.includes("language") ||
    capabilities?.available === false ||
    (/没有可用|不支持|未包含|语言/.test(message) && !/网络|超时/.test(message))
  ) {
    return {
      code: "unavailable",
      message: capabilities?.reason?.trim() || message || "当前设备暂时无法使用语音识别",
    };
  }
  if (NO_MATCH_CODES.has(code) || lowerCode.includes("no-match") || /没有识别|没听清|没有听到|speech timeout/i.test(message)) {
    return { code: "no_match", message: "没听清，再试一次" };
  }
  if (TIMEOUT_CODES.has(code) || /超时|timeout/.test(lowerMessage)) {
    return { code: "timeout", message: "没听清，再试一次" };
  }
  if (NETWORK_CODES.has(code) || lowerCode.includes("network") || /网络|连接断/.test(message)) {
    return { code: "network", message: "语音识别需要网络，请检查连接后重试" };
  }
  return { code: "unknown", message: message || "语音识别失败，请再试一次" };
}

export function createInitialVoiceDraftState(selection: VoiceTextSelection = { start: 0, end: 0 }): VoiceDraftState {
  return {
    phase: "idle",
    partial: "",
    transcript: "",
    elapsedMs: 0,
    errorCode: null,
    errorMessage: "",
    onDevice: false,
    selection: { ...selection },
  };
}

export function voiceDraftReducer(state: VoiceDraftState, action: VoiceDraftAction): VoiceDraftState {
  switch (action.type) {
    case "OPEN":
      return { ...createInitialVoiceDraftState(action.selection), phase: "checking" };
    case "START":
      return {
        ...state,
        phase: "listening",
        partial: "",
        transcript: "",
        elapsedMs: 0,
        errorCode: null,
        errorMessage: "",
        onDevice: false,
      };
    case "PARTIAL":
      return { ...state, partial: action.text };
    case "COMMIT": {
      // 一段识别结束（或连续识别的某一段定稿）：把最终文本并入已提交前缀，
      // 清掉当前段的中间结果，避免下一段 partial 与旧文本重叠/重复。
      if (state.phase !== "listening" && state.phase !== "processing") return state;
      const segment = normalizeVoiceTranscript(action.text);
      if (!segment) return state;
      return {
        ...state,
        transcript: joinVoiceSegments(state.transcript, segment),
        partial: "",
      };
    }
    case "TICK":
      return state.phase === "listening" ? { ...state, elapsedMs: action.elapsedMs } : state;
    case "STOP":
      return state.phase === "listening" || state.phase === "processing"
        ? { ...state, phase: "processing" }
        : state;
    case "FINISH": {
      const text = normalizeVoiceTranscript(action.text);
      if (!text) {
        return {
          ...state,
          phase: "error",
          errorCode: "no_match",
          errorMessage: "没听清，再试一次",
        };
      }
      return {
        ...state,
        phase: "preview",
        transcript: text,
        partial: "",
        elapsedMs: state.elapsedMs,
        errorCode: null,
        errorMessage: "",
        onDevice: action.onDevice,
      };
    }
    case "FAIL":
      if (action.code === "cancelled") {
        return createInitialVoiceDraftState(state.selection);
      }
      return {
        ...state,
        phase: action.code === "permission" ? "permission" : action.code === "unavailable" ? "unavailable" : "error",
        errorCode: action.code,
        errorMessage: action.message,
      };
    case "RETRY":
      return {
        ...state,
        phase: "checking",
        partial: "",
        transcript: "",
        elapsedMs: 0,
        errorCode: null,
        errorMessage: "",
      };
    case "CLOSE":
      return createInitialVoiceDraftState(state.selection);
    default:
      return state;
  }
}

/**
 * 聆听中输入框展示的完整文本：已定稿的历史段 + 当前段的实时中间结果。
 * partial 只代表当前段，不能直接替换掉已经定稿的 transcript。
 */
export function buildListeningDisplay(committed: string, partial: string): string {
  return joinVoiceSegments(committed, partial);
}

export interface DictationSegmentResult {
  text: string;
  onDevice: boolean;
}

export interface SegmentedDictationDeps {
  /** 启动一个识别段；onPartial 只回传该段的实时中间结果。 */
  listenSegment: (handlers: {
    onPartial?: (text: string) => void;
  }) => Promise<DictationSegmentResult>;
  /** 用户已点停止：当前段收尾后合并已有文本并返回。 */
  isStopped: () => boolean;
  /** 用户取消/面板关闭：抛出取消错误，由组件走关闭路径。 */
  isCancelled: () => boolean;
  /** 代际失效（重试、关闭）时停止重启并丢弃结果。 */
  isActive?: () => boolean;
  /** 当前段的实时中间文本。 */
  onPartial?: (text: string) => void;
  /** 某一段拿到最终文本并已并入累计结果。 */
  onSegment?: (segmentText: string, accumulated: string) => void;
  /** 测试可注入的延时；生产默认 180ms。 */
  delay?: (ms: number) => Promise<void>;
  restartDelayMs?: number;
}

function createDictationCancelledError(): Error & { code: string } {
  const error = new Error("已取消语音识别") as Error & { code: string };
  error.code = "cancelled";
  return error;
}

/**
 * 分段连续听写编排（纯异步流程，不直接依赖原生模块）。
 *
 * 系统识别服务在一次会话结束（用户停顿、静音超时、onResults）后会释放麦克风；
 * 这里在用户未停止/取消时自动开启下一段，并把每段最终文本顺序合并，实现
 * “说着话文字持续出现”。
 *
 * - 中间结果只用于实时展示，定稿以每段 onResults 的 text 为准，避免重复；
 * - 静音/无匹配/超时这类“这一段没听到”的错误自动重启，不打断连续听写；
 * - 权限、网络、麦克风占用等致命错误向上抛出，由组件分类展示；
 * - 停止时若最后一段报错（常见于停止时正好静音），仍返回已累计文本；
 * - 取消或代际失效立即抛出取消错误，不写入任何内容。
 */
export async function runSegmentedDictation(
  deps: SegmentedDictationDeps,
): Promise<DictationSegmentResult> {
  const delay =
    deps.delay ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const restartDelayMs = deps.restartDelayMs ?? 180;

  let committed = "";
  let onDevice = false;

  const abortIfInactive = (): void => {
    if (deps.isCancelled() || (deps.isActive && !deps.isActive())) {
      throw createDictationCancelledError();
    }
  };

  while (true) {
    abortIfInactive();
    if (deps.isStopped()) {
      return { text: committed, onDevice };
    }

    let segment: DictationSegmentResult;
    try {
      segment = await deps.listenSegment({
        onPartial: (text) => {
          if (deps.isActive && !deps.isActive()) return;
          deps.onPartial?.(text);
        },
      });
    } catch (error) {
      if (deps.isCancelled() || isVoiceCancellationError(error)) {
        throw createDictationCancelledError();
      }
      if (deps.isStopped()) {
        return { text: committed, onDevice };
      }
      if (deps.isActive && !deps.isActive()) {
        throw createDictationCancelledError();
      }
      if (isRestartableDictationError(error)) {
        await delay(restartDelayMs);
        abortIfInactive();
        if (deps.isStopped()) {
          return { text: committed, onDevice };
        }
        continue;
      }
      throw error;
    }

    const text = normalizeVoiceTranscript(segment.text);
    if (segment.onDevice) onDevice = true;
    if (text) {
      committed = joinVoiceSegments(committed, text);
      deps.onSegment?.(text, committed);
    }

    if (deps.isStopped()) {
      return { text: committed, onDevice };
    }

    // 自然结束（停顿出结果）后留一个很短的间隔再开下一段，减少麦克风抢占。
    await delay(restartDelayMs);
    abortIfInactive();
    if (deps.isStopped()) {
      return { text: committed, onDevice };
    }
  }
}
