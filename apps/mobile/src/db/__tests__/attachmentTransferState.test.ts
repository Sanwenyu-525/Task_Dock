// 附件传输状态的数据库级互斥：只有 pending/failed 能进入 uploading，
// 只有 uploading 能结算为 sent/failed；sent 永远不会被另一个任务改回上传中。
import { beforeEach, describe, expect, it } from "vitest";

import { addCapture } from "../captures";
import {
  beginAttachmentUpload,
  getAttachmentsByIds,
  insertAttachmentInTx,
  listAttachmentsForTransfer,
  markAttachmentFailed,
  markAttachmentSent,
  recordAttachmentRemoteFile,
  resetInterruptedUploads,
} from "../attachments";
import { closeDatabase, getDatabase, openDatabase } from "../database";

let attachmentId = "";

beforeEach(async () => {
  await closeDatabase();
  const db = await openDatabase();
  const added = await addCapture("状态测试");
  if (!added.capture) throw new Error("准备数据失败");
  // 直接建行，避免依赖文件系统
  const created = await insertAttachmentInTx(
    db,
    "capture",
    added.capture.id,
    { kind: "image", mime: "image/jpeg", name: "a.jpg", localUri: "file:///a.jpg", size: 3 },
    Date.now(),
  );
  attachmentId = created.id;
});

async function stateOf(id: string): Promise<string> {
  const row = await getDatabase().getFirstAsync<{ transfer_state: string }>(
    "SELECT transfer_state FROM attachments WHERE id = ?",
    [id],
  );
  return row?.transfer_state ?? "";
}

describe("附件传输状态机", () => {
  it("pending 可抢占，抢占后同一附件不能再被抢占", async () => {
    expect(await beginAttachmentUpload(attachmentId)).toBe(true);
    expect(await stateOf(attachmentId)).toBe("uploading");
    expect(await beginAttachmentUpload(attachmentId)).toBe(false);
  });

  it("uploading 才能结算为 sent；sent 之后不能再回到 uploading", async () => {
    expect(await markAttachmentSent(attachmentId, "remote-1")).toBe(false);
    await beginAttachmentUpload(attachmentId);
    expect(await markAttachmentSent(attachmentId, "remote-1")).toBe(true);
    expect(await stateOf(attachmentId)).toBe("sent");
    expect(await beginAttachmentUpload(attachmentId)).toBe(false);
    expect(await stateOf(attachmentId)).toBe("sent");
  });

  it("failed 仍可重试；已送达后迟到的失败结算不能把它打回 failed", async () => {
    await beginAttachmentUpload(attachmentId);
    expect(await markAttachmentFailed(attachmentId, "网络中断")).toBe(true);
    expect(await stateOf(attachmentId)).toBe("failed");
    expect(await beginAttachmentUpload(attachmentId)).toBe(true);
    expect(await markAttachmentSent(attachmentId, "remote-2")).toBe(true);
    expect(await markAttachmentFailed(attachmentId, "迟到的错误")).toBe(false);
    expect(await stateOf(attachmentId)).toBe("sent");
  });

  it("远端文件 ID 只在 uploading 时记录，sent 后不被清空", async () => {
    await beginAttachmentUpload(attachmentId);
    await recordAttachmentRemoteFile(attachmentId, "remote-9");
    await markAttachmentSent(attachmentId, null);
    const [item] = await getAttachmentsByIds([attachmentId]);
    expect(item.remoteFileId).toBe("remote-9");
  });

  it("进程中断后 uploading 复位为可重试失败", async () => {
    await beginAttachmentUpload(attachmentId);
    const reset = await resetInterruptedUploads();
    expect(reset).toBe(1);
    expect(await stateOf(attachmentId)).toBe("failed");
  });

  it("待传队列不包含 sent / uploading", async () => {
    expect((await listAttachmentsForTransfer(10)).map((item) => item.id)).toEqual([attachmentId]);
    await beginAttachmentUpload(attachmentId);
    expect(await listAttachmentsForTransfer(10)).toEqual([]);
    await markAttachmentSent(attachmentId, "remote-1");
    expect(await listAttachmentsForTransfer(10)).toEqual([]);
  });
});
