import { beforeEach, describe, expect, it, vi } from "vitest";
import * as SQLite from "expo-sqlite";
import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { deleteNovelEditDraft, getNovelEditDrafts, NOVEL_EDIT_DRAFTS_KEY, saveNovelEditDraft } from "../novels";

const make = (content: string, savedAt = 1) => ({
  title: "章", content, savedAt, baseUpdatedAt: 0,
});

/** Inject at the next real independent writer; retain genuine SQLite SQL and locks. */
function nextWriter(configure: (writer: SQLite.SQLiteDatabase) => void) {
  const open = SQLite.openDatabaseAsync;
  return vi.spyOn(SQLite, "openDatabaseAsync").mockImplementationOnce(async (...args) => {
    const writer = await open(...args);
    expect(writer).not.toBe(getDatabase());
    expect(writer.databasePath).toBe(getDatabase().databasePath);
    expect(args[1]?.useNewConnection).toBe(true);
    configure(writer);
    return writer;
  });
}

function deferred() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  return { done, release };
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
});

describe("local manuscript map atomic writer", () => {
  it("concurrent successful saves of distinct chapters and projects all survive", async () => {
    await Promise.all([
      saveNovelEditDraft("p1", "c1", make("甲")),
      saveNovelEditDraft("p1", "c2", make("乙")),
      saveNovelEditDraft("p2", "c1", make("丙")),
    ]);
    expect(await getNovelEditDrafts()).toMatchObject({
      p1: { c1: { content: "甲" }, c2: { content: "乙" } },
      p2: { c1: { content: "丙" } },
    });
    const count = await getDatabase().getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox");
    expect(count?.n).toBe(0);
  });

  it("concurrent save/delete on different chapters preserve the saved update; same-chapter invocation order is deterministic", async () => {
    await saveNovelEditDraft("p1", "c1", make("甲"));
    await saveNovelEditDraft("p1", "c2", make("乙"));
    await Promise.all([
      saveNovelEditDraft("p1", "c2", make("乙新正文", 2)),
      deleteNovelEditDraft("p1", "c1"),
    ]);
    expect((await getNovelEditDrafts()).p1).toEqual({ c2: make("乙新正文", 2) });
    await Promise.all([
      saveNovelEditDraft("p1", "c1", make("甲新正文")),
      deleteNovelEditDraft("p1", "c1"),
    ]);
    expect((await getNovelEditDrafts()).p1.c1).toBeUndefined();
  });

  it("cross-runtime CAS retry merges the unrelated external chapter and preserves its unknown fields", async () => {
    await saveNovelEditDraft("p1", "c1", make("甲"));
    const externalDb = getDatabase();
    // Another real connection wins between our raw read and conditional write.
    const external = { p1: { c1: { ...make("甲"), futureMeta: { keep: true } }, c2: make("外部乙") } };
    const spy = nextWriter((writer) => {
      const run = writer.runAsync.bind(writer);
      vi.spyOn(writer, "runAsync").mockImplementationOnce(async (sql, ...args) => {
        await externalDb.runAsync("UPDATE kv SET value=? WHERE key=?", [JSON.stringify(external), NOVEL_EDIT_DRAFTS_KEY]);
        return run(sql, ...args);
      });
    });
    try {
      await saveNovelEditDraft("p2", "c3", make("本地丙"));
    } finally {
      spy.mockRestore();
    }
    const raw = JSON.parse((await getSetting(NOVEL_EDIT_DRAFTS_KEY))!);
    expect(raw).toMatchObject({ p1: external.p1, p2: { c3: make("本地丙") } });
  });

  it("cross-runtime same target CAS failure rejects, never overwrites external newer body", async () => {
    await saveNovelEditDraft("p1", "c1", make("甲原稿"));
    const externalDb = getDatabase();
    const external = { p1: { c1: make("外部较新正文", 2) } };
    const spy = nextWriter((writer) => {
      const run = writer.runAsync.bind(writer);
      vi.spyOn(writer, "runAsync").mockImplementationOnce(async (sql, ...args) => {
        await externalDb.runAsync("UPDATE kv SET value=? WHERE key=?", [JSON.stringify(external), NOVEL_EDIT_DRAFTS_KEY]);
        return run(sql, ...args);
      });
    });
    try {
      await expect(saveNovelEditDraft("p1", "c1", make("旧的在途提交", 1))).rejects.toThrow("已被其他操作更新");
    } finally {
      spy.mockRestore();
    }
    expect((await getNovelEditDrafts()).p1.c1.content).toBe("外部较新正文");
    await saveNovelEditDraft("p1", "c2", make("后续成功"));
    expect((await getNovelEditDrafts()).p1.c2.content).toBe("后续成功");
  });

  it("two first writes from empty map merge even when external process inserts first", async () => {
    const externalDb = getDatabase();
    const external = { p1: { c1: make("外部甲") } };
    const spy = nextWriter((writer) => {
      const run = writer.runAsync.bind(writer);
      vi.spyOn(writer, "runAsync").mockImplementationOnce(async (sql, ...args) => {
        await externalDb.runAsync("INSERT INTO kv(key,value) VALUES(?,?)", [NOVEL_EDIT_DRAFTS_KEY, JSON.stringify(external)]);
        return run(sql, ...args);
      });
    });
    try {
      await saveNovelEditDraft("p1", "c2", make("本地乙"));
    } finally {
      spy.mockRestore();
    }
    expect((await getNovelEditDrafts()).p1).toMatchObject({ c1: { content: "外部甲" }, c2: { content: "本地乙" } });
  });

  it("disk failure does not damage the old map or poison the next queued write", async () => {
    await saveNovelEditDraft("p1", "c1", make("原内容"));
    const spy = nextWriter((writer) => {
      vi.spyOn(writer, "runAsync").mockRejectedValueOnce(new Error("disk full"));
    });
    try {
      const results = await Promise.allSettled([
        saveNovelEditDraft("p1", "c1", make("失败的新内容", 2)),
        saveNovelEditDraft("p1", "c2", make("第二项成功")),
      ]);
      expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    } finally {
      spy.mockRestore();
    }
    expect((await getNovelEditDrafts()).p1).toMatchObject({
      c1: { content: "原内容" }, c2: { content: "第二项成功" },
    });
  });

  it("malformed JSON/target fails closed; unrelated unknown record and raw future fields are not dropped", async () => {
    await setSetting(NOVEL_EDIT_DRAFTS_KEY, "{broken");
    await expect(saveNovelEditDraft("p1", "c1", make("新稿"))).rejects.toThrow("原有本机草稿数据");
    await expect(deleteNovelEditDraft("p1", "c1")).rejects.toThrow("原有本机草稿数据");
    expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe("{broken");
    const raw = { p1: { c1: { ...make("旧稿"), baseContent: "旧基线", futureMeta: 7 }, damaged: ["unknown"] }, futureBook: { x: 42 } };
    await setSetting(NOVEL_EDIT_DRAFTS_KEY, JSON.stringify(raw));
    await saveNovelEditDraft("p1", "c1", make("新稿", 2));
    await expect(saveNovelEditDraft("p1", "damaged", make("不覆盖未知损坏"))).rejects.toThrow("原有本机草稿数据异常");
    const after = JSON.parse((await getSetting(NOVEL_EDIT_DRAFTS_KEY))!);
    expect(after.p1.c1).toEqual({ ...make("新稿", 2), futureMeta: 7 });
    expect(after.p1.damaged).toEqual(["unknown"]);
    expect(after.futureBook).toEqual({ x: 42 });
    expect(after.p1.c1).not.toHaveProperty("baseContent");
    await saveNovelEditDraft('p."复杂"', 'c.]引号"', make("精确ID"));
    expect(JSON.parse((await getSetting(NOVEL_EDIT_DRAFTS_KEY))!)['p."复杂"']['c.]引号"'].content).toBe("精确ID");
  });

  it("an unrelated write transaction cannot acknowledge either a save or delete that its rollback could undo; retry works", async () => {
    await saveNovelEditDraft("p1", "c1", make("已存原稿"));
    const db = getDatabase();
    const entered = deferred(), release = deferred();
    const transaction = db.withTransactionAsync(async () => {
      await db.runAsync("INSERT INTO kv(key,value) VALUES(?,?)", ["other.business", "tentative"]);
      entered.release();
      await release.done;
      throw new Error("unrelated rollback");
    }).catch((error: unknown) => error);
    await entered.done;
    try {
      // Real cross-handle SQLite lock, not a mocked busy error. Both writes
      // MUST reject while the unrelated writer has the kv table locked.
      await expect(saveNovelEditDraft("p1", "c1", make("尚未提交的新稿", 2))).rejects.toThrow("请稍后重试");
      await expect(deleteNovelEditDraft("p1", "c1")).rejects.toThrow("请稍后重试");
    } finally {
      release.release();
      expect(await transaction).toEqual(new Error("unrelated rollback"));
    }
    expect(await getSetting("other.business")).toBeNull();
    expect((await getNovelEditDrafts()).p1.c1.content).toBe("已存原稿");
    await saveNovelEditDraft("p1", "c1", make("重试后新稿", 2));
    expect((await getNovelEditDrafts()).p1.c1.content).toBe("重试后新稿");
    await deleteNovelEditDraft("p1", "c1");
    expect((await getNovelEditDrafts()).p1).toBeUndefined();
  });

  it("an independent autocommit succeeds during an unrelated idle transaction and remains after its rollback and restart", async () => {
    const directory = mkdtempSync(join(tmpdir(), "taskdock-novel-draft-"));
    const file = join(directory, "draft.sqlite");
    const previous = process.env.TASK_DOCK_TEST_DB_FILE;
    await closeDatabase();
    process.env.TASK_DOCK_TEST_DB_FILE = file;
    try {
      await openDatabase();
      await saveNovelEditDraft("p1", "c1", make("旧稿"));
      await saveNovelEditDraft("p1", "c2", make("用户确认删除的稿"));
      const entered = deferred(), release = deferred();
      const transaction = getDatabase().withTransactionAsync(async () => {
        entered.release(); // BEGIN, but this unrelated txn has no read/write lock yet.
        await release.done;
        throw new Error("unrelated rollback");
      }).catch((error: unknown) => error);
      await entered.done;
      try {
        await saveNovelEditDraft("p1", "c1", make("独立提交新稿", 2));
        await deleteNovelEditDraft("p1", "c2");
      } finally {
        release.release();
        expect(await transaction).toEqual(new Error("unrelated rollback"));
      }
      await closeDatabase();
      await openDatabase();
      expect((await getNovelEditDrafts()).p1).toEqual({ c1: make("独立提交新稿", 2) });
    } finally {
      await closeDatabase();
      if (previous === undefined) delete process.env.TASK_DOCK_TEST_DB_FILE;
      else process.env.TASK_DOCK_TEST_DB_FILE = previous;
      for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(file + suffix, { force: true });
      rmdirSync(directory);
    }
  });

  it("a known committed save remains successful on close failure; actual SQL and schema errors reject without overwriting", async () => {
    await saveNovelEditDraft("p1", "c1", make("旧稿"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let closeCalled = false;
    const close = nextWriter((writer) => {
      const realClose = writer.closeAsync.bind(writer);
      vi.spyOn(writer, "closeAsync").mockImplementationOnce(async () => {
        closeCalled = true;
        await realClose();
        throw new Error("close acknowledgement failed");
      });
    });
    try {
      await saveNovelEditDraft("p1", "c1", make("已提交新稿", 2));
      expect(closeCalled).toBe(true);
      expect(warn).toHaveBeenCalledWith("本机草稿独立数据库连接关闭失败");
    } finally {
      close.mockRestore();
      warn.mockRestore();
    }
    expect((await getNovelEditDrafts()).p1.c1.content).toBe("已提交新稿");
    const invalidSchema = nextWriter((writer) => {
      vi.spyOn(writer, "getFirstAsync").mockResolvedValueOnce({ user_version: -1 });
    });
    try {
      await expect(saveNovelEditDraft("p1", "c1", make("不应写入", 3))).rejects.toThrow("数据库版本不匹配");
    } finally {
      invalidSchema.mockRestore();
    }
    expect((await getNovelEditDrafts()).p1.c1.content).toBe("已提交新稿");
  });
});
