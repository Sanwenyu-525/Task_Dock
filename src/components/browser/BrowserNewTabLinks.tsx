//! 新标签页右上角 Google 快捷入口（v22）：Gmail、图片与「Google 应用」九宫格面板。
//! 与 Chrome 新标签页一致：仅在当前搜索引擎为 Google 时显示；点击在当前空白标签内打开。
//! 面板版式参照 Chrome 应用启动器：顶部「您的收藏」9 项 + 分隔线 + 其余 17 项；
//! 应用清单与图标见 `googleApps.ts`（图标按 id 自动收集自 `assets/google-apps/`）。

import { useEffect, useRef, useState } from "react";
import { Grip, Pencil } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { registerOverlay } from "../../lib/overlayStack";
import { useBrowserStore } from "./browserStore";
import {
  GOOGLE_FAVORITE_APPS,
  GOOGLE_GMAIL_URL,
  GOOGLE_IMAGES_URL,
  GOOGLE_MORE_APPS,
  GOOGLE_PRODUCTS_URL,
  type GoogleAppEntry,
} from "./googleApps";

export {
  GOOGLE_APPS,
  GOOGLE_FAVORITE_APPS,
  GOOGLE_GMAIL_URL,
  GOOGLE_IMAGES_URL,
  GOOGLE_MORE_APPS,
  GOOGLE_PRODUCTS_URL,
  type GoogleAppEntry,
} from "./googleApps";

export default function BrowserNewTabLinks() {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstItemRef = useRef<HTMLButtonElement>(null);

  // 面板覆盖内容区：注册 overlayStack（menu 层）处理 Esc 与外部点击，样式与工具栏菜单一致。
  useEffect(() => {
    if (!open) return;
    const release = registerOverlay({
      kind: "menu",
      onEscape: () => {
        setOpen(false);
        triggerRef.current?.focus();
      },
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

  // 打开面板后把焦点移入第一项，键盘可直接 Tab / Enter 选择应用。
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => firstItemRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const openUrl = (url: string) => {
    setOpen(false);
    void useBrowserStore
      .getState()
      .submitNavigation(url)
      .catch(() => undefined);
  };

  const renderApp = (app: GoogleAppEntry, firstRef?: typeof firstItemRef) => {
    const name = t(app.labelKey);
    return (
      <button
        key={app.id}
        ref={firstRef ? firstRef : undefined}
        type="button"
        role="menuitem"
        className="browser-newtab-app"
        title={app.url}
        onClick={() => openUrl(app.url)}
      >
        <span className="browser-newtab-app-icon" aria-hidden="true">
          {app.icon ? (
            <img
              className="browser-newtab-app-img"
              src={app.icon}
              alt=""
              width={28}
              height={28}
              draggable={false}
            />
          ) : (
            // 约定文件名缺图标时的兜底：不崩，显示首字头像
            <span className="browser-newtab-app-fallback">{name.trim().charAt(0)}</span>
          )}
        </span>
        <span className="browser-newtab-app-name">{name}</span>
      </button>
    );
  };

  return (
    <nav className="browser-newtab-links" aria-label={t("browser.newTabLinksAria")}>
      <button
        type="button"
        className="browser-newtab-link"
        onClick={() => openUrl(GOOGLE_GMAIL_URL)}
      >
        {t("browser.newTabGmail")}
      </button>
      <button
        type="button"
        className="browser-newtab-link"
        onClick={() => openUrl(GOOGLE_IMAGES_URL)}
      >
        {t("browser.newTabImages")}
      </button>
      <div className="browser-newtab-apps" ref={rootRef}>
        <button
          ref={triggerRef}
          type="button"
          className={`browser-newtab-apps-trigger${open ? " is-active" : ""}`}
          aria-label={t("browser.newTabAppsAria")}
          title={t("browser.newTabAppsAria")}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <Grip size={18} aria-hidden="true" />
        </button>
        {open && (
          <div
            className="browser-newtab-apps-panel"
            role="menu"
            aria-label={t("browser.newTabAppsAria")}
          >
            <div className="browser-newtab-apps-header">
              <span className="browser-newtab-apps-heading">
                {t("browser.newTabAppsFavorites")}
              </span>
              <button
                type="button"
                className="browser-newtab-apps-edit"
                aria-label={t("browser.newTabAppsEditAria")}
                title={t("browser.newTabAppsEditAria")}
                onClick={() => openUrl(GOOGLE_PRODUCTS_URL)}
              >
                <Pencil size={15} aria-hidden="true" />
              </button>
            </div>
            <div className="browser-newtab-apps-section">
              {GOOGLE_FAVORITE_APPS.map((app, index) =>
                renderApp(app, index === 0 ? firstItemRef : undefined),
              )}
            </div>
            <div className="browser-newtab-apps-divider" aria-hidden="true" />
            <div className="browser-newtab-apps-section">
              {GOOGLE_MORE_APPS.map((app) => renderApp(app))}
            </div>
          </div>
        )}
      </div>
    </nav>
  );
}