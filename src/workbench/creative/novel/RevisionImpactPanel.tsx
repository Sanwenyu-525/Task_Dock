import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CircleAlert, ChevronRight } from "lucide-react";
import StatusBadge from "../../../components/ui/StatusBadge";
import { novelManuscriptRevisionImpactPreview, type RevisionImpactBasis, type RevisionImpactPreview } from "./manuscriptIpc";
import "./revisionOverview.css";
import { errorText } from "./shared";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";

const IMPACT_OPERATION_KINDS = [
  "novel.chapter", "novel.volume", "novel.manuscript_revision",
  "novel.character", "novel.worldview", "novel.entity_refs", "novel.scene",
  "novel.timeline", "novel.outline", "novel.plotlines", "novel.story_thread",
] as const;
function committedImpactIds(projectId: string) {
  return new Set(useAgentOperationsStore.getState().recent.filter(op => op.status === "committed" &&
    op.projectId === projectId && IMPACT_OPERATION_KINDS.some(kind => kind === op.resourceKind)).map(op => op.id));
}

const TYPES: Record<string, string> = { character: "人物", worldview: "设定", timeline_event: "时间事件", plotline: "剧情线", scene: "场景", thread: "伏笔", outline_node: "大纲" };
const REFS: Record<string, string> = { entity_ref: "章节引用", scene: "场景所属章", scene_link: "场景关联", event_presentation: "事件呈现", thread_link: "伏笔关联", timeline_relation: "时间关系", relative_anchor: "相对时间锚", outline_chapter: "大纲章节", outline_plotline: "大纲关联剧情线", scene_pov: "视角人物", scene_location: "场景地点", event_presentation_location: "呈现事件地点", scene_event_location: "场景事件地点" };

export function RevisionImpactPanel({ projectId, chapterId, diff, activeChapterIds, onOpenChapter, autoAnalyze = false, claimAnalysis }: {
  projectId: string; chapterId: string; diff: RevisionImpactBasis; activeChapterIds: ReadonlySet<string>;
  onOpenChapter: (id: string) => void; autoAnalyze?: boolean; claimAnalysis?: () => boolean;
}) {
  const [result, setResult] = useState<RevisionImpactPreview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(false);
  const sequence = useRef(0);
  const hasAnalysis = useRef(false);
  const inFlight = useRef(false);
  const autoAttempted = useRef(false);
  const analysisBaseline = useRef<Set<string> | null>(null);
  const invalidate = useCallback(() => {
    if (!hasAnalysis.current) return;
    hasAnalysis.current = false;
    analysisBaseline.current = null;
    inFlight.current = false;
    ++sequence.current;
    setResult(null); setLoading(false); setError(""); setStale(true);
  }, []);
  // Reuse the central committed-operation stream, including updates while analyzing.
  useProjectOperationRefresh(projectId, IMPACT_OPERATION_KINDS, invalidate);
  useEffect(() => {
    // A chapter retiring while a read is in flight must not make its obsolete
    // result reappear if that same chapter ID becomes active again.
    if (!activeChapterIds.has(chapterId)) invalidate();
  }, [activeChapterIds,chapterId,invalidate]);
  useEffect(() => () => { sequence.current += 1; inFlight.current = false; }, []);
  const analyze = useCallback(async (automatic = false) => {
    if (!diff.from.revisionId || inFlight.current || !activeChapterIds.has(chapterId)) return;
    autoAttempted.current = true;
    // The comparison view retains an exact-key claim across transient child remounts.
    // A human-requested refresh always remains available.
    const firstForComparison = claimAnalysis?.() ?? true;
    if (automatic && !firstForComparison) return;
    inFlight.current = true;
    const token = ++sequence.current;
    const before = committedImpactIds(projectId);
    hasAnalysis.current = true;
    analysisBaseline.current = null;
    setLoading(true); setError(""); setResult(null); setStale(false);
    try {
      const value = await novelManuscriptRevisionImpactPreview(projectId, chapterId, diff);
      if (token !== sequence.current) return;
      // The refresh hook batches committed operations. Do not publish a stale read
      // in the interval before its debounce callback executes.
      if ([...committedImpactIds(projectId)].some(id => !before.has(id))) { invalidate(); return; }
      if (!value || !value.from || !value.to || value.projectId !== projectId || value.chapterId !== chapterId ||
        value.from.revisionId !== diff.from.revisionId || value.to.revisionId !== diff.to.revisionId ||
        value.from.contentSha256 !== diff.from.contentSha256 || value.to.contentSha256 !== diff.to.contentSha256) {
        throw new Error("分析结果与当前版本不一致，请重试。");
      }
      if (!Array.isArray(value.changedLines) || !Array.isArray(value.candidates) || value.candidates.length > 200
        || typeof value.truncated !== "boolean" || typeof value.coverage !== "string" || typeof value.uncertainty !== "string"
        || value.candidates.some(item=>!item || typeof item.kind !== "string" || typeof item.title !== "string"
          || typeof item.referenceId !== "string" || typeof item.referenceKind !== "string"
          || (item.laterChapterId !== null && typeof item.laterChapterId !== "string"))) {
        throw new Error("返回的改稿影响证据不完整，请重试。");
      }
      analysisBaseline.current = before;
      setResult(value);
    } catch (cause) {
      if (token === sequence.current) { hasAnalysis.current = false; setError(errorText(cause)); }
    } finally {
      if (token === sequence.current) { inFlight.current = false; setLoading(false); }
    }
  }, [projectId, chapterId, diff, activeChapterIds, invalidate, claimAnalysis]);
  // A verified receipt or exact displayed version comparison enables this one-shot read. Defer to the
  // microtask so StrictMode effect teardown or an immediate scope switch never
  // consumes the auto attempt or publishes an obsolete result.
  useEffect(() => {
    if (!autoAnalyze || autoAttempted.current || !activeChapterIds.has(chapterId)) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active && !autoAttempted.current) void analyze(true);
    });
    return () => { active = false; };
  }, [autoAnalyze, analyze, activeChapterIds, chapterId]);
  const visibleResult = result && activeChapterIds.has(chapterId) ? result : null;
  return <section className="novel-rev-preview-panel novel-rev-impact" aria-label="改稿影响分析">
    <header className="novel-rev-preview-head">
      <h4>改稿影响分析</h4>
      <StatusBadge tone="neutral" size="sm">只读 · 待核对</StatusBadge>
      <button type="button" className="btn sm" disabled={loading || !activeChapterIds.has(chapterId)} onClick={() => void analyze()}>
        {loading ? "分析中…" : result || stale ? "重新分析" : "分析影响"}
      </button>
    </header>
    {(error || stale || visibleResult) && <div className="novel-rev-impact-body">
      {error && <p role="alert" className="novel-rev-impact-feedback is-error"><CircleAlert size={14} aria-hidden="true" /><span>{error}</span></p>}
      {stale && <p role="status" className="novel-rev-impact-feedback"><AlertTriangle size={14} aria-hidden="true" /><span>关联已变化，请重新分析。</span></p>}
      {visibleResult && <>
        <p className="novel-rev-impact-summary" role="status">{visibleResult.changedLines.length} 处差异 · {visibleResult.candidates.length} 条待核对关联{visibleResult.truncated ? "（结果达到上限，未完整展示）" : ""}</p>
        <p className="novel-rev-meta">{visibleResult.uncertainty}</p>
        {!visibleResult.candidates.length && <p className="novel-rev-meta">{
          visibleResult.coverage === "unchanged" ? "版本内容完全一致。" :
          visibleResult.coverage === "hash_changed_without_line_diff" ? "哈希变化但未检测到行级差异，无法判断影响。" :
          "没有找到有效关联证据，不代表没有影响。"
        }</p>}
        {visibleResult.candidates.length > 0 && <div className="novel-rev-impact-scroll">
          <ul>
            {visibleResult.candidates.map((item, index) => <li key={JSON.stringify([item.referenceId, item.sourceReferenceId, item.laterReferenceId, index])}>
              <div className="novel-rev-impact-reference">
                <strong>{TYPES[item.kind] ?? item.kind} · {item.title}</strong>
                <span className="novel-rev-meta">{REFS[item.referenceKind] ?? item.referenceKind}{item.role ? " · " + item.role : ""}</span>
              </div>
              {item.laterChapterId && (activeChapterIds.has(item.laterChapterId)
                ? <button type="button" className="btn ghost sm" onClick={() => {
                    const before = analysisBaseline.current;
                    // Change events are batched. Check again on the actual
                    // action, not only when the read request originally resolved.
                    if (!before || [...committedImpactIds(projectId)].some(id => !before.has(id))) {
                      invalidate();
                      return;
                    }
                    if (activeChapterIds.has(chapterId) && activeChapterIds.has(item.laterChapterId!)) onOpenChapter(item.laterChapterId!);
                  }}>后续章：{item.laterChapterTitle}<ChevronRight size={13} aria-hidden="true" /></button>
                : <span className="novel-rev-impact-feedback"><AlertTriangle size={13} aria-hidden="true" /><span>后续章已不在有效目录，请重新分析。</span></span>)}
            </li>)}
          </ul>
        </div>}
      </>}
    </div>}
  </section>;
}
