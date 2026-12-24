// Android 系统文本转语音的本地 Expo 模块封装。
// 原生实现见 android/src/main/java/.../TextToSpeechModule.kt。
// 模块缺失（iOS / 未 prebuild / 单测）时返回不可用能力，不伪造朗读进度。
import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

export interface TtsCapabilities {
  available: boolean;
  reason: string | null;
}

interface TextToSpeechNativeModule extends NativeModule {
  getCapabilitiesAsync(): Promise<{
    available?: boolean;
    reason?: string | null;
    language?: string | null;
    sdkInt?: number;
  }>;
  speakAsync(options: { text: string; rate: number }): Promise<void>;
  stopSpeaking(): void;
}

const nativeModule = requireOptionalNativeModule<TextToSpeechNativeModule>("TextToSpeech");

/** 当前构建是否包含 text-to-speech 原生模块。 */
export const readAloudEnginePresent: boolean = nativeModule != null;

function unavailable(reason: string): TtsCapabilities {
  return { available: false, reason };
}

export async function getReadAloudCapabilities(): Promise<TtsCapabilities> {
  if (!nativeModule) {
    return unavailable("当前安装包未包含系统朗读模块，请更新应用后重试");
  }

  try {
    const result = await nativeModule.getCapabilitiesAsync();
    if (result?.available === true) {
      return { available: true, reason: null };
    }
    return unavailable(result?.reason || "当前设备没有可用的系统语音合成引擎");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return unavailable(`无法检测系统朗读能力：${message}`);
  }
}

/**
 * 朗读单段。
 * resolve 表示系统正常读完；reject 表示取消、停止或朗读错误。
 * 取消错误的 message 包含 "cancel"，调用方据此区分主动停止与真实故障。
 */
export async function speakParagraph(text: string, rate: number): Promise<void> {
  if (!nativeModule) {
    throw new Error("read-aloud-native-missing: 当前安装包未包含系统朗读模块");
  }
  if (typeof text !== "string" || text.trim().length === 0) {
    throw new Error("read-aloud-empty-text: 当前段落没有可朗读的文字");
  }

  const safeRate = Number.isFinite(rate) ? Math.min(1.5, Math.max(0.8, rate)) : 1;
  await nativeModule.speakAsync({ text, rate: safeRate });
}

/** 立即停止当前朗读；当前 speakParagraph Promise 会以 cancel reject。 */
export function stopReadAloud(): void {
  nativeModule?.stopSpeaking();
}

export default nativeModule;
