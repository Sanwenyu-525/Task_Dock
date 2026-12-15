/** @vitest-environment jsdom */
//! 图谱保持打开时，外部势力改名与人物解绑应更新关系及现名。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsGraphPanel } from "./SettingsGraphPanel";
import type { CreativeModuleProps } from "../types";
import type { NovelCharacter, NovelCharacterRelation, NovelWorldviewEntry } from "./types";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelCharacterRelationList: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);
vi.mock("./sceneIpc", () => ({ novelScenePlanningSnapshot: api.novelScenePlanningSnapshot }));
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));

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

const STAMP = "2026-11-27T09:00:00+08:00";

function character(over: Partial<NovelCharacter> = {}): NovelCharacter {
  return {
    id: "c1",
    projectId: "p1",
    name: "林森",
    aliases: "小林",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "江城篮球队",
    status: "active",
    notes: "",
    tags: ["主角"],
    sortOrder: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function entry(over: Partial<NovelWorldviewEntry> = {}): NovelWorldviewEntry {
  return {
    id: "w1",
    projectId: "p1",
    kind: "faction",
    name: "江城篮球队",
    description: "",
    tags: [],
    sortOrder: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

const relationPage = (relations: NovelCharacterRelation[], total = relations.length, offset = 0, hasMore = false) => ({
  relations, total, offset, limit: 50, hasMore,
});
const NETWORK = "已加载子图的全局关系网络";
async function selectFixtureNode(name = "林森") {
  const network = await screen.findByRole("group", { name: NETWORK });
  fireEvent.click(within(network).getByRole("button", { name: new RegExp("^\\S+ " + name) }));
  return within(screen.getByTestId("graph-detail")).findByRole("heading", { name });
}

beforeEach(() => {
  vi.resetAllMocks();
  useAgentOperationsStore.setState({ recent: [] });
  api.novelEntityRefList.mockResolvedValue({ refs: [] });
});
afterEach(cleanup);

describe("SettingsGraphPanel · 外部势力关联变更", () => {
  it.each([true, false])("图例、SVG、ARIA 与详情一致区分持久关联和旧版推断；存在已保存 ID=%s", async (persisted) => {
    const person = character({ factionEntryId: persisted ? "w1" : undefined });
    api.novelCharacterList.mockResolvedValue({ characters: [person], total: 1, truncated: false });
    api.novelWorldviewList.mockResolvedValue({ entries: [entry()], total: 1, truncated: false });
    api.novelCharacterRelationList.mockResolvedValue(relationPage([]));
    render(<SettingsGraphPanel {...props()} />);
    const network = await screen.findByRole("group", { name: NETWORK });
    expect(within(network).getByText("实线：已保存关系 · 虚线：旧版文字推断（待确认）")).toBeTruthy();
    const origin = persisted ? "人物档案（已保存势力 ID）" : "人物档案（旧版文字推断，待确认）";
    const edge = within(network).getByRole("button", { name: `林森 → 所属/成员 → 江城篮球队，${origin}` });
    expect(edge.getAttribute("data-derived")).toBe(persisted ? null : "true");
    fireEvent.click(edge);
    const inspector = within(screen.getByTestId("graph-detail"));
    expect(inspector.getByText(`来源：${origin}`)).toBeTruthy();
    expect(inspector.getByText(persisted ? "依据人物档案中已保存的势力 ID 关联。"
      : "旧版接口缺少势力关联字段；仅按完整已加载设定中的唯一名称推断，关联待确认。")).toBeTruthy();
  });

  it("保持打开的图谱随 CLI 势力改名与人物解除更新，保留当前视图和选中人物", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const bound = character({ factionEntryId: "w1", factionEntryName: "江城篮球队", faction: "原阵营文字" });
    api.novelCharacterList.mockResolvedValue({ characters: [bound], total: 1, truncated: false });
    api.novelWorldviewList.mockResolvedValue({ entries: [entry()], total: 1, truncated: false });
    api.novelCharacterRelationList.mockResolvedValue(relationPage([]));
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();
    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    expect(within(await screen.findByRole("table")).getByText("江城篮球队")).toBeTruthy();
    api.novelWorldviewList.mockResolvedValue({ entries: [entry({ name: "改名后的球队" })], total: 1, truncated: false });
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "graph-world", projectId: "p1",
      resourceKind: "novel.worldview", status: "committed" } as AgentOperation] }));
    await waitFor(() => expect(within(screen.getByRole("table")).getByText("改名后的球队")).toBeTruthy());
    expect(within(screen.getByTestId("graph-detail")).getByRole("heading", { name: "林森" })).toBeTruthy();
    expect(within(screen.getByTestId("graph-detail")).getByText("已关联：改名后的球队")).toBeTruthy();
    expect(within(screen.getByTestId("graph-detail")).getByText("原阵营文字")).toBeTruthy();
    api.novelCharacterList.mockResolvedValue({ characters: [{ ...bound, factionEntryId: null, factionEntryName: null }], total: 1, truncated: false });
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "graph-character", projectId: "p1",
      resourceKind: "novel.character", status: "committed" } as AgentOperation] }));
    await screen.findByText("暂无可核对的关系边");
    expect(within(screen.getByTestId("graph-detail")).getByText("仅文本，未关联势力")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "列表图" }).getAttribute("aria-selected")).toBe("true");
  });

});
