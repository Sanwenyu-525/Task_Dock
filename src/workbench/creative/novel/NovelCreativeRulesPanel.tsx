import {useEffect,useRef,useState} from "react";
import {ArrowDown,ArrowUp,ChevronRight,Copy,Plus,ScrollText} from "lucide-react";
import {Select} from "../../../components/ui";
import {Switch} from "../../../components/ui/Toggle";
import {InlineDisclosure} from "../../../components/ui/InlineDisclosure";
import {normalizeError} from "../../../lib/errors";
import StatusBadge from "../../../components/ui/StatusBadge";
import {copyText} from "../../../lib/clipboard";
import {useModuleGuard} from "../../../lib/moduleGuard";
import {useProjectOperationRefresh} from "../../../hooks/useProjectOperationRefresh";
import {useAgentOperationsStore} from "../../../store/useAgentOperationsStore";
import type {CreativeModuleProps} from "../types";
import {errorText} from "./shared";
import {CREATIVE_RULE_CATEGORIES,CREATIVE_RULE_CATEGORY_LABELS,CREATIVE_RULE_SOURCE_LABELS,appendCreativeRule,editableCreativeRules,novelCreativeRulesGet,novelCreativeRulesSave,moveCreativeRule,mergeCreativeRuleDrafts,validCreativeRulesSnapshot,validateCreativeRuleDraft,type CreativeRuleCategory,type CreativeRuleDraft,type CreativeRulesSnapshot} from "./creativeRulesIpc";

type Props={projectId:string;archived:boolean;blocked:boolean;onNotice:CreativeModuleProps["onNotice"];onEditingChange:(editing:boolean)=>void};
function EditGuard({projectId,dirty,discard}:{projectId:string;dirty:boolean;discard:()=>void}){
  useModuleGuard({id:`novel-creative-rules:${projectId}`,label:"创作规范编辑",dirty,discard});return null;
}
const RULE_OPERATION_KINDS=["novel.creative_rules"] as const;
const sameRules=(a:readonly CreativeRuleDraft[],b:readonly CreativeRuleDraft[])=>JSON.stringify(a)===JSON.stringify(b);
/** Project-authoritative rules live in story planning, not as an arbitrary file editor. */
export function NovelCreativeRulesPanel(props:Props){return <ScopedRules key={props.projectId} {...props}/>;}
function ScopedRules({projectId,archived,blocked,onNotice,onEditingChange}:Props){
  const [open,setOpen]=useState(false),[snapshot,setSnapshot]=useState<CreativeRulesSnapshot|null>(null),[draft,setDraft]=useState<CreativeRuleDraft[]|null>(null);
  const [selected,setSelected]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [readFailed,setReadFailed]=useState(false);
  const [externalChanged,setExternalChanged]=useState(false);
  const externalChange=useRef(false);
  function markExternalChange(value:boolean){externalChange.current=value;setExternalChanged(value);}
  const [rebase,setRebase]=useState<{latest:CreativeRulesSnapshot;rules:CreativeRuleDraft[]|null;conflicts:string[]} | null>(null);
  const pending=useRef(false),alive=useRef(false),uncertain=useRef(false);
  const observedOperations=useRef(new Set<string>());
  const committedOperations=()=>new Set(useAgentOperationsStore.getState().recent.filter(row=>row.projectId===projectId&&row.status==="committed"&&row.resourceKind==="novel.creative_rules").map(row=>row.id));
  const changedSince=(before:Set<string>)=>[...committedOperations()].some(id=>!before.has(id));
  const current=useRef({archived,blocked});current.current={archived,blocked};
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const editing=draft!==null;
  useEffect(()=>{onEditingChange(editing);return()=>onEditingChange(false);},[editing,onEditingChange]);
  const selectedRule=draft?.find(rule=>rule.id===selected),dirty=!!draft&&!!snapshot&&!sameRules(draft,editableCreativeRules(snapshot.rules));
  function discard(){if(pending.current)return;const reread=uncertain.current||externalChange.current;uncertain.current=false;markExternalChange(false);setRebase(null);setDraft(null);setSelected("");setError("");if(reread)void read();}
  async function read(check=false,exportMarkdown=false){
    if(pending.current)return;pending.current=true;setBusy(true);setError("");
    if(check)setRebase(null);
    const before=committedOperations();
    try{
      const value=await novelCreativeRulesGet(projectId);if(!alive.current)return;
      if(!validCreativeRulesSnapshot(value,projectId))throw Error("返回的创作规范与当前项目不一致。");
      if(changedSince(before))throw Error("创作规范刚发生更新，请重新核对。");
      observedOperations.current=before;setReadFailed(false);
      if(check&&draft&&snapshot){
        const savedRules=editableCreativeRules(snapshot.rules),latestRules=editableCreativeRules(value.rules);
        if(!uncertain.current&&sameRules(draft,savedRules)){
          // Clean editor: adopt the latest saved list without closing the
          // editor or changing a still-existing selected rule.
          setSnapshot(value);setDraft(latestRules);setSelected(latestRules.some(rule=>rule.id===selected)?selected:latestRules[0]?.id??"");
          markExternalChange(false);setError("");
        } else if(sameRules(latestRules,draft)) {
          setSnapshot(value);discardConfirmed();onNotice("ok","当前规范与草稿一致，已核对。");
        } else if(value.revision===snapshot.revision&&value.versionToken===snapshot.versionToken&&
          sameRules(latestRules,savedRules)) {
          // No claim that the first request did not commit. Exact version
          // guards prevent a second stale write; only the author may retry.
          setSnapshot(value);const hadUncertain=uncertain.current;uncertain.current=false;markExternalChange(false);
          setError(hadUncertain?"原版本未变化，草稿已保留，可再次保存。":"");
        } else {
          const merged=mergeCreativeRuleDrafts(savedRules,draft,latestRules);
          markExternalChange(true);setRebase({latest:value,...merged});
          setError(merged.rules
            ? `当前规范 v${value.revision} 已变化；发现互不重叠的修改，可先合并到未保存草稿。`
            : `当前规范 v${value.revision} 已变化；存在冲突，原草稿已保留，不会覆盖其他修改。`);
        }
      } else {setSnapshot(value);markExternalChange(false);}
      if(exportMarkdown){
        if(!value.effectiveMarkdown){onNotice("info","当前没有启用的创作规范。");return;}
        const ok=await copyText(value.effectiveMarkdown).catch(()=>false);
        if(alive.current)onNotice(ok?"ok":"error",ok?"已复制创作规范 Markdown。":"复制失败，请重试。");
      }
    }catch(cause){if(alive.current){setReadFailed(true);setError(errorText(cause));}}finally{pending.current=false;if(alive.current)setBusy(false);}
  }
  // A committed same-project rule operation is a signal to re-check, not a
  // saved snapshot or proof that a pending author request did/didn't commit.
  // Clean editors can refresh in place. Dirty editors keep their exact base.
  function onRulesChanged(){
    if(!changedSince(observedOperations.current))return;
    if(!editing){void read();return;}
    markExternalChange(true);setRebase(null);
    if(rebase)setError("");
    if(!dirty&&!uncertain.current)void read(true);
  }
  useProjectOperationRefresh(projectId,RULE_OPERATION_KINDS,onRulesChanged,!open||busy);
  function discardConfirmed(){uncertain.current=false;markExternalChange(false);setRebase(null);setDraft(null);setSelected("");setError("");}
  function rebaseDraft(){
    if(!rebase?.rules||!(uncertain.current||externalChange.current)||pending.current||current.current.archived||current.current.blocked)return;
    if(changedSince(observedOperations.current)){void read(true);return;}
    const {latest,rules}=rebase;
    setSnapshot(latest);setDraft(rules);setSelected(rules.some(rule=>rule.id===selected)?selected:rules[0]?.id??"");
    setRebase(null);uncertain.current=false;markExternalChange(false);setError("");
    onNotice("info","已合并到未保存草稿；请核对后保存。");
  }
  function toggle(){if(editing||busy)return;setOpen(value=>!value);if(!open)void read();}
  function begin(){
    if(!snapshot||readFailed||archived||blocked||pending.current)return;
    if(changedSince(observedOperations.current)){void read();return;}
    const next=editableCreativeRules(snapshot.rules);setDraft(next);setSelected(next[0]?.id??"");setError("");
  }
  function change(rule:Partial<CreativeRuleDraft>){if(current.current.archived||current.current.blocked||pending.current||uncertain.current||externalChange.current)return;setDraft(old=>old?.map(item=>item.id===selected?{...item,...rule}:item)??null);}
  function add(){if(!draft||draft.length>=80||archived||blocked||pending.current||uncertain.current||externalChange.current)return;const id=crypto.randomUUID();setDraft(appendCreativeRule(draft,{id,category:"authority",title:"",body:"",enabled:true,sortOrder:0}));setSelected(id);}
  function remove(){if(!draft||!selectedRule||archived||blocked||pending.current||uncertain.current||externalChange.current)return;const next=draft.filter(rule=>rule.id!==selected);setDraft(next);setSelected(next[0]?.id??"");}
  function move(delta:number){if(!draft||archived||blocked||pending.current||uncertain.current||externalChange.current)return;const index=draft.findIndex(rule=>rule.id===selected),to=index+delta;if(index<0||to<0||to>=draft.length)return;setDraft(moveCreativeRule(draft,index,to));}
  async function save(){if(!draft||!snapshot||current.current.archived||current.current.blocked||pending.current||uncertain.current||externalChange.current||!dirty)return;
    // A commit may arrive before the shared event debounce fires.
    if(changedSince(observedOperations.current)){markExternalChange(true);void read(true);return;}
    const validation=validateCreativeRuleDraft(draft);if(validation){setError(validation);return;}
    const requested=draft;pending.current=true;setBusy(true);setError("");
    try{const value=await novelCreativeRulesSave({projectId,expectedRevision:snapshot.revision,expectedVersionToken:snapshot.versionToken,rules:requested});
      if(!alive.current)return;if(!validCreativeRulesSnapshot(value,projectId)||!sameRules(editableCreativeRules(value.rules),requested)
        ||value.revision!==snapshot.revision+1||value.versionToken===snapshot.versionToken
        ||value.rules.some((rule,index)=>{
          const previous=snapshot.rules.find(old=>old.id===rule.id);
          const expectedSource=previous&&sameRules(editableCreativeRules([previous]),[requested[index]])?previous.source:"author";
          return rule.source!==expectedSource;
        }))throw Error("保存回执未能核验，请核对当前版本。");
      setSnapshot(value);discardConfirmed();onNotice("ok","创作规范已保存。");
    }catch(cause){if(alive.current){const failure=normalizeError(cause);uncertain.current=failure.legacy||failure.code!=="VALIDATION_ERROR";setError(errorText(cause)+(uncertain.current?"；已保留草稿，请先核对保存结果。":"；已保留草稿，请修正后保存。"));}}
    finally{pending.current=false;if(alive.current)setBusy(false);}
  }
  function copy(){if(!snapshot?.effectiveMarkdown||readFailed||dirty||editing||pending.current)return;void read(false,true);}
  async function copyDraft(){
    if(!draft||!snapshot||pending.current)return;
    pending.current=true;setBusy(true);
    try{
      const ok=await copyText(JSON.stringify({projectId,expectedRevision:snapshot.revision,expectedVersionToken:snapshot.versionToken,rules:draft},null,2)).catch(()=>false);
      if(alive.current)onNotice(ok?"ok":"error",ok?"已复制未保存的规范草稿。":"复制失败，请重试。");
    }finally{pending.current=false;if(alive.current)setBusy(false);}
  }
  const needsRecheck=uncertain.current||externalChanged;
  const locked=archived||blocked||busy||needsRecheck;
  return <section className="novel-spb-card" aria-label="创作规范">
    <button type="button" className="btn ghost" aria-expanded={open} disabled={editing||busy} onClick={toggle}><ChevronRight size={14} className={`collapsible-chevron${open?" is-open":""}`} aria-hidden="true"/><ScrollText size={15} aria-hidden="true"/>创作规范{snapshot&&<span className="novel-meta">{snapshot.rules.filter(rule=>rule.enabled).length}/{snapshot.rules.length} 启用</span>}</button>
    {open&&<div className="novel-spb-card-body">
      {!snapshot&&busy&&<p role="status" className="novel-meta">正在读取…</p>}
      {error&&<p role="alert" className="novel-inline-error">{snapshot&&readFailed&&!editing?"刷新失败，仍显示上次规范。":""}{error}</p>}
      {!snapshot&&!busy&&<button className="btn ghost sm" type="button" onClick={()=>void read()}>重试读取</button>}
      {snapshot&&<>
        {!editing&&<>
          <div className="novel-form-actions"><span className="novel-meta">版本 {snapshot.revision} · 供写作和 AI 核对</span><button className="btn sm" type="button" disabled={archived||blocked||busy||readFailed} onClick={begin}>编辑规范</button><button className="btn ghost sm" type="button" disabled={!snapshot.effectiveMarkdown||busy||readFailed} onClick={copy}><Copy size={14} aria-hidden="true"/>复制 Markdown</button><button className="btn ghost sm" type="button" disabled={busy} onClick={()=>void read()}>刷新</button></div>
          {snapshot.rules.length===0?<p className="novel-meta">尚未设置创作规范。</p>:<ul className="novel-manuscript-issues-list">{snapshot.rules.map((rule,index)=><li key={rule.id}><InlineDisclosure title={<>{index+1}. {rule.title} <span className="novel-meta">{CREATIVE_RULE_CATEGORY_LABELS[rule.category]} · 来源：{CREATIVE_RULE_SOURCE_LABELS[rule.source]}</span> <StatusBadge tone={rule.enabled?"success":"neutral"} size="sm">{rule.enabled?"启用":"停用"}</StatusBadge></>}><p className="novel-meta" style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{rule.body}</p></InlineDisclosure></li>)}</ul>}
        </>}
        {draft&&<>
          <EditGuard projectId={projectId} dirty={dirty||busy||needsRecheck} discard={discard}/>
          {externalChanged&&!rebase&&<p role="status" className="novel-meta">创作规范已有外部更新，草稿已保留，请核对最新版本。</p>}
          <div className="novel-form-actions"><button type="button" className="btn sm" disabled={locked||draft.length>=80} onClick={add}><Plus size={14} aria-hidden="true"/>新增规则</button><span className="novel-meta">{draft.length}/80</span></div>
          {draft.length>0&&<div className="novel-field"><span className="novel-field-label">规则顺序</span><Select ariaLabel="选择规则" value={selected} options={draft.map((rule,index)=>({value:rule.id,label:`${index+1}. ${rule.title||"未命名"} · ${CREATIVE_RULE_CATEGORY_LABELS[rule.category]}`}))} onChange={setSelected} disabled={busy}/></div>}
          {selectedRule&&<div className="novel-form">
            <p className="novel-meta">{snapshot.rules.some(rule=>rule.id===selectedRule.id)?`已保存来源：${CREATIVE_RULE_SOURCE_LABELS[snapshot.rules.find(rule=>rule.id===selectedRule.id)!.source]}`:"尚未保存"}</p>
            <label className="novel-field"><span className="novel-field-label">标题</span><input className="novel-input" value={selectedRule.title} readOnly={locked} onChange={e=>change({title:e.target.value})}/></label>
            <div className="novel-field"><span className="novel-field-label">类别</span><Select ariaLabel="规则类别" value={selectedRule.category} disabled={locked} options={CREATIVE_RULE_CATEGORIES.map(value=>({value,label:CREATIVE_RULE_CATEGORY_LABELS[value]}))} onChange={value=>change({category:value as CreativeRuleCategory})}/></div>
            <label className="novel-field"><span className="novel-field-label">规范内容</span><textarea className="novel-textarea" rows={5} value={selectedRule.body} readOnly={locked} onChange={e=>change({body:e.target.value})}/></label>
            <div className="novel-form-actions"><Switch checked={selectedRule.enabled} disabled={locked} label="启用" onChange={enabled=>change({enabled})}/><button type="button" className="btn ghost sm" aria-label="规则上移" disabled={locked||draft[0]?.id===selected} onClick={()=>move(-1)}><ArrowUp size={14} aria-hidden="true"/></button><button type="button" className="btn ghost sm" aria-label="规则下移" disabled={locked||draft.at(-1)?.id===selected} onClick={()=>move(1)}><ArrowDown size={14} aria-hidden="true"/></button><button type="button" className="btn danger-ghost sm" disabled={locked} onClick={remove}>移除</button></div>
          </div>}
          {rebase?.conflicts.length ? <p role="status" className="novel-meta">冲突：{rebase.conflicts.slice(0,3).join("、")}{rebase.conflicts.length>3?` 等 ${rebase.conflicts.length} 项`:""}</p> : null}
          <div className="novel-form-actions">{rebase?.rules&&<button type="button" className="btn sm" disabled={busy||archived||blocked} onClick={rebaseDraft}>合并不冲突的草稿</button>}<button type="button" className="btn primary" disabled={locked||!dirty} onClick={()=>void save()}>保存规范</button>{needsRecheck&&<><button type="button" className="btn sm" disabled={busy} onClick={()=>void read(true)}>{uncertain.current?"核对保存结果":"核对最新版本"}</button><button type="button" className="btn ghost sm" disabled={busy} onClick={()=>void copyDraft()}>复制未保存草稿</button></>}<button type="button" className="btn ghost" disabled={busy} onClick={discard}>取消</button></div>
        </>}
      </>}
    </div>}
  </section>;
}
