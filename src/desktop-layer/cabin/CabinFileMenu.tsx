//! 桌面舱自绘玻璃菜单：文件右键菜单（打开 / 暂存 / 分区归类 / 重命名 / 删除）
//! 与「新建」下拉菜单。只负责呈现与转发点击，不持有业务流程状态。

import { useEffect, useRef } from "react";
import {
  AppWindow,
  FileText,
  FolderKanban,
  FolderOpen,
  Inbox,
  Layers,
  Pencil,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import type { useLocale } from "../../hooks/useLocale";
import type { CabinZone } from "./cabinModel";
import type { DesktopBuiltinZone } from "../../lib/bridge/desktopLayer";
import { BUILTIN_PARTITIONS, partitionLabel, type PartitionEntry } from "../partitionCatalog";
import {
  type NewMenuItem,
} from "../iconSurfaceModel";
import type { ContextMenuState, NewMenuState } from "./useCabinFileOps";

const ZONE_ICONS: Record<DesktopBuiltinZone, LucideIcon> = {
  dev: FolderKanban,
  docs: FileText,
  apps: AppWindow,
  inbox: Layers,
};

type T = ReturnType<typeof useLocale>["t"];

const MENU_WIDTH = 216;
const MENU_MAX_HEIGHT = 420;

function clampPosition(x: number, y: number): { left: number; top: number } {
  return {
    left: Math.max(8, Math.min(x, window.innerWidth - MENU_WIDTH - 8)),
    top: Math.max(8, Math.min(y, window.innerHeight - MENU_MAX_HEIGHT - 8)),
  };
}

interface FileMenuProps {
  menu: ContextMenuState;
  catalog?: readonly PartitionEntry[];
  busy: boolean;
  t: T;
  onOpen: () => void;
  onShelf: () => void;
  onMoveZone: (zone: CabinZone) => void;
  onRename: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export function CabinFileMenu({
  menu,
  catalog = BUILTIN_PARTITIONS,
  busy,
  t,
  onOpen,
  onShelf,
  onMoveZone,
  onRename,
  onDelete,
  onClose,
}: FileMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".dlc-ctx-menu")) return;
      onClose();
    };
    window.addEventListener("pointerdown", close, true);
    return () => {
      window.removeEventListener("pointerdown", close, true);
    };
  }, [onClose]);

  const position = clampPosition(menu.x, menu.y);
  const single = menu.single;
  const count = menu.paths.length;
  const currentZone = catalog.find(entry => entry.key === single?.zone);
  const availableZones = catalog.filter((zone) => zone.key !== single?.zone);

  return (
    <div
      ref={ref}
      className="dlc-ctx-menu"
      role="menu"
      data-testid="desktop-layer-cabin-file-menu"
      style={{ left: position.left, top: position.top }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="dlc-ctx-head">
        <b>{single ? single.name : `${menu.paths[0] ?? ""} 等 ${count} 项`}</b>
        <small>
          {currentZone ? partitionLabel(currentZone, t) : t("desktopLayer.cabin.zones")} · {count} 项
        </small>
      </div>

      {single ? (
        <button type="button" role="menuitem" className="dlc-ctx-btn" disabled={busy} onClick={onOpen}>
          <FolderOpen size={14} aria-hidden="true" />
          <span>{t("desktopLayer.cabin.opOpen")}</span>
        </button>
      ) : null}
      <button type="button" role="menuitem" className="dlc-ctx-btn" disabled={busy} onClick={onShelf}>
        <Inbox size={14} aria-hidden="true" />
        <span>{t("desktopLayer.cabin.opShelf")}</span>
      </button>

      {availableZones.length > 0 ? (
        <div className="dlc-ctx-group">
          <div className="dlc-ctx-label">{t("desktopLayer.cabin.opMoveZone")}</div>
          <div className="dlc-ctx-zones">
            {availableZones.map((zone) => {
              const Icon = zone.kind === "builtin" ? ZONE_ICONS[zone.key] : FolderKanban;
              return (
                <button
                  key={zone.key}
                  type="button"
                  role="menuitem"
                  className="dlc-ctx-zone"
                  disabled={busy}
                  data-zone={zone.key}
                  onClick={() => onMoveZone(zone.key)}
                >
                  <Icon size={13} aria-hidden="true" />
                  <span>{partitionLabel(zone, t)}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="dlc-ctx-sep" role="separator" />

      {single ? (
        <button type="button" role="menuitem" className="dlc-ctx-btn" disabled={busy} onClick={onRename}>
          <Pencil size={14} aria-hidden="true" />
          <span>{t("desktopLayer.cabin.opRename")}</span>
        </button>
      ) : null}
      <button
        type="button"
        role="menuitem"
        className="dlc-ctx-btn is-danger"
        disabled={busy}
        data-testid="desktop-layer-cabin-delete"
        onClick={onDelete}
      >
        <Trash2 size={14} aria-hidden="true" />
        <span>{t("desktopLayer.cabin.opDelete", { count })}</span>
      </button>
    </div>
  );
}

interface NewMenuProps {
  state: NewMenuState;
  t: T;
  onPick: (entry: NewMenuItem) => void;
  onClose: () => void;
}

export function CabinNewMenu({ state, t, onPick, onClose }: NewMenuProps) {
  useEffect(() => {
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".dlc-new-menu")) return;
      onClose();
    };
    window.addEventListener("pointerdown", close, true);
    return () => {
      window.removeEventListener("pointerdown", close, true);
    };
  }, [onClose]);

  return (
    <div className="dlc-new-menu" role="menu" data-testid="desktop-layer-cabin-new-menu">
      {state.loading ? (
        <div className="dlc-new-note">{t("desktopLayer.cabin.opNewLoading")}</div>
      ) : state.error ? (
        <div className="dlc-new-note" title={state.error}>
          {t("desktopLayer.cabin.opNewUnavailable")}
        </div>
      ) : state.items.length === 0 ? (
        <div className="dlc-new-note">{t("desktopLayer.cabin.opNewEmpty")}</div>
      ) : (
        state.items.map((entry, index) => (
          <button
            key={`new-${index}-${entry.id ?? "sep"}`}
            type="button"
            role={entry.id == null ? "separator" : "menuitem"}
            className={entry.id == null ? "dlc-new-sep" : "dlc-new-btn"}
            disabled={entry.id == null ? undefined : entry.disabled}
            onClick={() => onPick(entry)}
          >
            {entry.id == null ? "" : entry.label}
          </button>
        ))
      )}
    </div>
  );
}
