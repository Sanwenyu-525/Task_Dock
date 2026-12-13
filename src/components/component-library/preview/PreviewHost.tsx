//! 预览宿主：容器尺寸、独立主题作用域与 Portal 跟随。
//!
//! 不修改 `document.documentElement.dataset.theme`。主题通过预览容器自己的
//! `data-theme` 与真实主题规则的作用域副本生效；同一页面可以并存明暗实例。

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { OverlayPortalContext } from "../../ui/overlay";
import PreviewGridMotion from "./PreviewGridMotion";
import {
  appThemeAttributes,
  installPreviewThemeScope,
  SCOPE_CLASS,
  useAppTheme,
} from "./themeScope";

export type PreviewSize =
  | "auto"
  | "narrow"
  | "standard"
  | "wide"
  | "viewport-narrow"
  | "viewport-standard"
  | "viewport-wide";

export const PREVIEW_SIZE_OPTIONS: Array<{
  value: PreviewSize;
  labelKey: string;
  width?: number;
  height?: number;
  fit: "container" | "viewport";
}> = [
  { value: "auto", labelKey: "cl.preview.size.auto", fit: "container" },
  { value: "narrow", labelKey: "cl.preview.size.narrow", width: 360, fit: "container" },
  { value: "standard", labelKey: "cl.preview.size.standard", width: 560, fit: "container" },
  { value: "wide", labelKey: "cl.preview.size.wide", width: 760, fit: "container" },
  { value: "viewport-narrow", labelKey: "cl.preview.size.viewportNarrow", width: 360, height: 640, fit: "viewport" },
  { value: "viewport-standard", labelKey: "cl.preview.size.viewportStandard", width: 560, height: 720, fit: "viewport" },
  { value: "viewport-wide", labelKey: "cl.preview.size.viewportWide", width: 760, height: 820, fit: "viewport" },
];

function previewSpec(size: PreviewSize) {
  return PREVIEW_SIZE_OPTIONS.find((option) => option.value === size) ?? PREVIEW_SIZE_OPTIONS[0];
}

/** 容器预览只约束宽度；不会伪造媒体查询。 */
export function previewSizeStyle(size: PreviewSize): CSSProperties {
  const spec = previewSpec(size);
  if (spec.fit !== "container" || !spec.width) return {};
  return { maxWidth: `${spec.width}px`, width: "100%" };
}

function copyPreviewStyles(doc: Document) {
  installPreviewThemeScope();
  for (const node of Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))) {
    doc.head.appendChild(node.cloneNode(true));
  }
  const base = doc.createElement("style");
  base.textContent = "html,body{height:100%;margin:0;box-sizing:border-box;}body{background:transparent;overflow:auto;}";
  doc.head.appendChild(base);
}

function ViewportShell({
  width,
  height,
  theme,
  attributes,
  children,
  className,
}: {
  width: number;
  height: number;
  theme: PreviewThemeMode;
  attributes: Record<string, string>;
  children: ReactNode;
  className?: string;
}) {
  const [doc, setDoc] = useState<Document | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const preparedRef = useRef(false);

  const prepare = (frame: Document | null | undefined) => {
    if (!frame?.body || preparedRef.current) return;
    preparedRef.current = true;
    copyPreviewStyles(frame);
    setDoc(frame);
  };

  useEffect(() => {
    prepare(frameRef.current?.contentDocument);
  }, []);

  useEffect(() => {
    if (!doc) return;
    const effective = theme === "auto" ? document.documentElement.dataset.theme : theme;
    doc.documentElement.dataset.theme = effective === "dark" ? "dark" : "light";
    for (const [key, value] of Object.entries(attributes)) {
      doc.documentElement.setAttribute(key, value);
    }
  }, [doc, theme, attributes]);

  return (
    <iframe
      ref={frameRef}
      className={`cl-preview-viewport ${className ?? ""}`.trim()}
      title="独立视口预览"
      src="about:blank"
      width={width}
      height={height}
      style={{ width, height }}
      onLoad={(event) => {
        prepare(event.currentTarget.contentDocument);
      }}
    >
      {doc
        ? createPortal(
            <div className="cl-preview-viewport-body">
              {children}
            </div>,
            doc.body,
          )
        : null}
    </iframe>
  );
}

function ScopedHost({
  size,
  theme,
  className,
  children,
  fit,
  fillCanvas = false,
}: {
  size: PreviewSize;
  theme: PreviewThemeMode;
  className?: string;
  children: ReactNode;
  fit: "container" | "viewport";
  fillCanvas?: boolean;
}) {
  const appTheme = useAppTheme();
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const effectiveTheme = theme === "auto" ? appTheme : theme;

  useEffect(() => {
    installPreviewThemeScope();
  }, []);

  return (
    <div
      className={`cl-preview-host ${SCOPE_CLASS} ${fillCanvas ? "cl-preview-host--fill" : ""} ${className ?? ""}`.trim()}
      data-preview-size={size}
      data-preview-fit={fit}
      data-theme={effectiveTheme}
      data-preview-theme={theme}
      {...appThemeAttributes()}
      style={fit === "container" && !fillCanvas ? previewSizeStyle(size) : undefined}
    >
      {fillCanvas ? <PreviewGridMotion key={effectiveTheme} /> : null}
      <div ref={setPortalHost} className="cl-preview-portal-host" />
      <OverlayPortalContext.Provider value={portalHost}>
        {fillCanvas ? <div className="cl-preview-scroll">{children}</div> : children}
      </OverlayPortalContext.Provider>
    </div>
  );
}

export function PreviewHost({
  size,
  theme,
  children,
  className,
  fillCanvas = false,
}: {
  size: PreviewSize;
  theme: PreviewThemeMode;
  children: ReactNode;
  className?: string;
  fillCanvas?: boolean;
}) {
  const spec = previewSpec(size);
  if (spec.fit === "viewport" && spec.width && spec.height) {
    const viewport = (
      <ViewportShell
        width={spec.width}
        height={spec.height}
        theme={theme}
        attributes={appThemeAttributes()}
        className={className}
      >
        <ScopedHost size={size} theme={theme} fit="viewport" className={className}>{children}</ScopedHost>
      </ViewportShell>
    );
    return fillCanvas ? <div className="cl-preview-viewport-scroll">{viewport}</div> : viewport;
  }
  return (
    <ScopedHost size={size} theme={theme} className={className} fit="container" fillCanvas={fillCanvas}>
      {children}
    </ScopedHost>
  );
}

export type PreviewThemeMode = "auto" | "light" | "dark";

export const PREVIEW_THEME_OPTIONS: Array<{ value: PreviewThemeMode; labelKey: string }> = [
  { value: "auto", labelKey: "cl.preview.theme.auto" },
  { value: "light", labelKey: "cl.preview.theme.light" },
  { value: "dark", labelKey: "cl.preview.theme.dark" },
];

/** 读取真实主题，不猜测用户设置；仅用于「跟随应用」初始值。 */
export function currentAppTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/**
 * 只维护预览模式，不写全局主题。
 *
 * `auto` 时由 PreviewHost 订阅应用主题；`light` / `dark` 只作用于当前实例。
 */
export function usePreviewTheme(initial: PreviewThemeMode = "auto") {
  const [mode, setMode] = useState<PreviewThemeMode>(initial);
  return { mode, setMode };
}
