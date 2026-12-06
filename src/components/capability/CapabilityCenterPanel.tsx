//! 知识与 AI 能力中心：统一工作台页面。
//!
//! 五个子页共享同一页面骨架，但各自持有数据与操作状态：
//! 知识库 / Skill / MCP / 上下文 / 能力配方。
//!
//! 生命周期（v118）：
//! - 首次进入某 Tab 才挂载对应工作台（按需加载，不预渲染全部业务）；
//! - 访问过的 Tab 保活（`hidden` 隐藏而非卸载），保留筛选、草稿与滚动等必要状态；
//! - 非激活 Tab 不挂载新轮询、不触发重任务；各工作台自身不得在后台定时刷新；
//! - 不再渲染「Agent 迁移」横幅或重复跳转提示。

import { useEffect, useState } from "react";
import {
  BookOpen,
  BrainCircuit,
  Layers3,
  LibraryBig,
  Plug,
  Workflow,
} from "lucide-react";
import { useWorkbenchPageActive } from "../../lib/windowHost";
import WorkbenchPageHeader from "../../workbench/WorkbenchPageHeader";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import KnowledgeSection from "./KnowledgeSection";
import SkillsSection from "./SkillsSection";
import McpServersSection from "./McpServersSection";
import ContextSection from "./ContextSection";
import RecipesSection from "./RecipesSection";
import { SectionTabs } from "../ui";
import "./capability.css";

/**
 * 能力中心只保留**全局可复用能力资源**：知识库 / Skill / MCP / 上下文 / 配方。
 * 「Agent 接入与授权」属于 Agent 页面，此处不再重复迁移提示。
 */
type SectionId = "knowledge" | "skills" | "mcp" | "context" | "recipes";

const SECTIONS: readonly { id: SectionId; labelKey: MessageKey; icon: typeof BookOpen }[] = [
  { id: "knowledge", labelKey: "cap.tab.knowledge", icon: BookOpen },
  { id: "skills", labelKey: "cap.tab.skills", icon: Layers3 },
  { id: "mcp", labelKey: "cap.tab.mcp", icon: Plug },
  { id: "context", labelKey: "cap.tab.context", icon: LibraryBig },
  { id: "recipes", labelKey: "cap.tab.recipes", icon: Workflow },
];

export default function CapabilityCenterPanel() {
  const { t } = useLocale();
  const [section, setSection] = useState<SectionId>("knowledge");
  // 已访问过的 Tab 才挂载；首次进入知识库，其余在用户点击时按需加载。
  const [visited, setVisited] = useState<ReadonlySet<SectionId>>(
    () => new Set<SectionId>(["knowledge"]),
  );
  useEffect(() => {
    setVisited((prev) => (prev.has(section) ? prev : new Set([...prev, section])));
  }, [section]);

  const pageActive = useWorkbenchPageActive() ?? true;
  const renderSection = (id: SectionId) => {
    const active = pageActive && id === section;
    switch (id) {
      case "knowledge":
        return <KnowledgeSection active={active} />;
      case "skills":
        return <SkillsSection active={active} />;
      case "mcp":
        return <McpServersSection active={active} />;
      case "context":
        return <ContextSection active={active} />;
      case "recipes":
        return <RecipesSection active={active} />;
    }
  };

  return (
    <div className="capability-panel">
      <div className="cap-page-heading">
        <WorkbenchPageHeader
          icon={BrainCircuit}
          title={t("cap.title")}
          subtitle={t("cap.subtitle")}
        />
        <div className="cap-panel-head">
          <SectionTabs
            items={SECTIONS.map((item) => ({ id: item.id, label: t(item.labelKey), icon: item.icon }))}
            activeId={section}
            onChange={setSection}
            aria-label={t("cap.title")}
            idPrefix="cap"
          />
        </div>
      </div>
      {SECTIONS.map((item) => {
        if (!visited.has(item.id)) return null;
        const active = item.id === section;
        return (
          <div
            key={item.id}
            className="cap-body"
            id={`cap-panel-${item.id}`}
            role="tabpanel"
            aria-labelledby={`cap-tab-${item.id}`}
            hidden={!active}
            aria-hidden={!active || undefined}
          >
            {renderSection(item.id)}
          </div>
        );
      })}
    </div>
  );
}
