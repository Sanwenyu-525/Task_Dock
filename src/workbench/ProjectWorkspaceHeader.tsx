//! 项目工作空间的页头（项目名 / 类型与状态 / 目标与工作目录 / 开发工作台入口）
//! 与只读提示条（已归档、读取失败）。纯展示组件：不持有状态、不发 IPC，
//! 归档判断、错误重试与导航仍由 ProjectWorkspacePanel 壳层负责。

import { AlertCircle, ArrowUpRight, FolderOpen } from "lucide-react";

import type { WorkspaceProject } from "../lib/bridge";
import { workspaceProfileIcon } from "../workspace/workspaceProfileIcons";
import type { WorkspaceProfile } from "../workspace/workspaceProfiles";
import WorkbenchPageHeader from "./WorkbenchPageHeader";

export interface ProjectWorkspaceHeaderProps {
  project: WorkspaceProject;
  profile: WorkspaceProfile;
  itemsCount: number;
  linksCount: number;
  archived: boolean;
  loadError: string | null;
  onReload: () => void;
  onNavigateWorkbench: () => void;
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
}: ProjectWorkspaceHeaderProps) {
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
          </>
        }
        subtitle={
          profile.kind === "development" ? (
            <span className="d1-hero-meta">
              <span className="d1-hero-goal" data-tip={project.note || undefined}>
                {project.note ? `目标：${project.note}` : "目标：未填写（可在「设置」补充项目概要）"}
              </span>
              <span className="d1-hero-split" aria-hidden="true" />
              <span className="d1-hero-path">
                <FolderOpen size={13} aria-hidden="true" />
                <span className="d1-hero-path-text" data-tip={project.rootPath || undefined}>
                  工作目录：{project.rootPath || "未设置"}
                </span>
              </span>
            </span>
          ) : (
            <>
              事项 {itemsCount} · 关联任务 {linksCount}
              {project.rootPath ? (
                <>
                  {" · 根目录 "}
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
        actions={
          project.devProjectId ? (
            <button className="ws-btn" onClick={onNavigateWorkbench}>
              <ArrowUpRight size={12} /> 开发工作台
            </button>
          ) : null
        }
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
