import { useEffect, useRef, useState } from "react";
import { Dialog } from "../../../../components/ui";
import { errorMessage, invokeCommand } from "../../../../lib/errors";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { ISSUE_KIND_LABEL } from "../../../../components/collab/IssueFields";
import { LIFECYCLE_NATIVE_STATUS_LABELS } from "./lifecycleStatus";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";
import { DraftNotice, issueDraftKey, useAutosave, useDraftSlot, type DraftSlot } from "./issueDraftStorage";
import { isBatchDraft, isFollowUpDraft, preparePoolWrite, type BatchDraft, type FollowUpDraft } from "./issuePoolDraft";
import "./issuePool.css";

const queues = { all: "全部未关闭", todo:"需求待办", fix:"Bug 待修复", backlog: "积压 · 待处理或已分诊", unassigned: "未分配", overdue: "已逾期", verify: "Bug 待验证", stale: "14 天未更新" };
const severities: Record<string,string> = { blocker: "阻断", major: "严重", minor: "一般", cosmetic: "轻微" };
const frequencies: Record<string,string> = { always: "必现", often: "经常", sometimes: "偶现", once: "仅一次" };
const initial = { kind: "all", queue: "all", severity: "", sort: "priority", query: "", page: 0 };
interface Row {
  id: string; title: string; planId: string; planTitle: string; revision: number; kind: keyof typeof ISSUE_KIND_LABEL;
  status: string; assignee: string; priority: string; updatedAt: string; overdue: boolean;
  tracking: { tags: string[]; deadline: string | null; frequency: string | null; severity: string | null };
}
interface Page { rows: Row[]; total: number; overdueCount: number; readOnly: boolean }
const fieldLabels = { assignee: "负责人", priority: "优先级", tags: "标签", deadline: "截止日", severity: "严重程度", frequency: "复现频率" };
type Field = keyof typeof fieldLabels;
function values(row: Row) {
  return { assignee: row.assignee.trim(), priority: row.priority, ...row.tracking };
}
function displayValue(row: Row, key: Field) {
  const value = values(row)[key];
  if (!value) return "未设置";
  if (Array.isArray(value)) return value.join("，") || "无标签";
  return (key === "severity" ? severities[value] : key === "frequency" ? frequencies[value] : null) ?? value;
}
function applyFields(draft: Row, source: Row, keys: Field[]) {
  const fields = values(draft);
  for (const key of keys) Object.assign(fields, { [key]: values(source)[key] });
  const { assignee, priority, ...tracking } = fields;
  return { ...draft, assignee, priority, tracking };
}
function restoreFields(row: Row, fields: FollowUpDraft["edits"]): Row {
  const { assignee, priority, tags, deadline, severity, frequency } = fields;
  return { ...row, assignee, priority, tracking: { tags, deadline, severity, frequency } };
}
function followUpKey(root: string, row: Row) {
  return issueDraftKey({ workspaceProjectId: root, planningProjectId: row.planId, kind: "issue", id: row.id }, "followUp");
}
interface Props {
  inspecting?: boolean;
  root: string; planScope?: string; planningProjectId?: string; readOnly: boolean;
  open: (ref: EntityRef, trigger?: HTMLElement) => void; reload: () => void;
}
function options(map: Record<string,string>) {
  return Object.entries(map).map(([id,label]) => <option key={id} value={id}>{label}</option>);
}
export function IssuePool(props: Props) {
  const scope = JSON.stringify([props.root, props.planScope, props.planningProjectId]);
  return <PoolSession key={scope} {...props} scope={scope} />;
}
function PoolSession({ root, planScope, planningProjectId, readOnly, open, reload, inspecting = false, scope }: Props & {scope:string}) {
  const searchField = useRef<HTMLInputElement>(null);
  const returnId = useRef<string | null>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const [shown,setShown] = useState(false);
  const [filter,setFilter] = useState(initial);
  const [search,setSearch] = useState("");
  const [editing,setEditing] = useState<Row | null>(null);
  const [refresh,setRefresh] = useState(0);
  const [message,setMessage] = useState("");
  const [attempted,setAttempted] = useState(false);
  const [checking,setChecking] = useState(false);
  const [checkError,setCheckError] = useState("");
  const [selected,setSelected] = useState<string[]>([]);
  const [batch,setBatch] = useState<Row[] | null>(null);
  const batchSlot = useDraftSlot("development.pool.batch.v1." + scope, isBatchDraft);
  const [restoringBatch,setRestoringBatch] = useState(false);
  const [batchBusy,setBatchBusy] = useState(false);
  const mutation = useLifecycleMutation();
  const ownerKey="development.pool.owner."+root;
  const [name,setName]=useState(()=>{try{return localStorage.getItem(ownerKey)??"";}catch{return "";}});
  const [owner,setOwner]=useState("");
  const request = { ...filter, planScope, planningProjectId, owner:owner||undefined };
  const result = useLifecycleResource(JSON.stringify([root,request,refresh]), () =>
    invokeCommand<Page>("development_issue_pool", { workspaceProjectId: root, filter: request }), shown && !inspecting);
  const data = result.data;
  // Invalidate the page only once the detail has actually opened. A fast response
  // before that transition would consume the return focus and display stale rows.
  useEffect(() => { if (inspecting) setRefresh(v => v + 1); }, [inspecting]);
  useEffect(() => {
    if (!restoringBatch || !batchSlot.saved || result.busy) return;
    setRestoringBatch(false);
    const { targets } = batchSlot.saved;
    const rows = targets.map(target => data?.rows.find(candidate => candidate.id === target.id
      && candidate.planId === target.planId && candidate.revision === target.revision));
    if (!readOnly && data && !data.readOnly && !result.error && rows.every((row): row is Row => !!row)) {
      setBatch(rows);
    } else {
      setSelected([]);
      setMessage("无法核对原批次的全部工作项或版本，未提交。请检查最新状态并重新选择。");
    }
  }, [restoringBatch, batchSlot.saved, result.busy, result.error, data, readOnly]);
  function resumeBatch() {
    const saved = batchSlot.saved;
    if (!saved || readOnly) return;
    const {kind, queue, severity, sort, query, page} = saved.filter;
    setFilter({kind, queue, severity, sort, query, page});
    setSearch(query);
    setOwner(saved.filterOwner);
    setSelected([]);
    setMessage("");
    setRefresh(v => v + 1);
    setRestoringBatch(true);
  }
  useEffect(() => {
    if (!shown || inspecting || result.busy || result.error || !data) return;
    const lastPage = Math.max(0, Math.ceil(data.total / 40) - 1);
    if (filter.page > lastPage) {
      setFilter(current => ({ ...current, page: lastPage }));
    } else if (returnId.current) {
      if (returnButton.current) returnButton.current.focus();
      else {
        setMessage("原工作项已不在当前页，已刷新筛选结果。");
        searchField.current?.focus();
      }
      returnId.current = null;
    }
  }, [shown, inspecting, result.busy, result.error, data, filter.page]);
  const locked = readOnly || data?.readOnly || result.busy || !!result.error || mutation.busy;
  function change(patch: Partial<typeof initial>) {
    setSelected([]);
    setMessage("");
    setFilter(current => ({ ...current, page: 0, ...patch }));
  }
  function mine(queue:string) {
    const value=name.trim();
    if(!value)return;
    try{localStorage.setItem(ownerKey,value);}catch{ /* 只在当前页面使用 */ }
    setSearch("");setOwner(value);
    change({...initial,queue,kind:queue==="todo"?"requirement":"bug"});
  }
  async function refreshEdit(row: Row) {
    setChecking(true);
    setCheckError("");
    try {
      // 原记录可能已移出负责人或状态筛选。按编号重新查找，保留项目与计划边界。
      const page = await invokeCommand<Page>("development_issue_pool", { workspaceProjectId: root,
        filter: { ...initial, planScope, planningProjectId, query: row.id } });
      const latest = page.rows.find(candidate => candidate.id === row.id && candidate.planId === row.planId && candidate.kind === row.kind);
      if (page.readOnly || !latest || latest.revision <= row.revision) {
        throw new Error("无法核实更新后的可写工作项，可能已关闭、归档或标记重复。请返回列表核对。");
      }
      setEditing(latest);
      setAttempted(false);
    } catch (cause) { setCheckError(errorMessage(cause)); }
    finally { setChecking(false); }
  }
  function save(row: Row, slot: DraftSlot<FollowUpDraft>, draft: FollowUpDraft) {
    if (locked || checking) return;
    setCheckError("");
    setAttempted(true);
    const payload = { planId: row.planId, issueId: row.id, expectedRevision: row.revision,
      assignee: row.assignee.trim(), priority: row.priority, tracking: row.tracking };
    void mutation.run(payload, async generated => {
      const { operationId, clear } = preparePoolWrite(slot, draft, generated);
      const saved = await invokeCommand<{issueId:string;revision:number;tracking:Row["tracking"]}>("development_issue_pool_save",
        {workspaceProjectId:root, change:{...payload, operationId}});
      const tracking = saved?.tracking;
      if (saved?.issueId !== row.id || saved.revision !== row.revision + 1 || !tracking ||
          tracking.deadline !== row.tracking.deadline || tracking.frequency !== row.tracking.frequency ||
          tracking.severity !== row.tracking.severity || JSON.stringify(tracking.tags) !== JSON.stringify(row.tracking.tags)) {
        throw new Error("工作项回执不一致，请保留输入重试或返回列表核对。");
      }
      clear();
    }, () => {
      setEditing(null);
      setMessage("已保存「" + row.title + "」，已按当前条件重新筛选。");
      setRefresh(v => v + 1);
      reload();
    });
  }
  function close() {
    if (mutation.busy || checking) return;
    if (batchBusy) return;
    if (batch) { setBatch(null);setSelected([]);setRefresh(v=>v+1);return; }
    setRestoringBatch(false);
    setSelected([]);
    if (editing) { setEditing(null); setRefresh(v => v + 1); }
    else setShown(false);
  }
  return <>
    <button className="btn small" type="button" onClick={() => { setShown(true); setMessage(""); setRefresh(v => v+1); }}>需求池与 Bug</button>
    {shown && !inspecting && <Dialog open size="lg" title={batch ? "批量调整" : editing ? "编辑跟进信息" : "需求池与 Bug"}
      onClose={close} dismissOnScrim={false}>
      {batch ? <BatchEdit root={root} rows={batch} locked={!!locked} setBusy={setBatchBusy}
        slot={batchSlot} filter={filter} filterOwner={owner}
        finish={saved=>{
          setBatch(null);setSelected([]);setRefresh(v=>v+1);
          if (saved) { setMessage("已批量更新 " + batch.length + " 项。"); reload(); }
        }} /> : editing ? <PoolEdit key={followUpKey(root, editing)} root={root} row={editing} save={save} back={close} locked={!!locked} busy={mutation.busy || checking}
        conflict={attempted && mutation.error?.code === "CONFLICT"} refresh={() => void refreshEdit(editing)}
        error={attempted && mutation.error ? checkError || errorMessage(mutation.error) : null} /> : <div className="lifecycle-form">
        <p className="lifecycle-meta">沿用工作项的计划范围，排除已关闭、归档和已标记重复的记录。截止日按本地日期计算。</p>
        {batchSlot.saved && <div className="lifecycle-actions">
          <span>{batchSlot.saved.operationId ? "上次提交结果待核对，请先检查当前分派和优先级。" : "有未完成的批量调整。"}</span>
          <button type="button" className="btn small" disabled={!!locked} onClick={resumeBatch}>恢复批量草稿（{batchSlot.saved.targets.length}）</button>
          <button type="button" className="btn small" onClick={() => batchSlot.write(null)}>移除批量草稿</button>
        </div>}
        {batchSlot.error && <DraftNotice slot={batchSlot} value={batchSlot.saved} busy={false} />}
        <div className="lifecycle-actions">
          <input className="input" aria-label="我的负责人名称" placeholder="填写我的负责人名称" maxLength={120} value={name} onChange={e=>setName(e.target.value)}/>
          {([["todo","我的待办"],["fix","待我修复"],["verify","待我验证"]] as const).map(([queue,label])=>
            <button type="button" className="btn small" key={queue} disabled={!name.trim()} onClick={()=>mine(queue)}>{label}</button>)}
        </div>
        {owner && <p>按负责人精确匹配 · {owner} <button type="button" className="btn small"
          onClick={()=>{setOwner("");change({});}}>取消负责人限制</button></p>}
        <div className="dwl-pool-filters">
          <label>类型<select value={filter.kind} onChange={e => change({kind:e.target.value,severity:"",queue:"all"})}>
            {options({all:"全部类型",requirement:"需求",bug:"Bug"})}</select></label>
          <label>跟进队列<select value={filter.queue} onChange={e => change({queue:e.target.value,...(["verify","fix"].includes(e.target.value)?{kind:"bug"}:e.target.value==="todo"?{kind:"requirement",severity:""}:{})})}>
            {options(queues)}</select></label>
          <label>严重程度<select value={filter.severity} onChange={e => change({severity:e.target.value,...(e.target.value?{kind:"bug",queue:filter.queue==="todo"?"all":filter.queue}:{})})}>
            {options({"":"不限",...severities})}</select></label>
          <label>排序<select value={filter.sort} onChange={e => change({sort:e.target.value})}>
            {options({priority:"优先级从高到低",oldest:"最久未更新",deadline:"截止日从早到晚",severity:"严重程度从高到低"})}</select></label>
        </div>
        <form className="lifecycle-actions" onSubmit={e => {e.preventDefault(); change({query:search.trim()}); setRefresh(v=>v+1);}}>
          <input ref={searchField} className="input" maxLength={200} aria-label="搜索需求池" placeholder="标题、描述、编号、负责人或标签" value={search} onChange={e=>setSearch(e.target.value)} />
          <button className="btn small" type="submit">搜索</button>
          <button className="btn small" type="button" onClick={()=>{setSearch("");setOwner("");change(initial);setRefresh(v=>v+1);}}>重置</button>
        </form>
        {message && <p role="status">{message}</p>}
        {result.busy && <p role="status">正在读取工作项…</p>}
        {result.error && <p role="alert">{errorMessage(result.error)} <button className="btn small" type="button" onClick={()=>setRefresh(v=>v+1)}>重试</button></p>}
        {data && !result.busy && !result.error && <>
          {data.total > 0 && <div className="lifecycle-actions">
            <span>共 {data.total} 项 · 第 {filter.page+1} 页</span>
            {data.overdueCount>0 && <strong className="dwl-pool-late" role="status">当前范围有 {data.overdueCount} 项逾期</strong>}
            {data.overdueCount>0 && filter.queue!=="overdue" && <button className="btn small" type="button"
              onClick={()=>change({queue:"overdue",sort:"deadline"})}>查看逾期</button>}
            <button className="btn small" type="button" disabled={!filter.page} onClick={()=>change({page:filter.page-1})}>上一页</button>
            <button className="btn small" type="button" disabled={(filter.page+1)*40>=data.total} onClick={()=>change({page:filter.page+1})}>下一页</button>
          </div>}
          {!locked && !!data.rows.length && <div className="lifecycle-actions">
            <label><input type="checkbox" checked={selected.length===data.rows.length}
              onChange={e=>setSelected(e.target.checked ? data.rows.map(row=>row.id) : [])}/> 全选本页</label>
            <button className="btn small" type="button" disabled={!selected.length}
              onClick={()=>setBatch(data.rows.filter(row=>selected.includes(row.id)))}>批量调整（{selected.length}）</button>
          </div>}
          {!data.rows.length && <p>没有匹配的未关闭工作项，可调整筛选条件或点击「重置」。</p>}
          <ol className="lifecycle-records">{data.rows.map(row => {
            const t=row.tracking;
            return <li key={row.id}>
              <div className="lifecycle-actions">
                {!locked && <input type="checkbox" aria-label={"选择 "+row.title} checked={selected.includes(row.id)}
                  onChange={e=>setSelected(e.target.checked ? [...selected,row.id] : selected.filter(id=>id!==row.id))}/>}
                <strong>{row.priority} · {ISSUE_KIND_LABEL[row.kind]}</strong>
                <button className="btn ghost small" type="button" ref={returnId.current === row.id ? returnButton : undefined}
                  onClick={e=>{setSelected([]);setMessage("");returnId.current=row.id;open({workspaceProjectId:root,planningProjectId:row.planId,kind:"issue",id:row.id},e.currentTarget);}}>{row.title}</button>
                {!locked && <button type="button" className="btn small" onClick={()=>{setSelected([]);setAttempted(false);setEditing(row);}}>编辑跟进</button>}
              </div>
              <p>{row.planTitle} · {LIFECYCLE_NATIVE_STATUS_LABELS[row.status] ?? row.status} · {row.assignee || "未分配"} · 更新于 {row.updatedAt.slice(0,10)}</p>
              <p>{row.overdue && <strong className="dwl-pool-late">已逾期 · </strong>}{[
                t.deadline && "截止 " + t.deadline, t.severity && severities[t.severity], t.frequency && frequencies[t.frequency], ...t.tags.map(tag=>"#"+tag)
              ].filter(Boolean).join(" · ")}</p>
            </li>;
          })}</ol>
        </>}
      </div>}
    </Dialog>}
  </>;
}

function BatchEdit({root,rows,locked,finish,setBusy,slot,filter,filterOwner}:{
  root:string;rows:Row[];locked:boolean;finish:(saved:boolean)=>void;setBusy:(busy:boolean)=>void;
  slot:DraftSlot<BatchDraft>;filter:typeof initial;filterOwner:string;
}) {
  const targets=rows.map(({id,planId,revision})=>({id,planId,revision}));
  const [previous] = useState(slot.saved);
  const [differentSelection, setDifferentSelection] = useState(!!previous && JSON.stringify(previous.targets)!==JSON.stringify(targets));
  const [owner,setOwner]=useState(previous?.owner ?? "");
  const [priority,setPriority]=useState(previous?.priority ?? "");
  const mutation=useLifecycleMutation();
  const snapshot: BatchDraft = {targets,owner,priority,filter,filterOwner};
  useAutosave(slot, !differentSelection && (owner || priority) ? snapshot : null);
  const conflict = mutation.error?.code === "CONFLICT";
  const disabled=locked || mutation.busy || conflict || differentSelection || !rows.length || (!owner.trim() && !priority);
  function save() {
    if (disabled) return;
    const payload={ targets,
      assignee:owner.trim()||undefined,priority:priority||undefined };
    setBusy(true);
    void mutation.run(payload,async generated=>{
      const { operationId, clear } = preparePoolWrite(slot, snapshot, generated);
      const ids=await invokeCommand<string[]>("development_pool_batch",{workspaceProjectId:root,request:{...payload,operationId}});
      if (!Array.isArray(ids) || ids.length!==rows.length || rows.some((row,i)=>ids[i]!==row.id)) throw new Error("回执与选择不一致，请返回列表核对。");
      clear();
    },()=>finish(true)).finally(()=>setBusy(false));
  }
  return <div className="lifecycle-form">
    <p>已选择 {rows.length} 项。留空的字段保持原值，任一项已变化则整批取消。</p>
    {differentSelection ? <div className="lifecycle-actions">
      <span>本次选择或版本与上次草稿不同，请核对下方名单。继续将替换上次草稿。</span>
      <button type="button" className="btn small" onClick={()=>setDifferentSelection(false)}>对本次选择沿用输入</button>
      <button type="button" className="btn small" onClick={()=>{ setOwner("");setPriority("");setDifferentSelection(false);slot.write(null); }}>清空旧批量草稿</button>
    </div> : <DraftNotice slot={slot} busy={mutation.busy} value={snapshot} />}
    <label>统一负责人<input className="input" maxLength={120} disabled={mutation.busy || differentSelection} value={owner} onChange={e=>setOwner(e.target.value)}/></label>
    <label>统一优先级<select disabled={mutation.busy || differentSelection} value={priority} onChange={e=>setPriority(e.target.value)}>
      {options({"":"保持原值",P0:"P0",P1:"P1",P2:"P2",P3:"P3"})}</select></label>
    <ol className="lifecycle-records">{rows.map(row=><li key={row.id}>{row.title} · {row.planTitle} · {row.id} · {row.assignee||"未分配"} · {row.priority}</li>)}</ol>
    {mutation.error && <p role="alert">{errorMessage(mutation.error)}</p>}
    <div className="lifecycle-actions">
      <button type="button" className="btn primary" disabled={disabled} onClick={save}>确认批量调整</button>
      <button type="button" className="btn small" disabled={mutation.busy} onClick={()=>finish(false)}>{conflict ? "刷新并重新选择" : "返回列表"}</button>
    </div>
  </div>;
}

function PoolEdit({ root, row, save, back, locked, busy, error, conflict, refresh }: {
  conflict: boolean; refresh: () => void;
  root:string; row: Row; save: (row:Row, slot:DraftSlot<FollowUpDraft>, draft:FollowUpDraft)=>void;
  back:()=>void; locked:boolean; busy:boolean; error:string|null;
}) {
  const slot = useDraftSlot(followUpKey(root, row), isFollowUpDraft);
  const saved = slot.initial;
  const [draft,setDraft]=useState(()=>saved ? restoreFields(row,saved.edits) : row);
  const [tags,setTags]=useState(saved?.tags ?? row.tracking.tags.join("，"));
  const [base, setBase] = useState(()=>saved ? restoreFields({...row,revision:saved.revision},saved.base) : row);
  const [conflicts, setConflicts] = useState<Field[]>(saved?.conflicts ?? []);
  const t=draft.tracking;
  const update=(patch:Partial<Row["tracking"]>)=>setDraft({...draft,tracking:{...t,...patch}});
  const parsed=[...new Set(tags.split(/[,，]/).map(v=>v.trim()).filter(Boolean))];
  const invalid=parsed.length>10 || parsed.some(v=>Array.from(v).length>30);
  if (base !== row) {
    const mine = { ...draft, tracking: { ...t, tags: parsed } };
    const changed = (a: Row, b: Row, key: Field) => JSON.stringify(values(a)[key]) !== JSON.stringify(values(b)[key]);
    const local = (Object.keys(fieldLabels) as Field[]).filter(key => changed(mine, base, key));
    setConflicts(local.filter(key => (conflicts.includes(key) || changed(row, base, key)) && changed(row, mine, key)));
    setDraft(applyFields(row, mine, local));
    if (!local.includes("tags")) setTags(row.tracking.tags.join("，"));
    setBase(row);
  }
  const snapshot: FollowUpDraft = { revision: row.revision, base: values(row),
    edits: {...values(draft),assignee:draft.assignee,tags:parsed}, tags, conflicts };
  const hasChanges = JSON.stringify(snapshot.base) !== JSON.stringify(snapshot.edits) || tags !== row.tracking.tags.join("，");
  useAutosave(slot,hasChanges ? snapshot : null);
  function resolve(key: Field, takeLatest: boolean) {
    if (takeLatest) {
      setDraft(applyFields(draft, row, [key]));
      if (key === "tags") setTags(row.tracking.tags.join("，"));
    }
    setConflicts(previous => previous.filter(field => field !== key));
  }
  return <div className="lifecycle-form">
    <strong>{row.planTitle} · {row.title}</strong>
    <DraftNotice slot={slot} value={snapshot} busy={busy} />
    {slot.restored && saved && saved.revision !== row.revision && <p role="status">
      {hasChanges ? "工作项版本已变化，已合并未冲突的字段，请再次核对。" : "当前跟进信息与草稿一致，无需重复保存。"}
    </p>}
    <fieldset className="dwl-pool-filters" disabled={busy}>
      <label>负责人<input value={draft.assignee} maxLength={120} onChange={e=>setDraft({...draft,assignee:e.target.value})}/></label>
      <label>优先级<select value={draft.priority} onChange={e=>setDraft({...draft,priority:e.target.value})}>{options({P0:"P0",P1:"P1",P2:"P2",P3:"P3"})}</select></label>
      <label>标签<input placeholder="用逗号分隔" value={tags} onChange={e=>setTags(e.target.value)}/></label>
      <label>{row.kind==="bug"?"修复期限":"需求截止日"}<input type="date" value={t.deadline??""} onChange={e=>update({deadline:e.target.value||null})}/></label>
      {row.kind==="bug" && <>
        <label>严重程度<select value={t.severity??""} onChange={e=>update({severity:e.target.value||null})}>{options({"":"未评估",...severities})}</select></label>
        <label>复现频率<select value={t.frequency??""} onChange={e=>update({frequency:e.target.value||null})}>{options({"":"未评估",...frequencies})}</select></label>
      </>}
    </fieldset>
    {invalid && <p role="alert">最多 10 个标签，每个最多 30 个字符。</p>}
    {error && <p role="alert">{error} 当前输入已保留，返回列表会刷新数据。</p>}
    {conflict && <button type="button" className="btn small" disabled={busy} onClick={refresh}>读取最新跟进信息并保留输入</button>}
    {conflicts.map(key => <div key={key} className="lifecycle-actions">
      <span>{fieldLabels[key]}已被修改，最新值为「{displayValue(row, key)}」</span>
      <button type="button" className="btn small" onClick={() => resolve(key, false)}>保留我的{fieldLabels[key]}</button>
      <button type="button" className="btn small" onClick={() => resolve(key, true)}>采用最新{fieldLabels[key]}</button>
    </div>)}
    <div className="lifecycle-actions">
      <button className="btn primary" type="button" disabled={locked||busy||invalid||conflict||!!conflicts.length||!hasChanges}
        onClick={()=>save({...draft,tracking:{...t,tags:parsed}},slot,snapshot)}>保存跟进</button>
      <button className="btn" type="button" disabled={busy} onClick={back}>返回列表</button>
    </div>
  </div>;
}
