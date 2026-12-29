// R19 proposed local-only recovery feature admission, isolated real SQLite.
// New APIs are feature tests, not a claim of red on an absent implementation.
// The first test independently proves the actual pre-existing access gap.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import * as novels from "../novels";
import { recordNovelDraftHistoryVersion, NOVEL_DRAFT_HISTORY_KEY } from "../novelDraftHistory";
import { applyPullChanges, queueNovelDraftSync } from "../sync";
import { clearConnection, connectionSignal, loadConnection, saveConnection } from "../syncConnection";

const p="recovery-book", old="old-chapter", merged="merged-chapter", now=1766000000000;
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",
  deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",
  tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};

type RecoveryEntry = novels.LocalNovelDraftRecoveryEntry;
type RecoveryCatalog = novels.LocalNovelDraftRecoveryCatalog;
const recovery = novels;
function select(catalog:RecoveryCatalog,entry:RecoveryEntry){
  // This signal is an in-process user-selection lease, NOT a draft origin.
  return {projectId:entry.projectId,chapterId:entry.chapterId,versionToken:entry.versionToken,sourceSignal:catalog.sourceSignal};
}

async function pair(meta:typeof A){
  await saveConnection({token:"a".repeat(64),meta});
  await applyPullChanges([
    {entity:"novel_project",id:p,rev:1,deleted:false,updated_at:now,
      fields:{name:meta.serverName+" book",status:"active",createdAt:now,updatedAt:now}},
    ...[old,merged].map((id,index)=>({entity:"novel_chapter" as const,id,rev:2+index,deleted:false,updated_at:now,
      fields:{projectId:p,volumeId:null,title:meta.serverName+" "+id,content:meta.serverName+" original "+id,
        wordCount:20,sortOrder:index,createdAt:now,updatedAt:now}})),
  ]);
}
async function seed(){
  await pair(A);
  // Produce a real pending queue and KV snapshot before the latest private edit.
  const earlier={projectId:p,chapterId:old,title:"old transmitted",content:"OLDER transmitted snapshot",
    draftSavedAt:now+2,baseUpdatedAt:now,sentAt:now+3,baseContent:"A original "+old};
  await novels.saveNovelEditDraft(p,old,{title:earlier.title,content:earlier.content,
    savedAt:earlier.draftSavedAt,baseUpdatedAt:now,baseContent:earlier.baseContent});
  await queueNovelDraftSync(earlier,{connection:(await loadConnection())!,signal:connectionSignal(),
    mode:"auto",freshSource:true,previousSentAt:null,previousRecord:null});
  const history=await recordNovelDraftHistoryVersion({projectId:p,chapterId:old,title:"historic",
    content:"OLDER historic",trigger:"manual",now,savedAt:now+1});
  expect(history.added).toBe(true);
  await novels.saveNovelEditDraft(p,old,{title:"old private",content:"A latest local private",
    savedAt:now+10,baseUpdatedAt:now,baseContent:"A original "+old});
}
async function rawState(){
  return {
    draft:await getSetting(novels.NOVEL_EDIT_DRAFTS_KEY),
    history:await getSetting(NOVEL_DRAFT_HISTORY_KEY),
    sent:await getSetting(novels.NOVEL_DRAFT_OUTBOX_KEY),
    queue:await getDatabase().getAllAsync("SELECT * FROM outbox ORDER BY rowid"),
    conflicts:await getDatabase().getAllAsync("SELECT * FROM sync_conflicts ORDER BY rowid"),
    notes:await getDatabase().getAllAsync("SELECT * FROM notes ORDER BY rowid"),
  };
}
function pick(entries:RecoveryEntry[],chapterId=old){
  const entry=entries.find(item=>item.projectId===p && item.chapterId===chapterId);
  expect(entry).toBeDefined();
  return entry!;
}

/** Pause only after real independent snapshot connection close; no SQL mocked.
 * Local writes can proceed while the recovery result is held. */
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

describe("R19 本机稿件只读取回，不依赖服务端章节仍存在",()=>{
  it("基线证据：真实墓碑让正常目录/正文路径拒旧ID，但最新私稿、历史、待发快照仍然存在",async()=>{
    await seed();
    expect((await applyPullChanges([
      {entity:"novel_chapter",id:old,rev:10,deleted:true,updated_at:now+20,fields:{}},
    ])).deleted).toBe(1);
    expect((await novels.listNovelChapters(p)).map(chapter=>chapter.id)).toEqual([merged]);
    expect(await novels.getNovelChapter(old,{projectId:p,signal:connectionSignal()})).toBeNull();
    expect((await novels.getNovelEditDrafts())[p][old].content).toBe("A latest local private");
    const state=await rawState();
    expect(state.queue).toHaveLength(1);
    expect(state.sent).toContain("OLDER transmitted snapshot");
    expect(state.history).toContain("OLDER historic");
  });

  it("合章旧ID真实墓碑后原草稿仍可精确定位与取回，不能改绑新章或读取旧发送/留痕冒充最新稿",async()=>{
    await seed();
    expect((await applyPullChanges([
      {entity:"novel_chapter",id:old,rev:10,deleted:true,updated_at:now+20,fields:{}},
    ])).deleted).toBe(1);
    expect((await novels.listNovelChapters(p)).map(chapter=>chapter.id)).toEqual([merged]);
    expect(await novels.getNovelChapter(old,{projectId:p,signal:connectionSignal()})).toBeNull();
    expect((await novels.getNovelEditDrafts())[p][old].content).toBe("A latest local private");
    const before=await rawState();
    const listing=await recovery.listLocalNovelDraftRecovery();
    const entry=pick(listing.entries);
    expect(entry).toMatchObject({projectId:p,chapterId:old,provenance:"local-unknown",mirrorVisibility:"not-visible"});
    expect(entry).not.toHaveProperty("content");
    expect(entry).not.toHaveProperty("baseContent");
    expect(JSON.stringify(listing)).not.toContain("A latest local private");
    expect(listing.unreadableCount).toBe(0);
    expect(listing.entries.some(item=>item.chapterId===merged)).toBe(false);
    const detail=await recovery.readLocalNovelDraftRecovery(select(listing,entry));
    expect(detail).toMatchObject({status:"ready",projectId:p,chapterId:old,provenance:"local-unknown"});
    if(detail.status!=="ready") throw Error("private recovery missing");
    expect(JSON.parse(detail.rawJson)).toMatchObject({content:"A latest local private",baseContent:"A original "+old});
    expect(detail.rawJson).not.toContain("OLDER transmitted");
    expect(detail.rawJson).not.toContain("OLDER historic");
    expect(before.queue).toHaveLength(1);
    const plain=await recovery.prepareLocalNovelDraftRecoveryExport(select(listing,entry),"text");
    expect(plain).toMatchObject({status:"ready",projectId:p,chapterId:old,format:"text",text:"A latest local private"});
    const json=await recovery.prepareLocalNovelDraftRecoveryExport(select(listing,entry),"json");
    if(json.status!=="ready") throw Error("export missing");
    expect(JSON.parse(json.text)).toMatchObject({format:"taskdock.local-novel-draft.v1",projectId:p,chapterId:old,
      versionToken:entry.versionToken,provenance:"local-unknown",draft:{content:"A latest local private"}});
    expect(json.text).not.toContain("OLDER historic");
    expect(await rawState()).toEqual(before);
  });

  it("B重配同project/章ID时只表示ID匹配不能声明旧稿为B来源，且不触发发送",async()=>{
    await seed();
    const oldList=await recovery.listLocalNovelDraftRecovery();
    const oldSelection=select(oldList,pick(oldList.entries));
    await pair(B);
    const before=await rawState();
    expect(oldSelection.sourceSignal.aborted).toBe(true);
    await expect(recovery.readLocalNovelDraftRecovery(oldSelection)).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    await expect(recovery.prepareLocalNovelDraftRecoveryExport(oldSelection,"text")).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    const listing=await recovery.listLocalNovelDraftRecovery();
    const entry=pick(listing.entries);
    expect(entry).toMatchObject({provenance:"local-unknown",mirrorVisibility:"visible-id-only"});
    expect(entry).not.toHaveProperty("destination");
    // User explicitly selects local-only recovery again under the fresh context.
    const detail=await recovery.readLocalNovelDraftRecovery(select(listing,entry));
    expect(detail.status).toBe("ready");
    if(detail.status!=="ready") throw Error("private recovery missing");
    expect(JSON.parse(detail.rawJson).content).toBe("A latest local private");
    expect(await rawState()).toEqual(before);
  });

  it("解除配对元信息但残留镜像时可见性未知，私稿只读取回仍可用",async()=>{
    await seed();
    await clearConnection();
    const before=await rawState();
    const listing=await recovery.listLocalNovelDraftRecovery();
    const entry=pick(listing.entries);
    expect(entry.mirrorVisibility).toBe("unknown");
    const detail=await recovery.readLocalNovelDraftRecovery(select(listing,entry));
    expect(detail.status).toBe("ready");
    if(detail.status!=="ready") throw Error("private recovery missing");
    expect(JSON.parse(detail.rawJson).content).toBe("A latest local private");
    expect(await rawState()).toEqual(before);
  });

  it("旧版本token不能读取随后同savedAt更新的稿件，最新精确取回保留未知字段",async()=>{
    await seed();
    const previousList=await recovery.listLocalNovelDraftRecovery();
    const earlier=pick(previousList.entries);
    await novels.saveNovelEditDraft(p,old,{title:"new title",content:"new version",savedAt:now+10,baseUpdatedAt:now});
    const raw=JSON.parse((await getSetting(novels.NOVEL_EDIT_DRAFTS_KEY))!);
    raw[p][old].futureField={keep:true};
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY,JSON.stringify(raw));
    const before=await rawState();
    expect(await recovery.readLocalNovelDraftRecovery(select(previousList,earlier))).toMatchObject({status:"changed"});
    expect(await recovery.prepareLocalNovelDraftRecoveryExport(select(previousList,earlier),"json")).toEqual({status:"changed"});
    const newList=await recovery.listLocalNovelDraftRecovery();
    const current=pick(newList.entries);
    expect(current.versionToken).not.toBe(earlier.versionToken);
    const detail=await recovery.readLocalNovelDraftRecovery(select(newList,current));
    if(detail.status!=="ready") throw Error("private recovery missing");
    expect(JSON.parse(detail.rawJson)).toMatchObject({title:"new title",content:"new version",futureField:{keep:true}});
    expect(await rawState()).toEqual(before);
  });

  it("损坏原KV不可误报没有草稿，必须明确失败且原始数据不动",async()=>{
    await seed();
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY,"{damaged-json");
    const before=await rawState();
    await expect(recovery.listLocalNovelDraftRecovery()).rejects.toMatchObject({kind:"storage"});
    expect(await rawState()).toEqual(before);
  });

  it("无作品或现行章节也可读私稿；旧稿原始换行和空正文均可明确导出，不把异常兄弟项当空",async()=>{
    await clearConnection();
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY, JSON.stringify({
      "missing-project":{
        "missing-chapter":{title:"  old title  ",content:"  private\r\n  tail  ",savedAt:"unknown",future:[1,"x"]},
        "empty-content":{title:"empty",content:"",savedAt:0},
        "corrupt":{title:"not readable"},
      },
      "invalid-book":null,
    }));
    const before=await rawState();
    const catalog=await recovery.listLocalNovelDraftRecovery();
    expect(catalog.entries).toHaveLength(2);
    expect(catalog.unreadableCount).toBe(2);
    const oldRecord=catalog.entries.find(entry=>entry.chapterId==="missing-chapter")!;
    expect(oldRecord).toMatchObject({projectId:"missing-project",title:"  old title  ",savedAt:null,mirrorVisibility:"not-visible"});
    expect(JSON.stringify(catalog)).not.toContain("private");
    expect(await recovery.prepareLocalNovelDraftRecoveryExport(select(catalog,oldRecord),"text")).toMatchObject({
      status:"ready",text:"  private\r\n  tail  ",
    });
    const full=await recovery.prepareLocalNovelDraftRecoveryExport(select(catalog,oldRecord),"json");
    if(full.status!=="ready") throw Error("missing JSON");
    expect(JSON.parse(full.text).draft).toEqual({title:"  old title  ",content:"  private\r\n  tail  ",savedAt:"unknown",future:[1,"x"]});
    const empty=catalog.entries.find(entry=>entry.chapterId==="empty-content")!;
    expect(await recovery.prepareLocalNovelDraftRecoveryExport(select(catalog,empty),"text")).toMatchObject({status:"ready",text:""});
    expect(await rawState()).toEqual(before);
  });

  it("同样正文与时间的不同原始p/c槽不能互换token；不同槽的改动也不会误阻塞选定版本",async()=>{
    await seed();
    const draft=(await novels.getNovelEditDrafts())[p][old];
    await novels.saveNovelEditDraft(p,merged,draft);
    await novels.saveNovelEditDraft("other-project",old,draft);
    const catalog=await recovery.listLocalNovelDraftRecovery();
    const exact=select(catalog,pick(catalog.entries));
    expect(await recovery.readLocalNovelDraftRecovery({...exact,chapterId:merged})).toEqual({status:"changed"});
    expect(await recovery.readLocalNovelDraftRecovery({...exact,projectId:"other-project"})).toEqual({status:"changed"});
    await novels.saveNovelEditDraft(p,merged,{title:"another",content:"other only",savedAt:now+11});
    const before=await rawState();
    expect(await recovery.readLocalNovelDraftRecovery(exact)).toMatchObject({status:"ready",chapterId:old});
    expect(await rawState()).toEqual(before);
  });

  it("不存在、损坏与旧版本严格区分；无草稿的真实空库不产生伪记录",async()=>{
    const empty=await recovery.listLocalNovelDraftRecovery();
    expect(empty.entries).toEqual([]);
    expect(empty.unreadableCount).toBe(0);
    await seed();
    const catalog=await recovery.listLocalNovelDraftRecovery();
    const exact=select(catalog,pick(catalog.entries));
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY,JSON.stringify({[p]:{[old]:{title:"broken"}}}));
    const malformed=await rawState();
    expect(await recovery.readLocalNovelDraftRecovery(exact)).toEqual({status:"unreadable"});
    expect(await rawState()).toEqual(malformed);
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY,"{}");
    const before=await rawState();
    expect(await recovery.readLocalNovelDraftRecovery(exact)).toEqual({status:"missing"});
    expect(await rawState()).toEqual(before);
  });

  it("真实独立读取完成后并发保存同槽，旧选择不得输出正文或导出内容",async()=>{
    await seed();
    const catalog=await recovery.listLocalNovelDraftRecovery();
    const exact=select(catalog,pick(catalog.entries));
    const gate=holdNextSnapshotClose();
    const operation=recovery.prepareLocalNovelDraftRecoveryExport(exact,"text");
    try {
      await Promise.race([gate.entered, operation.then(()=>{throw Error("read did not reach snapshot gate");})]);
      await novels.saveNovelEditDraft(p,old,{title:"new",content:"changed during read",savedAt:now+10,baseUpdatedAt:now});
    } finally {gate.release();}
    expect(await operation).toEqual({status:"changed"});
    expect((await novels.getNovelEditDrafts())[p][old].content).toBe("changed during read");
  });

  it("真实独立读取完成后发起B配对，旧导出操作必须取消，不读取或传送B",async()=>{
    await seed();
    const catalog=await recovery.listLocalNovelDraftRecovery();
    const exact=select(catalog,pick(catalog.entries));
    const gate=holdNextSnapshotClose();
    const outcome=recovery.prepareLocalNovelDraftRecoveryExport(exact,"json").then(
      value=>({value}), error=>({error}),
    );
    let switched:Promise<void>|undefined;
    try {
      await Promise.race([gate.entered,outcome.then(()=>{throw Error("read did not reach snapshot gate");})]);
      switched=pair(B);
      expect(exact.sourceSignal.aborted).toBe(true);
    } finally {gate.release();}
    expect(await outcome).toMatchObject({error:{kind:"validation",code:"cancelled"}});
    await switched;
    const fresh=await recovery.listLocalNovelDraftRecovery();
    expect(await recovery.readLocalNovelDraftRecovery(select(fresh,pick(fresh.entries)))).toMatchObject({
      status:"ready",provenance:"local-unknown",
    });
  });

  it("未知字段两个超JS精度整数必须是不同token；JSON导出保留完整数值字面量，不能导出舍入值",async()=>{
    const raw=(n:string)=>`{"p":{"c":{"title":"precision","content":"exact manuscript","savedAt":1,"future":${n},"rate":0.1234567890123456789012345}}}`;
    const oldRaw=raw("9007199254740992"), newRaw=raw("9007199254740993");
    // A JS parsed-record hash would see identical values here.
    expect(JSON.parse(oldRaw)).toEqual(JSON.parse(newRaw));
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY,oldRaw);
    const first=await recovery.listLocalNovelDraftRecovery();
    const earlier=select(first,first.entries[0]);
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY,newRaw);
    const before=await rawState();
    expect(await recovery.readLocalNovelDraftRecovery(earlier)).toEqual({status:"changed"});
    const current=await recovery.listLocalNovelDraftRecovery();
    expect(current.entries[0].versionToken).not.toBe(earlier.versionToken);
    const output=await recovery.prepareLocalNovelDraftRecoveryExport(select(current,current.entries[0]),"json");
    if(output.status!=="ready") throw Error("missing precision export");
    expect(output.text).toContain('"future":9007199254740993');
    expect(output.text).toContain('"rate":0.1234567890123456789012345');
    expect(output.text).not.toContain('"future":9007199254740992');
    expect(await rawState()).toEqual(before);
  });

  it("原始重复项目/章节键不可静默选定其中一份或伪造空目录，原JSON保留",async()=>{
    const record='{"title":"exact","content":"one","savedAt":1}';
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY,`{"p":{"c":${record}}}`);
    const first=await recovery.listLocalNovelDraftRecovery();
    const selection=select(first,first.entries[0]);
    // Last p is empty: JS parse would silently lose the earlier manuscript from the catalogue.
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY,`{"p":{"c":${record}},"p":{}}`);
    const duplicateBook=await rawState();
    const listing=await recovery.listLocalNovelDraftRecovery();
    expect(listing.entries).toEqual([]);
    expect(listing.unreadableCount).toBeGreaterThan(0);
    expect(await recovery.readLocalNovelDraftRecovery(selection)).toEqual({status:"unreadable"});
    expect(await rawState()).toEqual(duplicateBook);
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY,`{"p":{"c":${record},"c":${record}}}`);
    const duplicateChapter=await rawState();
    const second=await recovery.listLocalNovelDraftRecovery();
    expect(second.entries).toEqual([]);
    expect(second.unreadableCount).toBe(1);
    expect(await recovery.prepareLocalNovelDraftRecoveryExport(selection,"json")).toEqual({status:"unreadable"});
    expect(await rawState()).toEqual(duplicateChapter);
  });
});
