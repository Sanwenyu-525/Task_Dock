import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../lib/errors", () => ({ invokeCommand: invoke }));

import { deleteManuscriptStructure, readManuscriptStructureDeletePreview } from "./manuscriptStructureDeletion";

beforeEach(() => invoke.mockReset());

it("确认使用刚展示的同一项目、版本和预览指纹", async () => {
  invoke.mockResolvedValueOnce({ projectId: "project", target: { id: "volume", revision: 4 }, previewHash: "fingerprint", impact: { targetKind: "volume" } });
  const preview = await readManuscriptStructureDeletePreview("project", "volume", "volume");
  expect(invoke).toHaveBeenNthCalledWith(1, "novel_volume_delete_impact", { projectId: "project", volumeId: "volume", withConfirmation: true });
  await deleteManuscriptStructure("volume", preview);
  expect(invoke).toHaveBeenNthCalledWith(2, "novel_volume_delete", { id: "volume", confirmation: { projectId: "project", expectedRevision: 4, previewHash: "fingerprint" } });
});

it("旧后端的平面影响结果不能用于确认删除章节", async () => {
  invoke.mockResolvedValueOnce({ targetKind: "chapter", chapterCount: 1 });
  await expect(readManuscriptStructureDeletePreview("project", "chapter", "chapter")).rejects.toThrow("未读取卷章删除确认依据");
  expect(invoke).toHaveBeenCalledTimes(1);
});
