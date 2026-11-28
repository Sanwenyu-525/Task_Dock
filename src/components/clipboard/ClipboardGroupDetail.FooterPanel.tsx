//! 从 ClipboardGroupDetail 拆出：任务/工作区/项目关联栏、导出给 Agent 面板，
//! 以及末尾的危险操作区（删除分组及内容）。
//! 本区块只做展示与回调分发；不自行发起 IPC。

import { Trash2 } from "lucide-react";
import type { ClipboardGroup } from "../../lib/bridge";
import AgentExportPanel from "./AgentExportPanel";
import ProjectLinkBar from "./ProjectLinkBar";
import TaskLinkBar from "./TaskLinkBar";
import WorkspaceLinkBar from "./WorkspaceLinkBar";
import type { LinkTask } from "./types";

export interface ClipboardGroupFooterPanelProps {
  group: ClipboardGroup;
  linkTask: LinkTask;
  onDeleteAll: () => void;
}

export default function ClipboardGroupFooterPanel({
  group,
  linkTask,
  onDeleteAll,
}: ClipboardGroupFooterPanelProps) {
  return (
    <>
      <TaskLinkBar targetType="group" targetId={group.id} />
      <WorkspaceLinkBar targetType="group" targetId={group.id} />
      <ProjectLinkBar targetType="group" targetId={group.id} />
      <AgentExportPanel targetType="group" targetId={group.id} taskId={linkTask?.id ?? null} />

      {/* 危险操作紧跟在「导出给 Agent」之后，与说明同一行；不单独占满整行。 */}
      <div className="clip-danger-zone">
        <button className="btn sm danger" onClick={onDeleteAll}>
          <Trash2 size={11} /> 删除分组及内容
        </button>
        <span className="clip-danger-note">
          删除分组默认保留历史；「删除分组及内容」只删未被引用的条目。
        </span>
      </div>
    </>
  );
}
