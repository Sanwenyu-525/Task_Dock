import { useId, useState } from "react";
import { Dialog } from "../../../components/ui";
import { emptyRoundDraft, validateRoundDraft, type NovelReviewRoundDraft } from "./revisionsReview";
import { Field } from "./shared";

export function BetaReadReviewRoundDialog({ chapter, source, busy, error, onClose, onSave }: {
  chapter: { id: string; title: string } | null;
  source?: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (draft: NovelReviewRoundDraft) => void;
}) {
  const formId = useId();
  const [name, setName] = useState("");
  const draft: NovelReviewRoundDraft = {
    ...emptyRoundDraft(),
    name: name.trim(),
    scopeKind: chapter ? "chapter" : "book",
    scopeChapterId: chapter?.id ?? null,
  };
  const invalidName = validateRoundDraft(draft).name;

  return <Dialog open title="新建审校轮次" size="sm" dismissOnScrim={!busy} onClose={() => { if (!busy) onClose(); }}
    footer={<>
      <button type="button" className="btn" disabled={busy} onClick={onClose}>取消</button>
      <button type="submit" className="btn primary" form={formId} disabled={busy || Boolean(invalidName)}>
        {busy ? "正在创建…" : "创建并选中"}
      </button>
    </>}>
    <form id={formId} className="novel-form" onSubmit={event => {
      event.preventDefault();
      if (!busy && !invalidName) onSave(draft);
    }}>
      <p className="novel-meta">审校范围：{chapter ? `章节 · ${chapter.title}` : "全书"}</p>
      {source && <p className="novel-meta">试读稿来源：{source}</p>}
      <Field label="轮次名称"><input type="text" className="novel-input" value={name} maxLength={160} data-autofocus
        disabled={busy} onChange={event => setName(event.target.value)} /></Field>
      {error && <p className="novel-field-error" role="alert">{error}。轮次名称已保留，可以重试。</p>}
    </form>
  </Dialog>;
}
