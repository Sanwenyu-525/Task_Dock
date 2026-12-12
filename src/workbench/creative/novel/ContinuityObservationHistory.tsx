import { useEffect, useRef, useState } from "react";
import { CONTINUITY_SCOPE_LABELS, continuitySourceLabel, continuityStatusLabel, evidenceTypeLabel, stampText,
  type NovelContinuityFinding, type NovelContinuityObservation, type NovelContinuityObservationPage,
  type NovelContinuityObservationSummary } from "./continuity";
import { novelContinuityObservationsList } from "./continuityIpc";
import { errorText } from "./shared";
import { ContinuityIntervalEvidence } from "./ContinuityIntervalEvidence";
import { ContinuityOrderEvidence, partitionTimelineEvidence } from "./ContinuityOrderEvidence";
import "./continuityObservations.css";

function resultText(item: Pick<NovelContinuityObservationSummary, "outcome" | "repeatedAfterResolution">) {
  return item.outcome === "not_matched" ? "未再发现" : item.repeatedAfterResolution ? "再次发现已处理的问题" : "发现问题";
}
function coverageText(coverage: NovelContinuityObservationSummary["coverage"]) {
  return coverage === "ai_suggestion" ? "AI 建议，需人工核实" : "结构规则检查";
}

function ObservationEntry({ item }: { item: NovelContinuityObservation }) {
  const { snapshot, baseline } = item;
  const { interval, order, other } = partitionTimelineEvidence(snapshot);
  const checkedRule = baseline.rules.find(rule => rule.id === snapshot.ruleId);
  return <details className="novel-revision-preview">
    <summary>第 {item.sequence} 次 · {resultText(item)} · {stampText(item.createdAt)}</summary>
    <div className="novel-cnt-info-list">
      <p><strong>{snapshot.title}</strong></p>
      {item.outcome === "not_matched" && checkedRule && checkedRule.version !== snapshot.ruleVersion &&
        <p className="novel-meta">本轮按 v{checkedRule.version} 检查，未再检出。下方保留上次命中时的 v{snapshot.ruleVersion} 证据。</p>}
      <p>{snapshot.explanation}</p>
      <p className="novel-meta">{continuitySourceLabel(snapshot.source)} · {coverageText(baseline.coverage)} · {snapshot.ruleTitle} v{snapshot.ruleVersion}</p>
      <p className="novel-meta">检查范围：{CONTINUITY_SCOPE_LABELS[baseline.scopeKind] ?? baseline.scopeKind}{baseline.scopeId ? ` · ${baseline.scopeId}` : ""}</p>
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
      {baseline.chapters.length ? <ul>{baseline.chapters.map(chapter => <li key={chapter.chapterId}>
        章节 {chapter.chapterId} · {chapter.available
          ? chapter.revision == null ? "当时未记录修订号" : `当时修订号 ${chapter.revision}`
          : "检查时章节已不可用"}
      </li>)}</ul> : <p className="novel-meta">此轮没有关联的章节正文版本。</p>}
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
export function ContinuityObservationHistory({ finding }: { finding: NovelContinuityFinding }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<PageState>(empty);
  const request = useRef(0), pending = useRef(false);
  const { projectId, id: findingId, latestObservation: latest } = finding;
  useEffect(() => {
    const token = ++request.current;
    if (!open) { pending.current = false; return; }
    pending.current = true;
    setPage({ ...empty, loading: true });
    void novelContinuityObservationsList({ projectId, findingId }).then(value => {
      const result = checkedPage(value, projectId, findingId, 0);
      if (request.current === token) setPage({ items: result.items, total: result.total, nextOffset: result.offset + result.items.length, hasMore: result.hasMore, loading: false, error: "" });
    }).catch(cause => {
      if (request.current === token) setPage({ ...empty, error: errorText(cause) });
    }).finally(() => { if (request.current === token) pending.current = false; });
    return () => { request.current += 1; pending.current = false; };
  }, [open, projectId, findingId, finding.revision, latest?.id, attempt]);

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
    <details className="novel-revision-preview" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>查看历次检查与旧证据</summary>
      {open && <div aria-busy={page.loading}>
        {page.items.map(item => <ObservationEntry key={item.id} item={item} />)}
        {page.loading && <p className="novel-meta" role="status">正在读取检查记录…</p>}
        {!page.loading && !page.error && !page.items.length && <p className="novel-meta">还没有保存分次记录；以前的状态历史仍在下方保留。</p>}
        {page.items.length > 0 && <p className="novel-meta">已加载 {page.items.length} / {page.total} 次记录</p>}
        {page.error && <div className="novel-load-error" role="alert">
          <span>检查记录读取失败：{page.error}</span>
          <button type="button" className="novel-btn" disabled={page.loading} onClick={() => page.items.length ? void loadMore() : setAttempt(value => value + 1)}>重试读取记录</button>
        </div>}
        {page.hasMore && !page.error && <button type="button" className="novel-btn" disabled={page.loading} onClick={() => void loadMore()}>加载更早记录</button>}
      </div>}
    </details>
  </section>;
}
