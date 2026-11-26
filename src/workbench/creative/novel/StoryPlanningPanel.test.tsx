/**
 * @vitest-environment jsdom
 */
//! 小说 Phase 1「故事规划」前端测试：快照渲染、三页签、企划保存、大纲节点保存/新建、
//! 剧情线保存与归档只读。只 mock 本目录 IPC 包装层。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelStoryPlanningSnapshot: vi.fn(),
  novelStoryBriefSave: vi.fn(),
  novelOutlineNodeSave: vi.fn(),
  novelOutlineNodeDelete: vi.fn(),
  novelOutlineNodeMove: vi.fn(),
  novelOutlineReorder: vi.fn(),
  novelPlotlineSave: vi.fn(),
  novelPlotlineDelete: vi.fn(),
  novelPlotlineReorder: vi.fn(),
  novelOutlineNodePlotlinesSet: vi.fn(),
  novelChapterList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { StoryPlanningPanel } from "./StoryPlanningPanel";
import type {
  NovelOutlineNode,
  NovelPlotline,
  NovelStoryBrief,
  NovelStoryPlanningSnapshot,
} from "./storyPlanning";

const base = {
  projectId: "p1",
  projectName: "小说 A",
  kind: "novel" as const,
  rootPath: null,
  rootExists: false,
  devProjectId: null,
  switchModule: vi.fn(),
};

const brief: NovelStoryBrief = {
  projectId: "p1",
  title: "长夜之后",
  genre: ["奇幻"],
  audience: "青少年",
  premise: "失忆少年寻找名字",
  logline: "",
  theme: "",
  synopsis: "",
  tone: "克制",
  povStrategy: "",
  tense: "",
  plannedDeadline: null,
  constraints: [],
  status: "draft",
  createdAt: "2026-11-26T09:00:00+00:00",
  updatedAt: "2026-11-26T09:00:00+00:00",
};

const rootNode: NovelOutlineNode = {
  id: "n1",
  projectId: "p1",
  parentId: null,
  nodeKind: "act",
  title: "第一幕",
  summary: "",
  status: "planned",
  targetChapterId: null,
  sortOrder: 0,
  createdAt: "2026-11-26T09:00:00+00:00",
  updatedAt: "2026-11-26T09:00:00+00:00",
};

const childNode: NovelOutlineNode = {
  ...rootNode,
  id: "n2",
  parentId: "n1",
  nodeKind: "chapter_ref",
  title: "第一章计划",
  status: "drafting",
  targetChapterId: "ch1",
};

const plotline: NovelPlotline = {
  id: "pl1",
  projectId: "p1",
  name: "寻名主线",
  kind: "main",
  coreQuestion: "他能找回名字吗？",
  summary: "",
  status: "active",
  sortOrder: 0,
  createdAt: "2026-11-26T09:00:00+00:00",
  updatedAt: "2026-11-26T09:00:00+00:00",
};

function snapshot(overrides: Partial<NovelStoryPlanningSnapshot> = {}): NovelStoryPlanningSnapshot {
  return {
    brief,
    nodes: [rootNode, childNode],
    plotlines: [plotline],
    nodePlotlines: [
      {
        id: "l1",
        projectId: "p1",
        nodeId: "n2",
        plotlineId: "pl1",
        createdAt: "2026-11-26T09:00:00+00:00",
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelStoryPlanningSnapshot.mockResolvedValue(snapshot());
  api.novelChapterList.mockResolvedValue({
    chapters: [
      {
        id: "ch1",
        projectId: "p1",
        volumeId: null,
        title: "第一章",
        wordCount: 0,
        sortOrder: 0,
        createdAt: "2026-11-26T09:00:00+00:00",
        updatedAt: "2026-11-26T09:00:00+00:00",
      },
    ],
  });
  api.novelStoryBriefSave.mockResolvedValue(brief);
  api.novelOutlineNodeSave.mockResolvedValue(childNode);
  api.novelOutlineNodePlotlinesSet.mockResolvedValue([]);
  api.novelPlotlineSave.mockResolvedValue(plotline);
  api.novelPlotlineDelete.mockResolvedValue({ ok: true });
});

afterEach(() => cleanup());

function renderPanel(archived = false) {
  return render(
    <StoryPlanningPanel {...base} archived={archived} onNotice={vi.fn()} />,
  );
}

describe("StoryPlanningPanel", () => {
  it("加载快照后显示三个页签、企划表单与计数", async () => {
    renderPanel();

    expect(await screen.findByText("故事企划")).toBeTruthy();
    expect(screen.getByDisplayValue("长夜之后")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /企划/ }).textContent).toContain("已建立");
    expect(screen.getByRole("tab", { name: /大纲/ }).textContent).toContain("2");
    expect(screen.getByRole("tab", { name: /剧情线/ }).textContent).toContain("1");
  });

  it("保存企划：把草稿交给类型化 IPC，并刷新快照", async () => {
    renderPanel();
    const title = await screen.findByDisplayValue("长夜之后");
    fireEvent.change(title, { target: { value: "长夜之后 2" } });
    fireEvent.click(screen.getByRole("button", { name: "保存企划" }));

    await waitFor(() =>
      expect(api.novelStoryBriefSave).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ title: "长夜之后 2", status: "draft" }),
      ),
    );
    await waitFor(() => expect(api.novelStoryPlanningSnapshot).toHaveBeenCalledTimes(2));
  });

  it("大纲页：选中子节点保存时同步节点与剧情线关联", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));
    expect(await screen.findByText("第一幕")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /第一章计划/ }));
    // 节点摘要为空时页面上有多个空输入，按 id 精确定位。
    fireEvent.change(document.getElementById("outline-summary")!, {
      target: { value: "开场冲突" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存节点" }));

    await waitFor(() =>
      expect(api.novelOutlineNodeSave).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ title: "第一章计划", summary: "开场冲突" }),
        "n2",
      ),
    );
    expect(api.novelOutlineNodePlotlinesSet).toHaveBeenCalledWith("p1", "n2", ["pl1"]);
  });

  it("大纲页：从顶层节点新建子节点，父级与初始排序正确", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));
    fireEvent.click(await screen.findByRole("button", { name: /第一幕/ }));
    fireEvent.click(screen.getByRole("button", { name: "新建子节点" }));

    const title = await screen.findByLabelText("标题");
    fireEvent.change(title, { target: { value: "第二章计划" } });
    fireEvent.click(screen.getByRole("button", { name: "创建节点" }));

    await waitFor(() =>
      expect(api.novelOutlineNodeSave).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ parentId: "n1", title: "第二章计划", sortOrder: 1 }),
        null,
      ),
    );
  });

  it("剧情线页：新建剧情线并保存", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("tab", { name: /剧情线/ }));
    expect(await screen.findByText("寻名主线")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "新建剧情线" }));
    fireEvent.change(await screen.findByLabelText("名称"), {
      target: { value: "失踪真相" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建剧情线" }));

    await waitFor(() =>
      expect(api.novelPlotlineSave).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ name: "失踪真相", kind: "main", status: "planned" }),
        null,
      ),
    );
  });

  it("归档只读：企划字段与保存按钮全部禁用并显示原因", async () => {
    renderPanel(true);

    expect(await screen.findByText(/项目已归档，故事规划只读/)).toBeTruthy();
    const title = await screen.findByDisplayValue("长夜之后");
    expect((title as HTMLInputElement).disabled).toBe(true);
    const save = screen.getByRole("button", { name: "保存企划" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
  });
});
