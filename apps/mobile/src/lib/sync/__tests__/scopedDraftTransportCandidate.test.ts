// Non-wired candidate checks use isolated real SQLite & actual frozen v2
// service. No phone, production database, native transport or live endpoint.
import { afterEach,beforeEach,describe,expect,it } from "vitest";
import { getDatabase,openDatabase,closeDatabase } from "../../../db/database";
import { getSetting,setSetting } from "../../../db/kv";
import { saveConnection,loadConnection,connectionSignal } from "../../../db/syncConnection";
import { NOVEL_DRAFT_OUTBOX_KEY } from "../../../db/novels";
import { applyPullChanges,buildPendingOps } from "../../../db/sync";
import { readScopedNovelDraft,saveScopedNovelDraft } from "../../../db/novelScopedDrafts";
import { enqueueScopedDraftDelivery,readScopedDraftReceipt,scopedDraftOutcomeKey } from "../../../db/novelScopedDraftOutbox";
import { novelDraftDestination } from "../novelDraftDestination";
import { AAD_PUSH,deriveSyncKey,encryptEnvelope,decryptEnvelope } from "../crypto";
import { createSyncClient,type FetchLike } from "../client";
import { type Op } from "../protocol";
import { planScopedDraftTransportCandidate,settleScopedDraftTransportCandidate,startScopedDraftTransportCandidate,
  settleStartedScopedDraftCandidate } from "../scopedDraftTransportCandidate";

const p="p",c="c",target="p:c",now=1766000000000,token="a".repeat(64);
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"fixture A",deviceId:"device-a",
  platform:"android",instanceId:"instance-a",fingerprint:"AABBCCDD",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,instanceId:"instance-b",deviceId:"device-b",tlsFingerprint:"c".repeat(64)};
const fixtureRows=()=>getDatabase().getAllAsync("SELECT * FROM outbox ORDER BY op_id");
const fixtureConflicts=()=>getDatabase().getAllAsync("SELECT * FROM sync_conflicts ORDER BY op_id");

beforeEach(async()=>{await closeDatabase();await openDatabase();await saveConnection({token,meta:A});
  await applyPullChanges([
    {entity:"novel_project",id:p,rev:1,deleted:false,updated_at:now,fields:{name:"fixture",status:"active",createdAt:now,updatedAt:now}},
    {entity:"novel_chapter",id:c,rev:2,deleted:false,updated_at:now,fields:{projectId:p,title:"fixture chapter",content:"original",wordCount:8,sortOrder:0,createdAt:now,updatedAt:now}},
    {entity:"novel_chapter",id:"other",rev:3,deleted:false,updated_at:now,fields:{projectId:p,title:"other",content:"other",wordCount:5,sortOrder:1,createdAt:now,updatedAt:now}},
  ]);
});
afterEach(async()=>{await closeDatabase()});

async function prepare(content="frozen 改稿",baseContent="original"){
  const connection=(await loadConnection())!;
  const signal=connectionSignal(),destination=novelDraftDestination(connection)!;
  const draft=await saveScopedNovelDraft(await readScopedNovelDraft(p,c),{title:"fixture chapter",content,savedAt:now,baseUpdatedAt:now,baseContent});
  const initial=await readScopedDraftReceipt(p,c);
  const receipt=await enqueueScopedDraftDelivery(draft,initial,{opId:"fixture-v2",sentAt:now+1});
  const round={connection,signal,mode:"full" as const,traceId:"0123456789abcdef"};
  return {round,receipt,destination};
}
function v1(destination:string|null,chapterId=c){
  return JSON.stringify({type:"create",patch:{projectId:p,chapterId,title:"legacy",content:"old",
    draftSavedAt:now-1,sentAt:now,baseUpdatedAt:now},...(destination?{destination}:{})});
}
async function row(opId:string,payload:string,state="pending",targetId=target){
  await getDatabase().runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at,state) VALUES(?,'novel_draft',?,0,?,?,?)",
    [opId,targetId,payload,now,state]);
}
async function conflict(opId:string,targetId=target){
  await getDatabase().runAsync("INSERT INTO sync_conflicts(op_id,entity,target_id,reason,server_json,created_at) VALUES(?,'novel_draft',?,'record_missing',NULL,?)",
    [opId,targetId,now]);
}

describe("v2 independent bridge preflight",()=>{
  it("background pull-only does not authorize a frozen push or change any row",async()=>{
    const {round,receipt}=await prepare(),before=await fixtureRows();
    expect(await planScopedDraftTransportCandidate({...round,mode:"pull_only"},receipt)).toEqual({status:"blocked",reason:"pull_only"});
    expect(await fixtureRows()).toEqual(before);
  });

  it.each(["pending","failed","conflict","held"])("current-source unresolved v1 %s cannot be silently displaced",async state=>{
    const {round,receipt,destination}=await prepare();
    await row("legacy-same",v1(destination),state);
    const before=await fixtureRows();
    expect(await planScopedDraftTransportCandidate(round,receipt)).toEqual({status:"blocked",reason:"legacy_queue"});
    expect(await fixtureRows()).toEqual(before);
    expect((await readScopedDraftReceipt(p,c)).receipt?.status).toBe("queued");
  });

  it.each(["unowned","broken","duplicate","orphan"] as const)("same physical target unknown %s is preserved and blocks activation",async kind=>{
    const {round,receipt,destination}=await prepare();
    if(kind==="unowned")await row("unknown",v1(null));
    if(kind==="broken")await row("broken",'{');
    if(kind==="duplicate")await row("duplicate",v1(novelDraftDestination(B)!).replace('{"type":','{"destination":'+JSON.stringify(destination)+',"type":'));
    if(kind==="orphan")await conflict("no-physical-owner");
    const before=await fixtureRows(),oldConflicts=await fixtureConflicts();
    expect(await planScopedDraftTransportCandidate(round,receipt)).toEqual({status:"blocked",reason:kind==="orphan"?"legacy_conflict":"legacy_queue"});
    expect(await fixtureRows()).toEqual(before);expect(await fixtureConflicts()).toEqual(oldConflicts);
  });

  it.each(["current","unknown","broken-root","duplicate-root","damaged-slot"] as const)("old raw receipt %s with no physical op is not proof of delivery or absence",async kind=>{
    const {round,receipt,destination}=await prepare();
    const record=JSON.stringify({projectId:p,chapterId:c,status:"pending",sentAt:now,
      ...(kind==="current"?{destination}:{})});
    const raw=kind==="broken-root"?'{':kind==="duplicate-root"?`{"p":{"c":${record}},"p":{}}`:
      kind==="damaged-slot"?'{"p":{"c":[1]}}':`{"p":{"c":${record},"future":{"counter":9007199254740993}}}`;
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,raw);
    const before=await fixtureRows();
    expect(await planScopedDraftTransportCandidate(round,receipt)).toEqual({status:"blocked",reason:"legacy_receipt"});
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(raw);
    expect(await fixtureRows()).toEqual(before);
  });

  it("unrelated v1 stays eligible; known foreign held and future envelopes stay byte-exact; wire size matches actual encryptEnvelope",async()=>{
    const {round,receipt,destination}=await prepare();
    const foreign=novelDraftDestination(B)!;
    await row("legacy-other",v1(destination,"other"),"pending","p:other");
    await row("legacy-foreign",v1(foreign),"held");
    await conflict("legacy-foreign");
    await row("future-protected",JSON.stringify({scopedDraftVersion:3,type:"create",destination,patch:{projectId:p,chapterId:c}}));
    const raw=`{"p":{"c":{"projectId":"p","chapterId":"c","destination":${JSON.stringify(foreign)},"future":9007199254740993}}}`;
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,raw);
    const before=await fixtureRows(),beforeConflicts=await fixtureConflicts();
    const plan=await planScopedDraftTransportCandidate(round,receipt);
    expect(plan.status).toBe("candidate");
    if(plan.status!=="candidate")throw Error("fixture preflight");
    expect(plan.candidate.op).toMatchObject({entity:"novel_draft",op_id:"fixture-v2",patch:{content:"frozen 改稿"}});
    expect(plan.candidate.op.patch).not.toHaveProperty("scopedDraftVersion");
    const exact=JSON.stringify(encryptEnvelope(await deriveSyncKey(token),AAD_PUSH,
      {device_id:A.deviceId,ops:[plan.candidate.op],traceId:round.traceId}));
    expect(plan.wireBytes).toBe(exact.length);
    expect(await buildPendingOps(round.connection)).toMatchObject([{op:{op_id:"legacy-other"}}]);
    expect(await fixtureRows()).toEqual(before);expect(await fixtureConflicts()).toEqual(beforeConflicts);
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(raw);
  });

  it("two individually allowed large Chinese fields may exceed encrypted 1MiB; preserve full snapshot instead of splitting",async()=>{
    const {round,receipt}=await prepare("中".repeat(180000),"文".repeat(180000));
    const old=await fixtureRows();
    expect(await planScopedDraftTransportCandidate(round,receipt)).toEqual({status:"blocked",reason:"payload_too_large"});
    expect(await fixtureRows()).toEqual(old);
    expect(await getSetting(scopedDraftOutcomeKey("fixture-v2"))).toBeNull();
  });

  it("re-pairing the same endpoint does not transfer old consent to the new full round",async()=>{
    const {round,receipt}=await prepare();
    const before=await fixtureRows();
    await saveConnection({token,meta:A});
    const newRound={...round,connection:(await loadConnection())!,signal:connectionSignal()};
    await expect(planScopedDraftTransportCandidate(newRound,receipt)).rejects.toMatchObject({code:"cancelled"});
    expect(await fixtureRows()).toEqual(before);
    expect(await getSetting(scopedDraftOutcomeKey("fixture-v2"))).toBeNull();
  });

  it.each(["ack","unknown"] as const)("claimed one-shot actual client %s leaves the DB FIFO before response and never starts a second request",async outcome=>{
    const {round,receipt,destination}=await prepare();
    await row("unrelated-legacy",v1(destination,"other"),"pending","p:other");
    const plan=await planScopedDraftTransportCandidate(round,receipt);
    if(plan.status!=="candidate")throw Error("fixture preflight");
    const before=await fixtureRows(),key=await deriveSyncKey(token);
    const received:Op[]=[];
    let reply!:(response:Awaited<ReturnType<FetchLike>>)=>void;
    const response=new Promise<Awaited<ReturnType<FetchLike>>>(resolve=>{reply=resolve});
    // Direct synchronous entry fixture: no second local-connection FIFO and
    // no real network, socket or native transport; defer only the response.
    const fetchImpl:FetchLike=(url,init)=>{
      expect(url).toBe(A.baseUrl+"/v1/ops");
      expect(init.body!.length).toBe(plan.wireBytes);
      const request=decryptEnvelope(key,AAD_PUSH,JSON.parse(init.body!)) as {device_id:string;ops:Op[];traceId:string};
      expect(request).toEqual({device_id:A.deviceId,ops:[plan.candidate.op],traceId:round.traceId});
      received.push(request.ops[0]);return response;
    };
    const directRoundClient=createSyncClient({baseUrl:A.baseUrl,token,deviceId:A.deviceId,syncKey:key,fetchImpl});
    try{
      const started=await startScopedDraftTransportCandidate(plan,directRoundClient,{claimId:"fixture-claim",claimedAt:now+2});
      if(started.status!=="started")throw Error("fixture dispatch");
      expect(started.dispatch).toMatchObject({invoked:true,invocationRecorded:true});
      expect(received).toEqual([plan.candidate.op]);
      expect(await fixtureRows()).toEqual(before);
      expect((await readScopedDraftReceipt(p,c)).retryState).toBe("awaiting-confirmation");
      expect(await getSetting(scopedDraftOutcomeKey(plan.candidate.op.op_id))).toBeNull();
      await expect(startScopedDraftTransportCandidate(plan,directRoundClient,{claimId:"second-claim",claimedAt:now+3})).rejects.toThrow();
      const settling=settleStartedScopedDraftCandidate(started);
      const result=outcome==="ack"?{ack:[plan.candidate.op.op_id],conflicts:[]}:null;
      reply(result ? {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PUSH,result)}
        : {ok:false,status:500,json:async()=>null});
      if(outcome==="ack"){
        expect(await settling).toMatchObject({status:"settled",receipt:{receipt:{status:"delivered",opId:plan.candidate.op.op_id}}});
        expect(await fixtureRows()).toEqual(before.filter(row=> (row as {op_id:string}).op_id!=="fixture-v2"));
        expect((await readScopedDraftReceipt(p,c)).receipt?.status).toBe("delivered");
      }else{
        await expect(settling).rejects.toThrow();
        expect(await fixtureRows()).toEqual(before);
        expect((await readScopedDraftReceipt(p,c)).retryState).toBe("awaiting-confirmation");
        expect(await getSetting(scopedDraftOutcomeKey(plan.candidate.op.op_id))).toBeNull();
        await expect(planScopedDraftTransportCandidate(round,receipt)).rejects.toThrow();
      }
      expect(received).toEqual([plan.candidate.op]);
    }finally{directRoundClient.cancel()}
  });

  it("a v1 row committed between planning and starting blocks the actual client call without changing consent",async()=>{
    const {round,receipt,destination}=await prepare();
    const plan=await planScopedDraftTransportCandidate(round,receipt);
    if(plan.status!=="candidate")throw Error("fixture preflight");
    await row("new-legacy",v1(destination));
    const before=await fixtureRows();let calls=0;
    const directRoundClient={
      push:async()=>{calls+=1;throw Error("unexpected client call");},
    };
    expect(await startScopedDraftTransportCandidate(plan,directRoundClient,{claimId:"candidate-claim",claimedAt:now+2}))
      .toEqual({status:"blocked",reason:"legacy_queue"});
    expect(calls).toBe(0);expect(await fixtureRows()).toEqual(before);
    expect((await readScopedDraftReceipt(p,c)).retryState).toBe("sendable");
  });

  it("exact-response adapter never accepts empty/foreign/duplicate/overlap; real later ACK settles only original frozen row",async()=>{
    const {round,receipt,destination}=await prepare();
    const plan=await planScopedDraftTransportCandidate(round,receipt);
    if(plan.status!=="candidate")throw Error("fixture preflight");
    const before=await fixtureRows(),id=plan.candidate.op.op_id;
    for(const result of [
      {ack:[],conflicts:[]},
      {ack:["unknown-id"],conflicts:[]},
      {ack:[id,id],conflicts:[]},
      {ack:[id],conflicts:[{op_id:id,reason:"invalid_patch" as const,server_record:null}]},
    ]){
      await expect(settleScopedDraftTransportCandidate(plan,result)).rejects.toMatchObject({code:"sync_receipt_mismatch"});
      expect(await fixtureRows()).toEqual(before);
      expect(await getSetting(scopedDraftOutcomeKey(id))).toBeNull();
    }
    // The missing production v1/v2 exclusion gate is deliberately not
    // hidden here. If a v1 row appears AFTER a send, do not discard the
    // authenticated result of the actual earlier v2 operation.
    await row("late-legacy",v1(destination));
    expect(await settleScopedDraftTransportCandidate(plan,{ack:[id],conflicts:[]})).toMatchObject({
      status:"settled",receipt:{receipt:{opId:id,status:"delivered"}},
    });
    expect(await fixtureRows()).toMatchObject([{op_id:"late-legacy",state:"pending"}]);
    expect(await buildPendingOps()).toMatchObject([{op:{op_id:"late-legacy"}}]);
    expect(await getDatabase().getFirstAsync("SELECT content FROM novel_chapters WHERE id=?",[c])).toEqual({content:"original"});
  });
});
