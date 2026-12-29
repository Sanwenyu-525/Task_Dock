// The editor's initial save/restore now carries the observed persisted draft,
// not just a timestamp. All DB operations here run the isolated SQLite harness.
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {closeDatabase,getDatabase,openDatabase} from "../database";
import {getSetting,setSetting} from "../kv";
import {getNovelEditDrafts,NOVEL_EDIT_DRAFTS_KEY,saveNovelEditDraft,type NovelDraftSaveScope} from "../novels";
import {applyPullChanges} from "../sync";
import {connectionSignal,saveConnection} from "../syncConnection";

const p="p-scope",c="c-scope",other="other",at=1766000000000;
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",
  deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",
  tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",instanceId:"instance-b",deviceId:"dev-b",tlsFingerprint:"d".repeat(64)};
const draft=(content:string,savedAt=at+1,baseContent="A original")=>({title:"章",content,savedAt,baseUpdatedAt:at,baseContent});

async function pair(meta= A){
  await saveConnection({token:"a".repeat(64),meta});
  await applyPullChanges([
    {entity:"novel_project",id:p,rev:1,deleted:false,updated_at:at,fields:{name:meta.serverName,status:"active",createdAt:at,updatedAt:at}},
    ...[c,other].map((id,index)=>({entity:"novel_chapter" as const,id,rev:2+index,deleted:false,updated_at:at,
      fields:{projectId:p,title:id,content:meta.serverName+" original",wordCount:10,sortOrder:index,createdAt:at,updatedAt:at}})),
  ]);
}
async function scope(chapterId=c):Promise<NovelDraftSaveScope> {
  const current=(await getNovelEditDrafts())[p]?.[chapterId]??null;
  return {projectId:p,chapterId,signal:connectionSignal(),expectedDraft:current};
}

beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{vi.restoreAllMocks();await closeDatabase();});

describe("confirmed manuscript save",()=>{
  it("two editors confirming an absent draft cannot replace each other's first saved manuscript",async()=>{
    await pair();
    const a=await scope(),b=await scope();
    expect(a.expectedDraft).toBeNull();
    await saveNovelEditDraft(p,c,draft("first"),a);
    const before=await getSetting(NOVEL_EDIT_DRAFTS_KEY);
    await expect(saveNovelEditDraft(p,c,draft("second"),b)).rejects.toMatchObject({kind:"conflict"});
    expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(before);
    await saveNovelEditDraft(p,c,draft("second",at+2),await scope());
    expect((await getNovelEditDrafts())[p][c].content).toBe("second");
  });

  it("savedAt equality cannot authorize a stale body or changed origin; other chapter and unknown record fields survive",async()=>{
    await pair();
    await saveNovelEditDraft(p,c,draft("old"));
    await saveNovelEditDraft(p,other,draft("other"));
    const seen=await scope();
    await saveNovelEditDraft(p,c,draft("other editor new draft"));
    const raw=JSON.parse((await getSetting(NOVEL_EDIT_DRAFTS_KEY))!);
    raw[p][c].futureMetadata={keep:"opaque"};
    const before=JSON.stringify(raw);
    await setSetting(NOVEL_EDIT_DRAFTS_KEY,before);
    await expect(saveNovelEditDraft(p,c,draft("old panel overwrite",at+2),seen)).rejects.toMatchObject({kind:"conflict"});
    expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(before);
    const newer=await scope();
    await saveNovelEditDraft(p,c,draft("other editor new draft",at+1,"different baseline"));
    await expect(saveNovelEditDraft(p,c,draft("after changed origin",at+2),newer)).rejects.toMatchObject({kind:"conflict"});
    await saveNovelEditDraft(p,c,draft("explicit re-read",at+3,"different baseline"),await scope());
    const row=JSON.parse((await getSetting(NOVEL_EDIT_DRAFTS_KEY))!);
    expect(row[p][c]).toMatchObject({content:"explicit re-read",futureMetadata:{keep:"opaque"}});
    expect(row[p][other]).toEqual(raw[p][other]);
  });

  it("old connection generations, wrong chapter identities and retired chapters cannot be saved",async()=>{
    await pair();
    await saveNovelEditDraft(p,c,draft("private A"));
    const old=await scope();
    await pair(B);
    const before=await getSetting(NOVEL_EDIT_DRAFTS_KEY);
    await expect(saveNovelEditDraft(p,c,draft("expired edit"),old)).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    const current=await scope();
    await expect(saveNovelEditDraft(p,other,draft("wrong target"),current)).rejects.toMatchObject({kind:"conflict"});
    await applyPullChanges([{entity:"novel_chapter",id:c,rev:20,deleted:true,updated_at:at+10,fields:{}}]);
    await expect(saveNovelEditDraft(p,c,draft("retired edit"),current)).rejects.toMatchObject({kind:"conflict"});
    expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(before);
  });

  it("source change after real SQL mutation but before commit rolls back the entire local private save",async()=>{
    await pair();
    await saveNovelEditDraft(p,c,draft("original"));
    await saveNovelEditDraft(p,other,draft("keep"));
    const expected=await scope();
    const before=await getSetting(NOVEL_EDIT_DRAFTS_KEY);
    type Writer={runAsync(sql:string,params?:unknown[]):Promise<{changes:number}>};
    const proto=Object.getPrototypeOf(getDatabase()) as Writer;
    const run=proto.runAsync;
    let enter!:()=>void,release!:()=>void,armed=true,writes=0;
    const entered=new Promise<void>(done=>{enter=done;});
    const hold=new Promise<void>(done=>{release=done;});
    const spy=vi.spyOn(proto,"runAsync").mockImplementation(async function(this:Writer,sql,params){
      const result=await run.call(this,sql,params);
      if(armed&&/^UPDATE kv SET value=?/i.test(sql)&&params?.[1]===NOVEL_EDIT_DRAFTS_KEY){
        armed=false;writes=result.changes;enter();await hold;
      }
      return result;
    });
    const pending=saveNovelEditDraft(p,c,draft("must not replace",at+2),expected).then(value=>({value}),error=>({error}));
    try{
      await entered;
      const switching=pair(B);
      try{expect(writes).toBe(1);expect(expected.signal.aborted).toBe(true);}
      finally{release();await switching;}
      expect(await pending).toMatchObject({error:{kind:"validation",code:"cancelled"}});
      expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(before);
      expect((await getNovelEditDrafts())[p][other].content).toBe("keep");
    }finally{release();await pending;spy.mockRestore();}
  });
});
