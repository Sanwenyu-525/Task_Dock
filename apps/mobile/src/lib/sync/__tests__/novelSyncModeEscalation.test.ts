// Real mobile SQLite, actual queue and sync engine; replace only the encrypted
// HTTP boundary. Desktop ACK for novel_draft/progress writes no change log
// (mobile_sync/novel_draft_sync.rs, novel_handoff_sync.rs), so a successful
// fixture returns exact op IDs and unchanged pull cursor.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../../../db/database";
import {
  buildPendingOps, countPendingSyncOps, queueNovelDraftSync, queueNovelProgressSync,
} from "../../../db/sync";
import { connectionSignal, loadConnection, saveConnection } from "../../../db/syncConnection";
import { captureNovelProgressPermit } from "../../../db/novelProgress";
import { saveNovelEditDraft, getNovelEditDrafts } from "../../../db/novels";
import type { FetchLike } from "../client";
import { AAD_PULL, AAD_PUSH, decryptEnvelope, deriveSyncKey, encryptEnvelope } from "../crypto";
import { isSyncing, pullOnlyNow, syncNow } from "../engine";
import type { Op } from "../protocol";

vi.mock("../../../notifications/reminderEngine", () => ({
  rescheduleAllReminders: vi.fn(async () => undefined),
}));

const TOKEN = "a".repeat(64);
const time = new Date(2026, 11, 24, 15, 42, 0).getTime();
const A = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822,
  serverName: "测试电脑 A", deviceId: "dev-a", platform: "android", instanceId: "instance-a",
  fingerprint: "01234567", tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-24T00:00:00Z",
};
const B = { ...A, baseUrl:"https://192.0.2.2:47822", host:"192.0.2.2",
  serverName:"测试电脑 B", deviceId:"dev-b", instanceId:"instance-b", tlsFingerprint:"c".repeat(64) };

async function seed(label: string) {
  const db=getDatabase();
  await db.runAsync("INSERT INTO novel_projects(id,name,status,created_at,updated_at) VALUES('p1',?,'active',1,1)",[label]);
  await db.runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('c1','p1',?,'原稿',1,1)",[label]);
}
async function queueProgress(label:string,percent=36){
  const permit=await captureNovelProgressPermit(connectionSignal());
  expect(permit).not.toBeNull();
  expect(await queueNovelProgressSync({
    projectId:"p1",chapterId:"c1",chapterTitle:label,paragraphIndex:2,mode:"read",
    percent,day:"2026-12-24",updatedAt:time,
  },permit!)).toBe("queued");
}
async function queueDraft(){
  const title="第一章",content="测试手机本机正文";
  await saveNovelEditDraft("p1","c1",{title,content,savedAt:time,baseUpdatedAt:1,baseContent:"原稿"});
  await queueNovelDraftSync({
    projectId:"p1",chapterId:"c1",title,content,draftSavedAt:time,baseUpdatedAt:1,baseContent:"原稿",
  },{
    connection:(await loadConnection())!,signal:connectionSignal(),mode:"explicit",previousSentAt:null,previousRecord:null,freshSource:true,
  });
}

function endpoint(options: { holdPull?: boolean; failPull?: boolean; rejectPush?: boolean; unknownPush?: boolean; accepted?: Set<string> }={}) {
  let release!:()=>void;
  const gate=new Promise<void>((resolve)=>{release=resolve;});
  let started!:()=>void;
  const entered=new Promise<void>((resolve)=>{started=resolve;});
  const calls:string[]=[];
  const received:Op[]=[];
  const fetchImpl:FetchLike=async(url,init)=>{
    const push=url.endsWith("/v1/ops");
    calls.push(push?"push":"pull");
    const key=await deriveSyncKey(TOKEN);
    if(push){
      if(options.rejectPush) throw new Error("后台仅拉取本轮不可发小说数据");
      const {ops}=decryptEnvelope(key,AAD_PUSH,JSON.parse(init.body!)) as {ops:Op[]};
      expect(ops.every(op=>op.entity==="novel_draft"||op.entity==="novel_progress")).toBe(true);
      received.push(...ops);
      // Desktop's receipt path is exact-op idempotent; emulate acceptance before
      // the response becomes unknowable without creating another logical commit.
      for(const op of ops) options.accepted?.add(op.op_id);
      if(options.unknownPush) return {ok:true,status:200,json:async()=>{throw new Error("fixture lost push receipt");}};
      return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PUSH,{ack:ops.map(op=>op.op_id),conflicts:[]})};
    }
    if(options.holdPull){started();await gate;}
    if(options.failPull) return {ok:true,status:200,json:async()=>{throw new Error("fixture invalid pull JSON");}};
    const cursor=new URL(url).searchParams.get("since")??"";
    return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PULL,{cursor,changes:[]})};
  };
  return {fetchImpl,entered,release,calls,received};
}

beforeEach(async()=>{
  await closeDatabase();await openDatabase();
  await saveConnection({token:TOKEN,meta:A});await seed("A 章节");
});

describe("novel queued send cannot be swallowed by a background pull-only round",()=>{
  it("后台拉取在途时两次前台完整同步只排一轮，真实草稿+接力 ACK 全清，后台仍仅拉取",async()=>{
    await queueDraft();await queueProgress("A 章节");
    const before=await buildPendingOps();
    expect(before.map(x=>x.entity).sort()).toEqual(["novel_draft","novel_progress"]);
    const background=endpoint({holdPull:true,rejectPush:true});
    const foreground=endpoint();
    const duplicate=endpoint();
    const pull=pullOnlyNow({fetchImpl:background.fetchImpl});
    await background.entered;
    expect(isSyncing()).toBe(true);
    const full=syncNow({fetchImpl:foreground.fetchImpl});
    const secondFull=syncNow({fetchImpl:duplicate.fetchImpl});
    const during={foregroundCalls:[...foreground.calls],duplicateCalls:[...duplicate.calls]};
    background.release();
    const [pullResult,fullResult,secondResult]=await Promise.all([pull,full,secondFull]);
    expect(during).toEqual({foregroundCalls:[],duplicateCalls:[]});
    expect(pullResult.pushed).toBe(0);
    expect(fullResult.pushed).toBe(2);
    expect(secondResult).toEqual(fullResult);
    expect(background.calls).toEqual(["pull"]);
    expect(foreground.calls).toEqual(["pull","push","pull"]);
    expect(duplicate.calls).toEqual([]);
    expect(foreground.received.map(op=>op.op_id).sort()).toEqual(before.map(x=>x.op.op_id).sort());
    expect(await countPendingSyncOps()).toBe(0);
    expect(await buildPendingOps()).toEqual([]);
    expect((await getNovelEditDrafts()).p1.c1.content).toBe("测试手机本机正文");
    expect(isSyncing()).toBe(false);
  });

  it("只发起后台拉取不自动变为完整同步，待发小说快照原样保留（控制）",async()=>{
    await queueProgress("A 章节");
    const original=await buildPendingOps();
    expect(original).toHaveLength(1);
    const background=endpoint({rejectPush:true});
    const result=await pullOnlyNow({fetchImpl:background.fetchImpl});
    expect(result.pushed).toBe(0);
    expect(background.calls).toEqual(["pull"]);
    expect(await buildPendingOps()).toEqual(original);
    expect(await countPendingSyncOps()).toBe(1);
  });

  it("后台拉取失败也不能把明确请求的同源完整同步吞掉，完整轮单独成功 ACK",async()=>{
    await queueProgress("A 章节");
    const background=endpoint({holdPull:true,failPull:true,rejectPush:true});
    const foreground=endpoint();
    const pull=pullOnlyNow({fetchImpl:background.fetchImpl});
    // Attach both observers before releasing the synthetic failed response.
    const pullObserved=pull.then(value=>({value}),error=>({error}));
    await background.entered;
    const full=syncNow({fetchImpl:foreground.fetchImpl});
    const fullObserved=full.then(value=>({value}),error=>({error}));
    background.release();
    expect(await pullObserved).toMatchObject({error:{kind:"validation"}});
    expect(await fullObserved).toMatchObject({value:{pushed:1}});
    expect(background.calls).toEqual(["pull"]);
    expect(foreground.calls).toEqual(["pull","push","pull"]);
    expect(await countPendingSyncOps()).toBe(0);
    expect(isSyncing()).toBe(false);
  });

  it("A 后台在途及待补 full 不能跨配对 A→B；B 可独立同步，新旧队列严格隔离",async()=>{
    await queueProgress("A 章节");
    const oldId=(await buildPendingOps())[0].op.op_id;
    const backgroundA=endpoint({holdPull:true,rejectPush:true});
    const deferredA=endpoint();
    const pullA=pullOnlyNow({fetchImpl:backgroundA.fetchImpl});
    const pullObserved=pullA.then(value=>({value}),error=>({error}));
    await backgroundA.entered;
    const queued=syncNow({fetchImpl:deferredA.fetchImpl});
    const queuedObserved=queued.then(value=>({value}),error=>({error}));

    await saveConnection({token:TOKEN,meta:B});await seed("B 章节");
    await queueProgress("B 章节",72);
    const newId=(await buildPendingOps())[0].op.op_id;
    expect(newId).not.toBe(oldId);
    const foregroundB=endpoint();
    try {
      expect(await syncNow({fetchImpl:foregroundB.fetchImpl})).toMatchObject({pushed:1});
    } finally {
      backgroundA.release();
    }
    expect(await pullObserved).toMatchObject({error:{kind:"validation",code:"cancelled"}});
    expect(await queuedObserved).toMatchObject({error:{kind:"validation",code:"cancelled"}});
    expect(deferredA.calls).toEqual([]);
    expect(foregroundB.received.map(x=>x.op_id)).toEqual([newId]);
    expect(foregroundB.received[0].patch).toMatchObject({chapterTitle:"B 章节",percent:72});
    expect(await countPendingSyncOps()).toBe(0);
    expect(await getDatabase().getAllAsync("SELECT op_id,state FROM outbox WHERE entity='novel_progress' ORDER BY rowid"))
      .toEqual([{op_id:oldId,state:"held"}]);
    expect(isSyncing()).toBe(false);
  });

  it("完整同步先在途时后台调用仍复用该轮，不启动另一条请求（原合同控制）",async()=>{
    await queueDraft();
    const foreground=endpoint({holdPull:true});
    const background=endpoint({rejectPush:true});
    const full=syncNow({fetchImpl:foreground.fetchImpl});
    await foreground.entered;
    const pull=pullOnlyNow({fetchImpl:background.fetchImpl});
    // Only the already started full round may send.
    foreground.release();
    expect(pull).toBe(full);
    expect(await full).toMatchObject({pushed:1});
    expect(await pull).toMatchObject({pushed:1});
    expect(foreground.calls).toEqual(["pull","push","pull"]);
    expect(background.calls).toEqual([]);
    expect(await countPendingSyncOps()).toBe(0);
  });

  it("后台之后合流的 full 遇未知 push 回执只发一次，保留原 op；后来显式重试按同一身份 ACK",async()=>{
    await queueDraft();
    const original=await buildPendingOps();
    expect(original).toHaveLength(1);
    const id=original[0].op.op_id;
    const committed=new Set<string>();
    const background=endpoint({holdPull:true,rejectPush:true});
    const foreground=endpoint({unknownPush:true,accepted:committed});
    const duplicate=endpoint({accepted:committed});
    const pull=pullOnlyNow({fetchImpl:background.fetchImpl});
    await background.entered;
    const one=syncNow({fetchImpl:foreground.fetchImpl});
    const two=syncNow({fetchImpl:duplicate.fetchImpl});
    const oneObserved=one.then(value=>({value}),error=>({error}));
    const twoObserved=two.then(value=>({value}),error=>({error}));
    background.release();
    expect(await pull).toMatchObject({pushed:0});
    expect(await oneObserved).toMatchObject({error:{kind:"validation"}});
    expect(await twoObserved).toMatchObject({error:{kind:"validation"}});
    expect(foreground.calls).toEqual(["pull","push"]);
    expect(duplicate.calls).toEqual([]);
    expect([...committed]).toEqual([id]);
    expect(await buildPendingOps()).toEqual(original);
    expect(await countPendingSyncOps()).toBe(1);
    expect(isSyncing()).toBe(false);

    const explicitRetry=endpoint({accepted:committed});
    expect(await syncNow({fetchImpl:explicitRetry.fetchImpl})).toMatchObject({pushed:1});
    expect(explicitRetry.received.map(op=>op.op_id)).toEqual([id]);
    expect([...committed]).toEqual([id]);
    expect(await countPendingSyncOps()).toBe(0);
  });

});
