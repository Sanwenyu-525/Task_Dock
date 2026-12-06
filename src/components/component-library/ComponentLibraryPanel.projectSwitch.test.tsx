/**
 * @vitest-environment jsdom
 *
 * V3.1.1 P1：项目切换必须重新校验 sourceId，清空旧项目数据，取消过期请求。
 * 覆盖 A → B → A 与切换时正在加载的竞态；不允许旧项目结果覆盖新项目。
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 本组只验证项目与异步请求身份。大目录与真实组件在面板、清单和浏览器验收中覆盖。
vi.mock("../../lib/componentLibrary/builtinCatalog.generated", async (original) => {
  const { BUILTIN_CATALOG: catalog } = await original<typeof import("../../lib/componentLibrary/builtinCatalog.generated")>();
  return { BUILTIN_CATALOG: { ...catalog, assets: catalog.assets.slice(0, 1), styleAssets: [], hooks: [], tokens: [] } };
});

vi.mock("../../lib/componentLibrary/ipc", () => ({
  listComponentSources: vi.fn(),
  listScannedComponents: vi.fn(),
  listScannedTokens: vi.fn().mockResolvedValue([]),
  addComponentSource: vi.fn(),
  removeComponentSource: vi.fn(),
  probeProjectFramework: vi.fn(),
  prepareComponentScan: vi.fn(),
  commitComponentScan: vi.fn(),
}));

vi.mock("../../lib/componentLibrary/scanner", () => ({
  scanLocalProject: vi.fn(),
}));

import ComponentLibraryPanel from "./ComponentLibraryPanel";
import {
  listComponentSources,
  listScannedComponents,
} from "../../lib/componentLibrary/ipc";
import { scanLocalProject } from "../../lib/componentLibrary/scanner";
import { ProjectContextProvider } from "../../workbench/ProjectContext";
import type { WorkspaceProject } from "../../lib/bridge";
import type { ExternalSourceSummary as ComponentSourceSummary, ExternalAssetMeta as ScannedComponentMeta } from "../../lib/componentLibrary/externalTypes";

const project = (id: string) => ({ id, name: `项目 ${id}` }) as unknown as WorkspaceProject;

const globalSource: ComponentSourceSummary = {
  id: "global-ui",
  name: "全局 UI",
  sourceKind: "local_project",
  scope: "global",
  projectId: null,
  rootPath: "D:/global-ui",
  framework: "react",
  scanStatus: "succeeded",
  componentCount: 1,
  publishedScanId: null, publishedScanAt: null, publishedStatus: null, lastScanReport: null,
  lastScanAt: null,
  lastError: null,
};

const sourceFor = (id: string, projectId: string, name: string): ComponentSourceSummary => ({
  ...globalSource,
  id,
  name,
  scope: "project",
  projectId,
  componentCount: 1,
});

function scanned(sourceId: string, name: string): ScannedComponentMeta {
  return {
    id: `scan:${sourceId}:${name}`,
    sourceId,
    name,
    exportName: name,
    exportKind: "named",
    relativeFilePath: `src/${name}.tsx`,
    lineStart: 1,
    category: "basic",
    categoryOrigin: "detected",
    description: `${name} 的测试条目`,
    props: [],
    propsTypeName: null,
    parseStatus: "complete",
    contentHash: `hash-${name}`,
    assetType: "react-component", moduleGroup: "ui", layer: "primitive", visibility: "module",
    catalogScope: "engineering", reuseGroup: "none", catalogOrigin: "detected",
    aliases: [], exportNames: [name], lineEnd: 2, diagnostics: [], style: null, dependencyModules: [], usageLocations: [],
    previewMode: "metadata_only",
  };
}

const sourcesByProject: Record<string, ComponentSourceSummary[]> = {
  "p-a": [globalSource, sourceFor("a-source", "p-a", "A 私有")],
  "p-b": [globalSource, sourceFor("b-source", "p-b", "B 私有")],
};

function renderPanel(projectId: string) {
  const value = {
    projectId,
    selectedProject: project(projectId),
    projects: [project("p-a"), project("p-b")],
    projectsLoading: false,
    projectsError: null,
    selectProject: async () => true,
    refreshProjects: async () => [],
  };
  return render(
    <ProjectContextProvider value={value}>
      <ComponentLibraryPanel />
    </ProjectContextProvider>,
  );
}

async function chooseSource(label: RegExp) {
  fireEvent.click(screen.getByRole("combobox", { name: "数据源" }));
  fireEvent.click(await screen.findByRole("option", { name: label }));
  fireEvent.click(screen.getByRole("tab", { name: "工程索引" }));
}

beforeEach(() => {
  vi.mocked(listComponentSources).mockReset();
  vi.mocked(listScannedComponents).mockReset();
  vi.mocked(listScannedComponents).mockImplementation(async (sourceId: string) => {
    if (sourceId === "a-source") return [scanned("a-source", "AOnlyComponent")];
    if (sourceId === "b-source") return [scanned("b-source", "BOnlyComponent")];
    return [];
  });
  vi.mocked(listComponentSources).mockImplementation(async (projectId?: string | null) => {
    return sourcesByProject[projectId ?? ""] ?? [globalSource];
  });
});

afterEach(() => cleanup());

describe("ComponentLibraryPanel 项目切换", () => {
  it("部分扫描保留完整快照，设计页和空结果仍显示扫描边界", async () => {
    const source: ComponentSourceSummary = {
      ...sourceFor("a-source", "p-a", "A 私有"),
      scanStatus: "partial", publishedStatus: "complete", publishedScanId: "previous",
      publishedScanAt: "2026-12-01", lastScanAt: "2026-12-05",
      lastScanReport: { filesSeen: 8, filesParsed: 6, filesSkipped: 2, componentsFound: 1, tokensFound: 0,
        truncated: true, budgetExceeded: false, importsUnresolved: 0, skippedReasons: { oversized: 2 }, errors: [] },
    };
    vi.mocked(listComponentSources).mockResolvedValue([source]);
    renderPanel("p-a");
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-a"));
    await chooseSource(/A 私有/);
    await screen.findByText("AOnlyComponent");
    fireEvent.click(screen.getByText(/扫描范围不完整/));
    expect(screen.getByText("当前显示最近一次完整索引。")).toBeTruthy();
    expect(screen.getByText("oversized × 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "设计系统" }));
    fireEvent.change(screen.getByLabelText("搜索组件"), { target: { value: "unknown-asset" } });
    expect(screen.getByText("索引不完整，更多资产可能尚未收录。")).toBeTruthy();
  });

  it("A → B → A：私有源不残留，无效 sourceId 回退 builtin，旧项目数据清空", async () => {
    const view = renderPanel("p-a");
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-a"));

    await chooseSource(/A 私有/);
    await waitFor(() => expect(screen.getByText("AOnlyComponent")).toBeTruthy());

    view.rerender(
      <ProjectContextProvider
        value={{
          projectId: "p-b",
          selectedProject: project("p-b"),
          projects: [project("p-a"), project("p-b")],
          projectsLoading: false,
          projectsError: null,
          selectProject: async () => true,
          refreshProjects: async () => [],
        }}
      >
        <ComponentLibraryPanel />
      </ProjectContextProvider>,
    );

    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-b"));
    expect(screen.queryByText("AOnlyComponent")).toBeNull();
    expect(listScannedComponents).not.toHaveBeenCalledWith("a-source", "p-b");
    expect(screen.getByRole("combobox", { name: "数据源" }).textContent).toContain("Task Dock 内置");

    // 新项目的私有源与全局源都可用；旧项目私有源不出现。
    fireEvent.click(screen.getByRole("combobox", { name: "数据源" }));
    await screen.findByRole("option", { name: /B 私有/ });
    await screen.findByRole("option", { name: /全局 UI/ });
    expect(screen.queryByRole("option", { name: /A 私有/ })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /B 私有/ }));
    await waitFor(() => expect(screen.getByText("BOnlyComponent")).toBeTruthy());
    expect(screen.queryByText("AOnlyComponent")).toBeNull();

    // 再切回 A，B 私有源同样不得残留。
    view.rerender(
      <ProjectContextProvider
        value={{
          projectId: "p-a",
          selectedProject: project("p-a"),
          projects: [project("p-a"), project("p-b")],
          projectsLoading: false,
          projectsError: null,
          selectProject: async () => true,
          refreshProjects: async () => [],
        }}
      >
        <ComponentLibraryPanel />
      </ProjectContextProvider>,
    );
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-a"));
    expect(screen.queryByText("BOnlyComponent")).toBeNull();
    await chooseSource(/A 私有/);
    await waitFor(() => expect(screen.getByText("AOnlyComponent")).toBeTruthy());
  });

  it("切换项目时正在加载的旧请求被取消，晚到的旧结果不能覆盖新项目", async () => {
    let resolveA: ((value: ScannedComponentMeta[]) => void) | undefined;
    const slowA = new Promise<ScannedComponentMeta[]>((resolve) => {
      resolveA = resolve;
    });
    vi.mocked(listScannedComponents).mockImplementation(async (sourceId: string) => {
      if (sourceId === "a-source") return slowA;
      if (sourceId === "b-source") return [scanned("b-source", "BOnlyComponent")];
      return [];
    });

    const view = renderPanel("p-a");
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-a"));
    await chooseSource(/A 私有/);
    await waitFor(() => expect(listScannedComponents).toHaveBeenCalledWith("a-source", "p-a"));

    view.rerender(
      <ProjectContextProvider
        value={{
          projectId: "p-b",
          selectedProject: project("p-b"),
          projects: [project("p-a"), project("p-b")],
          projectsLoading: false,
          projectsError: null,
          selectProject: async () => true,
          refreshProjects: async () => [],
        }}
      >
        <ComponentLibraryPanel />
      </ProjectContextProvider>,
    );
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-b"));
    await chooseSource(/B 私有/);
    await waitFor(() => expect(screen.getByText("BOnlyComponent")).toBeTruthy());

    resolveA?.([scanned("a-source", "AOnlyComponent")]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText("AOnlyComponent")).toBeNull();
    expect(screen.getByText("BOnlyComponent")).toBeTruthy();
    expect(screen.queryByText("正在读取组件索引…")).toBeNull();
  });

  it("A 扫描中 → B：中止旧扫描、清除扫描 banner，不残留 loading", async () => {
    vi.mocked(scanLocalProject).mockImplementation(
      () => new Promise(() => undefined) as ReturnType<typeof scanLocalProject>,
    );
    const view = renderPanel("p-a");
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-a"));
    await chooseSource(/A 私有/);
    await waitFor(() => expect(screen.getByText("AOnlyComponent")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "重新扫描" }));
    expect(await screen.findByText("读取项目文件…")).toBeTruthy();

    view.rerender(
      <ProjectContextProvider
        value={{
          projectId: "p-b",
          selectedProject: project("p-b"),
          projects: [project("p-a"), project("p-b")],
          projectsLoading: false,
          projectsError: null,
          selectProject: async () => true,
          refreshProjects: async () => [],
        }}
      >
        <ComponentLibraryPanel />
      </ProjectContextProvider>,
    );
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-b"));
    expect(screen.queryByText("读取项目文件…")).toBeNull();
    expect(screen.queryByText("正在读取组件索引…")).toBeNull();
    expect(screen.getByRole("combobox", { name: "数据源" }).textContent).toContain(
      "Task Dock 内置",
    );
  });

  it("切换过程中源被删除：回退 builtin，不显示旧私有源数据", async () => {
    vi.mocked(listComponentSources).mockImplementation(async (projectId?: string | null) => {
      if (projectId === "p-b") return [globalSource];
      return sourcesByProject[projectId ?? ""] ?? [globalSource];
    });
    const view = renderPanel("p-a");
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-a"));
    await chooseSource(/A 私有/);
    await waitFor(() => expect(screen.getByText("AOnlyComponent")).toBeTruthy());

    view.rerender(
      <ProjectContextProvider
        value={{
          projectId: "p-b",
          selectedProject: project("p-b"),
          projects: [project("p-a"), project("p-b")],
          projectsLoading: false,
          projectsError: null,
          selectProject: async () => true,
          refreshProjects: async () => [],
        }}
      >
        <ComponentLibraryPanel />
      </ProjectContextProvider>,
    );
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-b"));
    expect(screen.queryByText("AOnlyComponent")).toBeNull();
    expect(screen.getByRole("combobox", { name: "数据源" }).textContent).toContain(
      "Task Dock 内置",
    );
    fireEvent.click(screen.getByRole("combobox", { name: "数据源" }));
    await screen.findByRole("option", { name: /全局 UI/ });
    expect(screen.queryByRole("option", { name: /A 私有|B 私有/ })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /全局 UI/ }));
    await waitFor(() => expect(listScannedComponents).toHaveBeenCalledWith("global-ui", "p-b"));
  });

  it("新项目源列表加载失败：仍可浏览 builtin，不出现永久 loading", async () => {
    vi.mocked(listComponentSources).mockImplementation(async (projectId?: string | null) => {
      if (projectId === "p-b") throw new Error("source list unavailable");
      return sourcesByProject[projectId ?? ""] ?? [globalSource];
    });
    const view = renderPanel("p-a");
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-a"));
    await chooseSource(/A 私有/);
    await waitFor(() => expect(screen.getByText("AOnlyComponent")).toBeTruthy());

    view.rerender(
      <ProjectContextProvider
        value={{
          projectId: "p-b",
          selectedProject: project("p-b"),
          projects: [project("p-a"), project("p-b")],
          projectsLoading: false,
          projectsError: null,
          selectProject: async () => true,
          refreshProjects: async () => [],
        }}
      >
        <ComponentLibraryPanel />
      </ProjectContextProvider>,
    );
    await waitFor(() => expect(listComponentSources).toHaveBeenCalledWith("p-b"));
    expect(screen.queryByText("AOnlyComponent")).toBeNull();
    expect(screen.queryByText("正在读取组件索引…")).toBeNull();
    expect(screen.getByRole("combobox", { name: "数据源" }).textContent).toContain(
      "Task Dock 内置",
    );
  });
});
