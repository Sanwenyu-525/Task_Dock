import { useCallback, useEffect, useRef, useState } from "react";
import { novelMaterialReviewHistory, type MaterialEvidenceReview } from "./materialReviewIpc";
import { errorText } from "./shared";
import { formatLocalizedDateTime } from "../../../i18n/format";
import type { MaterialEvidenceCandidate, MaterialEvidencePreview } from "./materialEvidenceIpc";

export const MATERIAL_DECISION_LABEL = { reviewed: "已核查提及", dismissed: "已忽略证据" } as const;

export type MaterialHistoryState = { key: string; rows: MaterialEvidenceReview[]; cursor: number | null; loading: boolean; error?: string };

export function matchesMaterialEvidenceReview(row: MaterialEvidenceReview, preview: MaterialEvidencePreview, item: MaterialEvidenceCandidate) {
  return row.projectId === preview.projectId && row.chapterId === preview.chapterId && row.revisionId === preview.revisionId
    && row.revisionNo === preview.revisionNo && row.contentSha256 === preview.contentSha256 && row.candidateId === item.id
    && row.targetType === item.targetType && row.targetId === item.targetId && row.targetRevision === item.targetRevision
    && row.targetUpdatedAt === item.targetUpdatedAt && row.targetName === item.targetName && row.quote === item.quote
    && row.byteStart === item.byteStart && row.byteEnd === item.byteEnd;
}

export function MaterialReviewHistory({ projectId, chapterId, refresh, tracked, onRead }: {
  projectId: string; chapterId: string; refresh: number;
  tracked?: MaterialEvidencePreview;
  onRead?: (state: MaterialHistoryState) => void;
}) {
  const key = JSON.stringify([projectId, chapterId, refresh]);
  const current = useRef(key);
  current.current = key;
  const generation = useRef(0);
  const pending = useRef(false);
  const autoPages = useRef(0);
  const [state, setState] = useState<MaterialHistoryState>();
  const visible = state?.key === key ? state : undefined;

  const load = useCallback(async (before: number | null, reset: boolean) => {
    if (pending.current && !reset) return;
    const request = ++generation.current;
    pending.current = true;
    const valid = () => current.current === key && generation.current === request;
    setState((old) => ({ key, rows: reset || old?.key !== key ? [] : old.rows,
      cursor: reset || old?.key !== key ? null : old.cursor, loading: true }));
    try {
      const page = await novelMaterialReviewHistory(projectId, chapterId, before);
      if (!valid()) return;
      if (!page || !Array.isArray(page.reviews) || page.reviews.length > 50
        || new Set(page.reviews.map(row => row?.id)).size !== page.reviews.length
        || page.reviews.some((row,index) =>
        !row || typeof row.id !== "string" || !row.id || row.projectId !== projectId || row.chapterId !== chapterId ||
        !Object.hasOwn(MATERIAL_DECISION_LABEL,row.decision) || !Number.isSafeInteger(row.seq) || row.seq <= 0
        || (before !== null && row.seq >= before) || (index > 0 && row.seq >= page.reviews[index-1].seq))
        || (page.nextCursor !== null && (!Number.isSafeInteger(page.nextCursor)
          || page.nextCursor <= 0 || page.nextCursor !== page.reviews.at(-1)?.seq))) {
        throw new Error("返回的证据历史范围不一致");
      }
      setState((old) => {
        const rows = reset || old?.key !== key ? [] : old.rows;
        const ids = new Set(rows.map((r) => r.id));
        return { key, rows: [...rows, ...page.reviews.filter((r) => !ids.has(r.id))],
          cursor: page.nextCursor, loading: false };
      });
    } catch (error) {
      if (valid()) setState((old) => ({ key, rows: old?.key === key ? old.rows : [],
        cursor: old?.key === key ? old.cursor : null, loading: false, error: errorText(error) }));
    } finally {
      if (valid()) pending.current = false;
    }
  }, [key, projectId, chapterId]);

  useEffect(() => {
    autoPages.current = 0;
    void load(null, true);
    return () => { ++generation.current; pending.current = false; };
  }, [load]);
  useEffect(() => {
    onRead?.(visible ?? { key, rows: [], cursor: null, loading: true });
  }, [onRead, visible, key]);
  // Reuse this paginated history read to establish candidate decisions. Avoid
  // an initial IPC for every candidate; bound automatic paging to five full
  // pages. Older unobserved candidates remain not-yet-checked until more history is read.
  useEffect(() => {
    if (!tracked || tracked.projectId !== projectId || tracked.chapterId !== chapterId || !visible
      || visible.loading || visible.error || visible.cursor === null || visible.rows.length >= 250 || autoPages.current >= 5) return;
    if (tracked.candidates.some(item => !visible.rows.some(row => matchesMaterialEvidenceReview(row,tracked,item)))) {
      autoPages.current += 1;
      void load(visible.cursor,false);
    }
  }, [tracked, visible, projectId, chapterId, load]);

  return (
    <article className="novel-rev-info-card novel-material-evidence" aria-label="资料证据审查历史">
      <h4>资料证据审查历史</h4>
      <p className="novel-rev-meta">保留当时的快照与资料版本；仅记录作者审查，不会修改设定。</p>
      {(!visible || visible.loading) && <p role="status">正在读取审查历史…</p>}
      {visible?.error && <p role="alert">历史读取失败：{visible.error}{" "}
        <button type="button" className="novel-btn-ghost" onClick={() => void load(null, true)}>重试历史</button></p>}
      {visible && !visible.loading && !visible.error && visible.rows.length === 0 && <p>暂无证据审查记录。</p>}
      {!!visible?.rows.length && <ul className="novel-material-evidence-list">
        {visible.rows.map((item) => (
          <li key={item.id}>
            <div className="novel-material-evidence-head">
              <strong>{item.targetName}</strong>
              <span className="novel-rev-badge">{MATERIAL_DECISION_LABEL[item.decision]}</span>
            </div>
            <p className="novel-rev-meta">正文 v{item.revisionNo} · 资料修订 {item.targetRevision} · {formatLocalizedDateTime(item.createdAt)}</p>
            <p>历史原文：{item.quote}</p>
            {item.reason && <p>{item.reason}</p>}
          </li>
        ))}
      </ul>}
      {visible && visible.cursor !== null && <button type="button" className="novel-btn-ghost"
        disabled={visible.loading} onClick={() => void load(visible.cursor, false)}>查看更多历史</button>}
    </article>
  );
}

