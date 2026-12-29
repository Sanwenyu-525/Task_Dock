// The v1 physical KV is a project/chapter map. A normalized read model is
// NOT a safe persisted write model: it discards unknown records/fields and
// JSON.stringify rounds large unknown numbers. Work on exact JSON member
// spans instead. Required for queue/removal/hold transaction callers; no DB
// or source acquisition occurs inside this pure adapter.
import {
  normalizeNovelDraftOutbox,
  type NovelDraftOutboxRecord,
} from "./novelDraftOutbox";
import { DRAFT_CONTENT_MAX, DRAFT_TITLE_MAX } from "./novelEditDrafts";
import { validNovelDraftDestination } from "./sync/novelDraftDestination";

import { createJsonSpanEditor, type JsonObjectSpan } from "./novelRawJsonSpans";

const KNOWN_FIELDS = new Set([
  "projectId","bookId","chapterId","title","content","draftSavedAt","baseUpdatedAt","sentAt","status",
  "destination","held","baseContent","reviewIssueIds",
]);
const has = (value:object,key:string) => Object.prototype.hasOwnProperty.call(value,key);
const object = (value:unknown):value is Record<string,unknown> =>
  !!value && typeof value==="object"&&!Array.isArray(value);
const time = (value:unknown):value is number => typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
function invalid():never {
  throw new Error("原有本机发送记录无法精确核对，原始数据已保留，请核对后重试");
}

const { root, scanObject, exactMember, put, remove } = createJsonSpanEditor(invalid);

/**
 * Use the established v1 normalization only on the exact target's known
 * fields, never as authority to repair a malformed slot. Legacy absence of
 * optional metadata is supported; unknown or corrupt identity/time is not
 * silently converted into an empty/new receipt.
 */
function decodeRecord(raw:string,projectId:string,chapterId:string):{record:NovelDraftOutboxRecord;span:JsonObjectSpan;unknown:boolean} {
  const span=root(raw);
  for(const field of KNOWN_FIELDS)exactMember(span,field);
  const value:unknown=JSON.parse(raw);
  if(!object(value))return invalid();
  if((has(value,"projectId")&&value.projectId!==projectId)||(has(value,"bookId")&&value.bookId!==projectId)||
    (has(value,"chapterId")&&value.chapterId!==chapterId)||value.status!=="pending"||
    typeof value.title!=="string"||!value.title.trim()||value.title.replace(/\s+/g," ").trim().length>DRAFT_TITLE_MAX||
    typeof value.content!=="string"||value.content.length>DRAFT_CONTENT_MAX||
    !time(value.draftSavedAt)||!time(value.sentAt)||
    (has(value,"baseUpdatedAt")&&value.baseUpdatedAt!==null&&!time(value.baseUpdatedAt))||
    (has(value,"baseContent")&&(typeof value.baseContent!=="string"||value.baseContent.length>DRAFT_CONTENT_MAX))||
    (has(value,"reviewIssueIds")&&(!Array.isArray(value.reviewIssueIds)||value.reviewIssueIds.length>20||
      value.reviewIssueIds.some(id=>typeof id!=="string"||!id.trim()||id.trim().length>120)))||
    (has(value,"destination")&&!validNovelDraftDestination(value.destination))||
    (has(value,"held")&&typeof value.held!=="boolean"))return invalid();

  // Stable internal keys (opaque application IDs may be such JSON property
  // names as "__proto__", quoted strings, etc.). Validate original IDs above.
  const normalized=normalizeNovelDraftOutbox({slot:{chapter:{
    ...value,projectId:"slot",chapterId:"chapter",...(has(value,"bookId")?{bookId:"slot"}:{}),
  }}}).slot?.chapter;
  if(!normalized)return invalid();
  return {record:{...normalized,projectId,chapterId},span,unknown:span.members.some(member=>!KNOWN_FIELDS.has(member.key))};
}

/** Compare the complete known user-observed v1 record, not just sentAt or
 * destination. A restore can replace a slot at exactly the same timestamp. */
export function sameLegacyDraftOutboxRecord(
  actual:Readonly<NovelDraftOutboxRecord>|null|undefined, expected:Readonly<NovelDraftOutboxRecord>|null|undefined,
):boolean {
  if(!actual||!expected)return !actual&&!expected;
  return actual.projectId===expected.projectId&&actual.chapterId===expected.chapterId&&actual.title===expected.title&&
    actual.content===expected.content&&actual.draftSavedAt===expected.draftSavedAt&&actual.sentAt===expected.sentAt&&
    actual.baseUpdatedAt===expected.baseUpdatedAt&&actual.baseContent===expected.baseContent&&actual.destination===expected.destination&&
    actual.status===expected.status&&actual.held===expected.held&&
    JSON.stringify(actual.reviewIssueIds)===JSON.stringify(expected.reviewIssueIds);
}

export interface LegacyDraftOutboxSlot {
  readonly record:NovelDraftOutboxRecord|null;
  readonly hasUnknownFields:boolean;
  replace(record:NovelDraftOutboxRecord):string;
  remove():string;
}
export function readLegacyDraftOutboxSlot(raw:string|null,projectId:string,chapterId:string):LegacyDraftOutboxSlot {
  if(!projectId||!chapterId)return invalid();
  const text=raw??"{}",rootSpan=root(text);
  const bookEntry=exactMember(rootSpan,projectId);
  const book=bookEntry?scanObject(text,bookEntry.valueStart):null;
  const item=book?exactMember(book,chapterId):null;
  const itemText=item?text.slice(item.valueStart,item.valueEnd):null;
  const decoded=itemText!==null?decodeRecord(itemText,projectId,chapterId):null;
  return {
    record:decoded?.record??null,hasUnknownFields:decoded?.unknown??false,
    replace(next){
      if(next.projectId!==projectId||next.chapterId!==chapterId)return invalid();
      const fields=next as unknown as Record<string,unknown>,emitted=new Set<string>(),parts:string[]=[];
      if(decoded&&itemText!==null){
        // Preserve the exact original unknown member, including opaque nested
        // values, escaped keys and large integer lexemes. Only known fields
        // are replaced by the explicit newly confirmed record.
        for(const member of decoded.span.members){
          if(!KNOWN_FIELDS.has(member.key)||member.key==="bookId"){
            parts.push(itemText.slice(member.keyStart,member.valueEnd));
          }else if(has(fields,member.key)&&fields[member.key]!==undefined){
            parts.push(`${JSON.stringify(member.key)}:${JSON.stringify(fields[member.key])}`);
            emitted.add(member.key);
          }
        }
      }
      for(const key of Object.keys(fields)){
        if(!KNOWN_FIELDS.has(key)||emitted.has(key)||fields[key]===undefined)continue;
        parts.push(`${JSON.stringify(key)}:${JSON.stringify(fields[key])}`);
      }
      const nextValue="{"+parts.join(",")+"}";
      if(!book)return put(text,rootSpan,projectId,`{${JSON.stringify(chapterId)}:${nextValue}}`);
      return put(text,book,chapterId,nextValue);
    },
    remove(){
      if(!item||!book)return text;
      if(decoded?.unknown)return invalid(); // No authority to delete unreviewed future fields.
      return book.members.length===1?remove(text,rootSpan,projectId):remove(text,book,chapterId);
    },
  };
}

/** Source invalidation keeps readable v1 receipts held without rewriting or
 * claiming damaged branches. Preserve unknown members/JSON bytes and skip
 * ambiguous duplicate locations; the strict target reader then refuses such
 * branches, while their physical legacy outbox rows are held separately. */
export function holdLegacyDraftOutboxRaw(raw:string|null):string|null {
  if(raw===null)return null;
  let top:JsonObjectSpan;
  try{top=root(raw);}catch{return raw;}
  const changes:Array<{start:number;end:number;text:string}>=[];
  for(const project of top.members){
    try{
      if(exactMember(top,project.key)!==project)continue;
      const book=scanObject(raw,project.valueStart);
      for(const chapter of book.members){
        try{
          if(exactMember(book,chapter.key)!==chapter)continue;
          const text=raw.slice(chapter.valueStart,chapter.valueEnd),decoded=decodeRecord(text,project.key,chapter.key);
          if(decoded.record.held===true)continue;
          changes.push({start:chapter.valueStart,end:chapter.valueEnd,text:put(text,decoded.span,"held","true")});
        }catch{/* damaged/ambiguous receipt is never normalized or rewritten */}
      }
    }catch{/* damaged/ambiguous book is kept byte-exact */}
  }
  let cursor=0,result="";
  for(const change of changes.sort((a,b)=>a.start-b.start)){
    result+=raw.slice(cursor,change.start)+change.text;cursor=change.end;
  }
  return result+raw.slice(cursor);
}
