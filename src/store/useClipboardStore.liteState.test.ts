/**
 * @vitest-environment jsdom
 */
//! 剪贴板 Lite 面板的四类数据状态（loading/ready/empty/error）与监听状态派生。
//!
//! B1 验收点：
//! - 失败绝不置空数组伪装「暂无记录」：无旧数据 → 错误空态；有旧数据 → 旧数据
//!   原样保留 + liteError，均可重试；
//! - 成功但确实无记录才叫 empty；
//! - 监听状态与列表错误分开：clipboardStatus() 失败是 unknown，绝不默认「监听中」；
//! - liteSeq 防乱序：迟到的旧响应不得覆盖新状态。

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/bridge", () => ({
  clipboardView: vi.fn(),
  clipboardStatus: vi.fn(),
  clipboardToggleItem: vi.fn(),
  clipboardDeleteItems: vi.fn(),
  onClipboardChanged: vi.fn(),
}));

import {
  clipboardDeleteItems,
  clipboardStatus,
  clipboardToggleItem,
  clipboardView,
  type ClipboardStatus,
  type ClipboardView,
} from "../lib/bridge";
import {
  clipboardLiteFilterKey,
  clipboardMonitorState,
  resetClipboardRequestState,
  useClipboardStore,
} from "./useClipboardStore";

const mockedView = vi.mocked(clipboardView);
const mockedStatus = vi.mocked(clipboardStatus);
const mockedToggle = vi.mocked(clipboardToggleItem);
const mockedDelete = vi.mocked(clipboardDeleteItems);

function viewOf(ids: string[]): ClipboardView {
  return {
    items: ids.map((id) => ({ id })),
    groups: [],
    stats: {},
    total_items: ids.length,
  } as unknown as ClipboardView;
}

function statusOf(patch: Partial<ClipboardStatus>): ClipboardStatus {
  return {
    enabled: true,
    paused: false,
    monitoring: false,
    activeJob: null,
    platform: "windows",
    configError: null,
    configOrigin: null,
    captureAllowed: true,
    ...patch,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedView.mockReset();
  mockedStatus.mockReset();
  // 代际/每类缓存一并重置：跨用例的缓存命中会让「再次查询」变成空操作
  resetClipboardRequestState();
  useClipboardStore.setState({
    lite: null,
    liteLoading: false,
    liteStatus: "loading",
    liteError: null,
    monitor: "checking",
    liteFilter: "all|",
    liteFilterTarget: "all|",
    liteTotal: null,
  });
});

describe("loadLite 数据状态机", () => {
  it("成功且有数据 → ready", async () => {
    mockedView.mockResolvedValue(viewOf(["a", "b"]));
    await useClipboardStore.getState().loadLite();
    const s = useClipboardStore.getState();
    expect(s.liteStatus).toBe("ready");
    expect(s.liteError).toBeNull();
    expect(s.lite?.items.map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("成功但确实无记录 → empty（不冒充错误，也不冒充有数据）", async () => {
    mockedView.mockResolvedValue(viewOf([]));
    await useClipboardStore.getState().loadLite();
    expect(useClipboardStore.getState().liteStatus).toBe("empty");
    expect(useClipboardStore.getState().lite?.items).toEqual([]);
  });

  it("失败且无旧数据 → lite 保持 null + error（不置空数组伪装暂无记录）", async () => {
    mockedView.mockRejectedValue(new Error("db locked"));
    await useClipboardStore.getState().loadLite();
    const s = useClipboardStore.getState();
    expect(s.lite).toBeNull();
    expect(s.liteStatus).toBe("error");
    expect(s.liteError).toContain("db locked");
  });

  it("失败但有旧数据 → 旧数据原样保留 + error（异步失败不清除已成功数据）", async () => {
    mockedView.mockResolvedValue(viewOf(["keep-1"]));
    await useClipboardStore.getState().loadLite();
    mockedView.mockRejectedValue(new Error("boom"));
    // 重试路径必须 force：同键普通查询命中每类缓存是复用，不是刷新
    await useClipboardStore.getState().loadLite(undefined, { force: true });
    const s = useClipboardStore.getState();
    expect(s.liteStatus).toBe("error");
    expect(s.lite?.items.map((i) => i.id)).toEqual(["keep-1"]);
    expect(s.liteError).toContain("boom");
  });

  it("失败后重试成功 → 错误清除回到 ready", async () => {
    mockedView.mockRejectedValueOnce(new Error("boom"));
    mockedView.mockResolvedValue(viewOf(["ok"]));
    await useClipboardStore.getState().loadLite();
    await useClipboardStore.getState().loadLite();
    const s = useClipboardStore.getState();
    expect(s.liteStatus).toBe("ready");
    expect(s.liteError).toBeNull();
    expect(s.lite?.items.map((i) => i.id)).toEqual(["ok"]);
  });

  it("releaseLite 释放视图并把状态复位（下次打开重新确认，不携带旧结论）", async () => {
    mockedView.mockResolvedValue(viewOf(["a"]));
    mockedStatus.mockResolvedValue(statusOf({ monitoring: true }));
    await useClipboardStore.getState().loadLite();
    await useClipboardStore.getState().loadMonitor();
    useClipboardStore.getState().releaseLite();
    const s = useClipboardStore.getState();
    expect(s.lite).toBeNull();
    expect(s.liteStatus).toBe("loading");
    expect(s.liteError).toBeNull();
    expect(s.monitor).toBe("checking");
  });

  it("乱序：卸载后迟到的失败响应不得污染新会话", async () => {
    let rejectFirst!: (e: unknown) => void;
    mockedView.mockImplementationOnce(
      () => new Promise<ClipboardView>((_, reject) => (rejectFirst = reject)),
    );
    const first = useClipboardStore.getState().loadLite();
    useClipboardStore.getState().releaseLite(); // 面板关闭：liteSeq 推进
    rejectFirst(new Error("late failure"));
    await first;
    const s = useClipboardStore.getState();
    expect(s.lite).toBeNull();
    expect(s.liteStatus).not.toBe("error");
  });
});

describe("loadMonitor 监听状态", () => {
  it("clipboardStatus 成功 → 按 configError > disabled > paused > monitoring 派生", async () => {
    mockedStatus.mockResolvedValue(statusOf({ monitoring: true }));
    await useClipboardStore.getState().loadMonitor();
    expect(useClipboardStore.getState().monitor).toBe("ok");

    mockedStatus.mockResolvedValue(statusOf({ monitoring: true, configError: { kind: "json", keys: [], message: "x" } }));
    await useClipboardStore.getState().loadMonitor();
    expect(useClipboardStore.getState().monitor).toBe("configError");

    mockedStatus.mockResolvedValue(statusOf({ enabled: false }));
    await useClipboardStore.getState().loadMonitor();
    expect(useClipboardStore.getState().monitor).toBe("disabled");

    mockedStatus.mockResolvedValue(statusOf({ paused: true, monitoring: true }));
    await useClipboardStore.getState().loadMonitor();
    expect(useClipboardStore.getState().monitor).toBe("paused");
  });

  it("clipboardStatus 调用失败 → unknown（绝不默认「监听中」）", async () => {
    mockedStatus.mockRejectedValue(new Error("invoke failed"));
    await useClipboardStore.getState().loadMonitor();
    expect(useClipboardStore.getState().monitor).toBe("unknown");
  });
});

describe("clipboardMonitorState 派生纯函数（六态映射）", () => {
  it("调用失败/无数据 → unknown", () => {
    expect(clipboardMonitorState(null, true)).toBe("unknown");
    expect(clipboardMonitorState(statusOf({ monitoring: true }), true)).toBe("unknown");
    expect(clipboardMonitorState(null, false)).toBe("unknown");
  });

  it("configError 优先（配置异常时 monitoring 不可信）", () => {
    expect(
      clipboardMonitorState(statusOf({ monitoring: true, configError: { kind: "json", keys: [], message: "x" } }), false),
    ).toBe("configError");
  });

  it("enabled=false → disabled；paused=true → paused", () => {
    expect(clipboardMonitorState(statusOf({ enabled: false }), false)).toBe("disabled");
    expect(clipboardMonitorState(statusOf({ paused: true }), false)).toBe("paused");
  });

  it("enabled 且未暂停：monitoring=true → ok，否则 → notRunning（监听线程未运行）", () => {
    expect(clipboardMonitorState(statusOf({ monitoring: true }), false)).toBe("ok");
    expect(clipboardMonitorState(statusOf({ monitoring: false }), false)).toBe("notRunning");
  });
});

describe("loadLite 分段/搜索查询（W1）", () => {
  it("分段查询把 kind/search 传给后端并带每类上限", async () => {
    mockedView.mockResolvedValue(viewOf(["t1"]));
    await useClipboardStore.getState().loadLite({ kind: "text", search: "周报" });
    expect(mockedView).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "text", search: "周报", limit: 30 }),
    );
    const s = useClipboardStore.getState();
    expect(s.liteFilter).toBe("text|周报");
    expect(s.liteTotal).toBe(1);
  });

  it("同键再次查询命中每类缓存，不重发 IPC；切分段才发新请求", async () => {
    mockedView.mockResolvedValue(viewOf(["a"]));
    await useClipboardStore.getState().loadLite({ kind: "all" });
    await useClipboardStore.getState().loadLite({ kind: "all" });
    expect(mockedView).toHaveBeenCalledTimes(1);
    mockedView.mockResolvedValue(viewOf(["u1"]));
    await useClipboardStore.getState().loadLite({ kind: "text" });
    expect(mockedView).toHaveBeenCalledTimes(2);
    expect(useClipboardStore.getState().lite?.items.map((i) => i.id)).toEqual(["u1"]);
  });

  it("force 跳过缓存：实时事件/手动重试拿服务端最新结果", async () => {
    mockedView.mockResolvedValue(viewOf(["old"]));
    await useClipboardStore.getState().loadLite({ kind: "all" });
    mockedView.mockResolvedValue(viewOf(["new"]));
    await useClipboardStore.getState().loadLite(undefined, { force: true });
    expect(mockedView).toHaveBeenCalledTimes(2);
    expect(useClipboardStore.getState().lite?.items.map((i) => i.id)).toEqual(["new"]);
  });

  it("无参数重复最近一次目标筛选（实时事件合并进当前筛选，不退回全部）", async () => {
    mockedView.mockResolvedValue(viewOf(["i1"]));
    await useClipboardStore.getState().loadLite({ kind: "image", search: "设计" });
    mockedView.mockClear();
    mockedView.mockResolvedValue(viewOf(["i2"]));
    await useClipboardStore.getState().loadLite(undefined, { force: true });
    expect(mockedView).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "image", search: "设计" }),
    );
  });

  it("分段失败：liteFilter 保持旧值（面板识别「当前分段尚无成功数据」）", async () => {
    mockedView.mockResolvedValue(viewOf(["a"]));
    await useClipboardStore.getState().loadLite({ kind: "all" });
    mockedView.mockRejectedValue(new Error("boom"));
    await useClipboardStore.getState().loadLite({ kind: "text" });
    const s = useClipboardStore.getState();
    expect(s.liteFilter).toBe("all|");
    expect(s.liteFilterTarget).toBe("text|");
    expect(s.liteStatus).toBe("error");
  });
});

describe("loadLite 仅看收藏（favorite 过滤）", () => {
  it("收藏模式传 favorite:true 并使用独立缓存键；默认请求不出现 favorite 字段", async () => {
    mockedView.mockResolvedValue(viewOf(["plain"]));
    await useClipboardStore.getState().loadLite({ kind: "all" });
    expect(mockedView.mock.calls[0][0]).not.toHaveProperty("favorite");
    expect(clipboardLiteFilterKey({ kind: "all", search: "" })).toBe("all|");

    mockedView.mockResolvedValue(viewOf(["fav-1"]));
    await useClipboardStore.getState().loadLite({ kind: "all", search: "", favorite: true });
    expect(mockedView).toHaveBeenLastCalledWith(
      expect.objectContaining({ favorite: true, limit: 30 }),
    );
    expect(useClipboardStore.getState().liteFilter).toBe("all||fav");
    expect(useClipboardStore.getState().lite?.items.map((i) => i.id)).toEqual(["fav-1"]);
  });
});

describe("轻量收藏/置顶/删除动作", () => {
  it("切换收藏：成功后同步 lite 与 view 并按最近收藏筛选重载；收藏模式下取消收藏立即移出", async () => {
    const base = {
      id: "fav-1",
      favorite: true,
      pinned: false,
    } as never;
    mockedView.mockResolvedValue({
      items: [base],
      groups: [],
      stats: {},
      total_items: 1,
    } as unknown as ClipboardView);
    useClipboardStore.setState({
      view: { items: [{ ...(base as object), id: "fav-1" }], groups: [], stats: {}, total_items: 1 } as never,
    });
    await useClipboardStore.getState().loadLite({ kind: "all", search: "", favorite: true });
    expect(useClipboardStore.getState().lite?.items.map((i) => i.id)).toEqual(["fav-1"]);

    mockedToggle.mockResolvedValue({ ...(base as object), favorite: false } as never);
    mockedView.mockResolvedValue({
      items: [],
      groups: [],
      stats: {},
      total_items: 0,
    } as unknown as ClipboardView);
    const result = await useClipboardStore.getState().toggleLiteItemFlag("fav-1", "favorite");
    expect(mockedToggle).toHaveBeenCalledWith("fav-1", "favorite");
    expect(result.item.favorite).toBe(false);
    expect(result.stale).toBe(false);
    // 重载按最近一次目标（收藏筛选）执行
    expect(mockedView).toHaveBeenLastCalledWith(
      expect.objectContaining({ favorite: true }),
    );
    expect(useClipboardStore.getState().lite?.items).toEqual([]);
    expect(useClipboardStore.getState().liteTotal).toBe(0);
  });

  it("切换失败不修改 lite 并抛出；刷新失败保留已成功 patch 并标记 stale", async () => {
    const base = { id: "p1", favorite: false, pinned: false } as never;
    mockedView.mockResolvedValue({
      items: [base],
      groups: [],
      stats: {},
      total_items: 1,
    } as unknown as ClipboardView);
    await useClipboardStore.getState().loadLite({ kind: "all" });

    mockedToggle.mockRejectedValueOnce(new Error("denied"));
    await expect(
      useClipboardStore.getState().toggleLiteItemFlag("p1", "pinned"),
    ).rejects.toThrow("denied");
    expect(useClipboardStore.getState().lite?.items[0]?.pinned).toBe(false);

    mockedToggle.mockResolvedValueOnce({ ...(base as object), pinned: true } as never);
    mockedView.mockRejectedValueOnce(new Error("refresh failed"));
    const res = await useClipboardStore.getState().toggleLiteItemFlag("p1", "pinned");
    expect(res.item.pinned).toBe(true);
    expect(res.stale).toBe(true);
    expect(useClipboardStore.getState().lite?.items[0]?.pinned).toBe(true);
  });

  it("删除：只在回执 deleted>0 时移除并重载；未删除抛错保留原行", async () => {
    const base = { id: "d1", favorite: false, pinned: false } as never;
    mockedView.mockResolvedValue({
      items: [base],
      groups: [],
      stats: {},
      total_items: 1,
    } as unknown as ClipboardView);
    await useClipboardStore.getState().loadLite({ kind: "all" });

    mockedDelete.mockResolvedValueOnce({
      deleted: 0,
      freed_bytes: 0,
      retained_shared: 0,
      groups_deleted: 0,
    } as never);
    await expect(useClipboardStore.getState().deleteLiteItem("d1")).rejects.toThrow();
    expect(useClipboardStore.getState().lite?.items.map((i) => i.id)).toEqual(["d1"]);

    mockedDelete.mockResolvedValueOnce({
      deleted: 1,
      freed_bytes: 10,
      retained_shared: 0,
      groups_deleted: 0,
    } as never);
    mockedView.mockResolvedValueOnce({
      items: [],
      groups: [],
      stats: {},
      total_items: 0,
    } as unknown as ClipboardView);
    const res = await useClipboardStore.getState().deleteLiteItem("d1");
    expect(mockedDelete).toHaveBeenCalledWith(["d1"]);
    expect(res.stale).toBe(false);
    expect(useClipboardStore.getState().lite?.items).toEqual([]);
    expect(useClipboardStore.getState().liteTotal).toBe(0);
  });
});
