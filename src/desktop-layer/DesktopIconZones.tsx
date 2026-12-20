//! 桌面层图标视图的分区网格：四分区、真实图标、选择态、拖拽落点高亮与待整理标题操作。
//! 只呈现分区与图标，不持有菜单 / 文件操作状态。

import type { DragEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { AppWindow, FileText, FolderKanban, Inbox, type LucideIcon } from "lucide-react";
import type { DesktopFileItem, DesktopFiles } from "../lib/bridge/desktopLayer";
import { useLocale } from "../hooks/useLocale";
import CabinFileIcon from "./cabin/CabinFileIcon";
import { CABIN_ZONES, type CabinZone } from "./cabin/cabinModel";
import { zoneItems, type DragState } from "./iconSurfaceModel";

const ZONE_ICONS: Record<CabinZone, LucideIcon> = {
  dev: FolderKanban,
  docs: FileText,
  apps: AppWindow,
  inbox: Inbox,
};

interface Props {
  files: DesktopFiles | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  selected: Set<string>;
  dragItem: DragState | null;
  dragOverZone: CabinZone | null;
  onRefresh: () => void;
  onTidy: () => void;
  onItemClick: (item: DesktopFileItem, event: ReactMouseEvent) => void;
  onItemContextMenu: (item: DesktopFileItem, event: ReactMouseEvent) => void;
  onItemDragStart: (item: DesktopFileItem, event: DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onPointerDown: (item: DesktopFileItem, event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (item: DesktopFileItem, event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerUp: () => void;
  onZoneDragOver: (zone: CabinZone, event: DragEvent<HTMLElement>) => void;
  onZoneDragLeave: (zone: CabinZone, event: DragEvent<HTMLElement>) => void;
  onZoneDrop: (zone: CabinZone, event: DragEvent<HTMLElement>) => void;
}

export default function DesktopIconZones(props: Props) {
  const { t } = useLocale();
  const { files, loading, error, busy, selected, dragItem, dragOverZone } = props;

  return (
    <>
      {error ? (
        <div className="dli-banner is-error" role="status">
          <span>{t("settings.desktopLayer.iconsLoadError")} · {error}</span>
          <button type="button" className="dli-banner-btn" onClick={props.onRefresh}>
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
            data-drop-target={dragItem && dragOverZone === zone.key ? true : undefined}
            data-testid={`desktop-layer-zone-${zone.key}`}
            onDragOver={(event) => props.onZoneDragOver(zone.key, event)}
            onDragLeave={(event) => props.onZoneDragLeave(zone.key, event)}
            onDrop={(event) => props.onZoneDrop(zone.key, event)}
          >
            <header className="dli-zone-head">
              <ZoneIcon size={12} aria-hidden="true" />
              <span>{t(zone.labelKey)}</span>
              <span className="dli-zone-count">{items.length}</span>
              {zone.key === "inbox" ? (
                <>
                  <button
                    type="button"
                    className="dli-zone-tidy"
                    data-testid="desktop-layer-tidy-btn"
                    disabled={items.length === 0 || busy}
                    title={
                      items.length > 0
                        ? t("settings.desktopLayer.iconsTidyHint")
                        : t("settings.desktopLayer.iconsTidyEmpty")
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onTidy();
                    }}
                  >
                    {items.length > 0
                      ? t("settings.desktopLayer.iconsTidyCount", { count: items.length })
                      : t("settings.desktopLayer.iconsTidyEmpty")}
                  </button>
                  <button
                    type="button"
                    className="dli-zone-refresh"
                    title={t("settings.desktopLayer.iconsRefresh")}
                    aria-label={t("settings.desktopLayer.iconsRefresh")}
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onRefresh();
                    }}
                  >
                    ↻
                  </button>
                </>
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
                    draggable
                    onClick={(event) => props.onItemClick(item, event)}
                    onContextMenu={(event) => props.onItemContextMenu(item, event)}
                    onDragStart={(event) => props.onItemDragStart(item, event)}
                    onDragEnd={props.onDragEnd}
                    onPointerDown={(event) => props.onPointerDown(item, event)}
                    onPointerMove={(event) => props.onPointerMove(item, event)}
                    onPointerUp={props.onPointerUp}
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
    </>
  );
}