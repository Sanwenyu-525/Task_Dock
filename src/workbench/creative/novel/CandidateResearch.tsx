import { useEffect, useState } from "react";
import { notesList } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { creativeInvoke } from "../ipc";

interface ResearchNote { id: string; title: string; excerpt: string }
interface LinkedResearchNote { id: string; title: string; content: string }

export function CandidateResearch({ noteId, ids, disabled, onChange }: {
  noteId: string; ids: string[]; disabled: boolean; onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<ResearchNote[]>([]);
  const [linked, setLinked] = useState<LinkedResearchNote[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const limit = 12;

  useEffect(() => {
    let active = true;
    void Promise.all(ids.map(async (id) => {
      try {
        const note = await creativeInvoke<{title: string; content: string}>("notes_get", { id });
        return { id, title: note.title, content: note.content };
      } catch {
        return { id, title: "暂时无法读取这条笔记", content: "" };
      }
    })).then((rows) => { if (active) setLinked(rows); });
    return () => { active = false; };
  }, [ids, retry]);

  useEffect(() => {
    if (disabled) return;
    let active = true;
    setLoading(true);
    setError("");
    setPage([]);
    void notesList({ tag: "同类作品与读者观察", query, offset, limit: limit + 1 }).then((rows) => {
      if (active) setPage(rows);
    }, (e) => { if (active) setError(errorMessage(e)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [disabled, query, offset, retry]);

  return <fieldset className="candidate-research">
    <legend>关联调研笔记</legend>
    {linked.filter((note) => ids.includes(note.id)).map((note) => {
      const title = note.title || "无标题笔记";
      const expanded = expandedId === note.id;
      const disclosureLabel = expanded ? "收起调研原文" : "查看调研原文";
      return <div className="candidate-reference" key={note.id}>
        <div className="candidate-reference-head">
          <strong>{title}</strong>
          {note.content && <button type="button" className="btn sm" aria-expanded={expanded} aria-label={`${disclosureLabel}：${title}`}
            onClick={() => setExpandedId(expanded ? null : note.id)}>{disclosureLabel}</button>}
          {!disabled && <button type="button" className="btn sm" aria-label={`移除关联 ${title}`}
            onClick={() => onChange(ids.filter((id) => id !== note.id))}>移除关联</button>}
        </div>
        {note.content && (expanded ? <textarea rows={6} readOnly value={note.content} aria-label={`调研原文：${title}`} />
          : <p>{note.content.slice(0, 160)}</p>)}
      </div>;
    })}
    {!disabled && <details>
      <summary>选择调研笔记</summary>
      <input className="input" aria-label="搜索调研笔记" placeholder="搜索已标记的调研笔记"
        value={query} onChange={(e) => { setQuery(e.target.value); setOffset(0); }} />
      {error && <p role="alert">{error} <button type="button" className="btn sm" onClick={() => setRetry(retry + 1)}>重试</button></p>}
      {loading && <p role="status">正在查找笔记…</p>}
      {!error && !loading && !page.length && <p>{offset > 0
        ? "本页已没有匹配的调研笔记，可返回上一页。"
        : "没有匹配的调研笔记。在笔记中使用「同类作品与读者观察」模板，或给已有笔记添加同名标签。"}</p>}
      {page.slice(0, limit).map((note) => <label className="candidate-option" key={note.id}>
        <input type="checkbox" disabled={note.id === noteId} checked={ids.includes(note.id)} onChange={(e) => onChange(e.target.checked
          ? [...ids, note.id] : ids.filter((id) => id !== note.id))} />
        <span>{note.title || "无标题笔记"}{note.excerpt && <small>{note.excerpt}</small>}</span>
      </label>)}
      {(offset > 0 || page.length > limit) && <div className="candidate-actions">
        <button type="button" className="btn sm" disabled={loading || !offset} onClick={() => setOffset(offset - limit)}>上一页</button>
        <button type="button" className="btn sm" disabled={loading || page.length <= limit} onClick={() => setOffset(offset + limit)}>下一页</button>
      </div>}
    </details>}
    {disabled && !ids.length && <p>没有关联调研笔记</p>}
  </fieldset>;
}
