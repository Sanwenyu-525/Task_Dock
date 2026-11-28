//! 从 AgentExportPanel 拆出：导出成功后的本地文件包结果卡片
//! （目录 / Markdown 路径 / 文件汇总 / 告警）。
//! 只做展示与复制回调分发；不自行发起 IPC。

import { CircleCheck, Copy } from "lucide-react";
import type { ExportPackage } from "../../lib/bridge";

export interface AgentExportResultCardProps {
  pkg: ExportPackage;
  onCopy: (path: string) => void;
}

export default function AgentExportResultCard({
  pkg,
  onCopy,
}: AgentExportResultCardProps) {
  return (
    <div className="clip-export-result" role="status">
      <div className="clip-export-title">
        <CircleCheck size={12} aria-hidden="true" /> 已生成本地文件包（未发送）
      </div>
      <div className="clip-export-line">
        <span className="clip-export-key">导出目录</span>
        <code>{pkg.dir}</code>
        <button
          type="button"
          className="icon-btn sm"
          data-tip="复制目录"
          aria-label="复制导出目录"
          onClick={() => onCopy(pkg.dir)}
        >
          <Copy size={11} aria-hidden="true" />
        </button>
      </div>
      <div className="clip-export-line">
        <span className="clip-export-key">Markdown</span>
        <code>{pkg.markdown_path}</code>
        <button
          type="button"
          className="icon-btn sm"
          data-tip="复制路径"
          aria-label="复制 Markdown 路径"
          onClick={() => onCopy(pkg.markdown_path)}
        >
          <Copy size={11} aria-hidden="true" />
        </button>
      </div>
      <div className="clip-export-meta">
        {pkg.summary}（{pkg.files.length} 个文件）
      </div>
      {pkg.warnings.length > 0 && (
        <div className="clip-export-warn">{pkg.warnings.join("；")}</div>
      )}
    </div>
  );
}
