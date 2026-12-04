import { FileImage, ScanLine, Sparkles } from "lucide-react";
import { Dialog, Select } from "../ui";
import type { VisualImageKind } from "../../lib/collab";
import { CREATE_OPTIONS, type CreateKind } from "./visual-workbench-model";

export interface VisualCreateDialogProps {
  open: boolean;
  createKind: CreateKind;
  createTitle: string;
  busy: boolean;
  error?: string;
  onClose: () => void;
  onKind: (value: CreateKind) => void;
  onTitle: (value: string) => void;
  onImport: (kind: VisualImageKind) => void;
  onCreate: (template: "blank" | "sample") => void;
}

export default function VisualCreateDialog({
  open,
  createKind,
  createTitle,
  busy,
  error,
  onClose,
  onKind,
  onTitle,
  onCreate,
  onImport,
}: VisualCreateDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="新建画布"
      size="sm"
      footer={
        <>
          <button className="btn ghost small" onClick={onClose}>
            取消
          </button>
          <button className="btn ghost small" onClick={() => onCreate("blank")} disabled={busy}>
            空白画布
          </button>
          <button className="btn small" onClick={() => onCreate("sample")} disabled={busy}>
            <Sparkles size={14} /> 使用示例
          </button>
        </>
      }
    >
      <div className="vwb-dialog">
        <label>
          标题
          <input
            className="input"
            value={createTitle}
            onChange={(event) => onTitle(event.target.value)}
            placeholder="留空则按类型与日期命名"
          />
        </label>
        <label>
          类型
          <Select
            value={createKind}
            onChange={(value) => onKind(value as CreateKind)}
            options={CREATE_OPTIONS}
            ariaLabel="画布类型"
          />
        </label>
        <p className="vwb-muted">
          图表使用结构化 DSL；原型复用现有交互编辑器。
        </p>
        {error && <p role="alert" className="vwb-error">{error}</p>}
        <div className="vwb-image-entries" role="group" aria-label="从图片创建">
          <button type="button" className="btn small" disabled={busy} onClick={() => onImport("static_image")}>
            <FileImage size={14} /> 导入静态图片
          </button>
          <button type="button" className="btn small" disabled={busy} onClick={() => onImport("bug_annotation")}>
            <ScanLine size={14} /> 新建 Bug 标注
          </button>
        </div>
      </div>
    </Dialog>
  );
}
