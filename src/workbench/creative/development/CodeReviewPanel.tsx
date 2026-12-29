import { useState } from "react";
import { decideCodeReview, readCodeReview, type CodeDecision, type CodeReviewKey } from "../../../lib/developmentGitReview";
import { useLifecycleMutation, useLifecycleResource } from "./lifecycle/useLifecycleResource";
import { formatDateTime } from "./ui";

export function CodeReviewPanel({ reviewKey, readOnly }: { reviewKey: CodeReviewKey; readOnly: boolean }) {
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [note, setNote] = useState("");
  const [checked, setChecked] = useState(false);
  const result = useLifecycleResource(JSON.stringify([reviewKey, refresh]), () => readCodeReview(reviewKey), open);
  const mutation = useLifecycleMutation();
  const data = result.data;
  const verdict = data?.decision;
  function reload() { setChecked(false); setRefresh(n => n + 1); }
  function decide(value: CodeDecision["verdict"]) {
    if (readOnly || !data?.current || !data.digest || verdict || result.busy || result.error || mutation.busy) return;
    if (value === "approve" ? !checked : !note.trim()) return;
    const request = { key: reviewKey, expectedDigest: data.digest, verdict: value, note: note.trim() };
    void mutation.run(request, operationId => decideCodeReview({ ...request, operationId }), () => {
      setNote(""); reload();
    });
  }
  if (!open) return <button type="button" className="btn small" onClick={() => setOpen(true)}>
    {readOnly ? "查看代码评审" : "查看差异与评审"}
  </button>;
  return <section className="git-review-group" aria-label="代码评审">
    <div className="git-review-row"><strong>代码评审</strong>
      <button type="button" disabled={result.busy || mutation.busy} className="btn small" onClick={reload}>刷新评审</button></div>
    {result.busy && <p role="status">正在核对提交范围…</p>}
    {result.error && <p role="alert">{result.error.message}</p>}
    {data && !result.busy && !result.error && <>
      {!data.current && <p>已有更新的核对记录，此记录仅供追溯。</p>}
      {data.correction && <p>上次退回 · {data.correction.toCommit.slice(0, 10)} · {data.correction.note}</p>}
      {data.reason && <p role="alert">{data.reason}</p>}
      {data.patch && <pre className="git-review-patch" aria-label="提交差异" tabIndex={0}><code>{data.patch}</code></pre>}
      {verdict && <><p>{verdict.verdict === "approve" ? "评审通过" : "已退回修改"} · {verdict.actor} · {formatDateTime(verdict.at)}</p>
        {verdict.note && <p className="lifecycle-prose">{verdict.note}</p>}
        {verdict.verdict === "changes_requested" && data.current &&
          <p>请完成整改，更新同一仓库的集成任务，重新核验并保存新的提交范围。</p>}</>}
      {data.current && !verdict && data.digest && !data.reason && !readOnly && <>
        <label>评审意见（退回时必填）<textarea className="input" disabled={mutation.busy} maxLength={3000}
          rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="写明文件、问题和整改要求" /></label>
        <label><input type="checkbox" disabled={mutation.busy} checked={checked}
          onChange={e => setChecked(e.target.checked)} /> 我已核对本次提交差异和整改意见</label>
        <div className="git-review-row"><button type="button" className="btn" disabled={!note.trim() || mutation.busy}
          onClick={() => decide("changes_requested")}>退回整改</button>
          <button type="button" className="btn primary" disabled={!checked || mutation.busy}
            onClick={() => decide("approve")}>通过代码评审</button></div>
      </>}
    </>}
    {mutation.error && <p role="alert">{mutation.error.message}</p>}
  </section>;
}
