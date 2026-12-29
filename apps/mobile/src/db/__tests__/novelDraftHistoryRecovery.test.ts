// Synthetic SQLite only; this archive never writes or communicates.
import {beforeEach,afterEach,it,describe,expect} from "vitest";
import {closeDatabase,openDatabase,getDatabase} from "../database";
import {getSetting,setSetting} from "../kv";
import {saveConnection} from "../syncConnection";
import {novelDraftDestination} from "../../lib/sync/novelDraftDestination";
import {restoreNovelDraftHistoryVersion} from "../novelDraftHistory";
import {scopedNovelHistoryKey} from "../novelScopedDraftHistory";
import {listNovelHistoryRecovery,readNovelHistoryRecovery,prepareNovelHistoryRecoveryExport,type HistoryRecoverySelection} from "../novelDraftHistoryRecovery";
const p="same",c="same chapter";
const v1="novel.draftHistory.v1";
const A={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",
  deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",
  tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B={...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const key=(meta:typeof A,projectId=p,chapterId=c)=>scopedNovelHistoryKey({source:{kind:"mirror",destination:novelDraftDestination(meta)!},projectId,chapterId});
const local=scopedNovelHistoryKey({source:{kind:"local"},projectId:p,chapterId:c});
const record=(id:string,title:string,content:string)=>JSON.stringify({id,title,content,savedAt:1});
const legacy=(array:string,project=p,chapter=c)=>"{"+JSON.stringify(project)+":{"+JSON.stringify(chapter)+":"+array+"}}";
beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{await closeDatabase();});
async function allRows(){return getDatabase().getAllAsync("SELECT key,value FROM kv ORDER BY key");}
function select(catalog:Awaited<ReturnType<typeof listNovelHistoryRecovery>>,index=0):HistoryRecoverySelection {
  return {...catalog.entries[index],sourceSignal:catalog.sourceSignal};
}

describe("history recovery exact original source and raw version",()=>{
  it("same project/chapter/version IDs across legacy A/B/local/retired are separate archives",async()=>{
    const unknown='{"id":"same","title":"unknown","content":"old","retentionSource":{"destination":'+JSON.stringify(novelDraftDestination(A))+'}}';
    await setSetting(v1,legacy("["+unknown+"]"));
    await setSetting(key(A),"["+record("same","A","A body")+"]");
    await setSetting(key(B),"["+record("same","B","B body")+"]");
    await setSetting(local,"["+record("same","local","local body")+"]");
    await setSetting(key(A,"retired","removed"),"["+record("same","retired","retired body")+"]");
    const before=await allRows();
    const cat=await listNovelHistoryRecovery();
    expect(cat.entries.map(v=>v.title).sort()).toEqual(["A","B","local","retired","unknown"]);
    expect(cat.entries.find(v=>v.title==="unknown")?.source).toEqual({kind:"legacy-unknown"});
    expect(cat.entries.find(v=>v.title==="A")?.source).toEqual({kind:"mirror",destination:novelDraftDestination(A)});
    expect(new Set(cat.entries.map(v=>v.versionToken)).size).toBe(5);
    for(let i=0;i<cat.entries.length;i++){
      const exported=await prepareNovelHistoryRecoveryExport(select(cat,i),"text");
      expect(exported.status).toBe("ready");
    }
    expect(await allRows()).toEqual(before);
    expect(await getDatabase().getAllAsync("SELECT * FROM outbox")).toEqual([]);
  });
  it("selected JSON export preserves literal whitespace, escapes, unknown integers and nested fields in v1 and v2",async()=>{
    const raw='{ "id": "v", "title":"title", "content":"line\\n{}[]\\\\\\\"", "savedAt":9007199254740993, "future":{"n": 9007199254740999,"escape":"\\u0061"} }';
    await setSetting(v1,legacy("["+raw+"]"));
    await setSetting(local,"[  "+raw+"  ]");
    const cat=await listNovelHistoryRecovery();
    expect(cat.entries).toHaveLength(2);
    expect(cat.entries.map(e=>e.savedAt)).toEqual([null,null]);
    for(let i=0;i<2;i++){
      const selection=select(cat,i);
      const detail=await readNovelHistoryRecovery(selection);
      expect(detail).toMatchObject({status:"ready",rawJson:raw});
      const exported=await prepareNovelHistoryRecoveryExport(selection,"json");
      expect(exported.status).toBe("ready");
      if(exported.status==="ready")expect(exported.text).toContain('"history":'+raw+"}");
      const text=await prepareNovelHistoryRecoveryExport(selection,"text");
      expect(text).toMatchObject({status:"ready",text:JSON.parse(raw).content});
    }
  });
  it("escaped duplicate identities fail closed; legacy unknown duplicate extension is raw backup only",async()=>{
    const good=record("good","good","readable");
    const malformed='{"id":"bad","title":"duplicate nested","content":"x","ext":{"foo":1,"\\u0066oo":2}}';
    const dupId='{"id":"dup","title":"dup","content":"one"}';
    const aliasId='{"\\u0069d":"dup","title":"alias","content":"two"}';
    const escaped='{ "same": {"same chapter":['+good+','+malformed+','+dupId+','+aliasId+'],"ambiguous":[],"\\u0061mbiguous":[]},"duplicate":{},"\\u0064uplicate":{},"other":{"chapter":['+record("other","other","other")+']}}';
    await setSetting(v1,escaped);
    await setSetting(key(A),"["+record("A","A","A")+"]");
    await setSetting(key(B)+" ","["+record("badkey","badkey","badkey")+"]");
    const cat=await listNovelHistoryRecovery();
    expect(cat.entries.map(v=>v.title).sort()).toEqual(["A","duplicate nested","good","other"]);
    const backup=cat.entries.find(e=>e.versionId==="bad")!;
    expect(backup.integrity).toBe("raw-backup");
    expect(backup.source).toEqual({kind:"legacy-unknown"});
    const exact={...backup,sourceSignal:cat.sourceSignal};
    expect(await readNovelHistoryRecovery(exact)).toMatchObject({status:"ready",integrity:"raw-backup",rawJson:malformed});
    await expect(prepareNovelHistoryRecoveryExport(exact,"text")).rejects.toThrow("仅可完整导出");
    const output=await prepareNovelHistoryRecoveryExport(exact,"json");
    expect(output.status).toBe("ready");
    if(output.status==="ready"){
      expect(output.text).toContain('"integrity":"raw-backup"');
      expect(output.text).toContain('"history":'+malformed+"}");
    }
    expect(cat.unreadableCount).toBeGreaterThanOrEqual(5);
    expect(cat.limited).toBe(false);
    expect(await getSetting(v1)).toBe(escaped);
  });
  it("critical field duplicates, ambiguous version identity, and v2 opaque duplicates are still unreadable",async()=>{
    const duplicateTitle='{"id":"bad-title","title":"one","\\u0074itle":"two","content":"x"}';
    const duplicateRetention='{"id":"bad-marker","title":"one","content":"x","retentionSource":{"destination":"a","destination":"b"}}';
    const corruptOwner='{"id":"foreign","title":"one","content":"x","projectId":"another"}';
    const backup='{"id":"backup","title":"one","content":"x","future":1,"\\u0066uture":2}';
    await setSetting(v1,legacy("["+[duplicateTitle,duplicateRetention,corruptOwner,backup].join(",")+"]"));
    await setSetting(key(A),"["+backup+"]");
    const before=await allRows();
    const cat=await listNovelHistoryRecovery();
    expect(cat.entries.map(e=>[e.versionId,e.integrity])).toEqual([["backup","raw-backup"]]);
    expect(cat.unreadableCount).toBe(4);
    expect(await allRows()).toEqual(before);
  });
  it("raw backup uses exact original version and source lease; stale changes and old lease cannot export",async()=>{
    const original='{"id":"backup","title":"x","content":"body","future":{"v":9007199254740993,"v":2}}';
    await setSetting(v1,legacy("["+original+"]"));
    const first=await listNovelHistoryRecovery(), selection=select(first);
    expect(first.entries[0].integrity).toBe("raw-backup");
    const changed=original.replace("9007199254740993","9007199254740992");
    await setSetting(v1,legacy("["+changed+"]"));
    expect(await readNovelHistoryRecovery(selection)).toEqual({status:"changed"});
    const fresh=await listNovelHistoryRecovery();
    expect(fresh.entries[0].versionToken).not.toBe(selection.versionToken);
    const output=await prepareNovelHistoryRecoveryExport(select(fresh),"json");
    if(output.status!=="ready")throw Error("expected precise backup");
    expect(output.text.endsWith('"history":'+changed+'}')).toBe(true);
    const before=await getSetting(v1);
    await saveConnection({token:"a".repeat(64),meta:A});
    await expect(prepareNovelHistoryRecoveryExport(select(fresh),"json")).rejects.toMatchObject({kind:"validation"});
    expect(await getSetting(v1)).toBe(before);
  });

  it("old normal restore entry also rejects raw backup before creating any backup; exact sibling remains restorable",async()=>{
    const backup='{"id":"backup","title":"raw backup","content":"legacy body","savedAt":1,"future":{"x":1,"x":2}}';
    const exact=record("exact","known","another manuscript");
    const original=legacy("["+backup+","+exact+"]");
    await setSetting(v1,original);
    const before=await allRows();
    const restore=(targetId:string)=>restoreNovelDraftHistoryVersion({
      projectId:p,chapterId:c,targetId,currentTitle:"当前草稿",currentContent:"当前正文",currentSavedAt:2,now:3,
    });
    expect(await restore("backup")).toMatchObject({ok:false,target:null,backup:null,reason:expect.stringContaining("原始备份")});
    expect(await allRows()).toEqual(before);
    expect(await restore("exact")).toMatchObject({ok:true,target:{id:"exact"},backup:{trigger:"before_restore"}});
    const next=(await getSetting(v1))!;
    expect(next).toContain(backup);
    expect(next).toContain(exact);
  });
  it("only exact selected raw record, not unrelated edits, determines stale/missing",async()=>{
    const chosen=record("one","title","body");
    await setSetting(v1,legacy("["+chosen+","+record("two","other","other")+"]"));
    const cat=await listNovelHistoryRecovery();
    const selection=select(cat,cat.entries.findIndex(e=>e.versionId==="one"));
    await setSetting(v1,legacy("["+chosen+","+record("two","other","edited")+"]"));
    expect(await readNovelHistoryRecovery(selection)).toMatchObject({status:"ready",rawJson:chosen});
    const whitespace=chosen.replace('"title":"title"','"title": "title"');
    await setSetting(v1,legacy("["+whitespace+"]"));
    expect(await readNovelHistoryRecovery(selection)).toEqual({status:"changed"});
    await setSetting(v1,legacy("[]"));
    expect(await readNovelHistoryRecovery(selection)).toEqual({status:"missing"});
    await setSetting(v1,legacy("["+chosen+","+chosen+"]"));
    expect(await readNovelHistoryRecovery(selection)).toEqual({status:"unreadable"});
  });
  it("strict v2 canonical identity/token and old pairing lease reject export",async()=>{
    await setSetting(key(A),"["+record("one","A","same")+"]");
    await setSetting(key(B),"["+record("one","B","same")+"]");
    const cat=await listNovelHistoryRecovery();
    const one=select(cat,cat.entries.findIndex(e=>e.title==="A"));
    await expect(readNovelHistoryRecovery({...one,versionToken:undefined} as never)).rejects.toMatchObject({kind:"validation"});
    const changed=await readNovelHistoryRecovery({...one,source:{kind:"mirror",destination:novelDraftDestination(B)!}});
    expect(changed).toEqual({status:"changed"});
    await saveConnection({token:"a".repeat(64),meta:A});
    await expect(prepareNovelHistoryRecoveryExport(one,"json")).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    expect((await listNovelHistoryRecovery()).entries).toHaveLength(2);
  });
  it("malformed/future wrong embedded identities count unreadable and do not rewrite raw",async()=>{
    const invalid='{"id":"bad","projectId":"wrong","title":"wrong","content":"body"}';
    await setSetting(v1,"{bad");
    await setSetting(local,"["+invalid+","+record("good","good","good")+"]");
    const before=await allRows();
    const cat=await listNovelHistoryRecovery();
    expect(cat.entries.map(e=>e.title)).toEqual(["good"]);
    expect(cat.unreadableCount).toBe(2);
    expect(await allRows()).toEqual(before);
  });
  it("oversized record explicitly marks limited chapter and leaves other sources available",async()=>{
    const oversized=record("big","big","x".repeat(2*1024*1024+1));
    await setSetting(v1,legacy("["+oversized+"]"));
    await setSetting(local,"["+record("safe","safe","body")+"]");
    const cat=await listNovelHistoryRecovery();
    expect(cat.limited).toBe(true);
    expect(cat.entries.map(e=>e.title)).toEqual(["safe"]);
    expect(await getSetting(v1)).toBe(legacy("["+oversized+"]"));
  });
});
