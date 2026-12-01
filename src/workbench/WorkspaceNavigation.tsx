//! 沉浸模式专属导航（沉浸式工作空间 P0 / ADR-0013）。
//!
//! 纯 UI：只把 Panel 已经算好的模块视图模型渲染成纵向侧栏。
//! 不持有 activeModule、不读写项目布局、不调用 context.saveModule ——
//! 模块/分组切换一律回到 `ProjectWorkspacePanel.switchModule` / `switchGroup`，
//! 因此正文 flush、模块落库和异步点击序号仍然只有一条事务链。
//!
//! 状态模型（2026-11-30，UI 治理 01 §13）：
//! - **选中**只属于当前路由的叶子模块：本导航树内唯一 `aria-current="page"`；
//! - 分组容器只用 `data-contains-active` 表达「包含当前页面」，不使用叶子选中底；
//! - **展开**由本地 `expandedGroupId` 独立持有（单开手风琴），路由变化时自动展开，
//!   用户手动收起当前分组后不会被无关重渲染强行打开。
//!
//! 折叠只影响宽度与提示：状态由 Panel 持有并持久化，这里只读 `collapsed`
//! 渲染 `data-collapsed` / `data-tip` / `aria-expanded`，不自行改宽度。

import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
} from "lucide-react";
import SectionNavigation from "../components/ui/SectionNavigation";
import {
  isNavKeyForOrientation,
  nextNavIndex,
} from "../components/ui/sectionNavKeyboard";
import WorkspaceState from "../components/ui/WorkspaceState";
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

/** 导航数据读取阶段：与 Profile 默认导航解耦，加载中仍保留可用入口。 */
export type WorkspaceNavStatus = "loading" | "ready" | "error";

export interface WorkspaceNavigationProps {
  profile: WorkspaceProfile;
  /** 已按 moduleOrder + hiddenModules 解析出的可见模块。 */
  modules: WorkspaceModule[];
  activeModule: WorkspaceModuleId;
  /** 该 Profile 是否声明展示层分组（当前只有小说）。 */
  groupedNav: boolean;
  navGroups: WorkspaceNavGroupView[];
  activeGroup: WorkspaceNavGroupView | null;
  /** 项目上下文读取阶段；error 时仍可渲染 Profile 默认导航作为降级入口。 */
  navStatus: WorkspaceNavStatus;
  navError?: string | null;
  onRetryNav?: () => void;
  onSelectModule: (module: WorkspaceModuleId) => void;
  /**
   * 一级分组切换事务：true = 目标页面已成为当前页面（或本来就在当前组），
   * false = 未保存守卫取消、正文 flush 失败，或请求已被后发切换取代。
   */
  onSelectGroup: (group: WorkspaceNavGroupView) => Promise<boolean>;
  /** 布局编辑器入口（与 Global 模式同一个 ProjectLayoutEditor）。 */
  onOpenLayoutEditor: () => void;
  /** 折叠为图标轨（用户偏好，由 Panel 持久化）。 */
  collapsed: boolean;
  onToggleCollapsed: () => void;
}

export default function WorkspaceNavigation({
  profile,
  modules,
  activeModule,
  groupedNav,
  navGroups,
  activeGroup,
  navStatus,
  navError,
  onRetryNav,
  onSelectModule,
  onSelectGroup,
  onOpenLayoutEditor,
  collapsed,
  onToggleCollapsed,
}: WorkspaceNavigationProps) {
  const ProfileIcon = workspaceProfileIcon(profile.icon);
  // 紧凑态才给提示：展开态名称已完整显示，重复气泡只是噪声。
  const tip = (label: string) => (collapsed ? label : undefined);

  const [expandedGroupId, setExpandedGroupId] = useState<string | null>(() =>
    activeGroup && activeGroup.modules.length > 1 ? activeGroup.id : null,
  );
  /** 已确认（页面真实所在）的展开分组；失败回滚只回到这里，不回到中间乐观态。 */
  const confirmedExpandedRef = useRef<string | null>(
    activeGroup && activeGroup.modules.length > 1 ? activeGroup.id : null,
  );
  /** 最近一次路由确认的分组，用来判断迟到的切换结果是否仍对应当前页面。 */
  const activeGroupRef = useRef<string | null>(activeGroup?.id ?? null);
  /** 分组切换请求序号：迟到的失败/成功不得覆盖后发的切换。 */
  const groupSwitchSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      groupSwitchSeqRef.current += 1;
    };
  }, []);

  // 路由（含刷新恢复、历史导航、moduleRequest、项目切换）变化时，
  // 把当前分组作为新的确认展开态；保证唯一选中的叶子一定可见。
  // 用户手动收起当前分组不改变 activeModule，因此不会被这里重新展开。
  useEffect(() => {
    const next =
      activeGroup && activeGroup.modules.length > 1 ? activeGroup.id : null;
    activeGroupRef.current = activeGroup?.id ?? null;
    confirmedExpandedRef.current = next;
    setExpandedGroupId((current) => (current === next ? current : next));
  }, [activeGroup?.id, activeModule]);

  const commitExpanded = (next: string | null) => {
    confirmedExpandedRef.current = next;
    setExpandedGroupId(next);
  };

  /**
   * 分组事务兜底：`onSelectGroup` 的契约是 `Promise<boolean>`，异常反馈由事务
   * 所有者（ProjectWorkspacePanel 的模块切换链）统一给出。这里只保证任何实现的
   * 意外 rejection 都按「未切换」处理，不留下未处理的 Promise rejection，
   * 也不在导航组件重复实现第二套错误提示。
   */
  const selectGroupSafely = useCallback(
    async (group: WorkspaceNavGroupView): Promise<boolean> => {
      try {
        return await onSelectGroup(group);
      } catch {
        return false;
      }
    },
    [onSelectGroup],
  );

  const handleGroupClick = async (
    group: WorkspaceNavGroupView,
    hasChildren: boolean,
    expanded: boolean,
    groupActive: boolean,
  ) => {
    if (!hasChildren) {
      // 单模块分组本身就是叶子页面：直接走原有切换事务，不参与展开手风琴。
      // 用兜底包装消费 Promise，避免吞异常的 void 调用留下未处理拒绝。
      void selectGroupSafely(group);
      return;
    }

    if (expanded) {
      if (groupActive) {
        // 当前分组已展开：再点只收起，不改路由。
        commitExpanded(null);
        return;
      }
      // 极端情况下非当前分组仍展开：点击进入该组，保留展开态；失败仍回到确认态。
      const seq = ++groupSwitchSeqRef.current;
      const switched = await selectGroupSafely(group);
      if (!mountedRef.current || seq !== groupSwitchSeqRef.current) return;
      if (switched) {
        if (activeGroupRef.current === group.id) {
          confirmedExpandedRef.current = group.id;
        }
      } else {
        setExpandedGroupId(confirmedExpandedRef.current);
      }
      return;
    }

    const seq = ++groupSwitchSeqRef.current;
    // 乐观展开目标分组；是否保留由事务结果决定。切换前的确认态保存在
    // confirmedExpandedRef，失败或取消时恢复到该状态。
    setExpandedGroupId(group.id);

    if (groupActive) {
      // 当前分组被用户手动收起后再点：只展开，不切路由，不产生事务。
      confirmedExpandedRef.current = group.id;
      return;
    }

    const switched = await selectGroupSafely(group);
    if (!mountedRef.current || seq !== groupSwitchSeqRef.current) return;
    if (switched) {
      if (activeGroupRef.current === group.id) {
        confirmedExpandedRef.current = group.id;
      }
    } else {
      // 守卫取消/flush 失败/意外异常：页面仍在原分组，恢复切换确认前的展开状态。
      setExpandedGroupId(confirmedExpandedRef.current);
    }
  };

  const onGroupKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // 子级 SectionNavigation 有自己的键盘处理；只处理真正的一级分组按钮，
    // 避免子项 ↑/↓ 冒泡后同时移动父级焦点。
    const target = event.target as HTMLElement | null;
    if (!target?.closest("[data-nav-group]")) return;
    if (!isNavKeyForOrientation(event.key, "vertical")) return;

    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        "[data-nav-group]:not(:disabled)",
      ),
    );
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = nextNavIndex(event.key, current, items.length);
    if (next < 0) return;
    event.preventDefault();
    items[next]?.focus();
  };

  const hasNavItems = groupedNav
    ? navGroups.some((group) => group.modules.length > 0)
    : modules.length > 0;

  const retryButton = onRetryNav ? (
    <button type="button" className="ws-btn ws-btn-quiet" onClick={onRetryNav}>
      重试
    </button>
  ) : null;

  const emptyAction =
    navStatus === "error" ? (
      retryButton
    ) : (
      <button type="button" className="ws-btn ws-btn-quiet" onClick={onOpenLayoutEditor}>
        打开导航布局
      </button>
    );

  return (
    <aside
      className="ws-nav"
      aria-label="项目专属导航"
      data-collapsed={collapsed ? "true" : undefined}
      data-nav-status={navStatus}
    >
      <header className="ws-nav-head">
        <span className="ws-nav-head-icon" aria-hidden="true">
          <ProfileIcon size={16} strokeWidth={1.8} />
        </span>
        <span className="ws-nav-head-label">{profile.label}工作空间</span>
      </header>

      <div className="ws-nav-body" id="ws-nav-body">
        {!hasNavItems ? (
          <div className="ws-nav-state" data-testid="workspace-nav-state">
            {navStatus === "error" ? (
              <WorkspaceState
                kind="error"
                density="block"
                title="项目工作空间数据读取失败"
                hint={navError || "无法读取项目布局，暂时没有可用的模块入口。"}
                action={emptyAction}
              />
            ) : navStatus === "loading" ? (
              <WorkspaceState
                kind="loading"
                density="block"
                title="正在读取项目数据…"
                hint="项目实例与导航入口读取完成后显示。"
              />
            ) : (
              <WorkspaceState
                kind="no-data"
                density="block"
                title="没有可用的导航入口"
                hint="当前项目布局隐藏了全部模块。打开导航布局，重新显示需要的模块。"
                action={emptyAction}
              />
            )}
          </div>
        ) : (
          <>
            {navStatus === "loading" && (
              <div className="ws-nav-status" data-testid="workspace-nav-loading">
                <WorkspaceState
                  kind="loading"
                  density="inline"
                  title="正在读取项目数据…"
                  hint="已先显示默认入口"
                />
              </div>
            )}
            {navStatus === "error" && (
              <div className="ws-nav-status is-error" data-testid="workspace-nav-error">
                <WorkspaceState
                  kind="error"
                  density="inline"
                  title="项目工作空间数据读取失败"
                  hint={navError || "当前显示的是默认入口"}
                  action={retryButton}
                />
              </div>
            )}

            {groupedNav ? (
              <nav
                className="ws-nav-groups"
                aria-label="工作空间分组"
                onKeyDown={onGroupKeyDown}
              >
                {navGroups.map((group) => {
                  // 解析函数永不返回 null：缺映射时回退默认图标（紧凑态不会出现空白按钮）。
                  const GroupIcon = workspaceNavGroupIcon(group.id);
                  const groupActive = group.id === activeGroup?.id;
                  const hasChildren = group.modules.length > 1;
                  const expanded = hasChildren && expandedGroupId === group.id;

                  return (
                    <div
                      key={group.id}
                      className="ws-nav-group"
                      data-active={groupActive ? "true" : undefined}
                      data-expanded={expanded ? "true" : undefined}
                    >
                      <button
                        type="button"
                        className="ws-nav-group-btn"
                        // 分组容器不是页面：多子项分组不声明 aria-current，
                        // 只通过 data-contains-active 表达「包含当前页面」。
                        aria-current={!hasChildren && groupActive ? "page" : undefined}
                        aria-expanded={hasChildren ? expanded : undefined}
                        aria-controls={
                          hasChildren && expanded ? `ws-nav-sub-${group.id}` : undefined
                        }
                        aria-label={group.label}
                        data-nav-group={group.id}
                        data-contains-active={hasChildren && groupActive ? "true" : undefined}
                        data-leaf-active={!hasChildren && groupActive ? "true" : undefined}
                        data-expanded={hasChildren ? (expanded ? "true" : "false") : undefined}
                        data-tip={tip(group.label)}
                        onClick={() => {
                          void handleGroupClick(
                            group,
                            hasChildren,
                            expanded,
                            groupActive,
                          );
                        }}
                      >
                        <GroupIcon
                          size={collapsed ? 16 : 14}
                          strokeWidth={1.8}
                          className="ws-nav-icon"
                          aria-hidden="true"
                        />
                        <span className="ws-nav-text">{group.label}</span>
                        {hasChildren && (
                          <ChevronRight
                            size={13}
                            strokeWidth={1.9}
                            className="ws-nav-chevron"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                      {expanded && (
                        <SectionNavigation
                          id={`ws-nav-sub-${group.id}`}
                          items={group.modules.map((module) => ({
                            id: module.id,
                            label: module.label,
                            icon: workspaceModuleIcon(module.id),
                            tip: tip(module.label),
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
                  icon: workspaceModuleIcon(module.id),
                  tip: tip(module.label),
                }))}
                activeId={activeModule}
                onSelect={(id) => onSelectModule(id as WorkspaceModuleId)}
                aria-label={`${profile.label}工作空间模块`}
                orientation="vertical"
                className="ws-nav-list"
              />
            )}
          </>
        )}
      </div>

      {/* 底部两段操作固定在侧栏底部：列表再长也只滚动 `.ws-nav-body`。 */}
      <footer className="ws-nav-foot">
        <button
          type="button"
          className="ws-btn ws-btn-quiet ws-nav-layout"
          aria-label="编辑模块布局"
          data-tip="排序 / 显隐（按项目保存）"
          onClick={onOpenLayoutEditor}
        >
          <Settings2 size={13} aria-hidden="true" />
          <span className="ws-nav-text">导航布局</span>
        </button>
        <button
          type="button"
          className="ws-btn ws-btn-quiet ws-nav-collapse"
          aria-label={collapsed ? "展开导航" : "收起导航"}
          aria-expanded={!collapsed}
          aria-controls="ws-nav-body"
          data-tip={collapsed ? "展开导航" : "收起为图标栏"}
          onClick={onToggleCollapsed}
        >
          {collapsed ? (
            <PanelLeftOpen size={14} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={14} aria-hidden="true" />
          )}
        </button>
      </footer>
    </aside>
  );
}
