import {creativeInvoke} from "../ipc";
export const CREATIVE_RULE_CATEGORIES=["authority","forbidden","style","ai_execution"] as const;
export type CreativeRuleCategory=typeof CREATIVE_RULE_CATEGORIES[number];
export const CREATIVE_RULE_CATEGORY_LABELS:Record<CreativeRuleCategory,string>={authority:"权威与优先级",forbidden:"禁止事项",style:"文风与叙事",ai_execution:"AI 执行"};
export type CreativeRuleDraft={id:string;category:CreativeRuleCategory;title:string;body:string;enabled:boolean;sortOrder:number};
export type CreativeRuleSource="author"|"cli"|"agent";
export const CREATIVE_RULE_SOURCE_LABELS:Record<CreativeRuleSource,string>={author:"作者",cli:"CLI",agent:"Agent"};
export type CreativeRule=CreativeRuleDraft&{source:CreativeRuleSource};
export interface CreativeRulesSnapshot {projectId:string;schemaVersion:1;revision:number;versionToken:string;updatedAt:string|null;rules:CreativeRule[];effectiveMarkdown:string}
export function novelCreativeRulesGet(projectId:string){return creativeInvoke<CreativeRulesSnapshot>("novel_creative_rules_get",{projectId});}
export function novelCreativeRulesSave(input:{projectId:string;expectedRevision:number;expectedVersionToken:string;rules:CreativeRuleDraft[]}){return creativeInvoke<CreativeRulesSnapshot>("novel_creative_rules_save",{input});}
export function editableCreativeRules(rules:readonly CreativeRule[]):CreativeRuleDraft[]{return rules.map(({id,category,title,body,enabled,sortOrder})=>({id,category,title,body,enabled,sortOrder}));}
const MAX_RULE_ORDER=1_000_000;
export function appendCreativeRule(rules:readonly CreativeRuleDraft[],rule:CreativeRuleDraft):CreativeRuleDraft[]{
  const last=rules.at(-1)?.sortOrder??-1;
  if(last<MAX_RULE_ORDER)return [...rules,{...rule,sortOrder:last+1}];
  // Only shift a contiguous suffix if the last slot is full. Unrelated
  // sparse order values and CLI/Agent provenance stay intact.
  const next=[...rules];let free=MAX_RULE_ORDER;
  for(let i=next.length-1;i>=0&&next[i].sortOrder===free;i--,free--)next[i]={...next[i],sortOrder:free-1};
  return [...next,{...rule,sortOrder:MAX_RULE_ORDER}];
}
export function moveCreativeRule(rules:readonly CreativeRuleDraft[],from:number,to:number):CreativeRuleDraft[]{
  if(from<0||to<0||from>=rules.length||to>=rules.length||Math.abs(from-to)!==1)return [...rules];
  const next=[...rules];
  next[from]={...rules[to],sortOrder:rules[from].sortOrder};next[to]={...rules[from],sortOrder:rules[to].sortOrder};
  return next;
}
type CreativeRuleMerge = {rules:CreativeRuleDraft[];conflicts:[]} | {rules:null;conflicts:string[]};
function sameRule(a:CreativeRuleDraft|undefined,b:CreativeRuleDraft|undefined){
  return a===b||!!a&&!!b&&a.id===b.id&&a.category===b.category&&a.title===b.title&&a.body===b.body&&a.enabled===b.enabled&&a.sortOrder===b.sortOrder;
}
/** Conservative rule-level three-way rebase of an unsaved author draft.
 * A conflicting rule or order is never resolved by dropping either side. */
export function mergeCreativeRuleDrafts(base:readonly CreativeRuleDraft[],draft:readonly CreativeRuleDraft[],latest:readonly CreativeRuleDraft[]):CreativeRuleMerge{
  const before=new Map(base.map(r=>[r.id,r])),local=new Map(draft.map(r=>[r.id,r])),remote=new Map(latest.map(r=>[r.id,r]));
  const merged:CreativeRuleDraft[]=[],conflicts:string[]=[];
  for(const id of new Set([...before.keys(),...local.keys(),...remote.keys()])){
    const b=before.get(id),l=local.get(id),r=remote.get(id);
    if(sameRule(l,r)||sameRule(l,b)){if(r)merged.push(r);}
    else if(sameRule(r,b)){if(l)merged.push(l);}
    else conflicts.push(l?.title||r?.title||b?.title||id);
  }
  if(conflicts.length)return {rules:null,conflicts};
  merged.sort((a,b)=>a.sortOrder-b.sortOrder||a.id.localeCompare(b.id));
  if(new Set(merged.map(r=>r.sortOrder)).size!==merged.length)return {rules:null,conflicts:["规则顺序冲突"]};
  const validation=validateCreativeRuleDraft(merged);
  return validation?{rules:null,conflicts:[validation]}:{rules:merged,conflicts:[]};
}
export function validCreativeRulesSnapshot(value:CreativeRulesSnapshot|null|undefined,projectId:string):value is CreativeRulesSnapshot{
  return !!value&&value.projectId===projectId&&value.schemaVersion===1&&Number.isSafeInteger(value.revision)&&value.revision>=0&&typeof value.versionToken==="string"&&/^[a-f0-9]{64}$/.test(value.versionToken)&&typeof value.effectiveMarkdown==="string"&&Array.isArray(value.rules)&&value.rules.length<=80&&value.rules.every((rule,index)=>!!rule&&(["author","cli","agent"] as const).includes(rule.source)&&typeof rule.id==="string"&&CREATIVE_RULE_CATEGORIES.includes(rule.category)&&typeof rule.title==="string"&&typeof rule.body==="string"&&typeof rule.enabled==="boolean"&&Number.isSafeInteger(rule.sortOrder)&&rule.sortOrder>=0&&rule.sortOrder<=MAX_RULE_ORDER&&(!index||value.rules[index-1].sortOrder<rule.sortOrder))&&new Set(value.rules.map(rule=>rule.id)).size===value.rules.length;
}
export function validateCreativeRuleDraft(rules:readonly CreativeRuleDraft[]):string|null{
  if(rules.length>80)return "最多维护 80 条创作规范。";
  for(const [index,rule] of rules.entries()){
    if(!rule.title.trim()||!rule.body.trim())return `第 ${index+1} 条规则需要标题和内容。`;
    if(Array.from(rule.title).length>120||new TextEncoder().encode(rule.body).length>8192)return `第 ${index+1} 条规则超出标题 120 字或内容 8 KiB 限制。`;
  }
  if(new TextEncoder().encode(JSON.stringify(rules)).length>64*1024)return "全部创作规范超过 64 KiB。";
  return null;
}
