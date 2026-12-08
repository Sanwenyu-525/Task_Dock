import { useEffect, useRef, useState } from "react";
import { registerModuleGuard } from "../../../lib/moduleGuard";
import { WorkspaceState } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelOutlineNode, NovelStoryPlanningSnapshot } from "./storyPlanning";
import { errorText } from "./shared";
import {
  OUTLINE_BRIEF_FIELD_LABELS, novelOutlineBriefRefsList, novelOutlineBriefRefsSave,
  outlineBriefValueText, type OutlineBriefField, type OutlineBriefRefsNode,
} from "./outlineBriefIpc";
import "./outlineBrief.css";

type Session = { row: OutlineBriefRefsNode; briefRevision: number; selected: OutlineBriefField[] };
const FIELDS = Object.keys(OUTLINE_BRIEF_FIELD_LABELS) as OutlineBriefField[];
function selectionChanged(session: Session | null): boolean {
  return Boolean(session && (session.selected.length !== session.row.fields.length ||
    session.row.fields.some((ref) => !session.selected.includes(ref.field))));
}

export function OutlineBriefEditor({ projectId, node, snapshot, archived, blockedReason, onDirtyChange, onSaved, onNotice }: {
  projectId: string;
  node: NovelOutlineNode;
  snapshot: NovelStoryPlanningSnapshot;
  archived: boolean;
  blockedReason: string | null;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const latest = useRef(session); latest.current = session;
  const active = useRef(true);
  const request = useRef(0);
  const pending = useRef(false);
  const dirty = selectionChanged(session);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; request.current += 1; };
  }, []);
  useEffect(() => { onDirtyChange(dirty || saving); }, [dirty, saving, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  async function read(replaceDraft = false) {
    if (pending.current) return;
    const sequence = ++request.current;
    setLoading(true); setError(null);
    try {
      const result = await novelOutlineBriefRefsList(projectId, { nodeId: node.id });
      if (!active.current || sequence !== request.current) return;
      const row = result?.nodes?.find((item) => item.nodeId === node.id);
      if (result?.projectId !== projectId || !Number.isSafeInteger(result.briefRevision) ||
        !row || !Number.isSafeInteger(row.refsVersion) || !Array.isArray(row.fields)) {
        throw new Error("未取得完整的企划采用记录，请重新读取。");
      }
      const current = latest.current;
      if (!replaceDraft && selectionChanged(current)) {
        setChangedElsewhere(current!.row.refsVersion !== row.refsVersion || current!.briefRevision !== result.briefRevision);
      } else {
        setSession({ row, briefRevision: result.briefRevision, selected: row.fields.map((ref) => ref.field) });
        setChangedElsewhere(false);
      }
    } catch (cause) {
      if (active.current && sequence === request.current) setError(errorText(cause));
    } finally {
      if (active.current && sequence === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    void read();
    // 快照刷新后重读引用；保留未保存选择，防止外部修改覆盖本地草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot]);
  function discard() {
    if (pending.current) return;
    setSession((current) => current ? { ...current, selected: current.row.fields.map((ref) => ref.field) } : null);
    setChangedElsewhere(false); setError(null);
  }
  useEffect(() => {
    if (!dirty && !saving) return;
    return registerModuleGuard({
      id: `novel-outline-brief:${projectId}:${node.id}`, label: () => "大纲企划采用",
      isDirty: () => selectionChanged(latest.current) || pending.current, discard,
    });
  }, [dirty, saving, projectId, node.id]);

  const staleCount = session?.row.fields.filter((ref) => ref.stale).length ?? 0;
  const versionMismatch = session !== null && session.briefRevision !== snapshot.briefRevision;
  const reason = archived ? "项目已归档，企划采用只读。" : blockedReason;
  const blocked = Boolean(reason) || loading || saving || Boolean(error) || changedElsewhere || versionMismatch || !snapshot.brief;
  async function save() {
    if (blocked || pending.current || !session || (!dirty && staleCount === 0)) return;
    pending.current = true; setSaving(true); setError(null);
    request.current += 1;
    try {
      const row = await novelOutlineBriefRefsSave(projectId, node.id, session.selected, session.briefRevision, session.row.refsVersion);
      if (!active.current) return;
      if (row?.nodeId !== node.id || !Number.isSafeInteger(row.refsVersion) || !Array.isArray(row.fields)) {
        throw new Error("未取得保存后的企划采用记录，请重新读取。");
      }
      setSession({ row, briefRevision: session.briefRevision, selected: row.fields.map((ref) => ref.field) });
      setChangedElsewhere(false);
      onNotice("ok", row.fields.length ? `「${node.title}」已采用 ${row.fields.length} 项当前企划` : `已清除「${node.title}」的企划采用`);
      await onSaved();
    } catch (cause) {
      if (active.current) setError(errorText(cause));
    } finally {
      pending.current = false;
      if (active.current) setSaving(false);
    }
  }

  return (
    <section className="outline-brief-reference" aria-label="节点采用的企划">
      <div className="novel-section-head">
        <h4 className="novel-section-title">采用的企划</h4>
        <span className="novel-meta">{session?.row.fields.length ?? 0} 项{staleCount > 0 ? ` · ${staleCount} 项待复核` : ""}</span>
      </div>
      <p className="novel-meta">保留取用当时的原文。企划变化后先对照内容，再明确采用当前版本；不会改写节点摘要或正文。</p>
      {reason && <p className="novel-meta" role="status">{reason}</p>}
      {loading && <WorkspaceState kind="loading" density="inline" title="正在读取企划采用…" />}
      {error && <div className="novel-banner novel-banner-error" role="status">企划采用读取或保存失败：{error}</div>}
      {(changedElsewhere || versionMismatch) && <div className="novel-banner novel-banner-warning" role="status">企划或采用记录已更新，选择草稿已保留。请放弃选择并重新读取后再采用。</div>}
      {session && <>
        {staleCount > 0 && <div className="novel-banner novel-banner-warning" role="status">企划原文已变化，{staleCount} 项采用已过期；下方仍保留当时原文，尚未复核。</div>}
        {session.row.fields.length === 0 ? <p className="novel-muted">此节点尚未采用企划。选择一个或多个已填写字段，再保存采用。</p> : (
          <dl className="outline-brief-values">
            {session.row.fields.map((ref) => <div key={ref.field}>
              <dt>{OUTLINE_BRIEF_FIELD_LABELS[ref.field]} <span className="novel-meta">取用时 · 企划 v{ref.capturedBriefRevision}{ref.stale ? " · 已过期" : " · 与当前一致"}</span></dt>
              <dd>{outlineBriefValueText(ref.capturedValue) || "（当时未填写）"}</dd>
              {ref.stale && <dd className="outline-brief-current"><span className="novel-meta">当前企划：</span>{outlineBriefValueText(ref.currentValue) || "（已清空）"}</dd>}
            </div>)}
          </dl>
        )}
        {!snapshot.brief ? <p className="novel-muted">先在企划页保存故事企划，再选择采用字段。</p> : (
          <details className="outline-brief-picker">
            <summary>选择采用字段（已选 {session.selected.length} 项）</summary>
            <fieldset className="novel-outline-plotlines" disabled={Boolean(reason) || loading || saving || changedElsewhere || versionMismatch}>
              <legend>采用企划字段，可多选；取消全部选择可清除采用</legend>
              {FIELDS.map((field) => {
                const text = outlineBriefValueText(snapshot.brief![field]);
                const adopted = session.row.fields.some((ref) => ref.field === field);
                return <label key={field} className="outline-brief-option">
                  <input type="checkbox" name="outline-brief-fields" value={field} aria-label={`采用企划字段：${OUTLINE_BRIEF_FIELD_LABELS[field]}`} checked={session.selected.includes(field)} disabled={!text && !adopted}
                    onChange={(event) => setSession((current) => current ? { ...current, selected: event.target.checked ? [...current.selected, field] : current.selected.filter((key) => key !== field) } : null)} />
                  <span><strong>{OUTLINE_BRIEF_FIELD_LABELS[field]}</strong><span className="outline-brief-option-text">{text || "尚未填写"}</span></span>
                </label>;
              })}
            </fieldset>
          </details>
        )}
      </>}
      <div className="novel-form-actions">
        <button type="button" className="novel-btn" disabled={blocked || !session || (!dirty && staleCount === 0)} onClick={() => void save()}>
          {saving ? "正在保存采用…" : dirty && session?.selected.length === 0 ? "清除企划采用" : staleCount > 0 ? "复核并采用当前企划" : "采用所选企划字段"}
        </button>
        {dirty && <button type="button" className="novel-btn-ghost" disabled={saving || loading} onClick={discard}>放弃采用选择</button>}
        <button type="button" className="novel-btn-ghost" disabled={saving || loading} onClick={() => void read(true)}>{dirty ? "放弃选择并重新读取" : "重新读取采用"}</button>
      </div>
    </section>
  );
}
