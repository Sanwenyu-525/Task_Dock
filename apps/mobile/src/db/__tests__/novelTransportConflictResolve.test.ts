// Production SQLite fixture for the generic conflict-page action. A desktop
// archive/delete after local enqueue legitimately returns record_missing for
// both novel_draft and novel_progress; transport response is synthetic.
import { beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import {
  buildPendingOps, countSyncConflicts, listSyncConflicts, queueNovelDraftSync,
  queueNovelProgressSync, resolveConflictWithLocal, settlePush,
} from "../sync";
import { connectionSignal, loadConnection, saveConnection } from "../syncConnection";
import { captureNovelProgressPermit, getNovelProgressForCurrentMirror } from "../novelProgress";
import { getNovelDraftOutbox, getNovelEditDrafts, saveNovelEditDraft } from "../novels";

const now = new Date(2026, 11, 24, 15, 42, 0).getTime();
const draft = {
  projectId: "p1", chapterId: "c1", title: "第一章", content: "本机正文",
  draftSavedAt: now, sentAt: now, baseUpdatedAt: now - 1, baseContent: "原稿",
};
const progress = {
  projectId: "p1", chapterId: "c1", chapterTitle: "第一章",
  paragraphIndex: 2, mode: "read" as const, percent: 36, day: "2026-12-24", updatedAt: now,
};
const meta = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822,
  serverName: "fixture", deviceId: "dev-fixture", platform: "android", instanceId: "instance-fixture",
  fingerprint: "01234567", tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-24T00:00:00Z",
};
beforeEach(async () => {
  await closeDatabase(); await openDatabase();
  await saveConnection({ token: "a".repeat(64), meta });
  const db = getDatabase();
  await db.runAsync("INSERT INTO novel_projects(id,name,status,created_at,updated_at) VALUES('p1','书','active',1,1)");
  await db.runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('c1','p1','第一章','原稿',1,1)");
});
async function novelRows() {
  return getDatabase().getAllAsync<{ op_id: string; state: string; payload: string }>(
    "SELECT op_id,state,payload FROM outbox WHERE entity IN ('novel_draft','novel_progress') ORDER BY rowid",
  );
}
async function rejectCurrentSend() {
  const pending = await buildPendingOps();
  expect(pending).toHaveLength(1);
  await settlePush({ ack: [], conflicts: [{ op_id: pending[0].op.op_id, reason: "record_missing", server_record: null }] }, pending);
  const conflicts = await listSyncConflicts();
  expect(conflicts).toHaveLength(1);
  expect(conflicts[0].op_id).toBe(pending[0].op.op_id);
  expect(await countSyncConflicts()).toBe(1);
  expect((await novelRows())[0].state).toBe("conflict");
  return conflicts[0];
}

describe("special novel transport conflict must not use unknown-entity discard path", () => {
  it("草稿保留本机按钮不可删除冲突并虚报已重发；专属重新发送路径仍能提交当前确认快照", async () => {
    await saveNovelEditDraft("p1","c1",{title:draft.title,content:draft.content,savedAt:now,baseUpdatedAt:draft.baseUpdatedAt,baseContent:draft.baseContent});
    const first=await queueNovelDraftSync(draft,{
      connection:(await loadConnection())!,signal:connectionSignal(),mode:"explicit",freshSource:true,previousSentAt:null,previousRecord:null,
    });
    const conflict=await rejectCurrentSend();
    const originalRows=await novelRows();
    const originalLocal=await getNovelEditDrafts();
    const originalSend=await getNovelDraftOutbox();

    // UI calls syncNow and shows success immediately after this resolves; a
    // special novel transport rejection is not an ordinary merge or old unknown entity.
    const outcome = await resolveConflictWithLocal(conflict).then(
      () => ({ reportedSuccess: true, error: null }),
      (error: unknown) => ({ reportedSuccess: false, error }),
    );
    expect({
      reportedSuccess: outcome.reportedSuccess,
      visibleConflicts: await countSyncConflicts(),
      pendingResend: (await buildPendingOps()).length,
      transportState: (await novelRows())[0]?.state,
    }).toEqual({ reportedSuccess: false, visibleConflicts: 1, pendingResend: 0, transportState: "conflict" });
    expect(outcome.error).toMatchObject({kind:"validation",message:expect.stringContaining("小说编辑器")});
    expect(await novelRows()).toEqual(originalRows);
    expect(await listSyncConflicts()).toEqual([conflict]);
    expect(await countSyncConflicts()).toBe(1);
    expect(await buildPendingOps()).toEqual([]);
    expect(await getNovelEditDrafts()).toEqual(originalLocal);
    expect(await getNovelDraftOutbox()).toEqual(originalSend);

    // After target becomes valid and the user confirms current-source send
    // in the editor, the established dedicated path replaces only old op.
    await queueNovelDraftSync({...draft,sentAt:now+1000},{
      connection:(await loadConnection())!,signal:connectionSignal(),mode:"explicit",freshSource:false,previousSentAt:first.sentAt,previousRecord:first,
    });
    const retry=await buildPendingOps();
    expect(retry).toHaveLength(1);
    expect(retry[0].op.op_id).not.toBe(conflict.op_id);
    expect(retry[0].op.patch.content).toBe(draft.content);
    expect(await countSyncConflicts()).toBe(0);
    await settlePush({ack:[retry[0].op.op_id],conflicts:[]},retry);
    expect(await novelRows()).toEqual([]);
    expect(await getNovelEditDrafts()).toEqual(originalLocal);
  });

  it("接力位置冲突保留证据并拒绝通用重发；新来源确认的位置重新入队后可正常 ACK", async () => {
    const permit=await captureNovelProgressPermit(connectionSignal());
    expect(permit).not.toBeNull();
    await queueNovelProgressSync(progress,permit!);
    const conflict=await rejectCurrentSend();
    const originalRows=await novelRows();
    const originalProgress=await getNovelProgressForCurrentMirror("p1");

    const outcome = await resolveConflictWithLocal(conflict).then(
      () => ({ reportedSuccess: true, error: null }),
      (error: unknown) => ({ reportedSuccess: false, error }),
    );
    expect({
      reportedSuccess: outcome.reportedSuccess,
      visibleConflicts: await countSyncConflicts(),
      pendingResend: (await buildPendingOps()).length,
      transportState: (await novelRows())[0]?.state,
    }).toEqual({ reportedSuccess: false, visibleConflicts: 1, pendingResend: 0, transportState: "conflict" });
    expect(outcome.error).toMatchObject({kind:"validation",message:expect.stringContaining("更新接力位置")});
    expect(await novelRows()).toEqual(originalRows);
    expect(await listSyncConflicts()).toEqual([conflict]);
    expect(await countSyncConflicts()).toBe(1);
    expect(await buildPendingOps()).toEqual([]);
    expect(await getNovelProgressForCurrentMirror("p1")).toEqual(originalProgress);

    const fresh=await captureNovelProgressPermit(connectionSignal());
    expect(fresh).not.toBeNull();
    await queueNovelProgressSync({...progress,updatedAt:now+1,paragraphIndex:3,percent:52},fresh!);
    const retry=await buildPendingOps();
    expect(retry).toHaveLength(1);
    expect(retry[0].op.op_id).not.toBe(conflict.op_id);
    expect(retry[0].op.patch).toMatchObject({paragraphIndex:3,percent:52});
    expect(await countSyncConflicts()).toBe(0);
    await settlePush({ack:[retry[0].op.op_id],conflicts:[]},retry);
    expect(await novelRows()).toEqual([]);
    expect(await getNovelProgressForCurrentMirror("p1")).toMatchObject({paragraphIndex:3,percent:52});
  });

  it("真正未知旧实体的孤儿冲突仍按原兼容路径处理（控制）", async () => {
    await getDatabase().runAsync(
      "INSERT INTO sync_conflicts(op_id,entity,target_id,reason,server_json,created_at) VALUES('legacy-op','legacy_removed_entity','legacy-target','unknown',NULL,1)",
    );
    const rows=await listSyncConflicts();
    expect(rows).toHaveLength(1);
    await resolveConflictWithLocal(rows[0]);
    expect(await countSyncConflicts()).toBe(0);
    expect(await novelRows()).toEqual([]);
  });
});
