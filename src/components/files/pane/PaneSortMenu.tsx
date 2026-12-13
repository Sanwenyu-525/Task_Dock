//! 窗格工具栏的排序菜单（字段 + 升降序）。

import { ArrowUpDown, ChevronDown } from "lucide-react";
import DropdownMenu from "../../ui/DropdownMenu";
import { useLocale } from "../../../hooks/useLocale";
import { useFilesWorkspaceStore, type FolderTab } from "../../../store/useFilesWorkspaceStore";

interface Props {
  paneId: string;
  tab: FolderTab;
}

export default function PaneSortMenu({ paneId, tab }: Props) {
  const { t } = useLocale();
  const store = useFilesWorkspaceStore;

  return (
<DropdownMenu
  menuLabel={t("fw.sort.menu")}
  placement="bottom-end"
  trigger={({ ref, expanded, onClick, onKeyDown }) => (
    <button
      ref={ref}
      type="button"
      className="fw-icon-btn fw-sort-trigger"
      aria-haspopup="menu"
      aria-expanded={expanded}
      aria-label={t("fw.sort.menu")}
      data-tip={t("fw.sort.menu")}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <ArrowUpDown size={13} aria-hidden="true" />
      <ChevronDown size={10} aria-hidden="true" />
    </button>
  )}
  items={[
    { key: "name", label: t("fw.sort.name"), radio: true, checked: tab.sortField === "name", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "name" }) },
    { key: "modified", label: t("fw.sort.modified"), radio: true, checked: tab.sortField === "modified", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "modified" }) },
    { key: "type", label: t("fw.sort.type"), radio: true, checked: tab.sortField === "type", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "type" }) },
    { key: "size", label: t("fw.sort.size"), radio: true, checked: tab.sortField === "size", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "size" }) },
    { key: "asc", label: t("fw.sort.asc"), radio: true, checked: tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: true }) },
    { key: "desc", label: t("fw.sort.desc"), radio: true, checked: !tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: false }) },
  ]}
/>
  );
}
