import { ConfirmDialog, Dialog } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { ManuscriptActionPreview } from "./manuscriptIpc";
import { revisionLabel } from "./manuscriptTypes";
import "./reviewReferenceList.css";

interface Props {
  preview: ManuscriptActionPreview | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  navigateTo?: CreativeModuleProps["navigateTo"];
}

/** 删除前直接展示仍需该版本的反馈，保护提示不提供可绕过的确认按钮。 */
export function ManuscriptDeleteDialog({ preview, busy, onCancel, onConfirm, navigateTo }: Props) {
  if (!preview) return null;
  const feedback = preview.betaReadBindings ?? [];
  const pending = feedback.filter((row) => row.blocksDelete);
  const exports = preview.impact.exportReferencesRetained ?? 0;
  if (!preview.impact.canDelete) {
    const count = preview.impact.pendingBetaFeedbackBlocked ?? pending.length;
    const mergeReason = preview.impact.retiredChapter ? "所属章节已并入其他章节，历史快照保留，不能删除。"
      : preview.impact.mergeHistoryProtected ? "是章节合并记录引用的快照，需保留用于核对合并前后的正文。" : null;
    return (
      <Dialog
        open
        title="暂时不能删除这个快照"
        ariaLabel="暂时不能删除这个快照"
        size="sm"
        onClose={onCancel}
        footer={<button type="button" className="btn" onClick={onCancel} data-autofocus>保留快照</button>}
      >
        <div className="ui-confirm-detail novel-review-reference-content">
          <p>“{revisionLabel(preview.target)}”{mergeReason ?? (preview.impact.annotationApplyProtected
            ? "是已采纳批注修改建议的原稿保护快照，不能直接删除。"
            : count > 0
            ? `仍被 ${count} 条待转换的章级试读反馈引用，删除会使这些反馈无法转为审校问题。`
            : "是本章最新快照，需要保留作为正文对照基线。")}</p>
          {mergeReason && preview.impact.annotationApplyProtected && <p>此快照也是已采纳批注修改建议的原稿保护快照。</p>}
          {preview.impact.annotationApplyProtected && preview.integrityValid === false &&
            <p role="alert">快照内容校验失败，暂不可恢复；请检查备份，避免进一步丢失原稿。</p>}
          {(mergeReason || preview.impact.annotationApplyProtected) && count > 0 && <p>此外仍有 {count} 条待转换的章级试读反馈引用。</p>}
          {pending.length > 0 && <ul className="novel-review-reference-list">{pending.slice(0, 5).map((row) => (
            <li key={row.id}>
              {navigateTo ? <button type="button" className="novel-rev-link" onClick={() => {
                onCancel(); navigateTo({ moduleId: "publish", exportId: row.exportId, betaReadFeedbackId: row.id });
              }}>{row.title}</button> : row.title} · {row.reader} · {row.chapterTitle}
            </li>
          ))}</ul>}
          {pending.length > 5 && <p>另有 {pending.length - 5} 条待转换反馈。</p>}
          {count > 0 && <p>请先在「出版与交付」的试读反馈中，将这些反馈转为审校问题{mergeReason ? "；处理反馈不会解除合章历史保护。" : preview.impact.annotationApplyProtected ? "；原稿保护仍会保留。" : "，再重新预览删除。"}</p>}
          {exports > 0 && <p>关联 {exports} 批交付，交付清单与试读反馈记录保留。</p>}
        </div>
      </Dialog>
    );
  }
  return (
    <ConfirmDialog
      open
      danger
      busy={busy}
      title="删除这个历史快照？"
      confirmLabel="删除快照"
      detail={<span className="novel-review-reference-content">
        <span>“{revisionLabel(preview.target)}”会从本章版本列表删除，解除 {preview.impact.reviewReferencesCleared} 条审校引用。正文、最新快照、审校问题与证据保留。</span>
        {exports > 0 && <span>关联 {exports} 批交付，交付清单保留原版本编号与摘要。</span>}
        {feedback.length > 0 && <span>关联 {feedback.length} 条试读反馈，原反馈及已转换问题的来源会保留，章级反馈的原快照将无法再打开。</span>}
      </span>}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
