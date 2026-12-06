/**
 * @vitest-environment jsdom
 *
 * V3.1 组件源接入确认：先展示路径、作用域、技术栈与扫描限制，
 * 用户确认后才真正 add + scan；项目源必须携带真实 projectId。
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/componentLibrary/ipc", () => ({
  listComponentSources: vi.fn().mockResolvedValue([]),
  addComponentSource: vi.fn(),
  removeComponentSource: vi.fn(),
  listScannedComponents: vi.fn().mockResolvedValue([]),
  listScannedTokens: vi.fn().mockResolvedValue([]),
  probeProjectFramework: vi.fn(),
  prepareComponentScan: vi.fn(),
  commitComponentScan: vi.fn(),
}));

vi.mock("../../lib/filesWorkspace/folderPicker", () => ({
  pickFolder: vi.fn(),
}));

vi.mock("../../lib/componentLibrary/scanner", () => ({
  scanLocalProject: vi.fn(),
}));

import ComponentLibraryPanel from "./ComponentLibraryPanel";
import { addComponentSource, probeProjectFramework } from "../../lib/componentLibrary/ipc";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import { scanLocalProject } from "../../lib/componentLibrary/scanner";
import { ProjectContextProvider } from "../../workbench/ProjectContext";
import type { WorkspaceProject } from "../../lib/bridge";

const source = {
  id: "src-1",
  name: "demo-ui",
  sourceKind: "local_project" as const,
  scope: "global" as const,
  projectId: null,
  rootPath: "D:/demo-ui",
  framework: "react",
  scanStatus: "idle" as const,
  componentCount: 0,
  lastScanAt: null,
  lastError: null,
  publishedScanId: null,
  publishedScanAt: null,
  publishedStatus: null,
  lastScanReport: null,
};

const scanOutcome = {
  result: null,
  components: 0,
  tokens: 0,
  truncated: false,
  cancelled: false,
  warnings: [],
  report: {
    filesSeen: 1,
    filesParsed: 1,
    filesSkipped: 0,
    reusedFiles: 0,
    componentsFound: 0,
    tokensFound: 0,
    importsResolved: 0,
    importsUnresolved: 0,
    declarations: 0,
    durationMs: 1,
    truncated: false,
    budgetExceeded: false,
    framework: "react",
    skippedReasons: {},
    errors: [],
  },
};

const reactProbe = {
  framework: "react",
  frameworks: ["react"],
  language: "typescript",
  confidence: "high",
  packageJsonStatus: "valid",
  evidence: ["package.json dependencies.react"],
  supported: true,
  reason: "检测到 React + TypeScript 项目；当前仅开放 React 扫描适配器。",
};

beforeEach(() => {
  vi.mocked(pickFolder).mockReset();
  vi.mocked(addComponentSource).mockReset();
  vi.mocked(probeProjectFramework).mockReset();
  vi.mocked(scanLocalProject).mockReset();
  vi.mocked(scanLocalProject).mockResolvedValue(scanOutcome as never);
  vi.mocked(probeProjectFramework).mockResolvedValue(reactProbe);
});

afterEach(() => cleanup());

describe("V3.1 组件源接入确认", () => {
  it("先展示路径与扫描限制，确认前不添加、不扫描；无项目时项目源禁用", async () => {
    vi.mocked(pickFolder).mockResolvedValue({ status: "ok", path: "D:/demo-ui" });
    vi.mocked(addComponentSource).mockResolvedValue(source);

    render(<ComponentLibraryPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "接入项目" }));

    await screen.findByText("确认接入组件源");
    expect(screen.getByText("D:/demo-ui")).toBeTruthy();
    expect(screen.getByText(/React \/ TypeScript/)).toBeTruthy();
    expect(screen.getByText("允许继续")).toBeTruthy();
    expect(screen.getByText(/package.json dependencies.react/)).toBeTruthy();
    expect(screen.getByText(/当前没有项目上下文/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "项目组件源" }) as HTMLButtonElement).disabled).toBe(true);
    expect(addComponentSource).not.toHaveBeenCalled();
    expect(scanLocalProject).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "确认并扫描" }));
    await waitFor(() =>
      expect(addComponentSource).toHaveBeenCalledWith({
        rootPath: "D:/demo-ui",
        scope: "global",
        projectId: null,
      }),
    );
    await waitFor(() => expect(scanLocalProject).toHaveBeenCalledWith("src-1", expect.any(Function), expect.any(Object)));
  });

  it("Vue 项目展示真实探测结果并拒绝接入，不调用 add 或 scan", async () => {
    vi.mocked(pickFolder).mockResolvedValue({ status: "ok", path: "D:/vue-ui" });
    vi.mocked(probeProjectFramework).mockResolvedValue({
      framework: "vue",
      frameworks: ["vue"],
      language: "typescript",
      confidence: "high",
      packageJsonStatus: "valid",
      evidence: ["package.json dependencies.vue"],
      supported: false,
      reason: "检测到 vue，当前扫描适配器仅支持 React + TypeScript；不支持 vue。",
    });

    render(<ComponentLibraryPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "接入项目" }));

    await screen.findByText("确认接入组件源");
    expect(screen.getByText(/Vue \/ TypeScript/)).toBeTruthy();
    expect(screen.getByText("拒绝接入")).toBeTruthy();
    expect(screen.getAllByText(/不支持 vue/).length).toBeGreaterThan(0);
    expect((screen.getByRole("button", { name: "确认并扫描" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "确认并扫描" }));
    expect(addComponentSource).not.toHaveBeenCalled();
    expect(scanLocalProject).not.toHaveBeenCalled();
  });

  it("有项目上下文时默认项目源，确认后携带真实 projectId", async () => {
    vi.mocked(pickFolder).mockResolvedValue({ status: "ok", path: "D:/project-ui" });
    vi.mocked(addComponentSource).mockResolvedValue({ ...source, scope: "project", projectId: "p-1" });

    const project = { id: "p-1", name: "Project 1" } as unknown as WorkspaceProject;
    render(
      <ProjectContextProvider
        value={{
          projectId: "p-1",
          selectedProject: project,
          projects: [project],
          projectsLoading: false,
          projectsError: null,
          selectProject: async () => true,
          refreshProjects: async () => [project],
        }}
      >
        <ComponentLibraryPanel />
      </ProjectContextProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "接入项目" }));
    await screen.findByText("确认接入组件源");
    expect((screen.getByRole("button", { name: "项目组件源" }) as HTMLButtonElement).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "确认并扫描" }));
    await waitFor(() =>
      expect(addComponentSource).toHaveBeenCalledWith({
        rootPath: "D:/project-ui",
        scope: "project",
        projectId: "p-1",
      }),
    );
  });
});
