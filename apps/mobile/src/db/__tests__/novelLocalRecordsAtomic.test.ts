import { beforeEach, describe, expect, it, vi } from "vitest";
import * as SQLite from "expo-sqlite";
import { getSetting, setSetting } from "../kv";
import { saveConnection,clearConnection,connectionSignal,withLocalConnectionQueue } from "../syncConnection";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { saveNovelAnnotation, deleteNovelAnnotation, getNovelAnnotations, saveNovelBookmark, deleteNovelBookmark, getNovelBookmarks, NOVEL_ANNOTATIONS_KEY, NOVEL_BOOKMARKS_KEY } from "../novels";
import { getChapterDraftHistory, getNovelDraftHistoryMap, markNovelDraftHistorySent, recordNovelDraftHistoryVersion, restoreNovelDraftHistoryVersion, saveNovelDraftHistorySettings, NOVEL_DRAFT_HISTORY_KEY, NOVEL_DRAFT_HISTORY_SETTINGS_KEY, type DraftHistoryOriginProof } from "../novelDraftHistory";
import { openVerifiedHistorySource } from "./novelHistorySourceFixture";
const annotation=(note:string)=>({excerpt:"原文",note,savedAt:1});
const record=(chapterId:string,content:string,savedAt:number,source?:DraftHistoryOriginProof)=>recordNovelDraftHistoryVersion({projectId:"p",chapterId,title:"章",content,savedAt,trigger:"manual",now:savedAt,...(source?{source}:{})});
const defer=()=>{let release!:()=>void;const done=new Promise<void>(r=>{release=r;});return {done,release};};
beforeEach(async()=>{await closeDatabase();await openDatabase();});
describe("actual local record APIs concurrent durability",()=>{
  it("different annotation paragraphs must both survive concurrent successful saves",async()=>{
    await Promise.all([saveNovelAnnotation("p","c",0,annotation("甲")),saveNovelAnnotation("p","c",1,annotation("乙"))]);
    const map=await getNovelAnnotations(); console.info("annotation after both resolve",JSON.stringify(map));
    expect(map.p.c).toMatchObject({0:{note:"甲"},1:{note:"乙"}});
  });
  it("annotation update must survive concurrent deletion of another paragraph",async()=>{
    await saveNovelAnnotation("p","c",0,annotation("旧甲"));await saveNovelAnnotation("p","c",1,annotation("旧乙"));
    await Promise.all([saveNovelAnnotation("p","c",1,annotation("新乙")),deleteNovelAnnotation("p","c",0)]);
    const map=await getNovelAnnotations(); console.info("annotation after update+delete",JSON.stringify(map));
    expect(map.p.c[0]).toBeUndefined();expect(map.p.c[1]?.note).toBe("新乙");
  });
  it("bookmarks on distinct chapters must both survive concurrent successful saves",async()=>{
    await Promise.all([saveNovelBookmark("p","c1",0.1,1),saveNovelBookmark("p","c2",0.2,2)]);
    const map=await getNovelBookmarks(); console.info("bookmark after both resolve",JSON.stringify(map));
    expect(map.p).toMatchObject({c1:{percent:0.1},c2:{percent:0.2}});
  });
  it("bookmark update must survive concurrent deletion of another chapter",async()=>{
    await saveNovelBookmark("p","c1",0.1,1);await saveNovelBookmark("p","c2",0.2,2);
    await Promise.all([saveNovelBookmark("p","c2",0.8,3),deleteNovelBookmark("p","c1")]);
    const map=await getNovelBookmarks(); console.info("bookmark after update+delete",JSON.stringify(map));
    expect(map.p.c1).toBeUndefined();expect(map.p.c2?.percent).toBe(0.8);
  });
  it("two successful append operations in one chapter preserve both immutable history versions",async()=>{
    const results=await Promise.all([record("c","甲版",1),record("c","乙版",2)]);
    expect(results.map(x=>x.added)).toEqual([true,true]);
    const versions=await getChapterDraftHistory("p","c"); console.info("history same chapter",versions.map(x=>x.content));
    expect(versions.map(x=>x.content)).toEqual(["乙版","甲版"]);
  });
  it("history in different chapters cannot be lost when both append operations succeed",async()=>{
    const results=await Promise.all([record("c1","甲版",1),record("c2","乙版",2)]);
    expect(results.map(x=>x.added)).toEqual([true,true]);
    const map=await getNovelDraftHistoryMap(); console.info("history distinct chapters",Object.keys(map.p??{}));
    expect(map.p).toMatchObject({c1:[{content:"甲版"}],c2:[{content:"乙版"}]});
  });
  it("concurrent sent-tag and same-chapter append preserve both new version and exact tagged version",async()=>{
    const original=await record("c","旧稿",1);expect(original.added).toBe(true);
    const [marked,added]=await Promise.all([markNovelDraftHistorySent("p","c",1),record("c","新稿",2)]);
    expect(marked?.sentTag).toBe(true);expect(added.added).toBe(true);
    const versions=await getChapterDraftHistory("p","c"); console.info("history marker+append",versions.map(x=>[x.content,x.sentTag]));
    expect(versions).toMatchObject([{content:"新稿",sentTag:false},{content:"旧稿",sentTag:true}]);
  });
  it("a successful restore backup and concurrent history append must preserve both",async()=>{
    const original=await record("c","原目标",1); if(!original.added)throw Error("fixture");
    const [restored,added]=await Promise.all([restoreNovelDraftHistoryVersion({projectId:"p",chapterId:"c",targetId:original.version.id,currentTitle:"章",currentContent:"恢复前唯一稿",currentSavedAt:2,now:2}),record("c","其他新稿",3)]);
    expect(restored.ok).toBe(true);expect(restored.backup?.content).toBe("恢复前唯一稿");expect(added.added).toBe(true);
    const versions=await getChapterDraftHistory("p","c");console.info("history backup+append",versions.map(x=>x.content));
    expect(versions.map(x=>x.content)).toEqual(["其他新稿","恢复前唯一稿","原目标"]);
  });
  it("no local record API may acknowledge success and then have its new content rolled back by an unrelated transaction",async()=>{
    const entered=defer(), release=defer();
    const tx=getDatabase().withTransactionAsync(async()=>{await getDatabase().runAsync("INSERT INTO kv(key,value) VALUES(?,?)",["other.business","tentative"]);entered.release();await release.done;throw Error("simulated rollback");}).catch(e=>e);
    await entered.done;
    const operations=[saveNovelAnnotation("p","c",0,annotation("甲")),saveNovelBookmark("p","c",0.5,1),record("c","草稿历史",1)];
    const observed=operations.map(p=>p.then(()=>"success",()=>"rejected"));
    try {await Promise.race([Promise.all(observed),new Promise<void>(r=>setTimeout(r,50))]);}finally{release.release();await tx;}
    const states=await Promise.all(observed);
    const present=[!!(await getNovelAnnotations()).p?.c?.[0],!!(await getNovelBookmarks()).p?.c,(await getChapterDraftHistory("p","c")).length>0];
    console.info("unrelated rollback results",states,"actually present",present);
    expect(states).toEqual(["rejected","rejected","rejected"]);
    expect(present).toEqual(states.map(x=>x==="success"));
    await saveNovelAnnotation("p","c",0,annotation("甲"));
    await saveNovelBookmark("p","c",0.5,1);
    await record("c","草稿历史",1);
    expect((await getNovelAnnotations()).p.c[0].note).toBe("甲");
    expect((await getNovelBookmarks()).p.c.percent).toBe(0.5);
    expect((await getChapterDraftHistory("p","c"))[0].content).toBe("草稿历史");
  });
});

describe("actual history restore safety",()=>{
  it("restoring the oldest retained version at max 10 must preserve both the selected target and the recovery backup",async()=>{
    const source=await openVerifiedHistorySource("p","c");
    await saveNovelDraftHistorySettings({autoIntervalMin:3,maxVersions:10});
    let targetId="";
    for(let i=1;i<=10;i++){const r=await record("c","正文"+i,i,source);if(!r.added)throw Error("fixture");if(i===1)targetId=r.version.id;}
    const r=await restoreNovelDraftHistoryVersion({projectId:"p",chapterId:"c",targetId,currentTitle:"章",currentContent:"恢复前唯一稿",currentSavedAt:11,now:11,source});
    expect(r.ok).toBe(true);expect(r.target?.id).toBe(targetId);expect(r.backup?.content).toBe("恢复前唯一稿");
    const versions=await getChapterDraftHistory("p","c");console.info("restore capped target exists?",versions.some(v=>v.id===targetId),"backup exists?",versions.some(v=>v.content==="恢复前唯一稿"),"len",versions.length);
    expect(versions.length).toBe(10);expect(versions.map(v=>v.id)).toContain(targetId);expect(versions.map(v=>v.content)).toContain("恢复前唯一稿");
  });
  it("when a unique current manuscript cannot be backed up, restore cannot report success",async()=>{
    const old=await record("c","旧正文",1); if(!old.added)throw Error("fixture");
    const r=await restoreNovelDraftHistoryVersion({projectId:"p",chapterId:"c",targetId:old.version.id,currentTitle:"章",currentContent:"字".repeat(200001),currentSavedAt:2,now:2});
    console.info("invalid backup restore ok?",r.ok,"backup?",r.backup?.id??null);
    expect(r.ok).toBe(false);expect(r.backup).toBeNull();expect((await getChapterDraftHistory("p","c")).map(v=>v.id)).toEqual([old.version.id]);
  });
});

// Inject an actual competing connection at the writer's CAS statement. The
// writer still executes real SQLite SQL; the first CAS must lose, not overwrite.
function externalBeforeNextCas(key:string, change:(raw:Record<string, any>)=>void) {
  const main=getDatabase(); const open=SQLite.openDatabaseAsync;
  return vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async (...args)=>{
    const writer=await open(...args); expect(writer).not.toBe(main);
    const run=writer.runAsync.bind(writer);
    vi.spyOn(writer,"runAsync").mockImplementationOnce(async (sql,...params)=>{
      const raw=JSON.parse((await getSetting(key))??"{}"); change(raw);
      await setSetting(key,JSON.stringify(raw));
      return run(sql,...params);
    });
    return writer;
  });
}
function rawVersion(id:string,content:string,savedAt:number,extra:Record<string,unknown>={}) {
  return {id,projectId:"p",chapterId:"c",title:"章",content,savedAt,trigger:"manual",wordCount:content.length,deltaWords:null,sentTag:false,...extra};
}

describe("local record CAS boundaries and legacy raw data",()=>{
  it("rejects a cancelled source before or during the queued local storage read",async()=>{
    await saveNovelAnnotation("p","c",0,annotation("原始"));
    const captured=(await getNovelAnnotations(undefined,true)).p.c[0].localRecordVersion!;
    const before=await getSetting(NOVEL_ANNOTATIONS_KEY);
    const cancelled=new AbortController();
    cancelled.abort();
    await expect(deleteNovelAnnotation("p","c",0,captured,cancelled.signal)).rejects.toThrow("来源已变化");
    const delayed=connectionSignal();
    const open=SQLite.openDatabaseAsync;
    let clear:Promise<unknown>|undefined;
    const spy=vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async (...args)=>{
      const writer=await open(...args);
      const read=writer.getFirstAsync.bind(writer);
      vi.spyOn(writer,"getFirstAsync").mockImplementation(async (sql,...params)=>{
        const row=await read(sql,...params);
        if(sql.includes("SELECT value FROM kv WHERE key=?")&&Array.isArray(params[0])&&params[0][0]===NOVEL_ANNOTATIONS_KEY&&!clear){
          // Real connection queue invalidation occurs immediately even though
          // its write must wait for this in-flight annotation transaction.
          clear=clearConnection();
          expect(delayed.aborted).toBe(true);
        }
        return row;
      });
      return writer;
    });
    try {
      await expect(saveNovelAnnotation("p","c",0,annotation("旧来源写入"),captured,delayed)).rejects.toThrow("来源已变化");
      expect(clear).toBeDefined();
    } finally { spy.mockRestore(); await clear; }
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(before);
  });
  it("rejects stale captured local versions before the writer reads, preserving new note and neighboring data",async()=>{
    await saveNovelAnnotation("p","c",0,annotation("原始"));
    await saveNovelAnnotation("p","c",1,annotation("相邻"));
    const captured=(await getNovelAnnotations(undefined,true)).p.c[0].localRecordVersion!;
    expect(captured).toMatch(/^[0-9a-f]{64}$/);
    expect((await getNovelAnnotations()).p.c[0]).toEqual(annotation("原始"));
    await saveNovelAnnotation("p","c",0,annotation("后续更新"),captured);
    const before=await getSetting(NOVEL_ANNOTATIONS_KEY);
    await expect(saveNovelAnnotation("p","c",0,annotation("旧面板覆盖"),captured)).rejects.toThrow("已被其他操作更新");
    await expect(deleteNovelAnnotation("p","c",0,captured)).rejects.toThrow("已被其他操作更新");
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(before);
    const next=(await getNovelAnnotations(undefined,true)).p.c[0];
    expect(next.note).toBe("后续更新"); expect(next.localRecordVersion).not.toBe(captured);
    await deleteNovelAnnotation("p","c",0,next.localRecordVersion!);
    expect((await getNovelAnnotations()).p.c).toEqual({"1":annotation("相邻")});
  });
  it("fingerprints unknown raw leaf data; stale deletion and update never destroy unknown-only changes",async()=>{
    const original={p:{c:{0:{...annotation("不变"),future:{revision:1}},1:{...annotation("邻项"),extra:3}}}};
    await setSetting(NOVEL_ANNOTATIONS_KEY,JSON.stringify(original));
    const captured=(await getNovelAnnotations(undefined,true)).p.c[0].localRecordVersion!;
    const externallyChanged={p:{c:{...original.p.c,0:{...original.p.c[0],future:{revision:2}}}}};
    await setSetting(NOVEL_ANNOTATIONS_KEY,JSON.stringify(externallyChanged));
    const before=await getSetting(NOVEL_ANNOTATIONS_KEY);
    await expect(deleteNovelAnnotation("p","c",0,captured)).rejects.toThrow("已被其他操作更新");
    await expect(saveNovelAnnotation("p","c",0,annotation("旧编辑"),captured)).rejects.toThrow("已被其他操作更新");
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(before);
    const fresh=(await getNovelAnnotations(undefined,true)).p.c[0].localRecordVersion!;
    await saveNovelAnnotation("p","c",0,annotation("明确新编辑"),fresh);
    expect(JSON.parse((await getSetting(NOVEL_ANNOTATIONS_KEY))!)).toEqual({p:{c:{0:{...annotation("明确新编辑"),future:{revision:2}},1:original.p.c[1]}}});
  });
  it("distinguishes confirmed absence, fresh no-op and omitted legacy compatibility",async()=>{
    const absent=await getSetting(NOVEL_ANNOTATIONS_KEY);
    await deleteNovelAnnotation("p","c",0,null);
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(absent);
    await saveNovelAnnotation("p","c",0,annotation("新建"),null);
    const before=await getSetting(NOVEL_ANNOTATIONS_KEY);
    await expect(saveNovelAnnotation("p","c",0,annotation("第二次旧新增"),null)).rejects.toThrow("已被其他操作更新");
    await expect(deleteNovelAnnotation("p","c",0,null)).rejects.toThrow("已被其他操作更新");
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(before);
    await saveNovelAnnotation("p","c",0,annotation("兼容旧低层API"));
    const fresh=(await getNovelAnnotations(undefined,true)).p.c[0].localRecordVersion!;
    await saveNovelAnnotation("p","c",0,annotation("兼容旧低层API"),fresh);
    expect((await getNovelAnnotations(undefined,true)).p.c[0].localRecordVersion).toBe(fresh);
    expect(JSON.parse((await getSetting(NOVEL_ANNOTATIONS_KEY))!).p.c[0]).toEqual(annotation("兼容旧低层API"));
  });
  it("annotation exact paragraph update/delete preserves unknown fields and unrelated corrupt raw entries",async()=>{
    const raw={p:{c:{0:{...annotation("旧想法"),future:{keep:true}},1:{...annotation("旁边"),v2:7},2:["未知损坏"]},otherChapter:{unknown:{x:1}}},otherBook:["旧结构"]};
    await setSetting(NOVEL_ANNOTATIONS_KEY,JSON.stringify(raw));
    await saveNovelAnnotation("p","c",0,annotation("新想法"));
    let current=JSON.parse((await getSetting(NOVEL_ANNOTATIONS_KEY))!);
    expect(current.p.c[0]).toEqual({...annotation("新想法"),future:{keep:true}});
    expect(current.p.c[1]).toEqual(raw.p.c[1]);expect(current.p.c[2]).toEqual(raw.p.c[2]);expect(current.otherBook).toEqual(raw.otherBook);
    await expect(saveNovelAnnotation("p","c",2,annotation("不覆盖损坏条目"))).rejects.toThrow("已保留原始数据");
    expect(JSON.parse((await getSetting(NOVEL_ANNOTATIONS_KEY))!)).toEqual(current);
    await deleteNovelAnnotation("p","c",0); current=JSON.parse((await getSetting(NOVEL_ANNOTATIONS_KEY))!);
    expect(current.p.c[0]).toBeUndefined();expect(current.p.c[1]).toEqual(raw.p.c[1]);expect(current.p.c[2]).toEqual(raw.p.c[2]);
    expect(current.p.otherChapter).toEqual(raw.p.otherChapter);
  });
  it("bookmark exact chapter update retains unknown fields; mismatched embedded identity cannot be overwritten",async()=>{
    const raw={p:{c1:{bookId:"p",chapterId:"c1",savedAt:1,percent:0.2,futureMeta:7},c2:{bookId:"other",chapterId:"c2",savedAt:2,percent:0.3}},old:[3]};
    await setSetting(NOVEL_BOOKMARKS_KEY,JSON.stringify(raw));
    await saveNovelBookmark("p","c1",0.6,5);
    const current=JSON.parse((await getSetting(NOVEL_BOOKMARKS_KEY))!);
    expect(current.p.c1).toEqual({bookId:"p",chapterId:"c1",savedAt:5,percent:0.6,futureMeta:7});
    expect(current.p.c2).toEqual(raw.p.c2); expect(current.old).toEqual(raw.old);
    await expect(saveNovelBookmark("p","c2",0.9,6)).rejects.toThrow("已保留原始数据");
    expect(JSON.parse((await getSetting(NOVEL_BOOKMARKS_KEY))!)).toEqual(current);
  });
  it("annotation/bookmark CAS merges external unrelated slots but rejects an external same-slot update",async()=>{
    await saveNovelAnnotation("p","c",0,annotation("原"));
    const a=externalBeforeNextCas(NOVEL_ANNOTATIONS_KEY,raw=>{raw.p.c[1]={...annotation("外部段落"),future:9};});
    try {await saveNovelAnnotation("p","c",0,annotation("本机新段"));} finally {a.mockRestore();}
    expect((await getNovelAnnotations()).p.c).toMatchObject({0:{note:"本机新段"},1:{note:"外部段落"}});
    const aConflict=externalBeforeNextCas(NOVEL_ANNOTATIONS_KEY,raw=>{raw.p.c[0]={...annotation("外部同段"),newer:true};});
    try {await expect(deleteNovelAnnotation("p","c",0)).rejects.toThrow("已被其他操作更新");} finally {aConflict.mockRestore();}
    expect((await getNovelAnnotations()).p.c[0].note).toBe("外部同段");
    await saveNovelBookmark("p","c1",0.2,1);
    const b=externalBeforeNextCas(NOVEL_BOOKMARKS_KEY,raw=>{raw.p.c2={bookId:"p",chapterId:"c2",savedAt:2,percent:0.5,unknown:true};});
    try {await saveNovelBookmark("p","c1",0.4,3);} finally {b.mockRestore();}
    expect((await getNovelBookmarks()).p).toMatchObject({c1:{percent:0.4},c2:{percent:0.5}});
    const bConflict=externalBeforeNextCas(NOVEL_BOOKMARKS_KEY,raw=>{raw.p.c1={...raw.p.c1,percent:0.9};});
    try {await expect(saveNovelBookmark("p","c1",0.1,4)).rejects.toThrow("已被其他操作更新");} finally {bConflict.mockRestore();}
    expect((await getNovelBookmarks()).p.c1.percent).toBe(0.9);
  });
  it("same-chapter external history append is recomputed with real CAS; raw old immutable fields remain unchanged",async()=>{
    const legacy=rawVersion("old","旧稿\r\n第二行",1,{future:{untouched:true},projectId:undefined,chapterId:undefined});
    const other={oldChapter:[{unknown:"暂不识别"}]};
    await setSetting(NOVEL_DRAFT_HISTORY_KEY,JSON.stringify({p:{c:[legacy],...other},futureBook:["unknown"]}));
    const conflict=externalBeforeNextCas(NOVEL_DRAFT_HISTORY_KEY,raw=>{raw.p.c.unshift(rawVersion("ext","外部版本",3,{futureExt:9}));});
    try {expect((await record("c","本机版本",2)).added).toBe(true);} finally {conflict.mockRestore();}
    expect((await getChapterDraftHistory("p","c")).map(v=>v.content)).toEqual(["外部版本","本机版本","旧稿\n第二行"]);
    const raw=JSON.parse((await getSetting(NOVEL_DRAFT_HISTORY_KEY))!);
    expect(raw.p.c.find((v:any)=>v.id==="old")).toMatchObject({content:"旧稿\r\n第二行",future:{untouched:true}});
    expect(raw.p.c.find((v:any)=>v.id==="old")).not.toHaveProperty("projectId");
    expect(raw.p.c.find((v:any)=>v.id==="ext").futureExt).toBe(9);
    expect(raw.p.oldChapter).toEqual(other.oldChapter);expect(raw.futureBook).toEqual(["unknown"]);
    await expect(record("oldChapter","新内容",4)).rejects.toThrow("已保留原始数据");
    expect(JSON.parse((await getSetting(NOVEL_DRAFT_HISTORY_KEY))!)).toEqual(raw);
  });
  it("same millisecond versions have independent IDs; exact marker refuses ambiguous, missing, pruned, or mismatched content",async()=>{
    const source=await openVerifiedHistorySource("p","c");
    const a=await record("c","甲稿",7,source),b=await record("c","乙稿",7,source);
    if(!a.added||!b.added)throw Error("fixture");expect(a.version.id).not.toBe(b.version.id);
    await expect(markNovelDraftHistorySent("p","c",7)).rejects.toThrow("多个历史版本");
    await expect(markNovelDraftHistorySent("p","c",undefined,a.version.id,{title:"章",content:"不是甲稿"})).rejects.toThrow("内容已变化");
    expect(await markNovelDraftHistorySent("p","c",7,"missing")).toBeNull();
    expect(await markNovelDraftHistorySent("p","c",999)).toBeNull();
    expect((await getChapterDraftHistory("p","c")).every(v=>!v.sentTag)).toBe(true);
    expect((await markNovelDraftHistorySent("p","c",undefined,a.version.id,{title:"章",content:"甲稿"}))?.id).toBe(a.version.id);
    const first=(await getChapterDraftHistory("p","c"));
    expect(first.find(v=>v.id===a.version.id)?.sentTag).toBe(true);expect(first.find(v=>v.id===b.version.id)?.sentTag).toBe(false);
    await saveNovelDraftHistorySettings({autoIntervalMin:3,maxVersions:10});
    for(let i=8;i<20;i++) await record("c","新版"+i,i,source);
    expect((await getChapterDraftHistory("p","c")).some(v=>v.id===b.version.id)).toBe(false);
    expect(await markNovelDraftHistorySent("p","c",undefined,b.version.id,{title:"章",content:"乙稿"})).toBeNull();
    expect((await getChapterDraftHistory("p","c")).every(v=>!v.sentTag)).toBe(true);
  });
  it("a CAS loss does not mark a same-ID externally altered version or restore a removed target",async()=>{
    const a=await record("c","旧稿",1);if(!a.added)throw Error("fixture");
    const changed=externalBeforeNextCas(NOVEL_DRAFT_HISTORY_KEY,raw=>{raw.p.c[0].content="外部替换正文";});
    try {await expect(markNovelDraftHistorySent("p","c",undefined,a.version.id,{title:"章",content:"旧稿"})).rejects.toThrow("内容已变化");}
    finally {changed.mockRestore();}
    expect((await getChapterDraftHistory("p","c"))[0]).toMatchObject({content:"外部替换正文",sentTag:false});
    const removed=externalBeforeNextCas(NOVEL_DRAFT_HISTORY_KEY,raw=>{raw.p.c=[rawVersion("other","其他保留稿",2)];});
    try {
      const restored=await restoreNovelDraftHistoryVersion({projectId:"p",chapterId:"c",targetId:a.version.id,currentTitle:"章",currentContent:"唯一当前稿",currentSavedAt:3,now:3});
      expect(restored.ok).toBe(false);expect(restored.backup).toBeNull();
    } finally {removed.mockRestore();}
    expect((await getChapterDraftHistory("p","c")).map(v=>v.id)).toEqual(["other"]);
  });
  it("all malformed whole-map roots and settings remain raw, and new writes never claim v1 records as another pairing's network data",async()=>{
    for(const key of [NOVEL_ANNOTATIONS_KEY,NOVEL_BOOKMARKS_KEY,NOVEL_DRAFT_HISTORY_KEY]) await setSetting(key,"{broken");
    await expect(saveNovelAnnotation("p","c",0,annotation("新段"))).rejects.toThrow("已保留原始数据");
    await expect(saveNovelBookmark("p","c",0.3,1)).rejects.toThrow("已保留原始数据");
    await expect(record("c","新历史",1)).rejects.toThrow("已保留原始数据");
    for(const key of [NOVEL_ANNOTATIONS_KEY,NOVEL_BOOKMARKS_KEY,NOVEL_DRAFT_HISTORY_KEY]) expect(await getSetting(key)).toBe("{broken");
    const settings={autoIntervalMin:3,maxVersions:20,unknown:{preserve:true}};
    await setSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY,JSON.stringify(settings));
    await saveNovelDraftHistorySettings({autoIntervalMin:5,maxVersions:10});
    expect(JSON.parse((await getSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY))!)).toEqual({autoIntervalMin:5,maxVersions:10,unknown:settings.unknown});
    const meta={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"B",deviceId:"dev-b",platform:"android",instanceId:"instance-b",fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
    await saveConnection({token:"a".repeat(64),meta});
    for(const key of [NOVEL_ANNOTATIONS_KEY,NOVEL_BOOKMARKS_KEY,NOVEL_DRAFT_HISTORY_KEY]) expect(await getSetting(key)).toBe("{broken");
    expect((await getDatabase().getFirstAsync<{n:number}>("SELECT COUNT(*) AS n FROM outbox"))?.n).toBe(0);
  });
});

describe("local bookmark user-intent CAS with actual SQLite",()=>{
  it("old add from observed absence cannot overwrite a subsequently created bookmark",async()=>{
    expect(await getNovelBookmarks(undefined,true)).toEqual({});
    const signal=connectionSignal();
    await saveNovelBookmark("p","c",0.8,8);
    const raw=await getSetting(NOVEL_BOOKMARKS_KEY);
    await expect(saveNovelBookmark("p","c",0.2,9,null,signal)).rejects.toThrow("已被其他操作更新");
    expect(await getSetting(NOVEL_BOOKMARKS_KEY)).toBe(raw);
    expect((await getNovelBookmarks()).p.c.percent).toBe(0.8);
  });

  it("old confirmation token rejects a changed same-slot record, including hidden raw-only edits",async()=>{
    const original={bookId:"p",chapterId:"c",percent:0.2,savedAt:7,future:"before",localRecordVersion:"f".repeat(64)};
    await setSetting(NOVEL_BOOKMARKS_KEY,JSON.stringify({p:{c:original}}));
    const token=(await getNovelBookmarks(undefined,true)).p.c.localRecordVersion!;
    expect(token).toMatch(/^[0-9a-f]{64}$/);expect(token).not.toBe(original.localRecordVersion);
    expect((await getNovelBookmarks()).p.c.localRecordVersion).toBeUndefined();
    await setSetting(NOVEL_BOOKMARKS_KEY,JSON.stringify({p:{c:{...original,future:"after"}}}));
    const raw=await getSetting(NOVEL_BOOKMARKS_KEY);
    await expect(deleteNovelBookmark("p","c",token,connectionSignal())).rejects.toThrow("已被其他操作更新");
    await expect(saveNovelBookmark("p","c",0.7,8,token,connectionSignal())).rejects.toThrow("已被其他操作更新");
    expect(await getSetting(NOVEL_BOOKMARKS_KEY)).toBe(raw);
    const fresh=(await getNovelBookmarks(undefined,true)).p.c.localRecordVersion!;
    const updated=await saveNovelBookmark("p","c",0.7,8,fresh,connectionSignal());
    expect(updated.p.c.localRecordVersion).not.toBe(fresh);
    const persisted=JSON.parse((await getSetting(NOVEL_BOOKMARKS_KEY))!);
    expect(persisted.p.c).toMatchObject({future:"after",localRecordVersion:original.localRecordVersion,percent:0.7});
    expect(await deleteNovelBookmark("p","c",updated.p.c.localRecordVersion!,connectionSignal())).toEqual({});
  });

  it("source switch cancels a queued old local bookmark delete before raw CAS",async()=>{
    const signal=connectionSignal();
    const saved=await saveNovelBookmark("p","c",0.6,11,null,signal);
    const token=saved.p.c.localRecordVersion!;
    const raw=await getSetting(NOVEL_BOOKMARKS_KEY);
    const gate=defer();
    const queueBlock=withLocalConnectionQueue(()=>gate.done);
    const deletion=deleteNovelBookmark("p","c",token,signal);
    const rejected=expect(deletion).rejects.toThrow("书签来源已变化");
    const clear=clearConnection(); // test secure store/database fixture; invalidates old epoch immediately
    expect(signal.aborted).toBe(true);
    gate.release();
    await queueBlock;await rejected;await clear;
    expect(await getSetting(NOVEL_BOOKMARKS_KEY)).toBe(raw);
  });

  it("strict intent read does not turn malformed persisted data into apparent absence",async()=>{
    await setSetting(NOVEL_BOOKMARKS_KEY,"{broken");
    await expect(getNovelBookmarks(undefined,true)).rejects.toThrow();
    expect(await getNovelBookmarks()).toEqual({});
    await expect(saveNovelBookmark("p","c",0.4,7,null,connectionSignal())).rejects.toThrow("已保留原始数据");
    expect(await getSetting(NOVEL_BOOKMARKS_KEY)).toBe("{broken");
  });
});
// Exact edit/read paths never treat damaged roots as an absent annotation slot.
it.each(["", "{broken", "null", "[]", "42"])("strict legacy annotation read rejects malformed raw root %j without changing bytes",async raw=>{
  await setSetting(NOVEL_ANNOTATIONS_KEY,raw);
  await expect(getNovelAnnotations(undefined,true)).rejects.toThrow("已保留原始数据");
  expect(await getNovelAnnotations()).toEqual({}); // old diagnostic read remains compatible
  await expect(saveNovelAnnotation("p","c",0,annotation("不允许从假空创建"),null,connectionSignal())).rejects.toThrow("已保留原始数据");
  expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(raw);
  await setSetting(NOVEL_ANNOTATIONS_KEY,"{}");
  expect(await getNovelAnnotations(undefined,true)).toEqual({});
});

it("explicit old local annotation intent requires its observed record version and the current source",async()=>{
  await saveNovelAnnotation("p","c",0,annotation("原始"));
  const before=await getSetting(NOVEL_ANNOTATIONS_KEY);
  await expect(deleteNovelAnnotation("p","c",0,undefined,connectionSignal())).rejects.toThrow("版本无法核对");
  await expect(saveNovelAnnotation("p","c",0,annotation("无关信号"),null,new AbortController().signal)).rejects.toThrow("来源已变化");
  expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(before);
});

it.each(["save","delete"] as const)("legacy annotation %s CAS rolls back after actual SQL if source changes before COMMIT",async action=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  await saveNovelAnnotation("p","c",0,annotation("原始"));
  await saveNovelAnnotation("p","c",1,annotation("另一个段落"));
  const observed=(await getNovelAnnotations(undefined,true)).p.c[0].localRecordVersion!;
  const before=await getSetting(NOVEL_ANNOTATIONS_KEY);
  const entered=defer(),hold=defer();
  type Writer={runAsync(sql:string,params?:unknown[]):Promise<{changes:number}>};
  const proto=Object.getPrototypeOf(getDatabase()) as Writer,run=proto.runAsync;
  let armed=true,writes=0;
  const spy=vi.spyOn(proto,"runAsync").mockImplementation(async function(this:Writer,sql,params){
    const result=await run.call(this,sql,params);
    if(armed&&sql.startsWith("UPDATE kv SET value=? WHERE key=? AND value=?")&&params?.[1]===NOVEL_ANNOTATIONS_KEY){
      armed=false;writes=result.changes;entered.release();await hold.done;
    }
    return result;
  });
  const pending=(action==="save"?saveNovelAnnotation("p","c",0,annotation("旧窗口新文本"),observed,permit.signal):
    deleteNovelAnnotation("p","c",0,observed,permit.signal)).then(value=>({value}),error=>({error}));
  try{
    await entered.done;
    const {pairingId:_pairingId,lastSeenAt:_lastSeenAt,...meta}=permit.connection;
    const switching=saveConnection({token:"a".repeat(64),meta});
    try{expect(writes).toBe(1);expect(permit.signal.aborted).toBe(true)}
    finally{hold.release();await switching;}
    expect(await pending).toMatchObject({error:expect.any(Error)});
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(before);
    expect((await getNovelAnnotations(undefined,true)).p.c[0].localRecordVersion).toBe(observed);
    const signal=connectionSignal();
    if(action==="save"){
      const saved=await saveNovelAnnotation("p","c",0,annotation("明确重新编辑"),observed,signal);
      expect(saved.p.c[0]).toMatchObject({note:"明确重新编辑",localRecordVersion:expect.stringMatching(/^[0-9a-f]{64}$/)});
    }else{
      const saved=await deleteNovelAnnotation("p","c",0,observed,signal);
      expect(saved.p.c[0]).toBeUndefined();
    }
    expect((await getNovelAnnotations()).p.c[1].note).toBe("另一个段落");
    expect(await getDatabase().getAllAsync("SELECT * FROM outbox")).toEqual([]);
  }finally{hold.release();await pending;spy.mockRestore()}
});

it.each(["add","delete"] as const)("bookmarks %s explicit old scope cannot commit after actual SQL and pairing change",async mode=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  await saveNovelBookmark("p","keep",0.8,8);
  if(mode==="delete")await saveNovelBookmark("p","c",0.4,4);
  const observed=(await getNovelBookmarks(undefined,true)).p.c?.localRecordVersion??null;
  const before=await getSetting(NOVEL_BOOKMARKS_KEY);
  const entered=defer(),hold=defer();
  type Writer={runAsync(sql:string,params?:unknown[]):Promise<{changes:number}>};
  const proto=Object.getPrototypeOf(getDatabase()) as Writer,run=proto.runAsync;
  let armed=true,writes=0;
  const spy=vi.spyOn(proto,"runAsync").mockImplementation(async function(this:Writer,sql,params){
    const result=await run.call(this,sql,params);
    if(armed&&sql.startsWith("UPDATE kv SET value=? WHERE key=? AND value=?")&&params?.[1]===NOVEL_BOOKMARKS_KEY){
      armed=false;writes=result.changes;entered.release();await hold.done;
    }
    return result;
  });
  const pending=(mode==="add"?saveNovelBookmark("p","c",0.2,9,observed,permit.signal):deleteNovelBookmark("p","c",observed,permit.signal)).then(value=>({value}),error=>({error}));
  try{
    await entered.done;
    const {pairingId:_pairingId,lastSeenAt:_lastSeenAt,...sameMeta}=permit.connection;
    const meta=mode==="add"?sameMeta:{...sameMeta,instanceId:"other",deviceId:"device-b",tlsFingerprint:"d".repeat(64)};
    const switching=saveConnection({token:"a".repeat(64),meta});
    try{expect(writes).toBe(1);expect(permit.signal.aborted).toBe(true)}
    finally{hold.release();await switching;}
    expect(await pending).toMatchObject({error:expect.any(Error)});
    expect(await getSetting(NOVEL_BOOKMARKS_KEY)).toBe(before);
    expect((await getNovelBookmarks()).p.keep.percent).toBe(0.8);
    expect(await getDatabase().getAllAsync("SELECT * FROM outbox")).toEqual([]);
    // An acknowledged re-read under the same destination can legitimately add
    // a new bookmark; different-destination historical data is not rebound.
    if(mode==="add"){
      const result=await saveNovelBookmark("p","c",0.2,9,null,connectionSignal());
      expect(result.p.c).toMatchObject({percent:0.2,localRecordVersion:expect.stringMatching(/^[0-9a-f]{64}$/)});
    }
  }finally{hold.release();await pending;spy.mockRestore()}
});

it("bookmark mutations with a real source but no observed slot version are not legacy compatibility writes",async()=>{
  await saveNovelBookmark("p","c",0.4,4);
  const before=await getSetting(NOVEL_BOOKMARKS_KEY);
  await expect(deleteNovelBookmark("p","c",undefined,connectionSignal())).rejects.toThrow("版本无法核对");
  await expect(saveNovelBookmark("p","c",0.9,9,undefined,connectionSignal())).rejects.toThrow("版本无法核对");
  expect(await getSetting(NOVEL_BOOKMARKS_KEY)).toBe(before);
});

it("strict explicitly selected legacy project cannot mistake damaged own leaves for absence or be blocked by damaged other books",async()=>{
  const scope=(id:string)=>({projectIds:new Set([id])});
  const raw=JSON.stringify({p:{c:{0:annotation("readable")}},q:["broken book"]});
  await setSetting(NOVEL_ANNOTATIONS_KEY,raw);
  expect(await getNovelAnnotations(scope("p"),true)).toMatchObject({p:{c:{0:{note:"readable",localRecordVersion:expect.stringMatching(/^[0-9a-f]{64}$/)}}}});
  expect(await getNovelAnnotations(scope("missing"),true)).toEqual({});
  await expect(getNovelAnnotations(scope("q"),true)).rejects.toThrow("所选作品");
  expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(raw);
  for(const bad of [{c:{0:{excerpt:"",note:"broken"}}},{c:[1]},{c:{wrongKey:annotation("broken identity")}}]){
    const broken=JSON.stringify({p:bad,q:{cq:{0:annotation("other good")}}});
    await setSetting(NOVEL_ANNOTATIONS_KEY,broken);
    await expect(getNovelAnnotations(scope("p"),true)).rejects.toThrow("所选作品");
    expect(await getNovelAnnotations(scope("q"),true)).toMatchObject({q:{cq:{0:{note:"other good"}}}});
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(broken);
  }
});
