/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NovelStoryBrief, NovelOutlineNode, NovelStoryPlanningSnapshot } from "./storyPlanning";
import type { NovelChapterSummary } from "./types";

const api = vi.hoisted(() => ({
  novelStoryPlanningSnapshot: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
  novelOutlineNodeSave: vi.fn(),
  novelOutlineNodeMove: vi.fn(),
  novelOutlineReorder: vi.fn(),
  novelOutlineNodeDelete: vi.fn(),
  novelOutlineNodePlotlinesSet: vi.fn(),
  novelStoryBriefSave: vi.fn(),
  novelPlotlineSave: vi.fn(),
  novelPlotlineReorder: vi.fn(),
  novelPlotlineDelete: vi.fn(),
  novelPlotlineDeleteImpact: vi.fn(),
}));
const operation = vi.hoisted(() => ({ refresh: () => {} }));

vi.mock("./ipc", () => api);
vi.mock("./outlineBriefIpc", async (load) => ({
  ...await load<typeof import("./outlineBriefIpc")>(),
  novelOutlineBriefRefsList: async (projectId: string, { nodeId }: { nodeId?: string } = {}) => ({
    projectId, briefRevision: 1,
    nodes: nodeId ? [{ nodeId, nodeTitle: "", chapterId: null, refsVersion: 0, fields: [] }] : [],
  }),
}));
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({
  useProjectOperationRefresh: (_id: string, _kinds: readonly string[], refresh: () => void) => {
    operation.refresh = refresh;
  },
}));

import { StoryPlanningPanel } from "./StoryPlanningPanel";

const brief: NovelStoryBrief = {
  projectId: "p1",
  title: "长夜",
  genre: [],
  audience: "",
  premise: "",
  logline: "",
  theme: "",
  synopsis: "",
  tone: "",
  povStrategy: "",
  tense: "",
  plannedDeadline: null,
  constraints: [],
  status: "draft",
  createdAt: "t",
  updatedAt: "t",
};

const chapters: NovelChapterSummary[] = [
  { id: "c1", projectId: "p1", volumeId: null, title: "第一章", wordCount: 1200, sortOrder: 0, createdAt: "t", updatedAt: "t" },
  { id: "c2", projectId: "p1", volumeId: null, title: "第二章", wordCount: 800, sortOrder: 1, createdAt: "t", updatedAt: "t" },
];

function makeNode(
  id: string,
  parentId: string | null,
  sortOrder: number,
  overrides: Partial<NovelOutlineNode> = {},
): NovelOutlineNode {
  return {
    id,
    projectId: "p1",
    parentId,
    nodeKind: "beat",
    title: id,
    summary: "",
    status: "planned",
    targetChapterId: null,
    sortOrder,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<NovelStoryPlanningSnapshot> = {}): NovelStoryPlanningSnapshot {
  return { brief, briefRevision: 1, outlineRevision: 1, nodes: [], plotlines: [], nodePlotlines: [], ...overrides };
}

function renderPanel(archived = false, overrides: Partial<Parameters<typeof StoryPlanningPanel>[0]> = {}) {
  return render(
    <StoryPlanningPanel
      projectId="p1"
      projectName="小说"
      kind="novel"
      rootPath={null}
      rootExists={false}
      devProjectId={null}
      switchModule={vi.fn()}
      archived={archived}
      onNotice={vi.fn()}
      {...overrides}
    />,
  );
}

const textOf = (el: Element | null | undefined) => el?.textContent ?? "";
const dataState = (el: Element | null | undefined) => el?.getAttribute("data-state");

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  api.novelStoryPlanningSnapshot.mockResolvedValue(makeSnapshot());
  api.novelChapterList.mockResolvedValue({ chapters });
  api.novelVolumeList.mockResolvedValue({ volumes: [], truncated: false });
});

it.each(["outline", "plotline"] as const)("从图谱按 ID 打开第二份同名 %s 记录", async (kind) => {
  const nodes = ["a", "b"].map((id, index) => makeNode(id, null, index, { title: "同名节点", summary: `大纲 ${id}` }));
  const plotlines = nodes.map(node => ({ id: node.id, projectId: "p1", name: "同名主线", kind: "main" as const,
    coreQuestion: "", summary: `剧情线 ${node.id}`, status: "planned" as const, sortOrder: node.sortOrder, createdAt: "t", updatedAt: "t" }));
  api.novelStoryPlanningSnapshot.mockResolvedValue(makeSnapshot({ nodes, plotlines, plotlineRevision: 1 }));
  const onNavigationConsumed = vi.fn();
  renderPanel(true, { navigationRequest: { id: "open-b", createdAt: Date.now(), target: kind === "outline"
    ? { moduleId: "storyPlanning", outlineNodeId: "b" } : { moduleId: "storyPlanning", plotlineId: "b" } }, onNavigationConsumed });
  expect(await screen.findByDisplayValue(kind === "outline" ? "大纲 b" : "剧情线 b")).toBeTruthy();
  expect(onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("open-b");
});

it("支线按持久 ID 打开同名节点，节点可以返回来源或打开另一条已保存主线", async () => {
  const nodes = [makeNode("n1", null, 0, { title: "港口" }), makeNode("n2", null, 1, { title: "港口" })];
  const plotlines = ["one", "two"].map((id, index) => ({
    id, projectId: "p1", kind: "sub" as const, name: "回信", summary: `作者记号 ${id}`,
    status: "planned" as const, coreQuestion: "", sortOrder: index, createdAt: "t", updatedAt: "t",
  }));
  const nodePlotlines = plotlines.map(line => ({ projectId: "p1", id: line.id + "-link", nodeId: "n2", plotlineId: line.id, createdAt: "t" }));
  api.novelStoryPlanningSnapshot.mockResolvedValue(makeSnapshot({ nodes, plotlines, plotlineRevision: 2, nodePlotlines }));
  renderPanel(true, { initialTab: "plotlines" });
  await screen.findByDisplayValue("作者记号 one");
  const pick = document.querySelector<HTMLButtonElement>('button[data-plotline-id="two"]')!;
  fireEvent.click(pick);
  const open = () => fireEvent.click(screen.getByRole("button", { name: /打开大纲节点：港口/ }));
  open();
  const back = await screen.findByRole("button", { name: "返回来源剧情线" });
  expect(back.closest("[data-outline-node-id]")?.getAttribute("data-outline-node-id")).toBe("n2");
  fireEvent.click(back);
  await screen.findByDisplayValue("作者记号 two");
  open();
  fireEvent.click(await screen.findByRole("button", { name: /查看剧情线：回信.*作者记号 one/ }));
  expect(await screen.findByDisplayValue("作者记号 one")).toBeTruthy();
});

it("点击后重读已被解除的关联，留在原剧情线并更新清单", async () => {
  const node = makeNode("n", null, 0, { title: "码头" });
  const line = { id: "line", projectId: "p1", kind: "sub" as const, status: "planned" as const, name: "归航",
    coreQuestion: "", summary: "", sortOrder: 0, createdAt: "t", updatedAt: "t" };
  const snapshot = makeSnapshot({ nodes: [node], plotlines: [line], plotlineRevision: 1 });
  api.novelStoryPlanningSnapshot.mockResolvedValueOnce({ ...snapshot, nodePlotlines: [
    { id: "link", projectId: "p1", nodeId: node.id, plotlineId: line.id, createdAt: "t" },
  ] }).mockResolvedValue(snapshot);
  const onNotice = vi.fn();
  renderPanel(false, { initialTab: "plotlines", onNotice });
  fireEvent.click(await screen.findByRole("button", { name: /打开大纲节点：码头/ }));
  expect(await screen.findByText("尚未关联大纲节点。")).toBeTruthy();
  expect(onNotice).toHaveBeenCalledWith("info", "节点或关联已变化，请查看更新后的记录。");
  expect(screen.queryByLabelText("大纲节点：码头")).toBeNull();
});

it("企划按分卷与卷内顺序直接打开首章，不取最近编辑或列表首项", async () => {
  const openManuscriptChapter = vi.fn();
  api.novelVolumeList.mockResolvedValue({ volumes: [{ id: "v2", sortOrder: 1 }, { id: "v1", sortOrder: 0 }] });
  api.novelChapterList.mockResolvedValue({ chapters: [
    { ...chapters[0], id: "unfiled", volumeId: null, sortOrder: -1 },
    { ...chapters[0], id: "v2-first", volumeId: "v2", sortOrder: 0 },
    { ...chapters[0], id: "v1-second", volumeId: "v1", sortOrder: 1 },
    { ...chapters[0], id: "v1-first", title: "真正的首章", volumeId: "v1", sortOrder: 0 },
  ] });
  renderPanel(false, { openManuscriptChapter });
  fireEvent.click(await screen.findByRole("button", { name: "打开首章继续写" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("v1-first");
  expect(screen.getByText(/按出版顺序打开首章：真正的首章/)).toBeTruthy();
});

it("没有章节时明确前往正文创建首章，不自动创建章节", async () => {
  const openManuscriptChapter = vi.fn();
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  renderPanel(false, { openManuscriptChapter });
  fireEvent.click(await screen.findByRole("button", { name: "开始写作" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith(null);
  expect(screen.getByText(/进入正文后，在章节目录中新建第一章/)).toBeTruthy();
});

it("未保存企划时禁用正文入口并保留草稿，取消编辑后可以继续写", async () => {
  const openManuscriptChapter = vi.fn();
  renderPanel(false, { openManuscriptChapter });
  fireEvent.click(await screen.findByRole("button", { name: "编辑企划" }));
  fireEvent.change(screen.getByLabelText(/作品名称（必填）/), { target: { value: "未保存企划" } });
  const writing = screen.getByRole("button", { name: "打开首章继续写" }) as HTMLButtonElement;
  expect(writing.disabled).toBe(true);
  fireEvent.click(writing);
  expect(openManuscriptChapter).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("未保存企划")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  fireEvent.click(screen.getByRole("button", { name: "打开首章继续写" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("c1");
});

it("归档企划只显示查看首章，不提供继续写文案", async () => {
  const openManuscriptChapter = vi.fn();
  renderPanel(true, { openManuscriptChapter });
  fireEvent.click(await screen.findByRole("button", { name: "查看首章" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("c1");
  expect(screen.queryByRole("button", { name: "打开首章继续写" })).toBeNull();
  expect(screen.getByText(/归档项目仅可查看/)).toBeTruthy();
});

it("企划保存期间即使没有字段差异也阻止进入正文，保存成功后恢复", async () => {
  const openManuscriptChapter = vi.fn();
  let finishSave = () => {};
  api.novelStoryBriefSave.mockImplementationOnce(() => new Promise<void>((resolve) => { finishSave = resolve; }));
  renderPanel(false, { openManuscriptChapter });
  fireEvent.click(await screen.findByRole("button", { name: "编辑企划" }));
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  const writing = screen.getByRole("button", { name: "打开首章继续写" }) as HTMLButtonElement;
  expect(writing.disabled).toBe(true);
  fireEvent.click(writing);
  expect(openManuscriptChapter).not.toHaveBeenCalled();
  await act(async () => finishSave());
  await waitFor(() => expect(writing.disabled).toBe(false));
  fireEvent.click(writing);
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("c1");
});

it("未注入章节定位时只宣称打开正文，并走现有模块切换", async () => {
  const switchModule = vi.fn();
  renderPanel(false, { switchModule });
  fireEvent.click(await screen.findByRole("button", { name: "打开正文" }));
  expect(switchModule).toHaveBeenCalledExactlyOnceWith("manuscript");
  expect(screen.queryByText(/按出版顺序打开首章/)).toBeNull();
});

it("分卷顺序读取失败不阻断企划编辑，正文入口诚实降级", async () => {
  const openManuscriptChapter = vi.fn();
  api.novelVolumeList.mockRejectedValue(new Error("分卷读取失败"));
  renderPanel(false, { openManuscriptChapter });
  expect(await screen.findByRole("button", { name: "编辑企划" })).toBeTruthy();
  expect(screen.getByText(/暂时无法确定首章：分卷读取失败/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "打开正文" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith(null);
});

it("按分页指纹读取末页，使用同一快照的分卷确定首章", async () => {
  const openManuscriptChapter = vi.fn();
  api.novelChapterList.mockResolvedValueOnce({
    chapters: Array.from({ length: 1000 }, (_, i) => ({ ...chapters[0], id: `extra-${i}` })),
    volumes: [{ id: "v", projectId: "p1", title: "第一卷", sortOrder: 0 }],
    truncated: true, pageTokens: ["page-2"],
  }).mockResolvedValueOnce({ chapters: [{ ...chapters[1], volumeId: "v" }], truncated: false });
  renderPanel(false, { openManuscriptChapter });
  fireEvent.click(await screen.findByRole("button", { name: "打开首章继续写" }));
  expect(api.novelChapterList).toHaveBeenNthCalledWith(2, "p1", { limit: 1000, offset: 1000, expectedPageToken: "page-2" });
  expect(api.novelVolumeList).not.toHaveBeenCalled();
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("c2");
});

it("章节截断时不把不完整列表误判为出版首章", async () => {
  const openManuscriptChapter = vi.fn();
  api.novelChapterList.mockResolvedValue({ chapters, truncated: true });
  renderPanel(false, { openManuscriptChapter });
  fireEvent.click(await screen.findByRole("button", { name: "打开正文" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith(null);
  expect(screen.getByText(/章节或分卷列表未完整读取/)).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "大纲" }));
  expect(screen.getByRole("alert").textContent).toContain("更新桌面版本");
  expect(screen.queryByRole("combobox", { name: "目标章节" })).toBeNull();
});

it("首次加载显示加载态，不渲染空态或 0 条统计", async () => {
  let resolveSnapshot: (value: NovelStoryPlanningSnapshot) => void = () => {};
  api.novelStoryPlanningSnapshot.mockImplementation(
    () => new Promise<NovelStoryPlanningSnapshot>((done) => { resolveSnapshot = done; }),
  );
  renderPanel();
  const loading = screen.getByRole("status");
  expect(dataState(loading)).toBe("loading");
  expect(textOf(loading)).toContain("正在读取故事规划");
  expect(screen.queryByText("还没有故事企划")).toBeNull();
  await act(async () => resolveSnapshot(makeSnapshot()));
  await screen.findByRole("button", { name: /编辑企划/ });
});

it("首次读取失败进入错误态，重试成功后展示内容，不把失败显示成空列表", async () => {
  api.novelStoryPlanningSnapshot.mockRejectedValueOnce(new Error("快照读取失败"));
  renderPanel();
  const alert = await screen.findByRole("alert");
  expect(textOf(alert)).toContain("快照读取失败");
  expect(screen.queryByText("还没有故事企划")).toBeNull();

  api.novelStoryPlanningSnapshot.mockResolvedValueOnce(makeSnapshot());
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByRole("button", { name: /编辑企划/ });
});

it("主快照返回 null：进入错误态与重试，不出现原始 TypeError、不停在加载态", async () => {
  api.novelStoryPlanningSnapshot.mockResolvedValue(null);
  renderPanel();

  const alert = await screen.findByRole("alert");
  expect(textOf(alert)).toContain("故事规划快照返回为空");
  expect(textOf(alert)).not.toContain("Cannot read properties");
  expect(screen.queryByText("还没有故事企划")).toBeNull();

  api.novelStoryPlanningSnapshot.mockResolvedValue(makeSnapshot());
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByRole("button", { name: /编辑企划/ });
});

it("后台刷新失败保留上次数据并显示 stale-error，重试后恢复", async () => {
  renderPanel();
  await screen.findByRole("button", { name: /编辑企划/ });

  api.novelStoryPlanningSnapshot.mockRejectedValueOnce(new Error("后台同步失败"));
  api.novelChapterList.mockRejectedValueOnce(new Error("后台同步失败"));
  await act(async () => operation.refresh());

  const stale = await screen.findByTestId("sp-stale-error");
  expect(dataState(stale)).toBe("stale-error");
  expect(textOf(stale)).toContain("后台同步失败");
  // 旧数据仍在，没有被清空成空态
  expect(screen.getByRole("button", { name: /编辑企划/ })).toBeTruthy();

  api.novelStoryPlanningSnapshot.mockResolvedValueOnce(makeSnapshot());
  api.novelChapterList.mockResolvedValue({ chapters });
  fireEvent.click(within(stale).getByRole("button", { name: /重新读取/ }));
  await waitFor(() => expect(screen.queryByTestId("sp-stale-error")).toBeNull());
});

it("大纲上下文统计来自章节列表真实求和：章节数、总字数、未归入大纲", async () => {
  const nodes = [
    makeNode("n1", null, 0, { title: "幕一", targetChapterId: "c1" }),
    makeNode("n2", "n1", 0, { title: "开端" }),
  ];
  api.novelStoryPlanningSnapshot.mockResolvedValue(makeSnapshot({ nodes }));
  renderPanel();
  fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));

  const stats = await screen.findByLabelText("大纲上下文统计");
  expect(within(stats).getByText("章节数")).toBeTruthy();
  expect(within(stats).getByText("2")).toBeTruthy();
  expect(within(stats).getByText("2,000")).toBeTruthy();
  expect(within(stats).getByText("未归入大纲")).toBeTruthy();
  expect(within(stats).getByText("1")).toBeTruthy();
});

it("大纲搜索无结果显示 no-results 状态，清空搜索后恢复节点列表", async () => {
  const nodes = [makeNode("n1", null, 0, { title: "幕一" })];
  api.novelStoryPlanningSnapshot.mockResolvedValue(makeSnapshot({ nodes }));
  renderPanel();
  fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));
  await screen.findByText("幕一");

  fireEvent.change(screen.getByLabelText("搜索大纲节点"), { target: { value: "不存在的关键词" } });
  const noResults = (await screen.findByText("没有匹配的大纲节点")).closest<HTMLElement>('[role="status"]')!;
  expect(dataState(noResults)).toBe("no-results");
  expect(textOf(noResults)).toContain("没有匹配的大纲节点");

  fireEvent.click(within(noResults).getByRole("button", { name: /清空搜索/ }));
  await screen.findByText("幕一");
});

it("归档项目显示只读横幅，企划与大纲写入口置灰", async () => {
  renderPanel(true);
  const banner = await screen.findByText(/项目已归档/);
  expect(banner).toBeTruthy();
  expect((screen.getByRole("button", { name: /编辑企划/ }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(screen.getByRole("tab", { name: /大纲/ }));
  expect((screen.getByRole("button", { name: /添加节点/ }) as HTMLButtonElement).disabled).toBe(true);
});

it("子页 tab 与 tabpanel 的 ID、aria 关联正确", async () => {
  renderPanel();
  const outlineTab = await screen.findByRole("tab", { name: /大纲/ });
  expect(outlineTab.getAttribute("aria-controls")).toBe("sp-panel-outline");
  fireEvent.click(outlineTab);
  const panel = await screen.findByRole("tabpanel", { name: /大纲/ });
  expect(panel.id).toBe("sp-panel-outline");
  expect(panel.getAttribute("aria-labelledby")).toBe("sp-tab-outline");
});

it("子视图页签只渲染一组，不残留旧手写页签类名", async () => {
  renderPanel();
  await screen.findByRole("tab", { name: /企划/ });

  const root = document.querySelector(".novel-sp-root");
  expect(root).toBeTruthy();
  const tablists = root?.querySelectorAll('[role="tablist"]') ?? [];
  expect(tablists.length).toBe(1);
  expect(tablists[0]?.getAttribute("aria-label")).toBe("故事规划子视图");

  const legacyTabs = root?.querySelectorAll(".novel-planning-tabs, .novel-planning-tab") ?? [];
  expect(legacyTabs.length).toBe(0);
});

it("切换项目时不闪现上一项目的旧数据，先回到加载态", async () => {
  api.novelStoryPlanningSnapshot.mockResolvedValueOnce(makeSnapshot({ brief: { ...brief, title: "旧项目企划" } }));
  const view = renderPanel();
  await screen.findByRole("button", { name: /编辑企划/ });

  let resolveNext: (value: NovelStoryPlanningSnapshot) => void = () => {};
  api.novelStoryPlanningSnapshot.mockImplementation(
    () => new Promise<NovelStoryPlanningSnapshot>((done) => { resolveNext = done; }),
  );
  view.rerender(
    <StoryPlanningPanel
      projectId="p2"
      projectName="小说"
      kind="novel"
      rootPath={null}
      rootExists={false}
      devProjectId={null}
      switchModule={vi.fn()}
      archived={false}
      onNotice={vi.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: /编辑企划/ })).toBeNull();
  const loading = screen.getByRole("status");
  expect(dataState(loading)).toBe("loading");
  await act(async () => resolveNext(makeSnapshot()));
});

it("大纲节点保存失败时保留本地草稿并给出错误提示，不重复提交", async () => {
  const nodes = [makeNode("n1", null, 0, { title: "幕一" })];
  api.novelStoryPlanningSnapshot.mockResolvedValue(makeSnapshot({ nodes }));
  api.novelOutlineNodeSave.mockRejectedValueOnce(new Error("保存冲突"));
  renderPanel();
  fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));
  fireEvent.click(await screen.findByText("幕一"));

  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "修改后的标题" } });
  fireEvent.click(screen.getByRole("button", { name: /保存节点/ }));

  const alert = await screen.findByRole("alert");
  expect(textOf(alert)).toContain("保存冲突");
  expect((screen.getByLabelText("标题") as HTMLInputElement).value).toBe("修改后的标题");
  expect(api.novelOutlineNodePlotlinesSet).not.toHaveBeenCalled();
});

it("大纲为空时展示引导空态，次级动作跳到剧情线子页", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));
  const empty = await screen.findByText("还没有建立结构化大纲");
  expect(empty).toBeTruthy();
  // 空态只保留一个主操作：工具栏「添加节点」降为次级描边。
  expect(screen.getByRole("button", { name: /添加节点/ }).className).toContain("novel-btn-ghost");
  expect(screen.getByRole("button", { name: /创建第一个大纲节点/ }).className).not.toContain("novel-btn-ghost");
  fireEvent.click(screen.getByRole("button", { name: /新建剧情线/ }));
  const plotTab = screen.getByRole("tab", { name: /剧情线/ });
  expect(plotTab.getAttribute("aria-selected")).toBe("true");
  await screen.findByRole("tabpanel", { name: /剧情线/ });
});

it("大纲树可折叠与展开子节点", async () => {
  const nodes = [
    makeNode("n1", null, 0, { title: "幕一" }),
    makeNode("n2", "n1", 0, { title: "开端" }),
  ];
  api.novelStoryPlanningSnapshot.mockResolvedValue(makeSnapshot({ nodes }));
  renderPanel();
  fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));
  await screen.findByText("开端");

  const collapse = screen.getByRole("button", { name: /收起子项：幕一/ });
  fireEvent.click(collapse);
  expect(screen.queryByText("开端")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /展开子项：幕一/ }));
  await screen.findByText("开端");
});
