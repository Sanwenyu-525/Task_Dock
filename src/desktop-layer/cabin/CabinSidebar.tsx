//! 桌面舱左栏：四个桌面文件分区（视图归类）+ 暂存托盘入口；支持拖拽文件到分区归类。

import { AppWindow, FileText, FolderKanban, Inbox, Settings2, Wand2, type LucideIcon } from "lucide-react";
import type { useLocale } from "../../hooks/useLocale";
import type { CabinZone } from "./cabinModel";
import type { DesktopBuiltinZone } from "../../lib/bridge/desktopLayer";
import { BUILTIN_PARTITIONS, partitionLabel, visiblePartitions, type PartitionEntry } from "../partitionCatalog";

const ZONE_ICONS: Record<DesktopBuiltinZone, LucideIcon> = {
  dev: FolderKanban,
  docs: FileText,
  apps: AppWindow,
  inbox: Inbox,
};

interface Props {
  counts: Record<CabinZone, number>;
  catalog?: readonly PartitionEntry[];
  canManage?: boolean;
  onManage?: () => void;
  activeZone: CabinZone | null;
  /** 当前桌面场景：按原型隐藏该场景不包含的分区。 */
  scene: string;
  shelfTotal: number;
  trayOpen: boolean;
  /** 一键整理进行中时禁用按钮。 */
  tidyBusy: boolean;
  /** 拖拽悬停的分区（指针手势命中），用于高亮落点。 */
  dragOverZone: CabinZone | null;
  /** 拖拽悬停在暂存托盘按钮上。 */
  dragOverShelf: boolean;
  t: ReturnType<typeof useLocale>["t"];
  onSelect: (zone: CabinZone) => void;
  onOpenShelf: () => void;
  onTidy: () => void;
}

export default function CabinSidebar({
  counts,
  catalog = BUILTIN_PARTITIONS,
  canManage,
  onManage,
  activeZone,
  scene,
  shelfTotal,
  trayOpen,
  dragOverZone,
  dragOverShelf,
  tidyBusy,
  t,
  onSelect,
  onOpenShelf,
  onTidy,
}: Props) {
  const zones = visiblePartitions(scene, catalog);
  return (
    <aside className="dlc-side" aria-label={t("desktopLayer.cabin.zones")}>
      <div className="dlc-side-title-row">
        <div className="dlc-side-title">{t("desktopLayer.cabin.zones")}</div>
        {canManage && scene !== "focus" ? (
          <button type="button" className="dlc-partition-manage" onClick={onManage} aria-label={t("desktopLayer.partition.manage")}>
            <Settings2 size={13} aria-hidden="true" />
            <span>{t("desktopLayer.partition.manage")}</span>
          </button>
        ) : null}
      </div>
      <div className="dlc-zone-list">
        {zones.length === 0 ? (
          <div className="dlc-side-empty" data-testid="desktop-layer-cabin-side-empty">
            <b>{t("desktopLayer.cabin.noZonesTitle")}</b>
            <small>{t("desktopLayer.cabin.noZonesHint")}</small>
          </div>
        ) : null}
        {zones.map((zone) => {
          const Icon = zone.kind === "builtin" ? ZONE_ICONS[zone.key] : FolderKanban;
          const active = zone.key === activeZone;
          const over = zone.key === dragOverZone;
          return (
            <button
              key={zone.key}
              type="button"
              className={`dlc-zone${active ? " on" : ""}${over ? " drag-over" : ""}`}
              data-testid={`desktop-layer-cabin-zone-${zone.key}`}
              data-drop-role="zone"
              data-zone={zone.key}
              aria-pressed={active}
              onClick={() => onSelect(zone.key)}
            >
              <span className="dlc-zone-icon" aria-hidden="true">
                <Icon size={16} />
              </span>
              <span className="dlc-zone-name">{partitionLabel(zone, t)}</span>
              <span className="dlc-zone-count">{counts[zone.key]}</span>
            </button>
          );
        })}
      </div>
      <div className="dlc-side-spacer" />
      <button
        type="button"
        className="dlc-side-tidy"
        data-testid="desktop-layer-cabin-tidy-btn"
        disabled={tidyBusy}
        title={t("desktopLayer.cabin.tidy")}
        onClick={onTidy}
      >
        <Wand2 size={14} aria-hidden="true" />
        <span>{t("desktopLayer.cabin.tidy")}</span>
        <small>
          {counts.inbox > 0
            ? t("desktopLayer.cabin.tidyInboxCount", { count: counts.inbox })
            : t("desktopLayer.cabin.tidyClean")}
        </small>
      </button>
      <p className="dlc-side-note">{t("desktopLayer.cabin.zonesHint")}</p>
      <button
        type="button"
        className={`dlc-shelf-btn${trayOpen ? " on" : ""}${dragOverShelf ? " drag-over" : ""}`}
        data-testid="desktop-layer-cabin-shelf-btn"
        data-drop-role="shelf"
        aria-expanded={trayOpen}
        onClick={onOpenShelf}
      >
        <Inbox size={15} aria-hidden="true" />
        <span>{t("desktopLayer.cabin.shelf")}</span>
        <span className="dlc-shelf-count">{shelfTotal}</span>
      </button>
    </aside>
  );
}
