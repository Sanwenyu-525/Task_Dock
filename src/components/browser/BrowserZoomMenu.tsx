//! 页面缩放菜单：放大 / 缩小 / 重置为 100%，按钮显示当前缩放百分比。
//!
//! 菜单覆盖内容区，而原生子 WebView 始终在 HTML 之上：打开期间注册
//! `overlayStack`（menu 层），由 `BrowserPanel` 感知后隐藏子 WebView。

import { useEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { registerOverlay } from "../../lib/overlayStack";
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, useBrowserStore } from "./browserStore";

export default function BrowserZoomMenu() {
  const { t } = useLocale();
  const tabs = useBrowserStore((s) => s.tabs);
  const activeId = useBrowserStore((s) => s.activeId);
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null;
  const zoom = activeTab?.zoom ?? 1;
  const percent = Math.round(zoom * 100);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const release = registerOverlay({
      kind: "menu",
      onEscape: () => setOpen(false),
      root: rootRef.current,
    });
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      release();
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open]);

  if (!activeTab) return null;

  const zoomTo = (factor: number) => {
    void useBrowserStore.getState().setZoom(factor);
  };

  return (
    <div className="browser-zoom" ref={rootRef}>
      <button
        type="button"
        className={`browser-icon-btn browser-zoom-trigger${open ? " is-active" : ""}`}
        aria-label={`${t("browser.zoom")} ${percent}%`}
        title={t("browser.zoom")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="browser-zoom-value">{percent}%</span>
      </button>
      {open && (
        <div className="browser-zoom-menu" role="menu" aria-label={t("browser.zoom")}>
          <button
            type="button"
            role="menuitem"
            className="browser-zoom-item"
            disabled={zoom >= ZOOM_MAX - 0.001}
            onClick={() => zoomTo(zoom + ZOOM_STEP)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>{t("browser.zoomIn")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="browser-zoom-item"
            disabled={zoom <= ZOOM_MIN + 0.001}
            onClick={() => zoomTo(zoom - ZOOM_STEP)}
          >
            <Minus size={14} aria-hidden="true" />
            <span>{t("browser.zoomOut")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="browser-zoom-item"
            disabled={Math.abs(zoom - 1) < 0.001}
            onClick={() => zoomTo(1)}
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>{t("browser.zoomReset")}</span>
          </button>
        </div>
      )}
    </div>
  );
}