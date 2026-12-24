// 系统栏空隙（WindowInsets）的本地 Expo 模块封装（Android）。
//
// 只读当前 Activity 的真实系统栏空隙（单位 dp），供 src/lib/insets.ts 计算安全区：
// Android 15+ 强制 edge-to-edge 后 Dimensions 的 screen 与 window 恒相等，纯 JS 拿不到
// 底部导航栏/手势条高度；旧实现固定兜底 24dp，在系统上报底部 inset 为 0 的机型上会多出留白。
// 模块缺失（单测 / iOS / 未 prebuild）时返回 null，由调用方退回旧 JS 计算。
import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

export interface SystemInsetsSnapshot {
  /** 顶部状态栏/刘海空隙（dp） */
  top: number;
  /** 底部导航栏/手势条空隙（dp）；系统不占位时为 0 */
  bottom: number;
}

interface WindowInsetsNativeModule extends NativeModule {
  getInsetsAsync(): Promise<SystemInsetsSnapshot | null>;
}

const native = requireOptionalNativeModule<WindowInsetsNativeModule>("WindowInsets");

/** 当前构建是否包含 window-insets 原生模块。 */
export const windowInsetsNativeAvailable: boolean = native != null;

export async function getSystemInsetsAsync(): Promise<SystemInsetsSnapshot | null> {
  if (!native) return null;
  try {
    return await native.getInsetsAsync();
  } catch {
    return null;
  }
}