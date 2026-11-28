//! 剪贴板 → Agent 本地导入包：只写本地文件，不自动上传/发送。
//!
//! 信息架构（默认轻量）：
//! - 收起只显示「导出给 Agent…」；
//! - 展开后：简短说明 → 导出说明 → 导出本地文件包 → 导出结果 → Agent 兼容信息；
//! - Agent 列表只在「Agent 兼容信息」展开时探测，列表行只显示名称 + 一个主要状态 + 详情箭头，
//!   能力细节在单项展开后展示，避免把「窗口可用」误读成「能直接发送」。
//!
//! 拆分说明：纯计算见 AgentExportPanel.compute.ts；导出结果卡片见 AgentExportPanel.ResultCard.tsx；
//! 状态与异步生命周期见 AgentExportPanel.useExport.ts；Agent 兼容信息区块见 AgentExportPanel.CompatSection.tsx。

import { AlertCircle, FolderOutput, RefreshCw } from "lucide-react";
import AgentIcon from "../ui/AgentIcon";
import CollapsibleSection from "../ui/CollapsibleSection";
import { ConfirmDialog } from "../ui/Dialog";
import AgentExportCompatSection from "./AgentExportPanel.CompatSection";
import { confirmDetail } from "./AgentExportPanel.compute";
import AgentExportResultCard from "./AgentExportPanel.ResultCard";
import { useExportPanel } from "./AgentExportPanel.useExport";

export interface AgentExportPanelProps {
  targetType: "item" | "group";
  targetId: string;
  taskId?: string | null;
}

export default function AgentExportPanel({
  targetType,
  targetId,
  taskId,
}: AgentExportPanelProps) {
  const {
    open,
    noteOpen,
    agentsOpen,
    expandedAgent,
    targets,
    targetsError,
    probing,
    pkg,
    exportError,
    preview,
    previewing,
    busy,
    probedAt,
    probedCached,
    handlePanelToggle,
    handleAgentsToggle,
    loadTargets,
    onExport,
    cancelExport,
    confirmExport,
    onCopyPath,
    setNoteOpen,
    setExpandedAgent,
  } = useExportPanel({ targetType, targetId, taskId });

  const description = taskId
    ? "将当前内容整理为本地文件包，供 Agent 手动导入，不会自动发送。若关联任务存在，将包含其标题与描述。"
    : "将当前内容整理为本地文件包，供 Agent 手动导入，不会自动发送。";

  return (
    <CollapsibleSection
      className="clip-agent-export"
      title="导出给 Agent…"
      icon={<AgentIcon size={12} />}
      description={open ? description : undefined}
      expanded={open}
      onExpandedChange={handlePanelToggle}
    >
      <div className="clip-agent-body">
        <CollapsibleSection
          className="clip-agent-note"
          title="导出说明"
          expanded={noteOpen}
          onExpandedChange={setNoteOpen}
        >
          <ul className="clip-agent-note-list">
            <li>导出包包含 Markdown、图片文件与 manifest.json，只写入本机目录。</li>
            <li>不会自动上传或发送给任何 Agent；请在目标 Agent 中手动附加文件。</li>
            <li>
              桌面粘贴只在分组详情中由用户手动选择窗口后逐项触发；是否被 Agent 接收无法自动验证。
            </li>
          </ul>
        </CollapsibleSection>

        <div className="clip-agent-actions">
          <button
            className="btn sm primary"
            onClick={() => void onExport()}
            disabled={previewing || busy}
            aria-busy={previewing || busy}
          >
            {previewing || busy ? (
              <RefreshCw size={12} className="spin" aria-hidden="true" />
            ) : (
              <FolderOutput size={12} aria-hidden="true" />
            )}{" "}
            {previewing ? "正在准备确认…" : "导出本地文件包"}
          </button>
          <span className="clip-agent-actions-hint">先预览，确认后才写本地文件</span>
        </div>

        {exportError && (
          <div className="clip-agent-error" role="alert">
            <AlertCircle size={12} aria-hidden="true" />
            <span>导出失败：{exportError}</span>
          </div>
        )}

        {pkg && <AgentExportResultCard pkg={pkg} onCopy={onCopyPath} />}

        <AgentExportCompatSection
          targetType={targetType}
          targetId={targetId}
          expanded={agentsOpen}
          onExpandedChange={handleAgentsToggle}
          targets={targets}
          targetsError={targetsError}
          probing={probing}
          probedAt={probedAt}
          probedCached={probedCached}
          expandedAgent={expandedAgent}
          onToggleAgent={setExpandedAgent}
          onRetry={() => void loadTargets(true)}
        />
      </div>
      <ConfirmDialog
        open={preview !== null}
        danger
        title="确认导出给 Agent？"
        confirmLabel="仍要导出"
        busy={busy}
        detail={preview ? confirmDetail(preview) : ""}
        onConfirm={() => void confirmExport()}
        onCancel={cancelExport}
      />
    </CollapsibleSection>
  );
}
