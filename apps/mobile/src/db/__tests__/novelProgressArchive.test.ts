import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { applyPullChanges } from "../sync";
import { clearConnection, connectionSignal, saveConnection } from "../syncConnection";
import { HELD_LOCAL_PROGRESS_PREFIX, LOCAL_PROGRESS_PREFIX, saveLocalNovelProgress } from "../novelProgress";
import { listLocalPositionArchive, readLocalPositionArchive, type LocalPositionArchiveEntry } from "../novelProgressArchive";
import { novelDraftDestination } from "../../lib/sync/novelDraftDestination";

const P = "history-position-book", C = "reused-chapter", V = "removed-volume", NOW = 1766000000000;
const A = { baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "A",
  deviceId: "dev-a", platform: "android", instanceId: "instance-a", fingerprint: "01234567",
  tlsFingerprint: "a".repeat(64), pairedAt: "2026-12-25T00:00:00Z" };
const B = { ...A, serverName: "B", deviceId: "dev-b", instanceId: "instance-b", tlsFingerprint: "b".repeat(64) };
const aOrigin = novelDraftDestination(A)!, bOrigin = novelDraftDestination(B)!;
const key = (origin: string | null, project = P) => HELD_LOCAL_PROGRESS_PREFIX + JSON.stringify([origin, project]);

async function pair(meta: typeof A, volumeId: string | null = null) {
  await saveConnection({ token: "c".repeat(64), meta });
  await applyPullChanges([
    { entity: "novel_project", id: P, rev: 1, deleted: false, updated_at: NOW,
      fields: { name: meta.serverName + " mirror", status: "active", createdAt: NOW, updatedAt: NOW } },
    ...(volumeId ? [{ entity: "novel_volume" as const, id: volumeId, rev: 2, deleted: false, updated_at: NOW,
      fields: { projectId: P, title: "测试卷", sortOrder: 0, createdAt: NOW, updatedAt: NOW } }] : []),
    { entity: "novel_chapter", id: C, rev: 3, deleted: false, updated_at: NOW,
      fields: { projectId: P, volumeId, title: meta.serverName + " 当前章名", sortOrder: 0,
        content: "合成正文", createdAt: NOW, updatedAt: NOW, wordCount: 4 } },
  ]);
}
const position = (title: string, updatedAt = NOW, percent = 36) => ({ chapterId: C, chapterTitle: title,
  paragraphIndex: 7, mode: "read" as const, percent, updatedAt });
const select = (entry: LocalPositionArchiveEntry, sourceSignal = connectionSignal()) => ({
  slot: entry.slot, projectId: entry.projectId, destination: entry.destination, versionToken: entry.versionToken, sourceSignal,
});
async function state() {
  const db = getDatabase();
  return { kv: await db.getAllAsync("SELECT * FROM kv ORDER BY key"),
    outbox: await db.getAllAsync("SELECT * FROM outbox ORDER BY rowid"),
    chapters: await db.getAllAsync("SELECT * FROM novel_chapters ORDER BY id") };
}
beforeEach(async () => {
  if (process.env.TASK_DOCK_TEST_DB_FILE?.trim()) throw new Error("Unexpected non-isolated database path");
  await closeDatabase(); await openDatabase(); await clearConnection();
});
afterEach(async () => { await closeDatabase(); });

describe("历史接力位置——仅限真实本机最近和保留槽", () => {
  it("真实位置写入保留未知/A原始标题与百分比，B同ID不替换来源；目录状态仅对验证同源", async () => {
    await saveLocalNovelProgress(P, position("未归属历史", NOW, 9), null);
    await pair(A);
    await saveLocalNovelProgress(P, position("A 原来章名", NOW + 1, 39), aOrigin);
    await pair(B);
    await saveLocalNovelProgress(P, position("B 曾经章名", NOW + 2, 61), bOrigin);
    // This is a separate scoped queue-side value, not a local retained position.
    await setSetting("novel.progressByDestination.v1." + JSON.stringify([bOrigin, P]), JSON.stringify(position("不可当历史回执", NOW + 2)));
    const before = await state();
    const page = await listLocalPositionArchive();
    expect(page.entries).toHaveLength(3);
    expect(page.entries).toContainEqual(expect.objectContaining({ slot: "held-local", destination: null,
      chapterTitle: "未归属历史", percent: 9, visibility: "unknown-origin" }));
    const a = page.entries.find(e => e.destination === aOrigin)!;
    expect(a).toMatchObject({ slot: "held-local", chapterTitle: "A 原来章名", percent: 39, visibility: "other-or-unverified" });
    expect(page.entries).toContainEqual(expect.objectContaining({ slot: "recent-local", destination: bOrigin,
      chapterTitle: "B 曾经章名", percent: 61, visibility: "active-chapter" }));
    const detail = await readLocalPositionArchive(select(a, page.sourceSignal));
    expect(detail.status).toBe("ready");
    if (detail.status !== "ready") throw new Error("expected snapshot");
    const exported = JSON.parse(detail.exportText);
    expect(exported).toMatchObject({ format: "taskdock.local-novel-position.v1", slot: "held-local",
      projectId: P, destination: aOrigin, versionToken: a.versionToken, position: { chapterTitle: "A 原来章名", percent: 39 } });
    expect(detail.exportText).not.toContain("B 当前章名");
    expect(await state()).toEqual(before);
  });

  it("当前同源卷或项目退役后位置原样可读，但不再宣称活动；旧选择不能跨配对复用", async () => {
    await pair(A, V);
    await saveLocalNovelProgress(P, position("旧卷位置"), aOrigin);
    const page = await listLocalPositionArchive();
    const selection = select(page.entries[0]!, page.sourceSignal);
    expect(page.entries[0]).toMatchObject({ visibility: "active-chapter" });
    await applyPullChanges([{ entity: "novel_volume", id: V, rev: 8, deleted: true, updated_at: NOW + 9, fields: {} }]);
    expect(await readLocalPositionArchive(selection)).toMatchObject({ status: "ready", entry: { visibility: "not-active", chapterTitle: "旧卷位置" } });
    await applyPullChanges([{ entity: "novel_project", id: P, rev: 9, deleted: true, updated_at: NOW + 10, fields: {} }]);
    expect((await listLocalPositionArchive()).entries[0]).toMatchObject({ visibility: "not-active" });
    await pair(B);
    await expect(readLocalPositionArchive(selection)).rejects.toThrow("配对已变化");
    expect((await listLocalPositionArchive()).entries[0]).toMatchObject({ destination: aOrigin, visibility: "other-or-unverified" });
  });

  it("拒绝重复/矛盾源、损坏和超限行；分页可到末页，复制完整原始数值，不接触其他KV", async () => {
    const base = JSON.stringify(position("准确历史"));
    const exact = base.slice(0, -1) + ',"future":9007199254740993}';
    await setSetting(LOCAL_PROGRESS_PREFIX + P, exact);
    await setSetting(key(bOrigin), JSON.stringify({ ...position("错误归属"), destination: aOrigin }));
    await setSetting(key(null, "duplicate"), base.slice(0, -1) + ',"chapterId":"other"}');
    await setSetting(LOCAL_PROGRESS_PREFIX + "invalid", "{broken-json");
    await setSetting(LOCAL_PROGRESS_PREFIX + "oversize", JSON.stringify({ ...position("过大"), future: "a".repeat(270000) }));
    await setSetting("other.position.private", base);
    const before = await state();
    let offset: number | null = 0;
    let unreadable = 0, entries: LocalPositionArchiveEntry[] = [], pages = 0;
    while (offset !== null && pages++ < 10) {
      const page = await listLocalPositionArchive(2, offset);
      unreadable += page.unreadableCount; entries.push(...page.entries); offset = page.nextOffset;
    }
    expect(offset).toBeNull(); expect(entries).toHaveLength(1); expect(unreadable).toBe(4);
    const detail = await readLocalPositionArchive(select(entries[0]!));
    expect(detail).toMatchObject({ status: "ready" });
    if (detail.status !== "ready") throw new Error("expected exact original");
    expect(detail.exportText).toContain('"future":9007199254740993');
    expect(await getSetting(LOCAL_PROGRESS_PREFIX + P)).toBe(exact);
    expect(await state()).toEqual(before);
    await expect(listLocalPositionArchive(101, 0)).rejects.toThrow();
    await expect(listLocalPositionArchive(2, -1)).rejects.toThrow();
  });

  it("同一原槽新版不能被旧快照复制，未知历史不能以当前来源身份读取", async () => {
    await saveLocalNovelProgress(P, position("第一版"));
    const page = await listLocalPositionArchive();
    const stale = select(page.entries[0]!, page.sourceSignal);
    expect(await readLocalPositionArchive({ ...stale, destination: aOrigin })).toMatchObject({ status: "changed" });
    await saveLocalNovelProgress(P, position("第二版", NOW + 1));
    expect(await readLocalPositionArchive(stale)).toMatchObject({ status: "changed" });
    await setSetting(LOCAL_PROGRESS_PREFIX + P, "{invalid");
    expect(await readLocalPositionArchive(stale)).toMatchObject({ status: "unreadable" });
  });
});
