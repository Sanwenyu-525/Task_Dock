// 系统语音识别的原生模块封装（Android）。
//
// 可用性：模块缺失（未 prebuild、iOS、单测环境）时导出 null，界面按「不可用」降级，
// 不允许在 JS 侧假装识别成功，也不伪造转写文本。
import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

export interface SpeechCapabilities {
  /** 设备上是否存在可用的语音识别服务 */
  available: boolean;
  /** 是否支持纯离线识别（Android 13+ 且已安装离线识别包） */
  onDevice: boolean;
  /** 是否已获得麦克风权限 */
  permission: boolean;
  sdkInt: number;
  /** 不可用/受限的原因，可直接展示给用户；无问题时为 null */
  reason: string | null;
}

export interface SpeechListenOptions {
  /** BCP-47 语言标签，默认 zh-CN */
  language?: string;
  /** 优先纯离线识别（Android 13+），默认 true */
  preferOnDevice?: boolean;
  /** 单次识别的硬上限，超过即失败；默认 60s */
  maxDurationMs?: number;
  /** 边说边出的中间结果；只用于展示，最终以 resolve 的文本为准 */
  onPartial?: (text: string) => void;
  /** 识别状态：starting / ready / speech / processing */
  onState?: (state: string) => void;
}

export interface SpeechResult {
  text: string;
  /** 本次是否走的离线识别（false 表示结果经过了系统联网服务） */
  onDevice: boolean;
}

declare class SpeechRecognitionNativeModule extends NativeModule<{
  onSpeechPartial: (event: { text?: string }) => void;
  onSpeechState: (event: { state?: string; onDevice?: boolean }) => void;
}> {
  getCapabilitiesAsync(): Promise<SpeechCapabilities>;
  listenAsync(options: {
    language?: string;
    preferOnDevice?: boolean;
    maxDurationMs?: number;
  }): Promise<SpeechResult>;
  stopListening(): void;
  cancelListening(): void;
}

const native = requireOptionalNativeModule<SpeechRecognitionNativeModule>("SpeechRecognition");

export const speechRecognitionAvailable = native != null;

export async function getSpeechCapabilities(): Promise<SpeechCapabilities | null> {
  if (!native) return null;
  try {
    return await native.getCapabilitiesAsync();
  } catch {
    return null;
  }
}

/**
 * 识别一次语音并返回文本。
 *
 * 调用前必须确保没有正在进行的录音：SpeechRecognizer 与 MediaRecorder 抢同一个麦克风，
 * 同时开会拿到 ERROR_AUDIO/ERROR_BUSY。互斥由调用方（采集页）负责。
 */
export async function listenOnce(options: SpeechListenOptions = {}): Promise<SpeechResult> {
  if (!native) {
    throw new Error("当前构建未包含语音识别模块，请安装新版安装包");
  }
  const partial = options.onPartial
    ? native.addListener("onSpeechPartial", (event: { text?: string }) => {
        const text = typeof event?.text === "string" ? event.text : "";
        if (text) options.onPartial?.(text);
      })
    : null;
  const state = options.onState
    ? native.addListener("onSpeechState", (event: { state?: string }) => {
        if (event?.state) options.onState?.(event.state);
      })
    : null;
  try {
    const result = await native.listenAsync({
      language: options.language ?? "zh-CN",
      preferOnDevice: options.preferOnDevice ?? true,
      maxDurationMs: options.maxDurationMs ?? 60_000,
    });
    return {
      text: (result?.text ?? "").trim(),
      onDevice: result?.onDevice === true,
    };
  } finally {
    partial?.remove();
    state?.remove();
  }
}

/** 用户说完时调用：系统仍会回调最终结果。 */
export function stopSpeechListening(): void {
  native?.stopListening();
}

/** 放弃本次识别：丢弃未完成的结果并释放麦克风。 */
export function cancelSpeechListening(): void {
  native?.cancelListening();
}

export default native;