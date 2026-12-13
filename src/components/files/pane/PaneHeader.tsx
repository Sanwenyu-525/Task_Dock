import { MoreHorizontal, Plus, X } from "lucide-react";
import type { ComponentProps, ReactNode, RefObject } from "react";
import DropdownMenu from "../../ui/DropdownMenu";
import { Dialog } from "../../ui/Dialog";
import { useLocale } from "../../../hooks/useLocale";
import { tabTitle, type FolderTab } from "../../../store/useFilesWorkspaceStore";
import { FW_EVENT } from "../../../lib/filesWorkspace/events";

type PaneHeaderProps = {
  paneId: string;
  dirPath: string;
  tabbarRef: RefObject<HTMLDivElement | null>;
  tabNodes: ReactNode;
  hasTabs: boolean;
  emptyMenuItems: ComponentProps<typeof DropdownMenu>["items"];
  totalPanes: number;
  onClosePane: () => void;
};

/** 窗格顶部：标签栏（标签本身由调用方渲染）+ 空标签菜单 + 关闭窗格按钮。 */
export default function PaneHeader({
  paneId,
  dirPath,
  tabbarRef,
  tabNodes,
  hasTabs,
  emptyMenuItems,
  totalPanes,
  onClosePane,
}: PaneHeaderProps) {
  const { t } = useLocale();

  return (
    <div className="fw-pane-header">
      <div className="fw-pane-tabbar" ref={tabbarRef} role="tablist" aria-label={t("fw.tabs.aria")}>
        {tabNodes}
        {dirPath && (
          <button
            type="button"
            className="fw-tab-add"
            aria-label={t("fw.tab.new")}
            data-tip={t("fw.tab.new")}
            onClick={() => window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: paneId }))}
          >
            <Plus size={13} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="fw-pane-tabbar-actions">
        {!hasTabs && (
          <DropdownMenu
            menuLabel={t("fw.pane.more")}
            placement="bottom-end"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="fw-icon-btn"
                aria-haspopup="menu"
                aria-expanded={expanded}
                aria-label={t("fw.pane.more")}
                data-tip={t("fw.pane.more")}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <MoreHorizontal size={14} aria-hidden="true" />
              </button>
            )}
            items={emptyMenuItems}
          />
        )}
        <button
          type="button"
          className="fw-icon-btn"
          aria-label={t("fw.pane.close")}
          data-tip={t(totalPanes <= 1 ? "fw.pane.closeLast" : "fw.pane.close")}
          disabled={totalPanes <= 1}
          onClick={onClosePane}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

type ClosePrompt = {
  capacity: number;
  tabs: FolderTab[];
  unplaced: FolderTab[];
};

type PaneClosePromptProps = {
  prompt: ClosePrompt | null;
  onStash: () => void;
  onDiscard: () => void;
  onCancel: () => void;
};

/** 关闭窗格前的取舍确认：暂存到其他窗格 / 直接丢弃 / 取消。 */
export function PaneClosePrompt({ prompt, onStash, onDiscard, onCancel }: PaneClosePromptProps) {
  const { t } = useLocale();

  return (
    <Dialog
      open={prompt !== null}
      onClose={onCancel}
      title={t("fw.dialog.closePaneTitle")}
      size="sm"
      ariaLabel={t("fw.dialog.closePaneTitle")}
      footer={
        <>
          <button type="button" className="btn" onClick={onStash}>
            {t("fw.dialog.closePaneStash", { count: prompt?.unplaced.length ?? 0 })}
          </button>
          <button type="button" className="btn danger" onClick={onDiscard}>
            {t("fw.dialog.closePaneDiscard")}
          </button>
          <button type="button" className="btn" onClick={onCancel}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      {prompt && (
        <div className="fw-close-prompt">
          <p>
            {t("fw.dialog.closePaneBody", {
              count: prompt.tabs.length,
              max: prompt.capacity,
              unplaced: prompt.unplaced.length,
            })}
          </p>
          <ul className="fw-tab-list">
            {prompt.tabs.map((item) => (
              <li key={item.tabId} title={item.path}>
                {tabTitle(item)}
              </li>
            ))}
          </ul>
          {prompt.unplaced.length > 0 && (
            <p className="fw-close-warn">
              {t("fw.dialog.closePaneUnplaced", { count: prompt.unplaced.length })}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
