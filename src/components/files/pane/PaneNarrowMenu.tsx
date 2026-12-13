//! 窄窗格合并入口：把网格密度与排序收进一个菜单，避免工具栏溢出。

import { SlidersHorizontal } from "lucide-react";
import DropdownMenu from "../../ui/DropdownMenu";
import { useLocale } from "../../../hooks/useLocale";
import { useFilesWorkspaceStore, type FolderTab } from "../../../store/useFilesWorkspaceStore";

interface Props {
  paneId: string;
  tab: FolderTab;
}

export default function PaneNarrowMenu({ paneId, tab }: Props) {
  const { t } = useLocale();
  const store = useFilesWorkspaceStore;

  return (
<DropdownMenu
  menuLabel={t("fw.pane.viewOptions")}
  placement="bottom-end"
  trigger={({ ref, expanded, onClick, onKeyDown }) => (
    <button
      ref={ref}
      type="button"
      className="fw-icon-btn fw-narrow-view-trigger"
      aria-haspopup="menu"
      aria-expanded={expanded}
      aria-label={t("fw.pane.viewOptions")}
      data-tip={t("fw.pane.viewOptions")}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <SlidersHorizontal size={13} aria-hidden="true" />
    </button>
  )}
  items={[
    {
      key: "narrow-density-small",
      label: t("fw.pane.viewGridSmall"),
      radio: true,
      checked: (tab.gridSize ?? "medium") === "small",
      onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "small" }),
    },
    {
      key: "narrow-density-medium",
      label: t("fw.pane.viewGridMedium"),
      radio: true,
      checked: (tab.gridSize ?? "medium") === "medium",
      onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "medium" }),
    },
    {
      key: "narrow-density-large",
      label: t("fw.pane.viewGridLarge"),
      radio: true,
      checked: (tab.gridSize ?? "medium") === "large",
      onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "large" }),
    },
    { key: "narrow-sep", separator: true },
    { key: "narrow-sort-name", label: t("fw.sort.name"), radio: true, checked: tab.sortField === "name", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "name" }) },
    { key: "narrow-sort-modified", label: t("fw.sort.modified"), radio: true, checked: tab.sortField === "modified", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "modified" }) },
    { key: "narrow-sort-type", label: t("fw.sort.type"), radio: true, checked: tab.sortField === "type", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "type" }) },
    { key: "narrow-sort-size", label: t("fw.sort.size"), radio: true, checked: tab.sortField === "size", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "size" }) },
    { key: "narrow-sort-asc", label: t("fw.sort.asc"), radio: true, checked: tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: true }) },
    { key: "narrow-sort-desc", label: t("fw.sort.desc"), radio: true, checked: !tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: false }) },
  ]}
/>
  );
}
