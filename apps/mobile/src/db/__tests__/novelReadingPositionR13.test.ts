// R13 isolated real-SQLite regression for the ordinary reader resume position.
// Actual FIFO, lease, original event and durability boundaries.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as SQLite from "expo-sqlite";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { captureNovelReadingSession, captureNovelReadingEvent, setNovelReadingPosition, setNovelReadingProgress,
 getNovelReadingPosition, clearNovelReadingProgress, type NovelReadingSession } from "../novels";
import { saveConnection, connectionSignal } from "../syncConnection";
import { applyPullChanges } from "../sync";
const p="p-copy",c1="c-copy-1",c2="c-copy-2",key="novel.lastRead.p-copy.position",legacy="novel.lastRead.p-copy";
const AT=1766000000000;
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const defer=()=>{let release!:()=>void;const done=new Promise<void>(r=>{release=r});return {done,release};};
async function pull(meta=A){
 expect((await applyPullChanges([{entity:"novel_project",id:p,rev:1,deleted:false,updated_at:AT,fields:{name:meta.serverName+"作品",status:"active",createdAt:AT,updatedAt:AT}},
  ...[c1,c2].map((id,index)=>({entity:"novel_chapter" as const,id,rev:2+index,deleted:false,updated_at:AT,fields:{projectId:p,title:meta.serverName+"章"+index,content:meta.serverName+"独有正文"+index,wordCount:6,sortOrder:index,createdAt:AT,updatedAt:AT}}))])).applied).toBe(3);
}
async function lease():Promise<NovelReadingSession>{const result=await captureNovelReadingSession(p,connectionSignal());if(!result)throw Error("fixture lease");return result;}
async function pair(meta=A){ await saveConnection({token:"a".repeat(64),meta});await pull(meta);return lease(); }
const intent=(session:NovelReadingSession)=>captureNovelReadingEvent(p,session.signal);
function delayFirstIndependentPositionWrite(){
 const entered=defer(),finish=defer();const open=SQLite.openDatabaseAsync;
 const spy=vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async(...args)=>{
  expect(args[1]?.useNewConnection).toBe(true);const db=await open(...args);expect(db).not.toBe(getDatabase());
  const run=db.runAsync.bind(db);
  vi.spyOn(db,"runAsync").mockImplementation(async(sql,...params)=>{
   const text=JSON.stringify(params);
   if(text.includes(key)&&text.includes(c1)&&text.includes("0.8")){entered.release();await finish.done;}
   return run(sql,...params);
  });return db;
 });return {entered,finish,spy};
}
beforeEach(async()=>{await closeDatabase();await openDatabase()});

describe("R13 resume lease and real event ordering",()=>{
 it("same genuine session old chapter flush may finish late but both writes commit in actual intent order",async()=>{
  const session=await pair();const oldIntent=intent(session),newIntent=intent(session);
  const delayed=delayFirstIndependentPositionWrite();const old=setNovelReadingPosition(p,c1,.8,session,oldIntent);await delayed.entered.done;
  const next=setNovelReadingPosition(p,c2,0,session,newIntent);
  try{await Promise.race([next,new Promise<void>(r=>setTimeout(r,30))]);}finally{delayed.finish.release();}
  try {expect(await old).toBe("saved");expect(await next).toBe("saved");}
  finally{delayed.spy.mockRestore();}
  expect(await getNovelReadingPosition(p)).toEqual({chapterId:c2,percent:0});
 });
 it("same runtime sequence is authoritative even in one millisecond or clock backstep; same ticket is immutable/idempotent",async()=>{
  const session=await pair();const clock=vi.spyOn(Date,"now").mockReturnValueOnce(AT).mockReturnValueOnce(AT);
  const first=intent(session),second=intent(session);clock.mockRestore();
  expect(first.observedAt).toBe(second.observedAt);expect(second.sequence).toBeGreaterThan(first.sequence);
  expect(await setNovelReadingPosition(p,c2,.25,session,second)).toBe("saved");
  const raw=await getSetting(key);expect(await setNovelReadingPosition(p,c1,.8,session,first)).toBe("protected-newer");expect(await getSetting(key)).toBe(raw);
  expect(await setNovelReadingPosition(p,c2,.25,session,second)).toBe("unchanged");expect(await getSetting(key)).toBe(raw);
  await expect(setNovelReadingPosition(p,c2,.26,session,second)).rejects.toMatchObject({code:"novel_reading_event_conflict"});
  const backward=vi.spyOn(Date,"now").mockReturnValueOnce(AT-10000);const third=intent(session);backward.mockRestore();
  expect(await setNovelReadingPosition(p,c2,.7,session,third)).toBe("saved");expect(await getNovelReadingPosition(p)).toEqual({chapterId:c2,percent:.7});
  expect(Object.keys(JSON.parse((await getSetting(key))!).readingEvent).sort()).toEqual(["epoch","observedAt","projectId","sequence"]); // no signal or route marker
 });
 it("actual re-pair request aborts in-flight old writer before new mirror reset; old lease and ticket cannot be reused with B",async()=>{
  const a=await pair(A),oldEvent=intent(a);const delayed=delayFirstIndependentPositionWrite();
  const old=setNovelReadingPosition(p,c1,.8,a,oldEvent);await delayed.entered.done;
  const replacing=pair(B);expect(a.signal.aborted).toBe(true);delayed.finish.release();
  try{expect(await old).toBe("protected-scope");}finally{delayed.spy.mockRestore();}
  const b=await replacing;expect(b.source).toBe("mirror");expect(b.destination).not.toBe(a.destination);
  expect(await getSetting(key)).toBeNull();expect(await setNovelReadingPosition(p,c2,.1,b,intent(b))).toBe("saved");
  const raw=await getSetting(key);
  expect(await setNovelReadingPosition(p,c1,.8,a,oldEvent)).toBe("protected-scope");
  expect(await setNovelReadingPosition(p,c1,.8,b,oldEvent)).toBe("protected-scope");
  expect(await getSetting(key)).toBe(raw);expect(await getNovelReadingPosition(p)).toEqual({chapterId:c2,percent:.1});
 });
 it("old source or ticket from another project, explicit null lease, and paired legacy unscoped API never claim current mirror",async()=>{
  const session=await pair();const ticket=captureNovelReadingEvent("different-project",session.signal);
  expect(await setNovelReadingPosition(p,c1,.8,session,ticket)).toBe("protected-scope");
  expect(await setNovelReadingPosition(p,c1,.8,null,intent(session))).toBe("protected-scope");
  expect(await setNovelReadingPosition(p,c1,.8)).toBe("protected-scope");expect(await getSetting(key)).toBeNull();
  await setSetting("novel.mirrorDestination.v1","");expect(await captureNovelReadingSession(p,session.signal)).toBeNull();
  expect(await setNovelReadingPosition(p,c1,.8,session,intent(session))).toBe("protected-scope");
  await setSetting("sync.connection.v1","{malformed unknown connection");
  expect(await captureNovelReadingSession(p,connectionSignal())).toBeNull();expect(await setNovelReadingPosition(p,c1,.8)).toBe("protected-scope");
  expect(await getSetting(key)).toBeNull();
 });
 it("real nonpaired Reader project/lease and old unpaired API both work; no network data or legacy migration",async()=>{
  await pull();const session=await lease();expect(session.source).toBe("local");expect(session.destination).toBeNull();
  await setSetting(legacy,c1);expect(await getNovelReadingPosition(p)).toEqual({chapterId:c1,percent:0});
  expect(await setNovelReadingPosition(p,c2,.4567,session,intent(session))).toBe("saved");expect(await getNovelReadingPosition(p)).toEqual({chapterId:c2,percent:.457});
  expect(await getSetting(legacy)).toBe(c1); // no automatic migration/removal
  expect(await setNovelReadingPosition("legacy-private-project","legacy-chapter",2)).toBe("saved");
  expect(await getNovelReadingPosition("legacy-private-project")).toEqual({chapterId:"legacy-chapter",percent:1});
  expect((await getDatabase().getFirstAsync<{n:number}>("SELECT COUNT(*) AS n FROM outbox"))?.n).toBe(0);
 });
 it("exact actual loaded chapter and surviving volume required; private ordinary reading may still resume an archived book",async()=>{
  const session=await pair();
  expect(await setNovelReadingPosition(p,"not-in-book",.8,session,intent(session))).toBe("protected-scope");
  await getDatabase().runAsync("UPDATE novel_projects SET status='archived' WHERE id=?",[p]);
  expect(await setNovelReadingPosition(p,c1,.4,session,intent(session))).toBe("saved");
  const raw=await getSetting(key);
  await getDatabase().runAsync("INSERT INTO novel_volumes(id,project_id,title,created_at,updated_at,deleted_at) VALUES(?,?,?,1,1,2)",["v",p,"已删除卷"]);
  await getDatabase().runAsync("UPDATE novel_chapters SET volume_id='v' WHERE id=?",[c1]);
  expect(await setNovelReadingPosition(p,c1,.7,session,intent(session))).toBe("protected-scope");expect(await getSetting(key)).toBe(raw);
 });
});

describe("R13 actual local persistence boundaries",()=>{
 it("confirmed ordinary resume write must not join unrelated main transaction rollback; retry after known failed lock works",async()=>{
  const session=await pair();await setNovelReadingPosition(p,c1,.25,session,intent(session));
  const entered=defer(),finish=defer();const tx=getDatabase().withTransactionAsync(async()=>{await getDatabase().runAsync("INSERT INTO kv(key,value) VALUES(?,?)",["other.business","temporary"]);entered.release();await finish.done;throw Error("rollback");}).catch(e=>e);await entered.done;
  const event=intent(session),result=setNovelReadingPosition(p,c2,.6,session,event).then(r=>({r}),e=>({e}));
  try {await Promise.race([result,new Promise<void>(r=>setTimeout(r,50))]);}finally{finish.release();await tx;}
  const outcome=await result;
  if("r" in outcome){expect(outcome.r).toBe("saved");expect(await getNovelReadingPosition(p)).toEqual({chapterId:c2,percent:.6});}
  else {expect(await getNovelReadingPosition(p)).toEqual({chapterId:c1,percent:.25});expect(await setNovelReadingPosition(p,c2,.6,session,event)).toBe("saved");}
  expect(await getSetting("other.business")).toBeNull();
 });
 it("legacy two-key write is atomic, zero-row SQLite ignore not false success; explicit old clear still clears both",async()=>{
  await setNovelReadingProgress(p,c1);
  const beforeLegacy=await getSetting(legacy),beforePosition=await getSetting(key);
  await getDatabase().execAsync("CREATE TRIGGER ignore_legacy_resume BEFORE UPDATE ON kv WHEN OLD.key='novel.lastRead.p-copy' BEGIN SELECT RAISE(IGNORE); END");
  await expect(setNovelReadingProgress(p,c2)).rejects.toThrow("未实际写入");expect(await getSetting(legacy)).toBe(beforeLegacy);expect(await getSetting(key)).toBe(beforePosition);
  await getDatabase().execAsync("DROP TRIGGER ignore_legacy_resume");
  expect(await setNovelReadingProgress(p,c2)).toBe("saved");expect(await getSetting(legacy)).toBe(c2);expect(await getNovelReadingPosition(p)).toEqual({chapterId:c2,percent:0});
  await clearNovelReadingProgress(p);expect(await getSetting(legacy)).toBeNull();expect(await getSetting(key)).toBeNull();
 });
 it("lost actual COMMIT response does not replay a confirmed position; exact same event retry is idempotent",async()=>{
  const session=await pair();const event=intent(session);const open=SQLite.openDatabaseAsync;
  const spy=vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async(...args)=>{
   const db=await open(...args);const exec=db.execAsync.bind(db);vi.spyOn(db,"execAsync").mockImplementation(async sql=>{await exec(sql);if(sql==="COMMIT")throw Error("lost actual COMMIT reply");});return db;
  });
  try{await expect(setNovelReadingPosition(p,c1,.7,session,event)).rejects.toMatchObject({code:"novel_progress_commit_unknown"});}
  finally{spy.mockRestore();}
  expect(await getNovelReadingPosition(p)).toEqual({chapterId:c1,percent:.7});const raw=await getSetting(key);
  expect(await setNovelReadingPosition(p,c1,.7,session,event)).toBe("unchanged");expect(await getSetting(key)).toBe(raw);
 });
 it("old legal v1 opaque fields preserved on new intent; corrupt raw remains with original legacy read fallback",async()=>{
  await pull();const session=await lease();await setSetting(key,JSON.stringify({chapterId:c1,percent:.25,opaque:{keep:true}}));
  expect(await setNovelReadingPosition(p,c2,.6,session,intent(session))).toBe("saved");expect(JSON.parse((await getSetting(key))!).opaque).toEqual({keep:true});
  await setSetting(legacy,c1);const corrupt="{bad position";await setSetting(key,corrupt);
  await expect(setNovelReadingPosition(p,c2,.8,session,intent(session))).rejects.toThrow("原始数据");expect(await getSetting(key)).toBe(corrupt);
  expect(await getNovelReadingPosition(p)).toEqual({chapterId:c1,percent:0});
 });
});
