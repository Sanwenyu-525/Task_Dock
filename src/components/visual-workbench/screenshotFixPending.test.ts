import {afterEach,describe,expect,it,vi} from "vitest";
import {webcrypto} from "node:crypto";
import {
  beginScreenshotFix, freezeScreenshotFixDispatch, isOriginalScreenshotFixScope, readScreenshotFixPending,
  recordScreenshotFixCompletion, recordScreenshotFixIssue, recordScreenshotFixLink, screenshotFixLocalDigest,
  screenshotFixPendingKey, screenshotFixRetryDispatch, type ScreenshotFixRead,type ScreenshotFixDispatch,type ScreenshotFixSource,
} from "./screenshotFixPending";

const source:ScreenshotFixSource={workspaceProjectId:"root",documentId:"doc",planningProjectId:"plan",
  documentRevision:7,version:2,assetId:"va_original",assetSha256:"a".repeat(64)};
const bug={clientRequestId:"create-uuid",inputDigest:"b".repeat(64)};
const issue={issueId:"bug-1",revision:1};
const result={taskId:"task-1",linkId:"fixed_by_1",screenshotLinkId:"shot_link",taskReused:false,replayed:false,imageVerified:true};
const dispatch:ScreenshotFixDispatch={workspaceProjectId:"root",request:{planId:"plan",issueId:"bug-1",expectedRevision:1,
  operationId:"00000000-0000-4000-8000-000000000001",operation:{kind:"screenshotFix",documentId:"doc",linkId:"shot_link",
    documentRevision:7,versionId:"v2",version:2,snapshotSha256:"c".repeat(64),assetId:"va_original",assetSha256:"a".repeat(64)}}};
const key=screenshotFixPendingKey("root","doc");
function memory(){
  const rows=new Map<string,string>();
  return {rows,getItem:(k:string)=>rows.get(k)??null,setItem:(k:string,v:string)=>{rows.set(k,v);}};
}
function ready(basis:ScreenshotFixRead){if(basis.status!=="ready")throw new Error("expected ready");return basis;}
function linked(store:ReturnType<typeof memory>){
  const initial=beginScreenshotFix(readScreenshotFixPending("root","doc",store),source,bug,store);
  return ready(recordScreenshotFixLink(recordScreenshotFixIssue(initial,issue,store),"shot_link",store));
}
afterEach(()=>vi.unstubAllGlobals());

describe("screenshot fix durable metadata journal (no dispatch)",()=>{
  it("persists only exact identities, progresses through confirmed partial receipts across reopen",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    const store=memory();
    expect(readScreenshotFixPending("root","doc",store)).toEqual({status:"absent",raw:null});
    const start=ready(beginScreenshotFix(readScreenshotFixPending("root","doc",store),source,bug,store));
    expect(start.journal.active).toEqual({phase:"bug_pending",source,bug});
    const reopened=readScreenshotFixPending("root","doc",store);
    const confirmed=ready(recordScreenshotFixIssue(reopened,issue,store));
    expect(confirmed.journal.active).toMatchObject({phase:"issue_known",issue});
    const attached=ready(recordScreenshotFixLink(readScreenshotFixPending("root","doc",store),"shot_link",store));
    const pending=ready(await freezeScreenshotFixDispatch(attached,dispatch,store));
    expect(pending.journal.active).toMatchObject({phase:"fix_pending",dispatch,localDigest:await screenshotFixLocalDigest(dispatch)});
    expect(await screenshotFixRetryDispatch(readScreenshotFixPending("root","doc",store),source,store)).toEqual(dispatch);
    const complete=ready(await recordScreenshotFixCompletion(readScreenshotFixPending("root","doc",store),result,store));
    expect(complete.journal.active).toMatchObject({phase:"committed",receipt:result,dispatch});
    expect(await screenshotFixRetryDispatch(complete,source,store)).toBeNull();
    expect(store.rows.size).toBe(1);
    expect(store.rows.get(key)).not.toMatch(/base64|sourceContent|description|title|imageData|draftText/);
  });
  it("original unresolved Bug confirmation resumes only same client request and digest",()=>{
    const store=memory();
    const start=ready(beginScreenshotFix(readScreenshotFixPending("root","doc",store),source,bug,store));
    expect(ready(beginScreenshotFix(readScreenshotFixPending("root","doc",store),source,bug,store)).raw).toBe(start.raw);
    for(const changed of [{...bug,clientRequestId:"new-id"},{...bug,inputDigest:"e".repeat(64)}])
      expect(beginScreenshotFix(readScreenshotFixPending("root","doc",store),source,changed,store)).toEqual({status:"unavailable"});
    expect(beginScreenshotFix(readScreenshotFixPending("root","doc",store),{...source,documentRevision:8,version:3},bug,store)).toEqual({status:"unavailable"});
    expect(store.rows.get(key)).toBe(start.raw);
  });
  it("unknown task ACK retains same UUID and proof and rejects any new or stale scope",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    const store=memory(),start=linked(store);
    const pending=ready(await freezeScreenshotFixDispatch(start,dispatch,store));
    const changedScopes=[{...source,documentRevision:8},{...source,version:3},{...source,planningProjectId:"other"},
      {...source,assetSha256:"d".repeat(64)},{...source,workspaceProjectId:"another"},{...source,documentId:"another"}];
    for(const current of changedScopes){
      expect(isOriginalScreenshotFixScope(pending.journal.active,current)).toBe(false);
      expect(await screenshotFixRetryDispatch(readScreenshotFixPending("root","doc",store),current,store)).toBeNull();
    }
    expect(await screenshotFixRetryDispatch(readScreenshotFixPending("root","doc",store),source,store)).toEqual(dispatch);
    expect(await freezeScreenshotFixDispatch(pending,{...dispatch,request:{...dispatch.request,operationId:"00000000-0000-4000-8000-000000000002"}},store)).toEqual({status:"unavailable"});
    expect(beginScreenshotFix(pending,{...source,documentRevision:8},{...bug,clientRequestId:"other"},store)).toEqual({status:"unavailable"});
    expect(store.rows.get(key)).toBe(pending.raw);
    const replay=ready(await recordScreenshotFixCompletion(pending,{...result,replayed:true,imageVerified:false},store));
    expect(replay.journal.active).toMatchObject({phase:"committed",receipt:{replayed:true,imageVerified:false}});
  });
  it("competing snapshots and storage errors never permit a subsequent stage",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    const store=memory();
    const first=readScreenshotFixPending("root","doc",store);
    const a=ready(beginScreenshotFix(first,source,bug,store));
    expect(beginScreenshotFix(first,source,{...bug,clientRequestId:"competing"},store)).toEqual({status:"unavailable"});
    const known=ready(recordScreenshotFixIssue(a,issue,store));
    expect(recordScreenshotFixIssue(a,{issueId:"other",revision:1},store)).toEqual({status:"unavailable"});
    const faulty={getItem:store.getItem,setItem:()=>{throw new Error("quota");}};
    expect(recordScreenshotFixLink(known,"shot_link",faulty)).toEqual({status:"unavailable"});
    expect(store.rows.get(key)).toBe(known.raw);
    const link=ready(recordScreenshotFixLink(known,"shot_link",store));
    const noWrite={getItem:store.getItem,setItem:()=>{}};
    expect(await freezeScreenshotFixDispatch(link,dispatch,noWrite)).toEqual({status:"unavailable"});
    expect(store.rows.get(key)).toBe(link.raw);
    expect(readScreenshotFixPending("root","doc",{getItem:()=>{throw new Error("blocked");},setItem:()=>{}})).toEqual({status:"unavailable"});
  });
  it("malformed, duplicate, unknown or cross-root journal is unavailable, never overwritten",()=>{
    const store=memory();
    const start=ready(beginScreenshotFix(readScreenshotFixPending("root","doc",store),source,bug,store));
    for(const raw of ["{bad",start.raw.replace('"schemaVersion":1','"schemaVersion":1,"schemaVersion":1'),
      start.raw.replace('"schemaVersion":1','"schemaVersion":2'),start.raw.replace('"phase":"bug_pending"','"phase":"bug_pending","imageData":"private"'),
      start.raw.replace('"workspaceProjectId":"root"','"workspaceProjectId":"other"')]){
      store.rows.set(key,raw);
      const read=readScreenshotFixPending("root","doc",store);
      expect(read).toEqual({status:"unavailable"});
      expect(beginScreenshotFix(read,source,bug,store)).toEqual({status:"unavailable"});
      expect(store.rows.get(key)).toBe(raw);
    }
  });
  it("wrong issue revision, screenshot proof, scope or receipt never freezes/settles",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    const store=memory(),link=linked(store);
    for(const bad of [
      {...dispatch,workspaceProjectId:"other"},
      {...dispatch,request:{...dispatch.request,expectedRevision:2}},
      {...dispatch,request:{...dispatch.request,issueId:"other"}},
      {...dispatch,request:{...dispatch.request,operation:{...dispatch.request.operation,linkId:"other"}}},
      {...dispatch,request:{...dispatch.request,operation:{...dispatch.request.operation,assetId:"va_other"}}},
      {...dispatch,request:{...dispatch.request,operation:{...dispatch.request.operation,documentRevision:8}}},
    ]){
      expect(await freezeScreenshotFixDispatch(link,bad,store)).toEqual({status:"unavailable"});
    }
    expect(store.rows.get(key)).toBe(link.raw);
    const pending=ready(await freezeScreenshotFixDispatch(link,dispatch,store));
    for(const bad of [{...result,screenshotLinkId:"other"},{...result,imageVerified:false},{...result,replayed:true},{...result,linkId:"shot_link"}]){
      expect(await recordScreenshotFixCompletion(pending,bad,store)).toEqual({status:"unavailable"});
    }
    expect(store.rows.get(key)).toBe(pending.raw);
    // Corrupted but structurally valid frozen local digest cannot be retried or settled.
    const damaged=pending.raw.replace(await screenshotFixLocalDigest(dispatch),"f".repeat(64));
    store.rows.set(key,damaged);
    const corrupted=readScreenshotFixPending("root","doc",store);
    expect(await screenshotFixRetryDispatch(corrupted,source,store)).toBeNull();
    expect(await recordScreenshotFixCompletion(corrupted,result,store)).toEqual({status:"unavailable"});
    expect(store.rows.get(key)).toBe(damaged);
  });
  it("only completed original can be archived for an explicitly confirmed newer revision",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    const store=memory(),pending=ready(await freezeScreenshotFixDispatch(linked(store),dispatch,store));
    const completed=ready(await recordScreenshotFixCompletion(pending,result,store));
    expect(beginScreenshotFix(completed,source,{...bug,clientRequestId:"new"},store)).toEqual({status:"unavailable"});
    expect(beginScreenshotFix(completed,{...source,documentRevision:6},bug,store)).toEqual({status:"unavailable"});
    const nextSource={...source,documentRevision:8,version:3},nextBug={...bug,clientRequestId:"new"};
    const next=ready(beginScreenshotFix(completed,nextSource,nextBug,store));
    expect(next.journal.active).toEqual({phase:"bug_pending",source:nextSource,bug:nextBug});
    expect(next.journal.completed).toEqual([completed.journal.active]);
    expect(recordScreenshotFixIssue(next,issue,store)).toEqual({status:"unavailable"});
    expect(store.rows.get(key)).toBe(next.raw);
  });
  it("root/document scope stores isolated metadata and never touches old plain v1 receipt",()=>{
    const store=memory();
    const old="visual.screenshotIssue.receipt.v1."+JSON.stringify(["root","doc"]);
    store.rows.set(old,"legacy-original");
    const left=ready(beginScreenshotFix(readScreenshotFixPending("root","doc",store),source,bug,store));
    const rightSource={...source,workspaceProjectId:"other"};
    const right=ready(beginScreenshotFix(readScreenshotFixPending("other","doc",store),rightSource,bug,store));
    expect(left.journal.active.source.workspaceProjectId).toBe("root");
    expect(right.journal.active.source.workspaceProjectId).toBe("other");
    expect(store.rows.get(old)).toBe("legacy-original");
    expect(store.rows.size).toBe(3);
  });
});
