import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../errors", () => ({ invokeCommand: vi.fn().mockResolvedValue({ id: "saved-source" }) }));
import { invokeCommand } from "../errors";
import { addComponentSource } from "./ipc";

beforeEach(() => vi.clearAllMocks());

describe("组件来源重绑公开桥", () => {
  it("显式传递来源ID，不通过名称匹配其他来源", async () => {
    await addComponentSource({ sourceId: "saved-source", rootPath: "D:/restored", scope: "project", projectId: "p-a" });
    expect(invokeCommand).toHaveBeenCalledWith("component_library_source_add", {
      sourceId: "saved-source", rootPath: "D:/restored", scope: "project", projectId: "p-a", name: null,
    });
  });

  it("普通新增保持原有参数契约", async () => {
    await addComponentSource({ rootPath: "D:/new", scope: "global" });
    expect(invokeCommand).toHaveBeenCalledWith("component_library_source_add", {
      rootPath: "D:/new", scope: "global", projectId: null, name: null,
    });
  });
});
