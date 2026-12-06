//! 从 ClipboardGroupDetail 拆出：分组元信息、关联任务入口、整组复制预检提示、
//! 主操作按钮行（复制富文本/文件、逐项粘贴、结束收集、重命名）、重命名内联编辑，
//! 以及「整理与拆分」模式开关。
//! 本区块只做展示与回调分发；不自行发起 IPC。

import {
  CheckSquare, Copy, Files, Link2, ListChecks, Pencil, Play, X,
} from "lucide-react";
import type { ClipboardGroup } from "../../lib/bridge";
import type { CopyPreflight } from "../../lib/clipboardUi";
import { formatBytes, groupFamily, groupModeLabel, groupStatusLabel } from "../../lib/clipboardUi";
import type { LinkTask } from "./types";

export interface ClipboardGroupMetaActionsProps {
  group: ClipboardGroup;
  preflight: CopyPreflight;
  busy: string | null;
  tidy: boolean;
  renaming: boolean;
  nameInput: string;
  linkTask: LinkTask;
  onLinkGroup: () => void;
  onCopyRich: () => void;
  onCopyFiles: () => void;
  onOpenPaste: () => void;
  onCloseGroup: () => void;
  onToggleRename: () => void;
  onRenameInputChange: (value: string) => void;
  onRename: () => void;
  onCancelRename: () => void;
  onToggleTidy: () => void;
}

export default function ClipboardGroupMetaActions({
  group,
  preflight,
  busy,
  tidy,
  renaming,
  nameInput,
  linkTask,
  onLinkGroup,
  onCopyRich,
  onCopyFiles,
  onOpenPaste,
  onCloseGroup,
  onToggleRename,
  onRenameInputChange,
  onRename,
  onCancelRename,
  onToggleTidy,
}: ClipboardGroupMetaActionsProps) {
  const imageGroup = groupFamily(group) === "image";
  const copyRichButton = (
    <button
      className="btn sm"
      onClick={onCopyRich}
      disabled={busy !== null}
      data-tip="按分组顺序复制为富文本，目标应用需要支持粘贴富文本图片"
    >
      <Copy size={11} /> 复制富文本
    </button>
  );
  const copyFilesButton = (
    <button
      className="btn sm"
      onClick={onCopyFiles}
      disabled={busy !== null}
      data-tip={imageGroup ? "以图片文件复制整组，可在支持附件粘贴的应用中使用" : "把文件与原图作为文件列表复制"}
    >
      <Files size={11} /> {imageGroup ? "复制整组图片" : "复制文件"}
    </button>
  );

  return (
    <>
      <div className="clip-detail-meta">
        <span className={`clip-badge ${group.status === "collecting" ? "live" : ""}`}>
          {groupStatusLabel(group.status)}
        </span>
        <span>{groupModeLabel(group.mode)}分组</span>
        <span>{group.item_count} 项 / {group.image_count} 张图片</span>
        <span>更新 {group.updated_at.slice(0, 16).replace("T", " ")}</span>
      </div>

      {linkTask && (
        <button className="btn sm primary clip-link-current" onClick={onLinkGroup}>
          <Link2 size={11} /> 关联到任务「{linkTask.title}」
        </button>
      )}

      {preflight.warnings.length > 0 && (
        <div className="clip-hint clip-copy-preflight" aria-label="整组复制预检">
          富文本预检 · 整组 {group.item_count} 项 · 总计 {formatBytes(preflight.totalBytes)}。
          {preflight.warnings.join("；")}。
        </div>
      )}

      <div className="clip-group-actions">
        {imageGroup ? copyFilesButton : copyRichButton}
        {imageGroup ? copyRichButton : copyFilesButton}
        <button className="btn sm" onClick={onOpenPaste} disabled={busy !== null || group.items.length === 0}>
          <Play size={11} /> 逐项粘贴
        </button>
        {group.status === "collecting" && (
          <button className="btn sm" onClick={onCloseGroup} disabled={busy !== null}>
            <CheckSquare size={11} /> 结束收集
          </button>
        )}
        <button className="btn sm" onClick={onToggleRename} disabled={busy !== null}>
          <Pencil size={11} /> 重命名
        </button>
      </div>

      {renaming && (
        <div className="clip-inline-edit">
          <input
            value={nameInput}
            onChange={(e) => onRenameInputChange(e.target.value)}
            placeholder="分组名称"
            aria-label="分组名称"
            maxLength={80}
          />
          <button className="btn sm primary" onClick={onRename} disabled={!nameInput.trim() || busy !== null}>
            保存
          </button>
          <button className="icon-btn sm" onClick={onCancelRename} data-tip="取消" aria-label="取消重命名">
            <X size={12} />
          </button>
        </div>
      )}

      <div className="clip-block-head">
        <span>分组内容（按顺序）</span>
        <button
          className={`btn sm ${tidy ? "primary" : ""}`}
          aria-pressed={tidy}
          disabled={group.items.length === 0}
          data-tip={tidy ? "收起拆分与排序操作" : "显示勾选拆分与上移/下移"}
          onClick={onToggleTidy}
        >
          <ListChecks size={11} /> 整理与拆分
        </button>
      </div>
    </>
  );
}
