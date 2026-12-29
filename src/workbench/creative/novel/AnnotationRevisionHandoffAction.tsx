import { useEffect, useRef, useState } from "react";
import Select from "../../../components/ui/Select";
import StatusBadge from "../../../components/ui/StatusBadge";
import { InlineDisclosure } from "../../../components/ui/InlineDisclosure";
import { ClipboardCheck, LockKeyhole } from "lucide-react";
import { prepareAnnotationHistory, reconcileDispatched, listAnnotationHistory, requireNewAnnotationHandoff,
  retainHistoricalAnnotation, subscribeAnnotationHistory, historyMetadata } from "./annotationPendingHistory";
import { creativeInvoke } from "../ipc";
import { novelAnnotationKindVersion, type AnnotationRow } from "./annotationIpc";
import { isExplicitAnnotation } from "./annotationKind";
import type { AnnotationRevisionEvidence } from "./AnnotationRevisionEvidenceAction";
import { errorText } from "./shared";
import { normalizeError } from "../../../lib/errors";

type Agent = { rowId: string; agentId: string; displayName: string };
type Request = {
  operationId: string; projectId: string; chapterId: string; annotationId: string;
  expectedAnnotationRevision: number; editorChapterSha256: string;
  expectedPackageId: string; expectedChapterRevision: number; expectedChapterSha256: string;
  targetAgentRowId: string; targetAgentId: string;
};
type Receipt = {
  id: string; projectId: string; chapterId: string; annotationId: string;
  annotationRevision: number; packageId: string; chapterRevision: number; chapterSha256: string;
  targetAgentRowId: string; targetAgentId: string; handoffId: string; createdAt: string;
};
type Props = { projectId: string; chapterId: string; row: AnnotationRow; draft: string; disabled?: boolean; visible?: boolean; kindCapability?: boolean };
type ScopedProps = Props & { priorReceipt?: Receipt; recordReceipt: (receipt: Receipt) => void };
type Prepared = { evidence: AnnotationRevisionEvidence; editorHash: string; agents: Agent[] };

// Uncertain submissions retain only scope/hash/operation metadata, never quote or note.
// Preserve exact replay while this webview is alive, including component remounts.
const uncertain = new Map<string, Request>();
const frozenJournals=new WeakMap<Request,Awaited<ReturnType<typeof prepareAnnotationHistory>>>();
const definitive = new Set(["CONFLICT", "VALIDATION_ERROR", "NOT_FOUND", "PERMISSION_DENIED"]);
function exactReceipt(receipt: Receipt, request: Request) {
  return receipt.id === request.operationId && receipt.projectId === request.projectId &&
    receipt.chapterId === request.chapterId && receipt.annotationId === request.annotationId &&
    receipt.annotationRevision === request.expectedAnnotationRevision && receipt.packageId === request.expectedPackageId &&
    receipt.chapterRevision === request.expectedChapterRevision && receipt.chapterSha256 === request.expectedChapterSha256 &&
    receipt.targetAgentRowId === request.targetAgentRowId && receipt.targetAgentId === request.targetAgentId &&
    !!receipt.handoffId;
}
async function hash(value: string) {
  if (!globalThis.crypto?.subtle) throw new Error("当前环境无法校验正文指纹");
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function canCreate(props: Props) {
  return props.visible !== false && !props.disabled && !props.row.deleted && props.kindCapability === true &&
    !!props.row.fields.anchorHash && !!props.row.fields.chapterHash && isExplicitAnnotation(props.row.fields);
}

export function AnnotationRevisionHandoffAction(props: Props) {
  const scope = JSON.stringify([props.projectId, props.chapterId, props.row.id]);
  return <HandoffScope key={scope} {...props} />;
}
function HandoffScope(props: Props) {
  // Keep the last confirmed metadata within this exact annotation scope, even if
  // a different type or manuscript generation invalidates the prepared action.
  const [priorReceipt, recordReceipt] = useState<Receipt>();
  const eligible = canCreate(props);
  // A change in the selected annotation or source invalidates the authorization UI.
  const generation = useRef({ draft: props.draft, disabled: props.disabled, visible: props.visible, eligible, version: 0 });
  if (generation.current.draft !== props.draft || generation.current.disabled !== props.disabled || generation.current.visible !== props.visible || generation.current.eligible !== eligible) {
    generation.current = { draft: props.draft, disabled: props.disabled, visible: props.visible, eligible, version: generation.current.version + 1 };
  }
  const key = JSON.stringify([props.projectId, props.chapterId, props.row.id, props.row.rev, generation.current.version]);
  return <ScopedHandoffAction key={key} {...props} priorReceipt={priorReceipt} recordReceipt={recordReceipt} />;
}
function ScopedHandoffAction({ projectId, chapterId, row, draft, disabled, visible, kindCapability, priorReceipt, recordReceipt }: ScopedProps) {
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<Prepared>();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Receipt>();
  const [retry, setRetry] = useState<Request>();
  const eligible = canCreate({ projectId, chapterId, row, draft, disabled, visible, kindCapability });
  const [historicalPending, setHistoricalPending] = useState(() => Array.from(uncertain.values()).filter(request =>
    request.projectId === projectId && request.chapterId === chapterId && request.annotationId === row.id));
  const [durableHistory,setDurableHistory]=useState<Awaited<ReturnType<typeof listAnnotationHistory>>>();
  const [historyError,setHistoryError]=useState("");
  useEffect(()=>{
    if(!eligible)return;
    let active=true,sequence=0;
    const load=()=>{
      const mine=++sequence;
      void listAnnotationHistory({projectId,chapterId,annotationId:row.id}).then(value=>{
        if(active && mine===sequence){setDurableHistory(value);setHistoryError("");}
      },()=>{
        if(active && mine===sequence){setDurableHistory(undefined);setHistoryError("无法核实本机待核对记录，暂不能新建交接。");}
      });
    };
    const unsubscribe=subscribeAnnotationHistory(load);
    load();
    return ()=>{active=false;unsubscribe();};
  },[eligible,projectId,chapterId,row.id]);
  // An earlier in-flight result may arrive after a revision/visibility remount.
  // Retire only a genuinely matched receipt, not an unrelated newer operation.
  useEffect(() => {
    if (priorReceipt) setHistoricalPending(items => items.filter(request => !exactReceipt(priorReceipt, request)));
  }, [priorReceipt]);
  const pendingHistory = historicalPending.filter(request => !priorReceipt || !exactReceipt(priorReceipt, request));
  const retainedHistory = new Set(durableHistory?.items.filter(entry=>entry.action==="annotation_handoff" && entry.retained).map(entry=>entry.requestId)??[]);
  const unresolvedHistory = !durableHistory?.supportsRetain ||
    durableHistory.items.some(entry=>entry.action==="annotation_handoff" && !entry.retained);
  // The adjacent durable-history control can retain this same in-memory request.
  // Retire its action UI only after seeing the exact durable flag, not on click.
  useEffect(()=>{
    if(!retry || busy || !durableHistory?.supportsRetain)return;
    const ticket=frozenJournals.get(retry);
    if(!ticket || !durableHistory.items.some(entry=>entry.action==="annotation_handoff" &&
      entry.requestId===retry.operationId && entry.retained===true &&
      entry.generation===ticket.generation && entry.digest===ticket.entry.digest))return;
    setHistoricalPending(items=>items.some(item=>item.operationId===retry.operationId)?items:[...items,retry]);
    setPrepared(undefined);setRetry(undefined);setSelected("");setError("");
  },[retry,busy,durableHistory]);
  const canCheckHistory = visible !== false && !disabled && !row.deleted;
  async function retainHistory(request: Request) {
    if (running.current) return;
    running.current=true;setBusy(true);setError("");
    try{
      const ticket=frozenJournals.get(request);
      if(!ticket)throw new Error("缺少原交接本机记录，未解除阻塞。");
      await retainHistoricalAnnotation(request,ticket.generation,ticket.entry);
      if(!alive.current)return;
      setHistoricalPending(items => items.some(item => item.operationId === request.operationId) ? items : [...items, request]);
      if (retry?.operationId === request.operationId) {
        setPrepared(undefined); setRetry(undefined); setSelected("");
      }
    }catch(err){if(alive.current)setError(errorText(err));}
    finally{running.current=false;if(alive.current)setBusy(false);}
  }
  async function checkHistorical(request: Request) {
    if (!canCheckHistory || running.current || !pendingHistory.includes(request)) return;
    running.current = true; setBusy(true); setError("");
    try {
      // Checking history must never dispatch a handoff, even when the frozen
      // source remains eligible and no matching business receipt exists.
      const version = await novelAnnotationKindVersion();
      if (!alive.current) return;
      if (version !== 2) throw new Error("当前版本无法安全核对原交接，请保留原操作 ID。");
      const ticket=frozenJournals.get(request);
      const response = await creativeInvoke<Receipt | null>("novel_annotation_revision_request_receipt", {
        input:request,...(ticket?{journal:{generation:ticket.generation,digest:ticket.entry.digest}}:{}),
      });
      if (!response || !exactReceipt(response, request)) throw new Error("暂未查到匹配的原交接回执，结果仍待核对。");
      if(ticket)void reconcileDispatched(ticket);
      if (uncertain.get(request.expectedPackageId)?.operationId === request.operationId) uncertain.delete(request.expectedPackageId);
      recordReceipt(response);
      if (alive.current) {
        setHistoricalPending(items => items.filter(item => item.operationId !== request.operationId));
        if (retry?.operationId === request.operationId) { setReceipt(response); setRetry(undefined); }
      }
    } catch (err) {
      // Do not erase a frozen historical request solely because the current
      // evidence is no longer eligible. No new operation ID may be minted here.
      if (alive.current) setError(errorText(err));
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function prepare() {
    if (!eligible || unresolvedHistory || running.current) return;
    running.current = true; setBusy(true); setError(""); setReceipt(undefined);
    try {
      const editorHash = await hash(draft);
      if (!alive.current) return;
      if (await novelAnnotationKindVersion() !== 2) throw new Error("运行版本未核实批注修改能力，请刷新后重试。");
      if (!alive.current) return;
      const history=await requireNewAnnotationHandoff({projectId,chapterId,annotationId:row.id});
      if(!alive.current)return;
      const [evidence, agents] = await Promise.all([
        creativeInvoke<AnnotationRevisionEvidence>("novel_annotation_revision_evidence", {
          projectId, chapterId, annotationId: row.id, expectedAnnotationRevision: row.rev, editorChapterSha256: editorHash,
        }),
        creativeInvoke<Agent[]>("novel_annotation_revision_agents", { projectId }),
      ]);
      if (!alive.current) return;
      if (!evidence || evidence.projectId !== projectId || evidence.chapterId !== chapterId ||
        evidence.annotationId !== row.id || evidence.annotationRevision !== row.rev ||
        evidence.quote !== row.fields.excerpt || evidence.note !== row.fields.note ||
        evidence.providerStatus !== "external_agent_manual" || !Array.isArray(agents)) {
        throw new Error("批注修改交接证据或目标范围不一致");
      }
      if(history.items.some(entry=>entry.action==="annotation_handoff" &&
        historyMetadata(entry,{projectId,chapterId,annotationId:row.id})?.packageId===evidence.packageId))
        throw new Error("同一证据的交接已保留，仅可核对原回执。");
      const pending = uncertain.get(evidence.packageId);
      setPrepared({ evidence, editorHash, agents });
      setRetry(pending);
      setSelected(pending?.targetAgentRowId ?? "");
    } catch (err) {
      if (alive.current) setError(errorText(err));
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function submit() {
    if (!eligible || !prepared || running.current || receipt || (unresolvedHistory && !retry)) return;
    const target = prepared.agents.find((agent) => agent.rowId === selected);
    if (!target && !retry) return;
    running.current = true; setBusy(true); setError("");
    const e = prepared.evidence;
    try {
      if (await novelAnnotationKindVersion() !== 2) throw new Error("运行版本未核实批注修改能力，请刷新后重试。");
      if (!alive.current) return;
      const request: Request = retry ?? {
      operationId: crypto.randomUUID(), projectId, chapterId, annotationId: row.id,
      expectedAnnotationRevision: row.rev, editorChapterSha256: prepared.editorHash,
      expectedPackageId: e.packageId, expectedChapterRevision: e.chapterRevision, expectedChapterSha256: e.chapterSha256,
      targetAgentRowId: target!.rowId, targetAgentId: target!.agentId,
      };
      const prior=retry?frozenJournals.get(retry):undefined;
      if(retry && !prior)throw new Error("缺少原操作的本机记录，请先核对。");
      const journal=await prepareAnnotationHistory(request,prior?{generation:prior.generation,digest:prior.entry.digest}:undefined);
      frozenJournals.set(request,journal);
      if(!alive.current)return;
      uncertain.set(e.packageId, request); setRetry(request);
      const response = await creativeInvoke<Receipt>("novel_annotation_revision_request", { input: request, journal:{generation:journal.generation,digest:journal.entry.digest} });
      if (!response || !exactReceipt(response, request)) throw new Error("交接回执不匹配；结果未知，可重试原操作");
      uncertain.delete(e.packageId);
      void reconcileDispatched(journal);
      recordReceipt(response);
      if (alive.current) { setReceipt(response); setRetry(undefined); }
    } catch (err) {
      const normalized = normalizeError(err);
      // A definitive rejection of a fresh request differs from failure to
      // settle a previously unknown submission. Keep the latter available.
      if (!retry && !normalized.legacy && definitive.has(normalized.code)) uncertain.delete(e.packageId);
      if (alive.current) { setError(errorText(err)); setRetry(uncertain.get(e.packageId)); }
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return <>
    {!prepared && <button type="button" className="btn ghost sm" disabled={!eligible || unresolvedHistory || busy}
      onClick={() => void prepare()}>{busy ? "正在核对…" : "建立 Agent 修改交接"}</button>}
    {eligible && historyError && <p className="novel-meta" role="status">{historyError} 重新打开此批注后重试。</p>}
    {eligible && durableHistory && !durableHistory.supportsRetain && <p className="novel-meta">当前版本不支持保留后新建交接。</p>}
    {eligible && durableHistory?.items.some(entry=>entry.action==="annotation_handoff" && !entry.retained &&
      entry.requestId!==retry?.operationId && !pendingHistory.some(request=>request.operationId===entry.requestId)) &&
      <p className="novel-meta">仍有旧交接待核对，请在历史记录中核对或保留后继续。</p>}
    {visible !== false && priorReceipt && receipt?.id !== priorReceipt.id && <div className="novel-annotation-revision-status" role="status">
      <StatusBadge tone="info" size="sm" icon={<ClipboardCheck size={13} aria-hidden="true" />}>历史交接已记录</StatusBadge>
      <span className="novel-meta">交接 ID：<code>{priorReceipt.handoffId}</code></span>
    </div>}
    {visible !== false && pendingHistory.filter(request => retry?.operationId !== request.operationId).map(request => <div className="novel-annotation-revision-inline" key={request.operationId}>
      <p role="status" className="novel-meta">原交接结果待核对 · 操作 ID：<code>{request.operationId}</code>
        {retainedHistory.has(request.operationId) && " · 已保留待核对"}
      </p>
      <div className="novel-form-actions">
        <button type="button" className="btn ghost sm" disabled={!canCheckHistory || busy}
          title="只查询原请求回执，不重新发送"
          onClick={() => void checkHistorical(request)}>核对原交接回执</button>
        {eligible && !retainedHistory.has(request.operationId) && <button type="button" className="btn ghost sm" disabled={busy}
          onClick={() => void retainHistory(request)}>保留旧请求，继续新交接</button>}
      </div>
    </div>)}
    {prepared && <div className="novel-form novel-annotation-revision-inline">
      {receipt && <div className="novel-annotation-revision-status" role="status">
        <StatusBadge tone="info" size="sm" icon={<ClipboardCheck size={13} aria-hidden="true" />}>已记录交接</StatusBadge>
        <span className="novel-meta">未启动 Agent</span>
      </div>}
      <div className="novel-annotation-revision-policy">
        <LockKeyhole size={14} aria-hidden="true" />
        <div>
          <p>仅指定且获授权的 Agent 可读证据；不自动启动或改写正文。</p>
          <p>私有建议可直接返回此处；也可手动导入。</p>
        </div>
      </div>
      {prepared.agents.length === 0 && !retry && <p role="status">暂无符合权限要求的 Agent。可继续使用复制 AI 修改建议包。</p>}
      {!receipt && <div className="novel-form-actions">
        <Select value={selected} options={prepared.agents.map((agent) => ({
          value: agent.rowId, label: agent.displayName + " (" + agent.agentId + ")",
        }))} onChange={setSelected} ariaLabel="指定接收 Agent" placeholder="请选择 Agent" disabled={busy || !!retry} size="sm" />
        <button type="button" className="btn primary sm" disabled={!eligible || busy || (unresolvedHistory && !retry) || (!selected && !retry)}
          onClick={() => void submit()}>{retry ? "重试原修改交接" : "确认创建待处理交接"}</button>
        {retry ? <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void retainHistory(retry)}>保留待核对请求</button>
          : <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setPrepared(undefined)}>取消</button>}
      </div>}
      {retry && !busy && <p role="status" className="novel-meta">上次提交结果未确认 · 操作 ID：<code>{retry.operationId}</code>，仅允许重试该次交接或保留待核对。</p>}
      {receipt && <InlineDisclosure title="交接详情">
        <p>交接 ID：<code>{receipt.handoffId}</code></p>
        <p>接收方凭自身有效 CLI 凭据执行：</p>
        <p><code>taskdock agent handoff evidence {receipt.handoffId}</code></p>
        <p>建议 JSON 经非交互 stdin 提交，重试使用同一操作 UUID：</p>
        <p><code>taskdock agent handoff proposal-submit {receipt.handoffId} --operation-id &lt;uuid&gt; --stdin</code></p>
        <p>不得在通用报告或共享位置返回建议。</p>
      </InlineDisclosure>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </>;
}
