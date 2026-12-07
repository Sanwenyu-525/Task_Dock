import { expect, it, vi } from "vitest";
import { creativeInvoke } from "../ipc";
import { novelExportCreate } from "./exportIpc";

vi.mock("../ipc", () => ({ creativeInvoke: vi.fn().mockResolvedValue({}) }));

it("全书保持省略范围的旧契约，选章通过独立 chapterIds 参数提交", async () => {
  await novelExportCreate("p");
  expect(creativeInvoke).toHaveBeenLastCalledWith("novel_export_create", { projectId: "p" });
  await novelExportCreate("p", ["chapter-2", "chapter-1"]);
  expect(creativeInvoke).toHaveBeenLastCalledWith("novel_export_create", {
    projectId: "p", chapterIds: ["chapter-2", "chapter-1"],
  });
});
