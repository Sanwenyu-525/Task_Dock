//! 收集箱分页与计数口径（不使用真实 Tauri）。
//!
//! 钉住三件事：首屏展示 50 条（后端多取 1 条探测 hasMore）、`hasMore` 只在确有下一页时为真、
//! 续拉按 id 去重且不覆盖已有；计数只取后端快照（`inbox_count` / `total_count`），不从已加载条数推算。

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptureItem } from "../lib/contracts/models";
import {
  CAPTURE_LITE_LIMIT,
  CAPTURE_PAGE_SIZE,
  captureLiteQueryKey,
  useCaptureStore,
} from "./useCaptureStore";

vi.mock("../lib/bridge", () => ({
  quickCaptureList: vi.fn(),
  quickCaptureGet: vi.fn(),
  quickCaptureState: vi.fn(),
  quickCaptureMarkHandled: vi.fn(),
  quickCaptureConvertToTask: vi.fn(),
  quickCaptureDelete: vi.fn(),
  quickCaptureBatchMarkHandled: vi.fn(),
  quickCaptureBatchConvertToTask: vi.fn(),
}));

import {
  quickCaptureBatchConvertToTask,
  quickCaptureBatchMarkHandled,
  quickCaptureConvertToTask,
  quickCaptureDelete,
  quickCaptureGet,
  quickCaptureList,
  quickCaptureMarkHandled,
  quickCaptureState,
} from "../lib/bridge";

const listMock = vi.mocked(quickCaptureList);
const getMock = vi.mocked(quickCaptureGet);
const stateMock = vi.mocked(quickCaptureState);
const deleteMock = vi.mocked(quickCaptureDelete);
const convertMock = vi.mocked(quickCaptureConvertToTask);
const markMock = vi.mocked(quickCaptureMarkHandled);
const batchMarkMock = vi.mocked(quickCaptureBatchMarkHandled);
const batchConvertMock = vi.mocked(quickCaptureBatchConvertToTask);

function item(id: string, kind: CaptureItem["kind"] = "text"): CaptureItem {
  return {
    id,
    client_id: `c-${id}`,
    kind,
    content: `内容 ${id}`,
    url: null,
    note: null,
    status: "inbox",
    task_id: null,
    source: null,
    created_at: "2026-11-25T00:00:00Z",
    updated_at: "2026-11-25T00:00:00Z",
    attachments: [],
  };
}

function reset() {
  useCaptureStore.setState({
    items: [],
    filter: "inbox",
    kindFilter: "all",
    query: "",
    locateItem: null,
    loading: false,
    error: null,
    hasMore: false,
    loadingMore: false,
    inboxCount: 0,
    inboxCountLoaded: false,
    totalCount: 0,
    totalCountLoaded: false,
    lite: null,
    liteLoading: false,
    liteError: null,
    liteQuery: { status: "inbox", kind: null, search: "" },
    liteDataKey: "",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  reset();
  stateMock.mockResolvedValue({
    draft: null,
    last_type: "text",
    inbox_count: 120,
    total_count: 300,
  });
});

describe("收集箱分页", () => {
  it("首屏展示 50 条并用第 51 条探测 hasMore，计数来自后端快照", async () => {
    const page = Array.from({ length: CAPTURE_PAGE_SIZE + 1 }, (_, i) => item(`a${i}`));
    listMock.mockResolvedValueOnce(page);
    await useCaptureStore.getState().load();
    const s = useCaptureStore.getState();
    expect(s.items).toHaveLength(CAPTURE_PAGE_SIZE);
    expect(s.hasMore).toBe(true);
    expect(s.inboxCount).toBe(120);
    expect(s.totalCount).toBe(300);
    expect(s.totalCountLoaded).toBe(true);
    expect(listMock).toHaveBeenCalledWith("inbox", null, null, CAPTURE_PAGE_SIZE + 1, 0);
  });

  it("不足一页即到底；续拉不改变「未处理」与「全部」计数", async () => {
    listMock.mockResolvedValueOnce([item("a"), item("b")]);
    await useCaptureStore.getState().load();
    expect(useCaptureStore.getState().hasMore).toBe(false);

    // 已到底：不排队下一页，续拉必须直接返回、不发请求。
    await useCaptureStore.getState().loadMore();
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(useCaptureStore.getState().items).toHaveLength(2);
  });

  it("续拉按 offset 追加，并按 id 去重（两次请求之间新增记录不产生重复行）", async () => {
    const first = Array.from({ length: CAPTURE_PAGE_SIZE + 1 }, (_, i) => item(`p${i}`));
    listMock.mockResolvedValueOnce(first);
    await useCaptureStore.getState().load();

    // 第二页里混入一条与第一页重复的记录（模拟期间有新记录插入导致位移）。
    const second = [item("p0"), item("n1"), item("n2")];
    listMock.mockResolvedValueOnce(second);
    await useCaptureStore.getState().loadMore();

    const s = useCaptureStore.getState();
    expect(listMock).toHaveBeenLastCalledWith(
      "inbox",
      null,
      null,
      CAPTURE_PAGE_SIZE + 1,
      CAPTURE_PAGE_SIZE,
    );
    expect(s.items).toHaveLength(CAPTURE_PAGE_SIZE + 2);
    expect(s.items.filter((it) => it.id === "p0")).toHaveLength(1);
    expect(s.hasMore).toBe(false);
    expect(s.loadingMore).toBe(false);
    expect(s.inboxCount).toBe(120);
    expect(s.totalCount).toBe(300);
  });

  it("旧后端没有 total_count 时不猜：标记未加载，不拿已加载条数顶替", async () => {
    stateMock.mockResolvedValue({
      draft: null,
      last_type: "text",
      inbox_count: 7,
    });
    listMock.mockResolvedValueOnce([item("a")]);
    await useCaptureStore.getState().load();
    const s = useCaptureStore.getState();
    expect(s.totalCountLoaded).toBe(false);
    expect(s.totalCount).toBe(0);
  });

  it("续拉期间切换筛选：旧响应不污染新列表，loadingMore 复位", async () => {
    const first = Array.from({ length: CAPTURE_PAGE_SIZE + 1 }, (_, i) => item(`f${i}`));
    listMock.mockResolvedValueOnce(first);
    await useCaptureStore.getState().load();

    let resolveMore!: (value: CaptureItem[]) => void;
    listMock.mockReturnValueOnce(
      new Promise<CaptureItem[]>((resolve) => {
        resolveMore = resolve;
      }),
    );
    const more = useCaptureStore.getState().loadMore();
    expect(useCaptureStore.getState().loadingMore).toBe(true);

    // 切换筛选触发新的 load；此时旧续页仍在途。
    listMock.mockResolvedValueOnce([item("all-1")]);
    useCaptureStore.getState().setFilter("all");
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(useCaptureStore.getState().items.map((i) => i.id)).toEqual(["all-1"]);
    expect(useCaptureStore.getState().loadingMore).toBe(false);

    resolveMore(first);
    await more;
    expect(useCaptureStore.getState().items.map((i) => i.id)).toEqual(["all-1"]);
    expect(useCaptureStore.getState().loadingMore).toBe(false);
    expect(useCaptureStore.getState().loading).toBe(false);
  });

  it("续拉期间手动刷新：旧响应不覆盖刷新结果", async () => {
    const first = Array.from({ length: CAPTURE_PAGE_SIZE + 1 }, (_, i) => item(`r${i}`));
    listMock.mockResolvedValueOnce(first);
    await useCaptureStore.getState().load();

    let resolveMore!: (value: CaptureItem[]) => void;
    listMock.mockReturnValueOnce(
      new Promise<CaptureItem[]>((resolve) => {
        resolveMore = resolve;
      }),
    );
    const more = useCaptureStore.getState().loadMore();

    listMock.mockResolvedValueOnce([item("fresh")]);
    await useCaptureStore.getState().refresh();
    expect(useCaptureStore.getState().items.map((i) => i.id)).toEqual(["fresh"]);
    expect(useCaptureStore.getState().loadingMore).toBe(false);

    resolveMore(first);
    await more;
    expect(useCaptureStore.getState().items.map((i) => i.id)).toEqual(["fresh"]);
  });

  it("续拉期间删除条目：分页状态复位，迟到页不再追加", async () => {
    const first = Array.from({ length: CAPTURE_PAGE_SIZE + 1 }, (_, i) => item(`d${i}`));
    listMock.mockResolvedValueOnce(first);
    await useCaptureStore.getState().load();

    let resolveMore!: (value: CaptureItem[]) => void;
    listMock.mockReturnValueOnce(
      new Promise<CaptureItem[]>((resolve) => {
        resolveMore = resolve;
      }),
    );
    const more = useCaptureStore.getState().loadMore();
    deleteMock.mockResolvedValueOnce(undefined);
    await useCaptureStore.getState().remove("d0");
    expect(useCaptureStore.getState().loadingMore).toBe(false);
    expect(useCaptureStore.getState().items.some((i) => i.id === "d0")).toBe(false);

    resolveMore([item("late")]);
    await more;
    expect(useCaptureStore.getState().items.some((i) => i.id === "late")).toBe(false);
    expect(useCaptureStore.getState().loadingMore).toBe(false);
  });

  it("续拉失败后恢复 loadingMore，可再次重试", async () => {
    const first = Array.from({ length: CAPTURE_PAGE_SIZE + 1 }, (_, i) => item(`e${i}`));
    listMock.mockResolvedValueOnce(first);
    await useCaptureStore.getState().load();

    listMock.mockRejectedValueOnce(new Error("网络中断"));
    await useCaptureStore.getState().loadMore();
    expect(useCaptureStore.getState().loadingMore).toBe(false);
    expect(useCaptureStore.getState().error).toContain("网络中断");
    expect(useCaptureStore.getState().hasMore).toBe(true);

    listMock.mockResolvedValueOnce([item("retry")]);
    await useCaptureStore.getState().loadMore();
    expect(useCaptureStore.getState().items.some((i) => i.id === "retry")).toBe(true);
    expect(useCaptureStore.getState().loadingMore).toBe(false);
  });

  it("连续点击只产生一个有效续页请求", async () => {
    const first = Array.from({ length: CAPTURE_PAGE_SIZE + 1 }, (_, i) => item(`c${i}`));
    listMock.mockResolvedValueOnce(first);
    await useCaptureStore.getState().load();

    let resolveMore!: (value: CaptureItem[]) => void;
    listMock.mockReturnValueOnce(
      new Promise<CaptureItem[]>((resolve) => {
        resolveMore = resolve;
      }),
    );
    const one = useCaptureStore.getState().loadMore();
    const two = useCaptureStore.getState().loadMore();
    const three = useCaptureStore.getState().loadMore();
    expect(listMock).toHaveBeenCalledTimes(2); // 首屏 1 次 + 续页 1 次

    resolveMore([item("once")]);
    await Promise.all([one, two, three]);
    expect(useCaptureStore.getState().items.filter((i) => i.id === "once")).toHaveLength(1);
    expect(useCaptureStore.getState().loadingMore).toBe(false);
  });
});

describe("捕获事件刷新策略", () => {
  it("收集箱不可见、Lite 未打开：只刷计数，不拉完整列表", async () => {
    await useCaptureStore.getState().refreshAfterCreated(false);
    expect(listMock).not.toHaveBeenCalled();
    expect(stateMock).toHaveBeenCalledTimes(1);
    expect(useCaptureStore.getState().inboxCount).toBe(120);
  });

  it("收集箱可见：刷新完整列表与计数，只发一次首屏请求", async () => {
    listMock.mockResolvedValueOnce([item("visible")]);
    await useCaptureStore.getState().refreshAfterCreated(true);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(listMock).toHaveBeenCalledWith("inbox", null, null, CAPTURE_PAGE_SIZE + 1, 0);
    expect(useCaptureStore.getState().items.map((i) => i.id)).toEqual(["visible"]);
  });

  it("Lite 已打开但收集箱不可见：只刷 8 条切片，不拉完整首屏", async () => {
    useCaptureStore.setState({ lite: [] });
    listMock.mockResolvedValueOnce([item("lite")]);
    await useCaptureStore.getState().refreshAfterCreated(false);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(listMock).toHaveBeenCalledWith("inbox", null, null, CAPTURE_LITE_LIMIT, 0);
    expect(useCaptureStore.getState().lite?.map((i) => i.id)).toEqual(["lite"]);
    expect(useCaptureStore.getState().items).toEqual([]);
  });
});

describe("收集箱搜索/类型与定位", () => {
  it("类型筛选与搜索词进入后端请求参数", async () => {
    listMock.mockResolvedValueOnce([item("t1", "text"), item("t2", "text")]);
    await useCaptureStore.getState().setKindFilter("text");
    expect(listMock).toHaveBeenLastCalledWith(
      "inbox",
      "text",
      null,
      CAPTURE_PAGE_SIZE + 1,
      0,
    );
    listMock.mockResolvedValueOnce([item("t1", "text")]);
    await useCaptureStore.getState().setQuery("关键词");
    expect(listMock).toHaveBeenLastCalledWith(
      "inbox",
      "text",
      "关键词",
      CAPTURE_PAGE_SIZE + 1,
      0,
    );
  });

  it("定位越页补一条不进分页 offset/计数，重复 ID 不重复", async () => {
    listMock.mockResolvedValueOnce([]);
    await useCaptureStore.getState().load();
    getMock.mockResolvedValueOnce(item("far"));
    await useCaptureStore.getState().ensureItem("far");
    expect(useCaptureStore.getState().locateItem?.id).toBe("far");
    expect(useCaptureStore.getState().items).toHaveLength(0);
    await useCaptureStore.getState().ensureItem("far");
    expect(getMock).toHaveBeenCalledTimes(1);
  });
});

describe("转换/处理/删除后的定位一致性", () => {
  it("全部筛选下转任务保留原记录并更新 converted 状态", async () => {
    const a = item("a");
    useCaptureStore.setState({ filter: "all", items: [a, item("b")], inboxCount: 2 });
    convertMock.mockResolvedValue({ ...a, status: "converted", task_id: "task-1" });
    const updated = await useCaptureStore.getState().convertToTask("a");

    expect(updated.status).toBe("converted");
    expect(useCaptureStore.getState().items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(useCaptureStore.getState().items[0].status).toBe("converted");
    expect(useCaptureStore.getState().inboxCount).toBe(1);
  });

  it("转任务失败不改动原记录与列表", async () => {
    const a = item("a");
    useCaptureStore.setState({ filter: "all", items: [a], inboxCount: 1 });
    convertMock.mockRejectedValue(new Error("数据库忙"));

    await expect(useCaptureStore.getState().convertToTask("a")).rejects.toThrow();
    expect(useCaptureStore.getState().items).toEqual([a]);
    expect(useCaptureStore.getState().inboxCount).toBe(1);
  });

  it("目标就是越页定位条目时，转任务同步 locateItem 状态而不是清空", async () => {
    const far = item("far");
    useCaptureStore.setState({ filter: "all", items: [], locateItem: far });
    convertMock.mockResolvedValue({ ...far, status: "converted" });

    await useCaptureStore.getState().convertToTask("far");
    expect(useCaptureStore.getState().locateItem?.status).toBe("converted");
  });

  it("标记已处理：converted 记录不调用 IPC、不扣计数，定位条目保持 converted", async () => {
    const converted = { ...item("c"), status: "converted" as const, task_id: "t" };
    useCaptureStore.setState({
      filter: "all",
      items: [converted],
      locateItem: converted,
      inboxCount: 5,
    });
    markMock.mockResolvedValue(converted);

    await useCaptureStore.getState().markHandled("c");
    expect(markMock).not.toHaveBeenCalled();
    expect(useCaptureStore.getState().items[0].status).toBe("converted");
    expect(useCaptureStore.getState().locateItem?.status).toBe("converted");
    expect(useCaptureStore.getState().inboxCount).toBe(5);
  });

  it("删除定位中的记录会清掉 locateItem，不留下幽灵条目", async () => {
    const far = item("far");
    useCaptureStore.setState({ items: [far], locateItem: far });
    deleteMock.mockResolvedValue(undefined);

    await useCaptureStore.getState().remove("far");
    expect(useCaptureStore.getState().items).toEqual([]);
    expect(useCaptureStore.getState().locateItem).toBeNull();
  });

  it("越页 locateItem：markHandled 从 inbox 扣一次计数", async () => {
    const far = item("far");
    useCaptureStore.setState({
      filter: "all",
      items: [],
      locateItem: far,
      inboxCount: 5,
      totalCount: 9,
      totalCountLoaded: true,
    });
    markMock.mockResolvedValue({ ...far, status: "handled" });

    await useCaptureStore.getState().markHandled("far");
    expect(useCaptureStore.getState().inboxCount).toBe(4);
    expect(useCaptureStore.getState().totalCount).toBe(9);
    expect(useCaptureStore.getState().locateItem).toMatchObject({
      id: "far",
      status: "handled",
    });
  });

  it("越页 locateItem：convertToTask 从 inbox 扣一次计数", async () => {
    const far = item("far");
    useCaptureStore.setState({
      filter: "all",
      items: [],
      locateItem: far,
      inboxCount: 5,
      totalCount: 9,
      totalCountLoaded: true,
    });
    convertMock.mockResolvedValue({ ...far, status: "converted", task_id: "t1" });

    await useCaptureStore.getState().convertToTask("far");
    expect(useCaptureStore.getState().inboxCount).toBe(4);
    expect(useCaptureStore.getState().totalCount).toBe(9);
    expect(useCaptureStore.getState().locateItem?.status).toBe("converted");
  });

  it("越页 locateItem：remove 从 inbox 扣一次且只减 totalCount 一次", async () => {
    const far = item("far");
    useCaptureStore.setState({
      filter: "all",
      items: [],
      locateItem: far,
      inboxCount: 5,
      totalCount: 9,
      totalCountLoaded: true,
    });
    deleteMock.mockResolvedValue(undefined);

    await useCaptureStore.getState().remove("far");
    expect(useCaptureStore.getState().inboxCount).toBe(4);
    expect(useCaptureStore.getState().totalCount).toBe(8);
    expect(useCaptureStore.getState().locateItem).toBeNull();
  });

  it("items 与 locateItem 同 ID：三个操作都只扣一次", async () => {
    // markHandled
    let record = item("same");
    useCaptureStore.setState({
      filter: "all",
      items: [record],
      locateItem: record,
      inboxCount: 5,
    });
    markMock.mockResolvedValue({ ...record, status: "handled" });
    await useCaptureStore.getState().markHandled("same");
    expect(useCaptureStore.getState().inboxCount).toBe(4);

    // convertToTask
    reset();
    record = item("same");
    useCaptureStore.setState({
      filter: "all",
      items: [record],
      locateItem: record,
      inboxCount: 5,
    });
    convertMock.mockResolvedValue({ ...record, status: "converted" });
    await useCaptureStore.getState().convertToTask("same");
    expect(useCaptureStore.getState().inboxCount).toBe(4);

    // remove
    reset();
    record = item("same");
    useCaptureStore.setState({
      filter: "all",
      items: [record],
      locateItem: record,
      inboxCount: 5,
      totalCount: 9,
      totalCountLoaded: true,
    });
    deleteMock.mockResolvedValue(undefined);
    await useCaptureStore.getState().remove("same");
    expect(useCaptureStore.getState().inboxCount).toBe(4);
    expect(useCaptureStore.getState().totalCount).toBe(8);
  });

  it("handled/converted 记录不扣 inboxCount，删除非 inbox 只减 totalCount", async () => {
    const handled = { ...item("h"), status: "handled" as const };
    useCaptureStore.setState({
      filter: "all",
      items: [handled],
      locateItem: handled,
      inboxCount: 5,
      totalCount: 9,
      totalCountLoaded: true,
    });
    markMock.mockResolvedValue(handled);
    await useCaptureStore.getState().markHandled("h");
    expect(markMock).not.toHaveBeenCalled();
    expect(useCaptureStore.getState().inboxCount).toBe(5);

    reset();
    const converted = { ...item("c"), status: "converted" as const };
    useCaptureStore.setState({
      filter: "all",
      items: [converted],
      locateItem: converted,
      inboxCount: 5,
      totalCount: 9,
      totalCountLoaded: true,
    });
    convertMock.mockResolvedValue(converted);
    await useCaptureStore.getState().convertToTask("c");
    expect(useCaptureStore.getState().inboxCount).toBe(5);

    reset();
    const converted2 = { ...item("c2"), status: "converted" as const };
    useCaptureStore.setState({
      filter: "all",
      items: [converted2],
      locateItem: converted2,
      inboxCount: 5,
      totalCount: 9,
      totalCountLoaded: true,
    });
    deleteMock.mockResolvedValue(undefined);
    await useCaptureStore.getState().remove("c2");
    expect(useCaptureStore.getState().inboxCount).toBe(5);
    expect(useCaptureStore.getState().totalCount).toBe(8);
  });

  it("失败操作不扣计数；删除失败保留 locateItem", async () => {
    const far = item("far");
    useCaptureStore.setState({
      filter: "all",
      items: [],
      locateItem: far,
      inboxCount: 5,
      totalCount: 9,
      totalCountLoaded: true,
    });
    markMock.mockRejectedValueOnce(new Error("忙"));
    await expect(useCaptureStore.getState().markHandled("far")).rejects.toThrow();
    expect(useCaptureStore.getState().inboxCount).toBe(5);
    expect(useCaptureStore.getState().locateItem?.status).toBe("inbox");

    convertMock.mockRejectedValueOnce(new Error("忙"));
    await expect(useCaptureStore.getState().convertToTask("far")).rejects.toThrow();
    expect(useCaptureStore.getState().inboxCount).toBe(5);
    expect(useCaptureStore.getState().locateItem?.status).toBe("inbox");

    deleteMock.mockRejectedValueOnce(new Error("忙"));
    await expect(useCaptureStore.getState().remove("far")).rejects.toThrow();
    expect(useCaptureStore.getState().inboxCount).toBe(5);
    expect(useCaptureStore.getState().totalCount).toBe(9);
    expect(useCaptureStore.getState().locateItem?.id).toBe("far");
  });

  it("重复 mark/convert 不重复扣减；第二次删除失败不再减 totalCount", async () => {
    const same = item("same");
    useCaptureStore.setState({ filter: "all", items: [same], inboxCount: 5 });
    markMock.mockResolvedValueOnce({ ...same, status: "handled" });
    await useCaptureStore.getState().markHandled("same");
    expect(useCaptureStore.getState().inboxCount).toBe(4);
    await useCaptureStore.getState().markHandled("same");
    expect(useCaptureStore.getState().inboxCount).toBe(4);
    expect(markMock).toHaveBeenCalledTimes(1);

    reset();
    const same2 = item("same2");
    useCaptureStore.setState({ filter: "all", items: [same2], inboxCount: 5 });
    convertMock.mockResolvedValueOnce({ ...same2, status: "converted" });
    await useCaptureStore.getState().convertToTask("same2");
    expect(useCaptureStore.getState().inboxCount).toBe(4);
    convertMock.mockResolvedValueOnce({ ...same2, status: "converted" });
    await useCaptureStore.getState().convertToTask("same2");
    expect(useCaptureStore.getState().inboxCount).toBe(4);

    reset();
    const same3 = item("same3");
    useCaptureStore.setState({
      filter: "all",
      items: [same3],
      inboxCount: 5,
      totalCount: 9,
      totalCountLoaded: true,
    });
    deleteMock.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("已不存在"));
    await useCaptureStore.getState().remove("same3");
    expect(useCaptureStore.getState().totalCount).toBe(8);
    await expect(useCaptureStore.getState().remove("same3")).rejects.toThrow();
    expect(useCaptureStore.getState().totalCount).toBe(8);
    expect(useCaptureStore.getState().inboxCount).toBe(4);
  });
});

describe("胶囊轻量查询与批量动作", () => {
  it("loadInboxLite 走后端筛选并记录数据键；无参刷新保持最近查询", async () => {
    const query = { status: "all" as const, kind: "task" as const, search: "周报" };
    listMock.mockResolvedValueOnce([item("q1", "task")]);
    await useCaptureStore.getState().loadInboxLite(query);
    expect(listMock).toHaveBeenLastCalledWith("all", "task", "周报", CAPTURE_LITE_LIMIT, 0);
    expect(useCaptureStore.getState().liteDataKey).toBe(captureLiteQueryKey(query));
    expect(useCaptureStore.getState().lite?.map((i) => i.id)).toEqual(["q1"]);

    listMock.mockResolvedValueOnce([item("q2", "task")]);
    await useCaptureStore.getState().loadInboxLite();
    expect(listMock).toHaveBeenLastCalledWith("all", "task", "周报", CAPTURE_LITE_LIMIT, 0);
    expect(useCaptureStore.getState().lite?.map((i) => i.id)).toEqual(["q2"]);
  });

  it("新查询失败的旧查询数据不被当成当前筛选结果；releaseLite 恢复默认查询", async () => {
    listMock.mockResolvedValueOnce([item("old")]);
    await useCaptureStore.getState().loadInboxLite({ status: "inbox", kind: null, search: "" });
    const oldKey = useCaptureStore.getState().liteDataKey;

    listMock.mockRejectedValueOnce(new Error("boom"));
    await useCaptureStore.getState().loadInboxLite({ status: "all", kind: "idea", search: "" });
    const s = useCaptureStore.getState();
    expect(s.liteError).toBeTruthy();
    expect(s.liteDataKey).toBe(oldKey);
    expect(s.lite?.map((i) => i.id)).toEqual(["old"]);

    useCaptureStore.getState().releaseLite();
    expect(useCaptureStore.getState().liteQuery).toEqual({ status: "inbox", kind: null, search: "" });
    expect(useCaptureStore.getState().liteDataKey).toBe("");
  });

  it("runInboxBatch 调批量命令并按当前查询重载；命令抛错也校准后再抛出", async () => {
    useCaptureStore.setState({
      lite: [],
      liteQuery: { status: "inbox", kind: null, search: "" },
    });
    batchMarkMock.mockResolvedValueOnce({
      requested: 2,
      succeeded: 2,
      skipped: 0,
      succeeded_ids: ["a", "b"],
      failed: [],
    });
    listMock.mockResolvedValueOnce([]);
    const report = await useCaptureStore.getState().runInboxBatch("handled", ["a", "b", "a"]);
    expect(batchMarkMock).toHaveBeenCalledWith(["a", "b"]);
    expect(report.succeeded_ids).toEqual(["a", "b"]);
    expect(listMock).toHaveBeenLastCalledWith("inbox", null, null, CAPTURE_LITE_LIMIT, 0);

    reset();
    useCaptureStore.setState({ lite: [], liteQuery: { status: "inbox", kind: "link", search: "" } });
    batchConvertMock.mockRejectedValueOnce(new Error("offline"));
    listMock.mockResolvedValueOnce([]);
    await expect(useCaptureStore.getState().runInboxBatch("task", ["x"])).rejects.toThrow("offline");
    expect(batchConvertMock).toHaveBeenCalledWith(["x"]);
    expect(listMock).toHaveBeenLastCalledWith("inbox", "link", null, CAPTURE_LITE_LIMIT, 0);
  });
});
