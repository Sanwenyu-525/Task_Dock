// 暂存架的三块「添加行」：网页链接、文本片段、从剪贴板挑选。
//
// 全部受控：值由工作区持有，输入变化与提交都回给父层；组件只负责结构与文案，
// 不做校验、不写 store，取消时是否清空草稿由父层决定。
import { Clipboard, X } from "lucide-react";
import { SHELF_KIND_LABELS } from "../../lib/domainLabels";
import type { ShelfKind } from "../../lib/contracts/models";

/** 剪贴板挑选器的一行：只需 kind 与预览文案。 */
export interface ShelfClipboardEntry {
  id: string;
  kind: string;
  preview: string;
}

export function ShelfLinkRow({
  draft,
  onDraftChange,
  onSubmit,
  onClose,
}: {
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}) {
  return (
        <div className="shelf-inline-form" role="form" aria-label="添加网页链接">
          <input
            type="url"
            className="input-embedded"
            placeholder="https://…"
            aria-label="链接地址"
            value={draft}
            autoFocus
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && onSubmit()}
          />
          <button type="button" className="btn sm primary" onClick={() => onSubmit()}>
            添加
          </button>
          <button type="button" className="btn sm" onClick={() => onClose()}>
            取消
          </button>
        </div>
  );
}

export function ShelfTextRow({
  value,
  onValueChange,
  onSubmit,
  onClose,
}: {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}) {
  return (
        <div className="shelf-inline-form column" role="form" aria-label="添加文本片段">
          <textarea
            className="shelf-text-input"
            rows={4}
            placeholder="粘贴或输入要暂存的文本（≤512KB）"
            aria-label="文本内容"
            value={value}
            autoFocus
            onChange={(e) => onValueChange(e.target.value)}
          />
          <div className="shelf-inline-actions">
            <button type="button" className="btn sm primary" onClick={() => onSubmit()}>
              添加
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                onClose();
              }}
            >
              取消
            </button>
          </div>
        </div>
  );
}

export function ShelfClipboardPicker({
  entries,
  onAdd,
  onClose,
}: {
  entries: ShelfClipboardEntry[];
  onAdd: (id: string) => void;
  onClose: () => void;
}) {
  return (
        <div className="shelf-clip-picker" role="dialog" aria-label="从剪贴板选择条目">
          <div className="shelf-clip-head">
            <Clipboard size={14} aria-hidden="true" /> 最近的剪贴板条目
            <button
              type="button"
              className="icon-btn sm"
              aria-label="关闭剪贴板选择"
              onClick={onClose}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
          {entries.length === 0 ? (
            <p className="shelf-clip-empty">剪贴板历史为空或未启用剪贴板模块</p>
          ) : (
            <ul className="shelf-clip-list">
              {entries.map((c) => (
                <li key={c.id}>
                  <span className="shelf-clip-kind">
                    {SHELF_KIND_LABELS[c.kind as ShelfKind] ?? c.kind}
                  </span>
                  <span className="shelf-clip-preview" title={c.preview}>
                    {c.preview}
                  </span>
                  <button type="button" className="btn sm" onClick={() => void onAdd(c.id)}>
                    添加
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
  );
}
