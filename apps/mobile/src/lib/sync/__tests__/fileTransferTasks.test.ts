import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeDatabase, getDatabase, openDatabase } from "../../../db/database";
import { createFileTransfer, getFileTransfer, recoverInterruptedFileTransfers, updateFileTransfer } from "../../../db/fileTransfers";
import type { PairedConnection } from "../../../db/syncConnection";
import { __activeFiles, __resetFs, __seedFile, fileByUri } from "../../../test/mocks/expo-file-system";
import { createFileTransferCoordinator, fileTransferIdentity } from "../fileTransferTasks";
import type { FileClient, RemoteFile } from "../files";
import { sha256Hex } from "../sha256";

const bytes = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const DIR = "mem://receive";
const connection: PairedConnection = {
  baseUrl: "https://desktop:47822", host: "desktop", port: 47822, serverName: "电脑",
  deviceId: "device-a", platform: "android", instanceId: "desktop-a", fingerprint: "aabbccdd",
  tlsFingerprint: "a".repeat(64), pairedAt: "2026-12-06T00:00:00Z", lastSeenAt: null,
};

function remote(overrides: Partial<RemoteFile> = {}): RemoteFile {
  return {
    id: "f".repeat(32), direction: "to_phone", name: "sample.txt", size: bytes.length,
    sha256: sha256Hex(bytes), status: "ready", chunk_size: 4, chunks: 3, received_chunks: 3,
    created_at: "2026-12-06T00:00:00Z", updated_at: "2026-12-06T00:00:00Z", completed_at: null,
    ...overrides,
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function harness() {
  let meta: PairedConnection | null = { ...connection };
  const records = new Map<string, RemoteFile>();
  const createKeys: string[] = [];
  const uploaded: number[] = [];
  const events = { removes: 0, downloads: 0, clients: 0 };
  const client: FileClient = {
    async create(name, size, key) {
      createKeys.push(key!);
      if (!records.has(key!)) records.set(key!, remote({ name, size, direction: "to_desktop", status: "pending", received_chunks: 0 }));
      return { ...records.get(key!)! };
    },
    async uploadChunk(id, index) {
      uploaded.push(index);
      const file = [...records.values()].find((item) => item.id === id)!;
      file.received_chunks = index + 1;
      file.received_sha256 = sha256Hex(bytes.slice(0, Math.min(bytes.length, (index + 1) * file.chunk_size)));
      return { ...file };
    },
    async complete(id) {
      const file = [...records.values()].find((item) => item.id === id)!;
      file.status = "ready";
      return { ...file };
    },
    async downloadChunk(_id, index) { events.downloads += 1; return bytes.slice(index * 4, (index + 1) * 4); },
    async list() { return [...records.values()]; },
    async remove() { events.removes += 1; },
    async importToShelf() { throw new Error("not used"); },
    async shelfGroups() { return []; },
    cancel: vi.fn(), cancelList() {},
  };
  const make = () => createFileTransferCoordinator({
    connection: async () => meta, token: async () => "b".repeat(64),
    client: async () => { events.clients += 1; return client; },
  });
  const coordinator = make();
  coordinator.setForeground(true);
  const source = __seedFile("mem://source", "sample.txt", bytes);
  const upload = () => coordinator.enqueueUpload({ uri: source.uri, name: source.name, size: source.size }, fileTransferIdentity(connection));
  return { coordinator, make, client, records, createKeys, uploaded, events, source, upload,
    setConnection(value: PairedConnection | null) { meta = value; } };
}

let temporaryDirectory: string;
beforeEach(async () => {
  await closeDatabase();
  temporaryDirectory = mkdtempSync(join(tmpdir(), "taskdock-transfer-test-"));
  process.env.TASK_DOCK_TEST_DB_FILE = join(temporaryDirectory, "tasks.sqlite");
  await openDatabase();
  __resetFs();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeDatabase();
  delete process.env.TASK_DOCK_TEST_DB_FILE;
  rmSync(temporaryDirectory, { recursive: true, force: true });
});

describe("前台持久化文件任务", () => {
  it("上传结果与远端 ID 落真实 SQLite，订阅离开重进不影响传输", async () => {
    const h = harness();
    const listener = vi.fn();
    const unsubscribe = h.coordinator.subscribe(listener);
    const task = await h.upload();
    unsubscribe();
    await h.coordinator.drain();
    expect(await getFileTransfer(task.id)).toMatchObject({ state: "completed", remoteId: "f".repeat(32), done: 3, total: 3 });
    const returnedPage = await h.coordinator.list();
    expect(returnedPage[0].remote?.status).toBe("ready");
    expect(h.createKeys).toEqual([task.id]);
    expect(listener).toHaveBeenCalled();
    expect(h.events.removes).toBe(0);
  });

  it("create 响应丢失仍用同一稳定键恢复，不产生第二个远端文件", async () => {
    const h = harness();
    const original = h.client.create;
    let lose = true;
    h.client.create = async (...args) => {
      const result = await original(...args);
      if (lose) { lose = false; throw new Error("create response lost"); }
      return result;
    };
    const task = await h.upload();
    await h.coordinator.drain();
    expect(await getFileTransfer(task.id)).toMatchObject({ state: "failed", remoteId: null, error: "create response lost" });
    await h.coordinator.resume(task.id);
    await h.coordinator.drain();
    expect(h.records.size).toBe(1);
    expect(h.createKeys).toEqual([task.id, task.id]);
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
  });

  it("complete 与列表响应均丢失，源文件消失后仍可认领远端 ready", async () => {
    const h = harness();
    const complete = h.client.complete;
    h.client.complete = async (id) => { await complete(id); throw new Error("complete response lost"); };
    h.client.list = async () => { throw new Error("list response lost"); };
    const task = await h.upload();
    await h.coordinator.drain();
    expect((await getFileTransfer(task.id))?.state).toBe("failed");
    h.source.delete();
    await h.coordinator.resume(task.id);
    await h.coordinator.drain();
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
    expect(h.events.removes).toBe(0);
    expect(h.uploaded).toEqual([0, 1, 2]);
  });

  it("进程重开数据库保留任务、前缀与 UUID，仅用户继续时续传", async () => {
    const h = harness();
    const upload = h.client.uploadChunk;
    h.client.uploadChunk = async (...args) => {
      if (args[1] === 1) throw new Error("network interrupted");
      return upload(...args);
    };
    const task = await h.upload();
    await h.coordinator.drain();
    await updateFileTransfer(task.id, { state: "running" });
    await closeDatabase();
    await openDatabase();
    await recoverInterruptedFileTransfers();
    const restarted = h.make();
    restarted.setForeground(true);
    await restarted.drain();
    expect((await restarted.list())[0]).toMatchObject({ id: task.id, state: "paused", remoteId: "f".repeat(32) });
    expect(h.createKeys).toEqual([task.id]);
    h.client.uploadChunk = upload;
    await restarted.resume(task.id); await restarted.drain();
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
    expect(h.createKeys).toEqual([task.id, task.id]);
    expect(h.uploaded).toEqual([0, 1, 2]);
  });

  it("已确认的上传前缀在显式重试时跳过", async () => {
    const h = harness();
    const upload = h.client.uploadChunk;
    let stop = true;
    h.client.uploadChunk = async (...args) => {
      if (args[1] === 1 && stop) { stop = false; throw new Error("interrupted"); }
      return upload(...args);
    };
    const task = await h.upload();
    await h.coordinator.drain();
    await h.coordinator.resume(task.id);
    await h.coordinator.drain();
    expect(h.uploaded).toEqual([0, 1, 2]);
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
  });

  it("取消在途上传后持久化取消状态并保留远端对账入口", async () => {
    const h = harness();
    const entered = deferred(); const release = deferred();
    h.client.uploadChunk = async () => { entered.resolve(); await release.promise; return remote(); };
    const task = await h.upload();
    await entered.promise;
    await h.coordinator.cancel(task.id);
    release.resolve();
    await h.coordinator.drain();
    expect(await getFileTransfer(task.id)).toMatchObject({ state: "cancelled", remoteId: "f".repeat(32) });
    expect(h.client.cancel).toHaveBeenCalledOnce();
    expect(h.events.removes).toBe(0);
  });

  it("取消与远端完成成功竞态以确认完成为准", async () => {
    const h = harness();
    const entered = deferred(); const release = deferred(); const complete = h.client.complete;
    h.client.complete = async (id) => { entered.resolve(); await release.promise; return complete(id); };
    const task = await h.upload(); await entered.promise;
    await h.coordinator.cancel(task.id); release.resolve(); await h.coordinator.drain();
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
    expect(h.events.removes).toBe(0);
  });

  it("取消后立刻继续，旧请求迟到的失败不能覆盖重新排队的任务", async () => {
    const h = harness();
    const started = deferred();
    const release = deferred();
    vi.spyOn(h.client, "uploadChunk").mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      throw new Error("旧请求已取消");
    });
    const task = await h.upload();
    await started.promise;
    await h.coordinator.cancel(task.id);
    await h.coordinator.resume(task.id);
    release.resolve();
    await h.coordinator.drain();
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
    expect(h.createKeys).toEqual([task.id, task.id]);
  });

  it("换桌面/设备授权/指纹/地址/配对代次均拒绝恢复旧任务", async () => {
    const h = harness();
    h.client.create = async () => { throw new Error("offline"); };
    const task = await h.upload(); await h.coordinator.drain();
    for (const patch of [{ instanceId: "other" }, { deviceId: "other" }, { tlsFingerprint: "c".repeat(64) },
      { baseUrl: "https://other:47822" }, { pairedAt: "2026-12-07T00:00:00Z" }]) {
      h.setConnection({ ...connection, ...patch });
      await expect(h.coordinator.resume(task.id)).rejects.toThrow("原任务不同");
    }
    expect(h.events.clients).toBe(1);
  });

  it("退后台停止当前任务和未执行队列，回到前台不自动重启", async () => {
    const h = harness();
    const entered = deferred(); const release = deferred();
    h.client.uploadChunk = async () => { entered.resolve(); await release.promise; return remote(); };
    const first = await h.upload(); await entered.promise;
    const second = await h.upload();
    h.coordinator.setForeground(false);
    release.resolve(); await h.coordinator.drain();
    h.coordinator.setForeground(true); await h.coordinator.drain();
    expect((await getFileTransfer(first.id))?.state).toBe("paused");
    expect((await getFileTransfer(second.id))?.state).toBe("paused");
    expect(h.createKeys).toHaveLength(1);
  });

  it("下载持久化接收 URI 与结果，失败或取消不删除共享远端", async () => {
    const h = harness();
    const task = await h.coordinator.enqueueDownload(remote(), DIR, fileTransferIdentity(connection)); await h.coordinator.drain();
    const stored = await getFileTransfer(task.id);
    expect(stored).toMatchObject({ state: "completed", localUri: `${DIR}/sample.txt`, error: null });
    expect(fileByUri(stored!.localUri!)?.size).toBe(bytes.length);
    await h.coordinator.hideRemote(remote(), fileTransferIdentity(connection));
    expect(await getFileTransfer(task.id)).toMatchObject({ state: "completed", hidden: true });
    expect(h.events.removes).toBe(0);
    expect(fileByUri(stored!.localUri!)?.deleted).toBe(false);
  });

  it("下载失败记录错误及已登记 URI，清理本地半成品", async () => {
    const h = harness();
    h.client.downloadChunk = async () => { throw new Error("download lost"); };
    const task = await h.coordinator.enqueueDownload(remote(), DIR, fileTransferIdentity(connection)); await h.coordinator.drain();
    expect(await getFileTransfer(task.id)).toMatchObject({ state: "failed", error: "download lost", localUri: `${DIR}/sample.txt` });
    expect(fileByUri(`${DIR}/sample.txt`)?.deleted).toBe(true);
    expect(h.events.removes).toBe(0);
  });

  it("取消在途下载清理已登记半成品，保留电脑共享副本", async () => {
    const h = harness(); const entered = deferred(); const release = deferred();
    h.client.downloadChunk = async () => { entered.resolve(); await release.promise; return bytes.slice(0, 4); };
    const task = await h.coordinator.enqueueDownload(remote(), DIR, fileTransferIdentity(connection));
    await entered.promise;
    await h.coordinator.cancel(task.id); release.resolve(); await h.coordinator.drain();
    expect(await getFileTransfer(task.id)).toMatchObject({ state: "cancelled", localUri: `${DIR}/sample.txt` });
    expect(fileByUri(`${DIR}/sample.txt`)?.deleted).toBe(true);
    expect(h.events.removes).toBe(0);
  });

  it("本地文件写完而结果落库失败，重试校验认领且不再下载", async () => {
    const h = harness();
    const db = getDatabase(); const run = db.runAsync.bind(db); let fail = true;
    vi.spyOn(db, "runAsync").mockImplementation(async (sql, ...args) => {
      if (fail && sql.includes("SET state") && Array.isArray(args[0]) && args[0].includes("completed")) { fail = false; throw new Error("sqlite write failed"); }
      return run(sql, ...args);
    });
    const task = await h.coordinator.enqueueDownload(remote(), DIR, fileTransferIdentity(connection)); await h.coordinator.drain();
    expect((await getFileTransfer(task.id))?.state).toBe("failed");
    expect(fileByUri(`${DIR}/sample.txt`)?.deleted).toBe(false);
    await h.coordinator.resume(task.id); await h.coordinator.drain();
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
    expect(h.events.downloads).toBe(3);
  });

  it("远端创建后本机 checkpoint 失败时不开始分块，重试仍复用原键", async () => {
    const h = harness();
    const db = getDatabase(); const run = db.runAsync.bind(db); let fail = true;
    vi.spyOn(db, "runAsync").mockImplementation(async (sql, ...args) => {
      if (fail && sql.includes("SET remote_id")) { fail = false; throw new Error("checkpoint failed"); }
      return run(sql, ...args);
    });
    const task = await h.upload(); await h.coordinator.drain();
    expect(h.uploaded).toEqual([]);
    await h.coordinator.resume(task.id); await h.coordinator.drain();
    expect(h.records.size).toBe(1);
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
  });

  it("重启留下的下载半成品只清理任务自己登记的目标", async () => {
    const h = harness();
    const partial = __seedFile(DIR, "partial.txt", bytes.slice(0, 2));
    const unrelated = __seedFile(DIR, "unrelated.txt", bytes);
    const task = await createFileTransfer({ identity: fileTransferIdentity(connection), kind: "download", name: "sample.txt", size: bytes.length, remote: remote(), directoryUri: DIR });
    await updateFileTransfer(task.id, { state: "paused", localUri: partial.uri });
    await h.coordinator.resume(task.id); await h.coordinator.drain();
    expect(fileByUri(partial.uri)?.deleted).toBe(true);
    expect(__activeFiles()).toContain(unrelated.uri);
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
  });

  it("文件选择器返回时配对变化，旧清单不能用新身份下载或隐藏", async () => {
    const h = harness();
    h.setConnection({ ...connection, deviceId: "new-authorization" });
    await expect(h.coordinator.enqueueDownload(remote(), DIR, fileTransferIdentity(connection))).rejects.toThrow("原任务不同");
    await expect(h.coordinator.hideRemote(remote(), fileTransferIdentity(connection))).rejects.toThrow("原任务不同");
    expect(await h.coordinator.list()).toEqual([]);
    expect(h.events.clients).toBe(0);
  });

  it("下载与隐藏并发创建同一接收记录，SQLite 唯一键收敛为一条", async () => {
    harness();
    const input = { identity: fileTransferIdentity(connection), kind: "download" as const,
      name: "sample.txt", size: bytes.length, remote: remote(), directoryUri: DIR };
    const [first, second] = await Promise.all([createFileTransfer(input), createFileTransfer({ ...input, hidden: true })]);
    expect(first.id).toBe(second.id);
    expect((await getDatabase().getFirstAsync<{ count: number }>("SELECT COUNT(*) AS count FROM file_transfer_tasks"))?.count).toBe(1);
  });

  it("任务取出后尚未 claim 时取消，条件更新阻止任务重新运行", async () => {
    const h = harness();
    const entered = deferred(); const release = deferred();
    const db = getDatabase(); const run = db.runAsync.bind(db);
    vi.spyOn(db, "runAsync").mockImplementation(async (sql, ...args) => {
      if (sql.includes("AND state = 'queued' AND hidden = 0")) { entered.resolve(); await release.promise; }
      return run(sql, ...args);
    });
    const task = await h.upload(); await entered.promise;
    await h.coordinator.cancel(task.id); release.resolve(); await h.coordinator.drain();
    expect((await getFileTransfer(task.id))?.state).toBe("cancelled");
    expect(h.events.clients).toBe(0);
  });

  it("completed 已提交但返回前取消，持久化条件保护成功事实", async () => {
    const h = harness();
    const entered = deferred(); const release = deferred();
    const db = getDatabase(); const run = db.runAsync.bind(db);
    vi.spyOn(db, "runAsync").mockImplementation(async (sql, ...args) => {
      const result = await run(sql, ...args);
      if (sql.includes("SET state") && Array.isArray(args[0]) && args[0].includes("completed")) { entered.resolve(); await release.promise; }
      return result;
    });
    const task = await h.upload(); await entered.promise;
    await h.coordinator.cancel(task.id); release.resolve(); await h.coordinator.drain();
    expect((await getFileTransfer(task.id))?.state).toBe("completed");
  });

  it("系统查看器失败只记录打开错误，不把已保存文件改成可清理的失败任务", async () => {
    const h = harness();
    const task = await h.coordinator.enqueueDownload(remote(), DIR, fileTransferIdentity(connection));
    await h.coordinator.drain();
    const uri = (await getFileTransfer(task.id))!.localUri!;
    // 用户保存后修改内容，查看器启动失败也不能据此删掉文件。
    __seedFile(DIR, "sample.txt", Uint8Array.from([9, 9]));
    await h.coordinator.recordOpenFailure(uri, "no viewer available");
    await h.coordinator.cancel(task.id);
    await h.coordinator.resume(task.id); await h.coordinator.drain();
    expect(await getFileTransfer(task.id)).toMatchObject({ state: "completed", localUri: uri, error: "no viewer available" });
    expect(fileByUri(uri)).toMatchObject({ size: 2, deleted: false });
  });

  it("本地目标明确不可读时保留旧文件，允许用户手动重新接收", async () => {
    const h = harness();
    const task = await h.coordinator.enqueueDownload(remote(), DIR, fileTransferIdentity(connection));
    await h.coordinator.drain();
    const oldUri = (await getFileTransfer(task.id))!.localUri!;
    await h.coordinator.recordOpenFailure(oldUri, "local target unavailable", true);
    expect(await getFileTransfer(task.id)).toMatchObject({ state: "failed", localUri: null, error: "local target unavailable" });
    expect(fileByUri(oldUri)?.deleted).toBe(false);
    await h.coordinator.resume(task.id); await h.coordinator.drain();
    const resumed = await getFileTransfer(task.id);
    expect(resumed?.state).toBe("completed");
    expect(h.events.downloads).toBe(6);
    expect(fileByUri(oldUri)?.deleteAttempts).toBe(0);
  });
});
