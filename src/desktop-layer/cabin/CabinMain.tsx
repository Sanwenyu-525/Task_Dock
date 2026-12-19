//! 桌面舱中栏：当前分区的真实图标网格（按容器宽度自适应列数，单击打开）。

import { AppWindow, FileText, FolderKanban, Inbox, Layers, type LucideIcon } from "lucide-react";
import type { useLocale } from "../../hooks/useLocale";
import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import { CABIN_ZONES, type CabinZone } from "./cabinModel";
import CabinFileIcon from "./CabinFileIcon";

const ZONE_ICONS: Record<CabinZone, LucideIcon> = {
  dev: FolderKanban,
  docs: FileText,
  apps: AppWindow,
  inbox: Inbox,
};

interface Props {
  zone: CabinZone;
  items: DesktopFileItem[];
  loading: boolean;
  error: string | null;
  shelfTotal: number;
  t: ReturnType<typeof useLocale>["t"];
  onOpenItem: (item: DesktopFileItem) => void;
  onOpenShelf: () => void;
}

export default function CabinMain({
  zone,
  items,
  loading,
  error,
  shelfTotal,
  t,
  onOpenItem,
  onOpenShelf,
}: Props) {
  const meta = CABIN_ZONES.find((entry) => entry.key === zone) ?? CABIN_ZONES[0];
  const ZoneIcon = ZONE_ICONS[meta.key];
  return (
    <main className="dlc-main">
      <header className="dlc-main-head">
        <span className="dlc-main-icon" aria-hidden="true">
          <ZoneIcon size={20} />
        </span>
        <div className="dlc-main-title">
          <b>{t(meta.labelKey)}</b>
          <small>{t("desktopLayer.cabin.filesCount", { count: items.length })}</small>
        </div>
        <button
          type="button"
          className="dlc-tray-btn"
          data-testid="desktop-layer-cabin-main-shelf-btn"
          onClick={onOpenShelf}
        >
          <Layers size={14} aria-hidden="true" />
          <span>{t("desktopLayer.cabin.shelf")}</span>
          <span className="dlc-tray-count">{shelfTotal}</span>
        </button>
      </header>

      {error ? (
        <div className="dlc-empty is-error">{error}</div>
      ) : loading ? (
        <div className="dlc-empty">…</div>
      ) : items.length === 0 ? (
        <div className="dlc-empty">{t("desktopLayer.cabin.zoneEmpty")}</div>
      ) : (
        <div className="dlc-grid" data-testid="desktop-layer-cabin-grid">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="dlc-file"
              title={item.path}
              data-testid="desktop-layer-cabin-file"
              onClick={() => onOpenItem(item)}
            >
              <CabinFileIcon item={item} />
              <span className="dlc-file-name">{item.name}</span>
            </button>
          ))}
        </div>
      )}
    </main>
  );
}