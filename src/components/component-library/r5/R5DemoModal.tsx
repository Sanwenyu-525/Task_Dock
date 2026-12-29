//! 组件库探索版共用的演示弹窗：复用项目真实 Dialog / ConfirmDialog，保证焦点陷阱与 Escape 行为一致。
import { ConfirmDialog, Dialog } from "../../ui/Dialog";

export interface DemoModalRequest {
  kind: "dialog" | "confirm";
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  long?: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
}

const LONG_PARAGRAPHS = [
  "这项变更会同时影响列表、详情与导出结果，请在保存前确认所有受影响的记录。",
  "内容较长时，标题与底部操作区保持固定，只有正文区域在内部滚动。",
  "关闭弹窗后焦点会回到打开它的按钮，按 Escape 与点击取消的行为保持一致。",
  "如果这是不可逆操作，主按钮应使用危险语义，并明确说明删除后的影响范围。",
  "继续滚动可以看到底部操作区仍然停留在可视区域内，不会被长正文推走。",
  "最后确认：所有修改都会记录到版本变更中，便于后续回溯与审计。",
];

export function R5DemoModal({ request, onClose }: { request: DemoModalRequest | null; onClose: () => void }) {
  if (!request) return null;
  const finish = (accepted: boolean) => {
    if (accepted) request.onConfirm?.();
    else request.onCancel?.();
    onClose();
  };
  if (request.kind === "confirm") {
    return (
      <ConfirmDialog
        open
        title={request.title}
        detail={request.body}
        confirmLabel={request.confirmLabel}
        danger={Boolean(request.danger)}
        onConfirm={() => finish(true)}
        onCancel={() => finish(false)}
      />
    );
  }
  return (
    <Dialog
      open
      onClose={() => finish(false)}
      title={request.title}
      footer={
        <>
          <button type="button" className="btn primary" onClick={() => finish(true)}>{request.confirmLabel}</button>
          <button type="button" className="btn" onClick={() => finish(false)}>取消</button>
        </>
      }
    >
      {request.long ? (
        <div className="r5-modal-long">
          {LONG_PARAGRAPHS.map(text => <p key={text}>{text}</p>)}
        </div>
      ) : (
        <p className="r5-modal-text">{request.body}</p>
      )}
    </Dialog>
  );
}