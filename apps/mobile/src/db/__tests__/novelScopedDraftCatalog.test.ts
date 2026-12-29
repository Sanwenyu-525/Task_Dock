// Real isolated SQLite, no network or actual user data. Tests concern only
// the staged v2 storage bridge; production Reader/Editor activation is separate.
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {closeDatabase,getDatabase,openDatabase} from "../database";
import {getSetting,setSetting} from "../kv";
import {applyPullChanges,resetSyncState} from "../sync";
import {clearConnection,connectionSignal,saveConnection,withLocalConnectionQueue} from "../syncConnection";
import {NOVEL_MIRROR_DESTINATION_KEY,novelDraftDestination} from "../../lib/sync/novelDraftDestination";
import {
  readScopedNovelDraft,saveScopedNovelDraft,readScopedNovelDraftCatalog,readScopedDraftFromCatalog,scopedNovelDraftKey,
  type ScopedNovelDraftCatalogReady,
} from "../novelScopedDrafts";

const p="catalog-p",at=1766000000000,v="volume";
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",
  deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",
  tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const legacyKey="novel.editDrafts.v1",legacyRaw='{"catalog-p":{"c-00":{"title":"unknown","content":"private unknown text","savedAt":1,"future":9007199254740993}}}';
const chapterId=(n:number)=>"c-"+String(n).padStart(2,"0");
function draft(content:string,title="本机稿",savedAt=at+1){return {title,content,savedAt,baseUpdatedAt:at,baseContent:"synthetic origin"};}
function changes(label:string,count=3){
  return [
    {entity:"novel_project" as const,id:p,rev:1,deleted:false,updated_at:at,fields:{name:label,status:"active",createdAt:at,updatedAt:at}},
    {entity:"novel_volume" as const,id:v,rev:2,deleted:false,updated_at:at,fields:{projectId:p,title:label+" volume",sortOrder:0,createdAt:at,updatedAt:at}},
    ...Array.from({length:count},(_,i)=>({entity:"novel_chapter" as const,id:chapterId(i),rev:3+i,deleted:false,updated_at:at,
      fields:{projectId:p,...(i===1?{volumeId:v}:{}),title:label+i,content:"synthetic original "+i,wordCount:10,sortOrder:i,createdAt:at,updatedAt:at}})),
  ];
}
async function pair(meta=A,count=3){
  await saveConnection({token:"a".repeat(64),meta});
  expect((await applyPullChanges(changes(meta.serverName,count))).applied).toBe(count+2);
}
async function save(n:number,content:string,title?:string){
  return saveScopedNovelDraft(await readScopedNovelDraft(p,chapterId(n)),draft(content,title));
}
async function catalog(){
  const result=await readScopedNovelDraftCatalog(p);
  expect(result.status).toBe("ready");
  return result as ScopedNovelDraftCatalogReady;
}
const rawRows=()=>getDatabase().getAllAsync("SELECT key,value FROM kv ORDER BY key");
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{await closeDatabase();});

describe("v2 bulk scoped draft metadata",()=>{
  it("A/B same project and chapter IDs never expose another source or unknown v1 drafts",async()=>{
    await setSetting(legacyKey,legacyRaw);
    await pair(A);
    const saved=await save(0,"A 私稿","A title");
    const a=await catalog();
    expect(a.source).toEqual({kind:"mirror",destination:novelDraftDestination(A)});
    expect(a.entries[0]).toMatchObject({status:"saved",versionToken:saved.versionToken,title:"A title"});
    expect(a.entries[1]).toEqual({chapterId:chapterId(1),status:"absent",versionToken:null});
    expect(JSON.stringify(a)).not.toContain("A 私稿");
    await pair(B);
    expect((await catalog()).entries.map(e=>e.status)).toEqual(["absent","absent","absent"]);
    await save(0,"B only","B title");
    expect((await catalog()).entries[0]).toMatchObject({status:"saved",title:"B title"});
    await expect(readScopedDraftFromCatalog(a,chapterId(0))).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    await pair(A);
    const back=await catalog();
    expect(back.entries[0]).toMatchObject({versionToken:saved.versionToken,title:"A title"});
    expect((await readScopedDraftFromCatalog(back,chapterId(0))).draft?.content).toBe("A 私稿");
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
    expect(await getDatabase().getAllAsync("SELECT * FROM outbox")).toEqual([]);
  });

  it("chunk boundaries, exact source keys, absent and unreadable slots produce explicit verified totals without bodies",async()=>{
    await pair(A,67);
    const first=await save(0,"甲 乙\n丙","first");
    const last=await save(66,"𠮷丁","last");
    const bad=await readScopedNovelDraft(p,chapterId(32));
    const opaque=JSON.stringify({...draft("unreadable private text"),unknown:42});
    await setSetting(scopedNovelDraftKey(bad),opaque);
    const before=await rawRows();
    const result=await catalog();
    expect(result).toMatchObject({visibleChapterCount:67,verifiedDraftCount:2,verifiedDraftWordCount:6,unreadableCount:1,allSlotsVerified:false});
    expect(result.entries[0]).toMatchObject({status:"saved",versionToken:first.versionToken,wordCount:3});
    expect(result.entries[32]).toEqual({chapterId:chapterId(32),status:"unreadable"});
    expect(result.entries[66]).toMatchObject({status:"saved",versionToken:last.versionToken,wordCount:3});
    expect(result.entries.filter(e=>e.status==="absent")).toHaveLength(64);
    expect(JSON.stringify(result)).not.toMatch(/甲 乙|𠮷丁|unreadable private text|synthetic origin/);
    expect(await rawRows()).toEqual(before);
    await expect(readScopedDraftFromCatalog(result,chapterId(32))).rejects.toMatchObject({kind:"storage"});
    expect(await getSetting(scopedNovelDraftKey(bad))).toBe(opaque);
    expect((await readScopedDraftFromCatalog(result,chapterId(66))).draft?.content).toBe("𠮷丁");
  });

  it("later bulk chunks cannot see a newer committed draft than the first chunk's SQLite snapshot",async()=>{
    // A file-backed isolated fixture uses WAL so a real independent writer can
    // commit while the catalogue's read transaction remains open.
    if(process.env.TASK_DOCK_TEST_DB_FILE?.trim())throw new Error("Unsafe preconfigured fixture path");
    await closeDatabase();
    const dir=mkdtempSync(join(tmpdir(),"taskdock-v2-catalog-test-"));
    process.env.TASK_DOCK_TEST_DB_FILE=join(dir,"fixture.sqlite");
    try {
      await openDatabase();await pair(A,34);
      await save(0,"first");
      const last=await save(33,"old","old title"),key=scopedNovelDraftKey(last);
      const replacement=JSON.stringify(draft("newer content","new title",at+2));
      type Reader={getAllAsync<T>(sql:string,params?:unknown[]):Promise<T[]>};
      const proto=Object.getPrototypeOf(getDatabase()) as Reader,read=proto.getAllAsync;
      let written=0;
      const spy=vi.spyOn(proto,"getAllAsync").mockImplementation(async function<T>(this:Reader,sql:string,params?:unknown[]){
        const result=await read.call(this,sql,params) as T[];
        if(!written && /^SELECT key,value FROM kv WHERE key IN/i.test(sql) && this!==getDatabase()){
          // This is an actual commit on the other SQLite connection, not an
          // intercepted response or mutation of the catalogue's in-memory map.
          written=(await getDatabase().runAsync("UPDATE kv SET value=? WHERE key=?",[replacement,key])).changes;
        }
        return result;
      });
      let during:ScopedNovelDraftCatalogReady;
      try{during=await catalog();}
      finally{spy.mockRestore();}
      expect(written).toBe(1);
      expect(during.entries.at(-1)).toMatchObject({status:"saved",title:"old title",versionToken:last.versionToken});
      expect(during.verifiedDraftWordCount).toBe(8);
      expect(await getSetting(key)).toBe(replacement);
      const next=await catalog();
      expect(next.entries.at(-1)).toMatchObject({status:"saved",title:"new title"});
      expect(next.entries.at(-1)).not.toMatchObject({versionToken:last.versionToken});
      expect(next.verifiedDraftWordCount).toBe(17);
      await expect(readScopedDraftFromCatalog(during,chapterId(33))).rejects.toMatchObject({kind:"conflict"});
    }finally{
      await closeDatabase();delete process.env.TASK_DOCK_TEST_DB_FILE;
      // dir is the exact mkdtemp fixture directory created above.
      rmSync(dir,{recursive:true,force:true});
    }
  });

  it("a stale selected card cannot load an updated slot or silently claim absence",async()=>{
    await pair(A);
    await save(0,"original");
    const seen=await catalog();
    await save(0,"changed");
    await save(1,"previously absent");
    await expect(readScopedDraftFromCatalog(seen,chapterId(0))).rejects.toMatchObject({kind:"conflict"});
    await expect(readScopedDraftFromCatalog(seen,chapterId(1))).rejects.toMatchObject({kind:"conflict"});
    const latest=await catalog();
    expect((await readScopedDraftFromCatalog(latest,chapterId(0))).draft?.content).toBe("changed");
    expect((await readScopedDraftFromCatalog(latest,chapterId(2))).draft).toBeNull();
  });

  it("retired volume/project rows remain stored, never counted as active drafts, and absence is distinct from unverified",async()=>{
    await pair(A);
    const saved=await save(1,"retired");
    const key=scopedNovelDraftKey(saved),body=await getSetting(key);
    const before=await catalog();
    await applyPullChanges([{entity:"novel_volume",id:v,rev:30,deleted:true,fields:{},updated_at:at+1}]);
    const after=await catalog();
    expect(after.entries.map(e=>e.chapterId)).toEqual([chapterId(0),chapterId(2)]);
    expect(after.verifiedDraftCount).toBe(0);
    await expect(readScopedDraftFromCatalog(before,chapterId(1))).rejects.toMatchObject({kind:"conflict"});
    expect(await getSetting(key)).toBe(body);
    await getDatabase().runAsync("UPDATE novel_projects SET deleted_at=? WHERE id=?",[at+2,p]);
    expect(await readScopedNovelDraftCatalog(p)).toMatchObject({status:"missing"});
    expect(await getSetting(key)).toBe(body);
    await setSetting(NOVEL_MIRROR_DESTINATION_KEY,novelDraftDestination(B)!);
    expect(await readScopedNovelDraftCatalog(p)).toMatchObject({status:"unverified"});
    await clearConnection(); // old mirror still residual
    expect(await readScopedNovelDraftCatalog(p)).toMatchObject({status:"unverified"});
    await resetSyncState();
    expect(await readScopedNovelDraftCatalog(p)).toMatchObject({status:"missing",source:{kind:"local"}});
    expect(await getSetting(key)).toBe(body);
  });

  it("new source generation waits for the queued pairing commit; old generation cannot read A under B",async()=>{
    await pair(A);await save(0,"A manuscript");
    const old=connectionSignal();
    const gate=deferred(),entered=deferred();
    const hold=withLocalConnectionQueue(async()=>{entered.resolve();await gate.promise;});
    await entered.promise;
    const changing=saveConnection({token:"a".repeat(64),meta:B});
    const pending=readScopedNovelDraftCatalog(p);
    gate.resolve();await hold;await changing;
    expect(old.aborted).toBe(true);
    expect(await pending).toMatchObject({status:"missing",source:{kind:"mirror",destination:novelDraftDestination(B)}});
    await expect(readScopedNovelDraftCatalog(p,old)).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    await applyPullChanges(changes("B"));
    expect((await catalog()).verifiedDraftCount).toBe(0);
  });
});
