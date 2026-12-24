// 系统栏空隙（insets）计算。
//
// 优先取本地原生模块 window-insets 读取的真实 WindowInsets（systemBars + displayCutout）：
// Android 15+ 强制 edge-to-edge 后，Dimensions 的 screen 与 window 恒相等，纯 JS 算不出底部
// 导航栏/手势条高度；旧实现只能固定兜底 24dp，在系统上报底部 inset 为 0 的机型（如 vivo
// 手势导航，底部手势条是悬浮层）上会凭空多出一截留白，TabBar 与所有底部操作区一起中招。
// 原生模块不可用（单测 / 未 prebuild / iOS）或还没分发 insets 时，仍退回旧的纯 JS 兜底。
import { useEffect, useState } from "react";
import { AppState, Dimensions, Platform, StatusBar } from "react-native";

import { getSystemInsetsAsync, windowInsetsNativeAvailable } from "../../modules/window-insets";
import { fallbackInsets, pickInsets, type Insets } from "./insetsResolve";

export type { Insets };

const listeners = new Set<(insets: Insets) => void>();
let cached: Insets | null = null;
let resolvedFromNative = false;
let inflight: Promise<Insets> | null = null;
let subscribed = false;

function readFallback(): Insets {
  const screen = Dimensions.get("screen");
  const win = Dimensions.get("window");
  return fallbackInsets({
    isAndroid: Platform.OS === "android",
    screenHeight: screen.height,
    windowHeight: win.height,
    statusBarHeight: Platform.OS === "android" ? (StatusBar.currentHeight ?? null) : null,
  });
}

function publish(next: Insets) {
  const prev = cached;
  cached = next;
  if (prev && prev.top === next.top && prev.bottom === next.bottom) return;
  for (const listener of listeners) listener(next);
}

/** 重新读取真实系统栏空隙并通知所有订阅者；原生不可用时回落到 JS 兜底，不会抛错。 */
export function refreshWindowInsets(): Promise<Insets> {
  if (inflight) return inflight;
  const fallback = readFallback();
  if (!windowInsetsNativeAvailable) {
    publish(fallback);
    return Promise.resolve(fallback);
  }
  inflight = getSystemInsetsAsync()
    .then((native) => {
      if (native) resolvedFromNative = true;
      const next = pickInsets(fallback, native);
      publish(next);
      return next;
    })
    .catch(() => {
      publish(fallback);
      return fallback;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

function ensureSubscribed() {
  if (subscribed) return;
  subscribed = true;
  // 转屏 / 分屏 / 导航模式切换会触发尺寸或配置变化；回到前台时也补读一次（可能在系统设置里改过导航方式）。
  Dimensions.addEventListener("change", () => {
    void refreshWindowInsets();
  });
  // 单测里的 react-native 轻量 mock 不一定提供 AppState，读取缺失导出会直接抛错。
  try {
    AppState.addEventListener("change", (state) => {
      if (state === "active") void refreshWindowInsets();
    });
  } catch {
    // 无 AppState 的测试环境：仅保留尺寸监听即可
  }
}

export function useWindowInsets(): Insets {
  const [insets, setInsets] = useState<Insets>(() => cached ?? readFallback());

  useEffect(() => {
    listeners.add(setInsets);
    ensureSubscribed();
    if (!resolvedFromNative) void refreshWindowInsets();
    return () => {
      listeners.delete(setInsets);
    };
  }, []);

  return insets;
}
