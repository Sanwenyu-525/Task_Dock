//! 从 ClipboardGroupDetail 拆出：拆分选择条（已选数量、新分组名称输入、拆分提交与清除选择）。
//! 仅在有勾选条目时渲染；本组件不自行发起 IPC。

import { Scissors, X } from "lucide-react";

export interface ClipboardGroupSplitBarProps {
  count: number;
  splitName: string;
  busy: string | null;
  onNameChange: (value: string) => void;
  onSplit: () => void;
  onClear: () => void;
}

export default function ClipboardGroupSplitBar({
  count,
  splitName,
  busy,
  onNameChange,
  onSplit,
  onClear,
}: ClipboardGroupSplitBarProps) {
  if (count === 0) return null;
  return (
    <div className="clip-splitbar">
      <span>已选 {count} 项</span>
      <input
        value={splitName}
        onChange={(e) => onNameChange(e.target.value)}
        placeholder="新分组名称"
        aria-label="拆分后的新分组名称"
        maxLength={80}
      />
      <button className="btn sm" onClick={onSplit} disabled={busy !== null}>
        <Scissors size={11} /> 拆分为新分组
      </button>
      <button className="icon-btn sm" onClick={onClear} data-tip="清除选择" aria-label="清除拆分选择">
        <X size={12} />
      </button>
    </div>
  );
}
