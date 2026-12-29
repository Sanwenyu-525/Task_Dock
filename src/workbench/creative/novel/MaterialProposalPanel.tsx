import { useCallback, useEffect, useRef, useState } from "react";
import { copyText } from "../../../lib/clipboard";
import StatusBadge from "../../../components/ui/StatusBadge";
import { normalizeError } from "../../../lib/errors";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { materialProposalPackage, materialProposalImport, materialProposalReview, materialProposalHistory,
  type AnalysisPackage, type AnalysisSource, type AnalysisReturn, type ReturnedProposal,
  type MaterialProposalImport, type MaterialProposalReview, type MaterialProposalHistoryItem,
  type ImportInput, type ReviewInput, type ProposalDecision } from "./materialProposalIpc";
import type { NovelManuscriptRevision } from "./manuscriptTypes";

type Props = { projectId: string; selected: NovelManuscriptRevision; currentContentSha256: string; archived: boolean };
type Pending = { kind: "import"; input: ImportInput } | { kind: "review"; input: ReviewInput };
// Process-local exact retry intent only. Never persist manuscript text or raw external input here.
const unresolved = new Map<string, Pending>();
const running = new Set<string>();
const listeners = new Map<string, Set<(refresh: boolean) => void>>();
function notifyScope(key: string, refresh = false) { listeners.get(key)?.forEach(listener => listener(refresh)); }
const definitive = new Set(["CONFLICT", "VALIDATION_ERROR", "NOT_FOUND", "PERMISSION_DENIED"]);
const MATERIAL_PROPOSAL_OPERATION_KINDS = [
  "novel.chapter", "novel.manuscript_revision", "novel.character", "novel.timeline_event", "novel.timeline", "novel.story_thread",
] as const;
const labels = { event: "事件", person_state: "人物状态", foreshadow: "伏笔" } as const;
const decisionLabels = { accepted_proposal: "已接受建议", dismissed: "已忽略" } as const;
const returnFormat = [
  "根据下方不可变正文分析事件、人物状态、伏笔，仅提出待核实建议，不修改正式资料。",
  "返回严格 JSON 对象，不加 Markdown：顶层字段仅 schemaVersion（数值 1）、packageId、source、proposals（数组）。每条仅 kind、target、title、explanation、byteStart、byteEnd、quote。",
  "packageId 与 source 完整照抄分析包；kind 仅 event/person_state/foreshadow。",
  'target 仅 mode 为 unbound 的对象（无其他字段），或 mode 为 existing 的对象（另含 targetId、expectedRevision 数值、expectedUpdatedAt 字符串）；existing 必须逐项使用包内相同 kind 目标的 id/revision/updatedAt，不得编造 ID。',
  "byteStart（含）和 byteEnd（不含）为正文 UTF-8 字节偏移，quote 必须逐字匹配原文。每份 1–32 条；无可靠证据时不要编造，不必导入。",
  "仅依据正文与已列资料，区分事实与推测。不得将建议当成已确认的事实，也不要包含额外字段。返回 JSON 不超过 64 KiB。",
].join("\n");
const analysisPrompt = (pack: AnalysisPackage) => returnFormat + "\n\n分析包 JSON：\n" + JSON.stringify(pack, null, 2);
const goodId = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const digest = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const sameSource = (a: AnalysisSource, b: AnalysisSource) => !!a && !!b && a.projectId === b.projectId
  && a.chapterId === b.chapterId && a.revisionId === b.revisionId && a.revisionNo === b.revisionNo
  && a.contentSha256 === b.contentSha256;
function validSource(source: AnalysisSource) {
  return !!source && goodId(source.projectId) && goodId(source.chapterId) && goodId(source.revisionId)
    && Number.isSafeInteger(source.revisionNo) && source.revisionNo > 0 && digest(source.contentSha256);
}
function validProposal(p: ReturnedProposal) {
  return !!p && Object.hasOwn(labels, p.kind) && goodId(p.title) && goodId(p.explanation) && goodId(p.quote)
    && Number.isSafeInteger(p.byteStart) && Number.isSafeInteger(p.byteEnd) && p.byteStart >= 0 && p.byteEnd > p.byteStart
    && !!p.target && (p.target.mode === "unbound" || (p.target.mode === "existing" && goodId(p.target.targetId)
      && Number.isSafeInteger(p.target.expectedRevision) && goodId(p.target.expectedUpdatedAt)));
}
function sameProposal(a: ReturnedProposal, b: ReturnedProposal) {
  if (!validProposal(a) || !validProposal(b) || a.kind !== b.kind || a.title !== b.title || a.explanation !== b.explanation
    || a.quote !== b.quote || a.byteStart !== b.byteStart || a.byteEnd !== b.byteEnd || a.target.mode !== b.target.mode) return false;
  return a.target.mode === "unbound" || (b.target.mode === "existing" && a.target.targetId === b.target.targetId
    && a.target.expectedRevision === b.target.expectedRevision && a.target.expectedUpdatedAt === b.target.expectedUpdatedAt);
}
function validImport(row: MaterialProposalImport, projectId: string, chapterId: string) {
  return !!row && goodId(row.id) && Number.isSafeInteger(row.seq) && row.seq > 0 && digest(row.packageId)
    && digest(row.payloadSha256) && goodId(row.receivedAt) && typeof row.stale === "boolean"
    && validSource(row.source) && row.source.projectId === projectId && row.source.chapterId === chapterId
    && Array.isArray(row.candidates) && row.candidates.length > 0 && row.candidates.length <= 32
    && new Set(row.candidates.map(c => c?.id)).size === row.candidates.length
    && row.candidates.every(c => !!c && digest(c.id) && c.provenance === "external_import_unverified" && validProposal(c.proposal));
}
function matchesImport(row: MaterialProposalImport, input: ImportInput) {
  if (!validImport(row, input.projectId, input.chapterId) || row.id !== input.operationId || row.source.revisionId !== input.revisionId) return false;
  try {
    const parsed = JSON.parse(input.rawJson) as AnalysisReturn;
    return parsed.schemaVersion === 1 && parsed.packageId === row.packageId && sameSource(parsed.source, row.source)
      && Array.isArray(parsed.proposals) && parsed.proposals.length === row.candidates.length
      && parsed.proposals.every((p, i) => sameProposal(p, row.candidates[i].proposal));
  } catch { return false; }
}
function matchesReview(r: MaterialProposalReview, input: ReviewInput) {
  return !!r && r.id === input.operationId && r.importId === input.importId && r.projectId === input.projectId
    && r.chapterId === input.chapterId && r.candidateId === input.candidateId && r.decision === input.decision
    && r.reason === input.reason && goodId(r.createdAt);
}
function validHistory(item: MaterialProposalHistoryItem, projectId: string, chapterId: string) {
  return !!item && validImport(item.imported, projectId, chapterId) && Array.isArray(item.reviews)
    && new Set(item.reviews.map(r => r?.candidateId)).size === item.reviews.length
    && item.reviews.every(r => !!r && goodId(r.id) && r.importId === item.imported.id && r.projectId === projectId
      && r.chapterId === chapterId && item.imported.candidates.some(c => c.id === r.candidateId)
      && Object.hasOwn(decisionLabels, r.decision) && typeof r.reason === "string" && goodId(r.createdAt));
}
function validPackage(p: AnalysisPackage, source: AnalysisSource) {
  return !!p && p.schemaVersion === 1 && digest(p.packageId) && sameSource(p.source, source)
    && p.providerStatus === "ai_unavailable" && goodId(p.body) && new TextEncoder().encode(p.body).length <= 512 * 1024
    && typeof p.catalogComplete === "boolean" && Array.isArray(p.targets) && p.targets.length <= 256
    && p.targets.every(t => !!t && Object.hasOwn(labels, t.kind) && goodId(t.id) && goodId(t.label)
      && goodId(t.status) && Number.isSafeInteger(t.revision) && goodId(t.updatedAt));
}
const pendingMatchesHistory = (p: Pending, item: MaterialProposalHistoryItem) => p.kind === "import"
  ? matchesImport(item.imported, p.input) : item.reviews.some(r => matchesReview(r, p.input));

export function MaterialProposalPanel(props: Props) {
  // Keep unsubmitted JSON for this exact immutable source when the current
  // manuscript or permission changes; different source identities still remount.
  const key = JSON.stringify([props.projectId, props.selected.chapterId, props.selected.id,
    props.selected.contentSha256, props.selected.revisionNo, props.selected.source]);
  return <ScopedPanel key={key} {...props} />;
}

function ScopedPanel({ projectId, selected, currentContentSha256, archived }: Props) {
  const chapterId = selected.chapterId;
  const chapterKey = JSON.stringify([projectId, chapterId]);
  const source = { projectId, chapterId, revisionId: selected.id, revisionNo: selected.revisionNo,
    contentSha256: selected.contentSha256 };
  const eligible = !archived && selected.projectId === projectId && selected.source === "milestone"
    && selected.contentSha256 === currentContentSha256;
  const [formOpen, setFormOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(() => unresolved.get(chapterKey));
  const [operationRunning, setOperationRunning] = useState(() => running.has(chapterKey));
  const [rows, setRows] = useState<MaterialProposalHistoryItem[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [historyError, setHistoryError] = useState(false);
  const mounted = useRef(false);
  const generation = useRef(0);
  const readBusy = useRef(false);
  const copyBusy = useRef(false);
  const copyEpoch = useRef(0);
  const sourceState = useRef({ currentContentSha256, archived });
  if (sourceState.current.currentContentSha256 !== currentContentSha256 || sourceState.current.archived !== archived) {
    sourceState.current = { currentContentSha256, archived };
    copyEpoch.current += 1;
  }
  const read = useCallback(async (before: number | null, reset: boolean) => {
    if (readBusy.current && !reset) return;
    const id = ++generation.current;
    const current = () => mounted.current && generation.current === id;
    readBusy.current = true; setLoading(true); setHistoryError(false);
    try {
      const page = await materialProposalHistory(projectId, chapterId, before);
      if (!current()) return;
      if (!page || !Array.isArray(page.items) || page.items.length > 50
        || !page.items.every((item, index) => validHistory(item, projectId, chapterId)
          && (before === null || item.imported.seq < before)
          && (index === 0 || item.imported.seq < page.items[index - 1].imported.seq))
        || new Set(page.items.map(x => x.imported.id)).size !== page.items.length
        || (page.nextBeforeSeq !== null && page.nextBeforeSeq !== page.items.at(-1)?.imported.seq)) {
        throw new Error("Invalid history");
      }
      const operation = unresolved.get(chapterKey);
      if (operation && !running.has(chapterKey) && page.items.some(item => pendingMatchesHistory(operation, item))) {
        unresolved.delete(chapterKey); notifyScope(chapterKey); setError(""); setMessage("已核对原操作记录。");
        if (operation.kind === "import") { setRaw(""); setFormOpen(false); }
      } else setPending(unresolved.get(chapterKey));
      setRows(old => {
        if (reset) return page.items;
        const existing = new Set(old.map(x => x.imported.id));
        return [...old, ...page.items.filter(x => !existing.has(x.imported.id))];
      });
      setCursor(page.nextBeforeSeq);
    } catch {
      if (current()) setHistoryError(true);
    } finally {
      if (current()) { readBusy.current = false; setLoading(false); }
    }
  }, [projectId, chapterId, chapterKey]);
  useEffect(() => {
    mounted.current = true;
    const listener = (refresh: boolean) => {
      setPending(unresolved.get(chapterKey));
      setOperationRunning(running.has(chapterKey));
      if (refresh) void read(null, true);
    };
    const group = listeners.get(chapterKey) ?? new Set<(refresh: boolean) => void>();
    group.add(listener); listeners.set(chapterKey, group);
    listener(false); void read(null, true);
    return () => {
      mounted.current = false; ++generation.current;
      group.delete(listener); if (!group.size) listeners.delete(chapterKey);
    };
  }, [read, chapterKey, currentContentSha256, archived]);
  useProjectOperationRefresh(projectId, MATERIAL_PROPOSAL_OPERATION_KINDS, () => {
    copyEpoch.current += 1;
    void read(null, true);
  });

  async function copyPackage() {
    if (!eligible || copyBusy.current || running.has(chapterKey)) return;
    copyBusy.current = true; setBusy(true); setMessage(""); setError("");
    const captured = copyEpoch.current;
    const current = () => mounted.current && captured === copyEpoch.current;
    try {
      const result = await materialProposalPackage(projectId, chapterId, selected.id);
      if (!current()) return;
      if (!validPackage(result, source)) throw new Error("Invalid package");
      const copied = await copyText(analysisPrompt(result));
      if (!current()) return;
      if (!copied) setError("复制失败，请重试。");
      else setMessage(result.catalogComplete ? "已复制分析包及返回格式。" : "已复制分析包及返回格式；资料目录仅含本次范围。");
    } catch {
      if (current()) setError("无法读取当前里程碑分析包，请刷新快照。");
    } finally {
      copyBusy.current = false; if (mounted.current) setBusy(false);
    }
  }
  async function execute(operation: Pending) {
    if (archived || running.has(chapterKey) || copyBusy.current) return;
    const old = unresolved.get(chapterKey);
    if (old && old !== operation) return;
    if (!old && operation.kind === "import" && !eligible) return;
    unresolved.set(chapterKey, operation); running.add(chapterKey); notifyScope(chapterKey);
    setPending(operation); setBusy(true); setError(""); setMessage("");
    let settled = false;
    let recheck = false;
    try {
      if (operation.kind === "import") {
        const result = await materialProposalImport(operation.input);
        if (!matchesImport(result, operation.input)) throw new Error("Invalid receipt");
      } else {
        const result = await materialProposalReview(operation.input);
        if (!matchesReview(result, operation.input)) throw new Error("Invalid receipt");
      }
      unresolved.delete(chapterKey); settled = true;
      if (mounted.current) {
        setMessage(operation.kind === "import" ? "建议已导入，待作者审查。" : "已记录审查，正式资料未修改。");
        if (operation.kind === "import") { setRaw(""); setFormOpen(false); }
      }
    } catch (err) {
      const normalized = normalizeError(err);
      if (!normalized.legacy && definitive.has(normalized.code)) {
        if (!old) {
          unresolved.delete(chapterKey); settled = true;
          if (mounted.current) setError("操作未通过；请刷新记录并核对当前快照。");
        } else {
          // A replay can be rejected before idempotent receipt lookup (e.g.
          // during restore). That says nothing about the first attempt.
          recheck = true;
          if (mounted.current) setError("原操作结果仍待核对，请查看历史记录。");
        }
      } else if (mounted.current) setError("操作结果待核对，不能确定是否已记录。");
    } finally {
      running.delete(chapterKey); notifyScope(chapterKey, settled || recheck);
      if (mounted.current) setBusy(false);
    }
  }
  function importResult() {
    if (!eligible || pending || running.has(chapterKey) || !raw.trim()) return;
    if (new TextEncoder().encode(raw).length > 64 * 1024) { setError("结果超过 64 KiB，无法导入。"); return; }
    void execute({ kind: "import", input: { projectId, chapterId, revisionId: selected.id, operationId: crypto.randomUUID(), rawJson: raw } });
  }
  function review(imported: MaterialProposalImport, candidateId: string, decision: ProposalDecision) {
    if (archived || pending || loading || historyError || running.has(chapterKey)
      || (decision === "accepted_proposal" && (imported.stale || imported.source.contentSha256 !== currentContentSha256))) return;
    void execute({ kind: "review", input: { projectId, chapterId, importId: imported.id, candidateId,
      operationId: crypto.randomUUID(), decision, reason: "" } });
  }
  const blocked = busy || !!pending || operationRunning;
  return (
    <article className="novel-rev-info-card novel-material-evidence" aria-label="资料分析建议">
      <header className="novel-material-evidence-head">
        <h4>资料分析建议</h4><span className="novel-rev-badge">AI 服务未接入</span>
      </header>
      {eligible && <div className="novel-form-actions">
        <button type="button" className="novel-btn-ghost" disabled={blocked} onClick={() => void copyPackage()}>复制分析包</button>
        <button type="button" className="novel-btn-ghost" disabled={blocked} aria-expanded={formOpen}
          onClick={() => setFormOpen(v => !v)}>导入分析结果</button>
      </div>}
      {formOpen && (eligible || !!raw.trim()) && <div className="novel-form">
        <label htmlFor="material-proposal-json">外部结果 JSON</label>
        <textarea id="material-proposal-json" rows={4} value={raw} disabled={blocked} readOnly={!eligible}
          placeholder="schemaVersion、packageId、source、proposals" onChange={e => setRaw(e.target.value)} />
        <details className="novel-material-proposal-format">
          <summary>返回格式</summary>
          <p>{returnFormat}</p>
        </details>
        <p className="novel-rev-meta">仅导入外部未验证建议，不修改正式资料。</p>
        {!eligible && <p role="status" className="novel-rev-meta">当前快照不再具备导入条件，原 JSON 已保留。</p>}
        <div className="novel-form-actions">
          <button type="button" className="novel-btn" disabled={!eligible || blocked || !raw.trim()} onClick={importResult}>保存建议</button>
        </div>
      </div>}
      {pending && <div className="novel-form">
        <p role="status">上次操作结果待核对；未找到记录不代表未提交。</p>
        <div className="novel-form-actions">
          <button type="button" className="novel-btn-ghost" disabled={busy || loading || operationRunning}
            onClick={() => void read(null, true)}>核对记录</button>
          {!archived && <button type="button" className="novel-btn-ghost" disabled={busy || operationRunning}
            onClick={() => void execute(pending)}>重试原操作</button>}
        </div>
      </div>}
      {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
      {loading && <p role="status">正在读取建议记录…</p>}
      {historyError && <p role="alert">建议记录读取失败。{" "}
        <button type="button" className="novel-btn-ghost" onClick={() => void read(null, true)}>重试记录</button></p>}
      {!loading && !historyError && rows.length === 0 && <p className="novel-rev-meta">暂无资料分析建议。</p>}
      {!!rows.length && <>
      <p className="novel-rev-meta">已载入 {rows.reduce((count, item) => count + item.imported.candidates.length, 0)} 条建议</p>
      <ul className="novel-material-evidence-list novel-material-proposal-list" aria-label="资料建议历史" tabIndex={0}>
        {rows.map(({ imported, reviews }) => {
          const stale = imported.stale || imported.source.contentSha256 !== currentContentSha256;
          return <li key={imported.id}>
            <div className="novel-material-evidence-head">
              <span className="novel-rev-meta">正文 v{imported.source.revisionNo} · {formatLocalizedDateTime(imported.receivedAt)}</span>
              <span className="novel-rev-badge">{stale ? "历史建议" : "外部未验证"}</span>
            </div>
            {imported.candidates.map(({ id, proposal }) => {
              const recorded = reviews.find(r => r.candidateId === id);
              return <section key={id} className="novel-material-proposal-row">
                <div className="novel-material-evidence-head">
                  <strong>{proposal.title}</strong><span className="novel-rev-badge">{labels[proposal.kind]}</span>
                </div>
                <p>{proposal.explanation}</p>
                <p className="novel-rev-meta">原文：{proposal.quote}</p>
                <p className="novel-rev-meta">{proposal.target.mode === "unbound" ? "待关联资料" : "已关联目标（外部建议）"}</p>
                {recorded ? <div className="novel-material-proposal-decision">
                  <StatusBadge size="sm" tone={recorded.decision === "accepted_proposal" ? "success" : "neutral"}>{decisionLabels[recorded.decision]}</StatusBadge>
                  <span className="novel-rev-meta">{formatLocalizedDateTime(recorded.createdAt)}{recorded.reason && ` · ${recorded.reason}`}</span>
                </div>
                  : <div className="novel-form-actions">
                    <button type="button" className="novel-btn-ghost" disabled={archived || stale || blocked || loading || historyError}
                      onClick={() => review(imported, id, "accepted_proposal")}>接受建议</button>
                    <button type="button" className="novel-btn-ghost" disabled={archived || blocked || loading || historyError}
                      onClick={() => review(imported, id, "dismissed")}>忽略建议</button>
                  </div>}
              </section>;
            })}
          </li>;
        })}
      </ul></>}
      {cursor !== null && <button type="button" className="novel-btn-ghost" disabled={loading}
        onClick={() => void read(cursor, false)}>查看更多建议</button>}
    </article>
  );
}
