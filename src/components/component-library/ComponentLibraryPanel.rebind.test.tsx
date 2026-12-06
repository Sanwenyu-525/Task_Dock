// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentSourceSummary } from "../../lib/componentLibrary/manifestTypes";
import type { WorkspaceProject } from "../../lib/bridge";

vi.mock("./CatalogWorkbench", () => ({ default: () => <div>组件目录</div>, AssetCard: () => null }));
vi.mock("../../lib/componentLibrary/ipc", () => ({
  listComponentSources: vi.fn(), addComponentSource: vi.fn(), removeComponentSource: vi.fn(),
  listScannedComponents: vi.fn().mockResolvedValue([]), listScannedTokens: vi.fn().mockResolvedValue([]),
  probeProjectFramework: vi.fn(), prepareComponentScan: vi.fn(), commitComponentScan: vi.fn(),
}));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({ pickFolder: vi.fn() }));
vi.mock("../../lib/componentLibrary/scanner", () => ({ scanLocalProject: vi.fn() }));

import ComponentLibraryPanel from "./ComponentLibraryPanel";
import { listComponentSources, addComponentSource, probeProjectFramework } from "../../lib/componentLibrary/ipc";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import { scanLocalProject } from "../../lib/componentLibrary/scanner";
import { ProjectContextProvider } from "../../workbench/ProjectContext";

const source: ComponentSourceSummary = {
  id: "saved-source", name: "归档来源", sourceKind: "local_project", scope: "project", projectId: "p-a",
  rootPath: null, framework: "react", scanStatus: "idle", componentCount: 0, lastScanAt: null, lastError: null,
};

beforeEach(() => {
  vi.mocked(listComponentSources).mockReset().mockResolvedValue([source] as never);
  vi.mocked(addComponentSource).mockReset().mockImplementation(async () => {
    const rebound = { ...source, rootPath: "D:/restored-ui" };
    vi.mocked(listComponentSources).mockResolvedValue([rebound] as never);
    return rebound as never;
  });
  vi.mocked(pickFolder).mockReset().mockResolvedValue({ status: "ok", path: "D:/restored-ui" });
  vi.mocked(probeProjectFramework).mockReset().mockResolvedValue({ framework: "react", frameworks: ["react"],
    language: "typescript", confidence: "high", packageJsonStatus: "valid", evidence: [], supported: true, reason: "React" });
  vi.mocked(scanLocalProject).mockReset().mockResolvedValue({ result: null, cancelled: true } as never);
});
afterEach(cleanup);

describe("工作台原来源重绑入口", () => {
  it("选中已解绑来源后提供重绑，确认后按同一ID进入现有扫描API", async () => {
    render(<ProjectContextProvider value={{ projectId: "p-a", selectedProject: { id: "p-a", name: "项目A" } as WorkspaceProject,
      projects: [], projectsLoading: false, projectsError: null, selectProject: async () => true, refreshProjects: async () => [] }}>
      <ComponentLibraryPanel />
    </ProjectContextProvider>);
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-a"));
    fireEvent.click(screen.getByRole("combobox", { name: "数据源" }));
    fireEvent.click(await screen.findByRole("option", { name: /归档来源/ }));
    fireEvent.click(await screen.findByRole("button", { name: "重新绑定目录" }));
    expect(scanLocalProject).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "绑定并重新扫描" }));
    await waitFor(() => expect(addComponentSource).toHaveBeenCalledWith({
      sourceId: "saved-source", rootPath: "D:/restored-ui", scope: "project", projectId: "p-a",
    }));
    await waitFor(() => expect(scanLocalProject).toHaveBeenCalledWith("saved-source", expect.any(Function),
      expect.objectContaining({ projectId: "p-a" })));
  });
});
