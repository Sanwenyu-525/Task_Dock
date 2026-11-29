//! 从 `ResourceManagementPanel.tsx` 拆出：页面级页头（图标 + 标题 + 副标题 + 动作区）。
//!
//! 职责：渲染安全徽标、刷新作用域 sr-only 说明与唯一刷新按钮；只读展示，
//! 刷新动作由主面板通过 `onRefresh` 传入。页头不持有快照/分区状态，不发起 IPC。

import { HardDrive, RefreshCw, ShieldCheck } from "lucide-react";
import WorkbenchPageHeader from "../../workbench/WorkbenchPageHeader";
import { useLocale } from "../../hooks/useLocale";
import { REFRESH_SCOPE, type Segment } from "./ResourceManagementPanel.segments";

interface ResourceManagementPanelHeadProps {
  /** 当前分区：决定刷新作用域文案与 `data-refresh-scope`。 */
  segment: Segment;
  /** 刷新按钮忙碌态：只包含当前分区真正在读取的数据源。 */
  refreshing: boolean;
  /** 点击页头刷新：重读系统快照，并只刷新当前分区的专属数据。 */
  onRefresh: () => void;
}

export default function ResourceManagementPanelHead({
  segment,
  refreshing,
  onRefresh,
}: ResourceManagementPanelHeadProps) {
  const { t } = useLocale();
  const scopeText = t(REFRESH_SCOPE[segment]);

  return (
    <WorkbenchPageHeader
      icon={HardDrive}
      title={t("resource.title")}
      subtitle={t("workbench.page.resource.subtitle")}
      actions={
        <div className="resource-page-head">
          <span
            className="resource-safety-chip"
            role="note"
            tabIndex={0}
            aria-label={t("resource.footer.safety")}
            data-tip={t("resource.footer.safety")}
          >
            <ShieldCheck size={13} aria-hidden="true" />
            <span className="resource-safety-chip-text">{t("resource.footer.short")}</span>
          </span>
          <span id="resource-refresh-scope" className="sr-only">
            {scopeText}
          </span>
          <button
            type="button"
            className="btn sm"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label={t("resource.refresh")}
            aria-describedby="resource-refresh-scope"
            data-tip={`${t("resource.refresh")} · ${scopeText}`}
            data-refresh-scope={segment}
          >
            <RefreshCw
              size={13}
              className={refreshing ? "spin" : undefined}
              aria-hidden="true"
            />{" "}
            {t(refreshing ? "settings.resourceCleanup.refreshing" : "resource.refresh")}
          </button>
        </div>
      }
    />
  );
}
