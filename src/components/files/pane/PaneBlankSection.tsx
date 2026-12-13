import type { ComponentProps, ReactNode, RefObject, PointerEvent as ReactPointerEvent } from "react";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import type { FwDropZone } from "../../../lib/filesWorkspace/interactions";
import type { InspectorDirectoryOverview } from "../../../lib/filesWorkspace/previewLayout";
import PaneEmptyState from "./PaneEmptyState";
import { DropPreview, EditHandle, FreeMenu } from "./paneWidgets";

type BlankInspector = (
  availableWidth: number,
  directory?: InspectorDirectoryOverview,
  stacked?: boolean,
) => ReactNode;

type PaneBlankSectionProps = {
  paneId: string;
  paneRef: RefObject<HTMLElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
  isActivePane: boolean;
  layoutEditMode: boolean;
  t: UseLocaleResult["t"];
  beginDragCandidate: (
    e: ReactPointerEvent,
    entry: null,
    tabId: null,
    paneDrag?: boolean,
  ) => void;
  paneHeader: ReactNode;
  stackInspector: boolean;
  pinnedDirs: string[];
  recentDirs: string[];
  projectRoot?: string | null;
  onOpenDir: (path: string) => void;
  onBrowse: () => void;
  onPickPath: () => void;
  onContextMenu?: ComponentProps<"div">["onContextMenu"];
  renderInspector?: BlankInspector;
  bodyWidth: number;
  closePaneDialog: ReactNode;
  emptyMenu: { x: number; y: number } | null;
  emptyMenuItems: ComponentProps<typeof FreeMenu>["items"];
  onCloseEmptyMenu: () => void;
  dropHint: FwDropZone | null;
};

/**
 * 空窗格（未打开目录）：无标签的真·空窗格与「有标签但无目录」的空白标签态共用。
 * 只负责这一屏的渲染；菜单项与打开动作由父级注入，保持两处菜单同一份定义。
 */
export default function PaneBlankSection({
  paneId,
  paneRef,
  bodyRef,
  isActivePane,
  layoutEditMode,
  t,
  beginDragCandidate,
  paneHeader,
  stackInspector,
  pinnedDirs,
  recentDirs,
  projectRoot,
  onOpenDir,
  onBrowse,
  onPickPath,
  onContextMenu,
  renderInspector,
  bodyWidth,
  closePaneDialog,
  emptyMenu,
  emptyMenuItems,
  onCloseEmptyMenu,
  dropHint,
}: PaneBlankSectionProps) {
  return (
    <section
      ref={paneRef}
      className={`fw-pane fw-pane-blank${isActivePane ? " is-active" : ""}${layoutEditMode ? " is-edit" : ""}`}
      data-fw-pane-id={paneId}
      aria-label={t("fw.pane.blankAria")}
    >
      {layoutEditMode && (
        <EditHandle paneId={paneId} onPointerDown={(e) => beginDragCandidate(e, null, null, true)} />
      )}
      {paneHeader}
      <div className={`fw-pane-body${stackInspector ? " is-inspector-stacked" : ""}`} ref={bodyRef}>
        <div className="fw-pane-content">
          <PaneEmptyState
            pinnedDirs={pinnedDirs}
            recentDirs={recentDirs}
            projectRoot={projectRoot}
            onOpenDir={onOpenDir}
            onBrowse={onBrowse}
            onPickPath={onPickPath}
            onContextMenu={onContextMenu}
          />
        </div>
        {renderInspector ? renderInspector(bodyWidth, undefined, stackInspector) : null}
      </div>
      <div className="fw-pane-status">
        <span className="fw-status-count">{t("fw.status.noDir")}</span>
      </div>
      {closePaneDialog}
      {/* 空态右键菜单：与正常目录的 menu 分离，避免两套菜单互相污染 */}
      {emptyMenu && (
        <FreeMenu
          key={`empty:${emptyMenu.x}:${emptyMenu.y}`}
          x={emptyMenu.x}
          y={emptyMenu.y}
          menuLabel={t("fw.pane.blankAria")}
          items={emptyMenuItems}
          onClose={onCloseEmptyMenu}
        />
      )}
      {dropHint && <DropPreview zone={dropHint} />}
    </section>
  );
}
