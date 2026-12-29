import { expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { clearManuscriptRecovery, clearSavedManuscriptRecovery } from "./manuscriptRecoveryIpc";

it("只有确认已保存的恢复清理使用专用原子IPC并透传两个SHA、scope、版本和会话", async () => {
  const identity = { projectId: "p", chapterId: "c", id: "recovery-id", editorId: "editor-id", expectedSequence: 7 };
  const guarded = { ...identity, expectedFormalSha256: "formal-sha", expectedRecoverySha256: "recovery-sha" };
  const conflict = new Error("content_conflict: 正文或恢复副本已变化");
  invoke.mockRejectedValueOnce(conflict).mockResolvedValueOnce(undefined);
  await expect(clearSavedManuscriptRecovery(guarded)).rejects.toBe(conflict);
  expect(invoke).toHaveBeenNthCalledWith(1, "novel_manuscript_recovery_clear_saved", guarded);
  // 普通明确丢弃仍是不同语义，不被已保存清理偷偷回退调用。
  expect(invoke).toHaveBeenCalledTimes(1);
  await clearManuscriptRecovery(identity);
  expect(invoke).toHaveBeenNthCalledWith(2, "novel_manuscript_recovery_clear", identity);
});
