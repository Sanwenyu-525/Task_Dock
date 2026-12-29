//! 桌面层图标视图的分区网格：四分区、真实图标、选择态、拖拽落点指示、暂存架落点与待整理标题操作。
//! 只呈现分区与图标，不持有菜单 / 文件操作 / 拖拽手势状态。

import { useId } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { AppWindow, ChevronDown, FileText, FolderKanban, Inbox, Layers, type LucideIcon } from "lucide-react";
import type { DesktopFileItem, DesktopFiles, DesktopPartitionId, DesktopViewPrefs } from "../lib/bridge/desktopLayer";
import { useLocale } from "../hooks/useLocale";
import CabinFileIcon from "./cabin/CabinFileIcon";
import { desktopFileDisplayName } from "./desktopFileDisplayName";
import { partitionCatalog, partitionLabel, type PartitionEntry } from "./partitionCatalog";
import type { DesktopBuiltinZone } from "../lib/bridge/desktopLayer";
import { overrideKey, zoneItems, type DragState } from "./iconSurfaceModel";

const ZONE_ICONS: Record<DesktopBuiltinZone, LucideIcon> = {
  dev: FolderKanban,
  docs: FileText,
  apps: AppWindow,
  inbox: Inbox,
};

interface Props {
  /** 当前场景可见分区（默认全部分区）。 */
  zones?: readonly PartitionEntry[];
  collapsedZones?: ReadonlySet<DesktopPartitionId>;
  onTogglePartition?: (zone: DesktopPartitionId) => void;
  scene?: string;
  files: DesktopFiles | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  selected: Set<string>;
  drag: DragState | null;
  viewPrefs: DesktopViewPrefs;
  /** 规范化小写路径 → Shell 叠标 PNG data URL。 */
  overlays: Record<string, string>;
  onRefresh: () => void;
  onTidy: () => void;
  onItemClick: (item: DesktopFileItem, event: ReactMouseEvent) => void;
  onItemContextMenu: (item: DesktopFileItem, event: ReactMouseEvent) => void;
  onItemPointerDown: (item: DesktopFileItem, event: ReactPointerEvent<HTMLButtonElement>) => void;
}

function itemDropFlags(item: DesktopFileItem, drag: DragState | null) {
  const target = drag?.target ?? null;
  const reorder = target?.kind === "reorder" && target.targetId === item.id ? target.placement : null;
  const folder = target?.kind === "folder" && target.targetId === item.id;
  return {
    "data-drop-role": "item",
    "data-item-id": item.id,
    "data-drop-folder": item.is_dir ? "true" : undefined,
    "data-drop-before": reorder === "before" ? true : undefined,
    "data-drop-after": reorder === "after" ? true : undefined,
    "data-drop-target": folder ? true : undefined,
    "data-dragging": drag?.paths.some((path) => overrideKey(path) === overrideKey(item.path))
      ? true
      : undefined,
  };
}

export default function DesktopIconZones(props: Props) {
  const { t } = useLocale();
  const disclosureId = useId();
  const { files, loading, error, busy, selected, drag, viewPrefs, overlays } = props;
  const zones = props.zones ?? partitionCatalog(files).entries;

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

      {zones.map((zone) => {
        const items = zoneItems(files, zone.key);
        const collapsed = props.collapsedZones?.has(zone.key) ?? false;
        const contentId = disclosureId + "-" + (props.scene ?? "daily") + "-" + zone.key;
        const ZoneIcon = zone.kind === "builtin" ? ZONE_ICONS[zone.key] : FolderKanban;
        const zoneTarget = drag?.target?.kind === "zone" && drag.target.zone === zone.key;
        return (
          <section
            key={zone.key}
            className="dli-zone"
            data-zone={zone.key}
            data-collapsed={collapsed ? "true" : undefined}
            data-drop-role="zone"
            data-drop-target={zoneTarget ? true : undefined}
            data-testid={`desktop-layer-zone-${zone.key}`}
          >
            <header className="dli-zone-head">
              <button type="button" className="dli-zone-disclosure" aria-expanded={!collapsed}
                aria-controls={contentId} aria-label={partitionLabel(zone, t)}
                onPointerDown={event => event.stopPropagation()}
                onKeyDown={event => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
                onClick={event => { event.stopPropagation(); props.onTogglePartition?.(zone.key); }}>
                <ChevronDown size={12} aria-hidden="true" className={collapsed ? "is-collapsed" : ""} />
                <ZoneIcon size={12} aria-hidden="true" />
                <span>{partitionLabel(zone, t)}</span>
              </button>
              {/* 待整理头部的「整理 N 项」已承载数量信息，去掉重复的计数胶囊。 */}
              {zone.key !== "inbox" || collapsed ? <span className="dli-zone-count">{items.length}</span> : null}
              {zone.key === "inbox" && !collapsed ? (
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
            <div id={contentId} className="dli-zone-content" hidden={collapsed}>
            {!collapsed && (items.length === 0 ? (
              <div className="dli-zone-empty">{t("settings.desktopLayer.iconsEmptyZone")}</div>
            ) : (
              <div className="dli-grid" data-snap-grid={viewPrefs.snap_to_grid ? "true" : "false"}>
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="dli-item"
                    data-testid="desktop-layer-desktop-item"
                    data-selected={selected.has(item.id) ? true : undefined}
                    title={`${desktopFileDisplayName(item)}\n${item.path}`}
                    {...itemDropFlags(item, drag)}
                    onClick={(event) => props.onItemClick(item, event)}
                    onContextMenu={(event) => props.onItemContextMenu(item, event)}
                    onPointerDown={(event) => props.onItemPointerDown(item, event)}
                  >
                    <CabinFileIcon item={item} overlay={overlays[overrideKey(item.path)]} />
                    <span className="dli-item-name">{desktopFileDisplayName(item)}</span>
                  </button>
                ))}
              </div>
            ))}
            </div>
          </section>
        );
      })}

      {drag ? (
        <div
          className="dli-shelf-drop"
          data-testid="desktop-layer-shelf-drop"
          data-drop-role="shelf"
          data-active={drag.target?.kind === "shelf" ? true : undefined}
        >
          <Layers size={14} aria-hidden="true" />
          <span>{t("settings.desktopLayer.iconsShelfDrop")}</span>
        </div>
      ) : null}
    </>
  );
}