// R15: search source boundaries on the real SQLite test harness, not a user's DB.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, openDatabase } from "../database";
import { setSetting } from "../kv";
import { getNovelChapter, searchNovels } from "../novels";
import { applyPullChanges, resetSyncState } from "../sync";
import { clearConnection, connectionSignal, saveConnection, withLocalConnectionQueue } from "../syncConnection";
import { NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination } from "../../lib/sync/novelDraftDestination";

const p = "search-book-shared";
const c = "search-chapter-shared";
const at = 1766000000000;
const query = "shared-needle";
const A = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "A",
  deviceId: "dev-a", platform: "android", instanceId: "instance-a", fingerprint: "01234567",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-25T00:00:00Z",
};
const B = { ...A, serverName: "B", deviceId: "dev-b", instanceId: "instance-b", tlsFingerprint: "d".repeat(64) };

async function populate(label: string): Promise<void> {
  const result = await applyPullChanges([
    { entity: "novel_project", id: p, rev: 1, deleted: false, updated_at: at,
      fields: { name: label + " book", status: "active", createdAt: at, updatedAt: at } },
    { entity: "novel_chapter", id: c, rev: 2, deleted: false, updated_at: at,
      fields: { projectId: p, title: label + " chapter", content: label + " " + query,
        wordCount: 20, sortOrder: 0, createdAt: at, updatedAt: at } },
  ]);
  expect(result.applied).toBe(2);
}

async function pair(meta: typeof A) {
  await saveConnection({ token: "a".repeat(64), meta });
  await populate(meta.serverName + "-only");
}

// The deliberately structural options variable also typechecks before R15,
// when the API accepts only scope/maxRows and ignores a requested source.
function options(signal = connectionSignal(), scoped = true) {
  return { scopeProjectId: scoped ? p : null, signal };
}
function snippets(result: Awaited<ReturnType<typeof searchNovels>>) {
  return result.groups.flatMap(group => group.rows).map(row => row.snippet).join(" ");
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
});
afterEach(async () => { await closeDatabase(); });

describe("R15 小说搜索来源租约", () => {
  it("拒绝 A 已失效来源的同 ID 搜索；只允许 B 当前来源读取 B", async () => {
    await pair(A);
    const fromA = options();
    expect(snippets(await searchNovels(query, fromA))).toContain("A-only");
    await pair(B);
    expect(fromA.signal.aborted).toBe(true);
    expect((await getNovelChapter(c))?.content).toBe("B-only " + query);

    await expect(searchNovels(query, fromA)).rejects.toMatchObject({ kind: "validation", code: "cancelled" });
    const result = await searchNovels(query, options());
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].rows[0].chapterId).toBe(c);
    expect(snippets(result)).toContain("B-only");
    expect(snippets(result)).not.toContain("A-only");
  });

  it("来源切换已开始但尚未提交时，新查询不能提前读取仍在数据库中的 A 副本", async () => {
    await pair(A);
    const gate = deferred();
    const started = deferred();
    const held = withLocalConnectionQueue(async () => { started.resolve(); await gate.promise; });
    await started.promise;
    const oldSignal = connectionSignal();
    const changing = saveConnection({ token: "a".repeat(64), meta: B });
    const newSignal = connectionSignal();
    // Pair is queued behind the test barrier, but its signal is already new.
    const pending = searchNovels(query, options(newSignal, false));
    // Allow the unlocked baseline's in-memory SQL reads to settle; the assertion
    // concerns returned contents only, not the amount of time spent waiting.
    let result: Awaited<ReturnType<typeof searchNovels>>;
    try {
      expect(oldSignal.aborted).toBe(true);
      expect(newSignal).not.toBe(oldSignal);
      await new Promise(resolve => setTimeout(resolve, 0));
    } finally {
      gate.resolve();
      await held;
      await changing;
      result = await pending;
    }
    expect(result!.total).toBe(0);
    await populate("B-only");
    expect(snippets(await searchNovels(query, options(newSignal, false)))).toContain("B-only");
  });

  it("已提交配对与镜像标识不一致不能冒充有效的空结果或正文", async () => {
    await pair(A);
    // Isolated fixture represents a surviving stale mirror marker with valid
    // connection metadata. Global search must validate source even without ID.
    await setSetting(NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination(B)!);
    await expect(searchNovels(query, options(undefined, false))).rejects.toMatchObject({ kind: "storage" });
    await expect(searchNovels(query, options())).rejects.toMatchObject({ kind: "storage" });
  });

  it("配对元数据移除但镜像仍残留时不冒充本机数据；真实未配对本机可读", async () => {
    await pair(A);
    // This is the intermediate persistent state if an unpair reset is interrupted.
    await clearConnection();
    await expect(searchNovels(query, options(undefined, false))).rejects.toMatchObject({ kind: "storage" });
    await resetSyncState();
    await populate("local-only");
    expect(snippets(await searchNovels(query, options(undefined, false)))).toContain("local-only");
  });

  it("有效来源的不存在范围仍为真实空结果，不被视作未核验来源", async () => {
    await pair(A);
    const result = await searchNovels(query, { ...options(), scopeProjectId: "missing-book" });
    expect(result.total).toBe(0);
    expect(result.groups).toEqual([]);
  });
});
