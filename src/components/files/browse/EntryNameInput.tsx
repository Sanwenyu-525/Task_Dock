//! 新建文件夹 / 重命名的行内名称输入（胶囊文件面板与完整页共用）：
//! 自动聚焦并按操作类型选中文本（重命名选中主文件名、新建全选）；
//! Enter 提交 / Esc 取消（阻止冒泡，避免触发外层面板的 Escape 关闭），IME 组合中不提交。

import { useEffect, useRef } from "react";

/** 完整页列表/网格中重命名条目的行内编辑绑定。 */
export interface InlineRenameEditBinding {
  path: string;
  value: string;
  error: string | null;
  disabled: boolean;
  ariaLabel: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

/** 完整页列表顶部「新建文件夹」行内编辑绑定。 */
export interface InlineNewFolderEditBinding {
  value: string;
  error: string | null;
  disabled: boolean;
  ariaLabel: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

export interface EntryNameInputProps {
  value: string;
  ariaLabel: string;
  placeholder?: string;
  /** 重命名为文件名时只选中主文件名（扩展名前）；新建文件夹全选。 */
  selectStem?: boolean;
  disabled?: boolean;
  className?: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

export default function EntryNameInput({
  value,
  ariaLabel,
  placeholder,
  selectStem = false,
  disabled = false,
  className,
  onChange,
  onSubmit,
  onCancel,
}: EntryNameInputProps) {
  const ref = useRef<HTMLInputElement | null>(null);

  // 仅在挂载时定位焦点与选区，后续输入不被重置。
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus();
    if (selectStem) {
      const dot = value.lastIndexOf(".");
      if (dot > 0) input.setSelectionRange(0, dot);
      else input.select();
    } else {
      input.select();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <input
      ref={ref}
      className={className}
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      placeholder={placeholder}
      autoFocus
      data-autofocus
      autoComplete="off"
      spellCheck={false}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        // 输入法组合中的 Enter/Esc 交给 IME，不当作提交/取消。
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          onSubmit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    />
  );
}