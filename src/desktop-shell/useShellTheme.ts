//! 壳层窗口主题同步：读取 Task Dock 的 theme / visual_preset 写到 `<html>` 数据集，
//! 并订阅 `settings-changed` 跟随主窗变化；独立窗口不挂完整 store。

import { useEffect } from "react";
import { getSettings, onSettingsChanged } from "../lib/bridge";
import type { UnlistenFn } from "@tauri-apps/api/event";

const PRESETS = new Set(["dream-gradient", "liquid-glass", "frosted", "clear"]);

export function resolveShellTheme(preference: string | undefined | null): "light" | "dark" {
  if (preference === "dark") return "dark";
  if (preference === "light") return "light";
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

function applyShellTheme(theme: string | undefined | null, preset?: string | null): void {
  const root = document.documentElement;
  root.dataset.theme = resolveShellTheme(theme);
  if (preset && PRESETS.has(preset)) root.dataset.preset = preset;
}

export function useShellTheme(): void {
  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    const refresh = async () => {
      try {
        const settings = await getSettings();
        if (alive) applyShellTheme(settings.theme, settings.visual_preset);
      } catch {
        // 设置读取失败：沿用 HTML 默认 data-theme，不影响壳层可用性。
      }
    };
    void refresh();
    void onSettingsChanged((payload) => {
      if (payload.keys.some((key) => key === "theme" || key === "visual_preset")) {
        void refresh();
      }
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    const media = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
    const onMediaChange = () => void refresh();
    media?.addEventListener("change", onMediaChange);
    return () => {
      alive = false;
      unlisten?.();
      media?.removeEventListener("change", onMediaChange);
    };
  }, []);
}