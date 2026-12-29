// Isolated real SQLite tests; no production callers, network, or device access.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { applyPullChanges } from "../sync";
import { clearConnection, saveConnection } from "../syncConnection";
import { NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination } from "../../lib/sync/novelDraftDestination";
import { SCOPED_NOVEL_DRAFT_PREFIX, deleteScopedNovelDraft, readScopedNovelDraft,
  saveScopedNovelDraft, scopedNovelDraftKey } from "../novelScopedDrafts";
import type { NovelEditDraft } from "../../lib/novelEditDrafts";

const p = "shared-project", c = "shared-chapter", now = 1766000000000;
const A = {baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"A",
  deviceId:"dev-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",
  tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"};
const B = {...A,serverName:"B",deviceId:"dev-b",instanceId:"instance-b",tlsFingerprint:"d".repeat(64)};
const legacyKey = "novel.editDrafts.v1";
// Large future numeric field must remain byte-for-byte unchanged.
const legacyRaw = '{"shared-project":{"shared-chapter":{"title":"unknown","content":"legacy","savedAt":0,"baseUpdatedAt":0,"extension":9007199254740993}}}';

function draft(content: string, savedAt = now): NovelEditDraft {
  return {title:"chapter",content,savedAt,baseUpdatedAt:now,baseContent:"baseline"};
}

async function pair(meta: typeof A) {
  await saveConnection({token:"a".repeat(64),meta});
  await applyPullChanges([
    {entity:"novel_project",id:p,rev:1,deleted:false,updated_at:now,
      fields:{name:meta.serverName+" book",status:"active",createdAt:now,updatedAt:now}},
    {entity:"novel_chapter",id:c,rev:2,deleted:false,updated_at:now,
      fields:{projectId:p,volumeId:null,title:"chapter",content:meta.serverName+" original",
        wordCount:10,sortOrder:0,createdAt:now,updatedAt:now}},
  ]);
}

async function localChapter() {
  const db = getDatabase();
  await db.runAsync("INSERT INTO novel_projects(id,name,status,created_at,updated_at) VALUES(?,?,?,?,?)",
    [p,"offline","active",now,now]);
  await db.runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
    [c,p,"local chapter","local original",now,now]);
}

async function rows() {
  return getDatabase().getAllAsync<{key:string;value:string}>(
    "SELECT key,value FROM kv WHERE key LIKE ? ORDER BY key", [SCOPED_NOVEL_DRAFT_PREFIX+"%"]);
}

function keyFor(meta: typeof A) {
  return scopedNovelDraftKey({source:{kind:"mirror",destination:novelDraftDestination(meta)!},projectId:p,chapterId:c});
}

beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{await closeDatabase();});

describe("source-aware isolated private drafts (no v1 claim)",()=>{
  it("A/B same IDs independent; old v1 is never read, claimed or overwritten",async()=>{
    await setSetting(legacyKey,legacyRaw);
    await pair(A);
    const emptyA=await readScopedNovelDraft(p,c);
    expect(emptyA.draft).toBeNull();
    expect(emptyA.versionToken).toBeNull();
    expect(scopedNovelDraftKey(emptyA)).toBe(keyFor(A));
    const savedA=await saveScopedNovelDraft(emptyA,draft("A private"));
    const rawA=await getSetting(keyFor(A));
    expect(rawA).toContain("A private");

    await pair(B);
    const emptyB=await readScopedNovelDraft(p,c);
    expect(emptyB.versionToken).toBeNull();
    expect(scopedNovelDraftKey(emptyB)).toBe(keyFor(B));
    await expect(saveScopedNovelDraft(savedA,draft("late A"))).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    const savedB=await saveScopedNovelDraft(emptyB,draft("B private"));
    expect(savedB.versionToken).not.toBe(savedA.versionToken);
    expect(await getSetting(keyFor(A))).toBe(rawA);
    expect((await rows()).length).toBe(2);
    expect(await getSetting(legacyKey)).toBe(legacyRaw);

    await pair(A);
    const restoredA=await readScopedNovelDraft(p,c);
    expect(restoredA.draft?.content).toBe("A private");
    expect(restoredA.versionToken).toBe(savedA.versionToken);
    expect(restoredA.sourceSignal).not.toBe(savedA.sourceSignal);
    await expect(deleteScopedNovelDraft(savedA)).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    expect(await getSetting(keyFor(B))).toContain("B private");
    expect(await getDatabase().getAllAsync("SELECT * FROM outbox")).toEqual([]);
  });

  it("strict absent token and stale version protect writes and deletes",async()=>{
    await pair(A);
    const absent=await readScopedNovelDraft(p,c);
    const saved=await saveScopedNovelDraft(absent,draft("first"));
    await expect(saveScopedNovelDraft(absent,draft("lost write"))).rejects.toMatchObject({kind:"conflict"});
    const newer=await saveScopedNovelDraft(saved,draft("second",now+1));
    const raw=await getSetting(keyFor(A));
    await expect(deleteScopedNovelDraft(saved)).rejects.toMatchObject({kind:"conflict"});
    await expect(saveScopedNovelDraft({...newer,versionToken:undefined} as never,draft("bad token"))).rejects.toMatchObject({kind:"validation"});
    expect(await getSetting(keyFor(A))).toBe(raw);
    const deleted=await deleteScopedNovelDraft(newer);
    expect(deleted).toMatchObject({draft:null,versionToken:null});
    expect(await getSetting(keyFor(A))).toBeNull();
    expect((await deleteScopedNovelDraft(deleted)).versionToken).toBeNull();
  });

  it("genuinely unpaired local slot works, never adopts residual mirror",async()=>{
    await clearConnection();
    await localChapter();
    await setSetting(legacyKey,legacyRaw);
    const local=await readScopedNovelDraft(p,c);
    expect(local.source).toEqual({kind:"local"});
    expect(local.draft).toBeNull();
    const saved=await saveScopedNovelDraft(local,draft("local private"));
    expect((await readScopedNovelDraft(p,c)).draft?.content).toBe("local private");
    const raw=await getSetting(scopedNovelDraftKey(saved));
    await setSetting(NOVEL_MIRROR_DESTINATION_KEY,novelDraftDestination(A)!);
    await expect(readScopedNovelDraft(p,c)).rejects.toMatchObject({kind:"storage"});
    await expect(saveScopedNovelDraft(saved,draft("must not overwrite residual"))).rejects.toMatchObject({kind:"storage"});
    expect(await getSetting(scopedNovelDraftKey(saved))).toBe(raw);
    expect(await getSetting(legacyKey)).toBe(legacyRaw);
  });

  it("malformed, duplicate and future-format target data fail closed, including mutations",async()=>{
    await pair(A);
    const saved=await saveScopedNovelDraft(await readScopedNovelDraft(p,c),draft("original"));
    for(const bad of [
      "{bad",
      '{"title":"one","title":"two","content":"original","savedAt":1,"baseUpdatedAt":0}',
      '{"title":"chapter","content":"original","savedAt":1,"baseUpdatedAt":0,"future":9007199254740993}',
      '{"title":"chapter","content":"original","savedAt":"1","baseUpdatedAt":0}',
    ]){
      await setSetting(keyFor(A),bad);
      await expect(readScopedNovelDraft(p,c)).rejects.toMatchObject({kind:"storage"});
      await expect(saveScopedNovelDraft(saved,draft("new"))).rejects.toMatchObject({kind:"storage"});
      await expect(deleteScopedNovelDraft(saved)).rejects.toMatchObject({kind:"storage"});
      expect(await getSetting(keyFor(A))).toBe(bad);
    }
  });

  it("cross-project and retired chapter deny scoped mutation without deleting private bytes",async()=>{
    await pair(A);
    const saved=await saveScopedNovelDraft(await readScopedNovelDraft(p,c),draft("retired original"));
    const raw=await getSetting(keyFor(A));
    await expect(readScopedNovelDraft("wrong",c)).rejects.toMatchObject({kind:"conflict"});
    await applyPullChanges([{entity:"novel_chapter",id:c,rev:3,deleted:true,updated_at:now+10,fields:{}}]);
    await expect(readScopedNovelDraft(p,c)).rejects.toMatchObject({kind:"conflict"});
    await expect(deleteScopedNovelDraft(saved)).rejects.toMatchObject({kind:"conflict"});
    expect(await getSetting(keyFor(A))).toBe(raw);
  });

  it("opaque keys and scope tags are collision-free and invalid destination fails",()=>{
    const source={kind:"local"} as const;
    const x=scopedNovelDraftKey({source,projectId:"a:b",chapterId:"c"});
    const y=scopedNovelDraftKey({source,projectId:"a",chapterId:"b:c"});
    expect(x).not.toBe(y);
    expect(scopedNovelDraftKey({source,projectId:"__proto__",chapterId:"constructor"})).toContain("__proto__");
    expect(()=>scopedNovelDraftKey({source:{kind:"mirror",destination:"unknown"},projectId:p,chapterId:c})).toThrow();
  });
});
