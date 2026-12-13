// 附件传输协调器：并发、跳过、失败重试、远端幂等与本地失败清理。
//
// 附件仓储与网络层替换为可控替身，配对队列与协调器原样运行。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Attachment } from "../../../domain/types";

/**
 * 文件系统替身必须与被测模块拿到同一个实例：vi.resetModules() 之后相对导入
 * 和 vitest alias 会各自重新求值，所以这里在 beforeEach 里动态导入并重置。
 */
type FsMock = typeof import("../../../test/mocks/expo-file-system");
let fsMock: FsMock;

const dbState = {
  begin: vi.fn(async (_id: string) => true),
  markSent: vi.fn(async (_id: string, _remoteId: string | null) => true),
  markFailed: vi.fn(async (_id: string, _error: string) => true),
  recordRemote: vi.fn(async (_id: string, _remoteId: string) => undefined),
};

let listForTransfer: Attachment[] = [];
let byIds: Attachment[] = [];

vi.mock("../../../db/attachments", () => ({
  beginAttachmentUpload: (id: string) => dbState.begin(id),
  getAttachmentsByIds: async () => byIds,
  listAttachmentsForTransfer: async () => listForTransfer,
  markAttachmentFailed: (id: string, error: string) => dbState.markFailed(id, error),
  markAttachmentSent: (id: string, remoteId: string | null) => dbState.markSent(id, remoteId),
  recordAttachmentRemoteFile: (id: string, remoteId: string) => dbState.recordRemote(id, remoteId),
}));

vi.mock("../secureFetch", () => ({ createSecureFetch: () => vi.fn() }));
vi.mock("../crypto", () => ({ deriveSyncKey: async () => new Uint8Array(32) }));

const client = {
  list: vi.fn(async () => [] as Array<{ id: string; status: string }>),
  create: vi.fn(),
  uploadChunk: vi.fn(),
  complete: vi.fn(),
  remove: vi.fn(async (_id: string) => undefined),
  cancel: vi.fn(),
};

vi.mock("../files", () => ({
  createFileClient: () => client,
}));

const uploadMock = vi.fn(
  async (
    _client: unknown,
    _file: unknown,
    _progress: unknown,
    _cancel?: unknown,
    _name?: unknown,
    onCreated?: (remote: { id: string }) => void | Promise<void>,
  ): Promise<{ id: string; status: string; name: string; size: number }> => {
    await onCreated?.({ id: "remote-new" });
    return { id: "remote-new", status: "ready", name: "a.jpg", size: 3 };
  },
);

vi.mock("../fileIo", () => ({
  uploadLocalFile: (...args: Parameters<typeof uploadMock>) => uploadMock(...args),
}));

vi.mock("../autoSync", () => ({ loadSyncStatus: async () => ({}) }));

function attachment(overrides: Partial<Attachment> = {}): Attachment {
  const file = fsMock.__seedFile(
    fsMock.Paths.document,
    "a.jpg",
    new Uint8Array([1, 2, 3]),
    "image/jpeg",
  );
  return {
    id: "att-1",
    ownerEntity: "capture",
    ownerId: "cap-1",
    kind: "image",
    mime: "image/jpeg",
    name: "a.jpg",
    localUri: file.uri,
    size: 3,
    width: null,
    height: null,
    durationMs: null,
    transcript: null,
    transferState: "pending",
    transferError: null,
    remoteFileId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

async function loadModule() {
  return import("../attachmentTransfer");
}

beforeEach(async () => {
  vi.resetModules();
  const { openDatabase } = await import("../../../db/database");
  const { saveConnection } = await import("../../../db/syncConnection");
  await openDatabase();
  await saveConnection({
    token: "a".repeat(64),
    meta: {
      baseUrl: "https://192.0.2.1:47899", host: "192.0.2.1", port: 47899, serverName: "desktop",
      deviceId: "device", platform: "android", instanceId: "A", fingerprint: "",
      tlsFingerprint: "a".repeat(64), pairedAt: "2026-12-12T00:00:00Z",
    },
  });
  fsMock = await import("../../../test/mocks/expo-file-system");
  fsMock.__resetFs();
  listForTransfer = [];
  byIds = [];
  dbState.begin.mockClear();
  dbState.markSent.mockClear();
  dbState.markFailed.mockClear();
  dbState.recordRemote.mockClear();
  client.list.mockReset();
  client.list.mockResolvedValue([]);
  client.remove.mockClear();
  uploadMock.mockClear();
  uploadMock.mockImplementation(async (_c, _f, _p, _x, _n, onCreated) => {
    await onCreated?.({ id: "remote-new" });
    return { id: "remote-new", status: "ready", name: "a.jpg", size: 3 };
  });
});

afterEach(async () => {
  const { closeDatabase } = await import("../../../db/database");
  await closeDatabase();
});

describe("附件传输协调器", () => {
  it("自动与手动同时触发：同一附件只上传一次，另一个计入 skipped", async () => {
    const mod = await loadModule();
    const item = attachment();
    listForTransfer = [item];
    byIds = [item];

    // 第一次上传挂起，模拟仍在传输
    let started!: () => void;
    const uploading = new Promise<void>((resolve) => { started = resolve; });
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    uploadMock.mockImplementationOnce(async (_c, _f, _p, _x, _n, onCreated) => {
      await onCreated?.({ id: "remote-new" });
      started();
      await ready;
      return { id: "remote-new", status: "ready", name: "a.jpg", size: 3 };
    });

    const automatic = mod.transferPendingAttachments();
    await uploading;
    const manual = mod.transferAttachmentsByIds([item.id]);
    const manualOutcome = await manual;

    expect(manualOutcome.skipped).toBe(1);
    expect(manualOutcome.sent).toBe(0);
    expect(manualOutcome.handledIds).toEqual([]);
    expect(uploadMock).toHaveBeenCalledTimes(1);

    release();
    const automaticOutcome = await automatic;
    expect(automaticOutcome.sent).toBe(1);
    expect(dbState.markSent).toHaveBeenCalledWith(item.id, "remote-new");
    expect(mod.isAttachmentTransferInFlight(item.id)).toBe(false);
  });

  it("已 sent 的附件不会再次上传", async () => {
    const mod = await loadModule();
    listForTransfer = [attachment({ transferState: "sent", remoteFileId: "remote-old" })];
    const outcome = await mod.transferPendingAttachments();
    expect(outcome.sent).toBe(0);
    expect(outcome.failed).toBe(0);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("抢占失败（别的任务已接管）时跳过而不是重传", async () => {
    const mod = await loadModule();
    listForTransfer = [attachment()];
    dbState.begin.mockResolvedValueOnce(false);
    const outcome = await mod.transferPendingAttachments();
    expect(outcome.skipped).toBe(1);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("网络中断后重试：第一次失败落库，第二次成功", async () => {
    const mod = await loadModule();
    const item = attachment();
    listForTransfer = [item];
    byIds = [item];

    uploadMock.mockRejectedValueOnce(new Error("网络中断"));
    const first = await mod.transferPendingAttachments();
    expect(first.failed).toBe(1);
    expect(dbState.markFailed).toHaveBeenCalledWith(item.id, expect.stringContaining("网络中断"));

    listForTransfer = [attachment({ transferState: "failed" })];
    byIds = [attachment({ transferState: "failed" })];
    const second = await mod.transferPendingAttachments();
    expect(second.sent).toBe(1);
  });

  it("远端已 ready 时直接结算，不再重复创建文件", async () => {
    const mod = await loadModule();
    listForTransfer = [attachment({ transferState: "failed", remoteFileId: "remote-existing" })];
    client.list.mockResolvedValue([{ id: "remote-existing", status: "ready" }]);

    const outcome = await mod.transferPendingAttachments();
    expect(outcome.sent).toBe(1);
    expect(uploadMock).not.toHaveBeenCalled();
    expect(dbState.markSent).toHaveBeenCalledWith("att-1", "remote-existing");
    expect(client.remove).not.toHaveBeenCalled();
  });

  it("远端仍是半成品时先清理再重建，避免重复文件", async () => {
    const mod = await loadModule();
    listForTransfer = [attachment({ transferState: "failed", remoteFileId: "remote-pending" })];
    client.list.mockResolvedValue([{ id: "remote-pending", status: "pending" }]);

    const outcome = await mod.transferPendingAttachments();
    expect(client.remove).toHaveBeenCalledWith("remote-pending");
    expect(outcome.sent).toBe(1);
    expect(uploadMock).toHaveBeenCalledTimes(1);
  });

  it("本地状态写入失败时删除本轮远端文件，不留下重复副本", async () => {
    const mod = await loadModule();
    listForTransfer = [attachment()];
    dbState.markSent.mockRejectedValueOnce(new Error("db locked"));

    const outcome = await mod.transferPendingAttachments();
    expect(outcome.failed).toBe(1);
    expect(client.remove).toHaveBeenCalledWith("remote-new");
  });

  it("本地状态已被其他任务结算（markSent=false）时清理远端文件", async () => {
    const mod = await loadModule();
    listForTransfer = [attachment()];
    dbState.markSent.mockResolvedValueOnce(false);

    const outcome = await mod.transferPendingAttachments();
    expect(outcome.failed).toBe(1);
    expect(client.remove).toHaveBeenCalledWith("remote-new");
  });

  it("复用的已 ready 文件在本地结算失败时不被删除", async () => {
    const mod = await loadModule();
    listForTransfer = [attachment({ transferState: "failed", remoteFileId: "remote-existing" })];
    client.list.mockResolvedValue([{ id: "remote-existing", status: "ready" }]);
    dbState.markSent.mockRejectedValueOnce(new Error("db locked"));

    const outcome = await mod.transferPendingAttachments();
    expect(outcome.failed).toBe(1);
    // 这是上一次已经上传成功的副本，不能因为本地库写失败就删掉
    expect(client.remove).not.toHaveBeenCalled();
  });

  it("单批正常路径：每个附件生成一次远端文件并落 sent", async () => {
    const mod = await loadModule();
    listForTransfer = [attachment()];
    const outcome = await mod.transferPendingAttachments();
    expect(outcome.unavailable).toBe(false);
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(dbState.recordRemote).toHaveBeenCalledWith("att-1", "remote-new");
  });
});
