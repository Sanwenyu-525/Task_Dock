//! 窗格「更多」菜单：浏览/打开目录、新建、标签复制与关闭、分屏与最大化、关闭区域。

import { FolderOpen, FolderPlus, MoreHorizontal } from "lucide-react";
import DropdownMenu from "../../ui/DropdownMenu";
import { useLocale } from "../../../hooks/useLocale";
import { useFilesWorkspaceStore, type FolderTab } from "../../../store/useFilesWorkspaceStore";
import { FW_EVENT } from "../../../lib/filesWorkspace/events";

type TemplateKind = "folder" | "text" | "markdown";

interface Props {
  paneId: string;
  tab: FolderTab;
  maximized: boolean;
  totalPanes: number;
  onClosePane: () => void;
  onBrowseFolder: () => void;
  onCreateTemplate: (kind: TemplateKind) => void;
}

export default function PaneMoreMenu({
  paneId,
  tab,
  maximized,
  totalPanes,
  onClosePane,
  onBrowseFolder,
  onCreateTemplate,
}: Props) {
  const { t } = useLocale();
  const store = useFilesWorkspaceStore;

  return (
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
  onClick={onClick}
  onKeyDown={onKeyDown}
>
  <MoreHorizontal size={14} aria-hidden="true" />
</button>
          )}
          items={[
{
  key: "browseFolder",
  label: t("fw.pane.browseFolder"),
  icon: <FolderOpen size={13} />,
  onSelect: onBrowseFolder,
},
{
  key: "openFolder",
  label: t("fw.pane.openFolderMore"),
  icon: <FolderPlus size={13} />,
  onSelect: () => window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: paneId })),
},
{ key: "newDir", label: t("fw.menu.newFolder"), onSelect: () => onCreateTemplate("folder") },
{ key: "newFile", label: t("fw.menu.newText"), onSelect: () => onCreateTemplate("text") },
{ key: "newMarkdown", label: t("fw.menu.newMarkdown"), onSelect: () => onCreateTemplate("markdown") },
{ key: "sep1", separator: true },
{ key: "dupTab", label: t("fw.tab.duplicate"), onSelect: () => store.getState().duplicateTabInPane(paneId, tab.tabId) },
{ key: "closeTab", label: t("fw.tab.closeCurrent"), onSelect: () => store.getState().closeTab(paneId, tab.tabId) },
{ key: "sep2", separator: true },
{ key: "splitLeft", label: t("fw.pane.splitLeft"), onSelect: () => store.getState().splitPane(paneId, "horizontal", null, "before") },
{ key: "splitH", label: t("fw.pane.splitRight"), onSelect: () => store.getState().splitPane(paneId, "horizontal") },
{ key: "splitUp", label: t("fw.pane.splitUp"), onSelect: () => store.getState().splitPane(paneId, "vertical", null, "before") },
{ key: "splitV", label: t("fw.pane.splitDown"), onSelect: () => store.getState().splitPane(paneId, "vertical") },
{ key: "swap", label: t("fw.pane.swap"), onSelect: () => store.getState().swapPane(paneId) },
{ key: "maximize", label: maximized ? t("fw.layout.restoreMax") : t("fw.layout.maximize"), onSelect: () => store.getState().toggleMaximize(paneId), disabled: totalPanes <= 1 },
{ key: "sep3", separator: true },
{ key: "closePane", label: t("fw.pane.closeRegion"), disabled: totalPanes <= 1, onSelect: onClosePane },
          ]}
        />
  );
}
