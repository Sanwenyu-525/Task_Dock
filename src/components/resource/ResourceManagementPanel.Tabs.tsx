//! 从 `ResourceManagementPanel.tsx` 拆出：左侧分区导航 rail（tablist + 五个分区 Tab）。
//!
//! 职责：渲染分区标题、方向键/Home/End 由主面板的 `onKeyDown` 统一处理；
//! 本组件不持有分区状态、不发起 IPC。Tab 首次访问后保持挂载的口径在主面板。

import { Activity, Cpu, HardDrive, Layers, MemoryStick } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useLocale } from "../../hooks/useLocale";
import {
  SEGMENTS,
  SEGMENT_LABELS,
  type Segment,
} from "./ResourceManagementPanel.segments";

const SEGMENT_ICONS = { overview: Activity, modules: Layers, disk: HardDrive, memory: MemoryStick, process: Cpu };

interface ResourceManagementPanelTabsProps {
  /** 当前激活分区。 */
  segment: Segment;
  /** 点击 Tab 切换分区。 */
  onSelect: (segment: Segment) => void;
  /** Tab 键上的方向键 / Home / End 导航（含焦点移动）。 */
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
}

export default function ResourceManagementPanelTabs({
  segment,
  onSelect,
  onKeyDown,
}: ResourceManagementPanelTabsProps) {
  const { t } = useLocale();

  return (
    <aside className="resource-rail">
      <div className="workspace-rail-head">
        <span className="workspace-rail-eyebrow">RESOURCE</span>
        <h2>{t("resource.segments.aria")}</h2>
      </div>
      <div
        className="resource-segments resource-segments-vertical"
        role="tablist"
        aria-label={t("resource.segments.aria")}
        aria-orientation="vertical"
      >
        {SEGMENTS.map((id) => {
          const Icon = SEGMENT_ICONS[id];
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`resource-tab-${id}`}
              data-resource-segment={id}
              aria-selected={segment === id}
              aria-controls={`resource-panel-${id}`}
              tabIndex={segment === id ? 0 : -1}
              className={`resource-segment${segment === id ? " active" : ""}`}
              onClick={() => onSelect(id)}
              onKeyDown={onKeyDown}
            >
              <Icon size={14} aria-hidden="true" />
              {t(SEGMENT_LABELS[id])}
            </button>
          );
        })}
      </div>
      <p className="resource-rail-note">
        概览每 10 秒采样、最多 30 点；切换到其他分区或隐藏页面即停止，不用旧读数冒充当前值。
      </p>
    </aside>
  );
}
