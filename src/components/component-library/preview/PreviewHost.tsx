//! 预览宿主：尺寸舞台与真实主题切换。
//!
//! 只约束预览容器宽度，不定义颜色/圆角/阴影等组件样式；组件继续使用应用级
//! CSS Token、字体和 Portal。

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

export type PreviewSize = "auto" | "narrow" | "standard" | "wide";

export const PREVIEW_SIZE_OPTIONS: Array<{ value: PreviewSize; label: string; width?: number }> = [
  { value: "auto", label: "自适应" },
  { value: "narrow", label: "窄 360", width: 360 },
  { value: "standard", label: "标准 560", width: 560 },
  { value: "wide", label: "宽 760", width: 760 },
];

export function previewSizeStyle(size: PreviewSize): CSSProperties {
  const width = PREVIEW_SIZE_OPTIONS.find((option) => option.value === size)?.width;
  return width ? { maxWidth: `${width}px` } : {};
}

export function PreviewHost({
  size,
  children,
  className,
}: {
  size: PreviewSize;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`cl-preview-host ${className ?? ""}`.trim()} data-preview-size={size} style={previewSizeStyle(size)}>
      {children}
    </div>
  );
}

export type PreviewThemeMode = "auto" | "light" | "dark";

export const PREVIEW_THEME_OPTIONS: Array<{ value: PreviewThemeMode; label: string }> = [
  { value: "auto", label: "跟随应用" },
  { value: "light", label: "明亮" },
  { value: "dark", label: "暗色" },
];

/** 读取真实主题，不猜测用户设置。 */
export function currentAppTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/**
 * 驱动真实 `data-theme`；离开预览时恢复进入前的主题。
 *
 * 不引入预览专用 Token：明暗切换必须让业务组件走真实 CSS 变量。
 */
export function usePreviewTheme(initial: PreviewThemeMode = "auto") {
  const [mode, setMode] = useState<PreviewThemeMode>(initial);
  const [original] = useState(() => {
    if (typeof document === "undefined") return undefined;
    return document.documentElement.dataset.theme;
  });

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (mode === "auto") {
      if (original) document.documentElement.dataset.theme = original;
      else delete document.documentElement.dataset.theme;
      return;
    }
    document.documentElement.dataset.theme = mode;
  }, [mode, original]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    return () => {
      if (original) document.documentElement.dataset.theme = original;
      else delete document.documentElement.dataset.theme;
    };
  }, [original]);

  return { mode, setMode };
}
