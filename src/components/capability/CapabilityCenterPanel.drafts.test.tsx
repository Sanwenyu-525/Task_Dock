// @vitest-environment jsdom
//! 沿用 RouteSlot 的加载、活动上下文和 hidden 契约，实例策略取自真实功能注册表。
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CapabilityContextProfile, CapabilityRecipe, KnowledgeBase, KnowledgeDocument } from "../../lib/bridge";
import { WorkbenchPageActiveContext } from "../../lib/windowHost";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { ProjectContextProvider } from "../../workbench/ProjectContext";
import FeatureView from "../feature/FeatureView";

const api = vi.hoisted(() => ({
  capabilityKbList: vi.fn(),
  capabilityKnowledgeStats: vi.fn(),
  capabilityDocumentList: vi.fn(),
  capabilityDocumentGet: vi.fn(),
  capabilityPickerOptions: vi.fn(),
  workspaceProjectList: vi.fn(),
  capabilityContextList: vi.fn(),
  capabilityContextGet: vi.fn(),
  capabilityContextSave: vi.fn(),
  capabilityContextPreview: vi.fn(),
  capabilityRecipeList: vi.fn(),
  capabilityRecipeSave: vi.fn(),
}));
vi.mock("../../lib/bridge", () => api);

const timestamp = "2026-12-06T00:00:00Z";
const profile: CapabilityContextProfile = {
  id: "profile-a", name: "甲项目上下文", description: "", projectId: "a", scopeKind: "project",
  createdAt: timestamp, updatedAt: timestamp,
  config: { kbIds: [], skillIds: [], mcpTools: [], taskIds: [], rules: "" },
};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.capabilityKnowledgeStats.mockResolvedValue({ kbCount: 0, docCount: 0, indexedCount: 0, failedCount: 0, chunkCount: 0 });
  api.capabilityKbList.mockResolvedValue([]);
  api.workspaceProjectList.mockResolvedValue({ projects: [{ id: "a", name: "甲项目" }, { id: "b", name: "乙项目" }] });
  api.capabilityPickerOptions.mockResolvedValue({
    knowledgeBases: [], skills: [], tasks: [],
    mcpTools: [{ serverId: "srv", serverName: "资料", toolName: "search", riskLevel: "medium" }],
  });
  api.capabilityContextList.mockResolvedValue([profile]);
  api.capabilityContextGet.mockResolvedValue(profile);
  api.capabilityRecipeList.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  useGlobalSearchStore.setState({ pendingLocate: null });
});

function Routes({ projectId = null }: { projectId?: string | null }) {
  const [route, setRoute] = useState("能力中心");
  const active = route === "能力中心";
  return (
    <>
      {["首页", "任务", "能力中心"].map((name) => (
        <button key={name} onClick={() => setRoute(name)}>{name}</button>
      ))}
      <FeatureView id="page:capability" active={active} label="能力中心">
        {(Panel) => (
          <WorkbenchPageActiveContext.Provider value={active}>
            <ProjectContextProvider value={{
              projectId, selectedProject: null, projects: [], projectsLoading: false, projectsError: null,
              selectProject: async () => true, refreshProjects: async () => [],
            }}>
              <div hidden={!active}><Panel /></div>
            </ProjectContextProvider>
          </WorkbenchPageActiveContext.Provider>
        )}
      </FeatureView>
    </>
  );
}

function go(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function unloadBlocked() {
  return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

async function openEditor(name: string) {
  // 单独运行任一用例时，首次进入都需要等待真实页面模块加载。
  fireEvent.click(await screen.findByRole("tab", { name }, { timeout: 15000 }));
}

async function editRecipe() {
  await openEditor("能力配方");
  go("新建配方");
  const panel = within(screen.getByRole("tabpanel"));
  fireEvent.change(panel.getByLabelText("名称"), { target: { value: "未完成的配方" } });
  go("MCP 工具");
  fireEvent.change(panel.getByLabelText("参数 JSON 编辑器"), { target: { value: '{"query":' } });
}

async function editContext() {
  await openEditor("项目上下文");
  const panel = within(screen.getByRole("tabpanel"));
  fireEvent.change(await panel.findByDisplayValue(profile.name), { target: { value: "未完成的上下文" } });
}

it("新建配方后经首页返回，直接显示原名称和未写完的 JSON 参数", { timeout: 20000 }, async () => {
  render(<Routes />);
  await editRecipe();
  go("首页");
  expect(screen.queryByRole("tabpanel")).toBeNull();
  go("能力中心");
  expect.soft(screen.getByRole("tab", { selected: true }).textContent).toBe("能力配方");
  fireEvent.click(screen.getByRole("tab", { name: "能力配方" }));
  const panel = within(screen.getByRole("tabpanel"));
  expect.soft(panel.queryByDisplayValue("未完成的配方"), "返回编辑页仍能看到未保存的配方名称").toBeTruthy();
  expect(panel.queryByDisplayValue('{"query":'), "未写完的 JSON 参数仍在").toBeTruthy();
  expect(api.capabilityRecipeSave).not.toHaveBeenCalled();
});

it("修改项目上下文后经任务返回，原项目的草稿未被已保存版本覆盖", async () => {
  const view = render(<Routes projectId="a" />);
  await editContext();
  go("任务");
  expect(screen.queryByRole("tabpanel")).toBeNull();
  view.rerender(<Routes projectId="b" />);
  api.capabilityPickerOptions.mockClear();
  go("能力中心");
  expect.soft(screen.getByRole("tab", { selected: true }).textContent).toBe("项目上下文");
  fireEvent.click(screen.getByRole("tab", { name: "项目上下文" }));
  const panel = within(screen.getByRole("tabpanel"));
  expect((await panel.findByLabelText("名称") as HTMLInputElement).value).toBe("未完成的上下文");
  expect(api.capabilityPickerOptions).toHaveBeenCalledWith("a");
  expect(api.capabilityContextGet).toHaveBeenCalledTimes(1);
  expect(api.capabilityContextSave).not.toHaveBeenCalled();
});

it("两个草稿都存在时回到最后编辑页，取消放弃保留原稿，确认新建只替换当前稿", async () => {
  render(<Routes />);
  await editRecipe();
  await editContext();
  go("首页");
  go("能力中心");
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("项目上下文");
  fireEvent.click(await screen.findByRole("button", { name: "新建上下文" }));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "取消" }));
  const panel = within(screen.getByRole("tabpanel"));
  expect(panel.getByDisplayValue("未完成的上下文")).toBeTruthy();
  go("新建上下文");
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /放弃未保存修改/ }));
  expect((panel.getByLabelText("名称") as HTMLInputElement).value).toBe("");
  fireEvent.click(screen.getByRole("tab", { name: "能力配方" }));
  expect(within(screen.getByRole("tabpanel")).getByDisplayValue('{"query":')).toBeTruthy();
});

it("只保留未保存的编辑器，释放知识库和干净的上下文，窗口卸载时清除提示", async () => {
  const view = render(<Routes />);
  await openEditor("项目上下文");
  await screen.findByDisplayValue(profile.name);
  go("任务");
  expect(screen.queryAllByRole("tabpanel", { hidden: true })).toHaveLength(0);
  expect(unloadBlocked()).toBe(false);
  go("能力中心");
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("知识库");
  expect(api.capabilityContextList).toHaveBeenCalledTimes(1);
  await editRecipe();
  fireEvent.click(screen.getByRole("tab", { name: "项目上下文" }));
  await screen.findByDisplayValue(profile.name);
  expect(screen.getAllByRole("tabpanel", { hidden: true })).toHaveLength(3);
  go("任务");
  const retained = screen.getAllByRole("tabpanel", { hidden: true });
  expect(retained.map((el) => el.id)).toEqual(["cap-panel-recipes"]);
  expect(unloadBlocked()).toBe(true);
  view.unmount();
  expect(unloadBlocked()).toBe(false);
});

it("配方保存中切页，迟到的成功回执释放草稿，不再刷新隐藏列表", async () => {
  let resolve!: (value: CapabilityRecipe) => void;
  api.capabilityRecipeSave.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  render(<Routes />);
  await openEditor("能力配方");
  go("新建配方");
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "待保存" } });
  go("保存");
  expect(api.capabilityRecipeSave).toHaveBeenCalledTimes(1);
  go("首页");
  expect(unloadBlocked()).toBe(true);
  await act(async () => resolve({
    id: "recipe", name: "待保存", steps: [], description: "", enabled: true, projectId: null,
    recipeRevision: "rev1", createdAt: timestamp, updatedAt: timestamp,
  }));
  expect(unloadBlocked()).toBe(false);
  expect(screen.queryAllByRole("tabpanel", { hidden: true })).toHaveLength(0);
  expect(api.capabilityRecipeList).toHaveBeenCalledTimes(1);
  go("能力中心");
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("知识库");
});

it("上下文保存中切页，迟到的错误和草稿仍可见，重试时保持原归属", async () => {
  let reject!: (error: Error) => void;
  api.capabilityContextSave.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  render(<Routes />);
  await editContext();
  go("保存");
  go("任务");
  await act(async () => reject(new Error("保存暂不可用")));
  go("能力中心");
  expect(await screen.findByText(/保存暂不可用/)).toBeTruthy();
  expect(screen.getByDisplayValue("未完成的上下文")).toBeTruthy();
  const saved = { ...profile, name: "未完成的上下文" };
  api.capabilityContextSave.mockResolvedValueOnce(saved);
  api.capabilityContextList.mockResolvedValueOnce([saved]);
  await act(async () => go("保存"));
  expect(api.capabilityContextSave).toHaveBeenLastCalledWith(expect.objectContaining({
    id: "profile-a", projectId: "a", name: "未完成的上下文",
  }));
  expect(unloadBlocked()).toBe(false);
  go("任务");
  expect(screen.queryAllByRole("tabpanel", { hidden: true })).toHaveLength(0);
});

it("等待保存后预览时切页，保存成功不再向隐藏的上下文发预览和列表请求", async () => {
  let resolve!: (value: CapabilityContextProfile) => void;
  api.capabilityContextSave.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  render(<Routes />);
  await editContext();
  go("刷新预览");
  expect(api.capabilityContextSave).toHaveBeenCalledTimes(1);
  go("首页");
  await act(async () => resolve({ ...profile, name: "未完成的上下文" }));
  expect(api.capabilityContextPreview).not.toHaveBeenCalled();
  expect(api.capabilityContextList).toHaveBeenCalledTimes(1);
  expect(unloadBlocked()).toBe(false);
});

it.each(["当前页", "其他页"])("从%s定位知识文档时先显示知识库，返回配方仍有原稿", async (from) => {
  const base: KnowledgeBase = {
    id: "kb", name: "参考库", kind: "personal", ownership: "global", docCount: 1, indexedCount: 1, failedCount: 0,
    description: "", projectId: null, workspaceId: null, favorite: false, createdAt: timestamp, updatedAt: timestamp,
  };
  const doc: KnowledgeDocument = {
    id: "doc", kbId: base.id, title: "参考笔记", status: "indexed", sourceKind: "text", sourceMode: "imported",
    sourcePath: null, chunkCount: 1, sizeBytes: 16, mime: "text/plain", contentHash: "hash", error: "",
    indexedAt: timestamp, createdAt: timestamp, updatedAt: timestamp,
  };
  api.capabilityKbList.mockResolvedValue([base]);
  api.capabilityDocumentList.mockResolvedValue({ documents: [doc], total: 1, offset: 0, limit: 50, hasMore: false });
  api.capabilityDocumentGet.mockResolvedValue({ ...doc, content: "知识搜索命中的正文", truncated: false, links: [] });
  render(<Routes />);
  await editRecipe();
  if (from === "其他页") go("任务");
  act(() => {
    useGlobalSearchStore.getState().requestLocate({
      category: "knowledge", id: doc.id, kind: "document", parentId: base.id, keyword: "搜索",
    });
  });
  if (from === "其他页") {
    expect(api.capabilityDocumentGet).not.toHaveBeenCalled();
    go("能力中心");
  }
  const panel = within(await screen.findByRole("tabpanel", { name: "知识库" }));
  expect(await panel.findByText("知识搜索命中的正文")).toBeTruthy();
  expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(1);
  expect(api.capabilityRecipeList).toHaveBeenCalledTimes(1);
  expect(useGlobalSearchStore.getState().pendingLocate).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "能力配方" }));
  expect(within(screen.getByRole("tabpanel")).getByDisplayValue('{"query":')).toBeTruthy();
});
