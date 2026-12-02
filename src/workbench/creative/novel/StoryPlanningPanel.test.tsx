/**
 * @vitest-environment jsdom
 */
//! 小说 Phase 1「故事规划」前端测试：快照渲染、三页签、企划保存、大纲节点保存/新建、
//! 剧情线保存与归档只读。只 mock 本目录 IPC 包装层。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelStoryPlanningSnapshot: vi.fn(),
  novelStoryBriefSave: vi.fn(),
  novelOutlineNodeSave: vi.fn(),
  novelOutlineNodeDelete: vi.fn(),
  novelOutlineNodeDeleteImpact: vi.fn(),
  novelOutlineNodeMove: vi.fn(),
  novelOutlineReorder: vi.fn(),
  novelPlotlineSave: vi.fn(),
  novelPlotlineDelete: vi.fn(),
  novelPlotlineDeleteImpact: vi.fn(),
  novelPlotlineReorder: vi.fn(),
  novelOutlineNodePlotlinesSet: vi.fn(),
  novelChapterList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { StoryPlanningPanel } from "./StoryPlanningPanel";
import { activeModuleGuard } from "../../../lib/moduleGuard";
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
    briefRevision: 1,
    outlineRevision: 1,
    plotlineRevision: 1,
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
  api.novelOutlineNodeSave.mockResolvedValue({ ...childNode, revision: 2, plotlineIds: ["pl1"] });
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
  it("加载快照后显示三个页签、企划内容与计数", async () => {
    renderPanel();

    expect(await screen.findByText("故事企划")).toBeTruthy();
    // 默认查看态：已保存企划以只读值呈现，不直接铺开输入框。
    expect(screen.getByText("长夜之后")).toBeTruthy();
    expect(screen.getByRole("button", { name: /编辑企划/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /企划/ }).textContent).toContain("已建立");
    expect(screen.getByRole("tab", { name: /大纲/ }).textContent).toContain("2");
    expect(screen.getByRole("tab", { name: /剧情线/ }).textContent).toContain("1");
  });

  it("保存企划：查看态进入编辑、修改草稿后交给类型化 IPC，并刷新快照", async () => {
    renderPanel();
    expect(await screen.findByText("故事企划")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /编辑企划/ }));

    const title = await screen.findByDisplayValue("长夜之后");
    fireEvent.change(title, { target: { value: "长夜之后 2" } });
    expect(screen.getByText("有未保存修改")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存企划" }));

    await waitFor(() =>
      expect(api.novelStoryBriefSave).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ title: "长夜之后 2", status: "draft" }),
        1,
      ),
    );
    await waitFor(() => expect(api.novelStoryPlanningSnapshot).toHaveBeenCalledTimes(2));
  });

  it("企划分组：基础信息 / 核心定位 / 故事梗概 / 计划与约束，右栏只解释现有字段", async () => {
    renderPanel();
    await screen.findByText("故事企划");

    expect(screen.getByRole("heading", { name: "基础信息" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "核心定位" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "故事梗概" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "计划与约束" })).toBeTruthy();

    // 查看态数值来自已保存企划：audience / tone / premise
    const basics = screen.getByRole("region", { name: "基础信息" });
    expect(within(basics).getByText("青少年")).toBeTruthy();
    const positioning = screen.getByRole("region", { name: "核心定位" });
    expect(within(positioning).getByText("克制")).toBeTruthy();
    expect(within(positioning).getByText("失忆少年寻找名字")).toBeTruthy();

    // 右栏字段说明只列字段用途与校验上限，不编造参考作品 / 标签 / 推荐
    const help = screen.getByRole("region", { name: "字段说明" });
    expect(within(help).getByText(/必填，最多 200 字/)).toBeTruthy();
    expect(within(help).getByText(/最多 100000 字/)).toBeTruthy();
    expect(screen.queryByText(/参考作品/)).toBeNull();
    expect(screen.queryByText(/推荐题材/)).toBeNull();
  });

  it("取消编辑：恢复已保存基线并回到查看态，不调用保存 IPC", async () => {
    renderPanel();
    await screen.findByText("故事企划");
    fireEvent.click(screen.getByRole("button", { name: /编辑企划/ }));
    const title = await screen.findByDisplayValue("长夜之后");
    fireEvent.change(title, { target: { value: "被丢弃的标题" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(screen.getByText("长夜之后")).toBeTruthy();
    expect(screen.queryByDisplayValue("被丢弃的标题")).toBeNull();
    expect(screen.queryByRole("button", { name: "保存企划" })).toBeNull();
    expect(api.novelStoryBriefSave).not.toHaveBeenCalled();
  });

  it("未保存修改注册模块守卫，取消后恢复为非脏", async () => {
    renderPanel();
    await screen.findByText("故事企划");
    fireEvent.click(screen.getByRole("button", { name: /编辑企划/ }));
    const title = await screen.findByDisplayValue("长夜之后");
    fireEvent.change(title, { target: { value: "草稿标题" } });

    const dirtyGuard = activeModuleGuard();
    expect(dirtyGuard?.isDirty()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(activeModuleGuard()?.isDirty()).toBe(false);
  });

  it("没有企划时显示创建引导，创建后进入编辑态", async () => {
    api.novelStoryPlanningSnapshot.mockResolvedValueOnce(
      snapshot({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] }),
    );
    renderPanel();
    expect(await screen.findByText("还没有故事企划")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /创建企划/ }));
    expect(await screen.findByDisplayValue("小说 A")).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存企划" })).toBeTruthy();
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
        1,
        ["pl1"],
      ),
    );
    expect(api.novelOutlineNodePlotlinesSet).not.toHaveBeenCalled();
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
        1,
        [],
      ),
    );
  });

  it("大纲空态：章节数/字数/未归入章节由真实数据计算，能力与类型只来自现有字段", async () => {
    api.novelStoryPlanningSnapshot.mockResolvedValueOnce(
      snapshot({ nodes: [], plotlines: [], nodePlotlines: [] }),
    );
    api.novelChapterList.mockResolvedValueOnce({
      chapters: [
        {
          id: "ch1",
          projectId: "p1",
          volumeId: null,
          title: "第一章",
          wordCount: 1200,
          sortOrder: 0,
          createdAt: "2026-11-26T09:00:00+00:00",
          updatedAt: "2026-11-26T09:00:00+00:00",
        },
        {
          id: "ch2",
          projectId: "p1",
          volumeId: null,
          title: "第二章",
          wordCount: 800,
          sortOrder: 1,
          createdAt: "2026-11-26T09:00:00+00:00",
          updatedAt: "2026-11-26T09:00:00+00:00",
        },
      ],
    });

    renderPanel();
    fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));

    expect(await screen.findByText("还没有建立结构化大纲")).toBeTruthy();
    // 章节数与总字数由 novel_chapter_list 真实求和：2 章 / 2000 字；未归入章节等于全部章节
    expect(screen.getByText(/2 章正文（共 2,000 字）/)).toBeTruthy();
    expect(screen.getByText(/其中未归入大纲 2 章/)).toBeTruthy();
    // 空态用统一 EmptyState 大空态：标题 + 说明 + 主/次操作，不铺伪能力 chip
    expect(screen.queryByText("关联人物")).toBeNull();
    expect(screen.getByRole("button", { name: /创建第一个大纲节点/ })).toBeTruthy();

    // 大纲是创作计划，不是正文：说明里明确边界
    expect(screen.getByText(/大纲是创作计划，不是正文/)).toBeTruthy();

    // 「新建剧情线」跳转剧情线页签，不在大纲空态内伪造剧情线创建表单
    fireEvent.click(screen.getByRole("button", { name: "新建剧情线" }));
    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: /剧情线/ }).getAttribute("aria-selected"),
      ).toBe("true"),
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
        1,
      ),
    );
  });

  it("归档只读：企划以只读态展示，编辑入口禁用并显示原因", async () => {
    renderPanel(true);

    expect(await screen.findByText(/项目已归档，故事规划只读/)).toBeTruthy();
    expect(screen.getByText("长夜之后")).toBeTruthy();
    expect(screen.queryByDisplayValue("长夜之后")).toBeNull();
    const edit = screen.getByRole("button", { name: /编辑企划/ });
    expect((edit as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "保存企划" })).toBeNull();
  });
});
