/**
 * @vitest-environment jsdom
 */
//! 线索面板人物关联候选回归：服务端搜索 + 单页上限 + 竞态代次 + 已选回显。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelCharacterList: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelStoryThreadDelete: vi.fn(),
  novelStoryThreadDeleteImpact: vi.fn(),
  novelStoryThreadLinksSet: vi.fn(),
  novelStoryThreadSave: vi.fn(),
  novelStoryThreadSnapshot: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);

import type { CreativeModuleProps } from "../types";
import type { NovelCharacter } from "./types";
import { StoryThreadPanel } from "./StoryThreadPanel";
import { activeModuleGuard } from "../../../lib/moduleGuard";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeCharacter(index: number, name?: string): NovelCharacter {
  return {
    id: `char-${index}`,
    projectId: "p1",
    name: name ?? `人物${index}`,
    aliases: "",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "",
    status: "active",
    notes: "",
    tags: [],
    sortOrder: index,
    createdAt: "2026-11-27T09:00:00+00:00",
    updatedAt: "2026-11-27T09:00:00+00:00",
  };
}

const manyCharacters = Array.from({ length: 250 }, (_, i) => makeCharacter(i + 1));

const thread = {
  revision: 1,
  id: "thread-1",
  projectId: "p1",
  threadKind: "foreshadow" as const,
  title: "铜钥匙",
  description: "第一章埋下的铜钥匙",
  status: "resolved" as const,
  importance: 3,
  expectedPayoff: "第三章开锁",
  actualPayoff: "",
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
};

const echoLink = {
  id: "link-1",
  projectId: "p1",
  threadId: "thread-1",
  role: "related" as const,
  targetType: "character" as const,
  targetId: "char-echo",
  targetName: "陆青",
  invalid: false,
  note: "",
  createdAt: "2026-11-27T09:00:00+00:00",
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

function filterCharacters(query?: string): NovelCharacter[] {
  const q = (query ?? "").trim();
  return manyCharacters.filter((item) => !q || item.name.includes(q));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelStoryThreadDeleteImpact.mockResolvedValue({ projectId: "p1", target: thread, impact: { links: 1, statusHistory: 1 }, previewHash: "preview" });
  api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => {
    const rows = filterCharacters(query);
    const page = rows.slice(0, 50);
    return {
      characters: page,
      total: rows.length,
      limit: 50,
      offset: 0,
      truncated: rows.length > 50,
    };
  });
  api.novelStoryThreadSnapshot.mockResolvedValue({
    threads: [thread],
    links: [echoLink],
    statusHistory: [],
    warnings: [],
  });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    brief: null,
    nodes: [],
    plotlines: [],
    nodePlotlines: [],
  });
  api.novelTimelineSnapshot.mockResolvedValue({
    events: [],
    relations: [],
    eventLinks: [],
    presentations: [],
  });
});

afterEach(cleanup);

function echoCheckbox(): HTMLInputElement {
  const label = screen.getByText("陆青").closest("label");
  expect(label).toBeTruthy();
  const input = label?.querySelector("input");
  expect(input).toBeTruthy();
  return input as HTMLInputElement;
}

describe("StoryThreadPanel · 人物关联候选服务端搜索", () => {
  it("首屏只取一页人物候选，标注已加载 N / 共 M 与截断提示，已选人物回显勾选", async () => {
    render(<StoryThreadPanel {...props()} />);
    expect(await screen.findByRole("heading", { name: "铜钥匙" })).toBeTruthy();

    await screen.findByText(/已加载 50 \/ 共 250/);
    await screen.findByText(/仅显示匹配前 50 条，请继续输入关键词/);
    expect(api.novelCharacterList).toHaveBeenCalledWith("p1", undefined, { limit: 50 });
    expect(echoCheckbox().checked).toBe(true);
  });

  it("250 人物中靠后者可被服务端搜索命中，请求带 query 与 limit", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(screen.getByLabelText("搜索关联人物"), {
      target: { value: "人物250" },
    });
    expect(await screen.findByText("人物250")).toBeTruthy();
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "人物250", { limit: 50 });
  });

  it("已选人物不在当前候选结果中仍按 targetName 回显且保持勾选", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(screen.getByLabelText("搜索关联人物"), {
      target: { value: "人物250" },
    });
    await screen.findByText("人物250");
    expect(echoCheckbox().checked).toBe(true);
  });

  it("搜索竞态：先返回的旧关键词响应不得覆盖最新关键词结果", async () => {
    const oldQuery = deferred<{ characters: NovelCharacter[]; total: number }>();
    const oldCharacter = makeCharacter(999, "旧关键词人物");
    const newCharacter = makeCharacter(998, "新关键词人物");
    api.novelCharacterList
      .mockReturnValueOnce(oldQuery.promise)
      .mockResolvedValue({
        characters: [newCharacter],
        total: 1,
        limit: 50,
        offset: 0,
        truncated: false,
      });

    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(screen.getByLabelText("搜索关联人物"), {
      target: { value: "旧关键词" },
    });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("搜索关联人物"), {
      target: { value: "新关键词" },
    });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));

    oldQuery.resolve({ characters: [oldCharacter], total: 1 });
    expect(screen.queryByText("旧关键词人物")).toBeNull();
    expect(await screen.findByText("新关键词人物")).toBeTruthy();
  });

  it("归档态保存关联入口保持禁用", async () => {
    render(<StoryThreadPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档，伏笔与线索只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存关联" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("StoryThreadPanel · 核心/辅助分层与回收呈现（2026-11-29）", () => {
  it("核心快照失败：显示错误与重试，不渲染空态", async () => {
    api.novelStoryThreadSnapshot.mockRejectedValueOnce(new Error("读取失败"));
    render(<StoryThreadPanel {...props()} />);

    expect(await screen.findByText("伏笔与线索读取失败")).toBeTruthy();
    expect(screen.queryByText("还没有伏笔与线索")).toBeNull();
    expect(screen.getByRole("button", { name: "重试加载" })).toBeTruthy();
  });

  it("核心快照返回 null：页面错误与重试，不出现原始 TypeError、不停在加载态", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValue(null);
    render(<StoryThreadPanel {...props()} />);

    expect(await screen.findByText("伏笔与线索读取失败")).toBeTruthy();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("线索快照返回为空");
    expect(alert.textContent).not.toContain("Cannot read properties");
    expect(screen.queryByText("还没有伏笔与线索")).toBeNull();

    api.novelStoryThreadSnapshot.mockResolvedValue({
      threads: [thread],
      links: [echoLink],
      statusHistory: [],
      warnings: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    expect(await screen.findByRole("heading", { name: "铜钥匙" })).toBeTruthy();
  });

  it("核心成功 + 章节辅助失败：条目仍可编辑，章节选择器降级为暂不可用", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节读取失败"));
    render(<StoryThreadPanel {...props()} />);

    expect(await screen.findByRole("heading", { name: "铜钥匙" })).toBeTruthy();
    expect(screen.getByText(/部分辅助数据暂不可用/)).toBeTruthy();
    expect(screen.getAllByText(/章节候选读取失败，暂不可用/).length).toBeGreaterThan(0);
    // 核心数据不受影响：保存条目入口可用。
    expect(screen.getByRole("button", { name: "保存条目" }).hasAttribute("disabled")).toBe(false);
  });

  it("条目为空：EmptyState 大空态 + 新建入口", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValue({
      threads: [],
      links: [],
      statusHistory: [],
      warnings: [],
    });
    render(<StoryThreadPanel {...props()} />);

    expect(await screen.findByText("还没有伏笔与线索")).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建第一条/ })).toBeTruthy();
  });

  it("筛选无结果：列表给 no-results + 清除筛选，详情给 no-selection", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.click(screen.getByRole("combobox", { name: "线索类型筛选" }));
    fireEvent.click(screen.getByRole("option", { name: "线索" }));

    expect(await screen.findByText("没有匹配筛选条件的条目")).toBeTruthy();
    expect(screen.getByText("选择一个条目查看详情")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(await screen.findByRole("heading", { name: "铜钥匙" })).toBeTruthy();
  });

  it("失效关联：标记目标已不存在，并可移除后保存", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValue({
      threads: [thread],
      links: [
        {
          ...echoLink,
          id: "link-bad",
          role: "setup",
          targetType: "chapter",
          targetId: "ch-gone",
          targetName: "已删除章节",
          invalid: true,
        },
      ],
      statusHistory: [],
      warnings: [],
    });
    api.novelStoryThreadLinksSet.mockResolvedValue([]);
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    expect(await screen.findByText("1 条关联的目标已不存在")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "移除失效关联" }));
    fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
    await waitFor(() =>
      expect(api.novelStoryThreadLinksSet).toHaveBeenCalledWith("p1", "thread-1", [], 1),
    );
  });

  it("回收状态摘要：状态、重要度与预计/实际回收位置清晰呈现", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    const payoff = screen.getByRole("region", { name: "回收状态" });
    expect(within(payoff).getByText("已回收")).toBeTruthy();
    expect(within(payoff).getByText(/重要度 3 级/)).toBeTruthy();
    expect(within(payoff).getByText(/第三章开锁/)).toBeTruthy();
    expect(within(payoff).getByText(/未关联章节或场景/)).toBeTruthy();
    // 状态历史区块始终可见；无记录时解释何时追加。
    const history = screen.getByRole("region", { name: "线索状态历史" });
    expect(within(history).getByText(/尚无状态变更记录/)).toBeTruthy();
  });

  it("刷新失败保留上次条目、关联与历史，显示 stale 提示，不退回空列表", async () => {
    const historyEntry = {
      id: "h1",
      threadId: "thread-1",
      fromStatus: null,
      toStatus: "planted" as const,
      reason: "埋设登场",
      changedAt: "2026-11-27T09:00:00+00:00",
    };
    api.novelStoryThreadSnapshot
      .mockResolvedValueOnce({
        threads: [thread],
        links: [echoLink],
        statusHistory: [historyEntry],
        warnings: [],
      })
      .mockRejectedValueOnce(new Error("刷新失败"));
    api.novelStoryThreadSave.mockResolvedValue(thread);
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.click(screen.getByRole("button", { name: "保存条目" }));

    // 后台刷新失败：stale 内联提示，不是整页首次加载错误。
    expect(await screen.findByText("刷新失败，正在显示上次读取的条目")).toBeTruthy();
    // 旧条目、关联与状态历史仍在 DOM，未被清空成空列表。
    expect(screen.getByRole("heading", { name: "铜钥匙" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /铜钥匙/ }).length).toBeGreaterThan(0);
    expect(screen.getByText(/埋设登场/)).toBeTruthy();
    expect(screen.queryByText("还没有伏笔与线索")).toBeNull();
    expect(screen.queryByText("伏笔与线索读取失败")).toBeNull();
  });

  it("编辑条目字段注册模块守卫，未保存时 isDirty 为 true", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(document.getElementById("thread-title")!, {
      target: { value: "被修改的标题" },
    });
    expect(activeModuleGuard()?.isDirty()).toBe(true);
  });
});

describe("StoryThreadPanel · 状态矩阵与写操作守卫（2026-12-02）", () => {
  function deferredBoth<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it("首次加载中：显示加载态，不渲染空列表或 0 条", async () => {
    const pending = deferredBoth<{
      threads: typeof thread[];
      links: typeof echoLink[];
      statusHistory: [];
      warnings: [];
    }>();
    api.novelStoryThreadSnapshot.mockReturnValueOnce(pending.promise);
    render(<StoryThreadPanel {...props()} />);

    await screen.findByText("正在读取伏笔与线索");
    expect(screen.queryByText("铜钥匙")).toBeNull();
    expect(screen.queryByText("还没有伏笔与线索")).toBeNull();
  });

  it("保存成功：提交参数与草稿一致，通知 ok 并刷新列表", async () => {
    const onNotice = vi.fn();
    api.novelStoryThreadSave.mockResolvedValue({ ...thread, title: "铜钥匙改", revision: 2 });
    render(<StoryThreadPanel {...props({ onNotice })} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(screen.getByLabelText("条目标题"), {
      target: { value: "铜钥匙改" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存条目" }));

    await waitFor(() =>
      expect(api.novelStoryThreadSave).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ title: "铜钥匙改" }),
        "thread-1",
        1,
      ),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("铜钥匙改"));
  });

  it("保存失败：页内可见错误，onNotice 报 error 且带条目名，草稿与旧条目不被清空", async () => {
    const onNotice = vi.fn();
    api.novelStoryThreadSave.mockRejectedValue(new Error("网络异常"));
    render(<StoryThreadPanel {...props({ onNotice })} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(screen.getByLabelText("条目标题"), {
      target: { value: "未保存草稿" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存条目" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("网络异常"),
    );
    // 失败走全局 error 通知，文案带失败对象（条目名）与具体原因，不是泛化「操作失败」。
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("铜钥匙"));
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("网络异常"));
    // 不伪装成功：没有 ok 通知；草稿与旧条目保留。
    expect(onNotice).not.toHaveBeenCalledWith("ok", expect.anything());
    expect((screen.getByLabelText("条目标题") as HTMLInputElement).value).toBe("未保存草稿");
    expect(screen.getByRole("heading", { name: "铜钥匙" })).toBeTruthy();
  });

  it("保存关联失败：onNotice 报 error 并带条目名，关联草稿与旧条目保留", async () => {
    const onNotice = vi.fn();
    api.novelStoryThreadLinksSet.mockRejectedValue(new Error("关联写入失败"));
    render(<StoryThreadPanel {...props({ onNotice })} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.click(screen.getByRole("button", { name: "保存关联" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("关联写入失败"),
    );
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("铜钥匙"));
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("关联写入失败"));
    expect(onNotice).not.toHaveBeenCalledWith("ok", expect.anything());
    // 旧条目与已选人物回显保留，不伪装关联已保存。
    expect(screen.getByRole("heading", { name: "铜钥匙" })).toBeTruthy();
    expect(echoCheckbox().checked).toBe(true);
  });

  it("删除：取消确认不调用删除接口", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.click(screen.getByRole("button", { name: "删除条目" }));
    fireEvent.click(await screen.findByRole("button", { name: "取消" }));
    expect(api.novelStoryThreadDelete).not.toHaveBeenCalled();
  });

  it("删除：展示影响计数，确认后带相同版本和指纹", async () => {
    api.novelStoryThreadDelete.mockResolvedValue({ ok: true });
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.click(screen.getByRole("button", { name: "删除条目" }));
    const dialog = await screen.findByRole("dialog", { name: "删除伏笔/线索？" });
    expect(within(dialog).getByText(/1 条关联、1 条状态历史/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "删除条目" }));
    await waitFor(() =>
      expect(api.novelStoryThreadDelete).toHaveBeenCalledWith("p1", "thread-1", 1, "preview"),
    );
  });

  it("删除失败：目标条目仍在，错误可见，onNotice 报 error 且带条目名", async () => {
    const onNotice = vi.fn();
    api.novelStoryThreadDelete.mockRejectedValue(new Error("删除失败"));
    render(<StoryThreadPanel {...props({ onNotice })} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.click(screen.getByRole("button", { name: "删除条目" }));
    const dialog = await screen.findByRole("dialog", { name: "删除伏笔/线索？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除条目" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("删除失败"),
    );
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("铜钥匙"));
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("删除失败"));
    expect(onNotice).not.toHaveBeenCalledWith("ok", expect.anything());
    expect(screen.getByRole("heading", { name: "铜钥匙" })).toBeTruthy();
  });

  it("归档项目：空集合下新建入口禁用，并展示只读原因", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValue({
      threads: [],
      links: [],
      statusHistory: [],
      warnings: [],
    });
    render(<StoryThreadPanel {...props({ archived: true })} />);

    await screen.findByText("还没有伏笔与线索");
    expect(screen.getByText(/项目已归档，伏笔与线索只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建第一条/ }).hasAttribute("disabled")).toBe(true);
  });

  it("切换项目：旧项目数据不闪现，迟到的旧响应被丢弃", async () => {
    const p1Pending = deferredBoth<{
      threads: typeof thread[];
      links: typeof echoLink[];
      statusHistory: [];
      warnings: [];
    }>();
    api.novelStoryThreadSnapshot.mockImplementation((projectId: string) => {
      if (projectId === "p1") return p1Pending.promise;
      return Promise.resolve({ threads: [], links: [], statusHistory: [], warnings: [] });
    });

    const { rerender } = render(<StoryThreadPanel {...props({ projectId: "p1" })} />);
    rerender(<StoryThreadPanel {...props({ projectId: "p2" })} />);

    p1Pending.resolve({ threads: [thread], links: [echoLink], statusHistory: [], warnings: [] });
    await waitFor(() => expect(api.novelStoryThreadSnapshot).toHaveBeenCalledWith("p2"));
    expect(screen.queryByText("铜钥匙")).toBeNull();
    expect(await screen.findByText("还没有伏笔与线索")).toBeTruthy();
  });

  it("回收链路：埋设 / 预期 / 实际三段标签可见；未回收不显示为已回收", async () => {
    const plannedThread = {
      ...thread,
      id: "thread-2",
      title: "夜行灯",
      status: "planned" as const,
      expectedPayoff: "第四章点明身份",
      actualPayoff: "",
    };
    api.novelStoryThreadSnapshot.mockResolvedValue({
      threads: [plannedThread],
      links: [],
      statusHistory: [],
      warnings: [],
    });
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "夜行灯" });

    const payoff = screen.getByRole("region", { name: "回收状态" });
    expect(within(payoff).getByText("埋设位置")).toBeTruthy();
    expect(within(payoff).getByText("预期回收")).toBeTruthy();
    expect(within(payoff).getByText("实际回收")).toBeTruthy();
    expect(within(payoff).getByText("计划")).toBeTruthy();
    expect(within(payoff).queryByText("已回收")).toBeNull();
    expect(within(payoff).getByText("未填写说明")).toBeTruthy();
  });

  it("首次加载失败：整页错误 + 重试入口，不渲染空列表或旧条目", async () => {
    api.novelStoryThreadSnapshot.mockRejectedValueOnce(new Error("首次加载失败"));
    render(<StoryThreadPanel {...props()} />);

    expect(await screen.findByText("伏笔与线索读取失败")).toBeTruthy();
    expect(screen.queryByText("铜钥匙")).toBeNull();
    expect(screen.queryByText("还没有伏笔与线索")).toBeNull();
    expect(screen.getByRole("button", { name: "重试加载" })).toBeTruthy();
  });

  it("分栏骨架：侧栏列表与主区详情同时挂载，不塌陷成单列", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    expect(screen.getByRole("complementary", { name: "伏笔与线索列表" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "回收状态" })).toBeTruthy();
    // 侧栏列表项与主区详情标题同时在 DOM 中。
    expect(screen.getAllByRole("button", { name: /铜钥匙/ }).length).toBeGreaterThan(0);
  });
});
