//! 壳层外观同步：启动读取后端外观参数，写入 `<html>` 数据集与 CSS 变量，
//! 并订阅 `desktop-shell://appearance` 事件实时更新；读取失败回默认，不阻塞壳层可用性。
//!
//! 独立壳层窗口不挂完整 store，因此模块内维护单例当前值与监听器集合；
//! `initShellAppearance()` 可在入口模块直接调用（非 React 树），`useShellAppearance()`
//! 供组件订阅响应式状态。

import { useEffect, useState } from "react";
import {
  desktopShellAppearanceGet,
  onDesktopShellAppearance,
} from "../lib/bridge/desktopShell";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  alphaFromClarity,
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  type ShellAppearance,
} from "./shellAppearanceModel";

let current: ShellAppearance = DEFAULT_APPEARANCE;
let initialized = false;
let initEpoch = 0;
let unlistenEvent: UnlistenFn | undefined;
const listeners = new Set<(appearance: ShellAppearance) => void>();

/** 把外观参数落到 `<html>`：数据集 + 玻璃/圆角/透明度 CSS 变量。 */
function applyToRoot(appearance: ShellAppearance): void {
  const root = document.documentElement;
  root.dataset.shellAppearance = JSON.stringify({
    clarity: appearance.clarity,
    blur: appearance.blur,
    radius: appearance.radius,
    wave_enabled: appearance.wave_enabled,
    wave_gain: appearance.wave_gain,
    dock_position: appearance.dock_position,
  });
  root.dataset.dockPosition = appearance.dock_position;
  root.style.setProperty("--ds-glass-clarity", String(appearance.clarity));
  root.style.setProperty("--ds-glass-blur", `${appearance.blur}px`);
  root.style.setProperty("--ds-glass-radius", `${appearance.radius}px`);
  root.style.setProperty("--ds-glass-alpha", String(alphaFromClarity(appearance.clarity)));
  root.style.setProperty("--ds-wave-enabled", appearance.wave_enabled ? "1" : "0");
  root.style.setProperty("--ds-wave-gain", String(appearance.wave_gain / 100));
}

function commit(next: ShellAppearance): void {
  current = normalizeAppearance(next);
  applyToRoot(current);
  listeners.forEach((listener) => listener(current));
}

/** 模块初始化：读取后端外观并订阅变更；重复调用只生效一次。 */
export async function initShellAppearance(): Promise<void> {
  if (initialized) return;
  initialized = true;
  const epoch = ++initEpoch;
  applyToRoot(current);
  // 先注册广播，避免窗口初始读快照时刚好错过设置页的修改。
  let received = false;
  try {
    const unlisten = await onDesktopShellAppearance((next) => {
      if (epoch !== initEpoch) return;
      received = true;
      commit(next);
    });
    if (epoch !== initEpoch) {
      unlisten();
      return;
    }
    unlistenEvent = unlisten;
  } catch {
    // 订阅不可用时仍尝试回读，不阻塞壳层渲染。
  }
  if (epoch !== initEpoch || received) return;
  try {
    const appearance = await desktopShellAppearanceGet();
    if (epoch === initEpoch && !received) commit(appearance);
  } catch {
    // 较晚的读取失败不能把已经收到的外观广播重置成默认值。
    if (epoch === initEpoch && !received) commit(DEFAULT_APPEARANCE);
  }
}

/** 当前外观快照（供非 React 路径读取，如 Dock 波浪参数）。 */
export function getCurrentAppearance(): ShellAppearance {
  return current;
}

/** React 订阅：挂载时初始化，外观变更时刷新组件状态。 */
export function useShellAppearance(): ShellAppearance {
  const [appearance, setAppearance] = useState<ShellAppearance>(current);

  useEffect(() => {
    void initShellAppearance();
    const listener = (next: ShellAppearance) => setAppearance(next);
    listeners.add(listener);
    setAppearance(current);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  return appearance;
}

// 模块卸载时清理事件监听（主要供测试复用场景）。
export function __resetShellAppearanceForTests(): void {
  initEpoch++;
  listeners.clear();
  if (unlistenEvent) {
    unlistenEvent();
    unlistenEvent = undefined;
  }
  initialized = false;
  current = DEFAULT_APPEARANCE;
}
