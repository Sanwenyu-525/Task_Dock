//! 桌面舱暂存托盘浮层：列出暂存架最近条目，点击用现有 shelf_open_item 打开。

import { Inbox, Trash2, X } from "lucide-react";
import type { useLocale } from "../../hooks/useLocale";
import type { ShelfPage } from "../../lib/contracts/models";

interface Props {
  shelf: ShelfPage | null;
  locale: string;
  t: ReturnType<typeof useLocale>["t"];
  onClose: () => void;
  onOpenItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onOpenFull: () => void;
}

function timeLabel(iso: string | undefined, locale: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
  } catch {
    return "";
  }
}

export default function CabinTray({ shelf, locale, t, onClose, onOpenItem, onRemoveItem, onOpenFull }: Props) {
  const items = shelf?.items ?? [];
  const total = shelf?.total ?? items.length;
  return (
    <div className="dlc-tray-layer" data-testid="desktop-layer-cabin-tray">
      <div className="dlc-tray-panel" role="dialog" aria-label={t("desktopLayer.cabin.shelf")}>
        <header className="dlc-tray-head">
          <span className="dlc-tray-title">
            <Inbox size={16} aria-hidden="true" />
            <b>{t("desktopLayer.cabin.shelf")}</b>
          </span>
          <span className="dlc-tray-total">{t("desktopLayer.cabin.trayCount", { count: total })}</span>
          <button type="button" className="dlc-icon-btn" aria-label={t("desktopLayer.cabin.trayClose")} onClick={onClose}>
            <X size={14} aria-hidden="true" />
          </button>
        </header>
        {items.length === 0 ? (
          <p className="dlc-card-empty">{t("desktopLayer.cabin.shelfEmpty")}</p>
        ) : (
          <div className="dlc-tray-list">
            {items.map((item) => {
              const created = (item as { created_at?: string }).created_at;
              return (
                <div key={item.id} className="dlc-tray-row-wrap">
                  <button
                    type="button"
                    className="dlc-tray-row"
                    data-testid="desktop-layer-cabin-tray-item"
                    title={item.display_name}
                    onClick={() => onOpenItem(item.id)}
                  >
                    <span className="dlc-tray-item-icon" aria-hidden="true">
                      {item.kind === "image" ? "▧" : item.kind === "folder" ? "▱" : item.kind === "link" ? "↗" : "▤"}
                    </span>
                    <span className="dlc-tray-item-text">
                      <b>{item.display_name}</b>
                      <small>{timeLabel(created, locale)}</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="dlc-tray-remove"
                    data-testid="desktop-layer-cabin-tray-remove"
                    aria-label={t("desktopLayer.cabin.trayRemove")}
                    title={t("desktopLayer.cabin.trayRemove")}
                    onClick={() => onRemoveItem(item.id)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <footer className="dlc-tray-foot">
          <button type="button" className="dlc-link-btn" onClick={onOpenFull}>
            {t("desktopLayer.cabin.shelfOpenInFull")}
          </button>
        </footer>
      </div>
    </div>
  );
}