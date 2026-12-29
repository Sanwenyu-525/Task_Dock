/** @vitest-environment jsdom */
//! 图谱入口到宿主契约：真实实体 ID、同名对象、六类设定和全部章节引用。
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreativeModuleProps, CreativeNavigationTarget } from "../../types";
import { SettingsGraphPanel } from "../SettingsGraphPanel";
import { WORLDVIEW_KIND_LABELS, type WorldviewKind } from "../types";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelCharacterRelationList: vi.fn(),
  novelEntityRefList: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelStoryPlanningSnapshot: vi.fn(),
  novelTimelineSnapshot: vi.fn(), novelScenePlanningSnapshot: vi.fn(),
}));
vi.mock("../ipc", () => api);
vi.mock("../sceneIpc", () => ({ novelScenePlanningSnapshot: api.novelScenePlanningSnapshot }));

const kinds: WorldviewKind[] = ["location", "faction", "event", "item", "ability", "custom"];
const row = { projectId: "p1", summary: "摘要", tags: [], status: "planned" };
function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return {
    projectId: "p1", projectName: "小说", kind: "novel", archived: false,
    rootPath: null, rootExists: false, devProjectId: null,
    onNotice: vi.fn(), switchModule: vi.fn(), navigateTo: vi.fn(), ...overrides,
  };
}
const chapterRef = {
  id: "ref1", projectId: "p1", entityType: "character", entityId: "real:c2",
  entityName: "同名人物", entityKind: "", chapterId: "real:ch1", chapterTitle: "同名章节",
  volumeTitle: "第一卷", appearanceType: "on_stage", sortOrder: 0, note: "", createdAt: "",
  chapterExists: true, chapterAvailable: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.novelCharacterList.mockResolvedValue({ characters: ["real:c1", "real:c2"].map(id => ({
    ...row, id, name: "同名人物", aliases: id === "real:c1" ? "主将" : "队医",
    faction: id === "real:c1" ? "篮球队" : "校医室", intro: "", status: "active",
  })) });
  api.novelWorldviewList.mockResolvedValue({ entries: kinds.map(kind => ({
    ...row, id: "real:" + kind, kind, name: "同名设定", description: "",
  })) });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [], total: 0, offset: 0, hasMore: false });
  api.novelEntityRefList.mockResolvedValue({ refs: [chapterRef] });
  api.novelChapterList.mockResolvedValue({ chapters: [{
    ...row, id: "real:chapter", title: "章节来源", volumeId: null, sortOrder: 0, createdAt: "",
  }], truncated: false });
  api.novelVolumeList.mockResolvedValue({ volumes: [], truncated: false });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ ...row, id: "real:scene", title: "场景来源" }], links: [] });
  api.novelTimelineSnapshot.mockResolvedValue({
    events: [{ ...row, id: "real:event", title: "事件来源" }], relations: [], presentations: [], eventLinks: [],
  });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    nodes: [{ ...row, id: "real:outline", title: "大纲来源", targetChapterId: "real:chapter" }],
    plotlines: [{ ...row, id: "real:plotline", name: "剧情来源" }], nodePlotlines: [],
  });
});
afterEach(cleanup);

async function selectNode(name: RegExp) {
  const graph = await screen.findByRole("group", { name: "已加载子图的全局关系网络" });
  fireEvent.click(await within(graph).findByRole("button", { name }));
  return within(screen.getByTestId("graph-detail"));
}

describe("小说图谱精确导航", () => {
  it("同名人物按选中的稳定 ID 打开，不使用首条记录或图谱命名空间", async () => {
    const p = props();
    render(<SettingsGraphPanel {...p} />);
    const detail = await selectNode(/^人物 同名人物.*别名 队医 · 阵营文字 校医室/);
    fireEvent.click(detail.getByRole("button", { name: "打开人物档案" }));
    expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "characters", characterId: "real:c2" });
    expect(p.switchModule).not.toHaveBeenCalled();
    expect(detail.queryByText(/不会自动定位/)).toBeNull();
  });

  it.each(["关系图", "层级图", "列表图"])("%s 用摘要区分同名同类设定并打开第二条", async (view) => {
    api.novelWorldviewList.mockResolvedValue({ entries: ["南", "北"].map(direction => ({
      ...row, id: "real:location:" + direction, kind: "location", name: "同名设定",
      description: "位于城" + direction + "的校区",
    })) });
    const p = props();
    render(<SettingsGraphPanel {...p} />);
    await screen.findByRole("group", { name: "已加载子图的全局关系网络" });
    fireEvent.click(screen.getByRole("tab", { name: view }));
    fireEvent.click(await screen.findByRole("button", { name: /同名设定.*位于城北的校区/ }));
    fireEvent.click(within(screen.getByTestId("graph-detail")).getByRole("button", { name: "打开设定条目" }));
    expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "worldview", entryId: "real:location:北" });
  });

  it.each(kinds)("%s 设定按 entryId 打开原世界观条目", async (kind) => {
    const p = props();
    render(<SettingsGraphPanel {...p} />);
    const detail = await selectNode(new RegExp("^" + WORLDVIEW_KIND_LABELS[kind] + " 同名设定"));
    fireEvent.click(detail.getByRole("button", { name: "打开设定条目" }));
    expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "worldview", entryId: "real:" + kind });
    expect(p.switchModule).not.toHaveBeenCalled();
  });

  const narrativeCases: Array<[string, string, CreativeNavigationTarget]> = [
    ["场景来源", "打开场景规划", { moduleId: "scenePlanning", sceneId: "real:scene" }],
    ["事件来源", "打开时间线事件", { moduleId: "timeline", eventId: "real:event" }],
    ["大纲来源", "打开大纲节点", { moduleId: "storyPlanning", outlineNodeId: "real:outline" }],
    ["剧情来源", "打开剧情线", { moduleId: "storyPlanning", plotlineId: "real:plotline" }],
  ];
  it.each(narrativeCases)("叙事节点 %s 按业务 ID 打开", async (name, button, target) => {
    const p = props();
    render(<SettingsGraphPanel {...p} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "加载叙事来源" }));
    const detail = await selectNode(new RegExp("^\\S+ " + name));
    fireEvent.click(detail.getByRole("button", { name: button }));
    expect(p.navigateTo).toHaveBeenCalledWith(target);
    expect(p.switchModule).not.toHaveBeenCalled();
    expect(detail.queryByText(/不会自动定位/)).toBeNull();
  });

  it("已有正文导航时定位实际章节 ID，不把图谱命名空间当作业务 ID", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [{id: "chapter-real", projectId: "p1", title: "正文真章节", volumeId: null, sortOrder: 0, createdAt: ""}], truncated: false });
    api.novelStoryPlanningSnapshot.mockResolvedValue({ nodes: [
      { id: "outline-1", projectId: "p1", title: "大纲", targetChapterId: "chapter-real" },
    ], plotlines: [], nodePlotlines: [] });
    const jump = vi.fn();
    const switchModule = vi.fn();
    render(<SettingsGraphPanel {...props({ switchModule })} openManuscriptChapter={jump} />);
    const network = await screen.findByRole("group", { name: "已加载子图的全局关系网络" });
    fireEvent.click(screen.getByRole("checkbox", { name: "加载叙事来源" }));
    fireEvent.click(await within(network).findByRole("button", { name: /^章节 正文真章节/ }));
    const detail = screen.getByTestId("graph-detail");
    fireEvent.click(within(detail).getByRole("button", { name: "定位正文中的章节" }));
    expect(jump).toHaveBeenCalledWith("chapter-real");
    expect(switchModule).not.toHaveBeenCalled();
  });

  it("分卷同名章从完整目录读取卷名，以卷名识别第二章并按章 ID 打开", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: ["a", "b"].map((id, index) => ({
      ...row, id: "chapter:" + id, volumeId: "volume:" + id, title: "同名章节",
      sortOrder: index ? 999 : 10, wordCount: 50, createdAt: "",
    })), volumes: [
      { id: "volume:a", projectId: "p1", title: "第一卷" },
      { id: "volume:b", projectId: "p1", title: "第二卷" },
    ], truncated: false });
    api.novelStoryPlanningSnapshot.mockResolvedValue({
      nodes: ["a", "b"].map(id => ({ ...row, id: "outline:" + id, title: "大纲", targetChapterId: "chapter:" + id })),
      plotlines: [], nodePlotlines: [],
    });
    const jump = vi.fn();
    render(<SettingsGraphPanel {...props()} openManuscriptChapter={jump} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "加载叙事来源" }));
    const detail = await selectNode(/^章节 同名章节.*第二卷/);
    fireEvent.click(detail.getByRole("button", { name: "定位正文中的章节" }));
    expect(jump).toHaveBeenCalledWith("chapter:b");
    expect(api.novelChapterList).toHaveBeenCalledWith("p1", { limit: 1000, offset: 0, directorySnapshot: true });
    expect(api.novelVolumeList).not.toHaveBeenCalled();
    expect(detail.queryByText(/章序/)).toBeNull();
  });

  it.each(["人物", "设定"])("%s 的全部有效章节引用可打开，第四章不被截断，删除章不误跳", async (entity) => {
    api.novelEntityRefList.mockResolvedValue({ refs: [1, 2, 3, 4, 5].map(index => ({
      ...chapterRef, id: "ref" + index, chapterId: "real:ch" + index,
      volumeTitle: index === 2 ? "第二卷" : index === 3 ? "" : "第一卷", chapterExists: index !== 5, chapterAvailable: index !== 5,
    })) });
    const jump = vi.fn();
    render(<SettingsGraphPanel {...props()} openManuscriptChapter={jump} />);
    const detail = await selectNode(entity === "人物" ? /^人物 同名人物.*队医/ : /^地点 同名设定/);
    const links = await detail.findAllByRole("button", { name: /^打开正文：/ });
    expect(links).toHaveLength(4);
    expect(detail.getByRole("button", { name: "打开正文：第二卷 · 同名章节" })).toBeTruthy();
    expect(links[1].textContent).toBe("第二卷 · 同名章节");
    expect(links[2].textContent).toBe("未分卷 · 同名章节");
    fireEvent.click(links[3]);
    expect(jump).toHaveBeenCalledWith("real:ch4");
    expect(detail.getByText("同名章节（章节已删除）")).toBeTruthy();
    expect(jump).toHaveBeenCalledTimes(1);
  });

  it("没有正文导航时诚实显示关联，不伪造可点击的章节入口", async () => {
    render(<SettingsGraphPanel {...props()} />);
    const detail = await selectNode(/^人物 同名人物.*队医/);
    expect(await detail.findByText("正文导航未接入，当前仅显示章节关联。")).toBeTruthy();
    expect(detail.queryByRole("button", { name: /^打开正文：/ })).toBeNull();
  });
});

it("图谱反查保留退役章与旧宿主未知状态，不将raw存在误认作当前可跳转目录", async () => {
  api.novelEntityRefList.mockResolvedValue({ refs: [
    chapterRef,
    { ...chapterRef, id: "retired-ref", chapterId: "retired", chapterTitle: "退役章", chapterExists: true, chapterAvailable: false },
    { ...chapterRef, id: "legacy-ref", chapterId: "legacy", chapterTitle: "旧宿主章", chapterExists: true, chapterAvailable: undefined },
  ] });
  const jump = vi.fn();
  render(<SettingsGraphPanel {...props()} openManuscriptChapter={jump} />);
  const detail = await selectNode(/^人物 同名人物.*队医/);
  expect(await detail.findByText("退役章（原章节不可用）")).toBeTruthy();
  expect(detail.getByText("旧宿主章（章节状态未核实）")).toBeTruthy();
  expect(detail.getAllByRole("button", { name: /^打开正文：/ })).toHaveLength(1);
  fireEvent.click(detail.getByRole("button", { name: /^打开正文：/ }));
  expect(jump).toHaveBeenCalledExactlyOnceWith(chapterRef.chapterId);
});
