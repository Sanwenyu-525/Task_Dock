/**
 * 组件库 IPC 作用域契约：项目源命令必须携带 projectId，不能只存 projectId 而不过滤。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("../errors", () => ({
  invokeCommand: (...args: unknown[]) => invoke(...args),
}));

import {
  cancelComponentScan,
  listComponentSources,
  prepareComponentScan,
  listScannedComponents,
  listScannedTokens,
  removeComponentSource,
} from "./ipc";

describe("componentLibrary IPC 项目作用域", () => {
  beforeEach(() => invoke.mockReset());

  it("源列表、扫描准备、组件/Token 列表、移除都携带 projectId", async () => {
    invoke.mockResolvedValueOnce([]);
    await listComponentSources("project-1");
    expect(invoke).toHaveBeenLastCalledWith("component_library_source_list", { projectId: "project-1" });

    invoke.mockResolvedValueOnce({});
    await prepareComponentScan("source-1", "project-1", "scan-1");
    expect(invoke).toHaveBeenLastCalledWith("component_library_scan_prepare", {
      sourceId: "source-1",
      projectId: "project-1",
      scanId: "scan-1",
    });

    invoke.mockResolvedValueOnce(true);
    await cancelComponentScan("scan-1");
    expect(invoke).toHaveBeenLastCalledWith("component_library_scan_cancel", { scanId: "scan-1" });

    invoke.mockResolvedValueOnce([]);
    await listScannedComponents("source-1", "project-1");
    expect(invoke).toHaveBeenLastCalledWith("component_library_component_list", {
      sourceId: "source-1",
      projectId: "project-1",
    });

    invoke.mockResolvedValueOnce([]);
    await listScannedTokens("source-1", "project-1");
    expect(invoke).toHaveBeenLastCalledWith("component_library_token_list", {
      sourceId: "source-1",
      projectId: "project-1",
    });

    invoke.mockResolvedValueOnce(undefined);
    await removeComponentSource("source-1", "project-1");
    expect(invoke).toHaveBeenLastCalledWith("component_library_source_remove", {
      sourceId: "source-1",
      projectId: "project-1",
    });
  });

  it("没有项目时显式传 null，不省略字段", async () => {
    invoke.mockResolvedValueOnce([]);
    await listComponentSources(null);
    expect(invoke).toHaveBeenLastCalledWith("component_library_source_list", { projectId: null });
  });
});
