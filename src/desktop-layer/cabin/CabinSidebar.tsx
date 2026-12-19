//! 桌面舱左栏：四个桌面文件分区（只读视图）+ 暂存托盘入口。

import { AppWindow, FileText, FolderKanban, Inbox, type LucideIcon } from "lucide-react";
import type { useLocale } from "../../hooks/useLocale";
import { CABIN_ZONES, type CabinZone } from "./cabinModel";

const ZONE_ICONS: Record<CabinZone, LucideIcon> = {
  dev: FolderKanban,
  docs: FileText,
  apps: AppWindow,
  inbox: Inbox,
};

interface Props {
  counts: Record<CabinZone, number>;
  activeZone: CabinZone;
  shelfTotal: number;
  trayOpen: boolean;
  t: ReturnType<typeof useLocale>["t"];
  onSelect: (zone: CabinZone) => void;
  onOpenShelf: () => void;
}

export default function CabinSidebar({
  counts,
  activeZone,
  shelfTotal,
  trayOpen,
  t,
  onSelect,
  onOpenShelf,
}: Props) {
  return (
    <aside className="dlc-side" aria-label={t("desktopLayer.cabin.zones")}>
      <div className="dlc-side-title">{t("desktopLayer.cabin.zones")}</div>
      <div className="dlc-zone-list">
        {CABIN_ZONES.map((zone) => {
          const Icon = ZONE_ICONS[zone.key];
          const active = zone.key === activeZone;
          return (
            <button
              key={zone.key}
              type="button"
              className={`dlc-zone${active ? " on" : ""}`}
              data-testid={`desktop-layer-cabin-zone-${zone.key}`}
              aria-pressed={active}
              onClick={() => onSelect(zone.key)}
            >
              <span className="dlc-zone-icon" aria-hidden="true">
                <Icon size={16} />
              </span>
              <span className="dlc-zone-name">{t(zone.labelKey)}</span>
              <span className="dlc-zone-count">{counts[zone.key]}</span>
            </button>
          );
        })}
      </div>
      <div className="dlc-side-spacer" />
      <p className="dlc-side-note">{t("desktopLayer.cabin.zonesHint")}</p>
      <button
        type="button"
        className={`dlc-shelf-btn${trayOpen ? " on" : ""}`}
        data-testid="desktop-layer-cabin-shelf-btn"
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