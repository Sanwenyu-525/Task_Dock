import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelVolumeReorderApply, novelVolumeReorderPreview } from "./manuscriptVolumeReorderIpc";

beforeEach(() => vi.clearAllMocks());

it("整卷排序的预览和提交透传同一输入与预览指纹", async () => {
  const input = { volumeId: "v1", anchorVolumeId: "v2", placement: "after" as const };
  const preview = { previewHash: "preview-hash" };
  const result = { volumes: [] };
  invoke.mockResolvedValueOnce(preview).mockResolvedValueOnce(result);
  expect(await novelVolumeReorderPreview("p1", input)).toBe(preview);
  expect(invoke).toHaveBeenLastCalledWith("novel_volume_reorder_preview", { projectId: "p1", input });
  expect(await novelVolumeReorderApply("p1", input, "preview-hash")).toBe(result);
  expect(invoke).toHaveBeenLastCalledWith("novel_volume_reorder_apply", { projectId: "p1", input, previewHash: "preview-hash" });
});
