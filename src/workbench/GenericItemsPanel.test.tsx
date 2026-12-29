/**
 * @vitest-environment jsdom
 */
//! 通用事项页测试：列表渲染、首载失败 / 真实空态 / 筛选无结果、刷新失败保留旧数据
//! （stale-error）、归档只读、新增防重复与草稿保留、删除确认、小说统计局部失败与
//! kind 隔离。只通过 props 注入回调 mock，不 mock React/DOM。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import GenericItemsPanel from "./GenericItemsPanel";
import type { GenericItemsPanelProps } from "./GenericItemsPanel";
import type { WorkspaceItem } from "../lib/contracts/models";
import type { NovelOverviewStats } from "./creative/novel/types";
import { activeModuleGuard, dirtyModuleGuard } from "../lib/moduleGuard";
import type { WorkspaceItemDeletePreview } from "../workspace/workspaceItemDeletion";

const { previewDeletion } = vi.hoisted(() => ({ previewDeletion: vi.fn() }));
vi.mock("../workspace/workspaceItemDeletion", async (importOriginal) => ({ ...(await importOriginal<typeof import("../workspace/workspaceItemDeletion")>()), previewWorkspaceItemDeletion: previewDeletion }));

const todoItem: WorkspaceItem = {
  id: "i1",
  projectId: "p1",
  parentId: null,
  title: "补全第二章",
  stage: "章节",
  status: "todo",
  sortOrder: 0,
  metadataJson: "{}",
  createdAt: "2026-11-20T08:00:00+00:00",
  updatedAt: "2026-11-20T08:00:00+00:00",
};

const doneItem: WorkspaceItem = {
  ...todoItem,
  id: "i2",
  title: "整理人物弧光",
  stage: "人物",
  status: "done",
};

const blockedItem: WorkspaceItem = {
  ...todoItem,
  id: "i3",
  title: "卡点大纲",
  stage: "大纲",
  status: "blocked",
};

const novelStats: NovelOverviewStats = {
  volumes: 1,
  chapters: 12,
  words: 32000,
  characters: 5,
  locations: 2,
  worldviews: 3,
  recentChapters: 2,
  recentWords: 1800,
  lastChapter: {
    chapterId: "c1",
    title: "第三章",
    volumeTitle: "第一卷",
    wordCount: 3200,
    updatedAt: "2026-11-21T09:00:00+00:00",
  },
  targetWords: 80000,
  targetUpdatedAt: null,
};

function props(overrides: Partial<GenericItemsPanelProps> = {}): GenericItemsPanelProps {
  return {
    projectId: "p1",
    items: [],
    status: "ready",
    error: null,
    archived: false,
    kind: "development",
    itemsNoun: "开发事项",
    stageHint: "阶段（如 api / ui）",
    emptyHint: "还没有开发事项。",
    onAddItem: vi.fn(async () => "ok" as const),
    onSaveItem: vi.fn(async () => "ok" as const),
    onCycleItemStatus: vi.fn(async () => undefined),
    onRemoveItem: vi.fn(async () => "ok" as const),
    onOpenOverview: vi.fn(),
    onRetry: vi.fn(),
    novelStats: null,
    novelStatsLoading: false,
    novelStatsError: null,
    onRetryNovelStats: vi.fn(),
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(cleanup);

describe("GenericItemsPanel 读取失败态", () => {
  it("读取失败且无数据：显示错误与重试，不显示空态或 0 计数", () => {
    const onRetry = vi.fn();
    render(<GenericItemsPanel {...props({ status: "error", error: "db unavailable", onRetry })} />);

    expect(screen.getByTestId("workspace-items-error")).toBeTruthy();
    expect(screen.getByText("开发事项读取失败")).toBeTruthy();
    expect(screen.getAllByText("db unavailable").length).toBeGreaterThan(0);
    expect(screen.getAllByText("读取失败").length).toBeGreaterThan(0);
    expect(screen.queryByText("共 0 项")).toBeNull();
    expect(screen.queryByText("还没有开发事项。")).toBeNull();
    // 右栏也不把失败渲染成 0 阶段 / 没有待推进事项。
    expect(screen.getByText("阶段统计暂不可用")).toBeTruthy();
    expect(screen.queryByText("还没有阶段数据")).toBeNull();
    expect(screen.queryByText("没有待推进事项")).toBeNull();

    fireEvent.click(
      screen.getAllByRole("button", { name: /重试/ }).find((button) =>
        button.closest("[data-testid='workspace-items-error']"),
      ) as HTMLButtonElement,
    );
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("真实空数据仍显示完整空态与 0 计数，主操作聚焦标题输入", () => {
    render(<GenericItemsPanel {...props()} />);

    expect(screen.getByText("还没有开发事项。")).toBeTruthy();
    expect(screen.getByTestId("workspace-items-empty")).toBeTruthy();
    expect(screen.getByText("共 0 项")).toBeTruthy();
    expect(screen.queryByTestId("workspace-items-error")).toBeNull();

    const input = screen.getByLabelText("开发事项标题") as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: /添加第一条/ }));
    expect(document.activeElement).toBe(input);
  });

  it("状态芯片单击即触发切换回调，不复制系统任务数据", () => {
    const onCycleItemStatus = vi.fn(async () => undefined);
    render(<GenericItemsPanel {...props({ items: [todoItem], onCycleItemStatus })} />);

    fireEvent.click(
      screen.getByRole("button", { name: "切换「补全第二章」状态，当前：待办" }),
    );
    expect(onCycleItemStatus).toHaveBeenCalledWith(todoItem);
  });

  it("筛选无结果时给出清除入口，清除后恢复真实列表", () => {
    render(<GenericItemsPanel {...props({ items: [todoItem] })} />);
    const board = screen.getByLabelText("开发事项清单");

    fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value: "不存在的标题" } });
    expect(screen.getByTestId("workspace-items-no-results")).toBeTruthy();
    expect(within(board).queryByText("补全第二章")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.queryByTestId("workspace-items-no-results")).toBeNull();
    expect(within(board).getByText("补全第二章")).toBeTruthy();
  });

  it("刷新失败但保留缓存数据：旧列表继续展示，出现 stale-error 提示与重试，不翻成空态", () => {
    const onRetry = vi.fn();
    render(
      <GenericItemsPanel
        {...props({ items: [todoItem], status: "error", error: "refresh failed", onRetry })}
      />,
    );

    expect(screen.getAllByText("补全第二章").length).toBeGreaterThan(0);
    expect(screen.getByText("共 1 项")).toBeTruthy();
    // stale-error 提示：保留旧数据但明确不是最新，并提供重试。
    const stale = screen.getByTestId("workspace-items-stale");
    expect(stale.textContent).toContain("更新失败，正在显示上次数据");
    expect(stale.textContent).toContain("refresh failed");
    expect(screen.queryByTestId("workspace-items-error")).toBeNull();
    expect(screen.queryByText("还没有开发事项。")).toBeNull();

    fireEvent.click(within(stale).getByRole("button", { name: /重试/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("加载中显示加载提示，不提前显示空态", () => {
    render(<GenericItemsPanel {...props({ status: "loading" })} />);

    expect(screen.getByText("正在加载事项…")).toBeTruthy();
    expect(screen.queryByText("还没有开发事项。")).toBeNull();
  });
});

describe("GenericItemsPanel 归档只读", () => {
  it("归档项目：快速新增 / 状态切换 / 删除入口全部置灰", () => {
    render(<GenericItemsPanel {...props({ archived: true, items: [todoItem] })} />);

    expect((screen.getByRole("button", { name: "添加" }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "切换「补全第二章」状态，当前：待办" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "删除事项「补全第二章」" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    // 有数据时不渲染空态主操作。
    expect(screen.queryByRole("button", { name: /添加第一条/ })).toBeNull();
  });

  it("归档且无事项：空态主操作仍渲染但禁用，并带归档提示", () => {
    render(<GenericItemsPanel {...props({ archived: true, items: [] })} />);

    const addFirst = screen.getByRole("button", { name: /添加第一条/ }) as HTMLButtonElement;
    expect(addFirst.disabled).toBe(true);
    expect(addFirst.getAttribute("data-tip")).toBe("项目已归档，恢复后可新增事项");
    expect(screen.getByText("还没有开发事项")).toBeTruthy();
    expect((screen.getByLabelText("开发事项标题") as HTMLInputElement).disabled).toBe(true);
  });
});

describe("GenericItemsPanel 新增交互", () => {
  it("在途期间重复点击只提交一次；成功后清空草稿", async () => {
    const deferredAdd = deferred<"ok">();
    const onAddItem = vi.fn(() => deferredAdd.promise);
    render(<GenericItemsPanel {...props({ onAddItem })} />);

    const titleInput = screen.getByLabelText("开发事项标题") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "新事项" } });
    const addButton = screen.getByRole("button", { name: "添加" });
    fireEvent.click(addButton);
    fireEvent.click(addButton);

    expect(onAddItem).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "添加中…" })).toBeTruthy();

    deferredAdd.resolve("ok");
    await waitFor(() => {
      expect((screen.getByLabelText("开发事项标题") as HTMLInputElement).value).toBe("");
    });
  });

  it("新增失败时保留已填草稿，不清空输入", async () => {
    const onAddItem = vi.fn(async () => "failed" as const);
    render(<GenericItemsPanel {...props({ onAddItem })} />);

    const titleInput = screen.getByLabelText("开发事项标题") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "未保存事项" } });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    await waitFor(() => expect(onAddItem).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText("开发事项标题") as HTMLInputElement).value).toBe("未保存事项");
  });

  it("输入法组合中的 Enter（keyCode 229 / isComposing）不提交；普通 Enter 正常新增（标题与阶段输入均生效）", async () => {
    const onAddItem = vi.fn(async () => "ok" as const);
    render(<GenericItemsPanel {...props({ onAddItem })} />);

    const titleInput = screen.getByLabelText("开发事项标题") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "中文输入事项" } });
    fireEvent.keyDown(titleInput, { key: "Enter", keyCode: 229 });
    expect(onAddItem).not.toHaveBeenCalled();
    fireEvent(
      titleInput,
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true }),
    );
    expect(onAddItem).not.toHaveBeenCalled();

    fireEvent.keyDown(titleInput, { key: "Enter" });
    await waitFor(() => expect(onAddItem).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect((screen.getByLabelText("开发事项标题") as HTMLInputElement).value).toBe("");
    });

    // 阶段输入同样守卫：组合态 Enter 不提交，普通 Enter 正常新增。
    fireEvent.change(screen.getByLabelText("开发事项标题"), { target: { value: "带阶段事项" } });
    const stageInput = screen.getByLabelText("阶段") as HTMLInputElement;
    fireEvent.change(stageInput, { target: { value: "大纲" } });
    fireEvent.keyDown(stageInput, { key: "Enter", keyCode: 229 });
    expect(onAddItem).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(stageInput, { key: "Enter" });
    await waitFor(() => expect(onAddItem).toHaveBeenCalledTimes(2));
  });
});

describe("GenericItemsPanel 快速添加草稿守卫", () => {
  it("无草稿时守卫不脏：切模块 / 切项目可直接放行，不弹出离开确认", () => {
    render(<GenericItemsPanel {...props()} />);

    // 守卫已注册但未脏，壳层询问时应直接放行，不打扰用户。
    expect(dirtyModuleGuard()).toBeNull();
  });

  it("有未提交草稿时注册脏守卫：离开意图被拦下、草稿保留；明确放弃后才清空，卸载即注销", async () => {
    const { unmount } = render(<GenericItemsPanel {...props()} />);

    const titleInput = screen.getByLabelText("开发事项标题") as HTMLInputElement;
    const stageInput = screen.getByLabelText("阶段") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "待提交事项" } });
    fireEvent.change(stageInput, { target: { value: "大纲" } });

    // 脏守卫生效：壳层在切模块 / 切项目前会走既有确认流程；草稿仍在表单中不被清空。
    const guard = await waitFor(() => {
      const g = dirtyModuleGuard();
      expect(g).not.toBeNull();
      return g;
    });
    expect(guard?.label()).toBe("快速添加开发事项");
    expect(titleInput.value).toBe("待提交事项");
    expect(stageInput.value).toBe("大纲");

    // 用户明确放弃：守卫收尾清空草稿，之后守卫重新变为可放行。
    act(() => guard?.discard());
    expect(titleInput.value).toBe("");
    expect(stageInput.value).toBe("");
    expect(dirtyModuleGuard()).toBeNull();

    // 卸载（模块切走）后注销，不残留全局守卫。
    unmount();
    expect(activeModuleGuard()).toBeNull();
  });
});

describe("GenericItemsPanel 删除确认", () => {
  it("预览完成后显示级联数量，取消不删除，确认携带该次预览", async () => {
    const pending = deferred<WorkspaceItemDeletePreview>();
    const preview = { projectId: "p1", target: { id: "i1", title: todoItem.title, revision: 4 },
      impact: { descendantsDeleted: 2, gameLinksDeleted: 1, issueLinksDeleted: 0, visualLinksDeleted: 0, itemReviewsDeleted: 0 }, previewHash: "a".repeat(64) };
    previewDeletion.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(preview);
    const onRemoveItem = vi.fn(async () => "ok" as const);
    render(<GenericItemsPanel {...props({ items: [todoItem], onRemoveItem })} />);

    fireEvent.click(screen.getByRole("button", { name: "删除事项「补全第二章」" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => pending.resolve(preview));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("删除事项？");
    expect(dialog.textContent).toContain("补全第二章");
    expect(dialog.textContent).toContain("2 个子事项");
    expect(dialog.textContent).toContain("1 条游戏对象关联");

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onRemoveItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "删除事项「补全第二章」" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除事项和子项" }));
    await waitFor(() => expect(onRemoveItem).toHaveBeenCalledWith(todoItem, preview));
  });
});

describe("GenericItemsPanel 小说统计与 kind 隔离", () => {
  it("小说类型渲染写作节奏卡片并展示真实统计；非小说类型不渲染该卡片", () => {
    render(<GenericItemsPanel {...props({ kind: "novel", novelStats })} />);
    expect(screen.getByLabelText("写作节奏与全书目标")).toBeTruthy();
    expect(screen.getByText("32,000")).toBeTruthy();

    cleanup();
    render(<GenericItemsPanel {...props({ kind: "game" })} />);
    expect(screen.queryByLabelText("写作节奏与全书目标")).toBeNull();
  });

  it("全书统计局部失败：主列表不受影响，局部错误可见并可重试", () => {
    const onRetryNovelStats = vi.fn();
    render(
      <GenericItemsPanel
        {...props({
          kind: "novel",
          items: [todoItem],
          novelStats: null,
          novelStatsLoading: false,
          novelStatsError: "统计读取失败",
          onRetryNovelStats,
        })}
      />,
    );

    expect(screen.getAllByText("补全第二章").length).toBeGreaterThan(0);
    expect(screen.getByText("全书统计读取失败")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /重试/ }));
    expect(onRetryNovelStats).toHaveBeenCalledTimes(1);
  });

  it("分组统计按全量事项计算：五状态计数合计等于总数，筛选不改变右栏口径", () => {
    render(
      <GenericItemsPanel
        {...props({ items: [todoItem, doneItem, blockedItem], kind: "novel", novelStats })}
      />,
    );

    const rail = screen.getByLabelText("写作节奏与阶段概览");
    const statBlocks = Array.from(
      rail.querySelectorAll(".ws-items-work-stats > div"),
    ).map((node) => ({
      count: node.querySelector("strong")?.textContent,
      label: node.querySelector("span")?.textContent,
    }));
    // 待办 / 进行中 / 受阻 / 完成 / 归档：1 / 0 / 1 / 1 / 0，合计 3。
    expect(statBlocks).toEqual([
      { count: "1", label: "待办" },
      { count: "0", label: "进行中" },
      { count: "1", label: "受阻" },
      { count: "1", label: "完成" },
      { count: "0", label: "归档" },
    ]);
    expect(statBlocks.reduce((sum, entry) => sum + Number(entry.count), 0)).toBe(3);

    // 完成率 1/3 ≈ 33%，阶段条按真实阶段各一条。
    expect(rail.querySelector(".ws-items-donut > span")?.textContent).toBe("33%");
    expect(rail.querySelectorAll(".ws-items-stage-bar")).toHaveLength(3);

    // 待推进：受阻 + 待办两条，徽标显示 2 项。
    const focusCard = within(rail).getByLabelText("待推进事项");
    expect(focusCard.querySelector(".ws-items-side-badge")?.textContent).toBe("2 项");
    expect(focusCard.querySelectorAll(".ws-items-focus-row")).toHaveLength(2);

    // 表格筛选后，右栏仍按全量统计。
    fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value: "不存在" } });
    expect(rail.querySelectorAll(".ws-items-work-stats > div")).toHaveLength(5);
    expect(rail.querySelector(".ws-items-donut > span")?.textContent).toBe("33%");
  });
});

describe("GenericItemsPanel round37 统一原型结构", () => {
  function renderItems(items: WorkspaceItem[], overrides: Partial<GenericItemsPanelProps> = {}) {
    return render(
      <GenericItemsPanel {...props({ items, kind: "development", ...overrides })} />,
    );
  }

  it("表头只有事项/状态/更新/操作四列，行内不出现阶段文案，分组进度条带 aria 值", () => {
    const items: WorkspaceItem[] = [
      { ...todoItem, id: "a", title: "第一卷开篇", stage: "章节", status: "todo" },
      { ...doneItem, id: "b", title: "第一卷收束", stage: "章节", status: "done" },
      { ...blockedItem, id: "c", title: "大纲事项", stage: "大纲", status: "blocked" },
    ];
    renderItems(items);
    const board = screen.getByLabelText("开发事项清单");

    const head = board.querySelector(".ws-items-table-head");
    expect(head).not.toBeNull();
    expect(
      Array.from(head!.querySelectorAll("span")).map((node) => node.textContent),
    ).toEqual(["事项", "状态", "更新", "操作"]);

    const firstRow = board.querySelector(".ws-items-table-row");
    expect(firstRow?.textContent).not.toContain("章节");

    const firstGroup = board.querySelector(".ws-items-group");
    expect(firstGroup?.querySelector(".ws-items-group-meta")?.textContent).toBe("完成 1/2");
    const prog = firstGroup?.querySelector(".ws-items-group-prog");
    expect(prog?.getAttribute("role")).toBe("progressbar");
    expect(prog?.getAttribute("aria-valuemin")).toBe("0");
    expect(prog?.getAttribute("aria-valuemax")).toBe("100");
    expect(prog?.getAttribute("aria-valuenow")).toBe("50");
  });

  it("待推进按受阻→进行中→待办排序，同状态按更新时间倒序，最多 6 条", () => {
    const base = { ...todoItem, stage: "章节" };
    const items: WorkspaceItem[] = [
      { ...base, id: "t1", title: "待办旧", status: "todo", updatedAt: "2026-12-01T00:00:00Z" },
      { ...base, id: "t2", title: "待办新", status: "todo", updatedAt: "2026-12-10T00:00:00Z" },
      { ...base, id: "d1", title: "进行中A", status: "doing", updatedAt: "2026-12-09T00:00:00Z" },
      { ...base, id: "b1", title: "受阻X", status: "blocked", updatedAt: "2026-12-08T00:00:00Z" },
      { ...base, id: "d2", title: "进行中B", status: "doing", updatedAt: "2026-12-11T00:00:00Z" },
      { ...base, id: "t3", title: "待办中", status: "todo", updatedAt: "2026-12-05T00:00:00Z" },
      { ...base, id: "t4", title: "待办超出", status: "todo", updatedAt: "2026-12-12T00:00:00Z" },
    ];
    renderItems(items);
    const rail = screen.getByLabelText("事项概览");
    const titles = Array.from(rail.querySelectorAll(".ws-items-focus-title")).map((n) =>
      n.textContent,
    );
    expect(titles).toHaveLength(6);
    expect(titles).toEqual([
      "受阻X",
      "进行中B",
      "进行中A",
      "待办超出",
      "待办新",
      "待办中",
    ]);
  });

  it("筛选时看板徽标显示筛选命中数与总数，无筛选时显示共 N 项", () => {
    renderItems([todoItem, doneItem, blockedItem]);
    expect(screen.getByText("共 3 项")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value: "第二章" } });
    expect(screen.getByText("筛选 1 / 3 项")).toBeTruthy();
  });

  it("窄容器抽屉开关：aria-expanded 切换、Esc 与遮罩关闭并归还焦点；不再渲染概览外链", () => {
    const onOpenOverview = vi.fn();
    renderItems([todoItem], { onOpenOverview });

    const toggle = screen.getByRole("button", { name: "打开事项概览" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("事项概览")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "关闭概览" }));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);

    expect(screen.queryByText(/概览\s*↗/)).toBeNull();
    expect(onOpenOverview).not.toHaveBeenCalled();
  });
});

describe("GenericItemsPanel 游戏制作事项入口", () => {
  it("自定义阶段 all 与全部阶段分别筛选", () => {
    render(<GenericItemsPanel {...props({
      kind: "game",
      itemsNoun: "制作事项",
      items: [
        { ...todoItem, title: "全量命名阶段的事项", stage: "all" },
        { ...doneItem, title: "带前缀阶段的事项", stage: "stage:all" },
      ],
    })} />);
    const list = within(within(screen.getByRole("region", { name: "制作事项清单" })).getByRole("list"));
    const select = screen.getByRole("combobox", { name: "事项阶段筛选" });
    fireEvent.click(select);
    fireEvent.click(screen.getByRole("option", { name: "all" }));
    expect(list.getByText("全量命名阶段的事项")).toBeTruthy();
    expect(list.queryByText("带前缀阶段的事项")).toBeNull();

    fireEvent.click(select);
    fireEvent.click(screen.getByRole("option", { name: "stage:all" }));
    expect(list.queryByText("全量命名阶段的事项")).toBeNull();
    expect(list.getByText("带前缀阶段的事项")).toBeTruthy();

    fireEvent.click(select);
    fireEvent.click(screen.getByRole("option", { name: "全部阶段" }));
    expect(list.getByText("全量命名阶段的事项")).toBeTruthy();
    expect(list.getByText("带前缀阶段的事项")).toBeTruthy();
  });
  it("统一页创建、编辑展示分类/负责人/进度，使用 saveItem 而非快速添加", async () => {
    const onSaveItem = vi.fn(async () => "ok" as const);
    const onAddItem = vi.fn(async () => "ok" as const);
    const gameItem = { ...todoItem, revision: 2, metadataJson: '{"category":"character","owner":"小王","progress":40}' };
    render(<GenericItemsPanel {...props({ kind: "game", itemsNoun: "制作事项", items: [gameItem], onSaveItem, onAddItem })} />);
    expect(screen.getByText("角色 · 小王 · 40%")).toBeTruthy();
    expect(screen.queryByLabelText("制作事项标题")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "编辑制作事项「补全第二章」" }));
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "角色建模" } });
    expect(dirtyModuleGuard()?.label()).toBe("编辑制作事项");
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onSaveItem).toHaveBeenCalledWith(expect.objectContaining({ id: "i1", expectedRevision: 2, title: "角色建模" }));
    fireEvent.click(screen.getByRole("button", { name: "新建制作事项" }));
    expect(screen.getByRole("dialog", { name: "新建制作事项" })).toBeTruthy();
    expect(onAddItem).not.toHaveBeenCalled();
  });

  it("游戏真实空态入口打开制作事项编辑器，归档后所有写入口禁用", () => {
    const { rerender } = render(<GenericItemsPanel {...props({ kind: "game" })} />);
    fireEvent.click(screen.getByRole("button", { name: /添加第一条/ }));
    expect(screen.getByRole("dialog", { name: "新建制作事项" })).toBeTruthy();
    rerender(<GenericItemsPanel {...props({ kind: "game", archived: true, items: [todoItem] })} />);
    expect((screen.getByRole("button", { name: "新建制作事项" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "编辑制作事项「补全第二章」" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "保存事项" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("项目切换清空旧草稿，旧保存完成不关闭新项目的编辑器", async () => {
    const pendingSave = deferred<"ok">();
    const onSaveItem = vi.fn(() => pendingSave.promise);
    const { rerender } = render(<GenericItemsPanel {...props({ kind: "game", onSaveItem })} />);
    fireEvent.click(screen.getByRole("button", { name: "新建制作事项" }));
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "旧项目事项" } });
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    rerender(<GenericItemsPanel {...props({ kind: "game", projectId: "p2", onSaveItem })} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "新建制作事项" }));
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "新项目草稿" } });
    await act(async () => pendingSave.resolve("ok"));
    expect((screen.getByLabelText("事项标题") as HTMLInputElement).value).toBe("新项目草稿");
  });
});

describe("GenericItemsPanel round37 小说 kind 原型对齐", () => {
  function novelProps(overrides: Partial<GenericItemsPanelProps> = {}): GenericItemsPanelProps {
    return props({
      kind: "novel",
      itemsNoun: "写作事项",
      stageHint: "阶段（如 章节 / 卷 / 人物）",
      emptyHint: "还没有写作事项。",
      ...overrides,
    });
  }

  it("根节点带 data-kind；快速新增使用原型占位文案与按钮可访问名", () => {
    render(<GenericItemsPanel {...novelProps()} />);

    expect(document.querySelector(".ws-items-page")?.getAttribute("data-kind")).toBe("novel");
    const titleInput = screen.getByLabelText("事项标题") as HTMLInputElement;
    expect(titleInput.placeholder).toBe("事项标题");
    const stageInput = screen.getByLabelText("阶段") as HTMLInputElement;
    expect(stageInput.placeholder).toBe("阶段（可选）");
    expect(screen.getByRole("button", { name: "添加写作事项" })).toBeTruthy();
    expect(screen.getByText("添加写作事项")).toBeTruthy();
  });

  it("非小说 kind 保持原占位文案，快速新增按钮不附加小说 aria-label", () => {
    render(<GenericItemsPanel {...props()} />);

    expect(screen.getByLabelText("开发事项标题")).toBeTruthy();
    const addButton = screen.getByRole("button", { name: "添加" });
    expect(addButton.getAttribute("aria-label")).toBeNull();
  });

  it("小说空态无说明长文，首条操作是描边小按钮；归档时页内黄条出现且操作禁用", () => {
    const { unmount } = render(<GenericItemsPanel {...novelProps()} />);

    expect(screen.getByText("还没有写作事项")).toBeTruthy();
    expect(screen.queryByText("还没有写作事项。")).toBeNull();
    const addFirst = screen.getByRole("button", { name: /添加第一条/ }) as HTMLButtonElement;
    expect(addFirst.className).toContain("ws-items-empty-add");
    expect(addFirst.className).not.toContain("ws-btn-primary");
    unmount();

    render(<GenericItemsPanel {...novelProps({ archived: true })} />);
    expect(screen.getByTestId("items-archive-banner")).toBeTruthy();
    expect(screen.getByText(/项目已归档，当前为只读状态/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /添加第一条/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("小说筛选无结果使用紧凑空态（无长说明），清除筛选仍可用", () => {
    render(<GenericItemsPanel {...novelProps({ items: [todoItem] })} />);

    fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value: "不存在的标题" } });
    expect(screen.getByTestId("workspace-items-no-results")).toBeTruthy();
    expect(screen.queryByText("调整关键词、状态或阶段筛选后再试。")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.queryByTestId("workspace-items-no-results")).toBeNull();
  });

  it("小说删除确认使用 novel 变体；非小说 kind 保持默认确认外观", async () => {
    const pending = deferred<WorkspaceItemDeletePreview>();
    const preview: WorkspaceItemDeletePreview = {
      projectId: "p1",
      target: { id: "i1", title: todoItem.title, revision: 4 },
      impact: { descendantsDeleted: 0, gameLinksDeleted: 0, issueLinksDeleted: 0, visualLinksDeleted: 0, itemReviewsDeleted: 0 },
      previewHash: "a".repeat(64),
    };
    previewDeletion.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(preview);

    const { unmount } = render(<GenericItemsPanel {...novelProps({ items: [todoItem] })} />);
    fireEvent.click(screen.getByRole("button", { name: "删除事项「补全第二章」" }));
    await act(async () => pending.resolve(preview));
    await screen.findByRole("dialog");
    expect(document.querySelector(".ui-confirm-novel")).toBeTruthy();
    unmount();

    previewDeletion.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(preview);
    render(<GenericItemsPanel {...props({ items: [todoItem] })} />);
    fireEvent.click(screen.getByRole("button", { name: "删除事项「补全第二章」" }));
    await act(async () => pending.resolve(preview));
    await screen.findByRole("dialog");
    expect(document.querySelector(".ui-confirm-novel")).toBeNull();
  });
});
