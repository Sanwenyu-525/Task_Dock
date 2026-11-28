//! 项目工作空间的空态（尚无项目）：页头 + 引导文案 + 新建项目入口。
//! 只负责展示，创建流程与项目列表状态仍由 ProjectWorkspacePanel / shell 持有。

import { FolderKanban, Plus } from "lucide-react";

import WorkbenchPageHeader from "./WorkbenchPageHeader";

export interface ProjectWorkspaceEmptyProps {
  onCreateProject: () => void;
}

export default function ProjectWorkspaceEmpty({ onCreateProject }: ProjectWorkspaceEmptyProps) {
  return (
    <section className="wb-project wb-project-empty ui-page-frame" aria-label="项目工作空间">
      <WorkbenchPageHeader
        icon={FolderKanban}
        title="项目工作空间"
        subtitle="项目只用于组织专业模块（开发 / 游戏 / AI 漫剧 / 小说 / 通用）"
      />
      <div className="wb-empty-state">
        <span className="wb-empty-icon" aria-hidden="true">
          <FolderKanban size={24} />
        </span>
        <h3 className="wb-empty-title">还没有工作空间项目</h3>
        <p className="wb-empty-desc">
          项目只用于把开发、游戏、AI 漫剧、小说等专业模块组织在一起。任务、Agent、收集与暂存、剪贴板、开发工作台都不需要项目即可使用。
        </p>
        <div className="wb-empty-actions">
          <button className="ws-btn ws-btn-primary" onClick={onCreateProject}>
            <Plus size={12} /> 新建项目
          </button>
        </div>
      </div>
    </section>
  );
}
