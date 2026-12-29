// Synthetic KV fixtures only. Exercise the storage entrypoints, not a JSON stringifier mock.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as SQLite from "expo-sqlite";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import {
  deleteNovelBookmark, deleteNovelDraftOutboxRecord, deleteNovelEditDraft, getNovelEditDrafts,
  deleteNovelAnnotation, getNovelAnnotations, getNovelBookmarks, getNovelDraftOutbox, listLocalNovelDraftRecovery, prepareLocalNovelDraftRecoveryExport,
  NOVEL_ANNOTATIONS_KEY, NOVEL_BOOKMARKS_KEY, NOVEL_DRAFT_OUTBOX_KEY, NOVEL_EDIT_DRAFTS_KEY,
  saveNovelAnnotation, saveNovelBookmark, saveNovelDraftOutboxRecord, saveNovelEditDraft,
} from "../novels";
import { markNovelDraftHistorySent, NOVEL_DRAFT_HISTORY_KEY, NOVEL_DRAFT_HISTORY_SETTINGS_KEY,
  saveNovelDraftHistorySettings } from "../novelDraftHistory";

const draft={ title:"章", content:"A", savedAt:1, baseUpdatedAt:0 };
const opaque='"fut\\u0075re" : { "n":9007199254740993, "k" : 1, "k":2, "s":"[,]}" }';
const sibling='"odd\\u0022id" : [ 1e+60, { "dup":0, "dup":7 } ]';
const wrap=(slot:string)=>' \n{"p" : { "c" : '+slot+', '+sibling+' }, "unknown" : 9007199254740993 }\t';
const jsonDraft=JSON.stringify(draft).slice(0,-1)+', '+opaque+'}';
const bookmark='{"bookId":"p","chapterId":"c","savedAt":1,"percent":0.5,'+opaque+'}';

beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{vi.restoreAllMocks();await closeDatabase();});

describe("v1 local novel JSON: exact slot mutations",()=>{
  it("edits only the known draft member, retains opaque bytes even inside the target; delete removes only the selected member",async()=>{
    const before=wrap(jsonDraft);
    await setSetting(NOVEL_EDIT_DRAFTS_KEY,before);
    await saveNovelEditDraft("p","c",{...draft,content:"B"});
    expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(before.replace('"content":"A"','"content":"B"'));
    expect((await getNovelEditDrafts()).p.c.content).toBe("B");
    await deleteNovelEditDraft("p","c");
    const after=await getSetting(NOVEL_EDIT_DRAFTS_KEY);
    expect(after).toBe(wrap(jsonDraft).replace('"c" : '+jsonDraft+',',''));
  });

  it("refuses duplicate path or owned field, including escaped equivalents, and malformed owned metadata",async()=>{
    for(const raw of ['{"p":{},"\\u0070":{"c":'+jsonDraft+'}}',
      '{"p":{"c":'+jsonDraft+',"\\u0063":'+jsonDraft+'}}',
      wrap(jsonDraft.replace('"title":"章"','"title":"lost","\\u0074itle":"章"')),
      wrap(jsonDraft.replace('"savedAt":1','"savedAt":9007199254740993'))]){
      await setSetting(NOVEL_EDIT_DRAFTS_KEY,raw);
      await expect(saveNovelEditDraft("p","c",draft)).rejects.toThrow("已保留原始数据");
      await expect(deleteNovelEditDraft("p","c")).rejects.toThrow("已保留原始数据");
      expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(raw);
    }
  });

  it("does not pick the last duplicate draft or report all-unreadable data as an empty vault",async()=>{
    const damaged='{"p":{"c":'+jsonDraft+',"c":'+jsonDraft+'}}';
    await setSetting(NOVEL_EDIT_DRAFTS_KEY,damaged);
    await expect(getNovelEditDrafts()).rejects.toThrow("已保留原始数据");
    const mixed=damaged.slice(0,-1)+',"ok":{"other":'+jsonDraft+'}}';
    await setSetting(NOVEL_EDIT_DRAFTS_KEY,mixed);
    const visible=await getNovelEditDrafts();
    expect(visible.ok.other.content).toBe("A");
    expect(visible.p).toBeUndefined();
    expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(mixed);
  });

  it("exports the exact original record including whitespace and duplicate unknown members, never sending or binding it",async()=>{
    await setSetting(NOVEL_EDIT_DRAFTS_KEY,wrap(jsonDraft));
    const catalog=await listLocalNovelDraftRecovery();
    const entry=catalog.entries.find(x=>x.projectId==="p" && x.chapterId==="c");
    if(!entry)throw Error("missing recovery entry");
    const result=await prepareLocalNovelDraftRecoveryExport({...entry,sourceSignal:catalog.sourceSignal},"json");
    if(result.status!=="ready")throw Error("missing recovery export");
    expect(result.text.endsWith('"draft":'+jsonDraft+'}')).toBe(true);
    expect(JSON.parse(result.text).provenance).toBe("local-unknown");
    expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(wrap(jsonDraft));
  });

  it("handles absent roots but never pretends a damaged draft/queue root is empty",async()=>{
    expect(await getNovelEditDrafts()).toEqual({});
    expect(await getNovelDraftOutbox()).toEqual({});
    for(const raw of ["", "[ ]","null","{broken"]){
      await setSetting(NOVEL_EDIT_DRAFTS_KEY,raw);await setSetting(NOVEL_DRAFT_OUTBOX_KEY,raw);
      await expect(getNovelEditDrafts()).rejects.toThrow("已保留原始数据");
      await expect(getNovelDraftOutbox()).rejects.toThrow("已保留原始数据");
      await expect(saveNovelEditDraft("p","c",draft)).rejects.toThrow();
      expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(raw);expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(raw);
    }
  });

  it("retains other bookmark/excerpt fields and initial formatting and rejects an ambiguous bookmark path",async()=>{
    const raw=wrap(bookmark);
    await setSetting(NOVEL_BOOKMARKS_KEY,raw);
    await saveNovelBookmark("p","c",0.8,1);
    expect(await getSetting(NOVEL_BOOKMARKS_KEY)).toBe(raw.replace('"percent":0.5','"percent":0.8'));
    const bad=wrap(bookmark.replace('"percent":0.5','"percent":0.7,"percent":0.5'));
    await setSetting(NOVEL_BOOKMARKS_KEY,bad);
    await expect(deleteNovelBookmark("p","c")).rejects.toThrow("已保留原始数据");
    expect(await getSetting(NOVEL_BOOKMARKS_KEY)).toBe(bad);
    const excerpt=wrap('{"0": {"excerpt":"x","note":"n","savedAt":1,'+opaque+'}}');
    await setSetting(NOVEL_ANNOTATIONS_KEY,excerpt);
    await saveNovelAnnotation("p","c",0,{excerpt:"x",note:"changed",savedAt:1});
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(excerpt.replace('"note":"n"','"note":"changed"'));
  });

  it.each(["摘录","书签"] as const)("requires a fresh %s confirmation even before the CAS if unknown-only changes collapse in JS",async(kind)=>{
    const isMark=kind==="书签", key=isMark?NOVEL_BOOKMARKS_KEY:NOVEL_ANNOTATIONS_KEY;
    const raw=wrap(isMark?bookmark:'{"0":{"excerpt":"q","note":"n","savedAt":1,'+opaque+'}}');
    const changed=raw.replace("9007199254740993","9007199254740992");
    expect(JSON.parse(raw)).toEqual(JSON.parse(changed));
    const token=async()=>isMark?(await getNovelBookmarks(undefined,true)).p.c.localRecordVersion!:
      (await getNovelAnnotations(undefined,true)).p.c["0"].localRecordVersion!;
    const drop=(expected:string)=>isMark?deleteNovelBookmark("p","c",expected):deleteNovelAnnotation("p","c",0,expected);
    await setSetting(key,raw);const original=await token();
    await setSetting(key,changed);
    await expect(drop(original)).rejects.toThrow("已被其他操作更新");
    expect(await getSetting(key)).toBe(changed);
    const fresh=await token();expect(fresh).not.toBe(original);
    await drop(fresh);
    expect((await getSetting(key))!).toContain(sibling);
  });

  it("retains history-row bytes and array separators on a sent mark; patches settings without reencoding extensions",async()=>{
    const version=(id:string)=>'{"id":"'+id+'","projectId":"p","chapterId":"c","title":"v","content":"'+id+
      '","savedAt":1,"trigger":"manual","sentTag":false,'+opaque+'}';
    const a=version("a"), b=version("b"), raw=wrap('[  '+a+', \n  '+b+' ]');
    await setSetting(NOVEL_DRAFT_HISTORY_KEY,raw);
    await markNovelDraftHistorySent("p","c",undefined,"b");
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(raw.replace(b,b.replace('"sentTag":false','"sentTag":true')));
    const initial=' { "autoIntervalMin":3,"maxVersions":20,'+opaque+' }\n';
    await setSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY,initial);
    await saveNovelDraftHistorySettings({autoIntervalMin:5,maxVersions:10});
    expect(await getSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY)).toBe(initial.replace('Min":3','Min":5').replace('Versions":20','Versions":10'));
  });

  it.each(["draft","bookmark"] as const)("rejects a same-%s CAS collision when only a large opaque integer differs",async(kind)=>{
    const key=kind==="draft"?NOVEL_EDIT_DRAFTS_KEY:NOVEL_BOOKMARKS_KEY;
    const before=wrap(kind==="draft"?jsonDraft:bookmark);
    const competing=before.replace("9007199254740993","9007199254740992");
    expect(JSON.parse(before)).toEqual(JSON.parse(competing)); // decoded comparisons cannot detect this race
    await setSetting(key,before);
    const main=getDatabase(), open=SQLite.openDatabaseAsync;
    vi.spyOn(SQLite,"openDatabaseAsync").mockImplementationOnce(async(...args)=>{
      const db=await open(...args);const run=db.runAsync.bind(db);
      vi.spyOn(db,"runAsync").mockImplementationOnce(async(sql,...params)=>{
        await main.runAsync("UPDATE kv SET value=? WHERE key=?",[competing,key]);
        return run(sql,...params);
      });
      return db;
    });
    const update=kind==="draft"?saveNovelEditDraft("p","c",{...draft,content:"B"}):saveNovelBookmark("p","c",0.8,1);
    await expect(update).rejects.toThrow("已被其他操作更新");
    expect(await getSetting(key)).toBe(competing);
  });

  it("legacy queue helpers preserve unrelated opaque records and cannot replace or withdraw a frozen receipt",async()=>{
    const record={title:"v1",content:"a",draftSavedAt:1,baseUpdatedAt:null,sentAt:1};
    const initial=' { "unknown" : { '+opaque+' } }\n';
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,initial);
    const next=await saveNovelDraftOutboxRecord("p","c",record);
    expect(next.p.c.status).toBe("pending");
    const before=(await getSetting(NOVEL_DRAFT_OUTBOX_KEY))!;
    expect(before).toContain('"unknown" : { '+opaque+' }');
    const held=before.replace('"status":"pending"','"held":true,"status":"pending"');
    expect(held).not.toBe(before);
    await setSetting(NOVEL_DRAFT_OUTBOX_KEY,held);
    await expect(saveNovelDraftOutboxRecord("p","c",{...record,content:"b"})).rejects.toThrow("冻结");
    await expect(deleteNovelDraftOutboxRecord("p","c")).rejects.toThrow("冻结");
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe(held);
  });
});
