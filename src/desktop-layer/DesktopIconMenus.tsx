//! 桌面层图标视图的浮层 UI：图标右键菜单（任务快捷项 + Windows 原生菜单 + 分区）、
//! 空白右键菜单（粘贴 / Windows 新建）、删除确认、一键整理确认与内嵌 Toast。
//! 只负责呈现与转发点击，不持有业务流程状态。

import type { ReactNode } from "react";
import { ArrowDownUp, Check } from "lucide-react";
import { useLocale } from "../hooks/useLocale";
import type {
  DesktopFileItem,
  DesktopIconSize,
  DesktopShellMenuItem,
  DesktopSortBy,
  DesktopViewPrefs,
} from "../lib/bridge/desktopLayer";
import type { ClipboardFilesForPaste } from "../lib/bridge/clipboard";
import type { CabinZone } from "./cabin/cabinModel";
import { BUILTIN_PARTITIONS, partitionLabel, type PartitionEntry } from "./partitionCatalog";
import type {
  BlankMenuState,
  ItemMenuState,
  NewMenuItem,
} from "./iconSurfaceModel";

interface MenusProps {
  zones?: readonly PartitionEntry[];
  menu: ItemMenuState | null;
  blankMenu: BlankMenuState | null;
  busy: boolean;
  menuLeft: number;
  menuTop: number;
  blankLeft: number;
  blankTop: number;
  viewPrefs: DesktopViewPrefs;
  onToggleAutoArrange: () => void;
  onToggleSnapGrid: () => void;
  onSetSortBy: (sort: DesktopSortBy) => void;
  onToggleSortDirection: () => void;
  onSetIconSize: (size: DesktopIconSize) => void;
  onToggleShowIcons: () => void;
  onOpen: (item: DesktopFileItem) => void;
  onOpenWith: (path: string) => void;
  onReveal: (path: string) => void;
  onShelf: (paths: string[]) => void;
  onRename: (path: string) => void;
  onCopyOrCut: (paths: string[], cut: boolean) => void;
  onRequestDelete: (paths: string[]) => void;
  onMoveZone: (paths: string[], zone: CabinZone) => void;
  onProperties: (path: string) => void;
  onCopyPath: (path: string) => void;
  onOpenDisplaySettings: () => void;
  onOpenPersonalizationSettings: () => void;
  onActivateShell: (entry: DesktopShellMenuItem) => void;
  onRefresh: () => void;
  canUndo: boolean;
  onUndo: () => void;
  onPaste: (clipboard: ClipboardFilesForPaste) => void;
  onPasteImage: () => void;
  onNewItem: (session: string, entry: NewMenuItem) => void;
}

function renderShellItems(
  items: DesktopShellMenuItem[],
  onActivate: (entry: DesktopShellMenuItem) => void,
  depth = 0,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  items.forEach((entry, index) => {
    if (entry.id == null) {
      if (entry.children && entry.children.length > 0) {
        nodes.push(
          <div
            key={`group-${depth}-${index}`}
            className="dli-menu-group"
            role="group"
            aria-label={entry.label || undefined}
          >
            {entry.label ? (
              <div
                className="dli-menu-group-title"
                style={{ paddingLeft: 10 + depth * 12 }}
              >
                {entry.label}
              </div>
            ) : null}
            {renderShellItems(entry.children, onActivate, depth + 1)}
          </div>,
        );
      } else {
        nodes.push(<div key={`sep-${depth}-${index}`} className="dli-menu-sep" role="separator" />);
      }
      return;
    }
    nodes.push(
      <button
        key={`cmd-${depth}-${index}-${entry.id}`}
        type="button"
        role="menuitem"
        className="dli-menu-native"
        style={{ paddingLeft: 10 + depth * 12 }}
        disabled={entry.disabled}
        onClick={() => onActivate(entry)}
      >
        {entry.label}
      </button>,
    );
  });
  return nodes;
}

export default function DesktopIconMenus(props: MenusProps) {
  const { t } = useLocale();
  const { menu, blankMenu, busy, menuLeft, menuTop, blankLeft, blankTop, viewPrefs } = props;
  const canPaste = Boolean(blankMenu?.clipboard?.files.length);
  const canPasteImage = !canPaste && Boolean(blankMenu?.imageInfo);
  const sortDesc = viewPrefs.sort_desc ?? viewPrefs.sort_by === "date";

  return (
    <>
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
            data-testid="desktop-layer-icon-undo"
            disabled={busy || !props.canUndo}
            onClick={props.onUndo}
          >
            {t("settings.desktopLayer.iconsUndo")}
          </button>
          <div className="dli-menu-sep" role="separator" />
          <button type="button" role="menuitem" onClick={() => props.onOpen(menu.item)}>
            {t("settings.desktopLayer.iconsOpen")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => props.onOpenWith(menu.item.path)}
          >
            {t("settings.desktopLayer.iconsOpenWith")}
          </button>
          <button type="button" role="menuitem" onClick={() => props.onReveal(menu.item.path)}>
            {t("settings.desktopLayer.iconsReveal")}
          </button>
          <button type="button" role="menuitem" onClick={() => props.onShelf(menu.paths)}>
            {t("settings.desktopLayer.iconsShelf")}
          </button>
          <div className="dli-menu-sep" role="separator" />
          <button type="button" role="menuitem" onClick={() => props.onRename(menu.item.path)}>
            {t("settings.desktopLayer.iconsRename")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => props.onCopyOrCut(menu.paths, false)}
          >
            {t("settings.desktopLayer.iconsCopy")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => props.onCopyOrCut(menu.paths, true)}
          >
            {t("settings.desktopLayer.iconsCut")}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="desktop-layer-delete-action"
            onClick={() => props.onRequestDelete(menu.paths)}
          >
            {t("settings.desktopLayer.iconsDelete")}
          </button>
          <div className="dli-menu-sep" role="separator" />
          <div className="dli-menu-group" role="group" data-testid="desktop-layer-zone-menu">
            <div className="dli-menu-group-title">
              {t("settings.desktopLayer.iconsMoveToZone")}
            </div>
            {(props.zones ?? BUILTIN_PARTITIONS).map((zone) => (
              <button
                key={zone.key}
                type="button"
                role="menuitem"
                data-zone={zone.key}
                style={{ paddingLeft: 20 }}
                onClick={() => props.onMoveZone(menu.paths, zone.key)}
              >
                {partitionLabel(zone, t)}
              </button>
            ))}
          </div>
          <div className="dli-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            data-testid="desktop-layer-copy-path"
            onClick={() => props.onCopyPath(menu.item.path)}
          >
            {t("settings.desktopLayer.iconsCopyPath")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => props.onProperties(menu.item.path)}
          >
            {t("settings.desktopLayer.iconsProperties")}
          </button>
          <div className="dli-menu-sep" role="separator" />
          {menu.shellLoading ? (
            <div className="dli-menu-note" data-testid="desktop-layer-shell-menu-loading">
              {t("settings.desktopLayer.iconsShellMenuLoading")}
            </div>
          ) : null}
          {menu.shellError ? (
            <div
              className="dli-menu-note"
              data-testid="desktop-layer-shell-menu-error"
              title={menu.shellError}
            >
              {t("settings.desktopLayer.iconsShellMenuUnavailable")}
            </div>
          ) : null}
          {menu.shellSession && menu.shellItems.length > 0 ? (
            <div className="dli-menu-native-section" data-testid="desktop-layer-shell-menu">
              <div className="dli-menu-section-label">
                {t("settings.desktopLayer.iconsShellMenuSection")}
              </div>
              {renderShellItems(menu.shellItems, props.onActivateShell)}
            </div>
          ) : null}
        </div>
      ) : null}

      {blankMenu ? (
        <div
          className="dli-menu"
          role="menu"
          data-testid="desktop-layer-blank-menu"
          style={{ left: blankLeft, top: blankTop }}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            data-testid="desktop-layer-undo"
            disabled={busy || !props.canUndo}
            onClick={props.onUndo}
          >
            {t("settings.desktopLayer.iconsUndo")}
          </button>
          <div className="dli-menu-sep" role="separator" />
          <div className="dli-menu-group" role="group" data-testid="desktop-layer-view-menu">
            <div className="dli-menu-group-title">{t("settings.desktopLayer.iconsView")}</div>
            <button
              type="button"
              role="menuitemcheckbox"
              className="dli-menu-check"
              data-testid="desktop-layer-auto-arrange"
              aria-checked={viewPrefs.auto_arrange}
              disabled={busy}
              onClick={props.onToggleAutoArrange}
            >
              <Check size={12} aria-hidden="true" data-checked={viewPrefs.auto_arrange ? "true" : "false"} />
              <span>{t("settings.desktopLayer.iconsAutoArrange")}</span>
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              className="dli-menu-check"
              data-testid="desktop-layer-snap-grid"
              aria-checked={viewPrefs.snap_to_grid}
              disabled={busy}
              onClick={props.onToggleSnapGrid}
            >
              <Check size={12} aria-hidden="true" data-checked={viewPrefs.snap_to_grid ? "true" : "false"} />
              <span>{t("settings.desktopLayer.iconsSnapGrid")}</span>
            </button>
            <div className="dli-menu-group" role="group" data-testid="desktop-layer-sort-menu">
              <div className="dli-menu-group-title">
                {t("settings.desktopLayer.iconsSortBy")}
              </div>
              {(["name", "type", "date"] as const).map((sort) => (
                <button
                  key={sort}
                  type="button"
                  role="menuitemradio"
                  className="dli-menu-check"
                  data-testid={`desktop-layer-sort-${sort}`}
                  aria-checked={viewPrefs.sort_by === sort}
                  disabled={busy}
                  onClick={() => props.onSetSortBy(sort)}
                >
                  <Check
                    size={12}
                    aria-hidden="true"
                    data-checked={viewPrefs.sort_by === sort ? "true" : "false"}
                  />
                  <span>{t(`settings.desktopLayer.iconsSort_${sort}`)}</span>
                </button>
              ))}
              <button
                type="button"
                role="menuitemcheckbox"
                className="dli-menu-check"
                data-testid="desktop-layer-sort-direction"
                aria-checked={sortDesc}
                disabled={busy}
                onClick={props.onToggleSortDirection}
              >
                <ArrowDownUp size={12} aria-hidden="true" data-checked={sortDesc ? "true" : "false"} />
                <span>
                  {t(
                    sortDesc
                      ? "settings.desktopLayer.iconsSortDesc"
                      : "settings.desktopLayer.iconsSortAsc",
                  )}
                </span>
              </button>
            </div>
            <div className="dli-menu-group" role="group" data-testid="desktop-layer-size-menu">
              <div className="dli-menu-group-title">
                {t("settings.desktopLayer.iconsSize")}
              </div>
              {(["small", "medium", "large"] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  role="menuitemradio"
                  className="dli-menu-check"
                  data-testid={`desktop-layer-size-${size}`}
                  aria-checked={viewPrefs.icon_size === size}
                  disabled={busy}
                  onClick={() => props.onSetIconSize(size)}
                >
                  <Check
                    size={12}
                    aria-hidden="true"
                    data-checked={viewPrefs.icon_size === size ? "true" : "false"}
                  />
                  <span>{t(`settings.desktopLayer.iconsSize_${size}`)}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              role="menuitemcheckbox"
              className="dli-menu-check"
              data-testid="desktop-layer-show-icons"
              aria-checked={viewPrefs.show_icons}
              disabled={busy}
              onClick={props.onToggleShowIcons}
            >
              <Check
                size={12}
                aria-hidden="true"
                data-checked={viewPrefs.show_icons ? "true" : "false"}
              />
              <span>{t("settings.desktopLayer.iconsShow")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="desktop-layer-refresh"
              disabled={busy}
              onClick={props.onRefresh}
            >
              {t("settings.desktopLayer.iconsRefresh")}
            </button>
          </div>
          <div className="dli-menu-sep" role="separator" />
          {blankMenu.clipboardLoading ? (
            <div className="dli-menu-note" data-testid="desktop-layer-clipboard-loading">
              {t("settings.desktopLayer.iconsClipboardChecking")}
            </div>
          ) : null}
          {blankMenu.clipboardError ? (
            <div className="dli-menu-note" data-testid="desktop-layer-clipboard-error">
              {t("settings.desktopLayer.iconsClipboardReadFailed")}
            </div>
          ) : null}
          {canPaste && blankMenu.clipboard ? (
            <button
              type="button"
              role="menuitem"
              data-testid="desktop-layer-paste"
              disabled={busy}
              onClick={() => props.onPaste(blankMenu.clipboard as ClipboardFilesForPaste)}
            >
              {t("settings.desktopLayer.iconsPaste")}
            </button>
          ) : null}
          {canPasteImage ? (
            <button
              type="button"
              role="menuitem"
              data-testid="desktop-layer-paste-image"
              disabled={busy}
              onClick={props.onPasteImage}
            >
              {t("settings.desktopLayer.iconsPasteImage")}
            </button>
          ) : null}
          <div className="dli-menu-sep" role="separator" />
          {blankMenu.newLoading ? (
            <div className="dli-menu-note" data-testid="desktop-layer-new-menu-loading">
              {t("settings.desktopLayer.iconsNewLoading")}
            </div>
          ) : null}
          {blankMenu.newError ? (
            <div
              className="dli-menu-note"
              data-testid="desktop-layer-new-menu-error"
              title={blankMenu.newError}
            >
              {t("settings.desktopLayer.iconsNewUnavailable")}
            </div>
          ) : null}
          {blankMenu.newSession && blankMenu.newItems.length > 0 ? (
            <div className="dli-menu-new-section" data-testid="desktop-layer-new-menu">
              <div className="dli-menu-section-label">
                {t("settings.desktopLayer.iconsNew")}
              </div>
              {blankMenu.newItems.map((entry, index) => (
                <button
                  key={`new-${index}-${entry.id ?? "sep"}`}
                  type="button"
                  role={entry.id == null ? "separator" : "menuitem"}
                  className={entry.id == null ? "dli-menu-sep" : "dli-menu-native"}
                  disabled={entry.id == null ? undefined : entry.disabled}
                  onClick={() =>
                    entry.id == null || !blankMenu.newSession
                      ? undefined
                      : props.onNewItem(blankMenu.newSession, entry)
                  }
                >
                  {entry.id == null ? "" : entry.label}
                </button>
              ))}
            </div>
          ) : null}
          <div className="dli-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            data-testid="desktop-layer-display-settings"
            onClick={props.onOpenDisplaySettings}
          >
            {t("settings.desktopLayer.iconsDisplaySettings")}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="desktop-layer-personalization-settings"
            onClick={props.onOpenPersonalizationSettings}
          >
            {t("settings.desktopLayer.iconsPersonalization")}
          </button>
        </div>
      ) : null}

      </>
  );
}