//! 桌面舱中栏：当前分区的真实图标网格（自适应列数、多选 / 右键 / 拖拽排序 / 行内重命名）。

import { useEffect, useState } from "react";
import { AppWindow, FileText, FolderKanban, Inbox, Layers, Plus, Trash2, type LucideIcon } from "lucide-react";
import type { useLocale } from "../../hooks/useLocale";
import type { DesktopFileItem, DesktopBuiltinZone } from "../../lib/bridge/desktopLayer";
import type { CabinZone } from "./cabinModel";
import { BUILTIN_PARTITIONS, partitionLabel, type PartitionEntry } from "../partitionCatalog";
import CabinFileIcon from "./CabinFileIcon";
import { desktopFileDisplayName } from "../desktopFileDisplayName";
import { CabinFileMenu, CabinNewMenu } from "./CabinFileMenu";
import { useCabinFileOps } from "./useCabinFileOps";

const ZONE_ICONS: Record<DesktopBuiltinZone, LucideIcon> = {
  dev: FolderKanban,
  docs: FileText,
  apps: AppWindow,
  inbox: Inbox,
};

type T = ReturnType<typeof useLocale>["t"];
type CabinFileOps = ReturnType<typeof useCabinFileOps>;

interface Props {
  zone: CabinZone | null;
  catalog?: readonly PartitionEntry[];
  items: DesktopFileItem[];
  loading: boolean;
  error: string | null;
  shelfTotal: number;
  noDesktop: boolean;
  t: T;
  ops: CabinFileOps;
  onOpenShelf: () => void;
}

export default function CabinMain({
  zone,
  catalog = BUILTIN_PARTITIONS,
  items,
  loading,
  error,
  shelfTotal,
  noDesktop,
  t,
  ops,
  onOpenShelf,
}: Props) {
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);
  const meta = zone ? catalog.find((entry) => entry.key === zone) : null;
  const ZoneIcon = meta?.kind === "builtin" ? ZONE_ICONS[meta.key] : meta ? FolderKanban : Layers;
  const dragTarget = ops.drag?.target ?? null;
  const draggingId = ops.drag?.item.id ?? null;

  // 选区清空（取消 / 操作完成 / 切分区）时收起批量移区列表，避免下次选中残留展开态。
  useEffect(() => {
    if (ops.selected.size === 0) setBatchMoveOpen(false);
  }, [ops.selected.size, zone]);

  function dropClass(item: DesktopFileItem): string {
    if (dragTarget?.kind === "folder") {
      return dragTarget.target.id === item.id ? " drop-target" : "";
    }
    if (dragTarget?.kind !== "reorder") return "";
    if (dragTarget.target.id !== item.id) return "";
    return dragTarget.placement === "before" ? " drop-before" : " drop-after";
  }

  return (
    <main className="dlc-main">
      <header className="dlc-main-head">
        <span className="dlc-main-icon" aria-hidden="true">
          <ZoneIcon size={20} />
        </span>
        <div className="dlc-main-title">
          <b>{meta ? partitionLabel(meta, t) : t("desktopLayer.cabin.noZonesTitle")}</b>
          <small>
            {meta
              ? t("desktopLayer.cabin.filesCount", { count: items.length })
              : t("desktopLayer.cabin.noZonesHint")}
          </small>
        </div>
        <div className="dlc-main-actions">
          <div className="dlc-new-wrap">
            <button
              type="button"
              className="dlc-new-btn"
              data-testid="desktop-layer-cabin-new-btn"
              disabled={noDesktop || ops.busy || !zone}
              title={noDesktop ? t("desktopLayer.cabin.opNewNoDesktop") : t("desktopLayer.cabin.opNew")}
              onClick={() => void ops.openNewMenu()}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{t("desktopLayer.cabin.opNew")}</span>
            </button>
            {ops.newMenu ? (
              <CabinNewMenu
                state={ops.newMenu}
                t={t}
                onPick={ops.pickNewItem}
                onClose={ops.closeNewMenu}
              />
            ) : null}
          </div>
          <button
            type="button"
            className={`dlc-tray-btn${ops.drag?.overShelf ? " drag-over" : ""}`}
            data-testid="desktop-layer-cabin-main-shelf-btn"
            data-drop-role="shelf"
            onClick={onOpenShelf}
          >
            <Layers size={14} aria-hidden="true" />
            <span>{t("desktopLayer.cabin.shelf")}</span>
            <span className="dlc-tray-count">{shelfTotal}</span>
          </button>
        </div>
      </header>

      {error ? (
        <div className="dlc-empty is-error">{error}</div>
      ) : loading ? (
        <div className="dlc-empty">…</div>
      ) : !zone ? (
        <div className="dlc-empty" data-testid="desktop-layer-cabin-scene-empty">
          {t("desktopLayer.cabin.noZonesHint")}
        </div>
      ) : items.length === 0 ? (
        <div className="dlc-empty">{t("desktopLayer.cabin.zoneEmpty")}</div>
      ) : (
        <div
          className="dlc-grid"
          data-testid="desktop-layer-cabin-grid"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) ops.onBlankArea();
          }}
        >
          {items.map((item) => {
            const selected = ops.selected.has(item.id);
            const renaming = ops.rename?.item.id === item.id ? ops.rename : null;
            return (
              <div key={item.id} className="dlc-file-wrap">
                <button
                  type="button"
                  className={
                    "dlc-file" +
                    (selected ? " is-selected" : "") +
                    (draggingId === item.id ? " is-dragging" : "") +
                    dropClass(item)
                  }
                  title={item.path}
                  data-item-id={item.id}
                  data-drop-role="item"
                  data-testid="desktop-layer-cabin-file"
                  onPointerDown={(event) => ops.onItemPointerDown(item, event)}
                  onClick={(event) => {
                    if (ops.shouldSuppressClick(item.id)) return;
                    ops.onItemClick(item, {
                      ctrlKey: event.ctrlKey,
                      metaKey: event.metaKey,
                      shiftKey: event.shiftKey,
                    });
                  }}
                  onDoubleClick={() => ops.openItem(item)}
                  onContextMenu={(event) => ops.openContextMenu(event, item)}
                >
                  <CabinFileIcon item={item} />
                  {renaming ? (
                    <input
                      className="dlc-rename-input"
                      data-testid="desktop-layer-cabin-rename-input"
                      value={renaming.draft}
                      maxLength={64}
                      aria-label={t("desktopLayer.cabin.opRename")}
                      autoFocus
                      onFocus={(event) => {
                        event.target.setSelectionRange(renaming.selectStart, renaming.selectEnd);
                      }}
                      onChange={(event) => ops.setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void ops.commitRename();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          ops.cancelRename();
                        }
                      }}
                      onBlur={() => void ops.commitRename()}
                    />
                  ) : (
                    <span className="dlc-file-name">{desktopFileDisplayName(item)}</span>
                  )}
                </button>
                {!renaming && zone ? (
                  <button
                    type="button"
                    className="dlc-file-stage"
                    data-testid="desktop-layer-cabin-file-stage"
                    aria-label={t("desktopLayer.cabin.opShelf")}
                    title={t("desktopLayer.cabin.opShelf")}
                    disabled={ops.busy}
                    onPointerDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      void ops.addToShelf([item.path]);
                    }}
                  >
                    <Plus size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {ops.selected.size > 0 && zone ? (
        <div
          className="dlc-batch"
          data-testid="desktop-layer-cabin-batch"
          role="toolbar"
          aria-label={t("desktopLayer.cabin.batchSelected", { count: ops.selected.size })}
        >
          <span className="dlc-batch-count">
            {t("desktopLayer.cabin.batchSelected", { count: ops.selected.size })}
          </span>
          <button
            type="button"
            className="dlc-batch-btn"
            data-testid="desktop-layer-cabin-batch-stage"
            disabled={ops.busy}
            onClick={() => void ops.addToShelf(ops.selectedItemPaths)}
          >
            <Inbox size={13} aria-hidden="true" />
            {t("desktopLayer.cabin.batchStage")}
          </button>
          <div className="dlc-batch-move">
            <button
              type="button"
              className="dlc-batch-btn"
              data-testid="desktop-layer-cabin-batch-move"
              aria-expanded={batchMoveOpen}
              disabled={ops.busy}
              onClick={() => setBatchMoveOpen((value) => !value)}
            >
              <FolderKanban size={13} aria-hidden="true" />
              {t("desktopLayer.cabin.batchMove")}
            </button>
            {batchMoveOpen ? (
              <div className="dlc-batch-zones" role="group" aria-label={t("desktopLayer.cabin.batchMove")}>
                {catalog.filter((entry) => entry.key !== zone).map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    className="dlc-batch-zone"
                    data-testid={`desktop-layer-cabin-batch-zone-${entry.key}`}
                    disabled={ops.busy}
                    onClick={() => {
                      setBatchMoveOpen(false);
                      void ops.moveToZone(ops.selectedItemPaths, entry.key);
                    }}
                  >
                    {partitionLabel(entry, t)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="dlc-batch-btn is-danger"
            data-testid="desktop-layer-cabin-batch-delete"
            disabled={ops.busy}
            onClick={() => {
              setBatchMoveOpen(false);
              ops.requestDelete(ops.selectedItemPaths);
            }}
          >
            <Trash2 size={13} aria-hidden="true" />
            {t("desktopLayer.cabin.batchDelete")}
          </button>
          <button
            type="button"
            className="dlc-batch-btn"
            data-testid="desktop-layer-cabin-batch-cancel"
            onClick={() => {
              setBatchMoveOpen(false);
              ops.clearSelection();
            }}
          >
            {t("desktopLayer.cabin.batchCancel")}
          </button>
        </div>
      ) : null}

      {ops.ctxMenu ? (
        <CabinFileMenu
          menu={ops.ctxMenu}
          catalog={catalog}
          busy={ops.busy}
          t={t}
          onOpen={() => ops.ctxMenu?.single && ops.openItem(ops.ctxMenu.single)}
          onShelf={() => void ops.addToShelf(ops.ctxMenu?.paths ?? [])}
          onMoveZone={(zone) => void ops.moveToZone(ops.ctxMenu?.paths ?? [], zone)}
          onRename={() => ops.ctxMenu?.single && ops.startRename(ops.ctxMenu.single)}
          onDelete={() => void ops.requestDelete(ops.ctxMenu?.paths ?? [])}
          onClose={ops.closeContextMenu}
        />
      ) : null}
    </main>
  );
}
