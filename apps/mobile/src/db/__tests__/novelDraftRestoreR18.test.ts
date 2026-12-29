// R18: exact expected draft deletion on isolated real SQLite. No production DB.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { deleteNovelEditDraft, getNovelEditDrafts, NOVEL_EDIT_DRAFTS_KEY, saveNovelEditDraft } from "../novels";
import { applyPullChanges } from "../sync";
import { connectionSignal, saveConnection } from "../syncConnection";
import type { NovelEditDraft } from "../../lib/novelEditDrafts";

const now = 1766000000000;
const A = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "A",
  deviceId: "dev-a", platform: "android", instanceId: "instance-a", fingerprint: "01234567",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-25T00:00:00Z",
};
const B = { ...A, serverName: "B", deviceId: "dev-b", instanceId: "instance-b", tlsFingerprint: "d".repeat(64) };
const p = "p1", c1 = "c1", c2 = "c2";

async function pair(meta: typeof A) {
  await saveConnection({ token: "a".repeat(64), meta });
  await applyPullChanges([
    { entity: "novel_project", id: p, rev: 1, deleted: false, updated_at: now,
      fields: { name: "restore-book", status: "active", createdAt: now, updatedAt: now } },
    ...[c1,c2].map((id,index)=>({ entity: "novel_chapter" as const, id, rev: 2+index, deleted: false, updated_at: now,
      fields: { projectId: p, volumeId: null, title: id, content: "original-"+id, wordCount: 20, sortOrder: index, createdAt: now, updatedAt: now } })),
  ]);
}
async function seed() {
  await pair(A);
  await saveNovelEditDraft(p,c1,{title:"draft-one",content:"old-content",savedAt:now+1,baseUpdatedAt:now});
  await saveNovelEditDraft(p,c2,{title:"draft-two",content:"keep-other",savedAt:now+2,baseUpdatedAt:now});
}
type DeleteScope = { projectId: string; chapterId: string; signal: AbortSignal; expectedDraft: NovelEditDraft };
// Baseline JS ignores the third argument; cast permits executing the exact
// proposed contract before the implementation adds the scope type.
const deleteConfirmed = deleteNovelEditDraft as (projectId:string,chapterId:string,scope:DeleteScope)=>Promise<void>;
async function confirmScope(chapterId=c1):Promise<DeleteScope> {
  const expectedDraft=(await getNovelEditDrafts())[p][chapterId];
  return {projectId:p,chapterId,signal:connectionSignal(),expectedDraft:{...expectedDraft}};
}

beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{vi.restoreAllMocks();await closeDatabase();});

describe("R18 草稿还原确认的精确数据库版本保护",()=>{
  it("同一 savedAt 但不同内容的更新稿不能被旧确认删除",async()=>{
    await seed();
    const old=await confirmScope();
    await saveNovelEditDraft(p,c1,{title:"draft-new",content:"new-content",savedAt:now+1,baseUpdatedAt:now});
    await expect(deleteConfirmed(p,c1,old)).rejects.toMatchObject({kind:"conflict"});
    expect((await getNovelEditDrafts())[p][c1].content).toBe("new-content");
    expect((await getNovelEditDrafts())[p][c2].content).toBe("keep-other");
  });
  it("确认的章节与真实删除位置不一致一律拒绝",async()=>{
    await seed();
    const old=await confirmScope();
    await expect(deleteConfirmed(p,c2,old)).rejects.toMatchObject({kind:"conflict"});
    expect((await getNovelEditDrafts())[p][c2].content).toBe("keep-other");
  });
  it("旧连接来源即便同项目章 ID 和本机草稿仍存在也不能删除",async()=>{
    await seed();
    const old=await confirmScope();
    await pair(B);
    expect(old.signal.aborted).toBe(true);
    await expect(deleteConfirmed(p,c1,old)).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    expect((await getNovelEditDrafts())[p][c1].content).toBe("old-content");
  });
  it("确认后章节真实墓碑，即便队列中尚无UI重读，也必须保留旧本机草稿",async()=>{
    await seed();
    const old=await confirmScope();
    expect((await applyPullChanges([
      {entity:"novel_chapter",id:c1,rev:20,deleted:true,updated_at:now+20,fields:{}},
    ])).deleted).toBe(1);
    await expect(deleteConfirmed(p,c1,old)).rejects.toMatchObject({kind:"conflict"});
    expect((await getNovelEditDrafts())[p][c1].content).toBe("old-content");
  });
  it("真实删除CAS已改变1行但提交前切换来源，事务必须回滚整张草稿原值",async()=>{
    await seed();
    const old=await confirmScope();
    const rawBefore=await getSetting(NOVEL_EDIT_DRAFTS_KEY);
    expect(rawBefore).not.toBeNull();
    type Writer={runAsync(sql:string,params?:unknown[]):Promise<{changes:number}>};
    const proto=Object.getPrototypeOf(getDatabase()) as Writer;
    const realWrite=proto.runAsync;
    let enter!:()=>void, release!:()=>void, armed=true, written=0;
    const entered=new Promise<void>(done=>{enter=done;});
    const gate=new Promise<void>(done=>{release=done;});
    // Execute the real SQL UPDATE first; pause only its result before the
    // caller can commit. An autocommit deletion cannot be undone by this gate.
    const spy=vi.spyOn(proto,"runAsync").mockImplementation(async function(this:Writer,sql:string,params?:unknown[]){
      const result=await realWrite.call(this,sql,params);
      if(armed && /^UPDATE kv SET value=\?/i.test(sql) && params?.[1]===NOVEL_EDIT_DRAFTS_KEY){
        armed=false;written=result.changes;enter();await gate;
      }
      return result;
    });
    const deletion=deleteConfirmed(p,c1,old).then(value=>({value}),error=>({error}));
    try{
      await entered;
      const switching=pair(B);
      try{
        expect(written).toBe(1);
        expect(old.signal.aborted).toBe(true);
        await new Promise(resolve=>setTimeout(resolve,0));
      }finally{
        release();
        await Promise.all([deletion,switching]);
      }
      expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe(rawBefore);
      expect((await getNovelEditDrafts())[p][c1].content).toBe("old-content");
      expect((await getNovelEditDrafts())[p][c2].content).toBe("keep-other");
      expect(await deletion).toMatchObject({error:{kind:"validation",code:"cancelled"}});
    }finally{
      release();await deletion;spy.mockRestore();
    }
  });
  it("实际当前确认可还原，仅精确删除目标，保留其他草稿和不透明本机记录",async()=>{
    await seed();
    const old=await confirmScope();
    await setSetting("novel.future-opaque-draft-state",'{"unknown":42}');
    await deleteConfirmed(p,c1,old);
    const draft=await getNovelEditDrafts();
    expect(draft[p][c1]).toBeUndefined();
    expect(draft[p][c2].content).toBe("keep-other");
    expect(await getSetting("novel.future-opaque-draft-state")).toBe('{"unknown":42}');
  });
});
