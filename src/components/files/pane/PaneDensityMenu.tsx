//! 窗格工具栏的网格密度菜单（小/中/大）。

import { ChevronDown, LayoutGrid } from "lucide-react";
import DropdownMenu from "../../ui/DropdownMenu";
import { useLocale } from "../../../hooks/useLocale";
import { useFilesWorkspaceStore, type FolderTab } from "../../../store/useFilesWorkspaceStore";

interface Props {
  paneId: string;
  tab: FolderTab;
}

export default function PaneDensityMenu({ paneId, tab }: Props) {
  const { t } = useLocale();
  const store = useFilesWorkspaceStore;

  return (
<DropdownMenu
  menuLabel={t("fw.pane.gridDensity")}
  placement="bottom-end"
  trigger={({ ref, expanded, onClick, onKeyDown }) => (
    <button
      ref={ref}
      type="button"
      className="fw-icon-btn fw-view-options-trigger"
      aria-haspopup="menu"
      aria-expanded={expanded}
      aria-label={t("fw.pane.gridDensity")}
      data-tip={t("fw.pane.gridDensity")}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <LayoutGrid size={13} aria-hidden="true" />
      <ChevronDown size={10} aria-hidden="true" />
    </button>
  )}
  items={[
    {
      key: "density-small",
      label: t("fw.pane.viewGridSmall"),
      description: t("fw.pane.viewGridSmallHint"),
      radio: true,
      checked: (tab.gridSize ?? "medium") === "small",
      onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "small" }),
    },
    {
      key: "density-medium",
      label: t("fw.pane.viewGridMedium"),
      description: t("fw.pane.viewGridMediumHint"),
      radio: true,
      checked: (tab.gridSize ?? "medium") === "medium",
      onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "medium" }),
    },
    {
      key: "density-large",
      label: t("fw.pane.viewGridLarge"),
      description: t("fw.pane.viewGridLargeHint"),
      radio: true,
      checked: (tab.gridSize ?? "medium") === "large",
      onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "large" }),
    },
  ]}
/>
  );
}
