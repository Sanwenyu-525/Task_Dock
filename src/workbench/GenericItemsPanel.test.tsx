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
vi.mock("../workspace/workspaceItemDeletion", () => ({ previewWorkspaceItemDeletion: previewDeletion }));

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
    expect(screen.queryByText("还没有阶段数据。")).toBeNull();
    expect(screen.queryByText("没有待推进事项。")).toBeNull();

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

    fireEvent.click(screen.getByRole("button", { name: "切换「补全第二章」状态" }));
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
  it("归档项目：新增 / 状态切换 / 删除入口全部置灰，不渲染创建引导", () => {
    render(<GenericItemsPanel {...props({ archived: true, items: [todoItem] })} />);

    expect((screen.getByRole("button", { name: /添加/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "切换「补全第二章」状态" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "删除事项「补全第二章」" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.queryByRole("button", { name: /添加第一条/ })).toBeNull();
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
      impact: { descendantsDeleted: 2, gameLinksDeleted: 1 }, previewHash: "a".repeat(64) };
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

  it("分组统计按全量事项计算：筛选不改变右栏阶段工作量口径", () => {
    render(
      <GenericItemsPanel
        {...props({ items: [todoItem, doneItem, blockedItem], kind: "novel", novelStats })}
      />,
    );

    // 总数 3：待办 / 完成 / 受阻各一；右栏总数口径不随筛选变化。
    expect(screen.getByText("3 项")).toBeTruthy();
    expect(screen.getByText("已完成").previousElementSibling?.textContent).toBe("1");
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
