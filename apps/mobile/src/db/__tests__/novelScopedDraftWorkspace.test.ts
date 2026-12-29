// Real isolated SQLite, candidate read-only chapter composition. Does not
// touch actual private manuscripts, transport, production Reader or Editor.
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {closeDatabase,getDatabase,openDatabase} from "../database";
import {getSetting,setSetting} from "../kv";
import {applyPullChanges} from "../sync";
import {connectionSignal,saveConnection,clearConnection} from "../syncConnection";
import {novelDraftDestination} from "../../lib/sync/novelDraftDestination";
import {readScopedNovelDraft,saveScopedNovelDraft,scopedNovelDraftKey} from "../novelScopedDrafts";
import {enqueueScopedDraftDelivery,readScopedDraftReceipt,scopedDraftReceiptKey} from "../novelScopedDraftOutbox";
import {readScopedNovelChapterWorkspace} from "../novelScopedDraftWorkspace";

const p="workspace-fixture-book",c="workspace-fixture-chapter",at=1766000000000;
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",
  deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",
  tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const legacyKey="novel.editDrafts.v1",legacyRaw='{"workspace-fixture-book":{"workspace-fixture-chapter":{"title":"legacy private","content":"unknown private source","savedAt":1,"future":9007199254740993}}}';
const draft=(content:string,savedAt=at+1)=>({title:"private local",content,savedAt,baseUpdatedAt:at,baseContent:"A original"});
async function pair(meta=A){
  await saveConnection({token:"a".repeat(64),meta});
  await applyPullChanges([
    {entity:"novel_project",id:p,rev:1,deleted:false,updated_at:at,fields:{name:meta.serverName,status:"active",createdAt:at,updatedAt:at}},
    {entity:"novel_chapter",id:c,rev:2,deleted:false,updated_at:at,fields:{projectId:p,title:meta.serverName+" title",content:meta.serverName+" original",wordCount:10,sortOrder:0,createdAt:at,updatedAt:at}},
  ]);
}
async function save(content:string,savedAt=at+1){return saveScopedNovelDraft(await readScopedNovelDraft(p,c),draft(content,savedAt));}
async function ready(){const value=await readScopedNovelChapterWorkspace(p,c);if(value.status!=="ready")throw Error("expected verified workspace");return value;}
const snapshot=()=>getDatabase().getAllAsync("SELECT key,value FROM kv ORDER BY key");
function defer(){let release!:()=>void;const ready=new Promise<void>(done=>{release=done;});return {ready,release};}
beforeEach(async()=>{await closeDatabase();await openDatabase()});
afterEach(async()=>{vi.restoreAllMocks();await closeDatabase()});

describe("candidate coherent v2 chapter source",()=>{
  it("actual original + exact draft and receipt never borrow another pairing's same-id records or unknown v1",async()=>{
    await setSetting(legacyKey,legacyRaw);await pair(A);
    const original=await ready();
    expect(original).toMatchObject({source:{kind:"mirror",destination:novelDraftDestination(A)},original:{title:"A title",content:"A original"},serverRevision:2,
      draft:{status:"absent",snapshot:{versionToken:null,draft:null}},delivery:{status:"verified",receipt:{receipt:null},relation:"none"}});
    expect(JSON.stringify(original)).not.toContain("unknown private source");
    const saved=await save("A local draft");
    await enqueueScopedDraftDelivery(saved,await readScopedDraftReceipt(p,c),{opId:"workspace-a1",sentAt:at+2});
    expect((await ready())).toMatchObject({draft:{status:"saved",snapshot:{versionToken:saved.versionToken,draft:{content:"A local draft"}}},delivery:{status:"verified",relation:"exact-draft-version"}});
    await save("later editable A version",at+3);
    expect(await ready()).toMatchObject({draft:{status:"saved",snapshot:{draft:{content:"later editable A version"}}},delivery:{status:"verified",relation:"older-version"}});
    const oldSignal=connectionSignal(),key=scopedNovelDraftKey(saved),oldRaw=await getSetting(key);
    await pair(B);
    await expect(readScopedNovelChapterWorkspace(p,c,oldSignal)).rejects.toMatchObject({code:"cancelled"});
    const before=await snapshot(),other=await ready();
    expect(other).toMatchObject({source:{kind:"mirror",destination:novelDraftDestination(B)},original:{content:"B original"},
      draft:{status:"absent",snapshot:{draft:null,versionToken:null}},delivery:{status:"verified",relation:"none",receipt:{receipt:null}}});
    expect(other.originalVersionToken).not.toBe(original.originalVersionToken);
    expect(JSON.stringify(other)).not.toContain("later editable A version");
    expect(await getSetting(key)).toBe(oldRaw);expect(await getSetting(legacyKey)).toBe(legacyRaw);expect(await snapshot()).toEqual(before);
  });

  it("corrupt own slot or receipt remain distinct from absence; retired original cannot expose private draft as current",async()=>{
    await pair(A);const saved=await save("private original");
    const receipt=await enqueueScopedDraftDelivery(saved,await readScopedDraftReceipt(p,c),{opId:"workspace-receipt",sentAt:at+2});
    const key=scopedNovelDraftKey(saved),raw="{opaque-broken-draft",receiptKey=scopedDraftReceiptKey(receipt);
    await setSetting(key,raw);
    const before=await snapshot();
    expect(await ready()).toMatchObject({original:{content:"A original"},draft:{status:"unreadable"},delivery:{status:"verified",relation:"draft-unverified"}});
    expect(await snapshot()).toEqual(before);
    await setSetting(receiptKey,"{opaque-broken-receipt");
    expect(await ready()).toMatchObject({draft:{status:"unreadable"},delivery:{status:"unverified"}});
    expect(await readScopedNovelChapterWorkspace("wrong-project",c)).toMatchObject({status:"missing"});
    await applyPullChanges([{entity:"novel_chapter",id:c,rev:9,deleted:true,fields:{},updated_at:at+9}]);
    const retired=await readScopedNovelChapterWorkspace(p,c);
    expect(retired.status).toBe("missing");expect(retired).not.toHaveProperty("draft");expect(await getSetting(key)).toBe(raw);
    await clearConnection(); // residual paired marker has not been reclassified as a local source
    expect(await readScopedNovelChapterWorkspace(p,c)).toMatchObject({status:"unverified"});
    expect(await getSetting(receiptKey)).toBe("{opaque-broken-receipt");
  });

  it("same-source contemporary original/draft/receipt always come from one SQLite WAL snapshot",async()=>{
    await closeDatabase();const dir=mkdtempSync(join(tmpdir(),"taskdock-workspace-read-"));
    const previousFile=process.env.TASK_DOCK_TEST_DB_FILE;
    process.env.TASK_DOCK_TEST_DB_FILE=join(dir,"fixture.db");
    try{
      await openDatabase();await pair(A);const old=await save("snapshot old body");
      const receipt=await enqueueScopedDraftDelivery(old,await readScopedDraftReceipt(p,c),{opId:"workspace-wal",sentAt:at+2});
      const db=getDatabase();await db.execAsync("PRAGMA journal_mode=WAL");
      type Reader={getFirstAsync<T>(sql:string,params?:unknown[]):Promise<T|null>};
      const proto=Object.getPrototypeOf(db) as Reader,read=proto.getFirstAsync;
      let written=0;
      const spy=vi.spyOn(proto,"getFirstAsync").mockImplementation(async function<T>(this:Reader,sql:string,params?:unknown[]){
        const result=await read.call(this,sql,params) as T|null;
        if(!written&&sql.includes("p.status project_status")&&this!==db){
          // A distinct SQLite handle commits three actual changes BETWEEN the
          // original query and local draft/receipt reads on the old snapshot.
          await db.withTransactionAsync(async()=>{
            written=(await db.runAsync("UPDATE novel_chapters SET content=?,updated_at=?,server_rev=? WHERE id=?",["new original",at+10,20,c])).changes;
            await db.runAsync("UPDATE kv SET value=? WHERE key=?",[JSON.stringify(draft("new draft",at+11)),scopedNovelDraftKey(old)]);
            await db.runAsync("UPDATE kv SET value=? WHERE key=?",["{new broken receipt",scopedDraftReceiptKey(receipt)]);
          });
        }
        return result;
      });
      let during:Awaited<ReturnType<typeof ready>>;
      try{during=await ready();}finally{spy.mockRestore()}
      expect(written).toBe(1);
      expect(during).toMatchObject({original:{content:"A original",updatedAt:at},serverRevision:2,
        draft:{status:"saved",snapshot:{versionToken:old.versionToken,draft:{content:"snapshot old body"}}},
        delivery:{status:"verified",relation:"exact-draft-version"}});
      const next=await ready();
      expect(next.originalVersionToken).not.toBe(during.originalVersionToken);
      expect(next).toMatchObject({original:{content:"new original",updatedAt:at+10},serverRevision:20,
        draft:{status:"saved",snapshot:{draft:{content:"new draft"}}},delivery:{status:"unverified"}});
    }finally{
      await closeDatabase();if(previousFile===undefined)delete process.env.TASK_DOCK_TEST_DB_FILE;else process.env.TASK_DOCK_TEST_DB_FILE=previousFile;
      // Exact test-owned mkdtemp directory, never a project or user path.
      rmSync(dir,{recursive:true,force:true});
    }
  });

  it("pair change while actual original read is waiting refuses old display after source invalidation",async()=>{
    await pair(A);await save("A private");const signal=connectionSignal(),db=getDatabase();
    type Reader={getFirstAsync<T>(sql:string,params?:unknown[]):Promise<T|null>};
    const proto=Object.getPrototypeOf(db) as Reader,read=proto.getFirstAsync;
    const entered=defer(),held=defer();let armed=true;
    const spy=vi.spyOn(proto,"getFirstAsync").mockImplementation(async function<T>(this:Reader,sql:string,params?:unknown[]){
      const result=await read.call(this,sql,params) as T|null;
      if(armed&&sql.includes("p.status project_status")&&this!==db){armed=false;entered.release();await held.ready;}
      return result;
    });
    const pending=readScopedNovelChapterWorkspace(p,c,signal).then(value=>({value}),error=>({error}));
    try{
      await entered.ready;
      const switchPair=saveConnection({token:"a".repeat(64),meta:B});
      expect(signal.aborted).toBe(true);held.release();await switchPair;
      expect(await pending).toMatchObject({error:{code:"cancelled"}});
    }finally{held.release();await pending;spy.mockRestore()}
    await pair(B);
    expect(await ready()).toMatchObject({original:{content:"B original"},draft:{status:"absent"}});
  });
});
