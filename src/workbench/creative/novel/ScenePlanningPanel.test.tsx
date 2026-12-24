/**
 * @vitest-environment jsdom
 */
//! 小说 Phase 2「场景规划」回归测试：
//! 1) 无场景章节必须明确「可以直接写正文」；
//! 2) 章节切换派生数据依赖稳定，不得因 useSceneData 每次返回新对象而进入
//!    「effect 写 draft/links → 重新 render → memo 失效」的更新死循环。
//! 3) 新建场景进入计划字段，归档态写入口禁用。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelCharacterList: vi.fn(),
  novelSceneDelete: vi.fn(),
  novelSceneDeleteImpact: vi.fn(),
  novelSceneLinksSet: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelSceneReorder: vi.fn(),
  novelSceneSave: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
  novelVolumeList: vi.fn(),
  novelWorldviewList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { ScenePlanningPanel } from "./ScenePlanningPanel";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import type { NovelCharacter, NovelWorldviewEntry } from "./types";

const chapter = {
  id: "ch1",
  projectId: "p1",
  volumeId: null,
  title: "B 第一章",
  wordCount: 92,
  sortOrder: 0,
  createdAt: "2026-11-26T09:00:00+00:00",
  updatedAt: "2026-11-26T09:00:00+00:00",
};

const scene = {
  id: "s1",
  projectId: "p1",
  chapterId: "ch1",
  title: "北门夜战",
  summary: "",
  sortOrder: 0,
  sceneGoal: "",
  conflict: "",
  outcome: "",
  povCharacterId: null,
  locationId: null,
  storyTimeRef: "第一年冬",
  targetWordCount: 1500,
  emotionalStart: "",
  emotionalEnd: "",
  status: "planned" as const,
  createdAt: "2026-11-26T09:00:00+00:00",
  updatedAt: "2026-11-26T09:00:00+00:00",
};

function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return {
    projectId: "p1",
    projectName: "小说 A",
    kind: "novel" as const,
    archived: false,
    rootPath: null,
    rootExists: false,
    devProjectId: null,
    onNotice: vi.fn(),
    switchModule: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [], links: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelCharacterList.mockResolvedValue({ characters: [] });
  api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [], relations: [], eventLinks: [], presentations: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
});

afterEach(cleanup);

describe("ScenePlanningPanel", () => {
  it("零场景章节仍可直接写正文，且派生 effect 不死循环", async () => {
    render(<ScenePlanningPanel {...props()} />);
    const empty = await screen.findByTestId("scene-empty");
    expect(screen.getByText("还没有任何场景")).toBeTruthy();
    expect(empty.className).toContain("is-lg");
    expect(screen.getByText(/可以直接写正文/)).toBeTruthy();
    expect(screen.getByText(/切换章节不会改写正文/)).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "场景所属章节" })).toBeTruthy();
    // 空态是一块完整工作面，并给出可执行的规划流程；流程来自操作说明，不是示例数据。
    expect(empty.closest(".novel-scb-empty")).toBeTruthy();
    expect(screen.getByText("场景规划从这里开始")).toBeTruthy();
    expect(
      empty.querySelector(".novel-scb-empty-steps")?.querySelectorAll("li"),
    ).toHaveLength(5);
    expect(screen.getByText(/按场景顺序组织本章/)).toBeTruthy();
    expect(screen.getByText(/不会复制或覆盖正文/)).toBeTruthy();
    // 章节选择器明确是快捷定位，目录仍是主入口。
    expect(screen.getByText(/长目录可先在这里跳转/)).toBeTruthy();
    // 调研历史是次要入口：按钮放在横向排列的容器里，不随窄栏拉成整行空框。
    const research = screen.getByRole("button", { name: /场景调研历史/ });
    expect(research.closest(".novel-scb-rail-research")).toBeTruthy();
  });

  it("没有章节：EmptyState size=lg，主操作跳转正文创建章节", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    const base = props();
    render(<ScenePlanningPanel {...base} />);

    const empty = await screen.findByTestId("scene-no-chapters");
    expect(empty.className).toContain("is-lg");
    expect(screen.getByText("还没有章节可规划")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "前往正文创建章节" }));
    expect(base.switchModule).toHaveBeenCalledWith("manuscript");
  });

  it.each([false, true])("归档空态只说明只读，不引导创建或写正文（其他章有场景：%s）", async (hasOtherScene) => {
    if (hasOtherScene) {
      const emptyChapter = { ...chapter, id: "ch2", title: "第二章 空章验收", sortOrder: 1 };
      api.novelChapterList.mockResolvedValue({ chapters: [chapter, emptyChapter] });
      api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    }
    render(<ScenePlanningPanel {...props({ archived: true })} />);
    if (hasOtherScene) {
      fireEvent.click(await screen.findByRole("button", { name: /空章验收/ }));
    }
    const empty = within(await screen.findByTestId("scene-empty"));
    expect(empty.getByText(hasOtherScene ? "本章还没有场景规划" : "还没有任何场景")).toBeTruthy();
    expect(empty.getByText("项目已归档，此处仅供查看。")).toBeTruthy();
    expect(empty.queryByText(/写正文|场景规划从这里开始/)).toBeNull();
    expect(empty.queryByRole("list", { name: "场景规划步骤" })).toBeNull();
    expect(empty.queryByRole("button", { name: "新建场景" })).toBeNull();
  });

  it("筛选无结果：回显关键词并可清除搜索", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    fireEvent.change(screen.getByLabelText("搜索章节或场景"), { target: { value: "不存在的关键词" } });
    expect(await screen.findByText(/没有匹配「不存在的关键词」/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(screen.queryByText(/没有匹配「不存在的关键词」/)).toBeNull();
    await screen.findAllByText("北门夜战");
  });

  it("辅助数据失败只降级对应选择器，场景详情仍可用", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    api.novelCharacterList.mockRejectedValue(new Error("人物读取失败"));
    render(<ScenePlanningPanel {...props()} />);

    // 核心快照与场景编辑不受人物组失败影响。
    await screen.findByRole("heading", { name: "北门夜战" });
    expect(screen.getByRole("button", { name: "保存场景" })).toBeTruthy();
    expect(screen.getByText("人物选择暂不可用")).toBeTruthy();
    expect(screen.getByText(/部分辅助数据/)).toBeTruthy();
    expect(screen.getByText(/人物读取失败/)).toBeTruthy();
    // 右栏必须区分「数据不可用」与「确实没有关联」，不能把失败显示成空关联。
    const aside = within(screen.getByRole("region", { name: "场景关联" }));
    expect(aside.getByText("人物暂不可用")).toBeTruthy();
    expect(aside.queryByText("尚无关联")).toBeNull();
  });

  it("编辑场景字段后注册未保存守卫，卸载即注销", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    const { unmount } = render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    expect(activeModuleGuard()?.isDirty()).toBe(false);

    fireEvent.change(screen.getByLabelText(/场景标题/), { target: { value: "北门夜战（改）" } });
    await waitFor(() => expect(activeModuleGuard()?.isDirty()).toBe(true));

    unmount();
    expect(activeModuleGuard()).toBeNull();
  });

  it("新建场景进入计划字段，停止创建后回到列表", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    render(<ScenePlanningPanel {...props()} />);
    expect(await screen.findByRole("heading", { name: "北门夜战" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    expect(await screen.findByText("新建场景")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "未命名场景" })).toBeTruthy();
    expect(screen.getByLabelText(/场景标题/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: "关联" })).toBeTruthy();
    // 切换回列表选中已有场景不应再次重建 draft 循环
    fireEvent.click(screen.getByRole("button", { name: "场景 北门夜战" }));
    expect(await screen.findByRole("heading", { name: "北门夜战" })).toBeTruthy();
  });

  it("归档态的新建、删除与保存入口全部禁用", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    render(<ScenePlanningPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档，场景规划只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /删除场景 北门夜战/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "保存场景" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("ScenePlanningPanel · 状态矩阵与错误处理", () => {
  it("首次加载中显示页面级 loading，不渲染空态或新建入口", () => {
    api.novelScenePlanningSnapshot.mockReturnValue(new Promise(() => {}));
    render(<ScenePlanningPanel {...props()} />);
    expect(screen.getByText("正在读取场景规划")).toBeTruthy();
    expect(screen.queryByText("还没有任何场景")).toBeNull();
    expect(screen.queryByRole("button", { name: "新建" })).toBeNull();
  });

  it("首次读取失败显示错误与重试；重试成功后进入场景列表", async () => {
    api.novelScenePlanningSnapshot.mockRejectedValue(new Error("场景读取失败"));
    render(<ScenePlanningPanel {...props()} />);

    await screen.findByText("场景规划读取失败");
    expect(screen.getByText(/场景读取失败/)).toBeTruthy();
    expect(screen.queryByText("还没有任何场景")).toBeNull();

    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    await screen.findByRole("heading", { name: "北门夜战" });
  });

  it("核心快照返回 null：页面级错误与重试，不解引用空值、不冒充空场景", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue(null);
    render(<ScenePlanningPanel {...props()} />);

    await screen.findByText("场景规划读取失败");
    expect(screen.getByText(/场景规划快照返回为空/)).toBeTruthy();
    expect(screen.queryByText("还没有任何场景")).toBeNull();

    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    await screen.findByRole("heading", { name: "北门夜战" });
  });

  it("辅助组兑现 null：只降级对应选择器，记录空载荷原因，不拖垮核心场景", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    api.novelCharacterList.mockResolvedValue(null);
    render(<ScenePlanningPanel {...props()} />);

    await screen.findByRole("heading", { name: "北门夜战" });
    expect(screen.getByText(/人物数据返回为空/)).toBeTruthy();
  });

  it("后台刷新失败保留旧场景，并显示 stale-error 提示", async () => {
    let snapshotCalls = 0;
    api.novelScenePlanningSnapshot.mockImplementation(() => {
      snapshotCalls += 1;
      if (snapshotCalls === 1) return Promise.resolve({ sceneRevision: 1, scenes: [scene], links: [] });
      return Promise.reject(new Error("刷新又失败了"));
    });
    api.novelSceneSave.mockResolvedValue({ ...scene, title: "北门夜战", revision: 2, links: [] });
    render(<ScenePlanningPanel {...props()} />);
    await screen.findByRole("heading", { name: "北门夜战" });

    // 保存触发统一刷新；刷新接口失败时旧场景保留并出现 stale-error，不清空列表。
    fireEvent.click(screen.getByRole("button", { name: "保存场景" }));
    await screen.findByText("场景数据刷新失败，正在显示上次读取的结果");
    expect(screen.getByRole("heading", { name: "北门夜战" })).toBeTruthy();
  });

  it("新建场景后刷新失败，目录保留回执中的场景；重试成功不重复", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValueOnce({ sceneRevision: 1, scenes: [], links: [] })
      .mockRejectedValueOnce(new Error("刷新失败"))
      .mockResolvedValue({ sceneRevision: 2, scenes: [scene], links: [] });
    api.novelSceneSave.mockResolvedValue({ ...scene, revision: 2, links: [] });
    render(<ScenePlanningPanel {...props()} />);
    fireEvent.click(within(await screen.findByTestId("scene-empty")).getByRole("button", { name: "新建场景" }));
    fireEvent.change(screen.getByLabelText(/场景标题/), { target: { value: scene.title } });
    fireEvent.click(screen.getByRole("button", { name: "创建场景" }));

    await screen.findByText("场景数据刷新失败，正在显示上次读取的结果");
    expect(screen.getByRole("heading", { name: scene.title })).toBeTruthy();
    const row = { name: `场景 ${scene.title}`, current: true };
    expect(screen.getByRole("button", row)).toBeTruthy();
    expect(screen.getByText("共 1 章 · 1 个场景")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重新加载场景" }));
    await waitFor(() => {
      expect(screen.queryByText("场景数据刷新失败，正在显示上次读取的结果")).toBeNull();
      expect(screen.getAllByRole("button", { name: row.name })).toHaveLength(1);
      expect((screen.getByRole("button", { name: "保存场景" }) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it("切换项目时旧场景不闪现，先回到加载态", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    const base = props();
    const { rerender } = render(<ScenePlanningPanel {...base} />);
    await screen.findByRole("heading", { name: "北门夜战" });

    api.novelScenePlanningSnapshot.mockReturnValue(new Promise(() => {}));
    rerender(<ScenePlanningPanel {...base} projectId="p2" />);

    await waitFor(() => expect(screen.queryByText("北门夜战")).toBeNull());
    expect(screen.getByText("正在读取场景规划")).toBeTruthy();
  });

  it("保存失败时保留已输入内容，并显示错误提示", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    api.novelSceneSave.mockRejectedValue(new Error("写入失败：磁盘只读"));
    render(<ScenePlanningPanel {...props()} />);
    await screen.findByRole("heading", { name: "北门夜战" });

    fireEvent.change(screen.getByLabelText("场景标题"), { target: { value: "北门夜战（改）" } });
    fireEvent.click(screen.getByRole("button", { name: "保存场景" }));

    await screen.findByText("写入失败：磁盘只读");
    expect((screen.getByLabelText("场景标题") as HTMLInputElement).value).toBe("北门夜战（改）");
  });

  it("删除场景需二次确认：取消保留场景，确认后调用删除接口", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    api.novelSceneDelete.mockResolvedValue({ ok: true });
    api.novelSceneDeleteImpact.mockResolvedValue({ projectId: "p1", target: { ...scene, revision: 1, links: [] }, previewHash: "scene-preview", impact: { scenesDeleted: 1, sceneLinksRemoved: 0, chaptersDeleted: 0, presentationsDetached: 0, arcNodesDetached: 0, relationStagesDetached: 0, threadHistoryDetached: 0, reviewIssuesDetached: 0, reviewRoundsTouched: 0, findingsDetached: 0, weakThreadLinksPreserved: 0, weakFindingsPreserved: 0, weakEvidencePreserved: 0, weakRunsPreserved: 0 } });
    render(<ScenePlanningPanel {...props()} />);
    await screen.findByRole("heading", { name: "北门夜战" });

    fireEvent.click(screen.getByRole("button", { name: /删除场景 北门夜战/ }));
    const dialog = await screen.findByRole("dialog", { name: "删除场景？" });
    expect(dialog).toBeTruthy();
    expect(within(dialog).getByText(/北门夜战/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(api.novelSceneDelete).not.toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: /删除场景 北门夜战/ }));
    const confirmDialog = await screen.findByRole("dialog", { name: "删除场景？" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "删除场景" }));
    await waitFor(() => expect(api.novelSceneDelete).toHaveBeenCalledWith("p1", "s1", 1, "scene-preview"));
  });

  it("页签与面板通过 aria-labelledby 正确关联", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    render(<ScenePlanningPanel {...props()} />);
    await screen.findByRole("heading", { name: "北门夜战" });

    const fieldsPanel = screen.getByRole("tabpanel", { name: "场景信息" });
    expect(fieldsPanel.id).toBe("scene-panel-fields");

    fireEvent.click(screen.getByRole("tab", { name: "关联" }));
    const linksPanel = await screen.findByRole("tabpanel", { name: "关联" });
    expect(linksPanel.id).toBe("scene-panel-links");
  });

  it("关联全空时右栏只显示一处空态，并可定位关联编辑页签", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    render(<ScenePlanningPanel {...props()} />);
    await screen.findByRole("heading", { name: "北门夜战" });

    const summary = within(screen.getByRole("region", { name: "场景关联" }));
    expect(summary.getAllByText("尚无关联")).toHaveLength(1);
    expect(summary.queryByText("还没有关联人物。")).toBeNull();
    fireEvent.click(summary.getByRole("button", { name: "管理关联" }));
    expect(screen.getByRole("tabpanel", { name: "关联" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "关联" }));
    expect(summary.queryByRole("button", { name: "管理关联" })).toBeNull();
  });

  it("已关联人物按真实名称回显在右栏分组内", async () => {
    const linkedCharacter: NovelCharacter = {
      id: "c-linked",
      projectId: "p1",
      name: "林夜",
      aliases: "",
      intro: "",
      appearance: "",
      background: "",
      motivation: "",
      faction: "",
      status: "active",
      notes: "",
      tags: [],
      sortOrder: 0,
      createdAt: "2026-11-26T09:00:00+00:00",
      updatedAt: "2026-11-26T09:00:00+00:00",
    };
    api.novelScenePlanningSnapshot.mockResolvedValue({
      sceneRevision: 1, scenes: [scene],
      links: [
        {
          sceneId: "s1",
          entityType: "character",
          entityId: "c-linked",
          role: "",
          note: "",
        },
      ],
    });
    api.novelCharacterList.mockResolvedValue({ characters: [linkedCharacter] });

    render(<ScenePlanningPanel {...props()} />);
    await screen.findByRole("heading", { name: "北门夜战" });

    const summary = within(screen.getByRole("region", { name: "场景关联" }));
    expect(await summary.findByText("林夜")).toBeTruthy();
    expect(summary.queryByText("还没有关联剧情线。")).toBeNull();
  });
});

/* ── 服务端候选搜索（250+ 数据）─────────────────────────────────────── */

const fixtureTime = "2026-11-28T09:00:00+00:00";

function makeCharacter(id: string, name: string): NovelCharacter {
  return {
    id,
    projectId: "p1",
    name,
    aliases: "",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "",
    status: "active",
    notes: "",
    tags: [],
    sortOrder: 0,
    createdAt: fixtureTime,
    updatedAt: fixtureTime,
  };
}

function makeLocation(id: string, name: string): NovelWorldviewEntry {
  return {
    id,
    projectId: "p1",
    kind: "location",
    name,
    description: "",
    tags: [],
    sortOrder: 0,
    createdAt: fixtureTime,
    updatedAt: fixtureTime,
  };
}

const manyCharacters = Array.from({ length: 250 }, (_, index) =>
  makeCharacter(`c-${index + 1}`, `人物${String(index + 1).padStart(3, "0")}`),
);
const manyLocations = Array.from({ length: 250 }, (_, index) =>
  makeLocation(`loc-${index + 1}`, `地点${String(index + 1).padStart(3, "0")}`),
);

function filterByName<T extends { name: string }>(rows: T[], query?: string): T[] {
  const keyword = (query ?? "").trim().toLowerCase();
  if (!keyword) return rows;
  return rows.filter((row) => row.name.toLowerCase().includes(keyword));
}

describe("ScenePlanningPanel · 服务端候选搜索（250+ 数据）", () => {
  beforeEach(() => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
  });

  it("第 250 个 POV 人物可被关键词搜到并选中，请求带 query 与 limit", async () => {
    api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => ({
      characters: filterByName(manyCharacters, query),
      total: manyCharacters.length,
      limit: 50,
      offset: 0,
      truncated: true,
    }));
    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    fireEvent.click(await screen.findByRole("button", { name: "选择视角角色" }));
    const search = await screen.findByLabelText("搜索场景 POV 人物");
    fireEvent.change(search, { target: { value: "人物250" } });

    const option = await screen.findByRole("option", { name: "人物250" });
    fireEvent.click(option);

    await waitFor(() => {
      const chips = document.querySelectorAll(".novel-entity-trigger-value");
      expect(Array.from(chips).some((node) => node.textContent === "人物250")).toBe(true);
    });
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "人物250", { limit: 50 });
  });

  it("250 个地点里靠后的条目可搜到，请求带 kind、query 且不带 kindCounts", async () => {
    api.novelWorldviewList.mockImplementation(
      async (_projectId: string, _kind: string | undefined, query?: string) => ({
        entries: filterByName(manyLocations, query),
        total: manyLocations.length,
        filteredTotal: manyLocations.length,
        limit: 50,
        offset: 0,
        truncated: true,
        kindCounts: { total: 0, location: 0, faction: 0, item: 0, ability: 0, event: 0, custom: 0 },
      }),
    );
    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    fireEvent.click(await screen.findByRole("button", { name: "选择场景地点" }));
    const search = await screen.findByLabelText("搜索场景地点");
    fireEvent.change(search, { target: { value: "地点250" } });

    const option = await screen.findByRole("option", { name: /地点250（地点）/ });
    fireEvent.click(option);

    await waitFor(() => {
      const chips = document.querySelectorAll(".novel-entity-trigger-value");
      expect(Array.from(chips).some((node) => node.textContent === "地点250")).toBe(true);
    });
    expect(api.novelWorldviewList).toHaveBeenLastCalledWith("p1", "location", "地点250", {
      limit: 50,
      includeKindCounts: false,
    });
  });

  it("截断提示：total=250 而返回 50 条时显示「已加载 50 / 共 250」", async () => {
    api.novelCharacterList.mockResolvedValue({
      characters: manyCharacters.slice(0, 50),
      total: 250,
      limit: 50,
      offset: 0,
      truncated: true,
    });
    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    fireEvent.click(await screen.findByRole("button", { name: "选择视角角色" }));
    const search = await screen.findByLabelText("搜索场景 POV 人物");
    fireEvent.change(search, { target: { value: "人物" } });

    await screen.findByText(/已加载 50 \/ 共 250/);
  });

  it("竞态保护：先发的旧响应晚到，不覆盖新结果", async () => {
    let resolveFirst: (value: unknown) => void = () => undefined;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => {
      if (query === "旧") return firstPromise;
      if (query === "新") {
        return {
          characters: [makeCharacter("c-new", "新结果人物")],
          total: 1,
          limit: 50,
          offset: 0,
          truncated: false,
        };
      }
      return { characters: [], total: 0, limit: 200, offset: 0, truncated: false };
    });

    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    fireEvent.click(await screen.findByRole("button", { name: "选择视角角色" }));
    const search = await screen.findByLabelText("搜索场景 POV 人物");
    fireEvent.change(search, { target: { value: "旧" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));
    fireEvent.change(search, { target: { value: "新" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));

    resolveFirst({
      characters: [makeCharacter("c-old", "旧结果人物")],
      total: 1,
      limit: 50,
      offset: 0,
      truncated: false,
    });
    await waitFor(() => expect(screen.queryByText("旧结果人物")).toBeNull());

    await screen.findByText("新结果人物");
  });

  it("已选 POV / 地点不在当前基础列表里时仍回显，不被静默清空", async () => {
    const hiddenScene = { ...scene, id: "s-hidden", povCharacterId: "char-hidden", locationId: "loc-hidden" };
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [hiddenScene], links: [] });

    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    // 基础缓存解析不到名称时降级为「已选对象」，选择本身不得被静默清空。
    await waitFor(() => {
      const echoes = screen.getAllByText("已选对象");
      expect(echoes.length).toBe(2);
    });
  });
});
