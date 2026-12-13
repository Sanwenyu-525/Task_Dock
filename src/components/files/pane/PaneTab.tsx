import { X } from "lucide-react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  tabTitle,
  useFilesWorkspaceStore,
  type FolderTab,
} from "../../../store/useFilesWorkspaceStore";
import { useLocale } from "../../../hooks/useLocale";

type PaneTabProps = {
  paneId: string;
  item: FolderTab;
  active: boolean;
  onActivate: (event: ReactPointerEvent<HTMLDivElement>) => void;
};

/**
 * 单个标签：正常窗格与空白标签态共用，保证 Tooltip 与关闭入口一致。
 * 提示条走全局 `.ui-tooltip`（`data-tip`）：「名称\n完整起始路径」两行，
 * 不再挂原生 `title`——两者同时存在会把浏览器默认提示叠在自定义气泡下方。
 */
export default function PaneTab({ paneId, item, active, onActivate }: PaneTabProps) {
  const { t } = useLocale();
  const store = useFilesWorkspaceStore;

  return (
    <div
      role="tab"
      aria-selected={active}
      data-fw-tab={item.tabId}
      className={`fw-tab${active ? " is-active" : ""}`}
      onPointerDown={(e) => {
        store.getState().setActiveTab(paneId, item.tabId);
        onActivate(e);
      }}
      onDoubleClick={() => store.getState().duplicateTabInPane(paneId, item.tabId)}
      onAuxClick={(e) => {
        if (e.button === 1) store.getState().closeTab(paneId, item.tabId);
      }}
    >
      <span className="fw-tab-label" data-tip={`${tabTitle(item)}\n${item.openedPath}`}>
        {tabTitle(item)}
      </span>
      <button
        type="button"
        className="fw-tab-close"
        aria-label={t("fw.tab.close", { name: tabTitle(item) })}
        onClick={(e) => {
          e.stopPropagation();
          store.getState().closeTab(paneId, item.tabId);
        }}
      >
        <X size={11} aria-hidden="true" />
      </button>
    </div>
  );
}
