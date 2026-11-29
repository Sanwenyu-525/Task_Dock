//! 文件信息头部（弹窗与右侧检查器共用的唯一实现）。
//!
//! 展示顺序固定：类型图标 → 完整文件名（超长截断 + 悬停全文）→ 类型标签 →
//! 扩展名 → 大小 / 修改时间 / 所在目录。图标与标签颜色来自 `fileVisuals`
//! 的 tone，不再让所有类型共用同一种灰色。

import type { FsEntry } from "../../../lib/bridge";
import { formatModified, formatSize } from "../../../lib/filesWorkspace/fileMeta";
import { extOf, isMarkdownExt } from "./previewKind";
import { fileVisual } from "./fileVisuals";

export interface FileInfoHeaderProps {
  entry: FsEntry;
  path: string;
  variant?: "dialog" | "panel";
  /** 所在目录（弹窗显示；面板在标题下方显示完整路径）。 */
  dir?: string;
}

export default function FileInfoHeader({ entry, path, variant = "dialog", dir }: FileInfoHeaderProps) {
  const visual = fileVisual(entry);
  const ext = extOf(entry.name);
  const folder = entry.kind === "dir";
  /* Markdown 统一显示可读类型名；其他类型继续复用 fileVisuals 的标签。 */
  const typeLabel = isMarkdownExt(ext) ? "Markdown" : visual.label;
  return (
    <div className="fw-file-head" data-tone={visual.tone} data-variant={variant}>
      <span className="fw-file-head-icon" aria-hidden="true">
        <visual.Icon size={variant === "panel" ? 16 : 20} strokeWidth={1.7} />
      </span>
      <div className="fw-file-head-main">
        <div className="fw-file-head-title">
          <span className="fw-file-head-name" title={entry.name}>
            {entry.name}
          </span>
        </div>
        <div className="fw-file-head-meta">
          {/* 第二层：类型/扩展名 · 大小 · 修改时间。类型与扩展名合并成一枚紧凑标识，
              不再各占一个 pill，把宽度留给文件名。 */}
          <span className="fw-file-head-facts">
            <span className="fw-file-head-kind">
              <span>{typeLabel}</span>
              {!folder && ext && typeLabel.toUpperCase() !== ext.toUpperCase() ? (
                <span className="fw-file-head-ext"> · .{ext}</span>
              ) : null}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatSize(entry.size)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatModified(entry.modifiedMs)}</span>
            {variant === "dialog" && dir ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="fw-file-head-dir" title={dir}>
                  {dir}
                </span>
              </>
            ) : null}
          </span>
          {/* 第三层：路径独占一行，悬停看全文；长文件名不会再被路径挤断。 */}
          {variant === "panel" ? (
            <span className="fw-file-head-path" title={path}>
              {path}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
