import { useState } from "react";
import { Dialog, InlineDisclosure } from "../ui";
import { formatLocalizedDateTime } from "../../i18n/format";
import { queryDesignReview, writeDesignReview, type DesignReviewPage, type FeatureDesignScope, type ReviewMaterial } from "../../lib/developmentFeatureDesign";
import { useLifecycleMutation, useLifecycleResource } from "../../workbench/creative/development/lifecycle/useLifecycleResource";

export const designReviewLabels = {
  optional: "未发起", unsubmitted: "待提交", pending: "待评审", approved: "已通过",
  changes_requested: "退回修改", stale: "需重新评审",
} satisfies Record<DesignReviewPage["state"], string>;

interface Props {
  scope: FeatureDesignScope;
  readOnly: boolean;
  onClose: () => void;
  onPreview: (doc: ReviewMaterial) => void;
}

export function DesignReviewDialog({ scope, readOnly, onClose, onPreview }: Props) {
  const [refresh, setRefresh] = useState(0);
  const [draft, setDraft] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [notice, setNotice] = useState("");
  const mutation = useLifecycleMutation();
  const result = useLifecycleResource(JSON.stringify(scope), () => queryDesignReview(scope), true, refresh);
  const page = result.data;
  const latest = page?.history[0];
  const pending = page?.state === "pending";
  const editable = !!page && !readOnly && !page.readOnly;
  const blocked = !editable || mutation.busy || result.busy || !!result.error;
  const solution = draft ?? latest?.solution ?? "";
  const changed = page?.state === "stale" || solution.trim() !== latest?.solution;
  function send(action: "submit" | "approve" | "reject") {
    if (!page || blocked || (action === "reject" && !note.trim())) return;
    const request = { scope, expectedSequence: page.sequence, scopeVersion: page.scopeVersion,
      action, solution: action === "submit" ? solution.trim() : "", note: note.trim() };
    void mutation.run(request, operationId => writeDesignReview({ ...request, operationId }), saved => {
      setNotice(`已保存第 ${saved.sequence} 条记录，正在核对最新状态。`);
      setDraft(null);
      setNote("");
      setRefresh(v => v + 1);
    });
  }
  return <Dialog open size="lg" title="设计与技术方案评审" onClose={() => !mutation.busy && onClose()} footer={
    <div className="feature-design-actions">
      <button type="button" className="btn ghost small" disabled={mutation.busy || result.busy}
        onClick={() => { setNote(""); setRefresh(v => v + 1); }}>刷新评审</button>
      {editable && (pending ? <>
        <button type="button" className="btn" disabled={blocked || !note.trim()} onClick={() => send("reject")}>退回修改</button>
        <button type="button" className="btn primary" disabled={blocked} onClick={() => send("approve")}>确认通过评审</button>
      </> : <button type="button" className="btn primary" disabled={blocked || !solution.trim() || !changed}
        onClick={() => send("submit")}>{latest ? "重新提交评审" : "提交评审"}</button>)}
    </div>}>
    <div className="feature-design-form">
      {result.busy && <p role="status">{notice || "正在读取评审资料…"}</p>}
      {result.error && <p role="alert">{result.error.message}</p>}
      {page && <>
        <div className="feature-design-head"><strong>{page.subject.title}</strong>
          <span role="status">{designReviewLabels[page.state]}</span></div>
        {page.subject.description && <p className="lifecycle-prose">{page.subject.description}</p>}
        <p className="lifecycle-prose">验收标准 · {page.subject.criteria || "未填写"}</p>
        {page.documents.length > 0 && <ul className="feature-design-list" aria-label="本次设计范围">
          {page.documents.map(doc => <li key={doc.linkId}>
            <span>{doc.title} · v{doc.version} · 修订 {doc.revision}</span>
            <button className="btn small" type="button" disabled={mutation.busy} aria-label={`核对设计：${doc.title}`}
              onClick={() => onPreview(doc)}>只读预览</button>
          </li>)}
        </ul>}
        {page.state === "optional" && <p className="feature-design-meta">当前没有关联设计，可单独提交技术方案。提交后须通过评审才能推进开发。</p>}
        {page.state === "stale" && <p role="alert">需求内容或设计范围已变化，请核对当前版本，重新提交评审。</p>}
        {latest?.note && <p className="lifecycle-prose">{latest.state === "pending" ? "提交说明" : "上次意见"} · {latest.note}</p>}
        {pending || !editable ? <section><strong>技术方案</strong><p className="lifecycle-prose">{latest?.solution || "尚未提交"}</p></section>
          : <label>技术方案<textarea className="input" rows={6} maxLength={12000} value={solution}
            placeholder="说明实现方式、数据与接口、异常恢复和验证方法" disabled={mutation.busy}
            onChange={e => setDraft(e.target.value)} /></label>}
        {editable && <label>{pending ? "评审意见（退回时必填）" : "提交说明（选填）"}
          <textarea className="input" rows={2} maxLength={3000} value={note} disabled={mutation.busy}
            onChange={e => setNote(e.target.value)} /></label>}
        {page.state === "approved" && <p className="feature-design-meta">本次评审已通过。重新提交后，原结论将保留为历史，功能需要重新评审和验收。</p>}
        {!editable && <p className="feature-design-meta">只读模式，可查看历次评审记录。</p>}
        {mutation.error && <p role="alert">{mutation.error.message}</p>}
        {page.history.length > 0 && <section className="feature-design-form" aria-label="评审历史">
          <strong>评审历史{page.truncated ? " · 最近 20 条" : ""}</strong>
          {page.history.map(entry => <InlineDisclosure key={entry.sequence}
            title={`#${entry.sequence} · ${designReviewLabels[entry.state]} · ${formatLocalizedDateTime(entry.at)}`}>
            <p>操作人 {entry.actor} · {entry.subject.title}</p>
            <p className="lifecycle-prose">{entry.subject.description}</p>
            <p className="lifecycle-prose">验收标准 · {entry.subject.criteria || "未填写"}</p>
            {entry.documents.map(doc => <p key={doc.linkId}>{doc.title} · v{doc.version} · 修订 {doc.revision}</p>)}
            <p className="lifecycle-prose">{entry.solution}</p>
            {entry.note && <p className="lifecycle-prose">{entry.note}</p>}
          </InlineDisclosure>)}
        </section>}
      </>}
    </div>
  </Dialog>;
}
