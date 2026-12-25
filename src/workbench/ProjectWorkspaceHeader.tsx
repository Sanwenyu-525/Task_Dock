//! 项目工作空间的页头（项目名 / 类型与状态 / 描述与工作目录 / 开发工作台入口）
//! 与只读提示条（已归档、读取失败）。纯展示组件：不持有状态、不发 IPC，
//! 归档判断、错误重试与导航仍由 ProjectWorkspacePanel 壳层负责。

import { useEffect, useState, type ReactNode, type Ref } from "react";
import { AlertCircle, ArrowUpRight, FolderOpen, MoreHorizontal, Settings } from "lucide-react";

import DropdownMenu from "../components/ui/DropdownMenu";
import type { WorkspaceProject } from "../lib/bridge";
import { workspaceProfileIcon } from "../workspace/workspaceProfileIcons";
import type { WorkspaceProfile } from "../workspace/workspaceProfiles";
import WorkbenchPageHeader from "./WorkbenchPageHeader";

/** 页头项目级操作在窄窗口收进「更多」菜单，避免按钮无限换行。 */
const PROJECT_ACTIONS_COMPACT_BELOW = 900;

export interface ProjectWorkspaceHeaderProps {
  project: WorkspaceProject;
  profile: WorkspaceProfile;
  itemsCount: number;
  linksCount: number;
  archived: boolean;
  loadError: string | null;
  onReload: () => void;
  onNavigateWorkbench: () => void;
  /** 项目级设置入口：仅小说工作台页头使用，不改变其他工作空间的页头。 */
  onOpenSettings?: () => void;
  /** 已设置根目录时的真实打开入口。 */
  onOpenRootFolder?: () => void;
  /** 研发项目工作目录：在当前模块打开目录选择器。 */
  onEditRootFolder?: () => void;
  /** 可选模块操作位置，紧跟类型和项目状态。 */
  metaActionHostRef?: Ref<HTMLDivElement>;
  /** 是否在页头右侧渲染「开发工作台」入口（开发空间按原型移入仓库模块抬头，默认保留原行为）。 */
  showDevWorkbenchAction?: boolean;
}

export default function ProjectWorkspaceHeader({
  project,
  profile,
  itemsCount,
  linksCount,
  archived,
  loadError,
  onReload,
  onNavigateWorkbench,
  onOpenSettings,
  onOpenRootFolder,
  onEditRootFolder,
  metaActionHostRef,
  showDevWorkbenchAction = true,
}: ProjectWorkspaceHeaderProps) {
  const [compactActions, setCompactActions] = useState(false);

  useEffect(() => {
    const read = () => setCompactActions(window.innerWidth <= PROJECT_ACTIONS_COMPACT_BELOW);
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);

  const rootState: "missing" | "available" | "invalid" = !project.rootPath
    ? "missing"
    : project.rootExists
      ? "available"
      : "invalid";
  const rootAction: ReactNode =
    rootState === "available" && onOpenRootFolder ? (
      <button
        type="button"
        className="ws-btn"
        data-tip={project.rootPath}
        onClick={onOpenRootFolder}
      >
        <FolderOpen size={12} /> 打开根目录
      </button>
    ) : onOpenSettings ? (
      <button type="button" className="ws-btn" onClick={onOpenSettings}>
        <FolderOpen size={12} /> {rootState === "invalid" ? "重新设置根目录" : "设置根目录"}
      </button>
    ) : null;
  const settingsAction: ReactNode = onOpenSettings ? (
    <button
      type="button"
      className="ws-btn ws-btn-quiet"
      aria-label="打开项目设置"
      onClick={onOpenSettings}
    >
      <Settings size={12} /> 项目设置
    </button>
  ) : null;
  const hasSecondarySettings = rootState === "available" && Boolean(settingsAction);
  const projectActions =
    profile.kind === "novel" ? (
      <div
        className="wb-header-project-actions"
        data-compact={compactActions ? "true" : undefined}
        data-root-state={rootState}
      >
        {rootAction}
        {hasSecondarySettings && !compactActions ? settingsAction : null}
        {hasSecondarySettings && compactActions ? (
          <DropdownMenu
            menuLabel="更多项目操作"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="ws-btn ws-btn-quiet"
                aria-label="更多项目操作"
                aria-haspopup="menu"
                aria-expanded={expanded}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <MoreHorizontal size={12} /> 更多
              </button>
            )}
            items={[
              {
                key: "project-settings",
                label: "项目设置",
                icon: <Settings size={13} aria-hidden="true" />,
                onSelect: onOpenSettings,
              },
            ]}
          />
        ) : null}
      </div>
    ) : project.devProjectId && !metaActionHostRef && showDevWorkbenchAction ? (
      <button type="button" className="ws-btn" onClick={onNavigateWorkbench}>
        <ArrowUpRight size={12} /> 开发工作台
      </button>
    ) : null;

  return (
    <>
      {/* 项目页头（2026-11-15 统一为 WorkbenchPageHeader）：项目名作标题、
          登记信息作副标题、类型与状态作 meta，避免「页面标题 + 项目名」两层大标题。 */}
      <WorkbenchPageHeader
        icon={workspaceProfileIcon(profile.icon)}
        title={project.name}
        meta={
          <>
            <span className="ws-badge ws-badge-soft">{profile.label}</span>
            <span className={`ws-badge ws-badge-${project.status === "archived" ? "planned" : "available"}`}>
              {project.status === "archived" ? "已归档" : "进行中"}
            </span>
            {metaActionHostRef && <div ref={metaActionHostRef} className="wb-ph-meta-action-host" />}
          </>
        }
        subtitle={
          profile.kind === "development" ? (
            <span className="d1-hero-meta">
              {onEditRootFolder && !archived && project.status !== "archived" ? (
                <button type="button" className="btn ghost small d1-hero-path"
                  aria-label="更换项目工作目录" data-tip="更换工作目录（选择后需保存）" onClick={onEditRootFolder}>
                  <span className="d1-hero-k">
                    <FolderOpen size={11} aria-hidden="true" />
                    工作目录
                  </span>
                  <span className="d1-hero-path-text">{project.rootPath || "未设置"}</span>
                </button>
              ) : (
                <span className="d1-hero-path">
                  <span className="d1-hero-k">
                    <FolderOpen size={11} aria-hidden="true" />
                    工作目录
                  </span>
                  <span className="d1-hero-path-text" data-tip={project.rootPath || undefined}>
                    {project.rootPath || "未设置"}
                  </span>
                </span>
              )}
            </span>
          ) : (
            <>
              事项 {itemsCount} · 关联任务 {linksCount}
              {rootState === "available" ? (
                <>
                  {" · 根目录 "}
                  <span className="ws-header-path" data-tip={project.rootPath}>
                    {project.rootPath}
                  </span>
                </>
              ) : rootState === "invalid" ? (
                <>
                  {" · 根目录不存在 "}
                  <span className="ws-header-path" data-tip={project.rootPath}>
                    {project.rootPath}
                  </span>
                </>
              ) : (
                " · 未设置根目录"
              )}
            </>
          )
        }
        actions={projectActions}
      />
      {archived && (
        <div className="ws-notice" data-tone="info">
          该项目已归档，事项、任务关联和项目信息只读；恢复为进行中后可继续修改与日常使用。
        </div>
      )}
      {loadError && (
        <div className="ws-notice" data-tone="error" role="alert">
          <AlertCircle size={13} />
          <span>读取项目数据失败：{loadError}</span>
          <button className="ws-btn" onClick={onReload}>重试</button>
        </div>
      )}
    </>
  );
}
