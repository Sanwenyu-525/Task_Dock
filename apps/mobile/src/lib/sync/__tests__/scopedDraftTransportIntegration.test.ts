// Candidate-only transport integration: actual isolated SQLite, real mobile
// client and encrypted protocol. The fixture endpoint is in-process, never a
// real computer, phone, network port or production scheduler. No v2 activation.
import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {createSyncClient,type FetchLike} from "../client";
import {AAD_PUSH,decryptEnvelope,deriveSyncKey,encryptEnvelope} from "../crypto";
import {novelDraftDestination} from "../novelDraftDestination";
import type {Op,PushResult} from "../protocol";
import {closeDatabase,getDatabase,openDatabase} from "../../../db/database";
import {getSetting,setSetting} from "../../../db/kv";
import {connectionSignal,loadConnection,saveConnection} from "../../../db/syncConnection";
import {applyPullChanges,buildPendingOps} from "../../../db/sync";
import {createNovelCompanionScope,getNovelCompanionSnapshot,NOVEL_DRAFT_OUTBOX_KEY} from "../../../db/novels";
import {planScopedDraftTransportCandidate,settleScopedDraftTransportCandidate} from "../scopedDraftTransportCandidate";
import {readScopedNovelDraft,saveScopedNovelDraft} from "../../../db/novelScopedDrafts";
import {enqueueScopedDraftDelivery,listScopedDraftDeliveryArchive,prepareScopedDraftDeliveryArchiveExport,
  readScopedDraftReceipt,readScopedDraftTransport,settleScopedDraftDelivery,scopedDraftConsentKey,
  scopedDraftOutcomeKey,scopedDraftStopKey,stopScopedDraftRetry,claimAndStartScopedDraftDispatch,settleScopedDraftDispatch,
  scopedDraftDispatchKey,scopedDraftInvokedKey,type ScopedDraftReceiptSnapshot} from "../../../db/novelScopedDraftOutbox";

const p="fixture-novel",c="fixture-chapter",now=1766000000000,secret="a".repeat(64);
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"synthetic A",deviceId:"fixture-a",
  platform:"android",instanceId:"instance-a",fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"synthetic B",deviceId:"fixture-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const issue="real-review-id",other="different-chapter-issue";
const companion=(description:string)=>JSON.stringify({version:1,projectId:p,generatedAt:now,reviewIssues:[
  {id:issue,projectId:p,chapterId:c,title:"Continuity",description,status:"open",updatedAt:now},
  {id:other,projectId:p,chapterId:"another-chapter",title:"Other",description:"Not selected",status:"open",updatedAt:now},
]});
async function pair(meta=A){
  await saveConnection({token:secret,meta});
  await applyPullChanges([
    {entity:"novel_project",id:p,rev:1,deleted:false,updated_at:now,fields:{name:meta.serverName,status:"active",createdAt:now,updatedAt:now}},
    {entity:"novel_chapter",id:c,rev:2,deleted:false,updated_at:now,fields:{projectId:p,title:"Chapter",content:"original desktop",wordCount:16,sortOrder:0,createdAt:now,updatedAt:now}},
    {entity:"novel_companion",id:p,rev:3,deleted:false,updated_at:now,fields:{payload:companion("original review evidence"),generatedAt:now}},
  ]);
}
async function review(){
  const connection=await loadConnection(),snapshot=await getNovelCompanionSnapshot(p);
  const scope=createNovelCompanionScope(p,snapshot,connection,novelDraftDestination(connection),connectionSignal());
  if(!scope)throw Error("missing actual isolated review source");
  return {scope,issueIds:[issue]};
}
async function save(content:string,at=now){return saveScopedNovelDraft(await readScopedNovelDraft(p,c),{title:"Chapter",content,savedAt:at,baseUpdatedAt:now,baseContent:"original desktop"});}
const rows=()=>getDatabase().getAllAsync<{op_id:string;payload:string;state:string}>("SELECT * FROM outbox ORDER BY op_id");
const legacyKey="novel.editDrafts.v1",legacyRaw='{"fixture-novel":{"fixture-chapter":{"title":"old unknown","content":"do not adopt","savedAt":1,"future":9007199254740993}}}';
async function seedLegacy(){
  const destination=novelDraftDestination(await loadConnection())!,db=getDatabase();
  const patch={projectId:p,chapterId:c,title:"Legacy",content:"known legacy pending",draftSavedAt:now-2,sentAt:now-1,baseUpdatedAt:now};
  for(const [id,payload,state] of [
    ["legacy-wire",JSON.stringify({type:"create",patch,destination}),"pending"],
    ["legacy-held",JSON.stringify({type:"create",patch:{...patch,content:"previous held version"},destination}),"held"],
    ["legacy-unknown",JSON.stringify({type:"create",patch:{...patch,content:"unknown owner"}}),"pending"],
    ["other-version",JSON.stringify({type:"create",patch:{...patch,content:"unsupported version"},destination,scopedDraftVersion:3}),"pending"],
  ] as const){
    await db.runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,state,created_at) VALUES(?,'novel_draft',?,0,?,?,?)",[id,p+":"+c,payload,state,now-1]);
  }
  await setSetting(legacyKey,legacyRaw);
}

/** Production integration boundary candidate: a source-specific receipt cannot
 * become a general PendingOp group; only its single immutable wire Op goes to
 * the already authenticated client. No automatic scheduler is enabled here. */
async function oneFrozenRound(receipt:ScopedDraftReceiptSnapshot,client:ReturnType<typeof createSyncClient>){
  const candidate=await readScopedDraftTransport(receipt);
  const response=await client.push([candidate.op]);
  return {candidate,result:await settleScopedDraftDelivery(candidate,response)};
}
function fixtureEndpoint(key:Uint8Array,respond:(op:Op)=>Promise<PushResult>|PushResult){
  const received:Op[]=[],wireLengths:number[]=[];
  const fetchImpl:FetchLike=async(url,init)=>{
    expect(url).toBe(A.baseUrl+"/v1/ops");expect(init.method).toBe("POST");expect(init.headers?.Authorization).toBe("Bearer "+secret);
    wireLengths.push(init.body!.length); // encrypted envelope is ASCII JSON/base64
    const ciphertext=JSON.parse(init.body!);
    expect(JSON.stringify(ciphertext)).not.toContain("original review evidence");
    const body=decryptEnvelope(key,AAD_PUSH,ciphertext) as {device_id:string;ops:Op[]};
    expect(body.device_id).toBe(A.deviceId);expect(body.ops).toHaveLength(1);
    const op=body.ops[0];received.push(op);
    return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PUSH,await respond(op))};
  };
  return {received,wireLengths,client:createSyncClient({baseUrl:A.baseUrl,token:secret,deviceId:A.deviceId,syncKey:key,fetchImpl})};
}

beforeEach(async()=>{await closeDatabase();await openDatabase()});
afterEach(async()=>{await closeDatabase()});

describe("v2 separate transport lifecycle candidate",()=>{
  it("actual encryption + client exact frozen retry retains review proof, and legacy groups/unknown/held remain untouched",async()=>{
    await pair(A);await seedLegacy();const baseline=await rows();
    const selected=await review(),draft=await save("frozen revision one"),empty=await readScopedDraftReceipt(p,c);
    const receipt=await enqueueScopedDraftDelivery(draft,empty,{opId:"v2-fixture",sentAt:now+1,review:selected});
    const proof=(JSON.parse((await getSetting(scopedDraftConsentKey("v2-fixture")))!)).reviewProof;
    expect(proof).toMatchObject({generatedAt:now,snapshotToken:expect.stringMatching(/^[a-f0-9]{64}$/),issues:[{id:issue,versionToken:expect.stringMatching(/^[a-f0-9]{64}$/)}]});
    const legacy=await buildPendingOps();
    expect(legacy).toMatchObject([{outboxOpIds:["legacy-wire"],op:{op_id:"legacy-wire",patch:{content:"known legacy pending"}}}]);
    const key=await deriveSyncKey(secret),remote=new Map<string,Op>();let responseLost=true;
    const {client,received}=fixtureEndpoint(key,op=>{
      const prior=remote.get(op.op_id);
      if(prior)expect(op).toEqual(prior);else remote.set(op.op_id,op);
      if(responseLost){responseLost=false;return {ack:[],conflicts:[]};}
      return {ack:[op.op_id],conflicts:[]};
    });
    try{
      const initial=(await oneFrozenRound(receipt,client));
      expect(initial.result).toEqual({status:"unconfirmed"});
      expect(initial.candidate.op.patch).toMatchObject({content:"frozen revision one",reviewIssueIds:[issue]});
      expect(initial.candidate.op.patch).not.toHaveProperty("reviewProof");
      expect(initial.candidate.op.patch).not.toHaveProperty("destination");
      expect(initial.candidate.op.patch).not.toHaveProperty("pairingId");
      expect(Object.isFrozen(initial.candidate.op.patch.reviewIssueIds)).toBe(true);
      expect(await getSetting(scopedDraftOutcomeKey("v2-fixture"))).toBeNull();
      await save("later editable revision",now+4);
      // Real pull updates the review at the SAME generatedAt. Exact source
      // snapshot identity, not a timestamp or the issue ID alone, controls consent.
      await applyPullChanges([{entity:"novel_companion",id:p,rev:9,deleted:false,updated_at:now+9,fields:{payload:companion("changed review evidence"),generatedAt:now}}]);
      const retry=await enqueueScopedDraftDelivery(draft,empty,{opId:"v2-fixture",sentAt:now+1,review:selected});
      expect(retry.versionToken).toBe(receipt.versionToken);
      await expect(enqueueScopedDraftDelivery(draft,empty,{opId:"v2-fixture",sentAt:now+1,review:await review()})).rejects.toThrow();
      const acked=await oneFrozenRound(receipt,client);
      expect(acked.result).toMatchObject({status:"settled",receipt:{receipt:{status:"delivered"}}});
      expect(received).toEqual([initial.candidate.op,initial.candidate.op]);expect(remote.size).toBe(1);
      expect(await rows()).toEqual(baseline);expect(await getSetting(legacyKey)).toBe(legacyRaw);
      expect((await readScopedNovelDraft(p,c)).draft?.content).toBe("later editable revision");
      expect((await getDatabase().getFirstAsync("SELECT content FROM novel_chapters WHERE id=?",[c]))).toEqual({content:"original desktop"});
      const archive=await listScopedDraftDeliveryArchive();const selection={...archive.entries[0],sourceSignal:archive.sourceSignal};
      expect(await prepareScopedDraftDeliveryArchiveExport(selection,"text")).toMatchObject({status:"ready",entry:{status:"confirmed-delivered"},text:"frozen revision one"});
      await expect(readScopedDraftTransport({...selection,receipt:null} as unknown as ScopedDraftReceiptSnapshot)).rejects.toThrow();
      expect(received).toHaveLength(2);
      if(acked.result.status!=="settled")throw Error("missing actual ACK fixture");
      const currentDraft=await readScopedNovelDraft(p,c);
      await expect(enqueueScopedDraftDelivery(currentDraft,acked.result.receipt,{opId:"no-review",sentAt:now+5})).rejects.toThrow();
      await expect(enqueueScopedDraftDelivery(currentDraft,acked.result.receipt,{opId:"stale-review",sentAt:now+5,review:selected})).rejects.toThrow();
      const fresh=await enqueueScopedDraftDelivery(currentDraft,acked.result.receipt,{opId:"fresh-review",sentAt:now+5,review:await review()});
      expect((await readScopedDraftTransport(fresh)).op.patch.reviewIssueIds).toEqual([issue]);
      const freshProof=JSON.parse((await getSetting(scopedDraftConsentKey("fresh-review")))!).reviewProof;
      expect(freshProof.snapshotToken).not.toBe(proof.snapshotToken);expect(freshProof.issues[0].versionToken).not.toBe(proof.issues[0].versionToken);
      expect((await rows()).filter(row=>row.op_id!=="fresh-review")).toEqual(baseline);
    }finally{client.cancel()}
  });
  it("foreign review identity or invalid transport characters fail before queue; old pairing cannot settle an in-flight encrypted ACK",async()=>{
    await pair(A);await seedLegacy();const before=await rows(),selected=await review();
    const draft=await save("draft"),empty=await readScopedDraftReceipt(p,c);
    await expect(enqueueScopedDraftDelivery(draft,empty,{opId:"wrong-issue",sentAt:now+1,review:{...selected,issueIds:[other]}})).rejects.toThrow();
    await expect(enqueueScopedDraftDelivery(draft,empty,{opId:"duplicates",sentAt:now+1,review:{...selected,issueIds:[issue,issue]}})).rejects.toThrow();
    const invalid=await save("local\0private",now+2);
    await expect(enqueueScopedDraftDelivery(invalid,empty,{opId:"invalid-wire",sentAt:now+3})).rejects.toThrow("无法发送的字符");
    expect(await rows()).toEqual(before);expect((await readScopedNovelDraft(p,c)).draft?.content).toBe("local\0private");
    const fresh=await save("valid old A body",now+4),receipt=await enqueueScopedDraftDelivery(fresh,empty,{opId:"stale-generation",sentAt:now+5,review:selected});
    const original=(await rows()).find(row=>row.op_id==="stale-generation");
    const key=await deriveSyncKey(secret);
    const candidate=await readScopedDraftTransport(receipt);
    const {client}=fixtureEndpoint(key,async op=>{await saveConnection({token:secret,meta:B});return {ack:[op.op_id],conflicts:[]};});
    try{
      const response=await client.push([candidate.op]);
      await expect(settleScopedDraftDelivery(candidate,response)).rejects.toMatchObject({code:"cancelled"});
      expect((await rows()).find(row=>row.op_id==="stale-generation")).toEqual(original);
      expect(await getSetting(scopedDraftOutcomeKey("stale-generation"))).toBeNull();
      const archive=await listScopedDraftDeliveryArchive();
      expect(archive.entries).toMatchObject([{opId:"stale-generation",status:"awaiting-confirmation"}]);
      expect(await getSetting(legacyKey)).toBe(legacyRaw);
    }finally{client.cancel()}
  });
});

async function authenticatedRound(){const connection=await loadConnection();if(!connection)throw Error("missing synthetic pairing");return {mode:"full" as const,signal:connectionSignal(),connection};}

it("actual candidate bridge blocks same-target legacy evidence without reaching the client",async()=>{
  await pair(A);await seedLegacy();
  const manuscript=await save("candidate blocked manuscript"),receipt=await enqueueScopedDraftDelivery(manuscript,await readScopedDraftReceipt(p,c),{opId:"guarded-v2",sentAt:now+1});
  const round=await authenticatedRound(),before=await rows();
  expect(await planScopedDraftTransportCandidate({...round,mode:"pull_only"},receipt)).toEqual({status:"blocked",reason:"pull_only"});
  expect(await planScopedDraftTransportCandidate(round,receipt)).toEqual({status:"blocked",reason:"legacy_queue"});
  expect(await rows()).toEqual(before);
  expect(await getSetting(scopedDraftOutcomeKey("guarded-v2"))).toBeNull();
  // Separate synthetic scenario: a legacy saved receipt exists even when its
  // physical send row is missing. Do not interpret that as ACK or absence.
  const db=getDatabase();await db.runAsync("DELETE FROM outbox WHERE op_id IN ('legacy-wire','legacy-held','legacy-unknown')");
  const unknownLegacy=JSON.stringify({[p]:{[c]:{title:"legacy receipt",content:"private unknown",draftSavedAt:now-2,sentAt:now-1}}});
  await setSetting(NOVEL_DRAFT_OUTBOX_KEY,unknownLegacy);
  const remaining=await rows();
  expect(await planScopedDraftTransportCandidate(round,receipt)).toEqual({status:"blocked",reason:"legacy_receipt"});
  expect(await rows()).toEqual(remaining);expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(unknownLegacy);
});

it("actual candidate plan + real encrypted client validates exactly one ACK and does not consume other-target/foreign history",async()=>{
  await pair(A);const db=getDatabase(),destination=novelDraftDestination(await loadConnection())!;
  const foreign=novelDraftDestination(B)!;
  await applyPullChanges([{entity:"novel_chapter",id:"legacy-other",rev:4,deleted:false,updated_at:now,fields:{projectId:p,title:"Other chapter",content:"other original",wordCount:13,sortOrder:1,createdAt:now,updatedAt:now}}]);
  for(const [id,chapterId,owner,state] of [["legacy-other","legacy-other",destination,"pending"],["legacy-foreign",c,foreign,"held"]] as const){
    const payload=JSON.stringify({type:"create",destination:owner,patch:{projectId:p,chapterId,title:"Old manuscript",content:"keep this legacy version",draftSavedAt:now-2,sentAt:now-1,baseUpdatedAt:now}});
    await db.runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,state,created_at) VALUES(?,'novel_draft',?,0,?,?,?)",[id,p+":"+chapterId,payload,state,now-1]);
  }
  const baseline=await rows();
  const oldReceipt=JSON.stringify({[p]:{[c]:{projectId:p,chapterId:c,destination:foreign,held:true,title:"Old foreign",content:"keep foreign receipt",draftSavedAt:now-2,sentAt:now-1}}});
  await setSetting(NOVEL_DRAFT_OUTBOX_KEY,oldReceipt);
  const draft=await save("guard-approved manuscript"),receipt=await enqueueScopedDraftDelivery(draft,await readScopedDraftReceipt(p,c),{opId:"real-plan-v2",sentAt:now+1,review:await review()});
  const round=await authenticatedRound();
  const plan=await planScopedDraftTransportCandidate(round,receipt);
  if(plan.status!=="candidate")throw Error("healthy selected v2 candidate unexpectedly blocked");
  expect((await buildPendingOps()).map(item=>item.op.op_id)).toEqual(["legacy-other"]);
  expect(plan.candidate.op.patch.reviewIssueIds).toEqual([issue]);
  const frozen=await rows();const key=await deriveSyncKey(secret);let count=0;
  const {client,received,wireLengths}=fixtureEndpoint(key,op=>{
    count++;if(count===1)return {ack:[],conflicts:[]};
    if(count===2)return {ack:["not-this-operation"],conflicts:[]};
    return {ack:[op.op_id],conflicts:[]};
  });
  try{
    for(let i=0;i<2;i++){
      const response=await client.push([plan.candidate.op]);
      await expect(settleScopedDraftTransportCandidate(plan,response)).rejects.toMatchObject({code:"sync_receipt_mismatch"});
      expect(await rows()).toEqual(frozen);expect(await getSetting(scopedDraftOutcomeKey("real-plan-v2"))).toBeNull();
      expect((await readScopedDraftReceipt(p,c)).versionToken).toBe(receipt.versionToken);
    }
    const exact=await client.push([plan.candidate.op]);
    expect(await settleScopedDraftTransportCandidate(plan,exact)).toMatchObject({status:"settled",receipt:{receipt:{status:"delivered"}}});
    expect(received).toEqual([plan.candidate.op,plan.candidate.op,plan.candidate.op]);
    expect(wireLengths).toEqual([plan.wireBytes,plan.wireBytes,plan.wireBytes]);
    expect(await rows()).toEqual(baseline);expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(oldReceipt);
    expect((await getDatabase().getFirstAsync("SELECT content FROM novel_chapters WHERE id=?",[c]))).toEqual({content:"original desktop"});
  }finally{client.cancel()}
});

it("real candidate already in authenticated encrypted send receives exact ACK after user stops local retries",async()=>{
  await pair(A);
  const draft=await save("exact in-flight manuscript"),receipt=await enqueueScopedDraftDelivery(draft,await readScopedDraftReceipt(p,c),{opId:"stopped-in-flight",sentAt:now+1});
  const round=await authenticatedRound(),plan=await planScopedDraftTransportCandidate(round,receipt);
  if(plan.status!=="candidate")throw Error("missing candidate");
  const key=await deriveSyncKey(secret);
  const {client,received}=fixtureEndpoint(key,async op=>{
    // Endpoint fixture has decrypted the exact request; the client has sent
    // it before the local stop. This is not permission for a fresh network call.
    const stopped=await stopScopedDraftRetry(receipt,now+2);
    expect(stopped.retryState).toBe("stopped");
    await expect(planScopedDraftTransportCandidate(round,stopped)).rejects.toMatchObject({kind:"validation"});
    expect(await getSetting(scopedDraftOutcomeKey("stopped-in-flight"))).toBeNull();
    return {ack:[op.op_id],conflicts:[]};
  });
  try{
    const started=await claimAndStartScopedDraftDispatch(plan.candidate,{claimId:"one-real-fixture-invocation",claimedAt:now+2},
      op=>client.push([op],{singleAttempt:true}));
    expect(started).toMatchObject({invoked:true,invocationRecorded:true});
    expect(await settleScopedDraftDispatch(started)).toMatchObject({status:"settled",receipt:{retryState:"settled",stoppedAt:now+2,dispatchState:"invoke-observed",receipt:{status:"delivered"}}});
    expect(await getSetting(scopedDraftDispatchKey("stopped-in-flight"))).not.toBeNull();
    expect(await getSetting(scopedDraftInvokedKey("stopped-in-flight"))).not.toBeNull();
    expect(received).toEqual([plan.candidate.op]); // one actual fixture call; no retry
    expect(await getSetting(scopedDraftStopKey("stopped-in-flight"))).not.toBeNull();
    expect(await rows()).toEqual([]);
    expect((await readScopedNovelDraft(p,c)).draft?.content).toBe("exact in-flight manuscript");
    expect(await getDatabase().getFirstAsync("SELECT content FROM novel_chapters WHERE id=?",[c])).toEqual({content:"original desktop"});
  }finally{client.cancel();}
});
