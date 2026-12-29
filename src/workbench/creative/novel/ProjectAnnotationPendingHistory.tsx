import { useCallback, useEffect, useState } from "react";
import { InlineDisclosure } from "../../../components/ui/InlineDisclosure";
import StatusBadge from "../../../components/ui/StatusBadge";
import { subscribeAnnotationHistory } from "./annotationPendingHistory";
import {
  listProjectAnnotationHistory, type ProjectAnnotationCursor, type ProjectAnnotationHistoryPage,
} from "./projectAnnotationHistoryIpc";
import "./projectAnnotationPendingHistory.css";

/** Independent of the active chapter and annotation inspector. No data is loaded while collapsed. */
export function ProjectAnnotationPendingHistory({ projectId }: { projectId: string }) {
  return <ScopedDisclosure key={projectId} projectId={projectId}/>;
}

function ScopedDisclosure({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  return <details className="novel-revision-preview novel-rev-pending-history" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>本书 AI 待核对历史</summary>
    {open && <HistoryPages projectId={projectId}/>}
  </details>;
}

type Query = { trail: Array<ProjectAnnotationCursor | null>; attempt: number };
type Result = { query: Query; page?: ProjectAnnotationHistoryPage; error?: true };

function HistoryPages({ projectId }: { projectId: string }) {
  const [query, setQuery] = useState<Query>({ trail: [null], attempt: 0 });
  const [result, setResult] = useState<Result>();
  const ready = result?.query === query ? result : undefined;
  const page = ready?.page;
  const busy = !ready;
  const refresh = useCallback(() => {
    setQuery(old => ({ trail: [null], attempt: old.attempt + 1 }));
  }, []);

  useEffect(() => {
    let active = true;
    const cursor = query.trail[query.trail.length - 1];
    void listProjectAnnotationHistory(projectId, cursor).then(
      page => { if (active) setResult({ query, page }); },
      () => { if (active) setResult({ query, error: true }); },
    );
    return () => { active = false; };
  }, [projectId, query]);

  useEffect(() => subscribeAnnotationHistory(refresh), [refresh]);

  return <section className="novel-rev-pending-history-body" aria-label="本书只读待核对记录">
    <header className="novel-rev-pending-history-head">
      <p className="novel-rev-meta">保留原操作记录，不代表成功或失败；不重发、不恢复批注。</p>
      <button type="button" className="btn ghost sm" onClick={refresh}>刷新首页</button>
    </header>
    <div className="novel-rev-pending-history-scroll" aria-busy={busy}>
      {busy && <p role="status" className="novel-rev-meta">正在读取历史…</p>}
      {ready?.error && <p role="alert" className="novel-rev-meta">暂无法读取可信历史。可能是运行版本或恢复代次变化，请刷新首页。</p>}
      {page?.items.length === 0 && <p className="novel-rev-meta">本页没有待核对记录。</p>}
      {page && page.items.length > 0 && <ul className="novel-rev-pending-history-list">
        {page.items.map(entry => <li key={JSON.stringify([entry.action, entry.requestId])}>
          <InlineDisclosure title={<>
            <span>{entry.action === "annotation_handoff" ? "Agent 交接" : "建议采纳"} · 批注 v{entry.annotationRevision}</span>{" "}
            <StatusBadge tone={entry.currentGeneration ? "warning" : "neutral"} size="sm">
              {entry.currentGeneration ? entry.retained ? "已保留 · 仍待核对" : "待核对" : "恢复前记录 · 仅供查看"}
            </StatusBadge>{" "}
            <span className="novel-rev-meta">{entry.createdAt}</span>
          </>}>
            <p className="novel-rev-meta">原操作 ID：<code>{entry.requestId}</code></p>
            <p className="novel-rev-meta">原章节 ID：<code>{entry.chapterId}</code> · 正文 v{entry.chapterRevision}</p>
            <p className="novel-rev-meta">原批注 ID：<code>{entry.annotationId}</code></p>
            <p className="novel-rev-meta">原证据包：<code>{entry.packageId}</code></p>
            <p className="novel-rev-meta">记录代次：<code>{entry.generation}</code></p>
          </InlineDisclosure>
        </li>)}
      </ul>}
    </div>
    <footer className="novel-rev-pending-history-head">
      <span className="novel-rev-meta" aria-live="polite">第 {query.trail.length} 页{page ? ` · ${page.items.length} 条` : ""}</span>
      <div className="novel-form-actions">
        <button type="button" className="btn ghost sm" disabled={busy || query.trail.length <= 1} onClick={() =>
          setQuery(old => old === query && old.trail.length > 1 ? { ...old, trail: old.trail.slice(0, -1) } : old)}>上一页</button>
        <button type="button" className="btn ghost sm" disabled={busy || !page?.nextCursor} onClick={() => {
          const next = page?.nextCursor;
          if (next) setQuery(old => old === query ? { ...old, trail: [...old.trail, next] } : old);
        }}>更早一页</button>
      </div>
    </footer>
  </section>;
}
