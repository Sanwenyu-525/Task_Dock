import { beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, openDatabase } from "../database";
import {
  buildPendingOps,
  countPendingSyncOps,
  queueNovelProgressSync,
  settlePush,
} from "../sync";
import {
  getLocalNovelProgress,
  getNovelDailyWords,
  recordNovelDailyWordsDelta,
  reportNovelProgress,
} from "../novelProgress";
import { getNovelDailyGoalView } from "../novelDailyGoal";

const now = new Date(2026, 11, 24, 15, 42, 0).getTime();
const progressInput = {
  projectId: "p1",
  chapterId: "c2",
  chapterTitle: "退潮后的航线",
  paragraphIndex: 2,
  mode: "read" as const,
  percent: 36,
  day: "2026-12-24",
  todayWords: 650,
  updatedAt: now,
};

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
});

describe("novel_progress KV 与每日字数", () => {
  it("保存并读回本机进度", async () => {
    await reportNovelProgress("p1", {
      chapterId: progressInput.chapterId,
      chapterTitle: progressInput.chapterTitle,
      paragraphIndex: progressInput.paragraphIndex,
      mode: progressInput.mode,
      percent: progressInput.percent,
      now,
    });

    const local = await getLocalNovelProgress("p1");
    expect(local).toMatchObject({
      chapterId: "c2",
      chapterTitle: "退潮后的航线",
      paragraphIndex: 2,
      mode: "read",
      percent: 36,
      updatedAt: now,
    });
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
    const db = (await import("../database")).getDatabase();
    await db.runAsync(
      `INSERT INTO novel_companion_snapshots (project_id, payload, generated_at)
       VALUES (?, ?, ?)`,
      [
        "p1",
        JSON.stringify({
          dailyGoal: {
            date: "2026-12-24",
            target: 1000,
            todayWords: { computer: 620, phone: 230 },
          },
        }),
        now,
      ],
    );
    await recordNovelDailyWordsDelta("p1", 320, now);

    const view = await getNovelDailyGoalView("p1", now);
    expect(view).not.toBeNull();
    expect(view?.target).toBe(1000);
    expect(view?.todayWords).toMatchObject({ computer: 620, phone: 320, total: 940 });
    expect(view?.localPhoneWords).toBe(320);
    expect(view?.snapshotGeneratedAt).toBe(now);

    expect(await getNovelDailyGoalView("missing", now)).toBeNull();
  });

  it("reportNovelProgress 离线也只写 KV/outbox，不访问网络", async () => {
    await reportNovelProgress("p1", {
      chapterId: "c2",
      chapterTitle: "退潮后的航线",
      paragraphIndex: 2,
      mode: "edit",
      percent: 40,
      now,
    });

    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      entity: "novel_progress",
      targetId: "p1",
      op: {
        entity: "novel_progress",
        id: "p1",
        base_rev: 0,
        patch: {
          projectId: "p1",
          chapterId: "c2",
          chapterTitle: "退潮后的航线",
          paragraphIndex: 2,
          mode: "edit",
          percent: 40,
          day: "2026-12-24",
          todayWords: 0,
          updatedAt: now,
        },
      },
    });
  });
});

describe("novel_progress outbox 合并与 ack 清理", () => {
  it("同一 projectId 多次更新只保留最新完整 payload", async () => {
    await queueNovelProgressSync({ ...progressInput, paragraphIndex: 1, percent: 20 });
    await queueNovelProgressSync({ ...progressInput, paragraphIndex: 3, percent: 52, todayWords: 720 });

    expect(await countPendingSyncOps()).toBe(1);
    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].entity).toBe("novel_progress");
    expect(ops[0].targetId).toBe("p1");
    expect(ops[0].op.patch).toMatchObject({
      paragraphIndex: 3,
      percent: 52,
      todayWords: 720,
      updatedAt: now,
    });
  });

  it("push ack 后按 target 清理；失败行保留", async () => {
    await queueNovelProgressSync(progressInput);
    let ops = await buildPendingOps();
    expect(ops).toHaveLength(1);

    await settlePush({ ack: [ops[0].op.op_id], conflicts: [] }, ops);
    expect(await countPendingSyncOps()).toBe(0);

    await queueNovelProgressSync(progressInput);
    ops = await buildPendingOps();
    await settlePush(
      {
        ack: [],
        conflicts: [
          {
            op_id: ops[0].op.op_id,
            reason: "revision_mismatch",
            server_record: null,
          },
        ],
      },
      ops,
    );
    expect(await buildPendingOps()).toHaveLength(0);
    const db = (await import("../database")).getDatabase();
    const row = await db.getFirstAsync<{ state: string }>(
      "SELECT state FROM outbox WHERE entity = 'novel_progress'",
    );
    expect(row?.state).toBe("conflict");
  });

  it("损坏的 novel_progress payload 不影响其他实体", async () => {
    const db = (await import("../database")).getDatabase();
    await db.runAsync(
      `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at, state)
       VALUES ('bad-progress', 'novel_progress', 'p1', 0, ?, 1, 'pending')`,
      [JSON.stringify({ type: "create", patch: { projectId: "p1", chapterId: "c1" } })],
    );
    await queueNovelProgressSync({
      ...progressInput,
      projectId: "p2",
      chapterId: "c2",
    });

    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].targetId).toBe("p2");
  });
});
