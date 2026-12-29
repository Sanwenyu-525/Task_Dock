// 手机端投屏原生模块封装（Android，对应 docs/mobile/20-cast-streaming.md）。
//
// 可用性：模块缺失（未 prebuild、iOS、单测环境）时导出 null，界面按「不可用」降级。
// 不允许在 JS 侧伪造「投屏中」状态 —— 状态一律来自原生 CastBridge。
import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

/** 投屏会话状态：idle 未开始，starting 已授权待首帧，streaming 正在推流，error 已失败。 */
export type CastState = "idle" | "starting" | "streaming" | "error";

/** 会话模式：view 只读投屏（3A）、control 受控模式（3B，远程控制）。 */
export type CastMode = "view" | "control";

export interface CastStatus {
  state: CastState;
  /** 失败原因（可直接展示）；无错误时为 null */
  error: string | null;
  /** 目标电脑显示名，用于「正在投屏到 X」文案 */
  deviceName: string;
  /** 当前/最近一次会话模式；idle 时为 view */
  mode: CastMode;
  /** 受控会话 ID（仅 mode=control 时有值） */
  controlSessionId: string | null;
  frames: number;
  bytes: number;
  width: number;
  height: number;
  /** 平均帧率（按会话开始到现在的累计帧数计算） */
  fps: number;
  startedAt: number;
}

export interface CastStartOptions {
  /** 桌面端 IP/host（来自已配对的连接信息） */
  host: string;
  /** 桌面端投屏端口（= 手机接入端口 + 1） */
  port: number;
  /** 桌面端证书 SPKI SHA-256（64 位小写 hex），与配对时固定的一致 */
  pin: string;
  /** 一次性票据，由桌面端 POST /v1/cast/ticket 换取，60s 内有效且只能用一次 */
  ticket: string;
  deviceUid: string;
  deviceName: string;
  /** 目标帧率，1–10，默认 5 */
  targetFps?: number;
  /** 受控模式（3B）会话 ID；提供时走 v2 握手并启用双向控制通道 */
  sessionId?: string;
  /** 受控模式授予的 scopes（规范顺序 SCREEN_VIEW、INPUT_TOUCH） */
  scopes?: string[];
}

declare class CastStreamNativeModule extends NativeModule<{
  onCastState: (event: Partial<CastStatus>) => void;
}> {
  getCastStatusAsync(): Promise<CastStatus>;
  startCastAsync(options: CastStartOptions): Promise<CastStatus>;
  stopCastAsync(): Promise<void>;
}

const native = requireOptionalNativeModule<CastStreamNativeModule>("CastStream");

export const castStreamAvailable = native != null;

const EMPTY_STATUS: CastStatus = {
  state: "idle",
  error: null,
  deviceName: "",
  mode: "view",
  controlSessionId: null,
  frames: 0,
  bytes: 0,
  width: 0,
  height: 0,
  fps: 0,
  startedAt: 0,
};

function normalize(input: Partial<CastStatus> | null | undefined): CastStatus {
  const state = input?.state;
  return {
    state:
      state === "starting" || state === "streaming" || state === "error" ? state : "idle",
    error: typeof input?.error === "string" && input.error ? input.error : null,
    deviceName: typeof input?.deviceName === "string" ? input.deviceName : "",
    mode: input?.mode === "control" ? "control" : "view",
    controlSessionId:
      typeof input?.controlSessionId === "string" && input.controlSessionId
        ? input.controlSessionId
        : null,
    frames: typeof input?.frames === "number" ? input.frames : 0,
    bytes: typeof input?.bytes === "number" ? input.bytes : 0,
    width: typeof input?.width === "number" ? input.width : 0,
    height: typeof input?.height === "number" ? input.height : 0,
    fps: typeof input?.fps === "number" ? input.fps : 0,
    startedAt: typeof input?.startedAt === "number" ? input.startedAt : 0,
  };
}

export async function getCastStatus(): Promise<CastStatus> {
  if (!native) return { ...EMPTY_STATUS };
  try {
    return normalize(await native.getCastStatusAsync());
  } catch {
    return { ...EMPTY_STATUS };
  }
}

/**
 * 开始投屏：会先弹系统「屏幕采集」授权，用户同意后才拉起前台服务推流。
 *
 * 桌面端票据需要先申请（`POST /v1/cast/ticket`），且只能用一次；
 * 失败时抛出的错误 code 形如 `ERR_CAST_PERMISSION_DENIED`。
 */
export async function startCast(options: CastStartOptions): Promise<CastStatus> {
  if (!native) {
    throw new Error("当前构建未包含投屏模块，请安装新版安装包");
  }
  return normalize(await native.startCastAsync(options));
}

/** 停止投屏：通知里的「停止」与页面按钮走同一条路径。 */
export async function stopCast(): Promise<void> {
  if (!native) return;
  try {
    await native.stopCastAsync();
  } catch {
    // 停止失败没有补救手段，交给系统清理（stopWithTask / 进程退出）。
  }
}

/** 订阅状态变化；返回的 remove 必须由调用方在卸载时执行。 */
export function addCastStateListener(
  listener: (status: CastStatus) => void
): { remove: () => void } {
  if (!native) return { remove: () => {} };
  const subscription = native.addListener("onCastState", (event) => {
    listener(normalize(event));
  });
  return { remove: () => subscription.remove() };
}

export default native;