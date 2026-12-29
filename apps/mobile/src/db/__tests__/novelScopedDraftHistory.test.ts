// Real SQLite synthetic fixture. No live database or network/device calls.
import {afterEach,beforeEach,describe,it,expect} from "vitest";
import {closeDatabase,getDatabase,openDatabase} from "../database";
import {getSetting,setSetting} from "../kv";
import {applyPullChanges} from "../sync";
import {clearConnection,saveConnection} from "../syncConnection";
import {NOVEL_MIRROR_DESTINATION_KEY,novelDraftDestination} from "../../lib/sync/novelDraftDestination";
import {appendScopedNovelHistory,markScopedNovelHistorySent,readScopedNovelHistory,scopedNovelHistoryKey,restoreScopedNovelHistory} from "../novelScopedDraftHistory";
import {readScopedNovelDraft,saveScopedNovelDraft,scopedNovelDraftKey} from "../novelScopedDrafts";

const p="shared-project",c="shared-chapter",now=1766000000000;
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",
  deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",
  tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const legacyKey="novel.draftHistory.v1";
const legacyRaw='{"shared-project":{"shared-chapter":[{"id":"legacy","content":"unknown","future":9007199254740993}]}}';
const currentDraftKey="novel.editDrafts.v1";
const currentDraftRaw='{"shared-project":{"shared-chapter":{"content":"unknown","future":9007199254740993}}}';
const input=(id:string,content:string,savedAt=now,title="chapter")=>({id,content,savedAt,title,trigger:"manual" as const});
function keyFor(meta:typeof A) {
  return scopedNovelHistoryKey({source:{kind:"mirror",destination:novelDraftDestination(meta)!},projectId:p,chapterId:c});
}
async function pair(meta:typeof A){
  await saveConnection({token:"a".repeat(64),meta});
  await applyPullChanges([
    {entity:"novel_project",id:p,rev:1,deleted:false,updated_at:now,fields:{name:meta.serverName,status:"active",createdAt:now,updatedAt:now}},
    {entity:"novel_chapter",id:c,rev:2,deleted:false,updated_at:now,fields:{projectId:p,volumeId:null,title:"chapter",
      content:meta.serverName+" original",wordCount:10,sortOrder:0,createdAt:now,updatedAt:now}},
  ]);
}
async function localChapter(){
  const db=getDatabase();
  await db.runAsync("INSERT INTO novel_projects(id,name,status,created_at,updated_at) VALUES(?,?,?,?,?)",[p,"offline","active",now,now]);
  await db.runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",[c,p,"chapter","offline",now,now]);
}
beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{await closeDatabase();});

describe("scoped history isolation and exact mutations",()=>{
  it("same IDs A/B and re-pair never adopt legacy history or old signal",async()=>{
    await setSetting(legacyKey,legacyRaw);
    await setSetting(currentDraftKey,currentDraftRaw);
    await pair(A);
    const a0=await readScopedNovelHistory(p,c);
    expect(a0).toMatchObject({versionToken:null,versions:[]});
    const a=await appendScopedNovelHistory(a0,input("same","A private"));
    const rawA=await getSetting(keyFor(A));
    await pair(B);
    const b0=await readScopedNovelHistory(p,c);
    expect(b0.versions).toEqual([]);
    const b=await appendScopedNovelHistory(b0,input("same","B private"));
    await expect(appendScopedNovelHistory(a.snapshot,input("late","stale"))).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    expect(await getSetting(keyFor(A))).toBe(rawA);
    expect(b.version.content).toBe("B private");
    await pair(A);
    const again=await readScopedNovelHistory(p,c);
    expect(again.versions[0].content).toBe("A private");
    expect(again.versionToken).toBe(a.snapshot.versionToken);
    await expect(markScopedNovelHistorySent(a.snapshot,a.version)).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
    expect(await getSetting(currentDraftKey)).toBe(currentDraftRaw);
    expect(await getDatabase().getAllAsync("SELECT * FROM outbox")).toEqual([]);
  });
  it("strict CAS protects absent token, stale token and simultaneous append",async()=>{
    await pair(A);
    const initial=await readScopedNovelHistory(p,c);
    const results=await Promise.allSettled([
      appendScopedNovelHistory(initial,input("one","first")),
      appendScopedNovelHistory(initial,input("two","second")),
    ]);
    expect(results.filter(x=>x.status==="fulfilled")).toHaveLength(1);
    const failed=results.find(x=>x.status==="rejected");
    expect(failed).toMatchObject({reason:{kind:"conflict"}});
    const current=await readScopedNovelHistory(p,c);
    const raw=await getSetting(keyFor(A));
    await expect(markScopedNovelHistorySent(initial,current.versions[0])).rejects.toMatchObject({kind:"conflict"});
    await expect(appendScopedNovelHistory({...current,versionToken:undefined} as never,input("bad","bad"))).rejects.toMatchObject({kind:"validation"});
    expect(await getSetting(keyFor(A))).toBe(raw);
  });
  it("title-aware dedupe returns exact prior version and mismatched reused ID rejects",async()=>{
    await pair(A);
    const one=await appendScopedNovelHistory(await readScopedNovelHistory(p,c),input("one","\r\nbody",now,"old"));
    const two=await appendScopedNovelHistory(one.snapshot,input("two","\nbody",now+1,"new"));
    expect(two.added).toBe(true);
    expect(two.snapshot.versions.map(v=>v.id)).toEqual(["two","one"]);
    const raw=await getSetting(keyFor(A));
    const duplicate=await appendScopedNovelHistory(two.snapshot,input("three","\nbody",now+2,"new"));
    expect(duplicate.added).toBe(false);
    expect(duplicate.version.id).toBe("two");
    expect(duplicate.snapshot.versionToken).toBe(two.snapshot.versionToken);
    expect(await getSetting(keyFor(A))).toBe(raw);
    await expect(appendScopedNovelHistory(two.snapshot,input("one","different"))).rejects.toMatchObject({kind:"conflict"});
    expect(await getSetting(keyFor(A))).toBe(raw);
  });
  it("mark-sent has no time or latest fallback and is idempotent for exact target",async()=>{
    await pair(A);
    const one=await appendScopedNovelHistory(await readScopedNovelHistory(p,c),input("one","first"));
    const two=await appendScopedNovelHistory(one.snapshot,input("two","second"));
    const raw=await getSetting(keyFor(A));
    for(const wrong of [{...one.version,id:"missing"},{...one.version,title:"changed"},{...one.version,content:"other"},{...one.version,savedAt:now+1}]){
      await expect(markScopedNovelHistorySent(two.snapshot,wrong)).rejects.toMatchObject({kind:"conflict"});
    }
    expect(await getSetting(keyFor(A))).toBe(raw);
    const marked=await markScopedNovelHistorySent(two.snapshot,one.version);
    expect(marked.versions.find(v=>v.id==="one")?.sentTag).toBe(true);
    expect(marked.versions.find(v=>v.id==="two")?.sentTag).toBe(false);
    expect((await markScopedNovelHistorySent(marked,one.version)).versionToken).toBe(marked.versionToken);
  });
  it("retention affects only verified current slot, keeps newly added version despite backward clock",async()=>{
    await setSetting(legacyKey,legacyRaw);
    await pair(B);
    await appendScopedNovelHistory(await readScopedNovelHistory(p,c),input("b","B sibling"));
    const rawB=await getSetting(keyFor(B));
    await pair(A);
    let snapshot=await readScopedNovelHistory(p,c);
    for(let i=0;i<11;i++) snapshot=(await appendScopedNovelHistory(snapshot,input("a"+i,"draft "+i,now+i),10)).snapshot;
    expect(snapshot.versions.map(v=>v.id)).not.toContain("a0");
    const backwards=await appendScopedNovelHistory(snapshot,input("oldclock","clock moved",now-10),10);
    expect(backwards.snapshot.versions).toHaveLength(10);
    expect(backwards.snapshot.versions.map(v=>v.id)).toContain("oldclock");
    expect(backwards.snapshot.versions.map(v=>v.id)).not.toContain("a1");
    expect(await getSetting(keyFor(B))).toBe(rawB);
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
  });
  it("malformed/duplicate/future-format current slot rejects without rewrite",async()=>{
    await pair(A);
    const saved=await appendScopedNovelHistory(await readScopedNovelHistory(p,c),input("one","first"));
    const good=(await getSetting(keyFor(A)))!;
    const row=JSON.parse(good)[0];
    for(const bad of [
      "{bad",
      JSON.stringify([row,row]),
      good.replace('"id":"one"','"id":"other","id":"one"'),
      good.replace('"id":"one"','"id":"one","future":9007199254740993'),
      JSON.stringify([{...row,projectId:"wrong"}]),
      JSON.stringify([{...row,wordCount:99}]),
      JSON.stringify([{...row,savedAt:"1"}]),
      JSON.stringify([{...row,deltaWords:1}]),
    ]){
      await setSetting(keyFor(A),bad);
      await expect(readScopedNovelHistory(p,c)).rejects.toMatchObject({kind:"storage"});
      await expect(appendScopedNovelHistory(saved.snapshot,input("new","new"))).rejects.toMatchObject({kind:"storage"});
      expect(await getSetting(keyFor(A))).toBe(bad);
    }
  });
  it("true offline local works, residual mirror rejects, retired history remains intact",async()=>{
    await clearConnection();
    await localChapter();
    const local=await readScopedNovelHistory(p,c);
    expect(local.source).toEqual({kind:"local"});
    const saved=await appendScopedNovelHistory(local,input("local","offline"));
    const key=scopedNovelHistoryKey(saved.snapshot);
    const raw=await getSetting(key);
    await expect(readScopedNovelHistory("wrong",c)).rejects.toMatchObject({kind:"conflict"});
    await getDatabase().runAsync("UPDATE novel_chapters SET deleted_at=? WHERE id=?",[now+1,c]);
    await expect(appendScopedNovelHistory(saved.snapshot,input("late","retired"))).rejects.toMatchObject({kind:"conflict"});
    expect(await getSetting(key)).toBe(raw);
    await getDatabase().runAsync("UPDATE novel_chapters SET deleted_at=NULL WHERE id=?",[c]);
    await setSetting(NOVEL_MIRROR_DESTINATION_KEY,novelDraftDestination(A)!);
    await expect(readScopedNovelHistory(p,c)).rejects.toMatchObject({kind:"storage"});
    expect(await getSetting(key)).toBe(raw);
  });
});

describe("atomic verified history restore",()=>{
  async function setup(){
    await pair(A);
    const history=await appendScopedNovelHistory(await readScopedNovelHistory(p,c),input("old","older",now,"old title"));
    const draft=await saveScopedNovelDraft(await readScopedNovelDraft(p,c),{
      title:"current title",content:"current body",savedAt:now+1,baseUpdatedAt:now-1,baseContent:"original baseline",
    });
    return {history,draft};
  }
  async function bothBytes(){
    const dkey=scopedNovelDraftKey({source:{kind:"mirror",destination:novelDraftDestination(A)!},projectId:p,chapterId:c});
    return Promise.all([getSetting(keyFor(A)),getSetting(dkey)]);
  }
  it("backups actual saved body and restores selected version in one transaction preserving baseline",async()=>{
    await setSetting(legacyKey,legacyRaw);
    await setSetting(currentDraftKey,currentDraftRaw);
    const {history,draft}=await setup();
    const result=await restoreScopedNovelHistory(history.snapshot,draft,history.version,"backup",now+2);
    expect(result.backup).toMatchObject({id:"backup",trigger:"before_restore",title:"current title",content:"current body",savedAt:now+2});
    expect(result.draft.draft).toEqual({title:"old title",content:"older",savedAt:now+2,baseUpdatedAt:now-1,baseContent:"original baseline"});
    expect((await readScopedNovelDraft(p,c)).versionToken).toBe(result.draft.versionToken);
    expect((await readScopedNovelHistory(p,c)).versions).toEqual(result.history.versions);
    expect(result.history.versions.find(v=>v.id==="old")).toMatchObject(history.version);
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
    expect(await getSetting(currentDraftKey)).toBe(currentDraftRaw);
    expect(await getDatabase().getAllAsync("SELECT * FROM outbox")).toEqual([]);
  });
  it("stale history/draft and mismatched selected identity reject without either write",async()=>{
    const {history,draft}=await setup();
    const next=await appendScopedNovelHistory(history.snapshot,input("newer","newer history",now+2));
    const newerDraft=await saveScopedNovelDraft(draft,{...draft.draft!,content:"newest editor",savedAt:now+3});
    const before=await bothBytes();
    await expect(restoreScopedNovelHistory(history.snapshot,newerDraft,history.version,"backup",now+4)).rejects.toMatchObject({kind:"conflict"});
    await expect(restoreScopedNovelHistory(next.snapshot,draft,history.version,"backup",now+4)).rejects.toMatchObject({kind:"conflict"});
    for(const target of [{...history.version,id:"unknown"},{...history.version,title:"wrong"},{...history.version,content:"fake body"},
      {...history.version,savedAt:now+50},{...history.version,trigger:"auto" as const}]){
      await expect(restoreScopedNovelHistory(next.snapshot,newerDraft,target,"backup",now+4)).rejects.toMatchObject({kind:"conflict"});
    }
    await expect(restoreScopedNovelHistory(next.snapshot,newerDraft,history.version,"old",now+4)).rejects.toMatchObject({kind:"conflict"});
    expect(await bothBytes()).toEqual(before);
  });
  it("rollback restores both original raw slots when second UPDATE genuinely fails",async()=>{
    const {history,draft}=await setup();
    const before=await bothBytes();
    await getDatabase().execAsync("CREATE TRIGGER fail_restore_draft BEFORE UPDATE ON kv WHEN NEW.key LIKE 'novel.editDrafts.v2:%' BEGIN SELECT RAISE(ABORT,'forced restore draft failure'); END");
    await expect(restoreScopedNovelHistory(history.snapshot,draft,history.version,"backup",now+2)).rejects.toThrow("forced restore draft failure");
    expect(await bothBytes()).toEqual(before);
    await getDatabase().execAsync("DROP TRIGGER fail_restore_draft");
    expect((await restoreScopedNovelHistory(history.snapshot,draft,history.version,"backup",now+2)).draft.draft?.content).toBe("older");
  });
  it("full cap retains exact oldest target, new backup, other scope and legacy",async()=>{
    await setSetting(legacyKey,legacyRaw);
    await pair(B);
    await appendScopedNovelHistory(await readScopedNovelHistory(p,c),input("sibling","B history"));
    const b=await saveScopedNovelDraft(await readScopedNovelDraft(p,c),{title:"B",content:"B draft",savedAt:now,baseUpdatedAt:0});
    const bbytes=await Promise.all([getSetting(keyFor(B)),getSetting(scopedNovelDraftKey(b))]);
    const {history,draft}=await setup();
    let current=history.snapshot;
    for(let i=0;i<9;i++) current=(await appendScopedNovelHistory(current,input("v"+i,"version "+i,now+i+1),10)).snapshot;
    expect(current.versions.at(-1)?.id).toBe("old");
    const result=await restoreScopedNovelHistory(current,draft,history.version,"backup",now-1,10);
    expect(result.history.versions).toHaveLength(10);
    expect(result.history.versions.map(v=>v.id)).toContain("old");
    expect(result.history.versions.map(v=>v.id)).toContain("backup");
    expect(result.history.versions.map(v=>v.id)).not.toContain("v0");
    // Despite the old requested wall clock, the new logical restore/version
    // must follow both the previous draft and every retained history version.
    expect(result.history.versions[0]).toMatchObject({id:"backup",savedAt:now+10});
    expect(result.draft.draft?.savedAt).toBe(now+10);
    expect((await readScopedNovelDraft(p,c)).draft?.savedAt).toBe(now+10);
    expect(await Promise.all([getSetting(keyFor(B)),getSetting(scopedNovelDraftKey(b))])).toEqual(bbytes);
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
  });
  it("absent draft and blank history target fail closed; title-only change is restorable",async()=>{
    await pair(A);
    const old=await appendScopedNovelHistory(await readScopedNovelHistory(p,c),input("old","same",now,"old title"));
    const absent=await readScopedNovelDraft(p,c);
    const before=await bothBytes();
    await expect(restoreScopedNovelHistory(old.snapshot,absent,old.version,"backup",now+1)).rejects.toMatchObject({kind:"conflict"});
    expect(await bothBytes()).toEqual(before);
    const draft=await saveScopedNovelDraft(absent,{title:"different",content:"same",savedAt:now,baseUpdatedAt:0});
    const blank=await appendScopedNovelHistory(old.snapshot,input("blank","  ",now+1,"empty"));
    const beforeBlank=await bothBytes();
    await expect(restoreScopedNovelHistory(blank.snapshot,draft,blank.version,"backup",now+2)).rejects.toMatchObject({kind:"validation"});
    expect(await bothBytes()).toEqual(beforeBlank);
    const result=await restoreScopedNovelHistory(blank.snapshot,draft,old.version,"backup",now+2);
    expect(result.draft.draft?.title).toBe("old title");
    expect(result.backup.title).toBe("different");
    expect(result.draft.draft?.baseContent).toBeUndefined();
  });
  it("cross-source, old lease and retired chapter cannot restore or change retained bytes",async()=>{
    const {history,draft}=await setup();
    const before=await bothBytes();
    await pair(B);
    const other=await saveScopedNovelDraft(await readScopedNovelDraft(p,c),{title:"other",content:"other",savedAt:now,baseUpdatedAt:0});
    await expect(restoreScopedNovelHistory(history.snapshot,other,history.version,"backup",now+2)).rejects.toMatchObject({kind:"conflict"});
    await expect(restoreScopedNovelHistory(history.snapshot,draft,history.version,"backup",now+2)).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    await pair(A);
    const liveHistory=await readScopedNovelHistory(p,c),liveDraft=await readScopedNovelDraft(p,c);
    await applyPullChanges([{entity:"novel_chapter",id:c,rev:3,deleted:true,updated_at:now+10,fields:{}}]);
    await expect(restoreScopedNovelHistory(liveHistory,liveDraft,history.version,"backup",now+3)).rejects.toMatchObject({kind:"conflict"});
    expect(await bothBytes()).toEqual(before);
  });
});

it("restore cannot overflow the exact logical version clock or retire either history/draft slot",async()=>{
  await pair(A);
  const old=await appendScopedNovelHistory(await readScopedNovelHistory(p,c),input("old","original",now));
  const future=await appendScopedNovelHistory(old.snapshot,input("max","future history",Number.MAX_SAFE_INTEGER));
  const draft=await saveScopedNovelDraft(await readScopedNovelDraft(p,c),{title:"Current",content:"unreplaceable current",savedAt:now+1,baseUpdatedAt:now});
  const before=await Promise.all([getSetting(scopedNovelHistoryKey(future.snapshot)),getSetting(scopedNovelDraftKey(draft))]);
  await expect(restoreScopedNovelHistory(future.snapshot,draft,old.version,"backup",now+2)).rejects.toMatchObject({kind:"validation"});
  expect(await Promise.all([getSetting(scopedNovelHistoryKey(future.snapshot)),getSetting(scopedNovelDraftKey(draft))])).toEqual(before);
  expect((await readScopedNovelDraft(p,c)).draft?.content).toBe("unreplaceable current");
  expect((await readScopedNovelHistory(p,c)).versions.map(v=>v.id)).toEqual(["max","old"]);
});
