// Local read-only history archive; legacy slots are never assigned a source.
import type {SQLiteDatabase} from "expo-sqlite";
import {CryptoDigestAlgorithm,digestStringAsync} from "expo-crypto";
import {AppError} from "../lib/errors";
import {isNovelLocalObject} from "./novelLocalStore";
import {connectionSignal} from "./syncConnection";
import {SCOPED_NOVEL_DRAFT_PREFIX,type ScopedNovelDraftSource} from "./novelScopedDrafts";
import {SCOPED_NOVEL_HISTORY_PREFIX,scopedNovelHistoryKey} from "./novelScopedDraftHistory";
import {assertDraftRecoveryLease,parseScopedDraftRecoveryKey,readDraftRecoverySnapshot} from "./novelScopedDraftRecovery";

const LEGACY_HISTORY_KEY="novel.draftHistory.v1";
const MAX_SLOT_CHARS=64*1024*1024, MAX_RECORD_CHARS=2*1024*1024, MAX_MEMBERS=20000;
const MAX_CATALOG_RECORDS=20000, MAX_CATALOG_CHARS=64*1024*1024;
export type HistoryRecoverySource=ScopedNovelDraftSource|{readonly kind:"legacy-unknown"};
interface Identity {
  readonly source:HistoryRecoverySource; readonly projectId:string; readonly chapterId:string;
}
export interface HistoryRecoveryEntry extends Identity {
  readonly versionId:string; readonly title:string; readonly savedAt:number|null;
  /** Raw backup identifies only a precise local slot, not a validated version
   * suitable for manuscript restore. Unknown duplicated extensions remain opaque. */
  readonly integrity:"exact"|"raw-backup";
  readonly versionToken:string;
}
export interface HistoryRecoverySelection extends Identity {
  readonly versionId:string; readonly versionToken:string; readonly sourceSignal:AbortSignal;
}
export interface HistoryRecoveryCatalog {
  readonly entries:readonly HistoryRecoveryEntry[];
  /** Unreadable/ambiguous scopes or rows; not necessarily a count of versions. */
  readonly unreadableCount:number;
  /** Explicitly signals bounded scans, never a claim of a complete archive. */
  readonly limited:boolean;
  readonly sourceSignal:AbortSignal;
}
type Unavailable={status:"missing"|"changed"|"unreadable"};
type RecordEntry=Omit<HistoryRecoveryEntry,"versionToken">&{rawJson:string};
type Ready=HistoryRecoveryEntry&{status:"ready";rawJson:string};

class ScanLimit extends Error {}
const white=(ch:string|undefined)=>ch===" "||ch==="\n"||ch==="\r"||ch==="\t";
function skipSpace(raw:string,i:number):number {while(white(raw[i])) i++;return i;}
function stringEnd(raw:string,start:number):number {
  if(raw[start]!=='"') throw new Error("invalid key");
  for(let i=start+1;i<raw.length;i++){
    if(raw[i]==="\\"){i++;continue;}
    if(raw[i]==='"') return i+1;
  }
  throw new Error("unterminated string");
}
/** Called only on JSON syntax already validated by SQLite. Iterative scan,
 * no recursion or reserialization; preserves exact lexical record spans. */
function valueEnd(raw:string,start:number):number {
  const ch=raw[start];
  if(ch==='"') return stringEnd(raw,start);
  if(ch==="{"||ch==="["){
    let depth=0;
    for(let i=start;i<raw.length;i++){
      const c=raw[i];
      if(c==='"'){i=stringEnd(raw,i)-1;continue;}
      if(c==="{"||c==="["){if(++depth>1000) throw new ScanLimit();}
      if(c==="}"||c==="]"){if(--depth===0)return i+1;}
    }
    throw new Error("unterminated container");
  }
  let i=start;
  while(i<raw.length&&!white(raw[i])&&raw[i]!==","&&raw[i]!=="}"&&raw[i]!=="]")i++;
  if(i===start)throw new Error("missing value");
  return i;
}
interface Member {key:string;raw:string}
function members(raw:string):Member[]|null {
  let i=skipSpace(raw,0);
  if(raw[i++]!=="{")return null;
  const result:Member[]=[];
  i=skipSpace(raw,i);
  while(raw[i]!=="}"){
    if(result.length>=MAX_MEMBERS)throw new ScanLimit();
    const end=stringEnd(raw,i),key=JSON.parse(raw.slice(i,end)) as string;
    i=skipSpace(raw,end);
    if(raw[i++]!==":")throw new Error("invalid member");
    i=skipSpace(raw,i);
    const finish=valueEnd(raw,i);
    result.push({key,raw:raw.slice(i,finish)});
    i=skipSpace(raw,finish);
    if(raw[i]==="}")break;
    if(raw[i++]!==",")throw new Error("invalid separator");
    i=skipSpace(raw,i);
  }
  return result;
}
function elements(raw:string):string[]|null {
  let i=skipSpace(raw,0);
  if(raw[i++]!=="[")return null;
  const result:string[]=[];
  i=skipSpace(raw,i);
  while(raw[i]!=="]"){
    if(result.length>=MAX_MEMBERS)throw new ScanLimit();
    const finish=valueEnd(raw,i);
    result.push(raw.slice(i,finish));
    i=skipSpace(raw,finish);
    if(raw[i]==="]")break;
    if(raw[i++]!==",")throw new Error("invalid separator");
    i=skipSpace(raw,i);
  }
  return result;
}
function counts(keys:readonly string[]):Map<string,number>{
  const result=new Map<string,number>();
  for(const key of keys)result.set(key,(result.get(key)??0)+1);
  return result;
}
async function validSlot(db:SQLiteDatabase,raw:string):Promise<boolean>{
  if(raw.length>MAX_SLOT_CHARS)throw new ScanLimit();
  return (await db.getFirstAsync<{valid:number}>("SELECT json_valid(?) AS valid",[raw]))?.valid===1;
}
function slotKey(identity:Identity):string {
  if(typeof identity.projectId!=="string"||!identity.projectId||typeof identity.chapterId!=="string"||!identity.chapterId)throw new AppError("validation","历史位置无效");
  if(identity.source?.kind==="legacy-unknown")return LEGACY_HISTORY_KEY;
  if(!identity.source)throw new AppError("validation","历史来源无效");
  return scopedNovelHistoryKey({...identity,source:identity.source});
}
function scopedIdentity(key:string):Identity|null {
  if(!key.startsWith(SCOPED_NOVEL_HISTORY_PREFIX))return null;
  const id=parseScopedDraftRecoveryKey(SCOPED_NOVEL_DRAFT_PREFIX+key.slice(SCOPED_NOVEL_HISTORY_PREFIX.length));
  return id&&slotKey(id)===key?id:null;
}
const tokenFor=(identity:Identity,versionId:string,rawJson:string)=>
  digestStringAsync(CryptoDigestAlgorithm.SHA256,JSON.stringify([slotKey(identity),identity.projectId,identity.chapterId,versionId,rawJson]));
interface ReadRecords {records:RecordEntry[];unreadableCount:number;limited:boolean}
const empty=():ReadRecords=>({records:[],unreadableCount:0,limited:false});
const HISTORY_FIELDS=new Set(["id","projectId","chapterId","title","content","savedAt","trigger","wordCount","deltaWords","sentTag","retentionSource"]);
const DUPLICATE_SQL="SELECT 1 AS duplicate FROM json_tree(?) WHERE parent IS NOT NULL GROUP BY parent,key HAVING COUNT(*)>1 LIMIT 1";

/** A duplicate in an owned field (or any of its descendants) is ambiguous.
 * Only legacy slots with duplicates confined to opaque future extensions can
 * be identified for raw-only backup. Never expose v2 unknown duplicates as
 * scoped/verified history, and never use legacy retentionSource as ownership. */
async function recoveryIntegrity(db:SQLiteDatabase,identity:Identity,rawJson:string):Promise<HistoryRecoveryEntry["integrity"]|null>{
  // Decoded member names also catch escape-equivalent root keys before
  // trusting any SQL JSON-tree representation of nested keys.
  const entries=members(rawJson);
  if(!entries)return null;
  const knownCounts=counts(entries.filter(e=>HISTORY_FIELDS.has(e.key)).map(e=>e.key));
  if([...knownCounts.values()].some(n=>n!==1))return null;
  let duplicate=[...counts(entries.map(e=>e.key)).values()].some(n=>n!==1);
  duplicate=duplicate||!!await db.getFirstAsync<{duplicate:number}>(DUPLICATE_SQL,[rawJson]);
  if(!duplicate)return "exact";
  if(identity.source.kind!=="legacy-unknown")return null;
  for(const {key,raw} of entries){
    if(HISTORY_FIELDS.has(key) && (raw.startsWith("{")||raw.startsWith("[")) &&
        await db.getFirstAsync<{duplicate:number}>(DUPLICATE_SQL,[raw]))return null;
  }
  return "raw-backup";
}


/** Duplicate IDs are ambiguous even if one copy has malformed fields.
 * Decode only id strings for counting; each record remains raw JSON. */
async function chapterRecords(db:SQLiteDatabase,identity:Identity,raw:string):Promise<ReadRecords>{
  const result=empty();
  let values:string[]|null;
  try{values=elements(raw);}catch(error){
    result.unreadableCount++;result.limited=error instanceof ScanLimit;return result;
  }
  if(!values){result.unreadableCount++;return result;}
  const ordered:{rawJson:string;ids:string[]}[]=[];
  for(const rawJson of values){
    const tooLarge=rawJson.length>MAX_RECORD_CHARS;
    // Oversized record cannot be proven non-colliding, so fail this chapter
    // closed, not the surrounding project or other historical sources.
    if(tooLarge){result.unreadableCount++;result.limited=true;return result;}
    let entries:Member[]|null;
    try{entries=members(rawJson);}catch(error){
      result.unreadableCount++;result.limited=error instanceof ScanLimit;return result;
    }
    const ids=(entries??[]).filter(entry=>entry.key==="id"&&entry.raw.startsWith('"'))
      .map(entry=>JSON.parse(entry.raw) as string).filter(Boolean);
    ordered.push({rawJson,ids});
  }
  const duplicates=counts(ordered.flatMap(row=>row.ids));
  for(const row of ordered){
    const id=row.ids[0];
    if(row.ids.length!==1||duplicates.get(id)!==1){result.unreadableCount++;continue;}
    const {rawJson}=row;
    let value:unknown;
    try{value=JSON.parse(rawJson);}catch{result.unreadableCount++;continue;}
    if(!isNovelLocalObject(value)||typeof value.title!=="string"||typeof value.content!=="string"||
       (value.projectId!=null&&value.projectId!==""&&value.projectId!==identity.projectId)||
       (value.chapterId!=null&&value.chapterId!==""&&value.chapterId!==identity.chapterId)){
      result.unreadableCount++;continue;
    }
    const integrity=await recoveryIntegrity(db,identity,rawJson);
    if(!integrity){result.unreadableCount++;continue;}
    result.records.push({...identity,versionId:id,rawJson,title:value.title,integrity,
      savedAt:typeof value.savedAt==="number"&&Number.isSafeInteger(value.savedAt)&&value.savedAt>=0?value.savedAt:null});
  }
  return result;
}
/** Caller owns the actual v1 chapter mutation snapshot. Do not acquire
 * another connection/lease here. Bind the legacy restore entrypoint to the
 * same exact identity/integrity as the raw recovery archive. A raw-backup
 * selection never authorizes normal manuscript restoration. */
export async function readExactLegacyRestoreTargetInTx(
  db:SQLiteDatabase,rawChapter:string|undefined,projectId:string,chapterId:string,versionId:string,
):Promise<string|null>{
  if(rawChapter===undefined||!projectId||!chapterId||!versionId)return null;
  const found=await chapterRecords(db,{source:{kind:"legacy-unknown"},projectId,chapterId},rawChapter);
  const target=found.records.find(r=>r.versionId===versionId);
  return target?.integrity==="exact"?target.rawJson:null;
}
function merge(into:ReadRecords,from:ReadRecords):void{
  if(into.records.length+from.records.length>MAX_CATALOG_RECORDS){into.limited=true;into.unreadableCount++;return;}
  into.records.push(...from.records);into.unreadableCount+=from.unreadableCount;into.limited=into.limited||from.limited;
}
async function legacyRecords(db:SQLiteDatabase,raw:string,selected?:Identity):Promise<ReadRecords>{
  const output=empty();
  try{
    if(!await validSlot(db,raw)){output.unreadableCount++;return output;}
    const projects=members(raw);
    if(!projects){output.unreadableCount++;return output;}
    const projectCounts=counts(projects.map(row=>row.key));
    for(const project of projects){
      if(selected&&project.key!==selected.projectId)continue;
      if(!project.key||projectCounts.get(project.key)!==1){output.unreadableCount++;continue;}
      let chapters:Member[]|null;
      try{chapters=members(project.raw);}catch(error){output.unreadableCount++;output.limited||=error instanceof ScanLimit;continue;}
      if(!chapters){output.unreadableCount++;continue;}
      const chapterCounts=counts(chapters.map(row=>row.key));
      for(const chapter of chapters){
        if(selected&&chapter.key!==selected.chapterId)continue;
        if(!chapter.key||chapterCounts.get(chapter.key)!==1){output.unreadableCount++;continue;}
        merge(output,await chapterRecords(db,{source:Object.freeze({kind:"legacy-unknown"}),projectId:project.key,chapterId:chapter.key},chapter.raw));
      }
    }
  }catch(error){if(!(error instanceof ScanLimit))throw error;output.limited=true;output.unreadableCount++;}
  return output;
}
async function scopedRecords(db:SQLiteDatabase,key:string,raw:string):Promise<ReadRecords>{
  const output=empty(),identity=scopedIdentity(key);
  try{
    if(!identity||!await validSlot(db,raw)){output.unreadableCount++;return output;}
    return chapterRecords(db,identity,raw);
  }catch(error){if(!(error instanceof ScanLimit))throw error;output.limited=true;output.unreadableCount++;return output;}
}

export async function listNovelHistoryRecovery(signal:AbortSignal=connectionSignal()):Promise<HistoryRecoveryCatalog>{
  const catalog=await readDraftRecoverySnapshot(signal,async db=>{
    const result=empty();
    const rows=await db.getAllAsync<{key:string;chars:number}>(
      "SELECT key,length(value) AS chars FROM kv WHERE key=? OR substr(key,1,?)=? ORDER BY key",
      [LEGACY_HISTORY_KEY,SCOPED_NOVEL_HISTORY_PREFIX.length,SCOPED_NOVEL_HISTORY_PREFIX]);
    let chars=0;
    for(const row of rows){
      assertDraftRecoveryLease(signal);
      if(row.chars>MAX_SLOT_CHARS||chars+row.chars>MAX_CATALOG_CHARS||result.records.length>=MAX_CATALOG_RECORDS){
        result.limited=true;result.unreadableCount++;continue;
      }
      const value=await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[row.key]);
      if(!value||typeof value.value!=="string"){result.unreadableCount++;continue;}
      chars+=value.value.length;
      if(chars>MAX_CATALOG_CHARS){result.limited=true;result.unreadableCount++;continue;}
      const found=row.key===LEGACY_HISTORY_KEY?await legacyRecords(db,value.value):await scopedRecords(db,row.key,value.value);
      if(found.records.length+result.records.length>MAX_CATALOG_RECORDS){result.limited=true;result.unreadableCount++;continue;}
      merge(result,found);
    }
    return result;
  });
  const entries:HistoryRecoveryEntry[]=[];
  for(const row of catalog.records){
    assertDraftRecoveryLease(signal);
    const {rawJson,...meta}=row;
    entries.push(Object.freeze({...meta,versionToken:await tokenFor(meta,meta.versionId,rawJson)}));
  }
  assertDraftRecoveryLease(signal);
  return Object.freeze({entries:Object.freeze(entries),unreadableCount:catalog.unreadableCount,limited:catalog.limited,sourceSignal:signal});
}
export async function readNovelHistoryRecovery(selection:HistoryRecoverySelection):Promise<Ready|Unavailable>{
  if(!selection)throw new AppError("validation","历史选择无效");
  const {projectId,chapterId,versionId,versionToken,sourceSignal:signal}=selection;
  assertDraftRecoveryLease(signal);
  const source=Object.freeze({...selection.source}) as HistoryRecoverySource;
  const identity=Object.freeze({source,projectId,chapterId});
  const key=slotKey(identity);
  if(typeof versionId!=="string"||!versionId||typeof versionToken!=="string"||!/^[0-9a-f]{64}$/.test(versionToken))
    throw new AppError("validation","历史选择无效");
  const read=async(db:SQLiteDatabase):Promise<RecordEntry|Unavailable>=>{
    const row=await db.getFirstAsync<{value:string|null}>("SELECT CASE WHEN length(value)<=? THEN value ELSE NULL END AS value FROM kv WHERE key=?",[MAX_SLOT_CHARS,key]);
    if(!row)return {status:"missing"};
    if(typeof row.value!=="string")return {status:"unreadable"};
    const result=key===LEGACY_HISTORY_KEY?await legacyRecords(db,row.value,identity):await scopedRecords(db,key,row.value);
    const match=result.records.find(record=>record.versionId===versionId);
    return match??{status:result.unreadableCount||result.limited?"unreadable":"missing"};
  };
  const first=await readDraftRecoverySnapshot(signal,read);
  if("status" in first)return first;
  if(await tokenFor(identity,versionId,first.rawJson)!==versionToken){assertDraftRecoveryLease(signal);return {status:"changed"};}
  const current=await readDraftRecoverySnapshot(signal,read);
  if("status" in current)return current;
  if(current.rawJson!==first.rawJson)return {status:"changed"};
  assertDraftRecoveryLease(signal);
  return {...first,status:"ready",versionToken};
}

export async function prepareNovelHistoryRecoveryExport(selection:HistoryRecoverySelection,format:"text"|"json"):
  Promise<(HistoryRecoveryEntry&{status:"ready";format:"text"|"json";text:string})|Unavailable>{
  if(format!=="text"&&format!=="json")throw new AppError("validation","历史导出格式无效");
  const result=await readNovelHistoryRecovery(selection);
  assertDraftRecoveryLease(selection.sourceSignal);
  if(result.status!=="ready")return result;
  if(result.integrity==="raw-backup"&&format!=="json") throw new AppError("validation","未核验原始备份仅可完整导出原始 JSON");
  const {rawJson,...meta}=result;
  const envelope=JSON.stringify({format:"taskdock.local-novel-history.v1",source:meta.source,projectId:meta.projectId,
    chapterId:meta.chapterId,versionId:meta.versionId,versionToken:meta.versionToken,integrity:meta.integrity});
  const text=format==="text"?(JSON.parse(rawJson) as {content:string}).content:envelope.slice(0,-1)+',"history":'+rawJson+"}";
  return {...meta,format,text};
}
