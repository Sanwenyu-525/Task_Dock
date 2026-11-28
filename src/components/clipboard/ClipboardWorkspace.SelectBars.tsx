//! 从 ClipboardWorkspace 拆出：列表底部的三条选择操作条——批量管理空态提示条、
//! 已选条目操作条（复制/逐项粘贴/建组/删除）、已选分组操作条（合并）。
//!
//! 纯展示与回调注入：选中态与忙态由父组件传入，本组件不读写 store；
//! DOM 结构、class 名、aria/data-tip 与原实现保持一致。

import { Copy, FolderPlus, ListChecks, Merge, Play, RefreshCw, Trash2, X } from "lucide-react";
import type { ClipboardItem } from "../../lib/bridge";

export interface ClipboardWorkspaceSelectBarsProps {
  section: "items" | "groups";
  detailOpen: boolean;
  batchMode: boolean;
  selectedItems: string[];
  selectedGroups: string[];
  viewItems: ClipboardItem[];
  busy: string | null;
  selectedHasFiles: boolean;
  groupName: string;
  mergeName: string;
  onToggleItemSelection: (id: string) => void;
  onClearSelection: () => void;
  onSetBatchMode: (on: boolean) => void;
  onCopySelectedItems: (mode: "rich" | "files") => void;
  onOpenPasteItems: () => void;
  onGroupNameChange: (value: string) => void;
  onCreateGroup: () => void;
  onDeleteSelectedItems: () => void;
  onMergeGroups: () => void;
  onMergeNameChange: (value: string) => void;
}

export default function ClipboardWorkspaceSelectBars({
  section,
  detailOpen,
  batchMode,
  selectedItems,
  selectedGroups,
  viewItems,
  busy,
  selectedHasFiles,
  groupName,
  mergeName,
  onToggleItemSelection,
  onClearSelection,
  onSetBatchMode,
  onCopySelectedItems,
  onOpenPasteItems,
  onGroupNameChange,
  onCreateGroup,
  onDeleteSelectedItems,
  onMergeGroups,
  onMergeNameChange,
}: ClipboardWorkspaceSelectBarsProps) {
  return (
    <>
      {!detailOpen && section === "items" && batchMode && selectedItems.length === 0 && (
        <div className="clip-selectbar clip-batchbar">
          <span>批量管理：勾选条目后复制、分组或删除</span>
          <button
            className="btn sm"
            disabled={viewItems.length === 0}
            onClick={() => {
              for (const item of viewItems) {
                if (!selectedItems.includes(item.id)) onToggleItemSelection(item.id);
              }
            }}
          >
            <ListChecks size={11} aria-hidden="true" /> 全选当前页
          </button>
          <button
            className="icon-btn sm"
            onClick={() => {
              onSetBatchMode(false);
              onClearSelection();
            }}
            data-tip="退出批量管理"
            aria-label="退出批量管理"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {!detailOpen && section === "items" && selectedItems.length > 0 && (
        <div className="clip-selectbar">
          <span>{selectedItems.length} 项已选</span>
          <button
            className="btn sm primary"
            onClick={() => onCopySelectedItems("rich")}
            disabled={busy !== null}
            data-tip="按选择顺序整合文字与图片，写入富文本"
          >
            {busy === "copy-selected-rich" ? <RefreshCw size={11} className="spin" /> : <Copy size={11} />} 复制所选
          </button>
          <button
            className="btn sm"
            onClick={() => onCopySelectedItems("files")}
            disabled={busy !== null || !selectedHasFiles}
            data-tip={
              !selectedHasFiles
                ? "所选内容没有图片或文件；请使用「复制所选」复制文字"
                : "把所选文件/图片作为文件列表复制；普通文字不包含在内"
            }
          >
            {busy === "copy-selected-files" ? <RefreshCw size={11} className="spin" /> : <Copy size={11} />} 复制为文件
          </button>
          <button
            className="btn sm"
            onClick={onOpenPasteItems}
            disabled={busy !== null}
            data-tip="选择目标窗口后按顺序逐条粘贴"
          >
            <Play size={11} /> 逐项粘贴
          </button>
          <input
            value={groupName}
            onChange={(e) => onGroupNameChange(e.target.value)}
            placeholder="新分组名称"
            aria-label="新分组名称"
            maxLength={80}
          />
          <button className="btn sm primary" onClick={onCreateGroup} disabled={busy !== null}>
            {busy === "create-group" ? <RefreshCw size={11} className="spin" /> : <FolderPlus size={11} />} 创建分组
          </button>
          <button className="btn sm danger" onClick={onDeleteSelectedItems} disabled={busy !== null}>
            <Trash2 size={11} /> 删除所选
          </button>
          <button className="icon-btn sm" onClick={onClearSelection} data-tip="取消选择" aria-label="取消选择">
            <X size={12} />
          </button>
        </div>
      )}

      {!detailOpen && section === "groups" && selectedGroups.length > 0 && (
        <div className="clip-selectbar">
          <span>{selectedGroups.length} 个分组已选</span>
          <input
            value={mergeName}
            onChange={(e) => onMergeNameChange(e.target.value)}
            placeholder="合并后的分组名称"
            aria-label="合并后的分组名称"
            maxLength={80}
          />
          <button
            className="btn sm primary"
            onClick={onMergeGroups}
            disabled={selectedGroups.length < 2 || busy !== null}
            data-tip={selectedGroups.length < 2 ? "至少选择两个分组" : "按选择顺序合并"}
          >
            {busy === "merge" ? <RefreshCw size={11} className="spin" /> : <Merge size={11} />} 合并
          </button>
          <button className="icon-btn sm" onClick={onClearSelection} data-tip="取消选择" aria-label="取消选择">
            <X size={12} />
          </button>
        </div>
      )}
    </>
  );
}
