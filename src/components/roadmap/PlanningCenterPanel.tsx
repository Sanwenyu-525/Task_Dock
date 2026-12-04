//! 规划中心（v0.7）：内置路线图与协作中心两个**系统级**数据源入口。
//!
//! ## 2026-12-01（ADR-0027）职责变化
//! 用户项目的中枢与「我的项目」规划编辑已经迁到项目工作空间的公共
//! 「项目管理」模块（`src/workbench/ProjectManagementPanel.tsx`）。
//! 本页只保留与**当前用户项目无关**的系统级内容：
//!
//! - 内置路线图：Task Dock 自身的功能目录（`lib/featureCatalog.ts` 静态目录），只读，
//!   不受用户项目编辑影响（`FeatureRoadmapPanel` 原样保留）；
//! - 协作中心：独立协作领域（`CollabPanel`）。
//!
//! `PlanningWorkspace` 没有删除，只是换了挂载点：它仍然由项目管理模块的
//! 「目标与计划」子视图渲染，并继续消费 `roadmapFocusRequest` 做对象定位。
//!
//! 保留 roadmap Tab 身份：导航、快捷键（Ctrl+9）与既有用户导航配置不受影响。

import { useEffect, useState } from "react";
import { Milestone } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import ContextHelpButton from "../help/ContextHelpButton";
import FeatureRoadmapPanel from "./FeatureRoadmapPanel";
import CollabPanel from "../collab/CollabPanel";
import { useVisualCollabFocus } from "../visual-workbench/visualTargetNavigation";
import WorkbenchPageHeader from "../../workbench/WorkbenchPageHeader";
import { SectionTabs } from "../ui";
import "./planning-page.css";

type Source = "builtin" | "collab";

export default function PlanningCenterPanel() {
  const [source, setSource] = useState<Source>("builtin");
  const visualFocus = useVisualCollabFocus();
  useEffect(() => {
    if (visualFocus) setSource("collab");
  }, [visualFocus]);
  const { t } = useLocale();
  return (
    <div
      className="planning-panel page-fill"
      data-project-hub-retired="2026-12-01"
      data-adr="0027"
    >
      {/* 页面级页头（2026-11-15 统一）。本页不再承载用户项目中枢：
          ADR-0027 把项目生命周期收敛到项目工作空间的「项目管理」模块。 */}
      <WorkbenchPageHeader
        icon={Milestone}
        title={t("nav.roadmap")}
        subtitle={t("planning.pageSubtitle")}
        actions={<ContextHelpButton articleId="help.workflows.planning-center" />}
      />
      <div className="planning-source-switch">
        <span className="planning-source-label">内容</span>
        <SectionTabs
          items={[
            { id: "builtin", label: "内置路线图" },
            { id: "collab", label: "协作中心" },
          ]}
          activeId={source}
          onChange={(id) => setSource(id as Source)}
          aria-label="系统级路线图与协作"
          idPrefix="planning-source"
        />
      </div>
      <div
        id={`planning-source-panel-${source}`}
        role="tabpanel"
        aria-labelledby={`planning-source-tab-${source}`}
        className="page-fill"
      >
        {source === "builtin" ? <FeatureRoadmapPanel /> : <CollabPanel />}
      </div>
    </div>
  );
}
