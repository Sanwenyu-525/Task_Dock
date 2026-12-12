import { useEffect, useMemo, useRef, useState } from "react";
import { CONTINUITY_SCOPE_LABELS, continuitySourceLabel, continuityStatusLabel, evidenceTypeLabel, stampText,
  type NovelContinuityFinding, type NovelContinuityObservation, type NovelContinuityObservationPage,
  type NovelContinuityObservationSummary } from "./continuity";
import { novelContinuityObservationGet, novelContinuityObservationsList } from "./continuityIpc";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import { errorText } from "./shared";
import { ContinuityIntervalEvidence } from "./ContinuityIntervalEvidence";
import { ContinuityOrderEvidence, partitionTimelineEvidence } from "./ContinuityOrderEvidence";
import { ContinuityChapterComparison } from "./ContinuityChapterComparison";
import type { SaveContinuityCheckpoint } from "./useContinuityCheckpoint";
import "./continuityObservations.css";

function resultText(item: Pick<NovelContinuityObservationSummary, "outcome" | "repeatedAfterResolution">) {
  return item.outcome === "not_matched" ? "未再发现" : item.repeatedAfterResolution ? "再次发现已处理的问题" : "发现问题";
}
function coverageText(coverage: NovelContinuityObservationSummary["coverage"]) {
  return coverage === "ai_suggestion" ? "AI 建议，需人工核实" : "结构规则检查";
}

type Directory = Map<string, { title: string; suffix: string }>;

function currentNames(rows: (NovelChapterSummary | NovelScenePlan)[] | undefined, projectId: string) {
  if (!rows) return;
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    if (row.projectId !== projectId) continue;
    const title = row.title.trim();
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title)!.push(row.id);
  }
  const names: Directory = new Map();
  for (const [title, ids] of groups) {
    ids.forEach((id, i) => names.set(id, { title, suffix: ids.length > 1 ? `（同名 ${i + 1}/${ids.length}）` : "" }));
  }
  return names;
}

function historicalName(kind: "chapter" | "scene", id: string | null, names: Directory | undefined, original?: string) {
  const label = CONTINUITY_SCOPE_LABELS[kind];
  const current = id ? names?.get(id) : undefined;
  const then = original ? `检查时：${original}` : "当时名称未知";
  if (!current) return `${then} · ${names ? `当前目录未找到该${label}` : "当前目录未加载"}`;
  if (original === current.title && !current.suffix) return then;
  return `${then} · 现名：${current.title || `未命名${label}`}${current.suffix}`;
}

type CompareChapter = (chapterId: string, observationId: string, revisionId: string) => void;
type OpenCurrentChapter = (chapterId: string, observationId: string) => void;

function ObservationEntry({ item, chapters, scenes, onCompare, onSaveBeforeEdit, onOpenCurrentChapter, reveal }: {
  reveal?: boolean; onCompare?: CompareChapter; onSaveBeforeEdit?: SaveContinuityCheckpoint;
  item: NovelContinuityObservation; chapters?: Directory; scenes?: Directory; onOpenCurrentChapter?: OpenCurrentChapter;
}) {
  const summary = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = summary.current;
    if (!reveal || !node || !(node.parentElement instanceof HTMLDetailsElement)) return;
    node.parentElement.open = true;
    node.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: "center" });
  }, [reveal, item.id]);
  const { snapshot, baseline } = item;
  const { scopeKind, scopeId } = baseline;
  const original = item.runAvailable && scopeId ? item.runScopeName?.trim() : undefined;
  const scope = scopeKind === "book" ? "全书" : `${CONTINUITY_SCOPE_LABELS[scopeKind]} · ${historicalName(
    scopeKind, scopeId, scopeKind === "chapter" ? chapters : scenes, original,
  )}`;
  const { interval, order, other } = partitionTimelineEvidence(snapshot);
  const checkedRule = baseline.rules.find(rule => rule.id === snapshot.ruleId);
  return <details className="novel-revision-preview">
    <summary ref={summary}>第 {item.sequence} 次 · {resultText(item)} · {stampText(item.createdAt)} · {CONTINUITY_SCOPE_LABELS[scopeKind]}{original && `《${original}》`}</summary>
    <div className="novel-cnt-info-list">
      <p><strong>{snapshot.title}</strong></p>
      {item.outcome === "not_matched" && checkedRule && checkedRule.version !== snapshot.ruleVersion &&
        <p className="novel-meta">本轮按 v{checkedRule.version} 检查，未再检出。下方保留上次命中时的 v{snapshot.ruleVersion} 证据。</p>}
      <p>{snapshot.explanation}</p>
      <p className="novel-meta">{continuitySourceLabel(snapshot.source)} · {coverageText(baseline.coverage)} · {snapshot.ruleTitle} v{snapshot.ruleVersion}</p>
      <p className="novel-meta novel-cnt-observation-scope">检查范围：{scope}</p>
      <p className="novel-meta">当时目标：{snapshot.targetLabel || snapshot.targetId}</p>
      <p className="novel-meta">当时人工状态：{continuityStatusLabel(snapshot.status)} · {snapshot.statusReason || "未填写处理备注"}</p>
      {!item.runAvailable && <p className="novel-meta">原检查运行记录已删除，当次证据仍保留。</p>}
      {!item.findingAvailable && <p className="novel-meta">原问题已删除，当次证据仍保留。</p>}
      {item.outcome === "not_matched" && <p className="novel-meta">本轮未再次匹配规则；下面保留的问题和证据供历史对照。</p>}
      <h5>检查时保留的证据</h5>
      {interval.length > 0 && <ContinuityIntervalEvidence finding={snapshot} items={interval} />}
      {order.length > 0 && <ContinuityOrderEvidence items={order} version={snapshot.ruleVersion} />}
      {snapshot.evidence.length ? other.map(evidence => <article className="novel-cnt-evidence-card" key={evidence.id}>
        <header><span className="novel-badge">{evidenceTypeLabel(evidence.refType)}</span><span>{evidence.label || evidence.refId}</span></header>
        <p>{evidence.excerpt || "当次未保存摘录。"}</p>
      </article>) : <p className="novel-meta">当次没有保存证据条目。</p>}
      <h5>检查时的正文版本</h5>
      {baseline.chapters.length ? <ul className="novel-cnt-version-list" aria-label="检查时的正文版本">{baseline.chapters.map(chapter => {
        const current = chapters?.get(chapter.chapterId);
        const name = scopeKind === "chapter" && scopeId === chapter.chapterId
          ? original || historicalName("chapter", chapter.chapterId, chapters)
          : current ? `当前章名：${current.title || "未命名章节"}${current.suffix}`
            : chapters ? "当前目录未找到该章节" : "当前目录未加载";
        return <li key={chapter.chapterId}>
          <span>{name} · {chapter.available
            ? chapter.revision == null ? "当时未记录修订号" : `当时修订号 ${chapter.revision}`
            : "检查时章节已不可用"}</span>
          {current && chapter.available && chapter.contentSha256 && onCompare &&
            <ContinuityChapterComparison projectId={item.projectId} chapterId={chapter.chapterId}
              onSaveBeforeEdit={onSaveBeforeEdit
                ? currentRequest => onSaveBeforeEdit(item, chapter, currentRequest) : undefined}
              contentSha256={chapter.contentSha256} onCompare={id => onCompare(chapter.chapterId, item.id, id)} />}
          {current && onOpenCurrentChapter && <button type="button" className="novel-btn"
            aria-description={`${current.title || "未命名章节"}${current.suffix}`}
            onClick={() => onOpenCurrentChapter(chapter.chapterId, item.id)}>打开当前正文</button>}
        </li>;
      })}</ul> : <p className="novel-meta">此轮没有关联的章节正文版本。</p>}
      <details className="novel-revision-preview">
        <summary>查看原始标识</summary>
        <div className="novel-cnt-info-list novel-meta">
          <p>运行标识：{item.runId}</p>
          {scopeKind !== "book" && scopeId && <p>范围标识：{scopeId}</p>}
          {baseline.chapters.map((chapter, index) => <p key={chapter.chapterId}>正文版本第 {index + 1} 项：{chapter.chapterId}</p>)}
        </div>
      </details>
      <p className="novel-meta">以上是检查时保留的版本和证据，不代表当前正文，也不会替换当前正文。</p>
    </div>
  </details>;
}

type PageState = { items: NovelContinuityObservation[]; total: number; nextOffset: number; hasMore: boolean; loading: boolean; error: string };
const empty: PageState = { items: [], total: 0, nextOffset: 0, hasMore: false, loading: false, error: "" };

function checkedPage(page: NovelContinuityObservationPage, projectId: string, findingId: string, offset: number) {
  if (!page || !Array.isArray(page.items) || page.offset !== offset || page.items.some(item => item.projectId !== projectId || item.findingId !== findingId)) {
    throw new Error("检查记录与当前问题不匹配，请重新读取。");
  }
  if (page.hasMore && !page.items.length) throw new Error("检查记录分页未返回内容，请重试。");
  return page;
}

/** 展开时才读取历史；分页失败保留已有证据，换问题或刷新后旧响应失效。 */
export function ContinuityObservationHistory({ finding, chapters, scenes, onCompare, onSaveBeforeEdit, onOpenCurrentChapter, revealObservationId }: {
  revealObservationId?: string; onCompare?: CompareChapter; onSaveBeforeEdit?: SaveContinuityCheckpoint;
  finding: NovelContinuityFinding; chapters?: NovelChapterSummary[]; scenes?: NovelScenePlan[];
  onOpenCurrentChapter?: OpenCurrentChapter;
}) {
  const [open, setOpen] = useState(false);
  const [focusedId, setFocusedId] = useState<string>();
  useEffect(() => {
    if (!revealObservationId) return;
    setFocusedId(revealObservationId);
    setOpen(true);
  }, [revealObservationId]);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<PageState>(empty);
  const request = useRef(0), pending = useRef(false);
  const { projectId, id: findingId, latestObservation: latest } = finding;
  const chapterNames = useMemo(() => open ? currentNames(chapters, projectId) : undefined, [open, chapters, projectId]);
  const sceneNames = useMemo(() => open ? currentNames(scenes, projectId) : undefined, [open, scenes, projectId]);
  useEffect(() => {
    const token = ++request.current;
    if (!open) { pending.current = false; return; }
    pending.current = true;
    setPage({ ...empty, loading: true });
    // 直接按 ID 取回离开时的记录，期间新增复查不会改变返回位置。
    const load = focusedId
      ? novelContinuityObservationGet(projectId, focusedId).then(item => {
          if (item.id !== focusedId) throw new Error("未找到离开时的复查记录。");
          return { items: [item], offset: 0, limit: 1, total: 1, hasMore: false };
        })
      : novelContinuityObservationsList({ projectId, findingId });
    void load.then(value => {
      const result = checkedPage(value, projectId, findingId, 0);
      if (request.current === token) setPage({ items: result.items, total: result.total, nextOffset: result.offset + result.items.length, hasMore: result.hasMore, loading: false, error: "" });
    }).catch(cause => {
      if (request.current === token) setPage({ ...empty, error: errorText(cause) });
    }).finally(() => { if (request.current === token) pending.current = false; });
    return () => { request.current += 1; pending.current = false; };
  }, [open, focusedId, projectId, findingId, finding.revision, latest?.id, attempt]);

  async function loadMore() {
    if (pending.current || !open) return;
    pending.current = true;
    const token = request.current;
    setPage(value => ({ ...value, loading: true, error: "" }));
    try {
      const result = checkedPage(await novelContinuityObservationsList({ projectId, findingId, offset: page.nextOffset }), projectId, findingId, page.nextOffset);
      if (request.current === token) setPage(value => ({
        items: [...value.items, ...result.items.filter(item => !value.items.some(existing => existing.id === item.id))],
        total: result.total, nextOffset: result.offset + result.items.length, hasMore: result.hasMore, loading: false, error: "",
      }));
    } catch (cause) {
      if (request.current === token) setPage(value => ({ ...value, loading: false, error: errorText(cause) }));
    } finally { if (request.current === token) pending.current = false; }
  }

  return <section className="novel-cnt-section novel-cnt-observations" aria-label="复查结果与历史">
    <header className="novel-cnt-section-head"><h4>最近一次复查</h4></header>
    {latest ? <div role="status">
      <strong>{resultText(latest)}</strong>
      <p className="novel-meta">{stampText(latest.createdAt)} · {coverageText(latest.coverage)}</p>
      <p className="novel-meta">当前人工状态：{continuityStatusLabel(finding.status)}。检查结果不会自动改变人工处理记录。</p>
    </div> : <p className="novel-meta">尚无分次检查记录；原问题与人工处理历史保留。</p>}
    <details className="novel-revision-preview" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>查看历次检查与旧证据</summary>
      {open && <div aria-busy={page.loading}>
        {focusedId && <div className="novel-cnt-history-return">
          <span className="novel-meta">已返回原复查记录</span>
          <button type="button" className="novel-btn novel-btn-ghost" onClick={() => setFocusedId(undefined)}>查看全部检查记录</button>
        </div>}
        {page.items.map(item => <ObservationEntry reveal={item.id === focusedId} key={item.id} item={item} chapters={chapterNames} scenes={sceneNames}
          onCompare={onCompare} onSaveBeforeEdit={onSaveBeforeEdit} onOpenCurrentChapter={onOpenCurrentChapter} />)}
        {page.loading && <p className="novel-meta" role="status">正在读取检查记录…</p>}
        {!page.loading && !page.error && !page.items.length && <p className="novel-meta">还没有保存分次记录；以前的状态历史仍在下方保留。</p>}
        {!focusedId && page.items.length > 0 && <p className="novel-meta">已加载 {page.items.length} / {page.total} 次记录</p>}
        {page.error && <div className="novel-load-error" role="alert">
          <span>检查记录读取失败：{page.error}</span>
          <button type="button" className="novel-btn" disabled={page.loading} onClick={() => page.items.length ? void loadMore() : setAttempt(value => value + 1)}>重试读取记录</button>
        </div>}
        {page.hasMore && !page.error && <button type="button" className="novel-btn" disabled={page.loading} onClick={() => void loadMore()}>加载更早记录</button>}
      </div>}
    </details>
  </section>;
}
