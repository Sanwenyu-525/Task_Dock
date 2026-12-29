import { beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { buildPendingOps, countPendingSyncOps, queueNovelProgressSync, settlePush } from "../sync";
import {
  captureNovelProgressPermit,
  getLocalNovelProgress,
  getNovelDailyWords,
  getNovelDailyWordsForCurrentMirror,
  getNovelProgressForCurrentMirror,
  recordNovelDailyWordsDelta,
  reportNovelProgress,
  type NovelProgressPermit,
} from "../novelProgress";
import { getNovelDailyGoalView } from "../novelDailyGoal";
import { connectionSignal, saveConnection } from "../syncConnection";
import { setSetting } from "../kv";
import { getLocalDataRevision, subscribeLocalChange, subscribeLocalSyncPending } from "../../lib/sync/localChange";
import { novelDraftDestination } from "../../lib/sync/novelDraftDestination";

const now = new Date(2026, 11, 24, 15, 42, 0).getTime();
const progressInput = {
  projectId: "p1", chapterId: "c2", chapterTitle: "退潮后的航线",
  paragraphIndex: 2, mode: "read" as const, percent: 36, day: "2026-12-24", updatedAt: now,
};
const A = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822,
  serverName: "A", deviceId: "device-a", platform: "android", instanceId: "instance-a",
  fingerprint: "01234567", tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-24T00:00:00Z",
};
const B = { ...A, serverName: "B", deviceId: "device-b", instanceId: "instance-b", tlsFingerprint: "d".repeat(64) };

async function seed(projectId = "p1", chapterId = "c2", title = progressInput.chapterTitle, status = "active", chapterProject = projectId) {
  const db = getDatabase();
  await db.runAsync("INSERT OR REPLACE INTO novel_projects(id,name,status,created_at,updated_at) VALUES(?,'书',?,1,1)", [projectId, status]);
  await db.runAsync("INSERT OR REPLACE INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,'正文',1,1)", [chapterId, chapterProject, title]);
}

async function pair(meta = A, title = progressInput.chapterTitle): Promise<NovelProgressPermit> {
  await saveConnection({ token: "a".repeat(64), meta }); await seed("p1", "c2", title);
  const permit = await captureNovelProgressPermit(connectionSignal());
  if (!permit) throw new Error("fresh scope required");
  return permit;
}

async function report(permit?: NovelProgressPermit | null, overrides: Partial<Parameters<typeof reportNovelProgress>[1]> = {}) {
  await reportNovelProgress("p1", {
    chapterId: "c2", chapterTitle: "退潮后的航线", paragraphIndex: 2, mode: "read", percent: 36, now, ...overrides,
  }, permit);
}

async function scopeWords(words: number, permit: NovelProgressPermit) {
  await recordNovelDailyWordsDelta("p1", words, now, { permit, chapterId: "c2" });
}

async function rows() {
  return getDatabase().getAllAsync<{ op_id: string; state: string; payload: string }>(
    "SELECT op_id,state,payload FROM outbox WHERE entity='novel_progress' ORDER BY rowid",
  );
}

beforeEach(async () => { await closeDatabase(); await openDatabase(); });

describe("novel_progress KV 与每日字数", () => {
  it("未配对时保存并读回本机进度，不填未经授权的 outbox", async () => {
    await report();
    expect(await getLocalNovelProgress("p1")).toMatchObject({
      chapterId: "c2", chapterTitle: "退潮后的航线", paragraphIndex: 2, mode: "read", percent: 36, updatedAt: now,
    });
    expect(await rows()).toEqual([]);
  });

  it("only actual committed current-source transport rows wake delivery, never the UI revision",async()=>{
    const permit=await pair(),revision=getLocalDataRevision();
    const observed:Array<ReturnType<typeof rows>>=[];
    let localChanged=0;
    const stop=subscribeLocalSyncPending(()=>observed.push(rows()));
    const stopLocal=subscribeLocalChange(()=>{localChanged++;});
    try {
      await report(permit);
      expect(observed).toHaveLength(1);
      expect(await observed[0]).toEqual(await rows());
      expect((await observed[0])).toMatchObject([{state:"pending"}]);
      const committed=await rows();
      await report(permit,{percent:10,now:now-1}); // protected newer
      await report(null,{percent:20,now:now+1}); // private local-only
      await report(permit,{chapterId:"missing",now:now+2}); // invalid scope
      expect(observed).toHaveLength(1);
      expect(await rows()).toEqual(committed);

      await getDatabase().execAsync("CREATE TRIGGER fail_progress_signal BEFORE INSERT ON outbox WHEN NEW.entity='novel_progress' BEGIN SELECT RAISE(ABORT,'write failure'); END");
      try{await expect(report(permit,{percent:90,now:now+3})).rejects.toMatchObject({code:"novel_progress_queue_failed"});}
      finally{await getDatabase().execAsync("DROP TRIGGER fail_progress_signal");}
      expect(observed).toHaveLength(1);
      expect(await rows()).toEqual(committed);
      await pair(B);
      await report(permit,{now:now+4}); // expired pairing cannot wake new peer
      expect(observed).toHaveLength(1);
      expect(await rows()).toMatchObject([{state:"held"}]);
      expect(getLocalDataRevision()).toBe(revision);
      expect(localChanged).toBe(0);
    }finally{stop();stopLocal();}
  });

  it("同天累计字数，跨天读取与累计都归零", async () => {
    await recordNovelDailyWordsDelta("p1", 120, now);
    await recordNovelDailyWordsDelta("p1", 80, now);
    expect(await getNovelDailyWords("p1", now)).toBe(200);
    const nextDay = now + 86_400_000;
    expect(await getNovelDailyWords("p1", nextDay)).toBe(0);
    expect(await recordNovelDailyWordsDelta("p1", 50, nextDay)).toBe(50);
    expect(await getNovelDailyWords("p1", nextDay)).toBe(50);
  });

  it("每日目标聚合：同天手机字数取 max，无快照且无本地字数时为空", async () => {
    const db = getDatabase();
    await db.runAsync("INSERT INTO novel_companion_snapshots(project_id,payload,generated_at) VALUES(?,?,?)", [
      "p1", JSON.stringify({ dailyGoal: { date: "2026-12-24", target: 1000, todayWords: { computer: 620, phone: 230 } } }), now,
    ]);
    await recordNovelDailyWordsDelta("p1", 320, now);
    const view = await getNovelDailyGoalView("p1", now);
    expect(view).not.toBeNull();
    expect(view?.target).toBe(1000);
    expect(view?.todayWords).toMatchObject({ computer: 620, phone: 320, total: 940 });
    expect(view?.localPhoneWords).toBe(320);
    expect(view?.snapshotGeneratedAt).toBe(now);
    expect(await getNovelDailyGoalView("missing", now)).toBeNull();
  });

  it("同一已配对真实范围离线只写 KV/outbox；上传实际镜像标题而非本机草稿标题", async () => {
    const permit = await pair();
    await report(permit, { mode: "edit", percent: 40, chapterTitle: "不应上传的本机旧标题" });
    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ entity: "novel_progress", targetId: "p1", op: {
      entity: "novel_progress", id: "p1", base_rev: 0, patch: { projectId: "p1", chapterId: "c2",
        chapterTitle: progressInput.chapterTitle, paragraphIndex: 2, mode: "edit", percent: 40,
        day: "2026-12-24", todayWords: 0, updatedAt: now },
    } });
    expect(ops[0].op.patch).not.toHaveProperty("destination");
    expect((await getLocalNovelProgress("p1"))?.chapterTitle).toBe("不应上传的本机旧标题");
    expect((await getNovelProgressForCurrentMirror("p1"))?.chapterTitle).toBe(progressInput.chapterTitle);
  });
});

describe("novel_progress outbox 合并与 ack 清理", () => {
  it("同一真实 projectId 多次更新保留最新完整 payload，scope字数随最新快照", async () => {
    const permit = await pair();
    await scopeWords(650, permit);
    await queueNovelProgressSync({ ...progressInput, paragraphIndex: 1, percent: 20 }, permit);
    await scopeWords(70, permit);
    await queueNovelProgressSync({ ...progressInput, paragraphIndex: 3, percent: 52 }, permit);
    expect(await countPendingSyncOps()).toBe(1);
    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].entity).toBe("novel_progress");
    expect(ops[0].targetId).toBe("p1");
    expect(ops[0].op.patch).toMatchObject({ paragraphIndex: 3, percent: 52, todayWords: 720, updatedAt: now });
  });

  it("push ack 按当前 op_id 清理；冲突行保留", async () => {
    const permit = await pair();
    await queueNovelProgressSync(progressInput, permit);
    let ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    await settlePush({ ack: [ops[0].op.op_id], conflicts: [] }, ops);
    expect(await countPendingSyncOps()).toBe(0);
    await queueNovelProgressSync(progressInput, permit);
    ops = await buildPendingOps();
    await settlePush({ ack: [], conflicts: [{ op_id: ops[0].op.op_id, reason: "revision_mismatch", server_record: null }] }, ops);
    expect(await buildPendingOps()).toHaveLength(0);
    expect((await rows())[0].state).toBe("conflict");
  });

  it("损坏或未授权的 legacy payload 不上传，不影响其他正常作品", async () => {
    const permit = await pair();
    const destination = novelDraftDestination(permit.connection);
    for (const [id, payload] of [
      ["bad-progress-legacy", { type: "create", patch: { projectId: "p1", chapterId: "c1" } }],
      ["bad-progress-known", { type: "create", destination, patch: { projectId: "p1", chapterId: "c1" } }],
    ] as const) {
      await getDatabase().runAsync(
        "INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at,state) VALUES(?,'novel_progress','p1',0,?,1,'pending')",
        [id, JSON.stringify(payload)],
      );
    }
    await seed("p2", "c3", progressInput.chapterTitle);
    await queueNovelProgressSync({ ...progressInput, projectId: "p2", chapterId: "c3" }, permit);
    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1); expect(ops[0].targetId).toBe("p2");
    expect(await countPendingSyncOps()).toBe(1);
  });

  it("A待发送快照换B同ID永久held，未绑定旧快照从不发，B新阅读不携旧总量/标题", async () => {
    // Unknown legacy local position must survive reinitialization and new target.
    await report(null, { chapterTitle: "历史未归属旧标题", percent: 75 });
    const a = await pair(A, "A 原稿");
    await recordNovelDailyWordsDelta("p1", 500, now);
    await scopeWords(120, a);
    await report(a);
    const first = (await rows())[0];
    const legacy = JSON.stringify({ type: "create", patch: { ...progressInput, chapterTitle: "旧私人标题", todayWords: 500 } });
    await getDatabase().runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at) VALUES('legacy-progress','novel_progress','p1',0,?,1)", [legacy]);
    const b = await pair(B, "B 实际章节");
    expect(await buildPendingOps()).toEqual([]);
    expect(await countPendingSyncOps()).toBe(0);
    expect(await rows()).toContainEqual({ ...first, state: "held" });
    expect(await rows()).toContainEqual({ op_id: "legacy-progress", payload: legacy, state: "held" });
    expect(await getNovelDailyWords("p1", now)).toBe(620);
    expect(await getNovelDailyWordsForCurrentMirror("p1", now)).toBe(0);
    expect(await getNovelProgressForCurrentMirror("p1")).toBeNull();
    // Delayed A report still saves local, but cannot enqueue or create B state.
    await report(a, { chapterTitle: "A迟到", now: now + 1 });
    await recordNovelDailyWordsDelta("p1", 80, now, { permit: a, chapterId: "c2" });
    expect((await getLocalNovelProgress("p1"))?.chapterTitle).toBe("A迟到");
    expect(await getNovelDailyWords("p1", now)).toBe(700);
    expect(await getNovelDailyWordsForCurrentMirror("p1", now)).toBe(0);
    expect(await buildPendingOps()).toEqual([]);
    await report(b, { chapterTitle: "A title must not leak", now: now + 2 });
    expect((await buildPendingOps())[0].op.patch).toMatchObject({ chapterTitle: "B 实际章节", todayWords: 0 });
    await scopeWords(33, b);
    await report(b, { now: now + 3 });
    expect((await buildPendingOps())[0].op.patch.todayWords).toBe(33);
    expect(await getNovelDailyWordsForCurrentMirror("p1", now)).toBe(33);
    expect(await rows()).toContainEqual({ ...first, state: "held" });
    const held = await getDatabase().getAllAsync<{ value: string }>(
      "SELECT value FROM kv WHERE key LIKE 'novel.localProgressHeld.v1.%'",
    );
    expect(held.some((item) => JSON.parse(item.value).chapterTitle === "历史未归属旧标题")).toBe(true);
    expect(held.some((item) => JSON.parse(item.value).chapterTitle === "A迟到")).toBe(true);
  });

  it("同授权仅换IP保留原op；A→B→A不自动复活旧op", async () => {
    const a = await pair(); await report(a);
    const old = (await buildPendingOps())[0].op.op_id;
    await saveConnection({ token: "a".repeat(64), meta: { ...A, baseUrl: "https://192.0.2.99:47822", host: "192.0.2.99" } });
    expect((await buildPendingOps())[0].op.op_id).toBe(old);
    await pair(B); await pair(A);
    expect(await buildPendingOps()).toEqual([]);
    expect((await rows())[0].state).toBe("held");
  });

  it("归档/错章/未知镜像不写新outbox或scope状态", async () => {
    const permit = await pair(); await report(permit);
    const original = await rows();
    await seed("p1", "c2", "章", "archived");
    await report(permit, { now: now + 100 });
    await seed("p1", "c2", "章", "active", "foreign");
    await report(permit, { now: now + 101 });
    await seed("p1", "c2");
    await setSetting("novel.mirrorDestination.v1", "");
    expect(await captureNovelProgressPermit()).toBeNull();
    await report(permit, { now: now + 102 });
    expect(await rows()).toEqual(original);
    expect(await getNovelProgressForCurrentMirror("p1")).toBeNull();
  });

  it("注入队列写失败则回滚scope读回和旧op；旧本机原始数据仍保留，迟到旧位置不覆盖新位置", async () => {
    const permit = await pair();
    await report(permit);
    const original = await rows();
    const scoped = await getNovelProgressForCurrentMirror("p1");
    await getDatabase().execAsync("CREATE TRIGGER fail_progress BEFORE INSERT ON outbox WHEN NEW.entity='novel_progress' BEGIN SELECT RAISE(ABORT,'write failure'); END");
    await expect(report(permit, { percent: 80, now: now + 200 })).rejects.toThrow("write failure");
    expect(await rows()).toEqual(original);
    expect(await getNovelProgressForCurrentMirror("p1")).toEqual(scoped);
    expect((await getLocalNovelProgress("p1"))?.percent).toBe(80);
    await getDatabase().execAsync("DROP TRIGGER fail_progress");
    await report(permit, { percent: 70, now: now + 300 });
    await report(permit, { percent: 5, now: now + 250 });
    expect((await getNovelProgressForCurrentMirror("p1"))?.percent).toBe(70);
    expect((await buildPendingOps())[0].op.patch.percent).toBe(70);
  });
});
