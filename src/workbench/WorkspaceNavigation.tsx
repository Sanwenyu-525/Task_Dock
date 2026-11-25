//! 沉浸模式专属导航（沉浸式工作空间 P0 / ADR-0013）。
//!
//! 纯 UI：只把 Panel 已经算好的模块视图模型渲染成纵向侧栏。
//! 不持有 activeModule、不读写项目布局、不调用 context.saveModule ——
//! 模块/分组切换一律回到 `ProjectWorkspacePanel.switchModule` / `switchGroup`，
//! 因此正文 flush、模块落库和异步点击序号仍然只有一条事务链。

import { Settings2 } from "lucide-react";
import SectionNavigation from "../components/ui/SectionNavigation";
import type {
  WorkspaceModule,
  WorkspaceModuleId,
  WorkspaceNavGroupView,
  WorkspaceProfile,
} from "../workspace/workspaceProfiles";
import { workspaceProfileIcon } from "../workspace/workspaceProfileIcons";
import {
  workspaceModuleIcon,
  workspaceNavGroupIcon,
} from "./workspaceModuleIcons";

export interface WorkspaceNavigationProps {
  profile: WorkspaceProfile;
  /** 已按 moduleOrder + hiddenModules 解析出的可见模块。 */
  modules: WorkspaceModule[];
  activeModule: WorkspaceModuleId;
  /** 该 Profile 是否声明展示层分组（当前只有小说）。 */
  groupedNav: boolean;
  navGroups: WorkspaceNavGroupView[];
  activeGroup: WorkspaceNavGroupView | null;
  onSelectModule: (module: WorkspaceModuleId) => void;
  onSelectGroup: (group: WorkspaceNavGroupView) => void;
  /** 布局编辑器入口（与 Global 模式同一个 ProjectLayoutEditor）。 */
  onOpenLayoutEditor: () => void;
}

export default function WorkspaceNavigation({
  profile,
  modules,
  activeModule,
  groupedNav,
  navGroups,
  activeGroup,
  onSelectModule,
  onSelectGroup,
  onOpenLayoutEditor,
}: WorkspaceNavigationProps) {
  const ProfileIcon = workspaceProfileIcon(profile.icon);

  return (
    <aside className="ws-nav" aria-label="项目专属导航">
      <header className="ws-nav-head">
        <span className="ws-nav-head-icon" aria-hidden="true">
          <ProfileIcon size={16} strokeWidth={1.8} />
        </span>
        <span className="ws-nav-head-label">{profile.label}工作空间</span>
      </header>

      <div className="ws-nav-body">
        {groupedNav ? (
          <nav className="ws-nav-groups" aria-label="工作空间分组">
            {navGroups.map((group) => {
              const GroupIcon = workspaceNavGroupIcon(group.id);
              const groupActive = group.id === activeGroup?.id;
              return (
                <div key={group.id} className="ws-nav-group" data-active={groupActive ? "true" : undefined}>
                  <button
                    type="button"
                    className="ws-nav-group-btn"
                    aria-current={groupActive ? "page" : undefined}
                    data-nav-group={group.id}
                    onClick={() => onSelectGroup(group)}
                  >
                    {GroupIcon ? (
                      <GroupIcon size={14} strokeWidth={1.8} className="ws-nav-icon" aria-hidden="true" />
                    ) : null}
                    <span className="ws-nav-text">{group.label}</span>
                  </button>
                  {groupActive && group.modules.length > 1 && (
                    <SectionNavigation
                      items={group.modules.map((module) => ({
                        id: module.id,
                        label: module.label,
                        icon: workspaceModuleIcon(module.id) ?? undefined,
                      }))}
                      activeId={activeModule}
                      onSelect={(id) => onSelectModule(id as WorkspaceModuleId)}
                      aria-label={`${group.label}子模块`}
                      size="sm"
                      orientation="vertical"
                      className="ws-nav-sub"
                    />
                  )}
                </div>
              );
            })}
          </nav>
        ) : (
          <SectionNavigation
            items={modules.map((module) => ({
              id: module.id,
              label: module.label,
              icon: workspaceModuleIcon(module.id) ?? undefined,
            }))}
            activeId={activeModule}
            onSelect={(id) => onSelectModule(id as WorkspaceModuleId)}
            aria-label={`${profile.label}工作空间模块`}
            orientation="vertical"
            className="ws-nav-list"
          />
        )}
      </div>

      <footer className="ws-nav-foot">
        <button
          type="button"
          className="ws-btn ws-btn-quiet ws-nav-layout"
          aria-label="编辑模块布局"
          data-tip="排序 / 显隐（按项目保存）"
          onClick={onOpenLayoutEditor}
        >
          <Settings2 size={13} aria-hidden="true" />
          导航布局
        </button>
      </footer>
    </aside>
  );
}
