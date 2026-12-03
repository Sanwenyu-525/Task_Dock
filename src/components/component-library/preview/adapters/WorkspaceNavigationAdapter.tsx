//! WorkspaceNavigation 受控预览：真实导航组件 + 演示 Profile/分组；
//! 切换只改本地状态，不读写项目布局或上下文。

import { useState } from "react";

import WorkspaceNavigation from "../../../../workbench/WorkspaceNavigation";
import type {
  WorkspaceNavGroupView,
  WorkspaceProfile,
  WorkspaceModule,
  WorkspaceModuleId,
} from "../../../../workspace/workspaceProfiles";
import type { PreviewAdapterProps } from "../types";
import "../../../../workbench/immersiveWorkspace.css";

const MODULES: WorkspaceModule[] = [
  { id: "overview", label: "概览" },
  { id: "characters", label: "人物" },
  { id: "worldview", label: "世界观" },
  { id: "timeline", label: "故事时间线" },
  { id: "manuscript", label: "正文" },
  { id: "settings", label: "设置" },
];

const GROUPS: WorkspaceNavGroupView[] = [
  {
    id: "story",
    label: "故事设定",
    modules: [MODULES[1], MODULES[2], MODULES[3]],
    defaultModule: "characters",
  },
  {
    id: "writing",
    label: "写作与交付",
    modules: [MODULES[0], MODULES[4], MODULES[5]],
    defaultModule: "manuscript",
  },
];

const PROFILE: WorkspaceProfile = {
  kind: "novel",
  label: "小说工作空间",
  icon: "book-open",
  modules: MODULES,
  navGroups: GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    modules: group.modules.map((module) => module.id),
  })),
  defaultModule: "overview",
  homeCards: [],
  capabilities: [],
  recommendedTools: [],
};

export default function WorkspaceNavigationAdapter({ props, log }: PreviewAdapterProps) {
  const [collapsed, setCollapsed] = useState(Boolean(props.initialCollapsed));
  const [activeGroupId, setActiveGroupId] = useState<string>(
    String(props.initialGroup ?? "story"),
  );
  const [activeModule, setActiveModule] = useState<WorkspaceModuleId>(
    String(props.initialModule ?? "characters") as WorkspaceModuleId,
  );
  const activeGroup = GROUPS.find((group) => group.id === activeGroupId) ?? null;

  return (
    <div className="cl-workspace-nav-preview-host">
      <WorkspaceNavigation
        profile={PROFILE}
        modules={MODULES}
        activeModule={activeModule}
        groupedNav
        navGroups={GROUPS}
        activeGroup={activeGroup}
        navStatus="ready"
        onSelectModule={(module) => {
          setActiveModule(module);
          log(`演示操作：切换到模块 ${module}`);
        }}
        onSelectGroup={async (group) => {
          setActiveGroupId(group.id);
          setActiveModule(group.defaultModule);
          log(`演示操作：切换到分组 ${group.label}`);
          return true;
        }}
        onOpenLayoutEditor={() => log("演示操作：打开布局编辑器（已拦截）")}
        collapsed={collapsed}
        onToggleCollapsed={() => {
          setCollapsed((value) => !value);
          log(`演示操作：${collapsed ? "展开" : "收起"}导航`);
        }}
      />
      <p className="cl-muted">真实 WorkspaceNavigation；演示 Profile 为小说工作空间，不写项目布局。</p>
    </div>
  );
}
