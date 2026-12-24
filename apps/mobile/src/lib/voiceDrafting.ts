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
  if (
    PERMISSION_CODES.has(code) ||
    lowerCode.includes("permission") ||
    capabilities?.permission === false ||
    /权限/.test(message)
  ) {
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
