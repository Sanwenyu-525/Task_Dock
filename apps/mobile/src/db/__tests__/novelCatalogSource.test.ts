// Source and visibility are properties of a committed catalogue, not of an
// unbound project ID. Use the existing isolated SQLite harness.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Change } from "../../lib/sync/protocol";
import { NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination } from "../../lib/sync/novelDraftDestination";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { setSetting } from "../kv";
import { getNovel, getNovelChapter, getNovelReadingPosition, listNovelChapters, listNovelProjects, listNovelVolumes } from "../novels";
import { applyPullChanges, resetSyncState } from "../sync";
import { clearConnection, connectionSignal, saveConnection, withLocalConnectionQueue } from "../syncConnection";

const p = "catalog-same-project";
const v = "catalog-same-volume";
const c = "catalog-same-chapter";
const A = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822,
  serverName: "A", deviceId: "dev-a", platform: "android", instanceId: "instance-a",
  fingerprint: "01234567", tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-25T00:00:00Z",
};
const B = { ...A, serverName: "B", deviceId: "dev-b", instanceId: "instance-b", tlsFingerprint: "d".repeat(64) };

function changes(label: string): Change[] {
  return [
    { entity: "novel_project", id: p, rev: 1, deleted: false, updated_at: 1,
      fields: { name: label + " book", status: "active", createdAt: 1, updatedAt: 1 } },
    { entity: "novel_volume", id: v, rev: 2, deleted: false, updated_at: 2,
      fields: { projectId: p, title: label + " volume", sortOrder: 0, createdAt: 2, updatedAt: 2 } },
    { entity: "novel_chapter", id: c, rev: 3, deleted: false, updated_at: 3,
      fields: { projectId: p, volumeId: v, title: label + " chapter", content: label + " body",
        wordCount: 7, sortOrder: 0, createdAt: 3, updatedAt: 3 } },
  ];
}
async function pair(meta: typeof A) {
  await saveConnection({ token: "a".repeat(64), meta });
}
async function seed(meta: typeof A) {
  await pair(meta);
  expect((await applyPullChanges(changes(meta.serverName))).applied).toBe(3);
}
function catalogue(signal = connectionSignal()) {
  return Promise.all([listNovelProjects(signal), getNovel(p, signal), listNovelVolumes(p, signal), listNovelChapters(p, signal)] as const);
}
function allReads(signal = connectionSignal()) {
  return [listNovelProjects(signal), getNovel(p, signal), listNovelVolumes(p, signal), listNovelChapters(p, signal)];
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(async () => { await closeDatabase(); await openDatabase(); });
afterEach(async () => { await closeDatabase(); });

describe("novel catalogue uses a verified source and committed snapshot", () => {
  it("old A catalogue generations cannot adopt B's equally named IDs", async () => {
    await seed(A);
    const old = connectionSignal();
    expect((await catalogue(old))[1]).toMatchObject({ name: "A book", lastChapterTitle: "A chapter" });
    await seed(B);
    await Promise.all(allReads(old).map(read => expect(read).rejects.toMatchObject({ kind: "validation", code: "cancelled" })));
    const [books, book, volumes, chapters] = await catalogue();
    expect(books).toEqual([book]);
    expect(book).toMatchObject({ name: "B book", chapterCount: 1, volumeCount: 1, wordCount: 7, lastChapterTitle: "B chapter" });
    expect(volumes).toMatchObject([{ title: "B volume" }]);
    expect(chapters).toMatchObject([{ title: "B chapter", wordCount: 7 }]);
  });

  it("a new generation waits for the queued pair commit rather than reading the old mirror", async () => {
    await seed(A);
    const gate = deferred(), started = deferred();
    const hold = withLocalConnectionQueue(async () => { started.resolve(); await gate.promise; });
    await started.promise;
    const changing = pair(B); // signal invalidates immediately; A data is still committed
    let finished = false;
    const pending = catalogue().then(value => { finished = true; return value; });
    // Avoid relying on a delay to prove there were still A rows in the database.
    let finishedWhileHeld = false;
    try {
      const oldRow = await getDatabase().getFirstAsync<{ name: string }>("SELECT name FROM novel_projects WHERE id=?", [p]);
      expect(oldRow?.name).toBe("A book");
      finishedWhileHeld = finished;
    } finally {
      gate.resolve();
      await hold;
      await changing;
    }
    expect(await pending).toEqual([[], null, [], []]);
    expect(finishedWhileHeld).toBe(false);
  });

  it("ordinary resume waits for the same source as the new catalogue, not an old same-ID saved percent",async()=>{
    await seed(A);
    const positionKey=`novel.lastRead.${p}.position`, legacyKey=`novel.lastRead.${p}`;
    await setSetting(positionKey,JSON.stringify({chapterId:c,percent:.8}));
    await setSetting(legacyKey,c);
    const old=connectionSignal();
    expect(await getNovelReadingPosition(p,old)).toEqual({chapterId:c,percent:.8});
    const gate=deferred(),started=deferred();
    const hold=withLocalConnectionQueue(async()=>{started.resolve();await gate.promise;});
    await started.promise;
    const changing=pair(B);
    const read=getNovelReadingPosition(p);
    gate.resolve();
    await hold;await changing;
    expect(await read).toBeNull();
    await expect(getNovelReadingPosition(p,old)).rejects.toMatchObject({kind:"validation",code:"cancelled"});
    await applyPullChanges(changes("B"));
    await setSetting(legacyKey,c);
    expect(await getNovelReadingPosition(p)).toEqual({chapterId:c,percent:0});
    await setSetting(NOVEL_MIRROR_DESTINATION_KEY,novelDraftDestination(A)!);
    await expect(getNovelReadingPosition(p)).rejects.toMatchObject({kind:"storage"});
  });

  it("a wrong committed marker isn't an empty catalogue; unpaired residual data stays unavailable", async () => {
    await seed(A);
    await setSetting(NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination(B)!);
    await Promise.all(allReads().map(read => expect(read).rejects.toMatchObject({ kind: "storage" })));
    await clearConnection();
    await Promise.all(allReads().map(read => expect(read).rejects.toMatchObject({ kind: "storage" })));
    expect((await getNovelChapter(c))?.title).toBe("A chapter"); // untouched diagnostic row
    await resetSyncState();
    expect(await catalogue()).toEqual([[], null, [], []]);
    await applyPullChanges(changes("local"));
    expect((await catalogue())[1]).toMatchObject({ name: "local book", lastChapterTitle: "local chapter" });
    expect(await getNovel("missing")).toBeNull();
    expect(await listNovelChapters("missing")).toEqual([]);
    expect(await listNovelVolumes("missing")).toEqual([]);
  });

  it("out-of-order volume and chapter rows stay stored but invisible until the parent arrives", async () => {
    await pair(A);
    const [project, volume, chapter] = changes("staged");
    await applyPullChanges([volume, chapter]);
    expect(await catalogue()).toEqual([[], null, [], []]);
    expect((await getNovelChapter(c))?.content).toBe("staged body");
    await applyPullChanges([project]);
    const [books, book, volumes, chapters] = await catalogue();
    expect(books).toEqual([book]);
    expect(book).toMatchObject({ chapterCount: 1, volumeCount: 1, wordCount: 7, lastChapterNo: 1 });
    expect(volumes).toHaveLength(1);
    expect(chapters).toHaveLength(1);
    // Simulate a parent tombstone preceding independent late child pages.
    await getDatabase().runAsync("UPDATE novel_projects SET deleted_at=20 WHERE id=?", [p]);
    expect(await catalogue()).toEqual([[], null, [], []]);
    expect((await getNovelChapter(c))?.content).toBe("staged body");
  });
});
