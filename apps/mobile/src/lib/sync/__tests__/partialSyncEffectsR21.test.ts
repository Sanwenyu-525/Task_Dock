/* @vitest-environment jsdom */
// Real mobile SQLite, encrypted wire client/engine, actual scheduler/useDataVersion
// and reminder_schedule reconciliation. Only transport and native notification APIs
// are faked; never call an OS notification service or a real desktop.
import React, { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, openDatabase } from "../../../db/database";
import { getSetting } from "../../../db/kv";
import { readAutoSyncState, saveAutoSyncState } from "../../../db/autoSyncState";
import { listReminderSchedules } from "../../../db/reminderSchedule";
import {
  applyPullChanges, buildPendingOps, countPendingSyncOps, loadSyncCursor, loadSyncResult, saveSyncCursor, saveSyncResult,queueNovelDraftSync,
} from "../../../db/sync";
import { connectionSignal, loadConnection, saveConnection } from "../../../db/syncConnection";
import { captureNovelProgressPermit, reportNovelProgress } from "../../../db/novelProgress";
import { createTask, getTask } from "../../../db/tasks";
import { getNovelChapter, getNovelCompanionSnapshot, getNovelEditDrafts, listNovelChapters, saveNovelEditDraft } from "../../../db/novels";
import { listScopedAnnotations } from "../../../db/novelAnnotationSync";
import { novelDraftDestination } from "../novelDraftDestination";
import { parseCompanionHandoff } from "../../novelHandoff";
import { useNovelFreshnessLease } from "../../../app/useNovelFreshnessLease";
import type { NovelChangeWaitOutcome } from "../novelEventWait";
import { useDataVersion } from "../../../app/useDataVersion";
import { AAD_PULL, AAD_PUSH, AAD_NOVEL_RECEIPTS, decryptEnvelope, deriveSyncKey, encryptEnvelope } from "../crypto";
import { syncNow } from "../engine";
import {readCurrentLegacyDraftReceipt,legacyDraftPayloadHash,readLegacyDraftReceiptWatch} from "../../../db/legacyDraftReceipts";
import {
  cancelAutoSync, loadSyncStatus, runAutoSync, setAutoSyncForeground, subscribeSyncCompleted,registerEditorDraftReceiptLease,
} from "../autoSync";
import type { FetchLike, HttpResponseLike } from "../client";
import type { Change, Op } from "../protocol";

const io=vi.hoisted(()=>{
  const notifications=new Map<string,{title:string,at:number}>();
  return {
    fetch:vi.fn<FetchLike>(),
    wait:vi.fn(),
    notifications,
    schedule:vi.fn(async(id:string,title:string,at:number)=>{
      notifications.set(id,{title,at});
      return true;
    }),
    cancel:vi.fn(async(id:string)=>{notifications.delete(id);}),
  };
});
vi.mock("../secureFetch",()=>({createSecureFetch:()=>io.fetch}));
vi.mock("../../net/network",()=>({probeNetworkMetering:()=>"unmetered",probeUnmeteredWifi:()=>true}));
vi.mock("../novelEventWait",()=>({waitForNovelChange:io.wait}));
vi.mock("../../../notifications/actions",()=>({subscribeReminderActions:()=>()=>undefined}));
// Preserve both real reminderEngine and reminders, including the confirmed
// ledger write now owned by reminders. Fake only the Expo native ID/trigger map.
vi.mock("react-native",()=>({Platform:{OS:"android"}}));
vi.mock("expo-notifications",()=>({
  setNotificationChannelAsync:async()=>undefined,
  setNotificationCategoryAsync:async()=>undefined,
  getPermissionsAsync:async()=>({granted:true,canAskAgain:false}),
  requestPermissionsAsync:async()=>({granted:true,canAskAgain:false}),
  AndroidImportance:{DEFAULT:3},
  SchedulableTriggerInputTypes:{DATE:"date"},
  scheduleNotificationAsync:async(request:{
    identifier:string;content:{body:string;data:{taskId:string;kind:string}};trigger:{date:Date};
  })=>{
    const {taskId,kind}=request.content.data;
    if(kind!=="task-reminder"||request.identifier!=="remind-"+taskId)
      throw new Error("unexpected reminder request");
    await io.schedule(taskId,request.content.body,request.trigger.date.getTime());
    return request.identifier;
  },
  cancelScheduledNotificationAsync:async(id:string)=>{
    if(!id.startsWith("remind-"))throw new Error("unexpected notification identifier");
    await io.cancel(id.slice("remind-".length));
  },
  getAllScheduledNotificationsAsync:async()=>[...io.notifications].map(([taskId,entry])=>({
    identifier:"remind-"+taskId,
    content:{data:{kind:"task-reminder",taskId}},
    trigger:{type:"date",value:entry.at},
  })),
}));

const TOKEN="a".repeat(64);
const meta={
  baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,
  serverName:"fixture",deviceId:"fixture-device",platform:"android",instanceId:"fixture-A",
  fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-24T00:00:00Z",
};
function task(rev:number,id:string,title:string,remindAt:number|null=null):Change{
  return {entity:"task",id,rev,deleted:false,updated_at:rev,
    fields:{title,description:"",status:"pending",priority:0,category:null,tags:[],
      dueAt:null,remindAt,advanceMinutes:null,recurrenceRule:null,createdAt:1,updatedAt:rev,completedAt:null}};
}
function chapter(rev:number,id:string,deleted=false):Change{
  return {entity:"novel_chapter",id,rev,deleted,updated_at:deleted?0:rev,
    fields:deleted?{}:{projectId:"p1",volumeId:null,title:id,content:"fixture body "+id,
      wordCount:5,sortOrder:id==="source"?1:0,createdAt:1,updatedAt:rev}};
}
function project():Change{
  return {entity:"novel_project",id:"p1",rev:1,deleted:false,updated_at:1,
    fields:{name:"fixture novel",status:"active",createdAt:1,updatedAt:1}};
}
const refused:HttpResponseLike={ok:false,status:401,json:async()=>({error:"unauthorized"})};
function endpoint(raw:Change[]=[],options:{failPull?:(since:string)=>boolean;failStatus?:403;loseAck?:boolean}={}){
  const pulls:string[]=[];
  const sent:Op[]=[];
  const committed=new Set<string>();
  const fetchImpl:FetchLike=async(url,init)=>{
    const key=await deriveSyncKey(TOKEN);
    if(url.endsWith("/v1/ops")){
      const {ops}=decryptEnvelope(key,AAD_PUSH,JSON.parse(init.body!)) as {ops:Op[]};
      sent.push(...ops);
      for(const op of ops){
        if(committed.has(op.op_id))continue;
        const rev=raw.length?Math.max(...raw.map(c=>c.rev))+1:1;
        raw.push({...task(rev,op.id,"desktop ACK"),fields:{...task(rev,op.id,"desktop ACK").fields,...op.patch}});
        committed.add(op.op_id);
      }
      if(options.loseAck) return {ok:true,status:200,json:async()=>{throw new Error("ACK lost");}};
      return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PUSH,{ack:ops.map(op=>op.op_id),conflicts:[]})};
    }
    const params=new URL(url).searchParams;
    const since=params.get("since")??"";
    const limit=Number(params.get("limit"));
    expect(limit).toBe(500);
    pulls.push(since);
    if(options.failPull?.(since))return options.failStatus===403 ? {ok:false,status:403,json:async()=>({error:"sync_disabled"})} : refused;
    const rows=raw.filter(c=>c.rev>Number(since)).slice(0,limit);
    return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PULL,{
      cursor:String(rows.at(-1)?.rev??Number(since)),changes:rows,
    })};
  };
  return {fetchImpl,pulls,sent,committed,options};
}
let root:ReturnType<typeof createRoot>;
let host:HTMLElement;
function VersionedChapters(){
  const [version]=useDataVersion();
  const [chapters,setChapters]=useState<string[]>([]);
  useEffect(()=>{
    let active=true;
    void listNovelChapters("p1").then(rows=>{
      if(active)setChapters(rows.map(c=>c.id));
    });
    return ()=>{active=false;};
  },[version]);
  return React.createElement("output",{"data-version":version},chapters.join(","));
}
async function showChapters(){
  await act(async()=>{root.render(React.createElement(VersionedChapters));});
  await act(async()=>undefined);
}
function renderedVersion(){return Number(host.querySelector("output")?.getAttribute("data-version"))}
async function seedNovel(){
  expect((await applyPullChanges([project(),chapter(2,"target"),chapter(3,"source")])).applied).toBe(3);
  await saveSyncCursor("3");
  await saveNovelEditDraft("p1","source",{title:"本机私稿",content:"必须保留",savedAt:10,baseUpdatedAt:3,baseContent:"fixture body source"});
}
beforeEach(async()=>{
  (globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  setAutoSyncForeground(false);
  cancelAutoSync();
  await closeDatabase();
  await openDatabase();
  await saveConnection({token:TOKEN,meta});
  await saveSyncCursor("");
  io.notifications.clear();
  io.schedule.mockClear();
  io.cancel.mockClear();
  io.fetch.mockReset();
  io.wait.mockReset();io.wait.mockResolvedValue("unsupported");
  host=document.createElement("div");
  document.body.appendChild(host);
  root=createRoot(host);
});
afterEach(async()=>{
  setAutoSyncForeground(false);
  cancelAutoSync();
  await act(async()=>root.unmount());
  host.remove();
  await closeDatabase();
  vi.useRealTimers();
});
describe("confirmed partial sync effects",()=>{
  it.each(["reader","editor","editor exit","editor source switch"] as const)("private receipt hint respects exact visible source (%s)",async mode=>{
    await saveConnection({token:TOKEN,meta:{...meta,host:"192.168.0.103",baseUrl:"https://192.168.0.103:47822"}});
    await applyPullChanges([project(),chapter(2,"target")]);await saveSyncCursor("2");
    const hostConnection=(await loadConnection())!,signal=connectionSignal();
    const draft={title:"target",content:"synthetic edited draft",savedAt:1000,baseUpdatedAt:2,baseContent:"fixture body target"};
    await saveNovelEditDraft("p1","target",draft);
    const record=await queueNovelDraftSync({projectId:"p1",chapterId:"target",title:draft.title,content:draft.content,
      draftSavedAt:draft.savedAt,baseUpdatedAt:draft.baseUpdatedAt,baseContent:draft.baseContent,sentAt:1001},
      {signal,connection:hostConnection,mode:"explicit",previousRecord:null,previousSentAt:null,freshSource:true});
    const [pending]=await buildPendingOps(),op=pending.op,versionA="a".repeat(64),versionB="b".repeat(64);
    const key=await deriveSyncKey(TOKEN),requests:string[]=[];
    let status:"pending"|"rejected"="pending";
    io.fetch.mockImplementation(async(url,init)=>{
      const path=new URL(url).pathname;requests.push(path);
      if(path==="/v1/ops"){
        const sent=decryptEnvelope(key,AAD_PUSH,JSON.parse(init.body!)) as {ops:Op[]};
        expect(sent.ops.map(o=>o.op_id)).toEqual([op.op_id]);
        return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PUSH,{ack:[op.op_id],conflicts:[]})};
      }
      if(path==="/v1/novel/receipts"){
        const payload=decryptEnvelope(key,AAD_NOVEL_RECEIPTS,JSON.parse(init.body!)) as {version:number;items:object[]};
        const lookup={kind:"draft",id:op.op_id,projectId:"p1",chapterId:"target",payloadHash:legacyDraftPayloadHash(op.op_id,op.patch)};
        expect(payload).toEqual({version:1,items:[lookup]});
        return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_NOVEL_RECEIPTS,{version:1,
          draftReceiptVersion:status==="pending"?versionA:versionB,receipts:[{...lookup,status,merged:false,
            resolvedAt:status==="pending"?null:5000}]})};
      }
      expect(path).toBe("/v1/changes");
      expect(new URL(url).searchParams.get("since")).toBe("2");
      return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PULL,{cursor:"2",changes:[]})};
    });
    expect(await syncNow({fetchImpl:io.fetch})).toMatchObject({pushed:1,pullComplete:true});
    expect(await readLegacyDraftReceiptWatch(hostConnection)).toEqual({hasPending:true,version:versionA});
    let release!:(outcome:NovelChangeWaitOutcome)=>void;
    io.wait.mockImplementation((_pair,_token,_cursor,abort:AbortSignal,_fetch,privateVersion)=>{
      return new Promise<NovelChangeWaitOutcome>(resolve=>{
        if(privateVersion===versionA)release=resolve;
        if(mode!=="editor exit"&&mode!=="editor source switch")abort.addEventListener("abort",()=>resolve("cancelled"),{once:true});
      });
    });
    function MountedReceipt(){
      useNovelFreshnessLease({uid:4,key:mode==="reader"?"novel_reader":"novel_editor",novelProjectId:"p1",novelChapterId:"target"});
      const [version]=useDataVersion(),[display,setDisplay]=useState("");
      useEffect(()=>{
        if(mode!=="reader"&&display==="pending")return registerEditorDraftReceiptLease({projectId:"p1",chapterId:"target",signal});
      },[display]);
      useEffect(()=>{
        let current=true;
        void readCurrentLegacyDraftReceipt("p1","target",signal,record).then(receipt=>{
          if(current)setDisplay(receipt?.remote?.status??"unverified");
        });
        return ()=>{current=false;};
      },[version]);
      return React.createElement("output",{"data-version":version},display);
    }
    vi.useFakeTimers();setAutoSyncForeground(true);
    await act(async()=>root.render(React.createElement(MountedReceipt)));
    await act(async()=>{await vi.advanceTimersByTimeAsync(100);});
    expect(host.textContent).toBe("pending");
    expect(io.wait.mock.calls[0]?.[5]).toBe(versionA);
    const baselineVersion=renderedVersion(),requestCount=requests.length;
    const lastSync=await loadSyncResult();
    if(mode!=="reader"){
      expect(io.wait.mock.calls[0]?.[2]).toBe("0");
      expect(io.wait.mock.calls[0]?.[6]).toBe(true);
    }
    if(mode==="editor exit"){
      await act(async()=>root.render(null));
      await act(async()=>{release("changed");await vi.advanceTimersByTimeAsync(350);});
      expect(requests.slice(requestCount)).toEqual([]);
      expect(await loadSyncResult()).toEqual(lastSync);
      return;
    }
    if(mode==="editor source switch"){
      await saveConnection({token:TOKEN,meta:{...meta,instanceId:"fixture-other",deviceId:"fixture-other",tlsFingerprint:"c".repeat(64)}});
      await act(async()=>{release("changed");await vi.advanceTimersByTimeAsync(350);});
      expect(requests.slice(requestCount)).toEqual([]);
      expect(signal.aborted).toBe(true);
      return;
    }
    status="rejected";
    await act(async()=>{release("changed");await vi.advanceTimersByTimeAsync(350);});
    expect(host.textContent).toBe("rejected");expect(renderedVersion()).toBe(baselineVersion+1);
    expect(await loadSyncCursor()).toBe("2"); // no fake global change required
    expect(await readLegacyDraftReceiptWatch(hostConnection)).toEqual({hasPending:false,version:null});
    expect(requests.slice(requestCount)).toEqual(mode==="reader"?["/v1/changes","/v1/novel/receipts"]:["/v1/novel/receipts"]);
    if(mode==="editor")expect(await loadSyncResult()).toEqual(lastSync);
    expect(requests.filter(p=>p==="/v1/ops")).toHaveLength(1);
    expect((await getNovelEditDrafts()).p1.target.content).toBe(draft.content);
    if(mode==="reader")expect(io.wait.mock.calls.at(-1)?.[5]).toBeUndefined();
    else expect(io.wait).toHaveBeenCalledTimes(1);
  });
  it.each(["empty", "failure", "later edit"] as const)(
    "mounted catalog reflects a committed CLI chapter count while its next page is held (%s)",
    async tail=>{
      const initial=chapter(2,"target");
      await applyPullChanges([project(),{...initial,fields:{...initial.fields,content:"",wordCount:0}}]);
      await saveSyncCursor("2");
      function MountedCount(){
        const [version]=useDataVersion(),[count,setCount]=useState<number|null>(null);
        useEffect(()=>{
          let live=true;
          void listNovelChapters("p1").then(rows=>{
            if(live)setCount(rows.find(c=>c.id==="target")?.wordCount??null);
          });
          return ()=>{live=false;};
        },[version]);
        return React.createElement("output",{"data-version":version},count);
      }
      await act(async()=>{root.render(React.createElement(MountedCount));});
      expect(host.textContent).toBe("0");
      const before=renderedVersion();
      vi.useFakeTimers();
      const revised=chapter(3,"target");
      const rows:Change[]=[{...revised,fields:{...revised.fields,content:"fresh",wordCount:5}}];
      const server=endpoint(rows);
      let held!:()=>void,release!:()=>void;
      const second=new Promise<void>(r=>{held=r;});
      const gate=new Promise<void>(r=>{release=r;});
      const requests:string[]=[];
      const completed=vi.fn(),stop=subscribeSyncCompleted(completed);
      const round=syncNow({fetchImpl:async(url,init)=>{
        const cursor=new URL(url).searchParams.get("since")!;
        requests.push(cursor);
        if(cursor==="3"){
          held();await gate;
          if(tail==="failure")return refused;
        }
        return server.fetchImpl(url,init);
      }});
      const ended=round.then(result=>({result,error:null}),error=>({result:null,error}));
      try{
        await second;
        await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
        expect(host.textContent).toBe("5");
        expect(renderedVersion()).toBe(before+1);
        expect(await loadSyncResult()).toMatchObject({pullComplete:false});
        expect(requests).toEqual(["2","3"]);
        expect(completed).not.toHaveBeenCalled();
        if(tail==="later edit"){
          const next=chapter(4,"target");
          rows.push({...next,fields:{...next.fields,content:"updated!",wordCount:8}});
        }
        await act(async()=>{
          release();
          const outcome=await ended;
          if(tail==="failure")expect(outcome.error).toMatchObject({code:"unauthorized"});
          else expect(outcome.result).toMatchObject({pullComplete:true});
          await vi.advanceTimersByTimeAsync(350);
        });
        expect(requests).toEqual(tail==="later edit"?["2","3","4"]:["2","3"]);
        expect(host.textContent).toBe(tail==="later edit"?"8":"5");
        expect(renderedVersion()).toBe(before+(tail==="later edit"?2:1));
        expect(completed).not.toHaveBeenCalled();
      }finally{release();await ended;stop();}
    }
  );

  it("已提交改期页、后续请求失败：实际本机提醒排期必须重建，空重试不再重复",async()=>{
    const oldAt=Date.now()+120_000, nextAt=oldAt+120_000;
    const raw=[task(1,"reminder","原提醒",oldAt)];
    const server=endpoint(raw);
    await syncNow({fetchImpl:server.fetchImpl});
    expect(await listReminderSchedules()).toMatchObject([{taskId:"reminder",occurrenceAt:oldAt}]);
    expect(io.notifications.get("reminder")).toEqual({title:"原提醒",at:oldAt});
    expect(io.schedule).toHaveBeenCalledTimes(1);

    raw.push(task(2,"reminder","已改期",nextAt));
    server.options.failPull=since=>since==="2";
    await expect(syncNow({fetchImpl:server.fetchImpl})).rejects.toThrow(/401/);
    expect(await getTask("reminder")).toMatchObject({title:"已改期",remindAt:nextAt,serverRev:2});
    expect(await loadSyncCursor()).toBe("2");
    expect.soft(await listReminderSchedules()).toMatchObject([{taskId:"reminder",occurrenceAt:nextAt}]);
    expect.soft(io.notifications.get("reminder")).toEqual({title:"已改期",at:nextAt});
    expect.soft(await loadSyncResult()).toMatchObject({applied:1,pulled:1,deleted:0,pushed:0,pullComplete:false,error:expect.stringContaining("401")});

    server.options.failPull=undefined;
    const before=server.pulls.length;
    expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:0,applied:0,pullComplete:true});
    expect(server.pulls.slice(before)).toEqual(["2"]);
    expect.soft(io.notifications.get("reminder")).toEqual({title:"已改期",at:nextAt});
    expect.soft(io.schedule).toHaveBeenCalledTimes(2);
  });

  it("合章墓碑已提交、后续失败：实际常驻数据版本必须失效，绝不发送成功通知或清理私稿",async()=>{
    await seedNovel();
    const draft=await getNovelEditDrafts();
    await showChapters();
    expect(host.textContent).toBe("target,source");
    const version=renderedVersion();
    const server=endpoint([chapter(4,"source",true)],{failPull:s=>s==="4"});
    io.fetch.mockImplementation(server.fetchImpl);
    const completed=vi.fn();
    const stop=subscribeSyncCompleted(completed);
    try{
      setAutoSyncForeground(true);
      await act(async()=>{
        expect(await runAutoSync("foreground")).toMatchObject({ran:true,error:expect.stringContaining("401")});
      });
      await act(async()=>undefined);
      expect((await listNovelChapters("p1")).map(c=>c.id)).toEqual(["target"]);
      expect(await loadSyncCursor()).toBe("4");
      expect(await getNovelEditDrafts()).toEqual(draft);
      expect(completed).not.toHaveBeenCalled(); // App's attachment hook must remain untouched.
      expect.soft(host.textContent).toBe("target");
      expect.soft(renderedVersion()).toBe(version+1);
      server.options.failPull=undefined;
      await act(async()=>{
        expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pulled:0,applied:0,deleted:0,pullComplete:true});
      });
      expect.soft(host.textContent).toBe("target");
      expect.soft(renderedVersion()).toBe(version+1);
    }finally{stop();}
  });

  it("已有成功时间、已ACK清空队列后再拉失败：30s退避到期仍从真实游标继续，不重发已ACK操作",async()=>{
    vi.useFakeTimers();
    const server=endpoint();
    io.fetch.mockImplementation(server.fetchImpl);
    setAutoSyncForeground(true);
    expect(await runAutoSync("foreground")).toMatchObject({ran:true,result:{pullComplete:true}});
    const completeAt=Number(await getSetting("sync.auto.last_success_at"));
    expect(completeAt).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(1);
    const local=await createTask({title:"local create"});
    expect(await countPendingSyncOps()).toBe(1);
    // Reversible service-disabled failure is retryable at the auto scheduler level;
    // true 401 now deliberately pauses until authorization is verified again.
    server.options.failStatus=403;
    server.options.failPull=s=>s==="1";
    expect(await runAutoSync("local_change")).toMatchObject({ran:true,error:expect.stringContaining("403")});
    expect(await countPendingSyncOps()).toBe(0);
    expect((await getTask(local.id))?.serverRev).toBe(1);
    expect(await loadSyncCursor()).toBe("1");
    expect(server.sent).toHaveLength(1);
    expect(Number(await getSetting("sync.auto.last_success_at"))).toBe(completeAt);
    const next=Number(await getSetting("sync.auto.next_attempt_at"));
    expect(next).toBe(Date.now()+30_000);
    server.options.failPull=undefined;
    const before=server.pulls.length;
    await vi.advanceTimersByTimeAsync(29_999);
    expect(server.pulls).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1000);
    expect.soft(server.pulls.slice(before)).toEqual(["1"]);
    expect(server.sent).toHaveLength(1);
    expect.soft(Number(await getSetting("sync.auto.last_success_at"))).toBeGreaterThan(completeAt);
    expect.soft(Number(await getSetting("sync.auto.next_attempt_at"))).toBe(0);
    expect.soft(await loadSyncStatus()).toMatchObject({phase:"idle",pendingOps:0,lastResult:{pullComplete:true}});
  });

  it("同配对旧版错误结果无partial标记且pending为0：实际到期退避不可被完整成功节流吞掉",async()=>{
    vi.useFakeTimers();
    const server=endpoint();
    io.fetch.mockImplementation(server.fetchImpl);
    setAutoSyncForeground(true);
    expect(await runAutoSync("foreground")).toMatchObject({ran:true,result:{pullComplete:true}});
    const previous=await readAutoSyncState();
    expect(previous.lastSuccessAt).toBeGreaterThan(0);
    // Legacy crash/upgrade boundary: same durable retry state as a failed
    // post-ACK round in the pre-partial-result format, without a new bool.
    await saveSyncResult({at:Date.now(),pulled:0,applied:0,deleted:0,stale:0,deferred:0,rejected:0,skipped:0,pushed:0,conflicts:0,error:"上一轮失败"});
    await saveAutoSyncState(connectionSignal(),{...previous,failures:1,nextAttemptAt:Date.now()+30_000});
    expect((await loadSyncResult())?.pullComplete).toBeUndefined();
    expect(await countPendingSyncOps()).toBe(0);
    setAutoSyncForeground(false);
    setAutoSyncForeground(true);
    const before=server.pulls.length;
    const cursor=await loadSyncCursor();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(server.pulls).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1000);
    expect.soft(server.pulls.slice(before)).toEqual([cursor]);
    expect.soft(Number(await getSetting("sync.auto.last_success_at"))).toBeGreaterThan(previous.lastSuccessAt);
    expect.soft(Number(await getSetting("sync.auto.next_attempt_at"))).toBe(0);
    expect(server.sent).toEqual([]);
  });

  it("未知ACK仍保留同精确op重试，只统计已收到确认的批次",async()=>{
    const local=await createTask({title:"unknown acknowledgement"});
    const pending=await buildPendingOps();
    expect(pending).toHaveLength(1);
    const server=endpoint([task(1,"remote","first committed page")],{loseAck:true});
    await expect(syncNow({fetchImpl:server.fetchImpl})).rejects.toMatchObject({kind:"validation"});
    expect(await loadSyncCursor()).toBe("1");
    expect(await getTask("remote")).toMatchObject({title:"first committed page"});
    expect(await buildPendingOps()).toEqual(pending);
    expect(server.committed.size).toBe(1);
    expect(server.sent.map(op=>op.op_id)).toEqual([pending[0].op.op_id]);
    expect.soft(await loadSyncResult()).toMatchObject({pushed:0,applied:1,error:expect.any(String)});
    server.options.loseAck=false;
    expect(await syncNow({fetchImpl:server.fetchImpl})).toMatchObject({pushed:1,pullComplete:true});
    expect(server.sent.map(op=>op.op_id)).toEqual([pending[0].op.op_id,pending[0].op.op_id]);
    expect(server.committed.size).toBe(1);
    expect(await countPendingSyncOps()).toBe(0);
    expect((await getTask(local.id))?.serverRev).toBe(2);
  });

  it("旧配对先提交页再换配：迟到失败不刷新B数据状态或覆盖B结果",async()=>{
    await seedNovel();
    vi.useFakeTimers();
    const server=endpoint([chapter(4,"source",true)]);
    let reached!:()=>void,release!:()=>void;
    const second=new Promise<void>(resolve=>{reached=resolve;});
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const old=syncNow({fetchImpl:async(url,init)=>{
      if(new URL(url).searchParams.get("since")==="4"){reached();await gate;return refused;}
      return server.fetchImpl(url,init);
    }});
    const done=expect(old).rejects.toMatchObject({code:"cancelled"});
    await second;
    expect(await loadSyncCursor()).toBe("4");
    await saveConnection({token:TOKEN,meta:{...meta,instanceId:"fixture-B",deviceId:"fixture-B",tlsFingerprint:"c".repeat(64)}});
    const b=endpoint([project(),chapter(2,"target"),chapter(3,"source")]);
    await syncNow({fetchImpl:b.fetchImpl});
    await showChapters();
    const before=await loadSyncResult(), version=renderedVersion();
    expect(host.textContent).toBe("target,source");
    await act(async()=>{await vi.advanceTimersByTimeAsync(350);});
    expect(renderedVersion()).toBe(version); // A still outstanding after B became visible.
    await act(async()=>{release();await done;});
    expect(await loadSyncResult()).toEqual(before);
    expect(await loadSyncCursor()).toBe("3");
    expect(host.textContent).toBe("target,source");
    expect(renderedVersion()).toBe(version);
  });

  it("打开 Reader 后真实 CLI-style change hint 驱动加密回读：正文、电脑接力、批注同步可见，无需点进章节",async()=>{
    // A literal private fixture is necessary for the production LAN gate;
    // all I/O remains mocked and the SQLite database is our test harness.
    await saveConnection({token:TOKEN,meta:{...meta,host:"192.168.0.103",baseUrl:"https://192.168.0.103:47822"}});
    const dest=novelDraftDestination(await loadConnection())!;
    const companion=(rev:number,percent:number):Change=>({entity:"novel_companion",id:"p1",rev,deleted:false,updated_at:rev,
      fields:{generatedAt:rev,payload:JSON.stringify({handoff:{computer:{chapterId:"target",chapterTitle:"target",paragraphIndex:0,mode:"read",percent,updatedAt:rev}}})}});
    await applyPullChanges([project(),chapter(2,"target"),companion(3,10)]);
    await saveSyncCursor("3");
    const revised:Change={...chapter(4,"target"),fields:{...chapter(4,"target").fields,content:"桌面新正文",wordCount:5}};
    const annotation:Change={entity:"novel_annotation",id:"12345678-1234-4234-8234-123456789029",rev:6,deleted:false,updated_at:6,
      fields:{projectId:"p1",chapterId:"target",paragraphIndex:0,excerpt:"桌面新",note:"电脑批注",anchorHash:null,chapterHash:null,timestamp:6}};
    const requests:Array<{annotation:boolean;since:number}>=[];
    const key=await deriveSyncKey(TOKEN);
    io.fetch.mockImplementation(async(url)=>{
      const query=new URL(url).searchParams, since=Number(query.get("since"));
      const annotationStream=query.get("entities")==="novel_annotation";
      requests.push({annotation:annotationStream,since});
      const changes=since<6?(annotationStream?[annotation]:[revised,companion(5,75)]):[];
      return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PULL,{cursor:"6",changes,supportedEntities:["novel_annotation"]})};
    });
    let hint!:(value:NovelChangeWaitOutcome)=>void;
    io.wait.mockImplementation((_connection,_token,cursor:string,signal:AbortSignal)=>new Promise<NovelChangeWaitOutcome>(resolve=>{
      if(cursor==="3")hint=resolve;
      signal.addEventListener("abort",()=>resolve("cancelled"),{once:true});
    }));
    function MountedReaderProjection(){
      useNovelFreshnessLease({uid:2,key:"novel_reader",novelProjectId:"p1",novelChapterId:"target"});
      const [version]=useDataVersion(),[display,setDisplay]=useState("");
      useEffect(()=>{
        let active=true;
        void Promise.all([getNovelChapter("target"),getNovelCompanionSnapshot("p1"),listScopedAnnotations(dest)]).then(([source,companionRow,notes])=>{
          if(!active)return;
          const pct=companionRow?parseCompanionHandoff(JSON.parse(companionRow.payload))?.computer?.percent:null;
          setDisplay(`${source?.content}|${pct}|${notes.map(n=>JSON.parse(n.local_json).note).join(",")}`);
        });
        return ()=>{active=false;};
      },[version]);
      return React.createElement("output",{"data-version":version},display);
    }
    vi.useFakeTimers();setAutoSyncForeground(true);
    await act(async()=>root.render(React.createElement(MountedReaderProjection)));
    await act(async()=>{await vi.advanceTimersByTimeAsync(100);});
    expect(host.textContent).toBe("fixture body target|10|");
    expect(io.wait.mock.calls.map(call=>call[2])).toEqual(["3"]);
    expect(requests).toEqual([]);const initialVersion=renderedVersion();
    await act(async()=>{hint("changed");await vi.advanceTimersByTimeAsync(100);});
    expect(host.textContent).toBe("桌面新正文|75|电脑批注");
    expect(renderedVersion()).toBe(initialVersion+1);
    expect(await loadSyncCursor()).toBe("6");
    expect(requests).toEqual([{annotation:false,since:3},{annotation:false,since:6},{annotation:true,since:0},{annotation:true,since:6}]);
    expect(io.wait.mock.calls.map(call=>call[2])).toEqual(["3","6"]);
    expect(await loadSyncResult()).toMatchObject({applied:3,pullComplete:true});
    await act(async()=>{await vi.advanceTimersByTimeAsync(50_000);});
    expect(renderedVersion()).toBe(initialVersion+1);expect(requests).toHaveLength(4);
  });

  it("真实本机阅读接力入队自动唤醒发送、收到准确 ACK，不因空回读重载正文",async()=>{
    await applyPullChanges([project(),chapter(2,"target")]);
    await saveSyncCursor("2");
    const permit=await captureNovelProgressPermit(connectionSignal());expect(permit).not.toBeNull();
    const sent:Op[]=[];const calls:string[]=[];
    const key=await deriveSyncKey(TOKEN);
    // Actual production sync client/engine and SQLite; only the encrypted
    // desktop peer is scripted. Progress ACK does not create a mirror log.
    io.fetch.mockImplementation(async (url,init)=>{
      if(url.endsWith("/v1/ops")){
        calls.push("push");
        const {ops}=decryptEnvelope(key,AAD_PUSH,JSON.parse(init.body!)) as {ops:Op[]};
        sent.push(...ops);
        expect(ops).toMatchObject([{entity:"novel_progress",id:"p1",patch:{chapterId:"target",percent:36}}]);
        return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PUSH,{ack:ops.map(op=>op.op_id),conflicts:[]})};
      }
      const since=new URL(url).searchParams.get("since");expect(since).toBe("2");calls.push("pull");
      return {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PULL,{cursor:"2",changes:[]})};
    });
    await showChapters();expect(host.textContent).toBe("target");
    const version=renderedVersion();
    vi.useFakeTimers();
    setAutoSyncForeground(true);
    await act(async()=>{await vi.advanceTimersByTimeAsync(10);});
    expect(calls).toEqual([]);
    await act(async()=>{
      expect(await reportNovelProgress("p1",{chapterId:"target",chapterTitle:"target",paragraphIndex:0,mode:"read",percent:36},permit!))
        .toMatchObject({delivery:"queued"});
    });
    const pending=await buildPendingOps();expect(pending).toHaveLength(1);
    expect(renderedVersion()).toBe(version);expect(calls).toEqual([]);
    await act(async()=>{await vi.advanceTimersByTimeAsync(8_100);});
    expect(calls).toEqual(["pull","push","pull"]);
    expect(sent.map(op=>op.op_id)).toEqual([pending[0].op.op_id]);
    expect(await countPendingSyncOps()).toBe(0);
    expect(await loadSyncResult()).toMatchObject({pushed:1,pulled:0,applied:0,pullComplete:true});
    expect(renderedVersion()).toBe(version);expect(host.textContent).toBe("target");
    await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});
    expect(sent).toHaveLength(1);
  });

  it("无已确认写入的失败不触发页面失效或提醒对账",async()=>{
    await showChapters();
    const version=renderedVersion();
    const server=endpoint([],{failPull:()=>true});
    await act(async()=>{await expect(syncNow({fetchImpl:server.fetchImpl})).rejects.toThrow(/401/);});
    expect(renderedVersion()).toBe(version);
    expect(io.schedule).not.toHaveBeenCalled();
    expect(io.cancel).not.toHaveBeenCalled();
    expect(await loadSyncCursor()).toBe("");
    expect(await loadSyncResult()).toMatchObject({applied:0,deleted:0,pushed:0,error:expect.stringContaining("401")});
  });
});
