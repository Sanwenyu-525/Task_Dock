// Isolated real SQLite archive tests. No production caller or user data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { clearConnection, saveConnection } from "../syncConnection";
import { novelDraftDestination } from "../../lib/sync/novelDraftDestination";
import { SCOPED_NOVEL_DRAFT_PREFIX, scopedNovelDraftKey, type ScopedNovelDraftIdentity } from "../novelScopedDrafts";
import { listScopedNovelDraftRecovery, parseScopedDraftRecoveryKey, prepareScopedNovelDraftRecoveryExport,
  readScopedNovelDraftRecovery, type ScopedDraftRecoveryCatalog, type ScopedDraftRecoveryEntry } from "../novelScopedDraftRecovery";

const p="retired-book", c="retired-chapter";
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",
  deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",
  tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const local:ScopedNovelDraftIdentity={source:{kind:"local"},projectId:p,chapterId:c};
const a:ScopedNovelDraftIdentity={source:{kind:"mirror",destination:novelDraftDestination(A)!},projectId:p,chapterId:c};
const b:ScopedNovelDraftIdentity={source:{kind:"mirror",destination:novelDraftDestination(B)!},projectId:p,chapterId:c};
const legacyKey="novel.editDrafts.v1";
const legacyRaw='{"legacy":9007199254740993}';
const rawA='{"title":" A private title ","content":" A private\\r\\n  tail ","savedAt":1,"future":{"huge":9007199254740993}}';
const rawB='{"title":"B title","content":"B private","savedAt":2}';
const rawLocal='{"title":"empty local","content":"","savedAt":"unknown"}';
const pair=(meta:typeof A)=>saveConnection({token:"a".repeat(64),meta});

function selection(catalog:ScopedDraftRecoveryCatalog,entry:ScopedDraftRecoveryEntry){
  return {source:entry.source,projectId:entry.projectId,chapterId:entry.chapterId,
    versionToken:entry.versionToken,sourceSignal:catalog.sourceSignal};
}
function pick(catalog:ScopedDraftRecoveryCatalog,identity:ScopedNovelDraftIdentity) {
  const entry=catalog.entries.find(item=>scopedNovelDraftKey(item)===scopedNovelDraftKey(identity));
  expect(entry).toBeDefined();
  return entry!;
}
async function seed() {
  await setSetting(legacyKey,legacyRaw);
  await setSetting(scopedNovelDraftKey(a),rawA);
  await setSetting(scopedNovelDraftKey(b),rawB);
  await setSetting(scopedNovelDraftKey(local),rawLocal);
}
async function rawRows() {
  return getDatabase().getAllAsync<{key:string;value:string}>(
    "SELECT key,value FROM kv WHERE substr(key,1,?)=? OR key=? ORDER BY key",
    [SCOPED_NOVEL_DRAFT_PREFIX.length,SCOPED_NOVEL_DRAFT_PREFIX,legacyKey],
  );
}

/** Pause after real independent snapshot close. Main test DB remains writable;
 * the second archive read must notice the actual committed change. */
function holdNextSnapshotClose(){
  type DbClose={closeAsync():Promise<void>};
  const proto=Object.getPrototypeOf(getDatabase()) as DbClose;
  const realClose=proto.closeAsync;
  let mark!:()=>void, release!:()=>void, armed=true;
  const entered=new Promise<void>(done=>{mark=done;});
  const wait=new Promise<void>(done=>{release=done;});
  vi.spyOn(proto,"closeAsync").mockImplementation(async function(this:DbClose){
    await realClose.call(this);
    if(armed){armed=false;mark();await wait;}
  });
  return {entered,release};
}

beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{vi.restoreAllMocks();await closeDatabase();});

describe("v2 scoped draft archive",()=>{
  it("all local/other desktop slots visible without current chapters; metadata only and distinct tokens",async()=>{
    await pair(B);
    await seed();
    const before=await rawRows();
    const catalog=await listScopedNovelDraftRecovery();
    expect(catalog.entries).toHaveLength(3);
    expect(catalog.unreadableCount).toBe(0);
    expect(pick(catalog,a).source).toEqual(a.source);
    expect(pick(catalog,b).source).toEqual(b.source);
    expect(pick(catalog,local).savedAt).toBeNull();
    expect(new Set(catalog.entries.map(entry=>entry.versionToken)).size).toBe(3);
    expect(JSON.stringify(catalog)).not.toContain("A private\\r");
    expect(JSON.stringify(catalog)).not.toContain("B private");
    expect(await rawRows()).toEqual(before);
  });

  it("explicit export exact raw JSON and whitespace without unknown number coercion",async()=>{
    await clearConnection();
    await seed();
    const before=await rawRows();
    const catalog=await listScopedNovelDraftRecovery();
    const selected=selection(catalog,pick(catalog,a));
    const detail=await readScopedNovelDraftRecovery(selected);
    expect(detail).toMatchObject({status:"ready",source:a.source,rawJson:rawA});
    expect(await prepareScopedNovelDraftRecoveryExport(selected,"text")).toMatchObject({
      status:"ready",text:" A private\r\n  tail "});
    const full=await prepareScopedNovelDraftRecoveryExport(selected,"json");
    if(full.status!=="ready") throw Error("expected ready");
    expect(full.text).toContain('"draft":'+rawA);
    expect(full.text).toContain("9007199254740993");
    expect(JSON.parse(full.text)).toMatchObject({format:"taskdock.local-novel-draft.v2",source:a.source,
      projectId:p,chapterId:c,versionToken:selected.versionToken});
    expect(await prepareScopedNovelDraftRecoveryExport(selection(catalog,pick(catalog,local)),"text"))
      .toMatchObject({status:"ready",text:""});
    expect(await rawRows()).toEqual(before);
  });

  it("canonical aliases, malformed identities, duplicate nested fields and unreadable raw records fail closed",async()=>{
    await seed();
    const badKeys=[
      SCOPED_NOVEL_DRAFT_PREFIX+'[[ "local"],"p","c"]',
      SCOPED_NOVEL_DRAFT_PREFIX+'[["local","extra"],"p","c"]',
      SCOPED_NOVEL_DRAFT_PREFIX+'[["mirror","unknown"],"p","c"]',
      SCOPED_NOVEL_DRAFT_PREFIX+'[["local"],"","c"]',
      SCOPED_NOVEL_DRAFT_PREFIX+'{bad',
    ];
    for(const key of badKeys) {
      expect(parseScopedDraftRecoveryKey(key)).toBeNull();
      await setSetting(key,rawA);
    }
    await setSetting(scopedNovelDraftKey({...local,chapterId:"duplicate"}),
      '{"title":"dupe","content":"x","future":{"key":1,"key":2}}');
    await setSetting(scopedNovelDraftKey({...local,chapterId:"missing-content"}),'{"title":"bad"}');
    await setSetting(scopedNovelDraftKey({...local,chapterId:"bad-json"}),'{bad');
    const before=await rawRows();
    const catalog=await listScopedNovelDraftRecovery();
    expect(catalog.entries).toHaveLength(3);
    expect(catalog.unreadableCount).toBe(8);
    expect(await rawRows()).toEqual(before);
  });

  it("source-scoped token cannot be swapped even for identical raw record and unchanged IDs",async()=>{
    await setSetting(scopedNovelDraftKey(a),rawA);
    await setSetting(scopedNovelDraftKey(b),rawA);
    const catalog=await listScopedNovelDraftRecovery();
    const entryA=pick(catalog,a);
    expect(entryA.versionToken).not.toBe(pick(catalog,b).versionToken);
    const forged={...selection(catalog,entryA),source:b.source};
    expect(await readScopedNovelDraftRecovery(forged)).toEqual({status:"changed"});
    expect(await prepareScopedNovelDraftRecoveryExport(forged,"json")).toEqual({status:"changed"});
  });

  it("missing、changed、unreadable differ and unknown raw remains intact",async()=>{
    await seed();
    const catalog=await listScopedNovelDraftRecovery();
    const selected=selection(catalog,pick(catalog,a));
    await setSetting(scopedNovelDraftKey(a),rawA.replace("tail","other"));
    expect(await readScopedNovelDraftRecovery(selected)).toEqual({status:"changed"});
    await setSetting(scopedNovelDraftKey(a),'{"title":"bad","title":"other","content":"x"}');
    expect(await prepareScopedNovelDraftRecoveryExport(selected,"text")).toEqual({status:"unreadable"});
    expect(await getSetting(scopedNovelDraftKey(a))).toBe('{"title":"bad","title":"other","content":"x"}');
    await getDatabase().runAsync("DELETE FROM kv WHERE key=?",[scopedNovelDraftKey(a)]);
    expect(await readScopedNovelDraftRecovery(selected)).toEqual({status:"missing"});
  });

  it("second actual SQLite read rejects edit after captured snapshot, never exports old content",async()=>{
    await seed();
    const catalog=await listScopedNovelDraftRecovery();
    const selected=selection(catalog,pick(catalog,a));
    const pause=holdNextSnapshotClose();
    const exported=prepareScopedNovelDraftRecoveryExport(selected,"text");
    try {
      await pause.entered;
      await setSetting(scopedNovelDraftKey(a),rawA.replace("tail","updated"));
    } finally {pause.release();}
    expect(await exported).toEqual({status:"changed"});
    expect(await getSetting(scopedNovelDraftKey(a))).toContain("updated");
  });

  it("re-pair invalidates previous selection even same destination; new archive selection may read old source",async()=>{
    await pair(A);
    await seed();
    const old=await listScopedNovelDraftRecovery();
    const oldSelection=selection(old,pick(old,a));
    await pair(B);
    await expect(prepareScopedNovelDraftRecoveryExport(oldSelection,"json")).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    const now=await listScopedNovelDraftRecovery();
    expect(await readScopedNovelDraftRecovery(selection(now,pick(now,a)))).toMatchObject({status:"ready",rawJson:rawA});
    await pair(B);
    await expect(readScopedNovelDraftRecovery(selection(now,pick(now,b)))).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
  });
});
