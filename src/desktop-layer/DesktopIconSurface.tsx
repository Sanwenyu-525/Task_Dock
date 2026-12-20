//! 接管原生桌面图标后的桌面层图标视图：四分区（开发项目 / 文档资料 / 常用应用 / 待整理）、
//! 真实 Shell 图标、单选 / Ctrl 加选 / Shift 连选、双击打开、基础右键菜单、双击空白隐身。
//!
//! 位置来自现有只读桌面枚举；不移动磁盘文件。原生 Shell 右键扩展、拖拽排序、
//! 重命名 / 新建 / 剪切粘贴仍属 P2 后续补齐项（设置页如实说明）。

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { AppWindow, FileText, FolderKanban, Inbox, type LucideIcon } from "lucide-react";
import type { DesktopFileItem } from "../lib/bridge/desktopLayer";
import {
  desktopLayerSetHidden,
  type DesktopFiles,
} from "../lib/bridge/desktopLayer";
import {
  fsOpen,
  fsOpenWith,
  fsReveal,
  fsShowProperties,
} from "../lib/bridge/files";
import { shelfAddPaths } from "../lib/bridge/shelf";
import { reportError } from "../lib/errorReport";
import { useLocale } from "../hooks/useLocale";
import CabinFileIcon from "./cabin/CabinFileIcon";
import { CABIN_ZONES, type CabinZone } from "./cabin/cabinModel";

const ZONE_ICONS: Record<CabinZone, LucideIcon> = {
  dev: FolderKanban,
  docs: FileText,
  apps: AppWindow,
  inbox: Inbox,
};

const DOUBLE_CLICK_MS = 450;

interface Props {
  files: DesktopFiles | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

interface MenuState {
  x: number;
  y: number;
  item: DesktopFileItem;
  paths: string[];
}

function zoneItems(files: DesktopFiles | null, zone: CabinZone): DesktopFileItem[] {
  return (files?.items ?? []).filter((item) => item.zone === zone);
}

export default function DesktopIconSurface({ files, loading, error, onRefresh }: Props) {
  const { t } = useLocale();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [busy, setBusy] = useState(false);
  const lastItemClick = useRef<{ id: string; at: number } | null>(null);
  const lastBlankClick = useRef(0);

  const orderedItems = useMemo(() => {
    const output: DesktopFileItem[] = [];
    for (const zone of CABIN_ZONES) output.push(...zoneItems(files, zone.key));
    return output;
  }, [files]);

  useEffect(() => {
    // 桌面文件刷新后清掉已不存在的选中项，避免菜单指向过期路径。
    setSelected((previous) => {
      if (previous.size === 0) return previous;
      const alive = new Set((files?.items ?? []).map((item) => item.id));
      const next = new Set([...previous].filter((id) => alive.has(id)));
      return next.size === previous.size ? previous : next;
    });
    setMenu(null);
  }, [files]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".dli-menu")) return;
      setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const openItem = useCallback(async (item: DesktopFileItem) => {
    try {
      await fsOpen(item.path);
    } catch (cause) {
      reportError(cause, { operation: t("desktopLayer.cabin.openError") });
    }
  }, [t]);

  function selectItem(item: DesktopFileItem, event: ReactMouseEvent) {
    setSelected((previous) => {
      if (event.ctrlKey || event.metaKey) {
        const next = new Set(previous);
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        return next;
      }
      if (event.shiftKey && previous.size > 0) {
        const from = orderedItems.findIndex((candidate) => candidate.id === item.id);
        const anchorId = [...previous][previous.size - 1];
        const base = orderedItems.findIndex((candidate) => candidate.id === anchorId);
        const start = Math.min(base, from);
        const end = Math.max(base, from);
        const next = new Set(previous);
        for (let index = start; index >= 0 && index <= end; index += 1) {
          next.add(orderedItems[index].id);
        }
        return next;
      }
      return new Set([item.id]);
    });
  }

  function onItemClick(item: DesktopFileItem, event: ReactMouseEvent) {
    event.stopPropagation();
    setMenu(null);
    const now = Date.now();
    if (lastItemClick.current?.id === item.id && now - lastItemClick.current.at < DOUBLE_CLICK_MS) {
      lastItemClick.current = null;
      void openItem(item);
      return;
    }
    lastItemClick.current = { id: item.id, at: now };
    selectItem(item, event);
  }

  function onItemContextMenu(item: DesktopFileItem, event: ReactMouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const alreadySelected = selected.has(item.id);
    const nextSelected = alreadySelected ? selected : new Set([item.id]);
    if (!alreadySelected) setSelected(nextSelected);
    const paths = orderedItems
      .filter((candidate) => nextSelected.has(candidate.id))
      .map((candidate) => candidate.path);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      item,
      paths: paths.length > 0 ? paths : [item.path],
    });
  }

  function onSurfaceClick(event: ReactMouseEvent) {
    if ((event.target as HTMLElement).closest(".dli-item, .dli-menu")) return;
    setMenu(null);
    setSelected(new Set());
    const now = Date.now();
    if (now - lastBlankClick.current < DOUBLE_CLICK_MS) {
      lastBlankClick.current = 0;
      void desktopLayerSetHidden(true).catch((cause) => {
        reportError(cause, { operation: t("desktopLayer.hide") });
      });
      return;
    }
    lastBlankClick.current = now;
  }

  function onSurfaceContextMenu(event: ReactMouseEvent) {
    event.preventDefault();
    if ((event.target as HTMLElement).closest(".dli-menu")) return;
    setMenu(null);
  }

  async function runMenuAction(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setMenu(null);
    try {
      await action();
    } catch (cause) {
      reportError(cause, { operation: t("desktopLayer.cabin.openError") });
    } finally {
      setBusy(false);
    }
  }

  const menuLeft = menu ? Math.max(8, Math.min(menu.x, window.innerWidth - 220)) : 0;
  const menuTop = menu ? Math.max(8, Math.min(menu.y, window.innerHeight - 250)) : 0;

  return (
    <div
      className="dli-surface"
      data-testid="desktop-layer-icons"
      data-loading={loading ? true : undefined}
      onClick={onSurfaceClick}
      onContextMenu={onSurfaceContextMenu}
    >
      {error ? (
        <div className="dli-banner is-error" role="status">
          <span>{t("settings.desktopLayer.iconsLoadError")} · {error}</span>
          <button type="button" className="dli-banner-btn" onClick={onRefresh}>
            {t("settings.desktopLayer.iconsRefresh")}
          </button>
        </div>
      ) : null}
      {loading && !files ? (
        <div className="dli-banner" role="status">{t("settings.desktopLayer.iconsLoading")}</div>
      ) : null}

      {CABIN_ZONES.map((zone) => {
        const items = zoneItems(files, zone.key);
        const ZoneIcon = ZONE_ICONS[zone.key];
        return (
          <section
            key={zone.key}
            className="dli-zone"
            data-zone={zone.key}
            data-testid={`desktop-layer-zone-${zone.key}`}
          >
            <header className="dli-zone-head">
              <ZoneIcon size={12} aria-hidden="true" />
              <span>{t(zone.labelKey)}</span>
              <span className="dli-zone-count">{items.length}</span>
              {zone.key === "inbox" ? (
                <button
                  type="button"
                  className="dli-zone-refresh"
                  title={t("settings.desktopLayer.iconsRefresh")}
                  aria-label={t("settings.desktopLayer.iconsRefresh")}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRefresh();
                  }}
                >
                  ↻
                </button>
              ) : null}
            </header>
            {items.length === 0 ? (
              <div className="dli-zone-empty">{t("settings.desktopLayer.iconsEmptyZone")}</div>
            ) : (
              <div className="dli-grid">
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="dli-item"
                    data-testid="desktop-layer-desktop-item"
                    data-selected={selected.has(item.id) ? true : undefined}
                    title={`${item.name}\n${item.path}`}
                    onClick={(event) => onItemClick(item, event)}
                    onContextMenu={(event) => onItemContextMenu(item, event)}
                  >
                    <CabinFileIcon item={item} />
                    <span className="dli-item-name">{item.name}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        );
      })}

      {menu ? (
        <div
          className="dli-menu"
          role="menu"
          data-testid="desktop-layer-icon-menu"
          style={{ left: menuLeft, top: menuTop }}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => void runMenuAction(() => fsOpen(menu.item.path))}
          >
            {t("settings.desktopLayer.iconsOpen")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void runMenuAction(() => fsOpenWith(menu.item.path))}
          >
            {t("settings.desktopLayer.iconsOpenWith")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void runMenuAction(() => fsReveal(menu.item.path))}
          >
            {t("settings.desktopLayer.iconsReveal")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              void runMenuAction(() => shelfAddPaths(menu.paths, "reference", "drag"))
            }
          >
            {t("settings.desktopLayer.iconsShelf")}
          </button>
          <div className="dli-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            onClick={() => void runMenuAction(() => fsShowProperties(menu.item.path))}
          >
            {t("settings.desktopLayer.iconsProperties")}
          </button>
        </div>
      ) : null}
    </div>
  );
}