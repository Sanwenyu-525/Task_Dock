// 使用实际 SQLite、配对队列、文件分块与加密客户端，原生传输替身故意在取消后继续应答。
import * as SecureStore from "expo-secure-store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import * as attachments from "../../../db/attachments";
import { insertCaptureInTx } from "../../../db/captures";
import { closeDatabase, openDatabase } from "../../../db/database";
import { setSetting } from "../../../db/kv";
import { clearConnection, loadConnection, saveConnection } from "../../../db/syncConnection";
import type { Attachment } from "../../../domain/types";
import { __resetFs, __seedFile, Paths } from "../../../test/mocks/expo-file-system";
import {
  isAttachmentTransferInFlight, transferAfterSync, transferAttachmentsByIds, transferPendingAttachments,
} from "../attachmentTransfer";
import { decryptEnvelope, deriveSyncKey, encryptEnvelope } from "../crypto";
import type { SecureHttpNative } from "../secureFetch";

const native = vi.hoisted(() => ({
  request: vi.fn<SecureHttpNative["request"]>(),
  cancel: vi.fn(),
  settings: vi.fn(async () => ({ autoTransferAttachments: true })),
}));
vi.mock("expo-modules-core", () => ({
  requireNativeModule: () => native,
  requireOptionalNativeModule: () => null,
}));
vi.mock("../autoSync", () => ({ loadAutoSyncSettings: native.settings, loadSyncStatus: vi.fn(async () => ({})) }));

const fileId = "f".repeat(32);
const token = "a".repeat(64);
const pin = "b".repeat(64);
let items: Attachment[];
let switchAt: string | undefined;

function pair(instanceId: "A" | "B") {
  const host = instanceId === "A" ? "192.0.2.1" : "192.0.2.2";
  return saveConnection({
    token: instanceId === "A" ? token : "c".repeat(64),
    meta: {
      baseUrl: `https://${host}:47822`, host, port: 47822, serverName: instanceId, instanceId,
      deviceId: "device", platform: "android", fingerprint: "", pairedAt: "2026-12-12T00:00:00Z",
      tlsFingerprint: instanceId === "A" ? pin : "d".repeat(64),
    },
  });
}

beforeEach(async () => {
  __resetFs();
  const db = await openDatabase();
  await pair("A");
  items = [];
  await db.withTransactionAsync(async () => {
    const { capture } = await insertCaptureInTx(db, { content: "收集", clientId: "test" }, 1);
    for (const name of ["a.jpg", "b.jpg"]) {
      const file = __seedFile(Paths.document, name, new Uint8Array([1, 2, 3]));
      items.push(await attachments.insertAttachmentInTx(db, "capture", capture.id, {
        kind: "image", mime: "image/jpeg", name, localUri: file.uri, size: 3,
      }, items.length + 1));
    }
  });
  switchAt = undefined;
  native.cancel.mockClear();
  native.request.mockClear();
  native.request.mockImplementation(async ({ url, method, body, headers }) => {
    const key = await deriveSyncKey(headers.Authorization.slice("Bearer ".length));
    const path = new URL(url).pathname;
    const aad = `taskdock-sync-v1|${method}|${path}`;
    const payload = body
      ? decryptEnvelope(key, aad, JSON.parse(body)) as { clientTransferId?: string }
      : {};
    if (switchAt && path.endsWith(switchAt)) await pair("B");
    const file = {
      id: fileId, name: "a.jpg", size: 3, direction: "to_desktop", client_transfer_id: payload.clientTransferId,
      status: path.endsWith("/complete") ? "ready" : "pending", sha256: "", chunk_size: 3, chunks: 1,
      received_chunks: path.endsWith("/uploads") ? 0 : 1, created_at: "t", updated_at: "t",
    };
    const data = method === "GET" ? { files: [file] } : { file };
    return { status: 200, observedFingerprint: pin, body: JSON.stringify(encryptEnvelope(key, aad, data)) };
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await closeDatabase();
});

it.each(["批量", "指定附件"])("%s读取期间换配，不向新电脑发送或抢占附件", async (entry) => {
  const load = async () => {
    await pair("B");
    return items;
  };
  vi.spyOn(attachments, "listAttachmentsForTransfer").mockImplementationOnce(load);
  vi.spyOn(attachments, "getAttachmentsByIds").mockImplementationOnce(load);
  const result = entry === "批量"
    ? await transferPendingAttachments()
    : await transferAttachmentsByIds(items.map((item) => item.id));
  expect(native.request.mock.calls.map(([request]) => request.url)).toEqual([]);
  expect(result).toMatchObject({ sent: 0, unavailable: true, handledIds: [] });
  expect(await attachments.listAttachments("capture", items[0].ownerId)).toEqual(items);
});

it("指定附件读取期间即使只更新了落库配对代号，仍以读取前的身份为准", async () => {
  vi.spyOn(attachments, "getAttachmentsByIds").mockImplementationOnce(async () => {
    await setSetting("sync.connection.v1", JSON.stringify({ ...await loadConnection(), pairingId: "new" }));
    return [items[0]];
  });
  const result = await transferAttachmentsByIds([items[0].id]);
  expect(native.request.mock.calls.map(([request]) => request.url)).toEqual([]);
  expect(result).toMatchObject({ unavailable: true, handledIds: [] });
  expect(await attachments.listAttachments("capture", items[0].ownerId)).toEqual(items);
});

it("对账期间换配，既不删除旧远端半成品，也不向新电脑重建", async () => {
  await attachments.setAttachmentTransferState(items[0].id, "failed", { remoteFileId: fileId });
  switchAt = "/files";
  const result = await transferPendingAttachments();
  expect(native.request.mock.calls.map(([request]) => request.method)).toEqual(["GET"]);
  expect(result).toMatchObject({ sent: 0, unavailable: true, handledIds: [items[0].id] });
  const [first, second] = await attachments.listAttachments("capture", items[0].ownerId);
  expect(first).toMatchObject({ transferState: "failed", remoteFileId: fileId });
  expect(second).toEqual(items[1]);
});

it("换配失败也取消本轮，下一次显式发送仍可使用原配对", async () => {
  vi.spyOn(attachments, "getAttachmentsByIds").mockImplementationOnce(async () => {
    vi.spyOn(SecureStore, "setItemAsync").mockRejectedValueOnce(new Error("不可用"));
    await expect(pair("B")).rejects.toThrow("不可用");
    return [items[0]];
  });
  const ids = [items[0].id];
  expect(await transferAttachmentsByIds(ids)).toMatchObject({ unavailable: true, handledIds: [] });
  expect(native.request).not.toHaveBeenCalled();
  expect(await transferAttachmentsByIds(ids)).toMatchObject({ sent: 1, sentIds: ids });
  expect(native.request).toHaveBeenCalledTimes(3);
});

it.each(["/uploads", "/chunk/0", "/complete"])("%s 迟到的响应不能继续分块、删除、确认或启动下一项", async (step) => {
  switchAt = step;
  const result = await transferPendingAttachments();
  const calls = native.request.mock.calls.map(([request]) => request);
  expect(calls.at(-1)?.url.endsWith(step)).toBe(true);
  expect(calls.filter(({ url }) => url.endsWith("/uploads"))).toHaveLength(1);
  expect(native.cancel).toHaveBeenCalled();
  expect(result).toMatchObject({ sent: 0, unavailable: true, handledIds: [items[0].id] });
  const [first, second] = await attachments.listAttachments("capture", items[0].ownerId);
  expect(first).toMatchObject({
    transferState: "failed", transferError: expect.stringContaining("配对已变更"),
    remoteFileId: step === "/uploads" ? null : fileId,
  });
  expect(second).toEqual(items[1]);
  expect(isAttachmentTransferInFlight(first.id)).toBe(false);
});

it("自动同步完成后读取设置期间重新授权，即使仍是同一台电脑也不代发", async () => {
  native.settings.mockImplementationOnce(async () => {
    await pair("A");
    return { autoTransferAttachments: true };
  });
  await transferAfterSync();
  expect(native.request).not.toHaveBeenCalled();
});

it("自动发送把读取失败交给订阅者处理", async () => {
  native.settings.mockRejectedValueOnce(new Error("读取设置失败"));
  await expect(transferAfterSync()).rejects.toThrow("读取设置失败");
  vi.spyOn(attachments, "listAttachmentsForTransfer").mockRejectedValueOnce(new Error("读取附件失败"));
  await expect(transferAfterSync()).rejects.toThrow("读取附件失败");
  expect(native.request).not.toHaveBeenCalled();
});

it("自动同步传输遵守开关，使用本轮配对的地址、指纹和令牌完成发送", async () => {
  native.settings.mockResolvedValueOnce({ autoTransferAttachments: false });
  await transferAfterSync();
  expect(native.request).not.toHaveBeenCalled();
  await transferAfterSync();
  expect(native.request).toHaveBeenCalledTimes(6);
  for (const [request] of native.request.mock.calls) {
    expect(request.pin).toBe(pin);
    expect(request.headers.Authorization).toBe(`Bearer ${token}`);
    expect(new URL(request.url).host).toBe("192.0.2.1:47822");
  }
  expect(await attachments.countAttachmentsForTransfer()).toBe(0);
  await clearConnection();
  expect(await transferPendingAttachments()).toMatchObject({ sent: 0, unavailable: true });
});
