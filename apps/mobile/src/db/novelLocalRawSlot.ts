// A v1 KV has one physical SQLite row and many independently owned logical slots.
// Parse for decisions, but mutate the original JSON text for persistence.
import { sha256Hex } from "../lib/sync/sha256";
import { decodeUTF8 } from "tweetnacl-util";
import { createJsonSpanEditor, type JsonObjectSpan } from "../lib/novelRawJsonSpans";

const fail = (): never => { throw new Error("原有本机记录无法精确核对，已保留原始数据，请恢复后重试"); };
const spans = createJsonSpanEditor(fail);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o,k);
const obj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
export const DRAFT_FIELDS = ["title","content","savedAt","baseUpdatedAt","baseContent"] as const;
const historyFields = ["id","projectId","chapterId","title","content","savedAt","trigger","wordCount","deltaWords","sentTag","retentionSource"];
const markerFields = ["version","destination","projectId","chapterId","baseUpdatedAt","baseSha256","recordSha256"];
export const localFields = {
  "历史设置": ["autoIntervalMin","maxVersions"],
  "摘录": ["excerpt","note","savedAt","kind"],
  "书签": ["bookId","chapterId","savedAt","percent"],
} as const;

/** Caller has already validated the full root via decodeNovelLocalObject.
 * Optional migration metadata, future siblings and opaque IDs are untouched. */
export function localRawSlot(raw: string | null, path: readonly string[]) {
  const text = raw ?? "{}";
  const parents: {span: JsonObjectSpan; key: string}[] = [];
  let span = spans.scanObject(text);
  let slot: string | undefined = path.length ? undefined : raw ?? undefined;
  for (const [i,key] of path.entries()) {
    const member = spans.exactMember(span,key);
    parents.push({span,key});
    if (!member) break;
    if (i === path.length-1) slot = text.slice(member.valueStart,member.valueEnd);
    else span = spans.scanObject(text,member.valueStart);
  }
  return {
    raw: slot,
    write(value: string | null) {
      if (!path.length) return value ?? fail();
      if (value !== null) {
        for (let i=path.length-1;i>=parents.length;i--) value = "{"+JSON.stringify(path[i])+":"+value+"}";
        const parent=parents[parents.length-1];
        return spans.put(text,parent.span,parent.key,value);
      }
      if (slot === undefined) return text;
      // Prune only a now-empty ancestor; the raw member count includes opaque/duplicated siblings.
      for (let i=parents.length-1;i>=0;i--) {
        const parent=parents[i];
        if (!i || parent.span.members.length>1) return spans.remove(text,parent.span,parent.key);
      }
      return fail();
    },
  };
}

/** Known fields must be unique, including escaped-equivalent names. Unknown
 * members (even duplicated) remain byte-exact; never delete opaque extensions. */
export function assertRawFields(raw: string, known: readonly string[], deleting=false) {
  const span=spans.scanObject(raw);
  for (const key of known) spans.exactMember(span,key);
  if (deleting && span.members.some(m=>!known.includes(m.key))) fail();
}
export function replaceRawFields(raw: string | undefined, known: readonly string[], value: unknown): string {
  if (!obj(value)) return fail();
  let text=raw ?? "{}";
  assertRawFields(text,known);
  for (const key of known) {
    const span=spans.scanObject(text), prior=spans.exactMember(span,key);
    if (!own(value,key) || value[key]===undefined) {
      if (prior) text=spans.remove(text,span,key);
      continue;
    }
    if (prior && Object.is(JSON.parse(text.slice(prior.valueStart,prior.valueEnd)),value[key])) continue;
    const field=JSON.stringify(value[key]);
    if (field===undefined) return fail();
    text=spans.put(text,span,key,field);
  }
  return text;
}

function rawHistoryRows(raw:string) {
  const rows = new Map<string,{raw:string;span:JsonObjectSpan; start:number; end:number}>();
  let cursor=spans.whitespace(raw,0);
  if(raw[cursor]!=="[")return fail();
  cursor=spans.whitespace(raw,cursor+1);
  while(raw[cursor]!=="]") {
    const end=spans.valueEnd(raw,cursor), text=raw.slice(cursor,end);
    const span=spans.scanObject(text);
    for (const key of historyFields) spans.exactMember(span,key);
    const idField=spans.exactMember(span,"id");
    if (!idField) return fail();
    const id:unknown=JSON.parse(text.slice(idField.valueStart,idField.valueEnd));
    if(typeof id!=="string" || !id || rows.has(id))return fail();
    const marker=spans.exactMember(span,"retentionSource");
    if(marker && text[marker.valueStart]==="{") {
      const markerSpan=spans.scanObject(text,marker.valueStart);
      for (const key of markerFields) spans.exactMember(markerSpan,key);
    }
    rows.set(id,{raw:text,span,start:cursor,end});
    cursor=spans.whitespace(raw,end);
    if (raw[cursor]==="]") break;
    if (raw[cursor]!==",") return fail();
    cursor=spans.whitespace(raw,cursor+1);
  }
  return rows;
}

/** Retention can reorder/move rows; index is not identity. Current history
 * business transforms append verified versions or mark exactly one sentTag.
 * Unchanged rows travel as their original bytes, not a reconstructed object. */
export function localHistoryEncoding(raw:string | undefined) {
  const old=rawHistoryRows(raw ?? "[]");
  return (next:unknown):string=>{
    if(!Array.isArray(next))return fail();
    const kept=new Set<string>(), parts:string[]=[];
    for(const row of next){
      if(!obj(row)||typeof row.id!=="string"||kept.has(row.id))return fail();
      kept.add(row.id);
      const prior=old.get(row.id);
      parts.push(prior?replaceRawFields(prior.raw,["sentTag"],row):JSON.stringify(row));
    }
    for(const [id,entry] of old){
      if(kept.has(id))continue;
      assertRawFields(entry.raw,historyFields,true);
      const marker=spans.exactMember(entry.span,"retentionSource");
      if(marker)assertRawFields(entry.raw.slice(marker.valueStart,marker.valueEnd),markerFields,true);
    }
    const originalOrder=[...old.keys()];
    if(raw!==undefined && kept.size===old.size && [...kept].every((id,i)=>id===originalOrder[i])){
      // A send mark updates a row in place, including the original separators.
      let from=0, result="", i=0;
      for(const prior of old.values()){
        result+=raw.slice(from,prior.start)+parts[i++];
        from=prior.end;
      }
      return result+raw.slice(from);
    }
    return "["+parts.join(",")+"]";
  };
}


/** Exact object slices for read-only recovery. Do not ask SQLite JSON1 to
 * render a child object: it can normalize whitespace and lexical evidence.
 * Return null for ambiguous IDs/known fields rather than choosing a duplicate. */
export function recoveryDraftSpans(raw:string, projectId:string|null, chapterId:string|null) {
  const slots=new Map<string,string|null>(), ambiguousBooks=new Set<string>();
  const top=spans.scanObject(raw), seen=new Set<string>();
  for(const book of top.members){
    if(projectId!==null && book.key!==projectId)continue;
    if(seen.has(book.key))ambiguousBooks.add(book.key);
    seen.add(book.key);
  }
  for(const book of top.members){
    if((projectId!==null && book.key!==projectId)||ambiguousBooks.has(book.key)||raw[book.valueStart]!=="{")continue;
    for(const chapter of spans.scanObject(raw,book.valueStart).members){
      if(chapterId!==null && chapter.key!==chapterId)continue;
      const id=JSON.stringify([book.key,chapter.key]);
      if(slots.has(id)||raw[chapter.valueStart]!=="{"){slots.set(id,null);continue;}
      const record=raw.slice(chapter.valueStart,chapter.valueEnd);
      try{assertRawFields(record,DRAFT_FIELDS);slots.set(id,record);}catch{slots.set(id,null);}
    }
  }
  return {slots,ambiguousBooks};
}

// Versioned and bound to the local record kind + opaque ID path. This is a
// compare token, never a grant to bind an old local record to a paired device.
export const exactLocalRecordVersion=(kind:"书签"|"摘录", path:readonly string[], raw:string)=>
  sha256Hex(decodeUTF8(JSON.stringify(["novel.local-record.v1:exact",kind,path,raw])));

/** Attach confirmation tokens to the returned (normalized, caller-owned) map,
 * never to persisted data. Look up by identity in the validated raw source;
 * no reserialization, and no prototype/inherited traversal. A write receipt
 * may contain an unrelated damaged record: don't fail AFTER committing or
 * give that record a token -- the next confirmed read will report the error. */
export function stampLocalVersions<T extends object>(raw:string|null, view:T, depth:number,
  kind:"书签"|"摘录", strict:boolean):T {
  if(raw===null)return view;
  function visit(text:string,offset:number,node:object,level:number,path:readonly string[]):void {
    const span=spans.scanObject(text,offset), counts=new Map<string,number>();
    for(const m of span.members)counts.set(m.key,(counts.get(m.key)??0)+1);
    for(const m of span.members){
      if(!own(node,m.key)) continue;
      const child=(node as Record<string,unknown>)[m.key];
      if(!obj(child))continue;
      if(counts.get(m.key)!==1 || text[m.valueStart]!=="{"){if(strict)fail();continue;}
      if(level>1){visit(text,m.valueStart,child,level-1,[...path,m.key]); continue;}
      const leaf=text.slice(m.valueStart,m.valueEnd);
      try {assertRawFields(leaf,localFields[kind]);} catch(err){if(strict)throw err;continue;}
      // 未知 / 损坏的批注类型保持只读：归一化已剥离版本令牌，不能再由原始叶子回填。
      if(kind==="摘录" && (child as {kindUnverified?:boolean}).kindUnverified) continue;
      child.localRecordVersion=exactLocalRecordVersion(kind,[...path,m.key],leaf);
    }
  }
  visit(raw,spans.whitespace(raw,0),view,depth,[]);
  return view;
}
