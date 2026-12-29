// Candidate regression:真实 SQLite harness，旧信封隔离、本机与传输原子提交。
import {beforeEach, describe, expect, it, vi} from "vitest";
import {closeDatabase, getDatabase, openDatabase} from "../database";
import {saveNovelEditDraft, getNovelEditDrafts, getNovelDraftOutbox, listNovelChapters, NOVEL_DRAFT_OUTBOX_KEY} from "../novels";
import type {Change} from "../../lib/sync/protocol";
import {getSetting,setSetting} from "../kv";
import {readScopedNovelDraft,saveScopedNovelDraft} from "../novelScopedDrafts";
import {enqueueScopedDraftDelivery,readScopedDraftReceipt,readScopedDraftTransport,scopedDraftConsentKey,scopedDraftReceiptKey} from "../novelScopedDraftOutbox";
import {applyPullChanges, buildPendingOps, countPendingSyncOps, countPendingSyncWork, countSyncConflicts, listSyncConflicts, queueNovelDraftSync, removeNovelDraftSync, resetSyncState, settlePush, type NovelDraftSendPermit, type PendingOp} from "../sync";
import {connectionSignal, loadConnection, saveConnection} from "../syncConnection";
import {novelDraftDestination} from "../../lib/sync/novelDraftDestination";
import {legacyDraftPayloadHash,readCurrentLegacyDraftReceipt,listLegacyDraftReceiptHistory,acknowledgeLegacyDraftReceiptInTx,buildLegacyDraftReceiptQueries,applyLegacyDraftReceiptResults,advanceLegacyDraftReceiptWatch,readLegacyDraftReceiptWatch} from "../legacyDraftReceipts";

const token = "a".repeat(64);
const meta = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "A",
  deviceId: "dev-a", platform: "android", instanceId: "instance-a", fingerprint: "01234567",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-25T00:00:00Z",
};
const base = { projectId:"p1", chapterId:"c1", title:"第一章", content:"第一版正文",
  draftSavedAt:1000, baseUpdatedAt:900, sentAt:1000, baseContent:"原本", reviewIssueIds:["issue-a"] };
const pairA = () => saveConnection({token,meta});
const pairB = () => saveConnection({token:"c".repeat(64),meta:{...meta,instanceId:"instance-b",deviceId:"dev-b",tlsFingerprint:"d".repeat(64),serverName:"B"}});
async function target(status = "active", chapterProject = "p1") {
  const db = getDatabase();
  await db.runAsync("INSERT OR REPLACE INTO novel_projects(id,name,status,created_at,updated_at) VALUES('p1','书',?,1,1)",[status]);
  await db.runAsync("INSERT OR REPLACE INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('c1',?,'章','原稿',1,1)",[chapterProject]);
}
async function save(input = base) {
  await saveNovelEditDraft(input.projectId,input.chapterId,{title:input.title,content:input.content,savedAt:input.draftSavedAt,baseUpdatedAt:input.baseUpdatedAt,baseContent:input.baseContent});
}
async function permit(mode: "auto"|"explicit", previousSentAt: number|null, freshSource=false): Promise<NovelDraftSendPermit> {
  const previousRecord=previousSentAt===null?null:(await getNovelDraftOutbox()).p1?.c1??null;
  return {connection:(await loadConnection())!,signal:connectionSignal(),mode,previousSentAt,previousRecord,freshSource};
}
async function transport(){
  return getDatabase().getAllAsync<{op_id:string;payload:string;state:string}>("SELECT op_id,payload,state FROM outbox WHERE entity='novel_draft' ORDER BY rowid");
}
const kv = async () => (await getNovelDraftOutbox()).p1?.c1;
beforeEach(async()=>{
  await closeDatabase(); await openDatabase();
  await pairA(); await target(); await save();
});

describe("new v1 draft receipt evidence",()=>{
  it("uses the cross-language frozen-field digest, including Rust Unicode whitespace",()=>{
    const fixture={projectId:"p-1",chapterId:"c-1",title:"\u7ae0\u0085 \u4e00\u3000\u65b0",
      content:"\u884c\u4e00\r\n\u884c\u4e8c\u{1f600}\t\"\u5f15\u53f7\"",draftSavedAt:9,sentAt:11,reviewIssueIds:["r2","r1"]};
    expect(legacyDraftPayloadHash("op-vector",fixture)).toBe("ac66b73ccac546b0b71e5d16d2476acaced96af073d29bde1a994000a374e589");
    expect(legacyDraftPayloadHash("op-vector",{...fixture,title:"\u7ae0 \u4e00 \u65b0",baseUpdatedAt:null,baseContent:""}))
      .toBe(legacyDraftPayloadHash("op-vector",fixture));
    expect(legacyDraftPayloadHash("op-vector",{...fixture,reviewIssueIds:["r1","r2"]}))
      .not.toBe(legacyDraftPayloadHash("op-vector",fixture));
  });
  it("binds the exact original op and survives physical ACK removal, without inventing a review result",async()=>{
    const record=await queueNovelDraftSync(base,await permit("auto",null,true));
    const signal=connectionSignal(),connection=(await loadConnection())!,pending=await buildPendingOps();
    expect(pending).toHaveLength(1);
    const op=pending[0].op,proof=await readCurrentLegacyDraftReceipt("p1","c1",signal,record);
    expect(proof).toMatchObject({opId:op.op_id,acknowledged:false,projectId:"p1",chapterId:"c1",
      payloadHash:legacyDraftPayloadHash(op.op_id,op.patch),pairingId:connection.pairingId});
    expect(proof).not.toHaveProperty("content");
    const db=getDatabase();
    await db.withTransactionAsync(async()=>{
      expect(await acknowledgeLegacyDraftReceiptInTx(db,{...op,patch:{...op.patch,content:"foreign snapshot"}},connection)).toBe(false);
    });
    expect(await settlePush({ack:[op.op_id],conflicts:[]},pending,connection)).toBe(1);
    expect(await transport()).toEqual([]);
    expect(await settlePush({ack:[op.op_id],conflicts:[]},pending,connection)).toBe(0);
    expect(await readCurrentLegacyDraftReceipt("p1","c1",signal,record)).toMatchObject({...proof,acknowledged:true});
    expect(await listLegacyDraftReceiptHistory("p1","c1",signal)).toMatchObject({status:"available",entries:[{opId:op.op_id,acknowledged:true}],nextOffset:null,unreadableCount:0});
    expect(await readCurrentLegacyDraftReceipt("p1","c1",signal,{...record,content:"same timestamp, different text"})).toBeNull();
  });
  it("keeps older confirmed identities but never relabels a later current version",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const [old]=await buildPendingOps(),connection=(await loadConnection())!,signal=connectionSignal();
    const revision={...base,content:"next fixture",draftSavedAt:2000,sentAt:2000};
    await save(revision);
    const second=await queueNovelDraftSync(revision,await permit("auto",first.sentAt));
    const [current]=await buildPendingOps();
    expect(current.op.op_id).not.toBe(old.op.op_id);
    expect(await settlePush({ack:[old.op.op_id],conflicts:[]},[old],connection)).toBe(1);
    expect(await readCurrentLegacyDraftReceipt("p1","c1",signal,first)).toBeNull();
    expect(await readCurrentLegacyDraftReceipt("p1","c1",signal,second)).toMatchObject({opId:current.op.op_id,acknowledged:false});
    const history=await listLegacyDraftReceiptHistory("p1","c1",signal);
    expect(history.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({opId:old.op.op_id,acknowledged:true}),
      expect.objectContaining({opId:current.op.op_id,acknowledged:false}),
    ]));
    await pairB();await target();
    expect(await listLegacyDraftReceiptHistory("p1","c1",signal)).toMatchObject({status:"unavailable",entries:[]});
    expect(await listLegacyDraftReceiptHistory("p1","c1",connectionSignal())).toMatchObject({entries:[]});
    await pairA();await target();
    expect(await listLegacyDraftReceiptHistory("p1","c1",connectionSignal())).toMatchObject({entries:[]});
  });
  it("settles only exact authenticated readback and advances a complete private version",async()=>{
    const record=await queueNovelDraftSync(base,await permit("auto",null,true));
    const signal=connectionSignal(),connection=(await loadConnection())!;
    const plan=await buildLegacyDraftReceiptQueries(connection);
    expect(plan.complete).toBe(true);
    const [batch]=plan.batches;
    const query=batch[0],version="1".repeat(64);
    expect(query.item).toEqual({kind:"draft",id:query.evidence.opId,projectId:"p1",chapterId:"c1",payloadHash:query.evidence.payloadHash});
    expect(await applyLegacyDraftReceiptResults(connection,signal,batch,{version:1,draftReceiptVersion:version,
      receipts:[{...query.item,payloadHash:"2".repeat(64),status:"applied",merged:true,resolvedAt:20}]},100))
      .toEqual({changed:0,complete:false,version:null});
    expect(await readLegacyDraftReceiptWatch(connection)).toEqual({hasPending:true,version:null});
    expect(await readCurrentLegacyDraftReceipt("p1","c1",signal,record)).not.toHaveProperty("remote");
    const result=await applyLegacyDraftReceiptResults(connection,signal,batch,{version:1,draftReceiptVersion:version,
      receipts:[{...query.item,status:"pending",merged:false,resolvedAt:null}]},101);
    expect(result).toEqual({changed:1,complete:true,version});
    await advanceLegacyDraftReceiptWatch(connection,signal,batch,version);
    expect(await readLegacyDraftReceiptWatch(connection)).toEqual({hasPending:true,version});
    expect(await readCurrentLegacyDraftReceipt("p1","c1",signal,record)).toMatchObject({
      acknowledged:false,remoteAvailability:"verified",remote:{status:"pending",resolvedAt:null,merged:false,verifiedAt:101}});
    // Late raw response cannot replace an already observed state.
    expect(await applyLegacyDraftReceiptResults(connection,signal,batch,null,102)).toMatchObject({changed:0,complete:false});
    const next=(await buildLegacyDraftReceiptQueries(connection)).batches[0];
    expect(await applyLegacyDraftReceiptResults(connection,signal,next,{version:1,
      receipts:[{kind:"draft",id:query.item.id,status:"unavailable"}]},103)).toEqual({changed:1,complete:true,version:null});
    await advanceLegacyDraftReceiptWatch(connection,signal,next,null);
    expect(await readCurrentLegacyDraftReceipt("p1","c1",signal,record)).toMatchObject({
      remoteAvailability:"unavailable",remote:{status:"pending",verifiedAt:101}});
    expect(await readLegacyDraftReceiptWatch(connection)).toEqual({hasPending:true,version:null});
  });
  it("does not advance a receipt watch past a newer bound submission",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const connection=(await loadConnection())!,signal=connectionSignal(),version="4".repeat(64);
    const [batch]=(await buildLegacyDraftReceiptQueries(connection)).batches;
    const settled=await applyLegacyDraftReceiptResults(connection,signal,batch,{version:1,draftReceiptVersion:version,
      receipts:[{...batch[0].item,status:"rejected",merged:false,resolvedAt:30}]},40);
    expect(settled).toMatchObject({changed:1,complete:true});
    const next={...base,content:"new bound operation",draftSavedAt:2000,sentAt:2000};
    await save(next);await queueNovelDraftSync(next,await permit("auto",first.sentAt));
    await advanceLegacyDraftReceiptWatch(connection,signal,batch,version);
    expect(await readLegacyDraftReceiptWatch(connection)).toEqual({hasPending:true,version:null});
    expect((await listLegacyDraftReceiptHistory("p1","c1",signal)).entries).toEqual(expect.arrayContaining([
      expect.objectContaining({opId:batch[0].item.id,remote:expect.objectContaining({status:"rejected"})}),
    ]));
  });  it("does not reconstruct an old unbound v1 submission from its ACK",async()=>{
    const record=await queueNovelDraftSync(base,await permit("auto",null,true));
    const pending=await buildPendingOps(),connection=(await loadConnection())!;
    // Synthetic pre-upgrade fixture: the old app retained only the v1
    // snapshot and physical outbox, with no original receipt identity binding.
    await getDatabase().runAsync("DELETE FROM kv WHERE key LIKE 'novel.draftReceipt.v1:%' OR key LIKE 'novel.draftReceiptCurrent.v1:%'");
    expect(await settlePush({ack:[pending[0].op.op_id],conflicts:[]},pending,connection)).toBe(0);
    expect(await readCurrentLegacyDraftReceipt("p1","c1",connectionSignal(),record)).toBeNull();
    expect((await listLegacyDraftReceiptHistory("p1","c1",connectionSignal())).entries).toEqual([]);
    expect((await buildLegacyDraftReceiptQueries(connection)).batches).toEqual([]);
  });  it("rolls back the queue if its exact ledger cannot bind; never backfills a legacy record",async()=>{
    const db=getDatabase();
    await db.execAsync("CREATE TRIGGER receipt_write_failure BEFORE INSERT ON kv WHEN NEW.key LIKE 'novel.draftReceipt.v1:%' BEGIN SELECT RAISE(ABORT,'fixture receipt failure'); END");
    try {
      await expect(queueNovelDraftSync(base,await permit("auto",null,true))).rejects.toThrow();
      expect(await transport()).toEqual([]);
      expect(await kv()).toBeUndefined();
      expect(await listLegacyDraftReceiptHistory("p1","c1",connectionSignal())).toMatchObject({entries:[]});
    } finally { await db.execAsync("DROP TRIGGER receipt_write_failure"); }
  });
});
describe("novel_draft destination isolation",()=>{
  it("可信新稿可自动入队；同章最新快照替换同授权发送记录，身份不泄露到 wire",async()=>{
    const first = await queueNovelDraftSync(base,await permit("auto",null,true));
    expect(first.destination).toBe(novelDraftDestination(await loadConnection()));
    const newInput={...base,content:"第二版',正文",draftSavedAt:2000,sentAt:2000};
    await save(newInput);
    const next=await queueNovelDraftSync(newInput,await permit("auto",first.sentAt));
    const pending=await buildPendingOps();
    expect(next.content).toBe(newInput.content);
    expect(await countPendingSyncOps()).toBe(1);
    expect((await transport())).toHaveLength(1);
    expect(pending[0].op).toMatchObject({entity:"novel_draft",id:"p1:c1",patch:{content:newInput.content,baseContent:"原本",reviewIssueIds:["issue-a"]}});
    expect(pending[0].op.patch).not.toHaveProperty("destination");
    await settlePush({ack:[pending[0].op.op_id],conflicts:[]},pending);
    expect(await transport()).toEqual([]);
    expect((await kv())?.content).toBe(newInput.content);
  });
  it("同实例、证书与授权仅更换地址：原 op_id 保留，旧在途上下文未授权重新创建",async()=>{
    await queueNovelDraftSync(base,await permit("auto",null,true));
    const oldPermit=await permit("explicit",1000);
    const original=(await buildPendingOps())[0].op.op_id;
    await saveConnection({token,meta:{...meta,baseUrl:"https://192.0.2.99:47822",host:"192.0.2.99"}});
    expect((await buildPendingOps())[0].op.op_id).toBe(original);
    await expect(queueNovelDraftSync(base,oldPermit)).rejects.toMatchObject({code:"cancelled"});
  });
  it("换电脑同 ID 仍隔离旧稿；本机内容保留，显式授权新电脑产生新 ID 且不泄漏旧基线",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const old=(await transport())[0];
    await pairB();
    expect(await buildPendingOps()).toEqual([]);
    expect(await countPendingSyncOps()).toBe(0);
    expect(await transport()).toEqual([{...old,state:"held"}]);
    expect((await kv())?.held).toBe(true);
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(base.content);
    expect(await getDatabase().getFirstAsync("SELECT id FROM novel_chapters WHERE id='c1'")).toBeNull();
    await target();
    await expect(queueNovelDraftSync(base,await permit("auto",first.sentAt))).rejects.toThrow();
    const newRecord=await queueNovelDraftSync(base,await permit("explicit",first.sentAt));
    expect(newRecord.destination).toBe(novelDraftDestination(await loadConnection()));
    expect(newRecord.held).toBeUndefined();
    expect(newRecord.baseUpdatedAt).toBeNull();
    expect(newRecord.baseContent).toBe("");
    expect(newRecord.reviewIssueIds).toEqual([]);
    const pending=await buildPendingOps();
    expect(pending).toHaveLength(1);
    expect(pending[0].op.op_id).not.toBe(old.op_id);
    expect(pending[0].op.patch).not.toHaveProperty("baseContent");
    expect(await transport()).toContainEqual({...old,state:"held"});
  });
  it("旧版本未绑定信封不自动发送/不计入可发送数；旧正文及快照仍保留",async()=>{
    const raw=JSON.stringify({type:"create",patch:base});
    await getDatabase().runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at) VALUES('old-legacy','novel_draft','p1:c1',0,?,1)",[raw]);
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,JSON.stringify({p1:{c1:{...base,status:"pending"}}}));
    expect(await buildPendingOps()).toEqual([]);
    expect(await countPendingSyncOps()).toBe(0);
    await expect(queueNovelDraftSync(base,await permit("auto",1000))).rejects.toThrow();
    expect(await transport()).toEqual([{op_id:"old-legacy",payload:raw,state:"pending"}]);
    const authorized=await queueNovelDraftSync(base,await permit("explicit",1000));
    expect(authorized.baseContent).toBe("");
    expect(await transport()).toContainEqual({op_id:"old-legacy",payload:raw,state:"held"});
  });
  it("不同章节各自入队，移除仅清指定章节；损坏的同目标信封无半截数据上传",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    await getDatabase().runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('c2','p1','章2','原稿2',1,1)");
    const second={...base,chapterId:"c2",title:"第二章",content:"章2正文"};
    await save(second);
    await queueNovelDraftSync(second,await permit("auto",null,true));
    await getDatabase().runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at) VALUES('bad-op','novel_draft','p1:bad',0,?,1)",[
      JSON.stringify({type:"create",destination:first.destination,patch:{projectId:"p1"}}),
    ]);
    expect((await buildPendingOps()).map(x=>x.targetId)).toEqual(["p1:c1","p1:c2"]);
    await removeNovelDraftSync("p1","c1",first);
    expect((await buildPendingOps()).map(x=>x.targetId)).toEqual(["p1:c2"]);
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(base.content);
  });
  it("A→B→同 A 已隔离的授权不自动恢复",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    await pairB(); await pairA(); await target();
    expect(await buildPendingOps()).toEqual([]);
    expect((await kv())?.held).toBe(true);
    await expect(queueNovelDraftSync(base,await permit("auto",first.sentAt))).rejects.toThrow();
  });
  it.each(["tombstone","missing","foreign"] as const)("parent volume %s blocks both first and replacement sends without dropping local or frozen evidence",async boundary=>{
    const volume=(rev:number,projectId="p1"):Change=>({entity:"novel_volume",id:"fixture-volume",rev,deleted:false,updated_at:rev,
      fields:{projectId,title:"fixture volume",sortOrder:0,createdAt:1,updatedAt:rev}});
    const chapter=(rev:number,volumeId="fixture-volume"):Change=>({entity:"novel_chapter",id:"c1",rev,deleted:false,updated_at:rev,
      fields:{projectId:"p1",volumeId,title:"章",content:"原稿",wordCount:2,sortOrder:0,createdAt:1,updatedAt:rev}});
    const other:Change={entity:"novel_project",id:"other-book",rev:3,deleted:false,updated_at:3,
      fields:{name:"other book",status:"active",createdAt:3,updatedAt:3}};
    expect((await applyPullChanges([volume(1),chapter(2),other])).applied).toBe(3);
    const readCatalog=()=>listNovelChapters("p1",connectionSignal());
    expect(await readCatalog()).toMatchObject([{id:"c1",volumeId:"fixture-volume"}]);
    const invalidate=async(rev:number)=>{
      const change=boundary==="tombstone"?{...volume(rev),deleted:true,fields:{}}:
        boundary==="missing"?chapter(rev,"parent-not-yet-present"):volume(rev,"other-book");
      const result=await applyPullChanges([change]);
      expect(boundary==="tombstone"?result.deleted:result.applied).toBe(1);
      expect(await readCatalog()).toEqual([]);
      expect(await getDatabase().getFirstAsync("SELECT project_id,volume_id,deleted_at,content FROM novel_chapters WHERE id='c1'"))
        .toEqual({project_id:"p1",volume_id:boundary==="missing"?"parent-not-yet-present":"fixture-volume",deleted_at:null,content:"原稿"});
    };
    const restore=async(rev:number)=>{
      const result=await applyPullChanges([boundary==="missing"?chapter(rev):volume(rev)]);
      expect(result.applied).toBe(1);
      expect(await readCatalog()).toMatchObject([{id:"c1",volumeId:"fixture-volume"}]);
    };
    const frozen=async()=>({
      raw:await getSetting(NOVEL_DRAFT_OUTBOX_KEY),outbox:await transport(),
      draft:await getNovelEditDrafts(),conflicts:await listSyncConflicts(),
    });

    // The user confirms a once-visible chapter; the incoming pull changes its
    // parent before the write starts. Neither explicit nor auto admits a new op.
    const firstAuto=await permit("auto",null,true),firstExplicit=await permit("explicit",null,true);
    await invalidate(4);
    const initial=await frozen();expect(initial.outbox).toEqual([]);
    await expect(queueNovelDraftSync(base,firstAuto)).rejects.toThrow("有效小说目录");
    await expect(queueNovelDraftSync(base,firstExplicit)).rejects.toThrow("有效小说目录");
    expect(await frozen()).toEqual(initial);

    await restore(5);
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const next={...base,content:"后续保留的本机文字",draftSavedAt:2000,sentAt:2000};await save(next);
    const nextAuto=await permit("auto",first.sentAt),nextExplicit=await permit("explicit",first.sentAt);
    await invalidate(6);
    const prior=await frozen();expect(prior.outbox).toHaveLength(1);
    expect((await kv())?.content).toBe(base.content);
    expect(prior.draft.p1.c1.content).toBe(next.content);
    await expect(queueNovelDraftSync(next,nextAuto)).rejects.toThrow("有效小说目录");
    await expect(queueNovelDraftSync(next,nextExplicit)).rejects.toThrow("有效小说目录");
    expect(await frozen()).toEqual(prior);

    // Once actual parent is visible again, a newly observed legitimate send
    // may replace the original same-source version; no permanent denial.
    await restore(7);
    const accepted=await queueNovelDraftSync(next,await permit("explicit",first.sentAt));
    expect(accepted.content).toBe(next.content);
    const rows=await transport();expect(rows).toHaveLength(1);
    expect(rows[0].op_id).not.toBe(prior.outbox[0].op_id);
    expect((await buildPendingOps())[0].op.patch.content).toBe(next.content);
  });

  it("只接收当前镜像真实属于作品的章节；归档、错项目、丢章皆拒绝且本机数据不变",async()=>{
    for (const [status, chapterProject] of [["archived","p1"],["active","foreign"]]) {
      await target(status,chapterProject);
      await expect(queueNovelDraftSync(base,await permit("explicit",null))).rejects.toThrow();
    }
    await getDatabase().runAsync("DELETE FROM novel_chapters WHERE id='c1'");
    await expect(queueNovelDraftSync(base,await permit("explicit",null))).rejects.toThrow();
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(base.content);
    expect(await transport()).toEqual([]);
    expect(await kv()).toBeUndefined();
  });
  it("事务异常保留原队列和提交状态；新草稿仍在本机，旧状态不是假成功",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const original=await transport();
    const latest={...base,content:"新的未提交草稿",draftSavedAt:3000,sentAt:3000};
    await save(latest);
    await getDatabase().execAsync("CREATE TRIGGER reject_novel_queue BEFORE INSERT ON outbox WHEN NEW.entity='novel_draft' BEGIN SELECT RAISE(ABORT,'disk-write simulated'); END");
    await expect(queueNovelDraftSync(latest,await permit("auto",first.sentAt))).rejects.toThrow("disk-write simulated");
    expect(await transport()).toEqual(original);
    expect(await kv()).toEqual(first);
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(latest.content);
    await getDatabase().execAsync("DROP TRIGGER reject_novel_queue");
    const second=await queueNovelDraftSync(latest,await permit("auto",first.sentAt));
    expect(second.content).toBe(latest.content);
    await expect(removeNovelDraftSync("p1","c1",first)).rejects.toThrow();
    await removeNovelDraftSync("p1","c1",second);
    expect(await transport()).toEqual([]);
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(latest.content);
  });
});


// Actual server branch mobile_sync/novel_draft_sync.rs returns record_missing
// with no server_record if a once-valid chapter is missing/archived by push time.
// The response is synthetic; all queue, settlement, removal and conflict reads
// below are production SQLite code. No actual desktop/server/user DB is touched.
describe("novel draft confirmed send-record removal closes its exact transport conflict",()=>{
  it("清除本机发送记录同时只清对应 B 冲突，A 隔离旧队列与 B 另一章冲突不变",async()=>{
    const savedA=await queueNovelDraftSync(base,await permit("auto",null,true));
    const heldA={...(await transport())[0],state:"held"};
    await pairB();
    await target();
    const savedB=await queueNovelDraftSync(base,await permit("explicit",savedA.sentAt));
    expect(savedB.destination).not.toBe(savedA.destination);
    await getDatabase().runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('c2','p1','章2','原稿2',1,1)");
    const second={...base,chapterId:"c2",title:"第二章",content:"保留另一章"};
    await save(second);
    await queueNovelDraftSync(second,await permit("auto",null,true));

    const sent=await buildPendingOps();
    expect(sent.map(x=>x.targetId).sort()).toEqual(["p1:c1","p1:c2"]);
    const own=sent.find(x=>x.targetId==="p1:c1")!;
    const other=sent.find(x=>x.targetId==="p1:c2")!;
    await settlePush({ack:[],conflicts:sent.map(x=>({op_id:x.op.op_id,reason:"record_missing",server_record:null}))},sent);
    expect(await countSyncConflicts()).toBe(2);
    const otherConflict=(await listSyncConflicts()).find(c=>c.op_id===other.op.op_id);
    expect(otherConflict).toBeDefined();
    const otherTransport=(await transport()).find(row=>row.op_id===other.op.op_id);
    expect(otherTransport?.state).toBe("conflict");
    expect((await transport()).find(row=>row.op_id===own.op.op_id)?.state).toBe("conflict");

    await removeNovelDraftSync("p1","c1",savedB);
    expect(await kv()).toBeUndefined();
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(base.content);
    expect(await transport()).toEqual([heldA,otherTransport]);
    expect((await getNovelDraftOutbox()).p1.c2.content).toBe(second.content);
    // The badge and list both must lose the removed receipt, not just the queue row.
    expect(await listSyncConflicts()).toEqual([otherConflict]);
    expect(await countSyncConflicts()).toBe(1);
  });

  it("冲突清理实际写入失败时整次移除回滚，快照、原队列、冲突、本机正文均保留",async()=>{
    const saved=await queueNovelDraftSync(base,await permit("auto",null,true));
    const sent=await buildPendingOps();
    expect(sent).toHaveLength(1);
    await settlePush({ack:[],conflicts:[{op_id:sent[0].op.op_id,reason:"record_missing",server_record:null}]},sent);
    const priorRows=await transport();
    const priorConflicts=await listSyncConflicts();
    expect(priorConflicts).toHaveLength(1);
    const db=getDatabase();
    await db.execAsync("CREATE TRIGGER reject_novel_conflict_cleanup BEFORE DELETE ON sync_conflicts WHEN OLD.entity='novel_draft' AND OLD.target_id='p1:c1' BEGIN SELECT RAISE(ABORT,'conflict-cleanup simulated'); END");
    await expect(removeNovelDraftSync("p1","c1",saved)).rejects.toThrow("conflict-cleanup simulated");
    expect(await transport()).toEqual(priorRows);
    expect(await listSyncConflicts()).toEqual(priorConflicts);
    expect(await kv()).toEqual(saved);
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(base.content);
    await db.execAsync("DROP TRIGGER reject_novel_conflict_cleanup");
    await removeNovelDraftSync("p1","c1",saved);
    expect(await listSyncConflicts()).toEqual([]);
    expect(await countSyncConflicts()).toBe(0);
    expect(await transport()).toEqual([]);
    expect(await kv()).toBeUndefined();
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(base.content);
  });

  it("移除仍在途的记录后迟到的失败回执不能重新生成冲突（现有正向控制）",async()=>{
    const saved=await queueNovelDraftSync(base,await permit("auto",null,true));
    const sent=await buildPendingOps();
    expect(sent).toHaveLength(1);
    await removeNovelDraftSync("p1","c1",saved);
    await settlePush({ack:[],conflicts:[{op_id:sent[0].op.op_id,reason:"record_missing",server_record:null}]},sent);
    expect(await transport()).toEqual([]);
    expect(await listSyncConflicts()).toEqual([]);
    expect(await countSyncConflicts()).toBe(0);
    expect(await kv()).toBeUndefined();
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(base.content);
  });
});

async function createScopedFrozenFixture(){
  const draft=await saveScopedNovelDraft(await readScopedNovelDraft("p1","c1"),
    {title:"scoped",content:"仅属于本机v2的冻结正文",savedAt:3000,baseUpdatedAt:900,baseContent:"基线"});
  const receipt=await enqueueScopedDraftDelivery(draft,await readScopedDraftReceipt("p1","c1"),{opId:"scoped-fixture-id",sentAt:3001});
  return {receipt,candidate:await readScopedDraftTransport(receipt)};
}

describe("scoped draft queue never enters legacy grouping/cleanup",()=>{
  it("same-target real scoped service row and unknown/malformed markers all survive v1 replacement/removal/ACK",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const original=(await buildPendingOps())[0];
    const {receipt,candidate}=await createScopedFrozenFixture();
    const db=getDatabase();
    const legacyEnvelope={type:"create",patch:{...base,content:"不可误发"},destination:first.destination};
    const protectedFixtures=[
      ["unknown-v",JSON.stringify({...legacyEnvelope,scopedDraftVersion:9})],
      ["null-v",JSON.stringify({...legacyEnvelope,scopedDraftVersion:null})],
      ["malformed-v",JSON.stringify({...legacyEnvelope,scopedDraftVersion:2,patch:{projectId:"p1"}})],
      ["broken-json",'{"type":"create","scopedDraftVersion":'],
      ["malformed-legacy",JSON.stringify({...legacyEnvelope,patch:{projectId:"p1"}})],
    ];
    for(const [opId,payload] of protectedFixtures)await db.runAsync(
      "INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at) VALUES(?,'novel_draft','p1:c1',0,?,1)",[opId,payload]);
    const protectedRows=(await transport()).filter(row=>row.op_id!==original.op.op_id);
    const consent=await getSetting(scopedDraftConsentKey(candidate.op.op_id)),receiptRaw=await getSetting(scopedDraftReceiptKey(receipt));
    expect(protectedRows).toHaveLength(6);
    // Scope and malformed checks happen BEFORE target grouping, so neither
    // newer nor older v2 rows can swallow the actual independent v1 batch.
    expect(await buildPendingOps()).toEqual([original]);
    expect(await countPendingSyncWork()).toMatchObject({pendingOps:1,protectedDrafts:6});
    const newer={...base,content:"v1第二版",draftSavedAt:2000,sentAt:2000};
    await save(newer);
    const updated=await queueNovelDraftSync(newer,await permit("auto",first.sentAt));
    const [sent]=await buildPendingOps();expect(sent.op.patch.content).toBe(newer.content);expect(sent.outboxOpIds).toHaveLength(1);
    expect((await transport()).filter(row=>row.op_id!==sent.op.op_id)).toEqual(protectedRows);
    await settlePush({ack:[sent.op.op_id],conflicts:[]},[sent]);
    expect(await transport()).toEqual(protectedRows);
    await removeNovelDraftSync("p1","c1",updated);
    expect(await transport()).toEqual(protectedRows);
    expect(await countPendingSyncWork()).toMatchObject({pendingOps:0,protectedDrafts:6});
    expect(await buildPendingOps()).toEqual([]);
    expect(await getSetting(scopedDraftConsentKey(candidate.op.op_id))).toBe(consent);
    expect(await getSetting(scopedDraftReceiptKey(receipt))).toBe(receiptRaw);
  });

  it.each(["ack", "conflict"] as const)("forged stale %s batch cannot mutate a scoped operation or its ordinary v1 peer",async(kind)=>{
    await queueNovelDraftSync(base,await permit("auto",null,true));
    const sent=(await buildPendingOps())[0];
    const {candidate}=await createScopedFrozenFixture();
    const injected:PendingOp={...sent,outboxOpIds:[...sent.outboxOpIds,candidate.op.op_id]};
    const before=await transport(),conflicts=await listSyncConflicts();
    const result=kind==="ack"?{ack:[sent.op.op_id],conflicts:[]}:
      {ack:[],conflicts:[{op_id:sent.op.op_id,reason:"record_missing" as const,server_record:null}]};
    await expect(settlePush(result,[injected])).rejects.toMatchObject({code:"scoped_draft_transport_guard"});
    expect(await transport()).toEqual(before);expect(await listSyncConflicts()).toEqual(conflicts);
    expect(await buildPendingOps()).toEqual([sent]);
    const direct:PendingOp={entity:"novel_draft",targetId:candidate.op.id,outboxOpIds:[candidate.op.op_id],op:candidate.op};
    await expect(settlePush({ack:[candidate.op.op_id],conflicts:[]},[direct])).rejects.toMatchObject({code:"scoped_draft_transport_guard"});
    expect(await transport()).toEqual(before);
  });

  it("a later protected same-target conflict does not hide older valid v1 conflict",async()=>{
    await queueNovelDraftSync(base,await permit("auto",null,true));
    const [legacy]=await buildPendingOps();
    await settlePush({ack:[],conflicts:[{op_id:legacy.op.op_id,reason:"record_missing",server_record:null}]},[legacy]);
    const {candidate}=await createScopedFrozenFixture();
    const db=getDatabase();
    await db.runAsync("INSERT INTO sync_conflicts(op_id,entity,target_id,reason,created_at) VALUES(?,'novel_draft','p1:c1','record_missing',2)",[candidate.op.op_id]);
    expect(await listSyncConflicts()).toMatchObject([{op_id:legacy.op.op_id}]);
    expect(await countSyncConflicts()).toBe(1);
    expect(await countPendingSyncWork()).toMatchObject({protectedDrafts:1});
    expect(await db.getAllAsync("SELECT op_id FROM sync_conflicts ORDER BY rowid")).toEqual([{op_id:legacy.op.op_id},{op_id:candidate.op.op_id}]);
  });

  it("legacy pairing hold/reset never marks scoped bytes held, or removes its separately retained conflict evidence",async()=>{
    await queueNovelDraftSync(base,await permit("auto",null,true));
    const legacy=(await transport())[0];
    const {receipt,candidate}=await createScopedFrozenFixture();
    const scoped=(await transport()).find(row=>row.op_id===candidate.op.op_id)!;
    const db=getDatabase();
    // Defensive fixture: a legacy conflict record somehow exists for a v2
    // frozen row; old pairing cleanup cannot discard that recovery evidence.
    await db.runAsync("INSERT INTO sync_conflicts(op_id,entity,target_id,reason,created_at) VALUES(?,'novel_draft','p1:c1','record_missing',1)",[candidate.op.op_id]);
    await db.runAsync("INSERT INTO sync_conflicts(op_id,entity,target_id,reason,created_at) VALUES('orphan-unknown','novel_draft','p1:retired','record_missing',1)");
    const persisted=await getSetting(scopedDraftReceiptKey(receipt));
    await pairB();await resetSyncState();
    expect(await transport()).toEqual([{...legacy,state:"held"},scoped]);
    expect(await getSetting(scopedDraftReceiptKey(receipt))).toBe(persisted);
    expect(await db.getFirstAsync("SELECT op_id FROM sync_conflicts WHERE op_id=?",[candidate.op.op_id])).toEqual({op_id:candidate.op.op_id});
    // No row proves the orphan is v1 or v2: retain its identity and do not
    // hide it under the protected-row filter or delete it during pairing reset.
    expect(await listSyncConflicts()).toMatchObject([{op_id:"orphan-unknown"}]);expect(await countSyncConflicts()).toBe(1);
    expect(await buildPendingOps()).toEqual([]);
    expect(await countPendingSyncWork()).toMatchObject({pendingOps:0,protectedDrafts:1});
  });
});

// These tests manipulate only the isolated SQLite fixture database and
// persisted test strings, never the user's real library.
describe("legacy receipt raw-preserving transactional writes",()=>{
  const sibling='"damagedSibling": { "futureCounter":9007199254740993, "future": [1, {"escaped":"a,b}"}] }';
  const other='"futureBook": [ { "ext":900719925474099312345 } ]';
  const opaque='"futureEvidence": { "counter":9007199254740993, "data": ["a}b", null] }';
  const mapWithSiblings=(record?:string)=>'{  "p1": { '+sibling+(record===undefined?'':', "c1":'+record)+'  }, '+other+' }';

  it("正常首次入队/移除只修改目标slot，合法未知和损坏兄弟记录原字节均不变",async()=>{
    const before=mapWithSiblings();
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,before);
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const after=(await getSetting(NOVEL_DRAFT_OUTBOX_KEY))!;
    expect(after).toContain(sibling);expect(after).toContain(other);
    expect((await getNovelDraftOutbox()).p1.c1).toEqual(first);
    expect((await buildPendingOps())[0].op.patch.content).toBe(base.content);
    await removeNovelDraftSync("p1","c1",first);
    expect(await transport()).toEqual([]);
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(before);
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(base.content);
  });

  it("同一授权更新目标已知字段时保留目标未知原值且不送上wire；撤回未知扩展不可静默删除",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const encoded=JSON.stringify(first).slice(0,-1)+', '+opaque+'}';
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,mapWithSiblings(encoded));
    const newer={...base,content:"确认第二版",draftSavedAt:2000,sentAt:2000};
    await save(newer);
    const updated=await queueNovelDraftSync(newer,await permit("auto",first.sentAt));
    const stored=(await getSetting(NOVEL_DRAFT_OUTBOX_KEY))!;
    expect(stored).toContain(sibling);expect(stored).toContain(other);expect(stored).toContain(opaque);
    expect((await getNovelDraftOutbox()).p1.c1).toEqual(updated);
    const pending=await buildPendingOps();
    expect(pending).toHaveLength(1);expect(pending[0].op.patch.content).toBe(newer.content);
    expect(pending[0].op.patch).not.toHaveProperty("futureEvidence");
    await expect(removeNovelDraftSync("p1","c1",updated)).rejects.toThrow("原始数据已保留");
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(stored);
    expect(await buildPendingOps()).toEqual(pending);
  });

  it.each(["{broken","[]","null",'{"p1":{"c1":null}}','{"p1":{"c1":{"title":"bad","status":"pending"}}}','{"p1":{},"p1":{}}'])(
    "损坏或含目标重复键的原map %s 不得被当空写入",async original=>{
      await setSetting(NOVEL_DRAFT_OUTBOX_KEY,original);
      await expect(queueNovelDraftSync(base,await permit("auto",null,true))).rejects.toThrow("原始数据已保留");
      expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(original);
      expect(await transport()).toEqual([]);
      expect((await getNovelEditDrafts()).p1.c1.content).toBe(base.content);
    },
  );

  it("同 sentAt 但已恢复为不同内容的record不允许旧确认再发送、撤回或覆盖真实本机证据",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const observed=await permit("explicit",first.sentAt);
    const restored={...first,content:"恢复记录的不同正文"};
    const raw=mapWithSiblings(JSON.stringify(restored));
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,raw);
    const newer={...base,content:"新编辑稿",draftSavedAt:2000,sentAt:2000};await save(newer);
    const before=await transport();
    await expect(queueNovelDraftSync(newer,observed)).rejects.toThrow("发送记录已改变");
    await expect(removeNovelDraftSync("p1","c1",first)).rejects.toThrow("发送记录已改变");
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(raw);
    expect(await transport()).toEqual(before);
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(newer.content);
  });

  it("原始map CAS未成功时，真实队列新增/删除和冲突删除整事务回滚",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const [sent]=await buildPendingOps();
    await settlePush({ack:[],conflicts:[{op_id:sent.op.op_id,reason:"record_missing",server_record:null}]},[sent]);
    const original=mapWithSiblings(JSON.stringify(first));await setSetting(NOVEL_DRAFT_OUTBOX_KEY,original);
    const db=getDatabase(),before=await transport(),conflicts=await listSyncConflicts();
    await db.execAsync("CREATE TRIGGER reject_legacy_raw_cas BEFORE UPDATE ON kv WHEN NEW.key='novel.draftOutbox.v1' BEGIN SELECT RAISE(IGNORE); END");
    const newer={...base,content:"CAS未成功的正文",draftSavedAt:2000,sentAt:2000};await save(newer);
    await expect(queueNovelDraftSync(newer,await permit("explicit",first.sentAt))).rejects.toThrow("原有本机发送记录已变化");
    expect(await transport()).toEqual(before);expect(await listSyncConflicts()).toEqual(conflicts);
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(original);
    await expect(removeNovelDraftSync("p1","c1",first)).rejects.toThrow("原有本机发送记录已变化");
    expect(await transport()).toEqual(before);expect(await listSyncConflicts()).toEqual(conflicts);
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(original);
    expect((await getNovelEditDrafts()).p1.c1.content).toBe(newer.content);
    await db.execAsync("DROP TRIGGER reject_legacy_raw_cas");
  });

  it("换源仅在可核对条目设置held，未知扩展/兄弟原始字节保留，不冒充新源同章授权",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const raw=mapWithSiblings(JSON.stringify(first).slice(0,-1)+', '+opaque+'}');
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,raw);
    const before=await transport();
    await pairB();await target();
    const held=(await getSetting(NOVEL_DRAFT_OUTBOX_KEY))!;
    expect(held).toContain(sibling);expect(held).toContain(other);expect(held).toContain(opaque);
    expect((await kv())?.held).toBe(true);
    expect(await transport()).toEqual(before.map(row=>({...row,state:"held"})));
    await expect(queueNovelDraftSync(base,await permit("explicit",first.sentAt))).rejects.toThrow("扩展数据");
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(held);
    expect(await transport()).toEqual(before.map(row=>({...row,state:"held"})));
  });

  it("损坏根在换源时保持原字节，已有物理旧授权仍安全held",async()=>{
    await queueNovelDraftSync(base,await permit("auto",null,true));
    const before=await transport(),bad='{"p1":{';
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,bad);await pairB();
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(bad);
    expect(await transport()).toEqual(before.map(row=>({...row,state:"held"})));
    expect(await buildPendingOps()).toEqual([]);
  });

  it("换源时物理legacy hold未实际落库必须回滚，不能在返回原源时偷偷重发",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const raw=mapWithSiblings(JSON.stringify(first));await setSetting(NOVEL_DRAFT_OUTBOX_KEY,raw);
    const before=await transport(),db=getDatabase();
    await db.execAsync("CREATE TRIGGER reject_legacy_hold BEFORE UPDATE ON outbox WHEN OLD.entity='novel_draft' AND NEW.state='held' BEGIN SELECT RAISE(IGNORE); END");
    await expect(pairB()).rejects.toThrow("未能完整隔离旧草稿发送队列");
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(raw);
    expect(await transport()).toEqual(before);
  });

  it("native CAS已执行但事务尚在等待时开启新配对，旧提交在COMMIT前撤销；同电脑新代不继承此次写入",async()=>{
    const first=await queueNovelDraftSync(base,await permit("auto",null,true));
    const raw=mapWithSiblings(JSON.stringify(first));await setSetting(NOVEL_DRAFT_OUTBOX_KEY,raw);
    const before=await transport();
    const newer={...base,content:"旧配对在途写入",draftSavedAt:2000,sentAt:2000};await save(newer);
    const observed=await permit("explicit",first.sentAt);
    let entered!:()=>void,release!:()=>void;
    const didWrite=new Promise<void>(resolve=>entered=resolve),wait=new Promise<void>(resolve=>release=resolve);
    const db=getDatabase(),actual=db.runAsync.bind(db);
    let gate=true;
    const spy=vi.spyOn(db,"runAsync").mockImplementation(async(sql,...params)=>{
      const result=await actual(sql,...params);
      if(gate&&sql.startsWith("UPDATE kv SET value=? WHERE key=? AND value=?")&&JSON.stringify(params).includes(NOVEL_DRAFT_OUTBOX_KEY)){
        gate=false;entered();await wait;
      }
      return result;
    });
    try{
      const attempt=queueNovelDraftSync(newer,observed).then(()=>null,error=>error);
      await didWrite;
      const next=pairA(); // invalidate immediately; same destination keeps original physical row
      release();
      expect(await attempt).toMatchObject({code:"cancelled"});
      await next;
      expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(raw);
      expect(await transport()).toEqual(before);
      expect((await getNovelEditDrafts()).p1.c1.content).toBe(newer.content);
    }finally{release();spy.mockRestore();}
  });
});
