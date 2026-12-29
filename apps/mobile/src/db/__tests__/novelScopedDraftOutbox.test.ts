// Real isolated SQLite only, all outbox rows inserted by the test fixture.
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { closeDatabase,getDatabase,openDatabase } from "../database";
import { getSetting,setSetting } from "../kv";
import { applyPullChanges, buildPendingOps } from "../sync";
import { saveConnection } from "../syncConnection";
import { readScopedNovelDraft,saveScopedNovelDraft,withScopedDraft,type ScopedNovelDraftSnapshot } from "../novelScopedDrafts";
import { readScopedDraftReceipt,prepareScopedDraftDeliveryInTransaction,settleScopedDraftReceiptInTransaction,
  scopedDraftConsentKey,scopedDraftReceiptKey,scopedDraftOutcomeKey,scopedDraftStopKey,stopScopedDraftRetry,enqueueScopedDraftDelivery,readScopedDraftTransport,
  scopedDraftDispatchKey,scopedDraftInvokedKey,claimAndStartScopedDraftDispatch,settleScopedDraftDispatch,
  settleScopedDraftDelivery,readScopedDraftDeliveryOutcome,listScopedDraftDeliveryArchive,readScopedDraftDeliveryArchive,prepareScopedDraftDeliveryArchiveExport,
  type ScopedDraftReceiptSnapshot,type ScopedDraftTransportRow } from "../novelScopedDraftOutbox";
import type { SQLiteDatabase } from "expo-sqlite";

const p="shared-project",c="shared-chapter",now=1766000000000;
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",deviceId:"dev-a",
  platform:"android",instanceId:"instance-a",fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const legacyKey="novel.draftOutbox.v1",legacyRaw='{"shared-project":{"shared-chapter":{"content":"unknown legacy","future":9007199254740993,"held":true}}}';
async function pair(meta:typeof A){
  await saveConnection({token:"a".repeat(64),meta});
  await applyPullChanges([
    {entity:"novel_project",id:p,rev:1,deleted:false,updated_at:now,fields:{name:meta.serverName,status:"active",createdAt:now,updatedAt:now}},
    {entity:"novel_chapter",id:c,rev:2,deleted:false,updated_at:now,fields:{projectId:p,volumeId:null,title:"chapter",content:meta.serverName+" original",wordCount:10,sortOrder:0,createdAt:now,updatedAt:now}},
  ]);
}
async function save(content:string,at=now){
  return saveScopedNovelDraft(await readScopedNovelDraft(p,c),{title:"chapter",content,savedAt:at,baseUpdatedAt:now,baseContent:"base"});
}
async function insert(db:SQLiteDatabase,row:ScopedDraftTransportRow,payload=row.payload){
  await db.runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at) VALUES(?,?,?,?,?,?)",
    [row.opId,row.entity,row.targetId,row.baseRev,payload,row.createdAt]);
}
async function queue(draft:ScopedNovelDraftSnapshot,receipt:ScopedDraftReceiptSnapshot,opId:string,mode:"exact"|"missing"|"wrong"|"prepare"="exact",sentAt=now+1){
  return withScopedDraft(p,c,draft.sourceSignal,true,async(db,identity,context,key)=>{
    const prepared=await prepareScopedDraftDeliveryInTransaction(db,identity,context,key,draft,receipt,{opId,sentAt});
    if(mode==="prepare")return null;
    if(mode!=="missing")await insert(db,prepared.row,mode==="wrong"?"wrong":prepared.row.payload);
    return prepared.recordQueued();
  });
}
async function settle(r:ScopedDraftReceiptSnapshot,opId:string,status:"delivered"|"conflict"){
  return withScopedDraft(p,c,r.sourceSignal,true,async(db,identity,context)=>{
    const result=await settleScopedDraftReceiptInTransaction(db,identity,context,r,{opId,status});
    // This is a synthetic authoritative result fixture only, never a live push.
    if(status==="delivered") await db.runAsync("DELETE FROM outbox WHERE op_id=?",[opId]);
    else await db.runAsync("UPDATE outbox SET state='conflict' WHERE op_id=?",[opId]);
    return result;
  });
}
const rows=()=>getDatabase().getAllAsync("SELECT * FROM outbox ORDER BY op_id");
beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{await closeDatabase();});

describe("isolated explicit scoped draft consent",()=>{
  it("prepare is read-only; absent or wrong row cannot claim a queued receipt",async()=>{
    await pair(A);const draft=await save("A private"),empty=await readScopedDraftReceipt(p,c);
    await queue(draft,empty,"prepare","prepare");expect(await rows()).toEqual([]);
    expect(await getSetting(scopedDraftReceiptKey(empty))).toBeNull();
    for(const mode of ["missing","wrong"] as const){
      await expect(queue(draft,empty,mode,mode)).rejects.toMatchObject({kind:"conflict"});
      expect(await rows()).toEqual([]);expect(await getSetting(scopedDraftConsentKey(mode))).toBeNull();
      expect(await getSetting(scopedDraftReceiptKey(empty))).toBeNull();
    }
  });
  it("explicit queue freezes actual saved draft, exact receipt and consent; no duplicate",async()=>{
    await pair(A);const draft=await save("A private"),empty=await readScopedDraftReceipt(p,c);
    const result=(await queue(draft,empty,"a"))!;
    expect(result.receipt).toMatchObject({opId:"a",status:"queued",draftVersionToken:draft.versionToken});
    expect((await readScopedDraftReceipt(p,c)).versionToken).toBe(result.versionToken);
    const before=await rows(),consent=await getSetting(scopedDraftConsentKey("a"));
    expect(consent).toContain("A private");
    const newDraft=await save("new",now+2);
    await expect(queue(newDraft,empty,"stale-receipt")).rejects.toMatchObject({kind:"conflict"});
    await expect(queue(newDraft,result,"duplicate", "exact",now+3)).rejects.toMatchObject({kind:"conflict"});
    expect(await rows()).toEqual(before);expect(await getSetting(scopedDraftConsentKey("a"))).toBe(consent);
  });
  it("old source, pairing generations and v1 unknown bytes remain independent",async()=>{
    await setSetting(legacyKey,legacyRaw);await pair(A);
    const a=await save("A private"),ar=(await queue(a,await readScopedDraftReceipt(p,c),"a"))!;
    const oldConsent=await getSetting(scopedDraftConsentKey("a")),oldReceipt=await getSetting(scopedDraftReceiptKey(ar));
    await pair(B);const b=await save("B private"),br=await readScopedDraftReceipt(p,c);
    expect(br.receipt).toBeNull();
    await expect(queue(a,ar,"late-a")).rejects.toMatchObject({code:"cancelled"});
    await queue(b,br,"b");
    expect(await getSetting(scopedDraftConsentKey("a"))).toBe(oldConsent);
    expect(await getSetting(scopedDraftReceiptKey(ar))).toBe(oldReceipt);
    await pair(A);const again=await readScopedDraftReceipt(p,c);
    expect(again.pairingId).not.toBe(ar.pairingId);expect(again.receipt).toBeNull();
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
    expect((await rows()).length).toBe(2);
  });
  it("stale draft, malformed receipt and frozen consent tamper fail closed",async()=>{
    await pair(A);const old=await save("old"),empty=await readScopedDraftReceipt(p,c),draft=await save("new",now+2);
    await expect(queue(old,empty,"stale")).rejects.toMatchObject({kind:"conflict"});
    const r=(await queue(draft,empty,"a","exact",now+3))!,key=scopedDraftConsentKey("a");
    const consent=await getSetting(key);await setSetting(key,consent!.replace("new","bad"));
    await expect(readScopedDraftReceipt(p,c)).rejects.toMatchObject({kind:"storage"});
    await expect(settle(r,"a","delivered")).rejects.toMatchObject({kind:"storage"});
    expect((await rows()).length).toBe(1);
    await setSetting(key,consent!);const receiptKey=scopedDraftReceiptKey(r),original=await getSetting(receiptKey);
    await setSetting(receiptKey,'{"unknown":1}');
    await expect(readScopedDraftReceipt(p,c)).rejects.toMatchObject({kind:"storage"});
    expect(await getSetting(receiptKey)).toBe('{"unknown":1}');await setSetting(receiptKey,original!);
  });
  it("only exact pending op and receipt can receive explicit synthetic authoritative outcome",async()=>{
    await pair(A);const draft=await save("A private"),empty=await readScopedDraftReceipt(p,c),r=(await queue(draft,empty,"a"))!;
    await expect(settle(r,"wrong","delivered")).rejects.toMatchObject({kind:"conflict"});
    expect((await readScopedDraftReceipt(p,c)).receipt?.status).toBe("queued");
    const done=await settle(r,"a","delivered");
    expect(done.receipt?.status).toBe("delivered");
    // The low-level fixture only wrote a synthetic status, not a real
    // immutable outcome. The user-facing verified read must refuse it.
    await expect(readScopedDraftReceipt(p,c)).rejects.toMatchObject({kind:"storage"});
    await expect(readScopedDraftDeliveryOutcome(done)).rejects.toMatchObject({kind:"storage"});
    expect((await listScopedDraftDeliveryArchive()).entries).toMatchObject([{opId:"a",status:"unverified"}]);
    await expect(settle(r,"a","conflict")).rejects.toMatchObject({kind:"conflict"});
    expect(await rows()).toEqual([]);expect(await getSetting(scopedDraftConsentKey("a"))).not.toBeNull();
    const next=(await queue(await save("next",now+2),done,"b","exact",now+3))!;
    expect((await settle(next,"b","conflict")).receipt?.status).toBe("conflict");
    await expect(readScopedDraftReceipt(p,c)).rejects.toMatchObject({kind:"storage"});
    // a's superseded bare synthetic consent has no queue/receipt/outcome
    // corroboration left. Keep the bytes but do not attribute it to a source.
    expect(await listScopedDraftDeliveryArchive()).toMatchObject({entries:[{opId:"b",status:"unverified"}],unreadableCount:1});
  });
  it("archived root cannot authorize a new queue even with a saved draft",async()=>{
    await pair(A);const draft=await save("A private"),empty=await readScopedDraftReceipt(p,c);
    await getDatabase().runAsync("UPDATE novel_projects SET status='archived' WHERE id=?",[p]);
    await expect(queue(draft,empty,"a")).rejects.toMatchObject({kind:"conflict"});
    expect(await rows()).toEqual([]);
    expect(await getSetting(scopedDraftReceiptKey(empty))).toBeNull();
  });
  it("receipt persistence failure rolls back synthetic row and consent; legacy held rows untouched",async()=>{
    await pair(A);const db=getDatabase(),draft=await save("A private"),empty=await readScopedDraftReceipt(p,c);
    await db.runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at,state) VALUES('held','novel_draft',?,0,'old',?,'held')",[p+":"+c,now]);
    const before=await rows();
    await db.execAsync("CREATE TRIGGER fail_scoped_receipt BEFORE INSERT ON kv WHEN NEW.key LIKE 'novel.draftReceipt.v2:%' BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END;");
    await expect(queue(draft,empty,"a")).rejects.toThrow();
    expect(await rows()).toEqual(before);
    expect(await getSetting(scopedDraftConsentKey("a"))).toBeNull();expect(await getSetting(scopedDraftReceiptKey(empty))).toBeNull();
  });
});

// Complete independent service boundary against actual SQLite. No engine,
// network, phone, or legacy-grouped production builder is invoked.
describe("v2 explicit transactional service",()=>{
  const ack=(opId:string)=>({ack:[opId],conflicts:[]});
  const rejected=(opId:string)=>({ack:[],conflicts:[{op_id:opId,reason:"record_missing",server_record:null}]});
  const genericConflicts=()=>getDatabase().getAllAsync("SELECT * FROM sync_conflicts ORDER BY op_id");
  async function queued(opId="v2-a"){
    const draft=await save("frozen private draft"),empty=await readScopedDraftReceipt(p,c);
    const receipt=await enqueueScopedDraftDelivery(draft,empty,{opId,sentAt:now+1});
    return {draft,empty,receipt,candidate:await readScopedDraftTransport(receipt)};
  }
  async function legacyRow(){
    await getDatabase().runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at,state) VALUES('legacy','novel_draft',?,0,'legacy payload',?,'pending')",[p+":"+c,now]);
  }
  it("real insert/consent/receipt are one commit; exact frozen wire candidate survives later edits and never replaces legacy",async()=>{
    await pair(A);await setSetting(legacyKey,legacyRaw);await legacyRow();
    const legacy=(await rows())[0];
    const {draft,empty,receipt,candidate}=await queued();
    expect(receipt.receipt).toMatchObject({status:"queued",opId:"v2-a",draftVersionToken:draft.versionToken});
    expect(candidate.op).toMatchObject({op_id:"v2-a",entity:"novel_draft",id:p+":"+c,base_rev:0,
      patch:{projectId:p,chapterId:c,content:"frozen private draft",title:"chapter",draftSavedAt:now,sentAt:now+1}});
    for(const localField of ["destination","pairingId","draftVersionToken","scopedDraftVersion"])expect(candidate.op.patch).not.toHaveProperty(localField);
    await save("later local edit",now+2);
    const before=await rows();
    expect(before).toContainEqual(legacy);
    expect((await readScopedDraftTransport(receipt)).op).toEqual(candidate.op);
    // Exact same local enqueue retry reads its already persisted consent.
    expect((await enqueueScopedDraftDelivery(draft,empty,{opId:"v2-a",sentAt:now+1})).versionToken).toBe(receipt.versionToken);
    expect(await rows()).toEqual(before);
    await expect(enqueueScopedDraftDelivery(await readScopedNovelDraft(p,c),receipt,{opId:"other",sentAt:now+3})).rejects.toMatchObject({kind:"conflict"});
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
  });

  it("unknown/mismatched outcomes preserve the pending row; exact ACK and lost-response read-back are idempotent",async()=>{
    await pair(A);await legacyRow();const legacy=(await rows())[0];
    const {receipt,candidate}=await queued();
    const pending=await rows();
    expect(await settleScopedDraftDelivery(candidate,{ack:[],conflicts:[]})).toEqual({status:"unconfirmed"});
    await expect(settleScopedDraftDelivery(candidate,ack("other"))).rejects.toThrow();
    await expect(settleScopedDraftDelivery(candidate,{ack:["v2-a","v2-a"],conflicts:[]})).rejects.toThrow();
    await expect(settleScopedDraftDelivery(candidate,{ack:["v2-a"],conflicts:rejected("v2-a").conflicts})).rejects.toThrow();
    await expect(settleScopedDraftDelivery({...candidate,op:{...candidate.op,patch:{...candidate.op.patch,content:"changed"}}},ack("v2-a"))).rejects.toThrow();
    expect(await rows()).toEqual(pending);
    expect(await getSetting(scopedDraftOutcomeKey("v2-a"))).toBeNull();
    expect(await readScopedDraftDeliveryOutcome(receipt)).toBeNull();

    const done=await settleScopedDraftDelivery(candidate,ack("v2-a"));
    expect(done).toMatchObject({status:"settled",receipt:{receipt:{status:"delivered"}},outcome:{evidence:{status:"delivered",conflict:null}}});
    if(done.status!=="settled")throw Error("expected terminal outcome");
    expect(await rows()).toEqual([legacy]);
    expect(await readScopedDraftDeliveryOutcome(done.receipt)).toEqual(done.outcome);
    expect(await settleScopedDraftDelivery(candidate,ack("v2-a"))).toEqual(done);
    await expect(settleScopedDraftDelivery(candidate,rejected("v2-a"))).rejects.toThrow();
    expect(await getSetting(scopedDraftConsentKey("v2-a"))).not.toBeNull();
    expect(await genericConflicts()).toEqual([]);
  });

  it("reject response retains frozen conflict and exact evidence; only explicit verified resend advances the receipt",async()=>{
    await pair(A);await legacyRow();const {candidate}=await queued();
    const settled=await settleScopedDraftDelivery(candidate,rejected("v2-a"));
    if(settled.status!=="settled")throw Error("expected terminal conflict");
    expect(settled.receipt.receipt?.status).toBe("conflict");
    expect(settled.outcome.evidence.conflict).toEqual(rejected("v2-a").conflicts[0]);
    expect(await readScopedDraftDeliveryOutcome(settled.receipt)).toEqual(settled.outcome);
    expect(await settleScopedDraftDelivery(candidate,rejected("v2-a"))).toEqual(settled);
    expect((await rows()).find((r:any)=>r.op_id==="v2-a")).toMatchObject({state:"conflict",payload:candidate.row.payload});
    expect(await genericConflicts()).toEqual([]); // old generic resolver cannot consume this
    const oldOutcome=await getSetting(scopedDraftOutcomeKey("v2-a")),oldConsent=await getSetting(scopedDraftConsentKey("v2-a"));
    const newer=await save("explicitly revised draft",now+2),before=await rows();
    await expect(enqueueScopedDraftDelivery(newer,settled.receipt,{opId:"v2-b",sentAt:now+3})).rejects.toThrow();
    await expect(enqueueScopedDraftDelivery(newer,settled.receipt,{opId:"v2-b",sentAt:now+3,
      retryConflict:{opId:"v2-a",outcomeVersionToken:"0".repeat(64)}})).rejects.toThrow();
    expect(await rows()).toEqual(before);
    const retried=await enqueueScopedDraftDelivery(newer,settled.receipt,{opId:"v2-b",sentAt:now+3,
      retryConflict:{opId:"v2-a",outcomeVersionToken:settled.outcome.versionToken}});
    expect((await readScopedDraftTransport(retried)).op.patch.content).toBe("explicitly revised draft");
    const after=await rows();
    expect(after.filter((row:any)=>row.op_id!=="v2-b")).toEqual(before);
    expect(after.find((row:any)=>row.op_id==="v2-b")).toMatchObject({state:"pending"});
    expect(await getSetting(scopedDraftOutcomeKey("v2-a"))).toBe(oldOutcome);
    expect(await getSetting(scopedDraftConsentKey("v2-a"))).toBe(oldConsent);
  });

  it("queue insert, terminal evidence write and row mutation all fail atomically when SQLite refuses the final step",async()=>{
    await pair(A);await legacyRow();const db=getDatabase();
    const initial=await rows(),draft=await save("body"),empty=await readScopedDraftReceipt(p,c);
    await db.execAsync("CREATE TRIGGER fail_service_receipt BEFORE INSERT ON kv WHEN NEW.key LIKE 'novel.draftReceipt.v2:%' BEGIN SELECT RAISE(ABORT,'receipt failure'); END;");
    try{await expect(enqueueScopedDraftDelivery(draft,empty,{opId:"v2-a",sentAt:now+1})).rejects.toThrow();}
    finally{await db.execAsync("DROP TRIGGER fail_service_receipt");}
    expect(await rows()).toEqual(initial);
    expect(await getSetting(scopedDraftConsentKey("v2-a"))).toBeNull();
    expect(await getSetting(scopedDraftReceiptKey(empty))).toBeNull();
    const receipt=await enqueueScopedDraftDelivery(draft,empty,{opId:"v2-a",sentAt:now+1}),candidate=await readScopedDraftTransport(receipt);
    const before=await rows(),receiptRaw=await getSetting(scopedDraftReceiptKey(receipt));
    for(const [trigger,outcome] of [
      ["CREATE TRIGGER block_terminal BEFORE INSERT ON kv WHEN NEW.key LIKE 'novel.draftOutcome.v2:%' BEGIN SELECT RAISE(ABORT,'terminal failure'); END;",ack("v2-a")],
      ["CREATE TRIGGER block_terminal BEFORE DELETE ON outbox WHEN OLD.op_id='v2-a' BEGIN SELECT RAISE(IGNORE); END;",ack("v2-a")],
      ["CREATE TRIGGER block_terminal BEFORE UPDATE OF state ON outbox WHEN OLD.op_id='v2-a' BEGIN SELECT RAISE(IGNORE); END;",rejected("v2-a")],
    ] as const){
      await db.execAsync(trigger);
      try{await expect(settleScopedDraftDelivery(candidate,outcome)).rejects.toThrow();}
      finally{await db.execAsync("DROP TRIGGER block_terminal");}
      expect(await rows()).toEqual(before);
      expect(await getSetting(scopedDraftReceiptKey(receipt))).toBe(receiptRaw);
      expect(await getSetting(scopedDraftOutcomeKey("v2-a"))).toBeNull();
      expect(await genericConflicts()).toEqual([]);
    }
    expect(await settleScopedDraftDelivery(candidate,ack("v2-a"))).toMatchObject({status:"settled"});
  });

  it("pairing request after terminal SQLite write but before commit rolls back both evidence and receipt",async()=>{
    await pair(A);const {candidate,receipt}=await queued(),receiptKey=scopedDraftReceiptKey(receipt);
    const before=await getSetting(receiptKey),outcomeKey=scopedDraftOutcomeKey("v2-a");
    type Writer={runAsync(sql:string,params?:unknown[]):Promise<{changes:number}>};
    const proto=Object.getPrototypeOf(getDatabase()) as Writer,run=proto.runAsync;
    let enter!:()=>void,release!:()=>void,armed=true,written=0;
    const entered=new Promise<void>(done=>{enter=done;}),hold=new Promise<void>(done=>{release=done;});
    const spy=vi.spyOn(proto,"runAsync").mockImplementation(async function(this:Writer,sql,params){
      const result=await run.call(this,sql,params);
      if(armed && /^INSERT INTO kv\(key,value\)/i.test(sql) && params?.[0]===outcomeKey){
        armed=false;written=result.changes;enter();await hold;
      }
      return result;
    });
    const settling=settleScopedDraftDelivery(candidate,ack("v2-a")).then(result=>({result}),error=>({error}));
    try {
      await entered;
      const switching=pair(B);
      try{expect(written).toBe(1);expect(candidate.receipt.sourceSignal.aborted).toBe(true);}
      finally{release();await switching;}
      expect(await settling).toMatchObject({error:{kind:"validation",code:"cancelled"}});
      expect(await getSetting(receiptKey)).toBe(before);
      expect(await getSetting(outcomeKey)).toBeNull();
      // Legacy re-pair must not mutate a frozen v2 physical row, even after
    // rolling back an in-flight settlement. The old source is still blocked.
    expect((await rows()).find((r:any)=>r.op_id==="v2-a")).toMatchObject({state:"pending",payload:candidate.row.payload});
    expect((await buildPendingOps()).some(row=>row.op.op_id==="v2-a")).toBe(false);
      expect(await getSetting(scopedDraftConsentKey("v2-a"))).not.toBeNull();
    }finally{release();await settling;spy.mockRestore();}
  });

  it("a genuine late ACK may settle the same receipt after local chapter tombstone, but cannot send a new draft",async()=>{
    await pair(A);const {draft,receipt,candidate}=await queued();
    await applyPullChanges([{entity:"novel_chapter",id:c,rev:9,deleted:true,fields:{},updated_at:now+10}]);
    await expect(readScopedDraftTransport(receipt)).rejects.toMatchObject({kind:"conflict"});
    const done=await settleScopedDraftDelivery(candidate,ack("v2-a"));
    expect(done).toMatchObject({status:"settled",receipt:{receipt:{status:"delivered"}}});
    if(done.status!=="settled")throw Error("expected receipt after retirement");
    const reopened=await readScopedDraftReceipt(p,c);
    expect(reopened.versionToken).toBe(done.receipt.versionToken);
    expect(await readScopedDraftDeliveryOutcome(reopened)).toEqual(done.outcome);
    await expect(enqueueScopedDraftDelivery(draft,done.receipt,{opId:"v2-b",sentAt:now+2})).rejects.toMatchObject({kind:"conflict"});
    expect(await rows()).toEqual([]);
    expect(await getDatabase().getFirstAsync("SELECT deleted_at FROM novel_chapters WHERE id=?",[c])).toMatchObject({deleted_at:expect.any(Number)});
  });

  it("B same IDs cannot settle A's old pairing, and a tokenless pairing cannot authorize a new explicit queue",async()=>{
    await setSetting(legacyKey,legacyRaw);await pair(A);const a=await queued("v2-a");
    const oldConsent=await getSetting(scopedDraftConsentKey("v2-a")),oldReceipt=await getSetting(scopedDraftReceiptKey(a.receipt));
    const oldRow=(await rows()).find((r:any)=>r.op_id==="v2-a");
    await pair(B);
    await expect(settleScopedDraftDelivery(a.candidate,ack("v2-a"))).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    expect(await getSetting(scopedDraftConsentKey("v2-a"))).toBe(oldConsent);
    expect(await getSetting(scopedDraftReceiptKey(a.receipt))).toBe(oldReceipt);
    expect(await getSetting(scopedDraftOutcomeKey("v2-a"))).toBeNull();
    // The production legacy gate now protects v2 rows byte-for-byte rather
    // than rewriting their physical state to held. They still cannot send.
    expect((await rows()).find((r:any)=>r.op_id==="v2-a")).toEqual(oldRow);
    expect((await buildPendingOps()).some(row=>row.op.op_id==="v2-a")).toBe(false);
    const b=await queued("v2-b");
    expect(await settleScopedDraftDelivery(b.candidate,ack("v2-b"))).toMatchObject({status:"settled"});
    expect((await rows()).map((r:any)=>r.op_id)).toContain("v2-a");
    await saveConnection({token:"",meta:B});
    const absent=await readScopedDraftReceipt(p,c),privateDraft=await readScopedNovelDraft(p,c);
    await expect(enqueueScopedDraftDelivery(privateDraft,absent,{opId:"tokenless",sentAt:now+3})).rejects.toThrow();
    expect(await getSetting(scopedDraftConsentKey("tokenless"))).toBeNull();
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
  });
});

function archiveSnapshot(){
  return Promise.all([rows(),getDatabase().getAllAsync("SELECT key,value FROM kv WHERE key LIKE 'novel.draftConsent.v2:%' OR key LIKE 'novel.draftReceipt.v2:%' OR key LIKE 'novel.draftOutcome.v2:%' OR key LIKE 'novel.draftStop.v2:%' OR key LIKE 'novel.draftDispatch.v2:%' OR key LIKE 'novel.draftInvoked.v2:%' OR key=? ORDER BY key",[legacyKey]),getDatabase().getAllAsync("SELECT * FROM sync_conflicts ORDER BY op_id")]);
}
const receiptResponse=(opId:string,conflict=false)=>conflict?{ack:[],conflicts:[{op_id:opId,reason:"revision_mismatch",server_record:null}]}:{ack:[opId],conflicts:[]};
async function actualQueue(content:string,opId:string,at:number){
  const draft=await save(content,at),receipt=await enqueueScopedDraftDelivery(draft,await readScopedDraftReceipt(p,c),{opId,sentAt:at+1});
  return {draft,receipt,candidate:await readScopedDraftTransport(receipt)};
}

it("operation archive retains superseded frozen conflict and pending evidence across new pairing, without enabling delivery",async()=>{
  await setSetting(legacyKey,legacyRaw);await pair(A);
  const first=await actualQueue("original A conflict","archive-a1",now);
  const conflict=await settleScopedDraftDelivery(first.candidate,receiptResponse("archive-a1",true));
  if(conflict.status!=="settled")throw Error("expected genuine conflict");
  const edited=await save("second A manuscript",now+2);
  const next=await enqueueScopedDraftDelivery(edited,conflict.receipt,{opId:"archive-a2",sentAt:now+3,
    retryConflict:{opId:"archive-a1",outcomeVersionToken:conflict.outcome.versionToken}});
  let catalog=await listScopedDraftDeliveryArchive();
  expect(catalog.entries).toMatchObject([{opId:"archive-a2",status:"awaiting-confirmation",latestReceipt:true},
    {opId:"archive-a1",status:"confirmed-conflict",latestReceipt:false}]);
  const oldSelection={...catalog.entries[1],sourceSignal:catalog.sourceSignal};
  await pair(B);
  await expect(readScopedDraftDeliveryArchive(oldSelection)).rejects.toMatchObject({code:"cancelled"});
  const latest=await actualQueue("new B private manuscript","archive-b",now+4);
  await settleScopedDraftDelivery(latest.candidate,receiptResponse("archive-b"));
  const before=await archiveSnapshot();
  catalog=await listScopedDraftDeliveryArchive(2);
  expect(catalog.entries).toMatchObject([{opId:"archive-b",status:"confirmed-delivered"},{opId:"archive-a2",status:"awaiting-confirmation"}]);
  expect(catalog.hasMore).toBe(true);expect(catalog.nextOffset).toBe(2);
  expect(catalog.unreadableCount).toBe(0);expect(catalog.orphanEvidenceCount).toBe(0);
  const page=await listScopedDraftDeliveryArchive(2,catalog.nextOffset!);
  expect(page.entries).toMatchObject([{opId:"archive-a1",status:"confirmed-conflict",latestReceipt:false}]);
  expect(page.hasMore).toBe(false);
  const entry=page.entries[0],selection={...entry,sourceSignal:page.sourceSignal};
  expect(JSON.stringify({...catalog,entries:[...catalog.entries,...page.entries]})).not.toMatch(/original A conflict|second A manuscript|new B private manuscript|unknown legacy/);
  expect(await prepareScopedDraftDeliveryArchiveExport(selection,"text")).toMatchObject({status:"ready",entry:{opId:"archive-a1",status:"confirmed-conflict"},text:"original A conflict"});
  const full=await prepareScopedDraftDeliveryArchiveExport(selection,"json");
  if(full.status!=="ready")throw Error("expected exact archive export");
  const json=JSON.parse(full.text);
  expect(json.readOnly).toBe(true);expect(JSON.parse(JSON.parse(json.consentRaw).payload).patch.content).toBe("original A conflict");
  expect(json.receiptRaw).toBeNull(); // old operation never gains the new receipt
  expect(full.text).not.toContain("second A manuscript");expect(full.text).not.toContain("new B private manuscript");
  expect(await readScopedDraftDeliveryArchive({...selection,destination:latest.receipt.destination})).toEqual({status:"changed"});
  await expect(readScopedDraftTransport({...selection,receipt:null} as unknown as ScopedDraftReceiptSnapshot)).rejects.toThrow();
  await expect(readScopedDraftTransport(next)).rejects.toMatchObject({code:"cancelled"});
  expect((await buildPendingOps()).some(row=>row.op.op_id.startsWith("archive-"))).toBe(false);
  expect(await archiveSnapshot()).toEqual(before);
});

it("missing or changed terminal evidence is never a verified receipt; its original frozen consent stays read-only",async()=>{
  await pair(A);const {receipt,candidate}=await actualQueue("frozen text","archive-terminal",now);
  const done=await settleScopedDraftDelivery(candidate,receiptResponse("archive-terminal"));
  if(done.status!=="settled")throw Error("expected real ACK fixture");
  expect((await readScopedDraftReceipt(p,c)).receipt?.status).toBe("delivered");
  const catalog=await listScopedDraftDeliveryArchive(),selection={...catalog.entries[0],sourceSignal:catalog.sourceSignal};
  expect(catalog.entries[0].status).toBe("confirmed-delivered");
  const db=getDatabase(),outcomeKey=scopedDraftOutcomeKey("archive-terminal"),consentKey=scopedDraftConsentKey("archive-terminal");
  const originalOutcome=(await getSetting(outcomeKey))!;
  await setSetting(outcomeKey,JSON.stringify({...JSON.parse(originalOutcome),consentToken:"0".repeat(64)}));
  await expect(readScopedDraftReceipt(p,c)).rejects.toMatchObject({kind:"storage"});
  await expect(readScopedDraftDeliveryOutcome(done.receipt)).rejects.toMatchObject({kind:"storage"});
  expect(await readScopedDraftDeliveryArchive(selection)).toEqual({status:"changed"});
  let current=await listScopedDraftDeliveryArchive();
  expect(current.entries).toMatchObject([{opId:"archive-terminal",status:"unverified"}]);
  const before=await archiveSnapshot();
  expect(await readScopedDraftDeliveryArchive({...current.entries[0],sourceSignal:current.sourceSignal})).toMatchObject({status:"ready",outcomeRaw:null,entry:{status:"unverified"}});
  expect(await prepareScopedDraftDeliveryArchiveExport({...current.entries[0],sourceSignal:current.sourceSignal},"text"))
    .toMatchObject({status:"ready",entry:{status:"unverified"},text:"frozen text"});
  expect(await archiveSnapshot()).toEqual(before);
  // Missing outcome must not be reported as delivered either.
  await db.runAsync("DELETE FROM kv WHERE key=?",[outcomeKey]);
  await expect(readScopedDraftReceipt(p,c)).rejects.toMatchObject({kind:"storage"});
  expect((await listScopedDraftDeliveryArchive()).entries).toMatchObject([{status:"unverified"}]);
  await setSetting(outcomeKey,originalOutcome);
  await db.runAsync("DELETE FROM kv WHERE key=?",[consentKey]);
  current=await listScopedDraftDeliveryArchive();
  expect(current).toMatchObject({entries:[],orphanEvidenceCount:2});
  expect(await readScopedDraftDeliveryArchive(selection)).toEqual({status:"missing"});
  expect(await getSetting(scopedDraftReceiptKey(receipt))).not.toBeNull();expect(await getSetting(outcomeKey)).toBe(originalOutcome);
});

it("physical held or missing queue rows are not confirmed delivery; read-only selections detect a competing exact state change",async()=>{
  await pair(A);const {receipt}=await actualQueue("unsent content","archive-held",now);
  const catalog=await listScopedDraftDeliveryArchive(),old={...catalog.entries[0],sourceSignal:catalog.sourceSignal};
  const db=getDatabase();await db.runAsync("UPDATE outbox SET state='held' WHERE op_id=?",["archive-held"]);
  await expect(readScopedDraftReceipt(p,c)).rejects.toHaveProperty("kind","conflict");
  expect(await readScopedDraftDeliveryArchive(old)).toEqual({status:"changed"});
  const nowHeld=await listScopedDraftDeliveryArchive(),selection={...nowHeld.entries[0],sourceSignal:nowHeld.sourceSignal};
  expect(nowHeld.entries[0]).toMatchObject({status:"held-awaiting-confirmation"});
  expect(await readScopedDraftDeliveryArchive(selection)).toMatchObject({status:"ready",queueState:"held"});
  await db.runAsync("UPDATE outbox SET payload='corrupt row' WHERE op_id=?",["archive-held"]);
  expect(await readScopedDraftDeliveryArchive(selection)).toEqual({status:"changed"});
  const invalidCatalog=await listScopedDraftDeliveryArchive();
  const invalidSelection={...invalidCatalog.entries[0],sourceSignal:invalidCatalog.sourceSignal};
  expect(await readScopedDraftDeliveryArchive(invalidSelection)).toMatchObject({status:"ready",entry:{status:"unverified"},queueState:null,frozenContent:"unsent content"});
  await expect(readScopedDraftTransport(receipt)).rejects.toThrow();
  expect(await getDatabase().getFirstAsync("SELECT payload,state FROM outbox WHERE op_id=?",["archive-held"])).toEqual({payload:"corrupt row",state:"held"});
});


describe("v2 independent stop-future-retry ledger",()=>{
  it.each(["delivered","conflict"] as const)("holds exact pending/failed consent without implying withdrawal; actual late %s preserves stop evidence",async status=>{
    await pair(A);await setSetting(legacyKey,legacyRaw);const db=getDatabase();
    await db.runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at,state) VALUES('legacy-stop','novel_draft',?,0,'legacy',?,'held')",[p+":"+c,now]);
    const {receipt,candidate,draft}=await actualQueue("frozen privacy-safe text","stop-op",now);
    if(status==="conflict")await db.runAsync("UPDATE outbox SET state='failed' WHERE op_id='stop-op'");
    const consent=await getSetting(scopedDraftConsentKey("stop-op")),pointer=await getSetting(scopedDraftReceiptKey(receipt));
    const before=await rows(),priorArchive=await listScopedDraftDeliveryArchive();
    const expected={...priorArchive.entries[0],sourceSignal:priorArchive.sourceSignal};
    const stopped=await stopScopedDraftRetry(receipt,now+2);
    expect(stopped).toMatchObject({receipt:{status:"queued"},retryState:"stopped",stoppedAt:now+2,versionToken:receipt.versionToken});
    const proof=await getSetting(scopedDraftStopKey("stop-op"));expect(JSON.parse(proof!)).toMatchObject({opId:"stop-op",receiptVersionToken:receipt.versionToken,stoppedAt:now+2});
    expect(await getSetting(scopedDraftConsentKey("stop-op"))).toBe(consent);
    expect(await getSetting(scopedDraftReceiptKey(receipt))).toBe(pointer);
    expect(await getSetting(scopedDraftOutcomeKey("stop-op"))).toBeNull();
    expect(await rows()).toEqual(before.map((row:any)=>row.op_id==="stop-op"?{...row,state:"held"}:row));
    expect(await stopScopedDraftRetry(receipt,now+999)).toEqual(stopped); // exact lost stop response can be read back; no new stop
    expect(await getSetting(scopedDraftStopKey("stop-op"))).toBe(proof);
    expect(await readScopedDraftReceipt(p,c)).toEqual(stopped);
    expect(await readScopedDraftDeliveryOutcome(stopped)).toBeNull(); // no invented remote cancellation or ACK
    expect(await readScopedDraftDeliveryArchive(expected)).toEqual({status:"changed"});
    const heldArchive=await listScopedDraftDeliveryArchive(),selection={...heldArchive.entries[0],sourceSignal:heldArchive.sourceSignal};
    expect(await readScopedDraftDeliveryArchive(selection)).toMatchObject({status:"ready",entry:{status:"held-awaiting-confirmation",stoppedAt:now+2},stopRaw:proof});
    await expect(readScopedDraftTransport(stopped)).rejects.toMatchObject({kind:"validation"});
    await expect(readScopedDraftTransport(receipt)).rejects.toMatchObject({kind:"validation"}); // stale pre-stop snapshot is not permission
    expect(await enqueueScopedDraftDelivery(draft,receipt,{opId:"stop-op",sentAt:now+1})).toEqual(stopped);
    const next=await save("a later local edit",now+3);
    await expect(enqueueScopedDraftDelivery(next,stopped,{opId:"not-an-auto-retry",sentAt:now+4})).rejects.toMatchObject({kind:"conflict"});
    expect(await settleScopedDraftDelivery(candidate,{ack:[],conflicts:[]})).toEqual({status:"unconfirmed"});
    expect(await getSetting(scopedDraftOutcomeKey("stop-op"))).toBeNull();
    expect(await readScopedDraftReceipt(p,c)).toEqual(stopped);
    // Only the authenticated result of the earlier in-flight frozen op can
    // settle the held row. No new operation or manuscript update is implied.
    const response=receiptResponse("stop-op",status==="conflict");
    const outcome=await settleScopedDraftDelivery(candidate,response);
    expect(outcome).toMatchObject({status:"settled",receipt:{receipt:{status},retryState:"settled",stoppedAt:now+2}});
    if(outcome.status!=="settled")throw Error("expected exact response");
    expect(await settleScopedDraftDelivery(candidate,response)).toEqual(outcome);
    expect(await readScopedDraftReceipt(p,c)).toEqual(outcome.receipt);
    expect(await readScopedDraftDeliveryOutcome(outcome.receipt)).toEqual(outcome.outcome);
    expect(await getSetting(scopedDraftStopKey("stop-op"))).toBe(proof);
    expect(await getSetting(scopedDraftConsentKey("stop-op"))).toBe(consent);
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
    expect((await rows()).filter((row:any)=>row.op_id!=="stop-op")).toEqual(before.filter((row:any)=>row.op_id!=="stop-op"));
    expect((await rows()).some((row:any)=>row.op_id==="stop-op")).toBe(status==="conflict");
    expect((await readScopedNovelDraft(p,c)).draft?.content).toBe("a later local edit");
    expect(await db.getFirstAsync("SELECT content FROM novel_chapters WHERE id=?",[c])).toEqual({content:"A original"});
    const finalArchive=await listScopedDraftDeliveryArchive(),final={...finalArchive.entries[0],sourceSignal:finalArchive.sourceSignal};
    expect(await readScopedDraftDeliveryArchive(final)).toMatchObject({status:"ready",entry:{status:status==="conflict"?"confirmed-conflict":"confirmed-delivered",stoppedAt:now+2},stopRaw:proof});
    const exported=await prepareScopedDraftDeliveryArchiveExport(final,"json");
    if(exported.status!=="ready")throw Error("expected exact archived export");
    expect(JSON.parse(exported.text)).toMatchObject({readOnly:true,stopRaw:proof});
    await expect(stopScopedDraftRetry(receipt,now+10)).rejects.toMatchObject({kind:"conflict"});
  });

  it("SQLite failure during stop proof commit rolls back physical hold; a corrupted proof cannot authorize settlement or retry",async()=>{
    await pair(A);const {receipt,candidate}=await actualQueue("proof rollback","stop-failure",now);
    const db=getDatabase(),before=await archiveSnapshot();
    await db.execAsync("CREATE TRIGGER fail_stop BEFORE INSERT ON kv WHEN NEW.key LIKE 'novel.draftStop.v2:%' BEGIN SELECT RAISE(ABORT,'injected stop failure'); END;");
    try{await expect(stopScopedDraftRetry(receipt,now+2)).rejects.toThrow();}
    finally{await db.execAsync("DROP TRIGGER fail_stop");}
    expect(await archiveSnapshot()).toEqual(before);
    expect(await readScopedDraftTransport(receipt)).toEqual(candidate);
    const held=await stopScopedDraftRetry(receipt,now+3),key=scopedDraftStopKey("stop-failure"),good=await getSetting(key);
    await setSetting(key,good!.replace(held.versionToken!,"bad-proof"));
    const damaged=await archiveSnapshot();
    await expect(readScopedDraftReceipt(p,c)).rejects.toMatchObject({kind:"storage"});
    await expect(readScopedDraftTransport(receipt)).rejects.toThrow();
    await expect(stopScopedDraftRetry(held,now+4)).rejects.toThrow();
    await expect(settleScopedDraftDelivery(candidate,receiptResponse("stop-failure"))).rejects.toThrow();
    expect(await archiveSnapshot()).toEqual(damaged);
    expect(await getSetting(scopedDraftOutcomeKey("stop-failure"))).toBeNull();
  });

  it("stop does not cross pairing generations; a physical held row without explicit stop proof cannot settle",async()=>{
    await pair(A);const {receipt,candidate}=await actualQueue("old A private","old-held",now),db=getDatabase();
    await db.runAsync("UPDATE outbox SET state='held' WHERE op_id='old-held'");
    await expect(settleScopedDraftDelivery(candidate,receiptResponse("old-held"))).rejects.toMatchObject({kind:"conflict"});
    await expect(stopScopedDraftRetry(receipt,now+2)).rejects.toMatchObject({kind:"conflict"});
    // Test fixture restores original, then performs the genuine explicit stop.
    await db.runAsync("UPDATE outbox SET state='pending' WHERE op_id='old-held'");
    const stopped=await stopScopedDraftRetry(receipt,now+3),before=await archiveSnapshot();
    await pair(B);const fresh=await actualQueue("different B private","new-b",now+4);
    await expect(stopScopedDraftRetry(stopped,now+6)).rejects.toMatchObject({code:"cancelled"});
    await expect(settleScopedDraftDelivery(candidate,receiptResponse("old-held"))).rejects.toMatchObject({code:"cancelled"});
    expect(await readScopedDraftReceipt(p,c)).toEqual(fresh.receipt);
    expect(await getSetting(scopedDraftOutcomeKey("old-held"))).toBeNull();
    expect((await rows()).find((row:any)=>row.op_id==="old-held")).toEqual((before[0] as any[]).find(row=>row.op_id==="old-held"));
    const archive=await listScopedDraftDeliveryArchive();
    expect(archive.entries).toMatchObject([{opId:"new-b",status:"awaiting-confirmation"},{opId:"old-held",status:"held-awaiting-confirmation",stoppedAt:now+3}]);
  });
});


describe("v2 isolated final dispatch claim and stop serialization",()=>{
  it("stop committed before cached plan, or stop requested during claim commit, prevents client invocation",async()=>{
    await pair(A);const first=await actualQueue("first freeze","stop-first",now);
    const invoke=vi.fn(async()=>receiptResponse("stop-first"));
    await stopScopedDraftRetry(first.receipt,now+2);
    await expect(claimAndStartScopedDraftDispatch(first.candidate,{claimId:"first-claim",claimedAt:now+3},invoke)).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();expect(await getSetting(scopedDraftDispatchKey("stop-first"))).toBeNull();
    // Another pairing isolates the second scenario without deleting any of
    // the prior immutable stop/consent/history evidence.
    await pair(B);const second=await actualQueue("second freeze","stop-during-claim",now+4);
    const db=getDatabase(),key=scopedDraftDispatchKey("stop-during-claim");
    type Writer={runAsync(sql:string,params?:unknown[]):Promise<{changes:number}>};
    const proto=Object.getPrototypeOf(db) as Writer,run=proto.runAsync;
    let enter!:()=>void,release!:()=>void,armed=true;
    const entered=new Promise<void>(done=>{enter=done;}),pause=new Promise<void>(done=>{release=done;});
    const spy=vi.spyOn(proto,"runAsync").mockImplementation(async function(this:Writer,sql,params){
      const result=await run.call(this,sql,params);
      if(armed&&/^INSERT INTO kv\(key,value\)/i.test(sql)&&params?.[0]===key){armed=false;enter();await pause;}
      return result;
    });
    const dispatched=claimAndStartScopedDraftDispatch(second.candidate,{claimId:"claim-before-stop",claimedAt:now+6},invoke);
    try{
      await entered;
      const stopping=stopScopedDraftRetry(second.receipt,now+7);
      release();
      const handle=await dispatched;
      expect(handle).toMatchObject({invoked:false,invocationRecorded:false});
      await expect(handle.response).rejects.toThrow();await expect(settleScopedDraftDispatch(handle)).rejects.toThrow();
      expect(await stopping).toMatchObject({retryState:"stopped",dispatchState:"claimed-unobserved",stoppedAt:now+7});
      expect(invoke).not.toHaveBeenCalled();
      expect(await getSetting(key)).not.toBeNull();expect(await getSetting(scopedDraftInvokedKey("stop-during-claim"))).toBeNull();
      expect(await getSetting(scopedDraftOutcomeKey("stop-during-claim"))).toBeNull();
      const before=await archiveSnapshot();
      await expect(settleScopedDraftDelivery(second.candidate,receiptResponse("stop-during-claim"))).rejects.toThrow();
      await expect(claimAndStartScopedDraftDispatch(second.candidate,{claimId:"must-not-replay",claimedAt:now+8},invoke)).rejects.toThrow();
      expect(await archiveSnapshot()).toEqual(before);
    }finally{release();await dispatched.catch(()=>undefined);spy.mockRestore();}
  });

  it("one synchronous client invocation leaves FIFO free to stop; only the claimed in-flight result settles and never resends",async()=>{
    await pair(A);const {receipt,candidate}=await actualQueue("frozen chapter","one-dispatch",now);
    let finish!:(value:unknown)=>void;
    const networkWait=new Promise<unknown>(resolve=>{finish=resolve});
    const invoke=vi.fn((op:Readonly<typeof candidate.op>)=>{
      expect(op).toEqual(candidate.op);
      return networkWait;
    });
    const start=await claimAndStartScopedDraftDispatch(candidate,{claimId:"one-claim",claimedAt:now+2},invoke);
    expect(start).toMatchObject({invoked:true,invocationRecorded:true,response:networkWait});
    expect(invoke).toHaveBeenCalledTimes(1);
    const claim=await getSetting(scopedDraftDispatchKey("one-dispatch")),observed=await getSetting(scopedDraftInvokedKey("one-dispatch"));
    expect(JSON.parse(claim!)).toMatchObject({claimId:"one-claim",receiptVersionToken:receipt.versionToken});
    expect(JSON.parse(observed!)).toMatchObject({claimId:"one-claim",claimVersionToken:start.claimVersionToken});
    // This read and subsequent write finish while networkWait is unresolved.
    expect(await readScopedDraftReceipt(p,c)).toMatchObject({retryState:"awaiting-confirmation",dispatchState:"invoke-observed",receipt:{status:"queued"}});
    await expect(readScopedDraftTransport(receipt)).rejects.toMatchObject({kind:"validation"});
    await expect(claimAndStartScopedDraftDispatch(candidate,{claimId:"duplicate",claimedAt:now+3},invoke)).rejects.toThrow();
    expect(await getSetting(scopedDraftOutcomeKey("one-dispatch"))).toBeNull();
    const stopped=await stopScopedDraftRetry(receipt,now+4);expect(stopped).toMatchObject({retryState:"stopped",dispatchState:"invoke-observed"});
    await expect(settleScopedDraftDelivery(candidate,receiptResponse("one-dispatch"))).rejects.toMatchObject({kind:"conflict"});
    finish(receiptResponse("one-dispatch"));
    const done=await settleScopedDraftDispatch(start);
    expect(done).toMatchObject({status:"settled",receipt:{retryState:"settled",dispatchState:"invoke-observed",receipt:{status:"delivered"},stoppedAt:now+4}});
    expect(await settleScopedDraftDispatch(start)).toEqual(done); // read-back, no second client call
    expect(await getSetting(scopedDraftDispatchKey("one-dispatch"))).toBe(claim);
    expect(await getSetting(scopedDraftInvokedKey("one-dispatch"))).toBe(observed);
    expect(invoke).toHaveBeenCalledTimes(1);expect(await rows()).toEqual([]);
    const archive=await listScopedDraftDeliveryArchive(),selection={...archive.entries[0],sourceSignal:archive.sourceSignal};
    expect(await readScopedDraftDeliveryArchive(selection)).toMatchObject({status:"ready",entry:{status:"confirmed-delivered",dispatchState:"invoke-observed"},dispatchRaw:claim,invokedRaw:observed});
  });

  it("failed claim commit never calls client; invocation-observation failure preserves unknown claim, not automatic retransmission",async()=>{
    await pair(A);const {receipt,candidate}=await actualQueue("private draft","claim-fail",now);
    const db=getDatabase(),before=await archiveSnapshot(),invoke=vi.fn(async()=>receiptResponse("claim-fail"));
    await db.execAsync("CREATE TRIGGER fail_claim BEFORE INSERT ON kv WHEN NEW.key LIKE 'novel.draftDispatch.v2:%' BEGIN SELECT RAISE(ABORT,'injected claim failure'); END;");
    try{await expect(claimAndStartScopedDraftDispatch(candidate,{claimId:"failed-claim",claimedAt:now+2},invoke)).rejects.toThrow();}
    finally{await db.execAsync("DROP TRIGGER fail_claim");}
    expect(await archiveSnapshot()).toEqual(before);expect(invoke).not.toHaveBeenCalled();
    expect(await readScopedDraftReceipt(p,c)).toMatchObject({versionToken:receipt.versionToken,retryState:"sendable",dispatchState:"unclaimed",receipt:{status:"queued",opId:"claim-fail"}});
    await db.execAsync("CREATE TRIGGER fail_invoke BEFORE INSERT ON kv WHEN NEW.key LIKE 'novel.draftInvoked.v2:%' BEGIN SELECT RAISE(ABORT,'injected observation failure'); END;");
    try{
      const actual=await claimAndStartScopedDraftDispatch(candidate,{claimId:"real-claim",claimedAt:now+3},invoke);
      expect(actual).toMatchObject({invoked:true,invocationRecorded:false});expect(invoke).toHaveBeenCalledTimes(1);
      expect(await readScopedDraftReceipt(p,c)).toMatchObject({retryState:"awaiting-confirmation",dispatchState:"claimed-unobserved"});
      expect(await getSetting(scopedDraftInvokedKey("claim-fail"))).toBeNull();
      await expect(claimAndStartScopedDraftDispatch(candidate,{claimId:"unapproved-retry",claimedAt:now+4},invoke)).rejects.toThrow();
      const confirmed=await settleScopedDraftDispatch(actual);
      expect(confirmed).toMatchObject({status:"settled",receipt:{retryState:"settled",dispatchState:"claimed-unobserved",receipt:{status:"delivered"}}});
      expect(invoke).toHaveBeenCalledTimes(1);
    }finally{await db.execAsync("DROP TRIGGER fail_invoke");}
  });

  it("unknown client rejection and empty response cannot release claim; source change rejects late exact response",async()=>{
    await pair(A);const first=await actualQueue("unconfirmed","unknown-one",now);
    const reject=vi.fn(async()=>{throw Error("synthetic uncertain network")});
    const failed=await claimAndStartScopedDraftDispatch(first.candidate,{claimId:"network-unknown",claimedAt:now+2},reject);
    expect(await readScopedDraftReceipt(p,c)).toMatchObject({retryState:"awaiting-confirmation",dispatchState:"invoke-observed",receipt:{status:"queued"}});
    await expect(settleScopedDraftDispatch(failed)).rejects.toThrow("synthetic uncertain network");
    await expect(claimAndStartScopedDraftDispatch(first.candidate,{claimId:"never-auto-retry",claimedAt:now+3},reject)).rejects.toThrow();
    expect(reject).toHaveBeenCalledTimes(1);expect(await getSetting(scopedDraftOutcomeKey("unknown-one"))).toBeNull();
    await pair(B);const second=await actualQueue("new B draft","old-network-result",now+4);
    let complete!:(x:unknown)=>void;const pending=new Promise<unknown>(resolve=>{complete=resolve});
    const start=await claimAndStartScopedDraftDispatch(second.candidate,{claimId:"late-b",claimedAt:now+6},()=>pending);
    const claim=await getSetting(scopedDraftDispatchKey("old-network-result")),observed=await getSetting(scopedDraftInvokedKey("old-network-result"));
    await pair(A);complete(receiptResponse("old-network-result"));
    await expect(settleScopedDraftDispatch(start)).rejects.toMatchObject({code:"cancelled"});
    expect(await getSetting(scopedDraftDispatchKey("old-network-result"))).toBe(claim);
    expect(await getSetting(scopedDraftInvokedKey("old-network-result"))).toBe(observed);
    expect(await getSetting(scopedDraftOutcomeKey("old-network-result"))).toBeNull();
    expect((await readScopedDraftReceipt(p,c)).receipt).toBeNull();
    const third=await actualQueue("third freeze","empty-reply",now+7);
    const once=vi.fn(async()=>({ack:[],conflicts:[]}));
    const empty=await claimAndStartScopedDraftDispatch(third.candidate,{claimId:"empty-response",claimedAt:now+9},once);
    expect(await settleScopedDraftDispatch(empty)).toEqual({status:"unconfirmed"});
    await expect(claimAndStartScopedDraftDispatch(third.candidate,{claimId:"cannot-assume-failure",claimedAt:now+10},once)).rejects.toThrow();
    expect(once).toHaveBeenCalledTimes(1);expect(await getSetting(scopedDraftOutcomeKey("empty-reply"))).toBeNull();
  });
});

it("unreadable dispatch/stop/outcome proof is not represented as unclaimed or never stopped; no unrelated orphan assignment",async()=>{
  await pair(A);const {receipt,candidate}=await actualQueue("visible private content","damaged-evidence",now);
  const handle=await claimAndStartScopedDraftDispatch(candidate,{claimId:"claimed-evidence",claimedAt:now+2},
    async()=>({ack:[],conflicts:[]}));
  expect(await settleScopedDraftDispatch(handle)).toEqual({status:"unconfirmed"});
  await stopScopedDraftRetry(receipt,now+3);
  const initial=await listScopedDraftDeliveryArchive(),selection={...initial.entries[0],sourceSignal:initial.sourceSignal};
  expect(initial.entries[0]).toMatchObject({dispatchState:"invoke-observed",stopEvidenceState:"verified",outcomeEvidenceState:"not-recorded"});
  const db=getDatabase(),claimKey=scopedDraftDispatchKey("damaged-evidence"),stopKey=scopedDraftStopKey("damaged-evidence"),
    outcomeKey=scopedDraftOutcomeKey("damaged-evidence"),orphan=scopedDraftInvokedKey("other-unattributed");
  await setSetting(claimKey,"{broken claim");
  await setSetting(stopKey,"{broken stop");
  await setSetting(outcomeKey,"{broken remote outcome");
  await setSetting(orphan,JSON.stringify({opId:"other-unattributed",claimId:"no verified consent"}));
  const before=await archiveSnapshot();
  expect(await readScopedDraftDeliveryArchive(selection)).toEqual({status:"changed"});
  const degraded=await listScopedDraftDeliveryArchive();
  expect(degraded.entries).toMatchObject([{opId:"damaged-evidence",status:"unverified",dispatchState:"unverified",stopEvidenceState:"unverified",outcomeEvidenceState:"unverified"}]);
  expect(degraded.orphanEvidenceCount).toBeGreaterThanOrEqual(1);
  const degradedSelection={...degraded.entries[0],sourceSignal:degraded.sourceSignal};
  expect(await readScopedDraftDeliveryArchive(degradedSelection)).toMatchObject({status:"ready",entry:{status:"unverified"},frozenContent:"visible private content",
    dispatchRaw:null,stopRaw:null,outcomeRaw:null}); // bad proofs remain raw on disk, not attributed as verified source evidence
  const exported=await prepareScopedDraftDeliveryArchiveExport(degradedSelection,"json");
  if(exported.status!=="ready")throw Error("expected diagnostic export");
  expect(JSON.parse(exported.text)).toMatchObject({readOnly:true,entry:{dispatchState:"unverified",stopEvidenceState:"unverified",outcomeEvidenceState:"unverified"}});
  expect(await archiveSnapshot()).toEqual(before);expect(await getSetting(orphan)).not.toBeNull();
  await expect(readScopedDraftReceipt(p,c)).rejects.toThrow();
  expect(await db.getFirstAsync("SELECT state FROM outbox WHERE op_id='damaged-evidence'")).toEqual({state:"held"});
});
