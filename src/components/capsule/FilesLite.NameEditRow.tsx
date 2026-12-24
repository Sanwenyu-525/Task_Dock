//! 胶囊目录视图的行内命名编辑行（新建文件夹 / 重命名共用）：
//! 输入直接占条目行，不弹窗；Enter 确认 / Esc 取消，错误就地显示在输入行下方。
//! 输入键处理/选区聚焦复用共享组件 `EntryNameInput`（与完整页同一实现）。

import type { CSSProperties, ReactNode } from "react";
import EntryNameInput from "../files/browse/EntryNameInput";
import type { NameEditState } from "./FilesLite.useNameEdit";

export interface FilesNameEditRowProps {
  /** 条目类型图标（目录 / 文件）。 */
  icon: ReactNode;
  /** 图标色调 CSS 变量值（`toneVar(...)` 结果）。 */
  tone: string;
  /** 重命名时选中主文件名（不含扩展名）；新建文件夹全选。 */
  selectStem?: boolean;
  value: string;
  ariaLabel: string;
  placeholder: string;
  disabled: boolean;
  error: string | null;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

export default function FilesNameEditRow({
  icon,
  tone,
  selectStem = false,
  value,
  ariaLabel,
  placeholder,
  disabled,
  error,
  onChange,
  onSubmit,
  onCancel,
}: FilesNameEditRowProps) {
  return (
    <>
      <div className="cap-file-row cap-fs-entry cap-fs-name-edit">
        <span
          className="cap-file-icon cap-fs-tone"
          style={{ "--fs-tone": tone } as CSSProperties}
          aria-hidden="true"
        >
          {icon}
        </span>
        <EntryNameInput
          className="cap-fs-name-input"
          value={value}
          ariaLabel={ariaLabel}
          placeholder={placeholder}
          selectStem={selectStem}
          disabled={disabled}
          onChange={onChange}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />
      </div>
      {error && (
        <p className="cap-fs-name-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** 行内编辑态当前绑定的条目路径（重命名行用于匹配条目；新建返回 null）。 */
export function renameTargetOf(edit: NameEditState | null): string | null {
  return edit?.kind === "rename" ? edit.path : null;
}