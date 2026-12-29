// R17: scope-gated chapter reads on the real isolated SQLite mirror.
// No user database, network, or simulated storage; the raw row from an
// out-of-order page must survive without being exposed as a visible chapter.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Change } from "../../lib/sync/protocol";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getNovelChapter, listNovelChapters } from "../novels";
import { applyPullChanges } from "../sync";
import { connectionSignal, saveConnection } from "../syncConnection";

const p = "chapter-book-shared";
const c = "chapter-id-shared";
const v = "volume-id-shared";
const at = 1766000000000;
const A = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "A",
  deviceId: "dev-a", platform: "android", instanceId: "instance-a", fingerprint: "01234567",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-25T00:00:00Z",
};
const B = { ...A, serverName: "B", deviceId: "dev-b", instanceId: "instance-b", tlsFingerprint: "d".repeat(64) };

const project = (id = p): Change => ({
  entity: "novel_project", id, rev: 1, deleted: false, updated_at: at,
  fields: { name: id, status: "active", createdAt: at, updatedAt: at },
});
const volume = (rev = 2): Change => ({
  entity: "novel_volume", id: v, rev, deleted: false, updated_at: at,
  fields: { projectId: p, title: "第一卷", sortOrder: 0, createdAt: at, updatedAt: at },
});
const chapter = (text: string): Change => ({
  entity: "novel_chapter", id: c, rev: 3, deleted: false, updated_at: at,
  fields: { projectId: p, volumeId: v, title: text + " chapter", content: text,
    wordCount: text.length, sortOrder: 0, createdAt: at, updatedAt: at },
});

async function pair(meta: typeof A) {
  await saveConnection({ token: "a".repeat(64), meta });
}
async function seed(meta: typeof A) {
  await pair(meta);
  expect((await applyPullChanges([project(), volume(), chapter(meta.serverName + "-only")])).applied).toBe(3);
}

// Proposed product-read contract. Baseline accepts the extra JS argument but
// ignores it; the cast is temporary and no production source is mocked.
type ScopedRead = (chapterId: string, scope: { projectId: string; signal: AbortSignal }) =>
  ReturnType<typeof getNovelChapter>;
const readVisibleChapter = getNovelChapter as ScopedRead;
function scope(projectId = p, signal = connectionSignal()) { return { projectId, signal }; }

beforeEach(async () => { await closeDatabase(); await openDatabase(); });
afterEach(async () => { await closeDatabase(); });

describe("R17 正文查询与目录可见性/来源一致", () => {
  it("卷墓碑后正文不可被旧入口直读；真实存储行保留且卷恢复后可重新读取", async () => {
    await seed(A);
    expect((await readVisibleChapter(c, scope()))?.content).toBe("A-only");
    expect((await applyPullChanges([{ ...volume(4), deleted: true, fields: {} }])).deleted).toBe(1);
    expect(await listNovelChapters(p)).toEqual([]);
    const row = await getDatabase().getFirstAsync<{ deleted_at: number | null; content: string }>(
      "SELECT deleted_at, content FROM novel_chapters WHERE id=?", [c],
    );
    expect(row).toMatchObject({ deleted_at: null, content: "A-only" });
    expect(await readVisibleChapter(c, scope())).toBeNull();
    expect((await applyPullChanges([volume(5)])).applied).toBe(1);
    expect(await listNovelChapters(p)).toHaveLength(1);
    expect((await readVisibleChapter(c, scope()))?.content).toBe("A-only");
  });

  it("乱序章节先落库但父级未到时不可见；项目/卷补齐后能读取原文", async () => {
    await pair(A);
    expect((await applyPullChanges([chapter("orphan-preserved")])).applied).toBe(1);
    // Keep the existing low-level storage/diagnostic contract: the staged row
    // survives. Only explicit project-bound product reads are invisible.
    expect((await getNovelChapter(c))?.content).toBe("orphan-preserved");
    expect(await readVisibleChapter(c, scope())).toBeNull();
    await applyPullChanges([project()]);
    expect(await readVisibleChapter(c, scope())).toBeNull();
    await applyPullChanges([volume()]);
    expect((await readVisibleChapter(c, scope()))?.content).toBe("orphan-preserved");
  });

  it("错误作品范围不能直接按章节 ID 读其他书正文", async () => {
    await seed(A);
    await applyPullChanges([project("other-book")]);
    expect(await readVisibleChapter(c, scope("other-book"))).toBeNull();
    expect((await readVisibleChapter(c, scope()))?.projectId).toBe(p);
  });

  it("A 的旧读取租约不能认领 B 同项目/章/卷 ID 的正文", async () => {
    await seed(A);
    const fromA = scope();
    expect((await readVisibleChapter(c, fromA))?.content).toBe("A-only");
    await seed(B);
    expect(fromA.signal.aborted).toBe(true);
    expect((await readVisibleChapter(c, scope()))?.content).toBe("B-only");
    await expect(readVisibleChapter(c, fromA)).rejects.toMatchObject({ kind: "validation", code: "cancelled" });
  });
});
