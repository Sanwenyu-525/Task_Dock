// 手机端无障碍输入模块的 JS 边界（本地 Expo 模块 `modules/input-control`）。
//
// 安全边界：此模块只提供无障碍状态检查、跳转系统设置、输入会话 start/stop；
// 控制指令由 cast-stream 原生读线程直接注入，所有注入都必须先通过 InputSessionGate（活动会话 + scope + 非锁屏 + seq）。
// 原生不可用（旧构建 / 非 Android / 单测）时 fail-closed，不伪造已开启。
import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

export interface InputGateSnapshot {
  active: boolean;
  sessionId: string | null;
  scopes: string[];
  lastSeq: number;
}

export interface InputControlCapability {
  supported: boolean;
  accessibilityEnabled: boolean;
  serviceConnected: boolean;
  input: InputGateSnapshot;
}

interface InputControlNativeModule extends NativeModule<Record<string, never>> {
  getCapabilityAsync(): Promise<InputControlCapability>;
  openAccessibilitySettingsAsync(): Promise<boolean>;
  getInputStateAsync(): Promise<InputGateSnapshot>;
  startSessionInputAsync(sessionId: string, scopes: string[]): Promise<InputGateSnapshot>;
  stopSessionInputAsync(sessionId?: string): Promise<InputGateSnapshot>;
}

const native = requireOptionalNativeModule<InputControlNativeModule>("InputControl");

export const inputControlAvailable = native != null;

const EMPTY_SNAPSHOT: InputGateSnapshot = {
  active: false,
  sessionId: null,
  scopes: [],
  lastSeq: 0,
};

export async function getInputCapability(): Promise<InputControlCapability> {
  if (!native) {
    return {
      supported: false,
      accessibilityEnabled: false,
      serviceConnected: false,
      input: { ...EMPTY_SNAPSHOT },
    };
  }
  try {
    return await native.getCapabilityAsync();
  } catch {
    return {
      supported: false,
      accessibilityEnabled: false,
      serviceConnected: false,
      input: { ...EMPTY_SNAPSHOT },
    };
  }
}

/** 只跳系统无障碍设置页；不会也不能自动开启服务。 */
export async function openAccessibilitySettings(): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.openAccessibilitySettingsAsync();
  } catch {
    return false;
  }
}

export async function getInputState(): Promise<InputGateSnapshot> {
  if (!native) return { ...EMPTY_SNAPSHOT };
  try {
    return await native.getInputStateAsync();
  } catch {
    return { ...EMPTY_SNAPSHOT };
  }
}

export async function startSessionInput(
  sessionId: string,
  scopes: string[]
): Promise<InputGateSnapshot> {
  if (!native) throw new Error("当前构建未包含输入控制模块，请安装新版安装包");
  return native.startSessionInputAsync(sessionId, scopes);
}

export async function stopSessionInput(sessionId?: string): Promise<InputGateSnapshot> {
  if (!native) return { ...EMPTY_SNAPSHOT };
  try {
    return await native.stopSessionInputAsync(sessionId);
  } catch {
    return getInputState();
  }
}

export default native;