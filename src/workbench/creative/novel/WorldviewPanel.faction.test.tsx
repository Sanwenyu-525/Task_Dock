/** @vitest-environment jsdom */
//! 势力详情成员链路：稳定 ID、成员分页与外部操作后的详情刷新。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldviewPanel } from "./WorldviewPanel";
import type { NovelCharacter, NovelWorldviewEntry } from "./types";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { __resetWindowHostForTests, setWindowHostRole } from "../../../lib/windowHost";
import { deferred } from "./worldviewNavigationTestFixtures";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelCharacterRelationList: vi.fn(),
  novelCharacterRelationSave: vi.fn(),
  novelCharacterRelationDelete: vi.fn(),
  novelCharacterSave: vi.fn(),
  novelCharacterDelete: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelWorldviewSave: vi.fn(),
  novelWorldviewDelete: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefUpdate: vi.fn(),
  novelEntityRefDelete: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("./ipc", () => api);

function makeCharacter(id: string, name: string, faction: string): NovelCharacter {
  return {
    id,
    projectId: "p1",
    name,
    aliases: "",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction,
    factionEntryId: faction.trim() === "艾尔王国" ? "w1" : null,
    revision: 1,    status: "unknown",
    notes: "",
    tags: [],
    sortOrder: 0,
    createdAt: "2026-11-16T09:00:00+00:00",
    updatedAt: "2026-11-16T09:00:00+00:00",
  };
}

const base = {
  projectId: "p1",
  projectName: "小说 A",
  kind: "novel" as const,
  rootPath: null,
  rootExists: false,
  devProjectId: null,
  switchModule: vi.fn(),
};

const kingdom = {
  revision: 1,
  id: "w1",
  projectId: "p1",
  kind: "faction" as const,
  name: "艾尔王国",
  description: "北部强权",
  tags: ["人类"],
  sortOrder: 0,
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};
const sword = {
  ...kingdom,
  id: "w2",
  kind: "item" as const,
  name: "灰烬之剑",
  description: "传世利器",
  tags: ["武器"],
};
const kindCounts = {
  total: 2,
  location: 0,
  faction: 1,
  item: 1,
  ability: 0,
  event: 0,
  custom: 0,
};

function worldviewResult(
  entries: NovelWorldviewEntry[],
  overrides: Partial<{
    total: number;
    filteredTotal: number;
    truncated: boolean;
    kindCounts: typeof kindCounts;
  }> = {},
) {
  return {
    entries,
    total: overrides.total ?? entries.length,
    filteredTotal: overrides.filteredTotal ?? entries.length,
    limit: 200,
    offset: 0,
    truncated: overrides.truncated ?? false,
    kindCounts: overrides.kindCounts ?? kindCounts,
  };
}

function charResult(characters: NovelCharacter[], total: number, truncated = false) {
  return { characters, total, limit: 200, offset: 0, truncated };
}

beforeEach(() => {
  setWindowHostRole("workbench");
  vi.resetAllMocks();
  useAgentOperationsStore.setState({ recent: [] });
  api.novelWorldviewList.mockResolvedValue(worldviewResult([kingdom, sword]));
  api.novelEntityRefList.mockResolvedValue({ refs: [], refsRevision: 1 });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelWorldviewSave.mockResolvedValue({ entry: kingdom });
  api.novelCharacterList.mockResolvedValue(charResult([], 0, false));
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
});
afterEach(() => { cleanup(); __resetWindowHostForTests(); });

describe("WorldviewPanel · 势力外部变更", () => {
  it("外部提交刷新只读详情，进入编辑使用最新值并保护未保存草稿", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    api.novelCharacterList.mockResolvedValue(charResult([makeCharacter("member", "关联成员", "艾尔王国")], 1, false));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByText("艾尔王国"));
    await screen.findByText("北部强权", { selector: ".novel-entity-desc" });
    api.novelWorldviewList.mockResolvedValue(worldviewResult([{ ...kingdom, name: "CLI 王国", description: "新说明", revision: 2 }, sword]));
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "worldview-external", projectId: "p1",
      resourceKind: "novel.worldview", status: "committed" } as AgentOperation] }));
    await screen.findByText("新说明", { selector: ".novel-entity-desc" });
    await screen.findByText("关联成员");
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", null, { factionEntryId: "w1", limit: 200, offset: 0 });
    api.novelCharacterList.mockResolvedValue(charResult([], 0, false));
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "character-external", projectId: "p1",
      resourceKind: "novel.character", status: "committed" } as AgentOperation] }));
    await screen.findByText(/核心成员：0 人/);
    expect(screen.queryByText("关联成员")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
    expect((await screen.findByLabelText("名称") as HTMLInputElement).value).toBe("CLI 王国");
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "我的设定草稿" } });
    const requests = api.novelWorldviewList.mock.calls.length;
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "worldview-dirty", projectId: "p1",
      resourceKind: "novel.worldview", status: "committed" } as AgentOperation] }));
    expect(screen.getByDisplayValue("我的设定草稿")).toBeTruthy();
    expect(api.novelWorldviewList.mock.calls.length).toBe(requests);
  });
});

describe("WorldviewPanel · 势力成员按势力精确分页（P1-3）", () => {
  it("势力匹配 8 人：显示 8 人，人物请求按稳定 ID 精确过滤", async () => {
    const members = Array.from({ length: 8 }, (_, i) =>
      makeCharacter(`c${i}`, `队员${i}`, "艾尔王国"),
    );
    api.novelCharacterList.mockResolvedValue(charResult(members, 8, false));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();

    await waitFor(() => expect(screen.getByText(/核心成员：8 人/)).toBeTruthy());
    expect(api.novelCharacterList).toHaveBeenCalledWith("p1", null, {
      factionEntryId: "w1",
      limit: 200,
      offset: 0,
    });
  });

  it("势力 0 人（成功 + total 0）：显示 0 人，不写暂未提供", async () => {
    api.novelCharacterList.mockResolvedValue(charResult([], 0, false));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();

    await waitFor(() => expect(screen.getByText(/核心成员：0 人/)).toBeTruthy());
    expect(
      screen.queryByText("人物档案未加载/读取失败，成员暂未提供"),
    ).toBeNull();
  });

  it("205 人只加载 200：显示「已加载 200 / 共 205（还有未加载成员）」", async () => {
    const loaded = Array.from({ length: 200 }, (_, i) =>
      makeCharacter(`c${i}`, `队员${i}`, "艾尔王国"),
    );
    api.novelCharacterList.mockResolvedValue(charResult(loaded, 205, true));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();

    await waitFor(() => {
      expect(
        screen.getAllByText(/已加载 200 \/ 共 205 人（还有未加载成员）/).length,
      ).toBeGreaterThan(0);
    });
  });

  it("加载更多成员按同一势力 ID 继续分页，失败后保留首屏并重试", async () => {
    const loaded = [makeCharacter("c1", "原成员", "艾尔王国")];
    api.novelCharacterList.mockResolvedValueOnce(charResult(loaded, 2, true))
      .mockRejectedValueOnce(new Error("成员分页中断"))
      .mockResolvedValueOnce(charResult([makeCharacter("c2", "新增成员", "艾尔王国")], 2, false));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByText("艾尔王国"));
    await screen.findByText("原成员");
    fireEvent.click(screen.getByRole("button", { name: "加载更多成员" }));
    await screen.findByText("加载成员失败：成员分页中断");
    expect(screen.getByText("原成员")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试加载成员" }));
    await screen.findByText("新增成员");
    expect(screen.getByText("原成员")).toBeTruthy();
    expect(screen.getByText(/核心成员：2 人/)).toBeTruthy();
    expect(api.novelCharacterList).toHaveBeenNthCalledWith(3, "p1", null, { factionEntryId: "w1", limit: 200, offset: 1 });
    expect(screen.queryByRole("button", { name: "加载更多成员" })).toBeNull();
  });

  it("切换势力后旧成员分页不会追加到新势力，同名条目仍按各自 ID 读取", async () => {
    const duplicate = { ...kingdom, id: "w2", description: "南部同名王国" };
    api.novelWorldviewList.mockResolvedValue(worldviewResult([kingdom, duplicate]));
    const oldPage = deferred<ReturnType<typeof charResult>>();
    api.novelCharacterList.mockResolvedValueOnce(charResult([makeCharacter("c1", "北部成员", "艾尔王国")], 2, true))
      .mockReturnValueOnce(oldPage.promise).mockResolvedValueOnce(charResult([], 0, false));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    const rows = await screen.findAllByText("艾尔王国");
    fireEvent.click(rows[0]);
    await screen.findByText("北部成员");
    fireEvent.click(screen.getByRole("button", { name: "加载更多成员" }));
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByText("南部同名王国"));
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(3));
    await act(async () => oldPage.resolve(charResult([makeCharacter("c2", "迟到成员", "艾尔王国")], 2, false)));
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", null, { factionEntryId: "w2", limit: 200, offset: 0 });
    expect(screen.queryByText("北部成员")).toBeNull();
    expect(screen.queryByText("迟到成员")).toBeNull();
  });

  it("非 faction 详情不发人物请求；人物关系请求本轮不再发出", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("灰烬之剑");
    screen.getByText("灰烬之剑").click();
    await screen.findByText("传世利器");

    await waitFor(() => expect(api.novelCharacterList).not.toHaveBeenCalled());
    expect(api.novelCharacterRelationList).not.toHaveBeenCalled();
  });

  it("切项目：旧项目势力成员响应晚到不回写", async () => {
    const oldMembers = [makeCharacter("c-old", "旧队成员", "艾尔王国")];
    const dOld = deferred<unknown>();
    api.novelCharacterList
      .mockReturnValueOnce(dOld.promise)
      .mockResolvedValue(charResult([], 0, false));
    const { rerender } = render(
      <WorldviewPanel {...base} projectId="p1" archived={false} onNotice={vi.fn()} />,
    );

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();
    // 先等 p1 的势力成员请求真正发出，再切项目，模拟在途响应晚到。
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));

    api.novelWorldviewList.mockResolvedValue(worldviewResult([{ ...kingdom, projectId: "p2", name: "新项目王国" }]));
    rerender(<WorldviewPanel {...base} projectId="p2" archived={false} onNotice={vi.fn()} />);
    (await screen.findByText("新项目王国")).click();
    dOld.resolve(charResult(oldMembers, 1, false));

    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("旧队成员")).toBeNull();
    await waitFor(() => expect(screen.getByText(/核心成员：0 人/)).toBeTruthy());
  });
});
