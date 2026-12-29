import { beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { applyPullChanges, loadNovelMirrorDestination } from "../sync";
import { clearConnection, connectionSignal, loadConnection, saveConnection } from "../syncConnection";
import {
  createNovelCompanionScope, getNovelCompanionSnapshot, getNovelReviewSeen, getNovelSettingAck,
  NOVEL_REVIEW_SEEN_KEY, NOVEL_REVIEW_SEEN_V2_PREFIX, NOVEL_SETTING_ACK_KEY, NOVEL_SETTING_ACK_V2_PREFIX,
  saveNovelReviewSeen, setNovelSettingAck, type NovelCompanionScope,
} from "../novels";
import { buildReviewSeen, diffReviewSeen, isSettingSnapshotUpdated } from "../../lib/novelCompanion";

const AT=1766000000000;
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",deviceId:"device-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"device-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const legacyAck = '{ "p1": 1766000000000 }';
const legacyReview = '{ "p1": { "legacy-issue": { "status": "open", "updatedAt": 1 } } }';
const pair = (meta=A) => saveConnection({token:"a".repeat(64),meta});
async function currentScope(projectId="p1"): Promise<NovelCompanionScope> {
  const signal=connectionSignal();
  const [row,connection,mirror]=await Promise.all([getNovelCompanionSnapshot(projectId),loadConnection(),loadNovelMirrorDestination()]);
  const scope=createNovelCompanionScope(projectId,row,connection,mirror,signal);
  expect(scope).not.toBeNull();
  return scope!;
}
async function snapshot(source:string, time=AT, rev=1, projectId="p1", issues=true) {
  const payload=JSON.stringify({version:1,projectId,generatedAt:time,changes:[source+"设定"],reviewIssues:issues ? [{id:"issue-"+source,projectId,chapterId:"c1",title:source+"审校",status:"open",updatedAt:time}] : []});
  const result=await applyPullChanges([{entity:"novel_companion",id:projectId,rev,deleted:false,updated_at:time,fields:{payload,generatedAt:time}}]);
  expect(result.applied).toBe(1);
  return currentScope(projectId);
}
async function confirm(scope:NovelCompanionScope) {
  await setNovelSettingAck(scope.projectId,scope.data.generatedAt,scope);
  await saveNovelReviewSeen(scope.projectId,buildReviewSeen(scope.data.reviewIssues),scope);
}
async function states(scope:NovelCompanionScope) {
  return {ack:await getNovelSettingAck(scope.projectId,scope),seen:await getNovelReviewSeen(scope.projectId,scope)};
}
async function persistedCount() {
  return (await getDatabase().getFirstAsync<{n:number}>("SELECT COUNT(*) AS n FROM outbox"))?.n;
}
function deferred(){let release!:()=>void;const done=new Promise<void>(r=>{release=r;});return {done,release};}

beforeEach(async()=>{await closeDatabase();await openDatabase();});

describe("companion local confirmation ownership",()=>{
  it("A→B same project and same generation cannot inherit A; B first visit seeds only B; returning to A retains A history",async()=>{
    await setSetting(NOVEL_SETTING_ACK_KEY,legacyAck); await setSetting(NOVEL_REVIEW_SEEN_KEY,legacyReview);
    await pair(A); const a=await snapshot("A");
    expect(await states(a)).toEqual({ack:null,seen:null}); // unowned v1 is never claimed
    await confirm(a);
    expect(isSettingSnapshotUpdated(a.data,await getNovelSettingAck("p1",a))).toBe(false);
    await pair(B); const b=await snapshot("B");
    expect(isSettingSnapshotUpdated(b.data,await getNovelSettingAck("p1",b))).toBe(true);
    const seen=await getNovelReviewSeen("p1",b);
    expect(seen).toBeNull(); expect(diffReviewSeen(b.data.reviewIssues,seen).updates).toEqual([]);
    await confirm(b);
    expect(await states(b)).toEqual({ack:AT,seen:buildReviewSeen(b.data.reviewIssues)});
    await pair(A); const restored=await snapshot("A");
    expect(await states(restored)).toEqual({ack:AT,seen:buildReviewSeen(a.data.reviewIssues)});
    expect(await getSetting(NOVEL_SETTING_ACK_KEY)).toBe(legacyAck);
    expect(await getSetting(NOVEL_REVIEW_SEEN_KEY)).toBe(legacyReview);
    expect(await persistedCount()).toBe(0);
  });

  it("a delayed A acknowledgement/seen callback after B is confirmed rejects instead of overwriting B",async()=>{
    await pair(A); const a=await snapshot("A"); await confirm(a);
    const lateAck=()=>setNovelSettingAck("p1",a.data.generatedAt,a);
    const lateReview=()=>saveNovelReviewSeen("p1",buildReviewSeen(a.data.reviewIssues),a);
    await pair(B); const b=await snapshot("B",AT+5); await confirm(b);
    expect(a.signal.aborted).toBe(true);
    await expect(lateAck()).rejects.toThrow("重新打开");
    await expect(lateReview()).rejects.toThrow("重新打开");
    expect(await states(a)).toEqual({ack:null,seen:null});
    expect(await states(b)).toEqual({ack:AT+5,seen:buildReviewSeen(b.data.reviewIssues)});
    expect(await persistedCount()).toBe(0);
  });

  it("same route and generation but different raw payload is a new setting snapshot; old raw callbacks reject while review diff uses same route history",async()=>{
    await pair(A); const original=await snapshot("A"); await confirm(original);
    const updated=await snapshot("A-new",AT,2);
    expect(updated.signal).toBe(original.signal);
    expect(updated.snapshot.generatedAt).toBe(original.snapshot.generatedAt);
    expect(await getNovelSettingAck("p1",updated)).toBeNull();
    expect(await getNovelSettingAck("p1",original)).toBeNull();
    const seen=await getNovelReviewSeen("p1",updated);
    expect(seen).toEqual(buildReviewSeen(original.data.reviewIssues));
    expect(diffReviewSeen(updated.data.reviewIssues,seen).newCount).toBe(1);
    await expect(setNovelSettingAck("p1",AT,original)).rejects.toThrow("重新打开");
    await expect(saveNovelReviewSeen("p1",buildReviewSeen(original.data.reviewIssues),original)).rejects.toThrow("重新打开");
    await expect(saveNovelReviewSeen("p1",buildReviewSeen(original.data.reviewIssues),updated)).rejects.toThrow("重新打开");
    await confirm(updated);
    expect(await states(updated)).toEqual({ack:AT,seen:buildReviewSeen(updated.data.reviewIssues)});
  });

  it("same authorization address change preserves scoped acknowledgement; old in-flight UI signal rejects",async()=>{
    await pair(A); const original=await snapshot("A"); await confirm(original);
    await pair({...A,host:"192.0.2.99",baseUrl:"https://192.0.2.99:47822"});
    const moved=await currentScope();
    expect(moved.destination).toBe(original.destination); expect(original.signal.aborted).toBe(true);
    expect(await states(moved)).toEqual({ack:AT,seen:buildReviewSeen(original.data.reviewIssues)});
    await expect(setNovelSettingAck("p1",AT,original)).rejects.toThrow("重新打开");
    await expect(saveNovelReviewSeen("p1",{},moved)).rejects.toThrow("重新打开");
  });

  it("unknown/absent/cross-project/deleted mirror contexts do not silently write either v1 or v2",async()=>{
    await setSetting(NOVEL_SETTING_ACK_KEY,legacyAck); await setSetting(NOVEL_REVIEW_SEEN_KEY,legacyReview);
    await pair(A); const original=await snapshot("A");
    const conn=await loadConnection(), row=await getNovelCompanionSnapshot("p1");
    expect(createNovelCompanionScope("other",row,conn,original.destination,connectionSignal())).toBeNull();
    expect(createNovelCompanionScope("p1",row,conn,"unknown",connectionSignal())).toBeNull();
    expect(createNovelCompanionScope("p1",row,null,original.destination,connectionSignal())).toBeNull();
    expect(createNovelCompanionScope("p1",null,conn,original.destination,connectionSignal())).toBeNull();
    expect(await getNovelSettingAck("p1",null)).toBeNull();
    expect(await getNovelReviewSeen("p1",null)).toBeNull();
    expect(await getNovelReviewSeen("other",original)).toBeNull();
    await expect(setNovelSettingAck("other",AT,original)).rejects.toThrow("重新打开");
    await expect(saveNovelReviewSeen("p1",{},null)).rejects.toThrow("重新打开");
    await applyPullChanges([{entity:"novel_companion",id:"p1",rev:2,deleted:true,updated_at:AT+1,fields:{}}]);
    await expect(setNovelSettingAck("p1",AT,original)).rejects.toThrow("重新打开");
    await expect(saveNovelReviewSeen("p1",buildReviewSeen(original.data.reviewIssues),original)).rejects.toThrow("重新打开");
    await clearConnection();
    expect(await states(original)).toEqual({ack:null,seen:null});
    const rows=await getDatabase().getAllAsync("SELECT key FROM kv WHERE key LIKE ? OR key LIKE ?",[NOVEL_SETTING_ACK_V2_PREFIX+"%",NOVEL_REVIEW_SEEN_V2_PREFIX+"%"]);
    expect(rows).toEqual([]);
    expect(await getSetting(NOVEL_SETTING_ACK_KEY)).toBe(legacyAck);
    expect(await getSetting(NOVEL_REVIEW_SEEN_KEY)).toBe(legacyReview);
    expect(await persistedCount()).toBe(0);
  });

  it("one project's empty initialized seen baseline does not affect another project and a subsequent new issue can be acknowledged",async()=>{
    await pair(A); const p1=await snapshot("empty",AT,1,"p1",false), p2=await snapshot("other",AT,1,"p2");
    expect(await getNovelReviewSeen("p1",p1)).toBeNull();
    await confirm(p1);
    expect(await states(p1)).toEqual({ack:AT,seen:{}});
    expect(await states(p2)).toEqual({ack:null,seen:null});
    const updated=await snapshot("new-issue",AT+1,2,"p1");
    expect(diffReviewSeen(updated.data.reviewIssues,await getNovelReviewSeen("p1",updated)).newCount).toBe(1);
    await confirm(updated);
    expect(diffReviewSeen(updated.data.reviewIssues,await getNovelReviewSeen("p1",updated)).updates).toEqual([]);
  });

  it("while another SQLite transaction has the kv write lock, confirmations reject; after rollback correct current scope can retry",async()=>{
    await pair(A); const current=await snapshot("A");
    const entered=deferred(), release=deferred();
    const tx=getDatabase().withTransactionAsync(async()=>{
      await getDatabase().runAsync("INSERT INTO kv(key,value) VALUES(?,?)",["other.business","pending"]);
      entered.release();await release.done;throw Error("unrelated rollback");
    }).catch((error:unknown)=>error);
    await entered.done;
    try {
      await expect(setNovelSettingAck("p1",AT,current)).rejects.toThrow("请稍后重试");
      await expect(saveNovelReviewSeen("p1",buildReviewSeen(current.data.reviewIssues),current)).rejects.toThrow("请稍后重试");
    } finally {release.release();expect(await tx).toEqual(Error("unrelated rollback"));}
    expect(await states(current)).toEqual({ack:null,seen:null});
    await confirm(current);
    expect(await states(current)).toEqual({ack:AT,seen:buildReviewSeen(current.data.reviewIssues)});
    expect(await persistedCount()).toBe(0);
  });
});
