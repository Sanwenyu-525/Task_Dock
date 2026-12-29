// R12: strict Shelf reads against actual isolated Node SQLite and real
// pairing/mirror APIs. Only the driver/fault injection is test-only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as SQLite from "expo-sqlite";
import { mkdtempSync, rmdirSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { captureNovelProgressPermit, getNovelProgressForCurrentMirror, getNovelDailyWordsForCurrentMirror,
  recordNovelDailyWordsDelta, reportNovelProgress, type NovelProgressPermit } from "../novelProgress";
import { getNovelDailyGoalView, readNovelShelfCompanionForCurrentMirror, type NovelShelfCompanionRead } from "../novelDailyGoal";
import { connectionSignal, saveConnection } from "../syncConnection";
import { applyPullChanges } from "../sync";
import { novelDraftDestination } from "../../lib/sync/novelDraftDestination";
import { getLocalDayKey } from "../../lib/novelDailyGoal";
const AT = new Date(2026,11,25,8,0,0).getTime();
const D1 = new Date(2026,11,24,12,0,0).getTime();
const p="p",c="c";
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const validPayload={projectId:p,handoff:{computer:{chapterId:c,chapterTitle:"第一章",paragraphIndex:2,mode:"read",percent:40,updatedAt:AT-1000}},dailyGoal:{date:getLocalDayKey(AT),target:1000,restDays:[],todayWords:{computer:250,phone:230,total:480},updatedAt:AT-1000}};
const countKey=(permit:NovelProgressPermit)=>"novel.progressWordsByDestination.v1."+JSON.stringify([novelDraftDestination(permit.connection),p]);
const progressKey=(permit:NovelProgressPermit)=>"novel.progressByDestination.v1."+JSON.stringify([novelDraftDestination(permit.connection),p]);
const ready=(result:NovelShelfCompanionRead)=>{if(result.status!=="ready")throw Error("expected verified read");return result};
async function pull(meta=A){
 expect((await applyPullChanges([{entity:"novel_project",id:p,rev:1,deleted:false,updated_at:AT,fields:{name:meta.serverName+"书",status:"active",createdAt:AT,updatedAt:AT}},{entity:"novel_chapter",id:c,rev:2,deleted:false,updated_at:AT,fields:{projectId:p,title:meta.serverName+"第一章",content:"真实原稿",wordCount:4,sortOrder:0,createdAt:AT,updatedAt:AT}}])).applied).toBe(2);
}
async function pair(meta=A){
 await saveConnection({token:"a".repeat(64),meta});await pull(meta);
 const permit=await captureNovelProgressPermit();if(!permit)throw Error("fixture");return permit;
}
async function snapshot(payload:unknown=validPayload,generatedAt=AT){
 const encoded=typeof payload==="string"?payload:JSON.stringify(payload);
 await getDatabase().runAsync("INSERT OR REPLACE INTO novel_companion_snapshots(project_id,payload,generated_at) VALUES(?,?,?)",[p,encoded,generatedAt]);
}
async function ownProgress(permit?:NovelProgressPermit,phoneWords=350){
 await recordNovelDailyWordsDelta(p,phoneWords,AT,permit?{permit,chapterId:c}:undefined);
 await reportNovelProgress(p,{chapterId:c,chapterTitle:"本机",paragraphIndex:4,mode:"read",percent:80,now:AT},permit);
}
/** Injection is limited to one actual independent read handle, never the old
 * compatibility wrappers or main connection. Other fields still query SQLite. */
function failFieldRead(matches:(sql:string,params:unknown[])=>boolean){
 const open=SQLite.openDatabaseAsync;
 return vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async(...args)=>{
  expect(args[1]?.useNewConnection).toBe(true);
  const db=await open(...args);expect(db).not.toBe(getDatabase());
  const read=db.getFirstAsync.bind(db);
  vi.spyOn(db,"getFirstAsync").mockImplementation(async (sql,...params)=>{
   if(matches(String(sql),params))throw Error("synthetic field SQLite read failure");
   return read(sql,...params);
  });return db;
 });
}
beforeEach(async()=>{await closeDatabase();await openDatabase()});

describe("strict Shelf: genuine empty/zero versus corrupt/read failure",()=>{
 it("genuinely unpaired empty local position and goal are ready null, not failures",async()=>{
  const read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));
  expect(read.source).toBe("local");expect(read.destination).toBeNull();
  expect(read.localProgress).toEqual({status:"ready",value:null});
  expect(read.handoff).toEqual({status:"ready",value:{handoff:{computer:null,phone:null,chapters:[]},generatedAt:null}});
  expect(read.goal).toEqual({status:"ready",value:null});
 });
 it("one actual independent committed source read, true local words win over older same-day snapshot and no outbox mutation",async()=>{
  const permit=await pair();await ownProgress(permit);await snapshot();
  const oldRows=await getDatabase().getAllAsync("SELECT * FROM outbox ORDER BY rowid");
  const open=SQLite.openDatabaseAsync;const spy=vi.spyOn(SQLite,"openDatabaseAsync").mockImplementation(async(...args)=>open(...args));
  let result:NovelShelfCompanionRead;
  try {result=await readNovelShelfCompanionForCurrentMirror(p,AT);expect(spy.mock.calls).toHaveLength(1);expect(spy.mock.calls[0][1]?.useNewConnection).toBe(true);}
  finally{spy.mockRestore();}
  const read=ready(result!);expect(read.source).toBe("mirror");expect(read.destination).toBe(novelDraftDestination(permit.connection));
  expect(read.localProgress).toMatchObject({status:"ready",value:{percent:80,chapterTitle:"A第一章"}});
  expect(read.handoff).toMatchObject({status:"ready",value:{generatedAt:AT,handoff:{computer:{percent:40}}}});
  expect(read.goal).toMatchObject({status:"ready",value:{target:1000,localPhoneWords:350,todayWords:{computer:250,phone:350,total:600}}});
  expect(await getDatabase().getAllAsync("SELECT * FROM outbox ORDER BY rowid")).toEqual(oldRows);
 });
 it("verified live project with no position or local count and real server zero goal is ready zero",async()=>{
  await pair();await snapshot({...validPayload,handoff:{computer:null,phone:null},dailyGoal:{date:getLocalDayKey(AT),target:1000,todayWords:{computer:0,phone:0,total:0}}});
  const read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));
  expect(read.localProgress).toEqual({status:"ready",value:null});
  expect(read.handoff).toMatchObject({status:"ready",value:{handoff:{computer:null,phone:null}}});
  expect(read.goal).toMatchObject({status:"ready",value:{target:1000,localPhoneWords:0,todayWords:{computer:0,phone:0,total:0}}});
 });
 it("nonempty corrupt local/scoped position is failed, not null; valid handoff and goal survive",async()=>{
  const permit=await pair();await ownProgress(permit);await snapshot();
  const raw="{unreadable older position";await setSetting(progressKey(permit),raw);
  const read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));
  expect(read.localProgress).toMatchObject({status:"failed"});expect(read.handoff).toMatchObject({status:"ready",value:{handoff:{computer:{percent:40}}}});
  expect(read.goal).toMatchObject({status:"ready",value:{localPhoneWords:350}});expect(await getSetting(progressKey(permit))).toBe(raw);
  // The legacy compatibility read deliberately still follows its old null contract.
  expect(await getNovelProgressForCurrentMirror(p)).toBeNull();
 });
 it("nonempty corrupt current scoped count only fails daily goal; actual local and computer positions remain confirmed",async()=>{
  const permit=await pair();await ownProgress(permit);await snapshot();
  const raw=JSON.stringify({day:"2026-02-30",words:350});await setSetting(countKey(permit),raw);
  const read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));
  expect(read.localProgress).toMatchObject({status:"ready",value:{percent:80}});expect(read.handoff).toMatchObject({status:"ready"});
  expect(read.goal).toMatchObject({status:"failed"});expect(await getSetting(countKey(permit))).toBe(raw);
  expect(await getNovelDailyWordsForCurrentMirror(p,AT)).toBe(0);
 });
 it("actual independent words SQL failure is a goal-field failure, never fake local 0 or server-only lower total",async()=>{
  const permit=await pair();await ownProgress(permit);await snapshot();const raw=await getSetting(countKey(permit));
  const spy=failFieldRead((sql,params)=>sql.includes("FROM kv")&&JSON.stringify(params).includes("novel.progressWordsByDestination.v1."));
  try {
   const read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));expect(read.goal).toMatchObject({status:"failed"});
   expect(read.handoff).toMatchObject({status:"ready"});expect(read.localProgress).toMatchObject({status:"ready",value:{percent:80}});
  }finally{spy.mockRestore();}
  expect(await getSetting(countKey(permit))).toBe(raw);expect((await getNovelDailyGoalView(p,AT))?.localPhoneWords).toBe(350);
 });
 it("actual independent local progress SQL failure preserves valid computer handoff and goal but returns explicit failed local side",async()=>{
  const permit=await pair();await ownProgress(permit);await snapshot();
  const spy=failFieldRead((sql,params)=>sql.includes("FROM kv")&&JSON.stringify(params).includes("novel.progressByDestination.v1."));
  try {const read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));expect(read.localProgress).toMatchObject({status:"failed"});
   expect(read.handoff).toMatchObject({status:"ready",value:{handoff:{computer:{percent:40}}}});expect(read.goal).toMatchObject({status:"ready",value:{target:1000}});
  }finally{spy.mockRestore();}
 });
 it("actual independent snapshot SQL failure invalidates handoff and goal without discarding valid local position",async()=>{
  const permit=await pair();await ownProgress(permit);await snapshot();
  const spy=failFieldRead(sql=>sql.includes("FROM novel_companion_snapshots"));
  try {const read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));expect(read.handoff).toMatchObject({status:"failed"});
   expect(read.goal).toMatchObject({status:"failed"});expect(read.localProgress).toMatchObject({status:"ready",value:{percent:80}});
  }finally{spy.mockRestore();}
  expect((await getNovelDailyGoalView(p,AT))?.target).toBe(1000);
 });
 it("nonempty corrupted JSON or wrong-project envelope never becomes confirmed missing snapshot data",async()=>{
  const permit=await pair();await ownProgress(permit);
  for(const raw of ["{bad JSON",JSON.stringify({...validPayload,projectId:"other-book"}),"null"]){
   await snapshot(raw);const read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));
   expect(read.handoff).toMatchObject({status:"failed"});expect(read.goal).toMatchObject({status:"failed"});expect(read.localProgress).toMatchObject({status:"ready",value:{percent:80}});
   expect((await getDatabase().getFirstAsync<{payload:string}>("SELECT payload FROM novel_companion_snapshots WHERE project_id=?",[p]))?.payload).toBe(raw);
  }
 });
 it("one malformed handoff or goal field never turns its valid sibling into a false empty",async()=>{
  await pair();await snapshot({...validPayload,handoff:{computer:{chapterId:c,updatedAt:"broken"}}});
  let read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));expect(read.handoff).toMatchObject({status:"failed"});expect(read.goal).toMatchObject({status:"ready",value:{target:1000}});
  for(const dailyGoal of ["not an object",{...validPayload.dailyGoal,todayWords:{computer:250,phone:"broken"}},{...validPayload.dailyGoal,date:"2026-02-30"}]){
   await snapshot({...validPayload,dailyGoal});read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));
   expect(read.goal).toMatchObject({status:"failed"});expect(read.handoff).toMatchObject({status:"ready",value:{handoff:{computer:{percent:40}}}});
  }
 });
 it("legacy settings goal aliases and absent day are supported; previous generation-day counts cannot become today's count",async()=>{
  const permit=await pair();await ownProgress(permit,50);
  await snapshot({settings:{handoff:{computer:{chapter_id:c,updated_at:D1}},dailyGoal:{target:1200,words:{computerWords:700,phoneWords:230}}}},D1);
  const read=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));expect(read.handoff).toMatchObject({status:"ready",value:{handoff:{computer:{chapterId:c}}}});
  expect(read.goal).toMatchObject({status:"ready",value:{target:1200,localPhoneWords:50,todayWords:{computer:0,phone:50,total:50},date:getLocalDayKey(AT)}});
 });
});

describe("strict Shelf actual mirror provenance and read snapshot",()=>{
 it("route mismatch or nonempty invalid connection metadata is unverified, never apparent ready missing or unpaired local fallback",async()=>{
  const permit=await pair();await ownProgress(permit);await snapshot();const meta=await getSetting("sync.connection.v1");
  await setSetting("novel.mirrorDestination.v1","");expect(await readNovelShelfCompanionForCurrentMirror(p,AT)).toEqual({status:"unverified"});
  await setSetting("novel.mirrorDestination.v1",novelDraftDestination(permit.connection)!);
  await setSetting("sync.connection.v1","{invalid metadata");expect(await readNovelShelfCompanionForCurrentMirror(p,AT)).toEqual({status:"unverified"});
  expect(await getSetting("sync.connection.v1")).toBe("{invalid metadata");
  await setSetting("sync.connection.v1",meta!);expect(ready(await readNovelShelfCompanionForCurrentMirror(p,AT)).source).toBe("mirror");
 });
 it("actual A→B pair request during an old read invalidates entire result before it can reach the new shelf",async()=>{
  const permit=await pair(A);await ownProgress(permit);await snapshot();const oldSignal=connectionSignal();let rePair:Promise<void>|undefined;
  const open=SQLite.openDatabaseAsync;const spy=vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async(...args)=>{
   const db=await open(...args);const read=db.getFirstAsync.bind(db);
   vi.spyOn(db,"getFirstAsync").mockImplementation(async(sql,...params)=>{
    const value=await read(sql,...params);
    if(!rePair && String(sql).includes("FROM kv")&&JSON.stringify(params).includes("novel.progressByDestination.v1.")){
     rePair=saveConnection({token:"a".repeat(64),meta:B});expect(oldSignal.aborted).toBe(true);
    }
    return value;
   });return db;
  });
  try{expect(await readNovelShelfCompanionForCurrentMirror(p,AT)).toEqual({status:"unverified"});}
  finally{spy.mockRestore();if(rePair)await rePair;}
  expect(rePair).toBeDefined();expect(await readNovelShelfCompanionForCurrentMirror(p,AT)).toEqual({status:"unverified"}); // mirror not yet populated
  await pull(B);const b=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));
  expect(b.destination).toBe(novelDraftDestination(B));expect(b.localProgress).toEqual({status:"ready",value:null});expect(b.goal).toEqual({status:"ready",value:null});
  expect(b.handoff).toMatchObject({status:"ready",value:{handoff:{computer:null}}});
 });
 it("whole independent snapshot metadata SQL failure rejects instead of pretending every field empty",async()=>{
  await pair();const spy=failFieldRead((sql,params)=>sql.includes("FROM kv")&&JSON.stringify(params).includes("sync.connection.v1"));
  try {await expect(readNovelShelfCompanionForCurrentMirror(p,AT)).rejects.toThrow("synthetic field SQLite read failure");}
  finally{spy.mockRestore();}
 });
 it("two real WAL connections cannot mix older position with later goal data within one Shelf read",async()=>{
  // Actual file-backed SQLite WAL, isolated under OS temp. Cleanup only known
  // exact files created in this test, never a user's DB or recursive path.
  const directory=mkdtempSync(join(tmpdir(),"taskdock-r12-read-"));const file=join(directory,"strict-read.sqlite");
  const originalEnv=process.env.TASK_DOCK_TEST_DB_FILE;
  await closeDatabase();process.env.TASK_DOCK_TEST_DB_FILE=file;await openDatabase();
  try{
   const permit=await pair(A);await ownProgress(permit);await snapshot();
   const open=SQLite.openDatabaseAsync;let changed=false;
   const spy=vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async(...args)=>{
    const db=await open(...args);const read=db.getFirstAsync.bind(db);
    vi.spyOn(db,"getFirstAsync").mockImplementation(async(sql,...params)=>{
     const row=await read(sql,...params);
     if(!changed && String(sql).includes("FROM kv")&&JSON.stringify(params).includes("novel.progressByDestination.v1.")){
      changed=true;
      const main=getDatabase();await main.withTransactionAsync(async()=>{
       await setSetting(countKey(permit),JSON.stringify({day:getLocalDayKey(AT),words:900}));
       await main.runAsync("UPDATE novel_companion_snapshots SET payload=?,generated_at=? WHERE project_id=?",[JSON.stringify({...validPayload,dailyGoal:{date:getLocalDayKey(AT),target:2000,todayWords:{computer:500,phone:600}}}),AT+1,p]);
      });
     }
     return row;
    });return db;
   });
   try {const old=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));
    expect(old.goal).toMatchObject({status:"ready",value:{target:1000,localPhoneWords:350,todayWords:{total:600}}});
   }finally{spy.mockRestore();}
   expect(changed).toBe(true);const fresh=ready(await readNovelShelfCompanionForCurrentMirror(p,AT));
   expect(fresh.goal).toMatchObject({status:"ready",value:{target:2000,localPhoneWords:900,todayWords:{computer:500,phone:900,total:1400}}});
  }finally{
   await closeDatabase();if(originalEnv===undefined)delete process.env.TASK_DOCK_TEST_DB_FILE;else process.env.TASK_DOCK_TEST_DB_FILE=originalEnv;
   for(const path of [file,file+"-wal",file+"-shm"]){if(existsSync(path))unlinkSync(path);}rmdirSync(directory);
  }
 });
});
