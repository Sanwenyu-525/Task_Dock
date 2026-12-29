// R11 regression: actual production APIs, local/scoped durability and typed outcomes.
// Actual production APIs, real isolated Node SQLite, actual simulated pair/pull.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as SQLite from "expo-sqlite";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { captureNovelProgressPermit, getLocalNovelProgress, getNovelProgressForCurrentMirror, getNovelDailyWords,
  getNovelDailyWordsForCurrentMirror, recordNovelDailyWordsDelta, recordNovelDailyWordsDeltaDetailed, reportNovelProgress,
  type NovelProgressPermit } from "../novelProgress";
import { applyPullChanges, buildPendingOps, queueNovelProgressSync, settlePush } from "../sync";
import { saveConnection } from "../syncConnection";
import { novelDraftDestination } from "../../lib/sync/novelDraftDestination";
import { getLocalDayKey } from "../../lib/novelDailyGoal";
const D1=new Date(2026,11,24,22,0,0).getTime(),D2=new Date(2026,11,25,8,0,0).getTime();
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const p="p",c="c",countKey="novel.dailyWords.v1.p",positionKey="novel.localProgress.v1.p";
const holdKey=(permit:NovelProgressPermit)=>"novel.localProgressHeld.v1."+JSON.stringify([novelDraftDestination(permit.connection),p]);
const scopeCountKey=(permit:NovelProgressPermit)=>"novel.progressWordsByDestination.v1."+JSON.stringify([novelDraftDestination(permit.connection),p]);
const defer=()=>{let release!:()=>void;const done=new Promise<void>(r=>{release=r});return {done,release};};
async function pair(meta=A,withVolume=false){
  await saveConnection({token:"a".repeat(64),meta});
  const fields={projectId:p,title:meta.serverName+"实际原章",content:"真实正文",wordCount:4,sortOrder:0,createdAt:D1,updatedAt:D1,...(withVolume?{volumeId:"v"}:{})};
  const changes=[{entity:"novel_project" as const,id:p,rev:1,deleted:false,updated_at:D1,fields:{name:meta.serverName+"作品",status:"active",createdAt:D1,updatedAt:D1}},
    ...(withVolume?[{entity:"novel_volume" as const,id:"v",rev:2,deleted:false,updated_at:D1,fields:{projectId:p,title:"第一卷",sortOrder:0,createdAt:D1,updatedAt:D1}}]:[]),
    {entity:"novel_chapter" as const,id:c,rev:3,deleted:false,updated_at:D1,fields}];
  expect((await applyPullChanges(changes)).applied).toBe(changes.length);
  const permit=await captureNovelProgressPermit();if(!permit)throw Error("fixture");return permit;
}
function position(now:number,percent:number,chapterTitle="本机标题"){return {chapterId:c,chapterTitle,paragraphIndex:Math.floor(percent/10),mode:"read" as const,percent,now};}
function report(now:number,percent:number,permit?:NovelProgressPermit,chapterTitle?:string){return reportNovelProgress(p,position(now,percent,chapterTitle),permit);}
function detailed(delta:number,now:number,permit?:NovelProgressPermit){return recordNovelDailyWordsDeltaDetailed(p,delta,now,permit?{permit,chapterId:c}:undefined);}
async function scopedRows(){return getDatabase().getAllAsync<{op_id:string,payload:string,state:string}>("SELECT op_id,payload,state FROM outbox WHERE entity='novel_progress' ORDER BY rowid");}
beforeEach(async()=>{await closeDatabase();await openDatabase()});

describe("R11 exact local/derived counters and durable outcomes",()=>{
  it("actual same-day concurrent positive deltas both survive local and scoped writes; late same-day event still adds",async()=>{
    const permit=await pair();
    const results=await Promise.all([detailed(120,D2+3000,permit),detailed(80,D2+1000,permit)]);
    expect(results.map(r=>r.local)).toEqual(["recorded","recorded"]);expect(results.map(r=>r.scope)).toEqual(["recorded","recorded"]);
    expect(await getNovelDailyWords(p,D2)).toBe(200);expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(200);
    expect(await detailed(20,D2,permit)).toMatchObject({localWords:220,local:"recorded",scope:"recorded"});
    expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(220);
    const outcome=await report(D2+4000,45,permit);expect(outcome).toEqual({local:"saved",delivery:"queued"});
    expect((await buildPendingOps())[0]?.op.patch.todayWords).toBe(220);
  });
  it("legacy v1 valid day remains compatible, new day resets, old day rejects instead of erasing it",async()=>{
    await setSetting(countKey,JSON.stringify({day:getLocalDayKey(D1),words:120,unknown:{keep:true}}));
    expect(await recordNovelDailyWordsDelta(p,80,D1+500)).toBe(200);
    expect(await recordNovelDailyWordsDelta(p,25,D2)).toBe(25);
    const raw=await getSetting(countKey);expect(JSON.parse(raw!).unknown).toEqual({keep:true});
    await expect(detailed(100,D1)).rejects.toMatchObject({code:"stale_day"});
    expect(await getSetting(countKey)).toBe(raw);expect(await getNovelDailyWords(p,D2)).toBe(25);
    expect(await getNovelDailyWords(p,D1)).toBe(0); // existing one-day reader contract
  });
  it("actual older-day callback cannot erase today's local or scoped positive aggregate or its later queue payload",async()=>{
    const permit=await pair(A);
    await detailed(200,D2,permit);
    const rawLocal=await getSetting(countKey), rawScope=await getSetting(scopeCountKey(permit));
    await expect(detailed(50,D1,permit)).rejects.toMatchObject({code:"stale_day"});
    expect(await getSetting(countKey)).toBe(rawLocal);expect(await getSetting(scopeCountKey(permit))).toBe(rawScope);
    expect(await getNovelDailyWords(p,D2)).toBe(200);expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(200);
    expect(await report(D2+1000,60,permit)).toEqual({local:"saved",delivery:"queued"});
    expect((await buildPendingOps())[0]?.op.patch.todayWords).toBe(200);
  });
  it("scope SQL failure cannot roll back local count already committed, or masquerade as scoped success",async()=>{
    const permit=await pair();await detailed(100,D2,permit);
    const oldScope=await getSetting(scopeCountKey(permit));
    await getDatabase().execAsync("CREATE TRIGGER fail_scope_words BEFORE UPDATE ON kv WHEN NEW.key LIKE 'novel.progressWordsByDestination.v1.%' BEGIN SELECT RAISE(ABORT,'scope count failure'); END");
    const result=await detailed(50,D2+500,permit);expect(result).toMatchObject({localWords:150,local:"recorded",scope:"failed"});
    expect(await getNovelDailyWords(p,D2)).toBe(150);expect(await getSetting(scopeCountKey(permit))).toBe(oldScope);
    await getDatabase().execAsync("DROP TRIGGER fail_scope_words");
    expect(await detailed(25,D2+1000,permit)).toMatchObject({localWords:175,scope:"recorded"});
    expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(125); // skipped failed scoped delta not fabricated or double-retried
  });
  it("older scoped day is preserved even if local current aggregate accepts an event",async()=>{
    const permit=await pair();await detailed(200,D2,permit);
    // Synthetic legacy local state differs from independently stored scoped state.
    await setSetting(countKey,JSON.stringify({day:getLocalDayKey(D1),words:100}));
    const oldScope=await getSetting(scopeCountKey(permit));
    expect(await detailed(25,D1+1000,permit)).toMatchObject({localWords:125,local:"recorded",scope:"protected-day"});
    expect(await getSetting(scopeCountKey(permit))).toBe(oldScope);expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(200);
  });
  it("stale A permit after pair B only updates the local count; B scope gets no A words",async()=>{
    const a=await pair(A);await detailed(100,D2,a);
    const b=await pair(B);expect(a.signal.aborted).toBe(true);
    expect(await detailed(50,D2+500,a)).toMatchObject({localWords:150,scope:"protected-scope"});
    expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(0);
    expect(await detailed(20,D2+1000,b)).toMatchObject({localWords:170,scope:"recorded"});
    expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(20);
    expect((await buildPendingOps())).toEqual([]); // scoped count is not a network send
  });
  it("orphan chapter under a deleted volume has no scope authority while local save remains valid", async()=>{
    const permit=await pair(A,true);
    await getDatabase().runAsync("UPDATE novel_volumes SET deleted_at=? WHERE id=?",[D2,"v"]);
    expect(await detailed(20,D2,permit)).toMatchObject({localWords:20,scope:"protected-scope"});
    expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(0);
    expect(await report(D2,50,permit)).toEqual({local:"saved",delivery:"protected-scope"});
    expect(await scopedRows()).toEqual([]);expect((await getLocalNovelProgress(p))?.percent).toBe(50);
  });
  it("actual unrelated write lock cannot acknowledge a local count that will roll back; retry after release counts once",async()=>{
    await recordNovelDailyWordsDelta(p,40,D2);
    const entered=defer(),finish=defer();
    const tx=getDatabase().withTransactionAsync(async()=>{await getDatabase().runAsync("INSERT INTO kv(key,value) VALUES(?,?)",["other.business","temporary"]);entered.release();await finish.done;throw Error("rollback");}).catch(e=>e);
    await entered.done;
    const outcome=detailed(60,D2+1000).then(r=>({r}),e=>({e}));
    try {await Promise.race([outcome,new Promise<void>(r=>setTimeout(r,50))]);} finally {finish.release(); await tx;}
    const result=await outcome;
    if("r" in result)expect(await getNovelDailyWords(p,D2)).toBe(100);
    else {expect(await getNovelDailyWords(p,D2)).toBe(40);expect(await recordNovelDailyWordsDelta(p,60,D2+1000)).toBe(100);}
    expect(await getSetting("other.business")).toBeNull();
  });
});

describe("R11 actual position / scope queue outcomes, never an ACK",()=>{
  it("local unpaired save and same-millisecond update retain old behavior, delayed older event cannot overwrite",async()=>{
    expect(await report(D2,70)).toEqual({local:"saved",delivery:"local-only"});
    expect(await report(D2,72)).toEqual({local:"saved",delivery:"local-only"});
    expect(await report(D2-1000,15)).toEqual({local:"preserved-newer",delivery:"protected-newer"});
    expect((await getLocalNovelProgress(p))?.percent).toBe(72);expect(await scopedRows()).toEqual([]);
  });
  it("real queued scope outcome commits one outbox and canonical chapter; known transport ack is separate",async()=>{
    const permit=await pair();const outcome=await report(D2,60,permit,"私人本机标题");
    expect(outcome).toEqual({local:"saved",delivery:"queued"});
    const rows=await scopedRows();expect(rows).toHaveLength(1);expect(rows[0].state).toBe("pending");
    expect((await getLocalNovelProgress(p))?.chapterTitle).toBe("私人本机标题");
    expect((await getNovelProgressForCurrentMirror(p))?.chapterTitle).toBe("A实际原章");
    const ops=await buildPendingOps();await settlePush({ack:[ops[0].op.op_id],conflicts:[]},ops);
    expect(await scopedRows()).toEqual([]);expect(outcome.delivery).toBe("queued"); // no inferred persistent ACK
  });
  it("new B active position remains; late A uses held only and cannot create/overwrite B queued or newer A-held records",async()=>{
    const a=await pair(A);await report(D2,30,a,"A本机");const aRow=(await scopedRows())[0];
    const b=await pair(B);await report(D2+4000,70,b,"B本机");const latestRows=await scopedRows();
    const active=await getSetting(positionKey);expect(latestRows).toContainEqual({...aRow,state:"held"});
    expect(await report(D2+2000,45,a,"A迟到较新")).toEqual({local:"held",delivery:"protected-scope"});
    expect(await getSetting(positionKey)).toBe(active);expect(JSON.parse((await getSetting(holdKey(a)))!).percent).toBe(45);
    expect(await report(D2+1000,12,a,"A更旧")).toEqual({local:"preserved-newer",delivery:"protected-newer"});
    expect(JSON.parse((await getSetting(holdKey(a)))!).percent).toBe(45);
    expect(await scopedRows()).toEqual(latestRows);expect((await getNovelProgressForCurrentMirror(p))?.percent).toBe(70);
  });
  it("authorized scope queue write failure preserves local confirmation and previous scoped state/outbox",async()=>{
    const permit=await pair();await report(D2,20,permit);
    const rows=await scopedRows(),before=await getNovelProgressForCurrentMirror(p);
    await getDatabase().execAsync("CREATE TRIGGER fail_progress BEFORE INSERT ON outbox WHEN NEW.entity='novel_progress' BEGIN SELECT RAISE(ABORT,'write failure'); END");
    await expect(report(D2+1000,80,permit)).rejects.toMatchObject({code:"novel_progress_queue_failed",message:expect.stringContaining("write failure")});
    expect(await scopedRows()).toEqual(rows);expect(await getNovelProgressForCurrentMirror(p)).toEqual(before);expect((await getLocalNovelProgress(p))?.percent).toBe(80);
    await getDatabase().execAsync("DROP TRIGGER fail_progress");
    expect(await report(D2+2000,85,permit)).toEqual({local:"saved",delivery:"queued"});
    expect(await scopedRows()).toHaveLength(1);
  });
  it("independent scope queue cannot join or roll back a real unrelated transaction",async()=>{
    const permit=await pair();await report(D2,20,permit);const before=await scopedRows();
    const entered=defer(),finish=defer();
    const other=getDatabase().withTransactionAsync(async()=>{await getDatabase().runAsync("INSERT INTO kv(key,value) VALUES(?,?)",["other.business","committed by owner"]);entered.release();await finish.done;});
    await entered.done;
    const input={projectId:p,chapterId:c,chapterTitle:"原章",paragraphIndex:3,mode:"read" as const,percent:80,day:getLocalDayKey(D2),updatedAt:D2+1000};
    const queue=queueNovelProgressSync(input,permit).then(r=>({r}),e=>({e}));
    try {await Promise.race([queue,new Promise<void>(r=>setTimeout(r,50))]);} finally {finish.release();await other;}
    const outcome=await queue;expect(await getSetting("other.business")).toBe("committed by owner");
    if("r" in outcome) {expect(outcome.r).toBe("queued");expect((await getNovelProgressForCurrentMirror(p))?.percent).toBe(80);}
    else {expect(await scopedRows()).toEqual(before);expect(await queueNovelProgressSync(input,permit)).toBe("queued");}
    expect(await scopedRows()).toHaveLength(1);
  });
});


/** Inject a lost response AFTER the real native-simulation SQLite COMMIT.
 * No fake transaction or fabricated success. The row really commits once. */
function loseCommitResponseOnIndependentWrite(n: number) {
  const open = SQLite.openDatabaseAsync;
  let seen = 0;
  return vi.spyOn(SQLite,"openDatabaseAsync").mockImplementation(async (...args) => {
    const db = await open(...args);
    if (args[1]?.useNewConnection && ++seen === n) {
      const exec = db.execAsync.bind(db);
      vi.spyOn(db,"execAsync").mockImplementation(async sql => {
        await exec(sql);
        if (sql === "COMMIT") throw Error("synthetic native reply lost after real commit");
      });
    }
    return db;
  });
}

describe("R11 no fake successful write or replay of unknown commit",()=>{
  it("actual SQLite IGNORE on local counter or position is rejected instead of returning false confirmation",async()=>{
    await recordNovelDailyWordsDelta(p,40,D2);await report(D2,40);
    const beforeWords=await getSetting(countKey),beforePosition=await getSetting(positionKey);
    await getDatabase().execAsync("CREATE TRIGGER ignore_local_words BEFORE UPDATE ON kv WHEN OLD.key='novel.dailyWords.v1.p' BEGIN SELECT RAISE(IGNORE); END");
    await getDatabase().execAsync("CREATE TRIGGER ignore_local_position BEFORE UPDATE ON kv WHEN OLD.key='novel.localProgress.v1.p' BEGIN SELECT RAISE(IGNORE); END");
    await expect(detailed(20,D2+1000)).rejects.toThrow("未实际写入");
    await expect(report(D2+1000,70)).rejects.toThrow("未实际写入");
    expect(await getSetting(countKey)).toBe(beforeWords);expect(await getSetting(positionKey)).toBe(beforePosition);
    await getDatabase().execAsync("DROP TRIGGER ignore_local_words; DROP TRIGGER ignore_local_position;");
    expect(await recordNovelDailyWordsDelta(p,20,D2+1000)).toBe(60);
    expect(await report(D2+1000,70)).toEqual({local:"saved",delivery:"local-only"});
  });
  it("real SQLite IGNORE of queue INSERT or old row DELETE does not report queued or leave more than one row",async()=>{
    const permit=await pair();await report(D2,20,permit);
    const rows=await scopedRows(),before=await getNovelProgressForCurrentMirror(p);
    await getDatabase().execAsync("CREATE TRIGGER ignore_new_queue BEFORE INSERT ON outbox WHEN NEW.entity='novel_progress' BEGIN SELECT RAISE(IGNORE); END");
    await expect(report(D2+1000,60,permit)).rejects.toMatchObject({code:"novel_progress_queue_failed"});
    expect(await scopedRows()).toEqual(rows);expect(await getNovelProgressForCurrentMirror(p)).toEqual(before);expect((await getLocalNovelProgress(p))?.percent).toBe(60);
    await getDatabase().execAsync("DROP TRIGGER ignore_new_queue; CREATE TRIGGER ignore_old_queue BEFORE DELETE ON outbox WHEN OLD.entity='novel_progress' BEGIN SELECT RAISE(IGNORE); END");
    await expect(report(D2+2000,70,permit)).rejects.toMatchObject({code:"novel_progress_queue_failed"});
    expect(await scopedRows()).toEqual(rows);expect(await getNovelProgressForCurrentMirror(p)).toEqual(before);expect((await getLocalNovelProgress(p))?.percent).toBe(70);
    await getDatabase().execAsync("DROP TRIGGER ignore_old_queue");
    expect(await report(D2+3000,80,permit)).toEqual({local:"saved",delivery:"queued"});expect(await scopedRows()).toHaveLength(1);
  });
  it("lost actual local COMMIT acknowledgement never repeats the positive delta; next distinct save counts once",async()=>{
    await recordNovelDailyWordsDelta(p,100,D2);
    const spy=loseCommitResponseOnIndependentWrite(1);
    try {await expect(detailed(40,D2+1000)).rejects.toMatchObject({code:"novel_progress_commit_unknown"});}
    finally {spy.mockRestore();}
    expect(await getNovelDailyWords(p,D2)).toBe(140); // unknown response, actual DB committed once
    expect(await recordNovelDailyWordsDelta(p,20,D2+2000)).toBe(160);
  });
  it("lost actual scoped positive-delta COMMIT response reports local confirmation, never repeats either write",async()=>{
    const permit=await pair();await detailed(100,D2,permit);
    const spy=loseCommitResponseOnIndependentWrite(2);
    try {expect(await detailed(40,D2+1000,permit)).toMatchObject({localWords:140,local:"recorded",scope:"failed"});}
    finally {spy.mockRestore();}
    expect(await getNovelDailyWords(p,D2)).toBe(140);expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(140);
    expect(await detailed(20,D2+2000,permit)).toMatchObject({localWords:160,scope:"recorded"});
    expect(await getNovelDailyWordsForCurrentMirror(p,D2)).toBe(160);
  });
  it("lost actual queue COMMIT response is not a claimed queued result or automatic retry, local and one transport row remain",async()=>{
    const permit=await pair();await report(D2,20,permit);
    const oldRows=await scopedRows();const spy=loseCommitResponseOnIndependentWrite(2);
    try {await expect(report(D2+1000,60,permit)).rejects.toMatchObject({code:"novel_progress_queue_failed"});}
    finally {spy.mockRestore();}
    expect((await getLocalNovelProgress(p))?.percent).toBe(60);expect((await getNovelProgressForCurrentMirror(p))?.percent).toBe(60);
    const rows=await scopedRows();expect(rows).toHaveLength(1);expect(rows[0].op_id).not.toBe(oldRows[0].op_id);
    const pending=await buildPendingOps();expect(pending).toHaveLength(1);expect(pending[0].op.patch.percent).toBe(60);
  });
  it("legacy opaque local position remains raw in held on real source change; unknown corrupt same-source value is not overwritten",async()=>{
    const progress=JSON.stringify({chapterId:c,chapterTitle:"未知旧稿",paragraphIndex:2,mode:"read",percent:35,updatedAt:D1,future:{keep:true}});
    await setSetting(positionKey,progress);const permit=await pair();
    expect(await report(D2,70,permit)).toEqual({local:"saved",delivery:"queued"});
    expect(await getSetting("novel.localProgressHeld.v1."+JSON.stringify([null,p]))).toBe(progress);
    const bad="{a corrupt prior position";await setSetting(positionKey,bad);
    await expect(report(D2+500,80)).rejects.toThrow("原始数据");expect(await getSetting(positionKey)).toBe(bad);
    expect((await getNovelProgressForCurrentMirror(p))?.percent).toBe(70);
  });
});
