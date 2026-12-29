// Real mobile SQLite + production encrypted sync client/engine. The injected
// endpoint mirrors desktop's RAW LIMIT/cursor, per-page novel fold and unknown
// capability filtering (mobile_sync/sync.rs:249-320,347-363). It is not Rust HTTP.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../../../db/database";
import {
  applyPullChanges, buildPendingOps, countPendingSyncOps, loadSyncCursor, loadSyncResult, saveSyncCursor, saveSyncResult,
} from "../../../db/sync";
import { connectionSignal, saveConnection } from "../../../db/syncConnection";
import { getNovelEditDrafts, listNovelChapters, saveNovelEditDraft } from "../../../db/novels";
import { captureNovelProgressPermit } from "../../../db/novelProgress";
import { queueNovelProgressSync } from "../../../db/sync";
import { getTask, updateTask } from "../../../db/tasks";
import { AAD_PULL, AAD_PUSH, decryptEnvelope, deriveSyncKey, encryptEnvelope } from "../crypto";
import type { FetchLike } from "../client";
import type { Change, Op } from "../protocol";
import { pullOnlyNow, syncNow } from "../engine";

vi.mock("../../../notifications/reminderEngine",()=>({
  rescheduleAllReminders:vi.fn(async()=>undefined),
}));
const TOKEN="a".repeat(64);
const meta={
  baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,
  serverName:"fixture",deviceId:"fixture-device",platform:"android",instanceId:"fixture-instance",
  fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-24T00:00:00Z",
};
const novelEntities=new Set(["novel_project","novel_volume","novel_chapter","novel_companion"]);
type RawRow={seq:number,change:Change|null};
function chapter(rev:number,id="target",deleted=false):Change{
  return {entity:"novel_chapter",id,rev,deleted,updated_at:deleted?0:rev,
    fields:deleted?{}:{projectId:"p1",volumeId:null,title:id,content:id==="source"?"原来源章":"合章内容",
      wordCount:5,sortOrder:id==="source"?1:0,createdAt:1,updatedAt:rev}};
}
function project():Change{
  return {entity:"novel_project",id:"p1",rev:1,deleted:false,updated_at:1,
    fields:{name:"fixture novel",status:"active",createdAt:1,updatedAt:1}};
}
function task(rev:number,id:string,title:string):Change{
  return {entity:"task",id,rev,deleted:false,updated_at:rev,
    fields:{title,description:"",status:"pending",priority:0,category:null,tags:[],
      dueAt:null,remindAt:null,advanceMinutes:null,recurrenceRule:null,createdAt:1,updatedAt:rev,completedAt:null}};
}
const row=(change:Change):RawRow=>({seq:change.rev,change});
function updates(first:number,count:number):RawRow[]{
  return Array.from({length:count},(_,i)=>row(chapter(first+i)));
}
function filtered(first:number,count:number):RawRow[]{
  // Unknown service log rows occupy RAW limit/cursor but have no wire change.
  return Array.from({length:count},(_,i)=>({seq:first+i,change:null}));
}
function endpoint(raw:RawRow[], options:{afterPush?:(ops:Op[], rows:RawRow[])=>void}={}){
  const pulls:Array<{since:string,limit:number,raw:number,returned:number,next:string}>=[];
  const sent:Op[]=[];
  const fetchImpl:FetchLike=async(url,init)=>{
    const key=await deriveSyncKey(TOKEN);
    if(url.endsWith("/v1/ops")){
      const {ops}=decryptEnvelope(key,AAD_PUSH,JSON.parse(init.body!)) as {ops:Op[]};
      sent.push(...ops);
      options.afterPush?.(ops,raw);
      return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PUSH,{ack:ops.map(op=>op.op_id),conflicts:[]})};
    }
    const query=new URL(url).searchParams;
    const since=query.get("since")??"";
    const limit=Number(query.get("limit"));
    expect(limit).toBe(500);
    const capabilities=(query.get("entities")??"").split(",");
    expect(capabilities).toEqual(["novel_project","novel_volume","novel_chapter","novel_companion"]);
    const rawPage=raw.filter(r=>r.seq>Number(since)).slice(0,limit);
    const next=String(rawPage.at(-1)?.seq??Number(since));
    const latest=new Map<string,number>();
    for(const r of rawPage){
      if(r.change&&novelEntities.has(r.change.entity)) latest.set(r.change.entity+":"+r.change.id,r.seq);
    }
    const wire=rawPage.flatMap(r=>{
      const change=r.change;
      if(!change) return [];
      if(novelEntities.has(change.entity)&&latest.get(change.entity+":"+change.id)!==r.seq) return [];
      return [change];
    });
    pulls.push({since,limit,raw:rawPage.length,returned:wire.length,next});
    return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PULL,{cursor:next,changes:wire})};
  };
  return {fetchImpl,pulls,sent};
}
async function visible(){return (await listNovelChapters("p1")).map(x=>x.id);}
beforeEach(async()=>{
  await closeDatabase();await openDatabase();await saveConnection({token:TOKEN,meta});
  expect((await applyPullChanges([project(),chapter(2),chapter(3,"source")])).applied).toBe(3);
  await saveSyncCursor("3");
});

describe("raw server cursor, not folded wire count, bounds pull pagination",()=>{
  it("500原始章更新折为1后继续本轮拉取合章墓碑及普通任务；本机草稿仍原样",async()=>{
    await saveNovelEditDraft("p1","source",{title:"本机草稿",content:"私稿内容",savedAt:10,baseUpdatedAt:3,baseContent:"原来源章"});
    const privateBefore=await getNovelEditDrafts();
    const server=endpoint([...updates(4,500),row(chapter(504,"source",true)),row(task(505,"later-task","后页普通任务"))]);
    expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:3,applied:2,deleted:1,pushed:0});
    expect(server.pulls.map(x=>[x.since,x.raw,x.returned,x.next])).toEqual([
      ["3",500,1,"503"],["503",2,2,"505"],["505",0,0,"505"],
    ]);
    expect(await visible()).toEqual(["target"]);
    expect(await loadSyncCursor()).toBe("505");
    expect((await getTask("later-task"))?.title).toBe("后页普通任务");
    expect(await getNovelEditDrafts()).toEqual(privateBefore);
    expect(server.sent).toEqual([]);
  });

  it("全过滤的 advancing 空页不是终点；后台纯拉取继续墓碑但不发送旧章接力",async()=>{
    const permit=await captureNovelProgressPermit(connectionSignal());
    expect(permit).not.toBeNull();
    expect(await queueNovelProgressSync({
      projectId:"p1",chapterId:"source",chapterTitle:"source",paragraphIndex:1,mode:"read",percent:36,
      day:"2026-12-24",updatedAt: new Date(2026,11,24,15,42,0).getTime(),
    },permit!)).toBe("queued");
    const pending=await buildPendingOps();
    expect(pending).toHaveLength(1);
    const server=endpoint([...filtered(4,500),row(chapter(504,"source",true))]);
    expect(await pullOnlyNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:1,deleted:1,pushed:0});
    expect(server.pulls.map(x=>[x.since,x.raw,x.returned,x.next])).toEqual([
      ["3",500,0,"503"],["503",1,1,"504"],["504",0,0,"504"],
    ]);
    expect(await visible()).toEqual(["target"]);
    expect(await loadSyncCursor()).toBe("504");
    expect(server.sent).toEqual([]);
    expect(await buildPendingOps()).toEqual(pending);
    expect(await countPendingSyncOps()).toBe(1);
  });

  it("MAX_PAGES仍严格限制每阶段10页；下次同步从最后原始游标继续",async()=>{
    const server=endpoint([...updates(4,5000),row(chapter(5004,"source",true))]);
    expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:10,applied:10,deleted:0,pushed:0,pullComplete:false});
    expect(await loadSyncResult()).toMatchObject({pullComplete:false});
    expect(server.pulls).toHaveLength(10);
    expect(await loadSyncCursor()).toBe("5003");
    expect(await visible()).toEqual(["target","source"]);
    expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:1,deleted:1,pushed:0,pullComplete:true});
    expect(await loadSyncResult()).toMatchObject({pullComplete:true});
    expect(server.pulls.slice(10).map(x=>[x.since,x.next])).toEqual([["5003","5004"],["5004","5004"]]);
    expect(await loadSyncCursor()).toBe("5004");
    expect(await visible()).toEqual(["target"]);
  });

  it("首轮受阻普通任务与后续墓碑跨页，ACK后重放只补尚未应用序号",async()=>{
    await applyPullChanges([task(4,"local-task","原任务")]);
    await saveSyncCursor("4");
    await updateTask("local-task",{title:"本机待推"});
    const pending=await buildPendingOps();
    expect(pending).toHaveLength(1);
    // Earlier server commit of this exact local op had an unknown/lost ACK.
    // Its existing rev504 change blocks on local outbox during the first pull;
    // replaying its same op_id is idempotently ACKed without creating a new log.
    const server=endpoint([...updates(5,499),row(task(504,"local-task","本机待推")),row(chapter(505,"source",true))],{
      afterPush:(ops)=>{
        expect(ops).toHaveLength(1);
        expect(ops[0].op_id).toBe(pending[0].op.op_id);
      },
    });
    expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:3,applied:2,deleted:1,pushed:1});
    expect(server.pulls.map(x=>[x.since,x.next])).toEqual([
      ["4","504"],["504","505"],["505","505"],
      ["4","504"],["504","505"],["505","505"],
    ]);
    expect(await visible()).toEqual(["target"]);
    expect((await getTask("local-task"))?.title).toBe("本机待推");
    expect(await countPendingSyncOps()).toBe(0);
    expect(await loadSyncCursor()).toBe("505");
    const source=await getDatabase().getFirstAsync<{server_rev:number,deleted_at:number|null}>(
      "SELECT server_rev,deleted_at FROM novel_chapters WHERE id='source'");
    expect(source?.server_rev).toBe(505);
    expect(source?.deleted_at).not.toBeNull();
  });

  it("稳定空游标才是终点（控制，不增加无消息的网络请求）",async()=>{
    const server=endpoint([]);
    expect(await pullOnlyNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:0,applied:0,pushed:0});
    expect(server.pulls.map(x=>[x.since,x.next])).toEqual([["3","3"]]);
    expect(await loadSyncCursor()).toBe("3");
  });

  it("异常同游标带数据不得落库或反复追页（防御性协议控制）",async()=>{
    const calls:string[]=[];
    const fetchImpl:FetchLike=async(url)=>{
      calls.push(url);
      const key=await deriveSyncKey(TOKEN);
      return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PULL,{cursor:"3",changes:[chapter(4,"source",true)]})};
    };
    await expect(pullOnlyNow({fetchImpl})).rejects.toMatchObject({kind:"validation"});
    expect(calls).toHaveLength(1);
    expect(await visible()).toEqual(["target","source"]);
    expect(await loadSyncCursor()).toBe("3");
  });

  it("异常游标循环告警并保持最后确认游标（防御性协议控制）",async()=>{
    const calls:string[]=[];
    const fetchImpl:FetchLike=async(url)=>{
      const since=new URL(url).searchParams.get("since")??"";
      calls.push(since);
      const key=await deriveSyncKey(TOKEN);
      return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PULL,{cursor:since==="3"?"4":"3",changes:[]})};
    };
    await expect(pullOnlyNow({fetchImpl})).rejects.toMatchObject({kind:"validation"});
    expect(calls).toEqual(["3","4"]);
    expect(await loadSyncCursor()).toBe("4");
    expect(await visible()).toEqual(["target","source"]);
  });

  it("折叠页后下一页墓碑在途换配A→B；旧响应不能删除B同ID章节或覆写B游标",async()=>{
    const server=endpoint([...updates(4,500),row(chapter(504,"source",true))]);
    let entered!:()=>void;
    const secondEntered=new Promise<void>((resolve)=>{entered=resolve;});
    let release!:()=>void;
    const gate=new Promise<void>((resolve)=>{release=resolve;});
    const fetchImpl:FetchLike=async(url,init)=>{
      const since=new URL(url).searchParams.get("since");
      if(since==="503"){
        entered();
        // 模拟原生网络忽略abort、仍迟到回包；本机来源/事务必须独立拒绝。
        await gate;
      }
      return server.fetchImpl(url,init);
    };
    const old=syncNow({fetchImpl});
    const observed=old.then(value=>({value}),error=>({error}));
    try {
      // 旧实现提前结束，不让红测因等不到第二页而超时。
      const gotSecond=await Promise.race([secondEntered.then(()=>true),observed.then(()=>false)]);
      expect(gotSecond).toBe(true);
      await saveConnection({token:TOKEN,meta:{...meta,instanceId:"fixture-B",deviceId:"fixture-B",serverName:"B",tlsFingerprint:"c".repeat(64)}});
      await applyPullChanges([project(),chapter(2),chapter(3,"source")]);
      await saveSyncCursor("3");
    } finally {
      release();
    }
    expect(await observed).toMatchObject({error:{kind:"validation",code:"cancelled"}});
    expect(await visible()).toEqual(["target","source"]);
    expect(await loadSyncCursor()).toBe("3");
    expect(server.sent).toEqual([]);
  });

  it("完整同步第一阶段达cap但ACK后二次pull确认终点，结果以最后阶段为准",async()=>{
    const permit=await captureNovelProgressPermit(connectionSignal());
    expect(permit).not.toBeNull();
    expect(await queueNovelProgressSync({
      projectId:"p1",chapterId:"target",chapterTitle:"target",paragraphIndex:1,mode:"read",percent:36,
      day:"2026-12-24",updatedAt:new Date(2026,11,24,15,42,0).getTime(),
    },permit!)).toBe("queued");
    const server=endpoint([...updates(4,5000),row(chapter(5004,"source",true))]);
    expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:11,applied:10,deleted:1,pushed:1,pullComplete:true});
    expect(server.pulls).toHaveLength(12);
    expect(server.sent).toHaveLength(1);
    expect(await loadSyncResult()).toMatchObject({pullComplete:true});
    expect(await loadSyncCursor()).toBe("5004");
    expect(await visible()).toEqual(["target"]);
  });

  it("二次拉取最后阶段到页限未确认终点，即使本机接力已ACK也不能报全部拉完",async()=>{
    const permit=await captureNovelProgressPermit(connectionSignal());
    expect(permit).not.toBeNull();
    expect(await queueNovelProgressSync({
      projectId:"p1",chapterId:"target",chapterTitle:"target",paragraphIndex:1,mode:"read",percent:36,
      day:"2026-12-24",updatedAt:new Date(2026,11,24,15,42,0).getTime(),
    },permit!)).toBe("queued");
    // Concurrent desktop changes arrive between phases, not from the handoff ACK.
    const server=endpoint([],{afterPush:(_ops,raw)=>{raw.push(...updates(4,5000),row(chapter(5004,"source",true)));}});
    expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:10,applied:10,deleted:0,pushed:1,pullComplete:false});
    expect(server.pulls).toHaveLength(11);
    expect(await countPendingSyncOps()).toBe(0);
    expect(await loadSyncCursor()).toBe("5003");
    expect(await loadSyncResult()).toMatchObject({pullComplete:false});
    expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:1,deleted:1,pushed:0,pullComplete:true});
  });

  it("持久化的未确认终点只属于原配对；新配对与旧v1结果保持未知",async()=>{
    const server=endpoint(updates(4,5000));
    expect(await pullOnlyNow({fetchImpl:server.fetchImpl})).toMatchObject({pullComplete:false});
    expect(await loadSyncResult()).toMatchObject({pullComplete:false});
    await saveConnection({token:TOKEN,meta:{...meta,instanceId:"fixture-B",deviceId:"fixture-B",serverName:"B",tlsFingerprint:"c".repeat(64)}});
    expect((await loadSyncResult())?.pullComplete).toBeUndefined();
    await saveSyncResult({at:1,pulled:2,applied:2,deleted:0,stale:0,deferred:0,rejected:0,skipped:0,pushed:0,conflicts:0});
    expect((await loadSyncResult())?.pullComplete).toBeUndefined();
    expect(await loadSyncResult()).toMatchObject({pulled:2,applied:2});
  });

});
