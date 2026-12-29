//! 检查器头部：文件标题、外部打开/关闭，以及预览/详细信息 Tab 行与工具栏落点。

import type { RefObject, KeyboardEvent as ReactKeyboardEvent } from "react";
import { Maximize2, X } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import type { FilePreviewTarget } from "../../../lib/filesWorkspace/previewSelection";
import FileInfoHeader from "./FileInfoHeader";
import { PANEL_DETAILS_ID, PANEL_PREVIEW_ID, TAB_DETAILS_ID, TAB_PREVIEW_ID } from "./previewPaneIds";

interface Props {
  target: FilePreviewTarget | null;
  tab: "preview" | "details";
  /** 有内容且未被挂起时才显示 Tab 行。 */
  showTabs: boolean;
  onSelectTab: (next: "preview" | "details") => void;
  onTabKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  previewTabRef: RefObject<HTMLButtonElement | null>;
  detailsTabRef: RefObject<HTMLButtonElement | null>;
  onOpenWindow?: (target: FilePreviewTarget) => void;
  onClose: () => void;
  /** 文本预览把文档级工具 portal 到这个容器，与 Tab 同排。 */
  toolbarSlotRef: (node: HTMLDivElement | null) => void;
}

export default function PreviewPaneHeader(props: Props) {
  const { target, tab, showTabs, onSelectTab, onTabKeyDown, previewTabRef, detailsTabRef, onOpenWindow, onClose, toolbarSlotRef } = props;
  const { t } = useLocale();

  return (
    <>
        <header className="fw-preview-pane-head">
          <div className="fw-preview-pane-head-main">
            {target ? (
              <FileInfoHeader
                entry={target.entry}
                path={target.path}
                variant="panel"
              />
            ) : (
              <>
                <span className="fw-preview-pane-title">{t("fw.inspector.title")}</span>
                <span className="fw-preview-pane-subtitle">{t("fw.inspector.subtitle")}</span>
              </>
            )}
          </div>
          <div className="fw-preview-pane-head-actions">
            {onOpenWindow && target && target.entry.kind !== "dir" ? (
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t("fw.inspector.openWindow")}
                data-tip={t("fw.inspector.openWindowTip")}
                onClick={() => onOpenWindow(target)}
              >
                <Maximize2 size={13} aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn sm"
              aria-label={t("fw.inspector.close")}
              data-tip={t("fw.inspector.close")}
              onClick={onClose}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </header>

        {showTabs && (
          <div className="fw-preview-pane-tabs">
            <div
              className="fw-preview-pane-tablist ui-horizontal-tabs"
              role="tablist"
              aria-label={t("fw.inspector.tabsAria")}
              onKeyDown={onTabKeyDown}
            >
              <button
                type="button"
                role="tab"
                id={TAB_PREVIEW_ID}
                ref={previewTabRef}
                aria-selected={tab === "preview"}
                aria-controls={PANEL_PREVIEW_ID}
                tabIndex={tab === "preview" ? 0 : -1}
                className={`fw-preview-pane-tab${tab === "preview" ? " is-active" : ""}`}
                onClick={() => onSelectTab("preview")}
              >
                <span className="ui-horizontal-tab-label">{t("fw.inspector.tabPreview")}</span>
              </button>
              <button
                type="button"
                role="tab"
                id={TAB_DETAILS_ID}
                ref={detailsTabRef}
                aria-selected={tab === "details"}
                aria-controls={PANEL_DETAILS_ID}
                tabIndex={tab === "details" ? 0 : -1}
                className={`fw-preview-pane-tab${tab === "details" ? " is-active" : ""}`}
                onClick={() => onSelectTab("details")}
              >
                <span className="ui-horizontal-tab-label">{t("fw.inspector.tabDetails")}</span>
              </button>
            </div>
            {/* 文本预览的文档级工具挂在这里（portal）：与 Tab 同排，不再单占一行。 */}
            <div className="fw-preview-pane-tabs-tools" ref={toolbarSlotRef} />
          </div>
        )}
    </>
  );
}
