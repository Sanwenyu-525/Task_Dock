import { beforeEach, describe, expect, it, vi } from "vitest";
import * as SQLite from "expo-sqlite";
import * as Crypto from "expo-crypto";
import { captureNovelProgressPermit } from "../novelProgress";
import type { DraftHistoryOriginProof } from "../novelDraftHistory";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { saveConnection } from "../syncConnection";
import { applyPullChanges, loadNovelMirrorDestination } from "../sync";
import { getNovel, getNovelChapter, getNovelEditDrafts, saveNovelEditDraft } from "../novels";
import { getChapterDraftHistory, getNovelDraftHistorySettings, NOVEL_DRAFT_HISTORY_KEY,
  recordNovelDraftHistoryVersion, restoreNovelDraftHistoryVersion, saveNovelDraftHistorySettings } from "../novelDraftHistory";
import { shouldAutoSnapshot, type NovelDraftHistoryTrigger } from "../../lib/novelDraftHistory";
import type { Change } from "../../lib/sync/protocol";

const AT = 1766000000000;
const PROJECT = "p-copy", CHAPTER = "c-copy";
const A = {baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B = {...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};

async function pairAndPull(meta: typeof A, name: string, text: string) {
  await saveConnection({token:"a".repeat(64),meta});
  const changes: Change[] = [
    {entity:"novel_project",id:PROJECT,rev:1,deleted:false,updated_at:AT,fields:{name,status:"active",createdAt:AT,updatedAt:AT}},
    {entity:"novel_chapter",id:CHAPTER,rev:2,deleted:false,updated_at:AT,fields:{projectId:PROJECT,title:name+"第一章",content:text,wordCount:text.length,sortOrder:0,createdAt:AT,updatedAt:AT}},
  ];
  expect((await applyPullChanges(changes)).applied).toBe(2);
  expect((await getNovel(PROJECT))?.name).toBe(name);
  expect((await getNovelChapter(CHAPTER))?.content).toBe(text);
  return loadNovelMirrorDestination();
}

function legacyEntry(i: number) {
  return {id:`legacy-${i}`,projectId:PROJECT,chapterId:CHAPTER,title:"A第一章",content:`A独有旧稿${i}\r\n原始换行`,savedAt:AT+i,
    trigger:"manual",wordCount:42,deltaWords:null,sentTag:false,future:{keep:i}};
}
async function legacyFull() {
  const a=await pairAndPull(A,"A作品：海上","A唯一原稿：海上风暴");
  await saveNovelDraftHistorySettings({autoIntervalMin:3,maxVersions:10});
  // Actual pre-upgrade v1 schema: records do not know what connection existed
  // when written. Distinct books in this fixture intentionally reuse copied IDs.
  const legacy=Array.from({length:10},(_,i)=>legacyEntry(10-i));
  const raw=JSON.stringify({[PROJECT]:{[CHAPTER]:legacy},other:{raw:[{unknown:"保留"}]}});
  await setSetting(NOVEL_DRAFT_HISTORY_KEY,raw);
  const b=await pairAndPull(B,"B作品：山里","B完全不同原稿：山里暴雪");
  expect(a).not.toBe(b);
  expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(raw);
  expect((await getChapterDraftHistory(PROJECT,CHAPTER)).map(v=>v.id)).toEqual(legacy.map(v=>v.id));
  const chapter=(await getNovelChapter(CHAPTER))!;
  const content=chapter.content+"\nB新段落";
  const now=AT+600000;
  await saveNovelEditDraft(PROJECT,CHAPTER,{title:chapter.title,content,savedAt:now,baseContent:chapter.content,baseUpdatedAt:chapter.updatedAt});
  return {raw,legacy,title:chapter.title,content,now};
}

beforeEach(async()=> { await closeDatabase(); await openDatabase(); });
describe("v1 unclaimed manuscript retention across actual paired mirrors",()=> {
  it("actual B autosave condition must never evict A's only retained legacy manuscript",async()=> {
    const fixture=await legacyFull();
    const versions=await getChapterDraftHistory(PROJECT,CHAPTER);
    const settings=await getNovelDraftHistorySettings();
    expect(shouldAutoSnapshot(versions[0].savedAt,fixture.now,settings.autoIntervalMin)).toBe(true);
    const result=await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:fixture.title,content:fixture.content,savedAt:fixture.now,trigger:"auto"});
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(fixture.raw);
    expect(result.added).toBe(false);
    expect(result).toMatchObject({reason:"protected_history"});
    expect((await getNovelEditDrafts())[PROJECT][CHAPTER].content).toBe(fixture.content);
    expect((await getDatabase().getFirstAsync<{n:number}>("SELECT COUNT(*) AS n FROM outbox"))?.n).toBe(0);
  });
  for (const trigger of ["manual","before_send"] as const satisfies readonly NovelDraftHistoryTrigger[]) {
    it(`${trigger} is not approval to discard a different or unclaimed old history`,async()=> {
      const fixture=await legacyFull();
      const result=await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:fixture.title,content:fixture.content,savedAt:fixture.now,trigger});
      expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(fixture.raw);
      expect(result).toMatchObject({added:false,reason:"protected_history"});
    });
  }
  it("restore must not authorize overwrite of the current only draft when no safe backup slot exists",async()=> {
    const fixture=await legacyFull();
    const result=await restoreNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,targetId:fixture.legacy[9].id,currentTitle:fixture.title,currentContent:fixture.content,currentSavedAt:fixture.now,now:fixture.now});
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(fixture.raw);
    expect(result).toMatchObject({ok:false,target:null,backup:null});
    expect((await getNovelEditDrafts())[PROJECT][CHAPTER].content).toBe(fixture.content);
  });
});


async function sourceForCurrent(draftSavedAt?: number): Promise<DraftHistoryOriginProof> {
  const permit=await captureNovelProgressPermit();
  const chapter=await getNovelChapter(CHAPTER);
  if (!permit || !chapter) throw Error("fixture source not verified");
  return {permit,baseContent:chapter.content,baseUpdatedAt:chapter.updatedAt,...(draftSavedAt===undefined?{}:{draftSavedAt})};
}
async function saveAndAppend(source:DraftHistoryOriginProof, title:string, content:string, savedAt:number, trigger:NovelDraftHistoryTrigger="auto") {
  await saveNovelEditDraft(PROJECT,CHAPTER,{title,content,savedAt,baseContent:source.baseContent,baseUpdatedAt:source.baseUpdatedAt});
  return recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title,content,savedAt,trigger,source:{...source,draftSavedAt:savedAt}});
}
async function seedVerifiedA(count:number) {
  await pairAndPull(A,"同源A作品","A原始正文");
  await saveNovelDraftHistorySettings({autoIntervalMin:3,maxVersions:10});
  const source=await sourceForCurrent();
  // Manual snapshots can be taken in memory from a trustworthy loaded original.
  const ids:string[]=[];
  for(let i=0;i<count;i++) {
    const result=await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:"章",content:"A留痕"+i,savedAt:AT+i+1,trigger:"manual",source});
    if(!result.added)throw Error("fixture append failed");ids.push(result.version.id);
  }
  return {source,ids};
}
const rawVersions=async()=>JSON.parse((await getSetting(NOVEL_DRAFT_HISTORY_KEY))!)[PROJECT][CHAPTER] as Record<string,any>[];

describe("verified-source retention actual SQLite writes",()=> {
  it("a changed same-ID preview cannot prune another verified history row while restoring",async()=>{
    const {source,ids}=await seedVerifiedA(10);
    const preview=(await getChapterDraftHistory(PROJECT,CHAPTER)).find(version=>version.id===ids[5])!;
    const raw=JSON.parse((await getSetting(NOVEL_DRAFT_HISTORY_KEY))!);
    const changed=raw[PROJECT][CHAPTER].find((version:{id:string})=>version.id===preview.id);
    changed.content="不同的历史正文";
    const preserved=JSON.stringify(raw);
    await setSetting(NOVEL_DRAFT_HISTORY_KEY,preserved);

    const restore=await restoreNovelDraftHistoryVersion({
      projectId:PROJECT,chapterId:CHAPTER,targetId:preview.id,expectedTarget:preview,
      currentTitle:"章",currentContent:"恢复前的未保存正文",currentSavedAt:AT+5000,now:AT+5000,source,
    });
    expect(restore).toMatchObject({ok:false,target:null,backup:null,reason:"所选历史版本已变化，请重新核对"});
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(preserved); // no backup and no eviction
    const refreshed=(await getChapterDraftHistory(PROJECT,CHAPTER)).find(version=>version.id===preview.id)!;
    const confirmed=await restoreNovelDraftHistoryVersion({
      projectId:PROJECT,chapterId:CHAPTER,targetId:refreshed.id,expectedTarget:refreshed,
      currentTitle:"章",currentContent:"恢复前的未保存正文",currentSavedAt:AT+5000,now:AT+5000,source,
    });
    expect(confirmed).toMatchObject({ok:true,target:refreshed,backup:{trigger:"before_restore",content:"恢复前的未保存正文"}});
    expect((await rawVersions()).map(row=>row.id)).toContain(preview.id);
    expect((await rawVersions())).toHaveLength(10);
  });
  it("valid B proof cannot prune a full legacy budget; increasing the existing upper limit releases safe space without altering old rows",async()=> {
    const f=await legacyFull();const source=await sourceForCurrent(f.now);
    const input={projectId:PROJECT,chapterId:CHAPTER,title:f.title,content:f.content,savedAt:f.now,trigger:"auto" as const,source};
    expect(await recordNovelDraftHistoryVersion(input)).toMatchObject({added:false,reason:"protected_history"});
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(f.raw);
    await saveNovelDraftHistorySettings({autoIntervalMin:3,maxVersions:20});
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(f.raw);
    const result=await recordNovelDraftHistoryVersion(input);expect(result.added).toBe(true);
    const raw=await rawVersions();expect(raw).toHaveLength(11);
    expect(raw.slice(1)).toEqual(f.legacy);
    expect(raw[0].retentionSource).toMatchObject({version:1,projectId:PROJECT,chapterId:CHAPTER,baseUpdatedAt:AT,baseSha256:expect.stringMatching(/^[0-9a-f]{64}$/),recordSha256:expect.stringMatching(/^[0-9a-f]{64}$/)});
    expect(raw[0].retentionSource.destination).toBe(await loadNovelMirrorDestination());
    expect(await recordNovelDraftHistoryVersion(input)).toMatchObject({added:false,reason:"duplicate",duplicateVersion:result.added?result.version:undefined});
  });
  it("full mixed capacity prunes only an older proven B version, not any A version, including after a real newer B mirror pull",async()=> {
    const a=await seedVerifiedA(9);const old=await rawVersions();
    await pairAndPull(B,"不同B作品","B原始正文");const b=await sourceForCurrent();
    const first=await saveAndAppend(b,"章","一份B新历史",AT+1000);if(!first.added)throw Error("B fixture");
    const rev=3, updatedAt=AT+2000;
    const pull=await applyPullChanges([{entity:"novel_chapter",id:CHAPTER,rev,deleted:false,updated_at:updatedAt,
      fields:{projectId:PROJECT,title:"B第一章",content:"B正常更新原稿",wordCount:8,sortOrder:0,createdAt:AT,updatedAt}}]);
    expect(pull.applied).toBe(1);
    const fresh=await sourceForCurrent();
    const second=await saveAndAppend(fresh,"章","二份B新历史",AT+3000);expect(second.added).toBe(true);
    const raw=await rawVersions();expect(raw).toHaveLength(10);expect(raw.slice(1)).toEqual(old);
    expect(raw.map(v=>v.id)).not.toContain(first.version.id);
    expect(raw.slice(1).map(v=>v.id)).toEqual([...a.ids].reverse());
    expect(raw[0].retentionSource.baseUpdatedAt).toBe(updatedAt);
  });
  it("stale A permit and even copied matching original text on current B do not permit pruning A records",async()=> {
    const {source}=await seedVerifiedA(10);const before=await getSetting(NOVEL_DRAFT_HISTORY_KEY);
    await pairAndPull(B,"B复制相同标题","A原始正文");expect(source.permit.signal.aborted).toBe(true);
    const b=await sourceForCurrent();
    await saveNovelEditDraft(PROJECT,CHAPTER,{title:"章",content:"新的B草稿",savedAt:AT+1000,baseUpdatedAt:b.baseUpdatedAt,baseContent:b.baseContent});
    for(const proof of [source,{...b,draftSavedAt:AT+1000}]) {
      expect(await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:"章",content:"新的B草稿",savedAt:AT+1000,trigger:"auto",source:proof})).toMatchObject({added:false,reason:"protected_history"});
      expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
    }
  });
  it("same route/address change keeps old record provenance but invalidates stale operation proof", async()=> {
    const {source,ids}=await seedVerifiedA(10);const before=await getSetting(NOVEL_DRAFT_HISTORY_KEY);
    await saveConnection({token:"a".repeat(64),meta:{...A,baseUrl:"https://192.0.2.99:47822",host:"192.0.2.99"}});
    expect(source.permit.signal.aborted).toBe(true);
    const old=await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:"章",content:"陈旧编辑操作",trigger:"manual",savedAt:AT+2000,source});
    expect(old).toMatchObject({added:false,reason:"protected_history"});expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
    const fresh=await sourceForCurrent();
    const result=await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:"章",content:"新读入编辑操作",trigger:"manual",savedAt:AT+3000,source:fresh});
    expect(result.added).toBe(true);const raw=await rawVersions();expect(raw).toHaveLength(10);expect(raw.map(v=>v.id)).not.toContain(ids[0]);
  });
  it("a real competing same-timestamp official manuscript update invalidates source atomically at history CAS",async()=> {
    const {source}=await seedVerifiedA(10);const before=await getSetting(NOVEL_DRAFT_HISTORY_KEY);
    const open=SQLite.openDatabaseAsync;let sawGuardedWrite=false;
    const spy=vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async (...args)=>{
      const writer=await open(...args);const run=writer.runAsync.bind(writer);
      vi.spyOn(writer,"runAsync").mockImplementationOnce(async (sql,...params)=>{
        sawGuardedWrite=String(sql).includes("c.content=?");
        await getDatabase().runAsync("UPDATE novel_chapters SET content=? WHERE id=?",["同毫秒新正式稿",CHAPTER]);
        return run(sql,...params);
      });return writer;
    });
    try {
      expect(await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:"章",content:"迟来旧稿",trigger:"manual",savedAt:AT+3000,source})).toMatchObject({added:false,reason:"protected_history"});
    } finally {spy.mockRestore();}
    expect(sawGuardedWrite).toBe(true);expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
    expect((await getNovelChapter(CHAPTER))?.content).toBe("同毫秒新正式稿");
  });
  it("same-timestamp local draft replacement before history CAS prevents auto source claim and pruning",async()=> {
    const {source}=await seedVerifiedA(10);const before=await getSetting(NOVEL_DRAFT_HISTORY_KEY);const savedAt=AT+3000;
    const input={title:"章",content:"先保存本机草稿",savedAt,baseContent:source.baseContent,baseUpdatedAt:source.baseUpdatedAt};
    await saveNovelEditDraft(PROJECT,CHAPTER,input);
    const open=SQLite.openDatabaseAsync;let sawGuardedWrite=false;
    const spy=vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async(...args)=>{
      const writer=await open(...args);const run=writer.runAsync.bind(writer);
      vi.spyOn(writer,"runAsync").mockImplementationOnce(async(sql,...params)=>{
        sawGuardedWrite=String(sql).includes("c.content=?");
        await saveNovelEditDraft(PROJECT,CHAPTER,{...input,content:"同毫秒另一个保存稿"});
        return run(sql,...params);
      });return writer;
    });
    try {
      expect(await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:input.title,content:input.content,trigger:"auto",savedAt,source:{...source,draftSavedAt:savedAt}})).toMatchObject({added:false,reason:"protected_history"});
    } finally {spy.mockRestore();}
    expect(sawGuardedWrite).toBe(true);expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
    expect((await getNovelEditDrafts())[PROJECT][CHAPTER].content).toBe("同毫秒另一个保存稿");
  });
  it("a re-pair requested during actual source hashing invalidates the operation before retention can evict anything",async()=> {
    const {source}=await seedVerifiedA(10);const before=await getSetting(NOVEL_DRAFT_HISTORY_KEY);
    let rePair:Promise<void>|undefined;
    const digest=Crypto.digestStringAsync;
    const spy=vi.spyOn(Crypto,"digestStringAsync").mockImplementationOnce(async (...args)=>{
      rePair=saveConnection({token:"a".repeat(64),meta:B}); // queues until local guarded operation ends; old signal aborts immediately
      expect(source.permit.signal.aborted).toBe(true);
      return digest(...args);
    });
    try {
      const result=await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:"章",content:"即将失效的来源",trigger:"manual",savedAt:AT+3000,source});
      expect(result).toMatchObject({added:false,reason:"protected_history"});
    } finally {spy.mockRestore();if(rePair)await rePair;}
    expect(rePair).toBeDefined();expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
  });
  it("archived project or removed chapter cannot justify source-bound history retirement",async()=> {
    const {source}=await seedVerifiedA(10);const before=await getSetting(NOVEL_DRAFT_HISTORY_KEY);
    const input={projectId:PROJECT,chapterId:CHAPTER,title:"章",content:"受保护旧稿",trigger:"manual" as const,savedAt:AT+3000,source};
    await getDatabase().runAsync("UPDATE novel_projects SET status='archived' WHERE id=?",[PROJECT]);
    expect(await recordNovelDraftHistoryVersion(input)).toMatchObject({added:false,reason:"protected_history"});
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
    await getDatabase().runAsync("UPDATE novel_projects SET status='active' WHERE id=?",[PROJECT]);
    await getDatabase().runAsync("UPDATE novel_chapters SET deleted_at=? WHERE id=?",[AT+1,CHAPTER]);
    expect(await recordNovelDraftHistoryVersion(input)).toMatchObject({added:false,reason:"protected_history"});
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
  });
  it("tampered or copied source marker never authorizes erasing an externally replaced historical manuscript",async()=> {
    const f=await legacyFull();await saveNovelDraftHistorySettings({autoIntervalMin:3,maxVersions:20});
    const b=await sourceForCurrent(f.now);const added=await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:f.title,content:f.content,savedAt:f.now,trigger:"auto",source:b});
    expect(added.added).toBe(true);
    const raw=JSON.parse((await getSetting(NOVEL_DRAFT_HISTORY_KEY))!);raw[PROJECT][CHAPTER].pop(); // synthetic fixture now holds 9 legacy + one replaced marked record
    raw[PROJECT][CHAPTER][0].content="外部替换成唯一的新历史";const modified=JSON.stringify(raw);await setSetting(NOVEL_DRAFT_HISTORY_KEY,modified);
    await saveNovelDraftHistorySettings({autoIntervalMin:3,maxVersions:10});
    const newRecord=await saveAndAppend(b,"章","又一份稿",f.now+1000);
    expect(newRecord).toMatchObject({added:false,reason:"protected_history"});expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(modified);
  });
  it("identical legacy title/body is not an exact same-source send target or safe restore backup",async()=> {
    const f=await legacyFull();const raw=JSON.parse(f.raw);
    raw[PROJECT][CHAPTER][0]={...raw[PROJECT][CHAPTER][0],title:f.title,content:f.content};
    const before=JSON.stringify(raw);await setSetting(NOVEL_DRAFT_HISTORY_KEY,before);
    const b=await sourceForCurrent(f.now);
    const duplicate=await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:f.title,content:f.content,savedAt:f.now,trigger:"before_send",source:b});
    expect(duplicate).toMatchObject({added:false,reason:"duplicate"});expect(duplicate.duplicateVersion).toBeUndefined();
    const restore=await restoreNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,targetId:f.legacy[9].id,currentTitle:f.title,currentContent:f.content,currentSavedAt:f.now,source:b});
    expect(restore).toMatchObject({ok:false,target:null,backup:null});expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
    expect((await getNovelEditDrafts())[PROJECT][CHAPTER].content).toBe(f.content);
  });
  it("free capacity permits unclaimed local backup but never marks or modifies old entries; lowering a bound does not delete",async()=> {
    const f=await legacyFull();await saveNovelDraftHistorySettings({autoIntervalMin:3,maxVersions:20});
    const result=await recordNovelDraftHistoryVersion({projectId:PROJECT,chapterId:CHAPTER,title:f.title,content:f.content,savedAt:f.now,trigger:"auto"});
    expect(result.added).toBe(true);const raw=await rawVersions();expect(raw[0].retentionSource).toBeUndefined();expect(raw.slice(1)).toEqual(f.legacy);
    const before=await getSetting(NOVEL_DRAFT_HISTORY_KEY);await saveNovelDraftHistorySettings({autoIntervalMin:3,maxVersions:10});
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
    const source=await sourceForCurrent(f.now);const blocked=await saveAndAppend(source,"章","尝试裁剪超过预算的未核实历史",f.now+1000);
    expect(blocked).toMatchObject({added:false,reason:"protected_history"});expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
  });
});
