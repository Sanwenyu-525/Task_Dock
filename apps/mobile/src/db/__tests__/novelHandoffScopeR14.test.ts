// R14：真实隔离 SQLite / 配对切换 / 真实一次性 handoff store。
// A 的空章不消费目标 → 真实 A→B 重配（同 ID、不同正文）→ B 不能消费 A 的旧目标；
// 同一仍有效来源的延迟选择只消费一次，不匹配章节不抢目标。
import { beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { connectionSignal, saveConnection } from "../syncConnection";
import { applyPullChanges } from "../sync";
import { getNovelChapter } from "../novels";
import { readNovelShelfCompanionForCurrentMirror } from "../novelDailyGoal";
import { splitNovelParagraphs } from "../../lib/novelFormat";
import {
  clearPendingHandoffTargets,
  consumePendingHandoffTarget,
  peekPendingHandoffTarget,
  setPendingHandoffTarget,
  type PendingHandoffTarget,
} from "../../lib/novelHandoffLaunch";

const p = "book-shared-example";
const c = "chapter-shared-example";
const AT = 1766000000000;
const A = { baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "A",
  deviceId: "dev-a", platform: "android", instanceId: "instance-a", fingerprint: "01234567",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-25T00:00:00Z" };
const B = { ...A, serverName: "B", deviceId: "dev-b", instanceId: "instance-b", tlsFingerprint: "d".repeat(64) };

async function pair(meta: typeof A, content: string, includeHandoff = false) {
  await saveConnection({ token: "a".repeat(64), meta });
  const changes = [
    { entity: "novel_project" as const, id: p, rev: 1, deleted: false, updated_at: AT,
      fields: { name: meta.serverName + "不同作品", status: "active", createdAt: AT, updatedAt: AT } },
    { entity: "novel_chapter" as const, id: c, rev: 2, deleted: false, updated_at: AT,
      fields: { projectId: p, title: meta.serverName + "章", content, wordCount: content.length, sortOrder: 0, createdAt: AT, updatedAt: AT } },
  ];
  expect((await applyPullChanges(changes)).applied).toBe(2);
  if (includeHandoff) {
    expect((await applyPullChanges([
      { entity: "novel_companion", id: p, rev: 3, deleted: false, updated_at: AT,
        fields: { payload: JSON.stringify({ projectId: p, handoff: { computer: {
          chapterId: c, chapterTitle: meta.serverName + "章", paragraphIndex: 2, mode: "read", percent: 75, updatedAt: AT,
        } } }), generatedAt: AT } },
    ])).applied).toBe(1);
  }
}

async function actualCardTarget(): Promise<PendingHandoffTarget> {
  const read = await readNovelShelfCompanionForCurrentMirror(p, AT);
  expect(read.status).toBe("ready");
  if (read.status !== "ready" || read.handoff.status !== "ready" ||
      read.localProgress.status !== "ready" || !read.handoff.value.handoff.computer) {
    throw Error("fixture actual verified card target");
  }
  const progress = read.handoff.value.handoff.computer;
  // 书架在 nav.push 前把这次严格读取的来源与展示位置映射成同一目标。
  const target: PendingHandoffTarget = {
    projectId: p, chapterId: progress.chapterId, paragraphIndex: progress.paragraphIndex,
    mode: progress.mode, source: "computer",
  };
  expect(await getNovelChapter(target.chapterId)).toMatchObject({ projectId: p, id: c });
  return target;
}

beforeEach(async () => {
  clearPendingHandoffTargets();
  await closeDatabase();
  await openDatabase();
});

describe("R14 废弃的一次性 handoff 目标来源范围（真实 store + SQLite）", () => {
  it("A 空章未消费目标；真实 A→B 重配后 B 同 ID 正文不能认领旧目标", async () => {
    await pair(A, "", true);
    const old = connectionSignal();
    const target = await actualCardTarget();
    expect(target).toMatchObject({ source: "computer", paragraphIndex: 2 });
    setPendingHandoffTarget(target, old);
    // Reader 的实际空章守卫使其不消费；返回仍然可能。
    expect(splitNovelParagraphs((await getNovelChapter(c))!.content)).toHaveLength(0);
    expect(peekPendingHandoffTarget(p, c, old)).toEqual(target);
    await pair(B, "B第一段\nB第二段\nB第三段");
    expect(old.aborted).toBe(true);
    expect(await getNovelChapter(c)).toMatchObject({ title: "B章", content: "B第一段\nB第二段\nB第三段" });
    expect((await getDatabase().getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM novel_companion_snapshots"))?.n).toBe(0);
    const late = consumePendingHandoffTarget(p, c, connectionSignal(), "read");
    expect(late).toBeNull();
    // 失效旧目标已被清除。
    expect(peekPendingHandoffTarget(p, c)).toBeNull();
  });

  it("同一仍有效来源的延迟选择只消费一次；不匹配章节不抢目标", async () => {
    await pair(A, "A第一段\nA第二段\nA第三段", true);
    const old = connectionSignal();
    const target = await actualCardTarget();
    setPendingHandoffTarget(target, old);
    expect(consumePendingHandoffTarget(p, "not-selected-chapter", old, "read")).toBeNull();
    expect(old.aborted).toBe(false);
    expect(consumePendingHandoffTarget(p, c, old, "read")).toEqual(target);
    expect(consumePendingHandoffTarget(p, c, old, "read")).toBeNull();
  });
});