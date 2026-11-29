//! 收集箱分页与计数口径（不使用真实 Tauri）。
//!
//! 钉住三件事：首屏 50 条、`hasMore` 只在取满一页时为真、续拉按 id 去重且不覆盖已有；
//! 计数只取后端快照（`inbox_count` / `total_count`），不从已加载条数推算。

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptureItem } from "../lib/contracts/models";
import { CAPTURE_PAGE_SIZE, useCaptureStore } from "./useCaptureStore";

vi.mock("../lib/bridge", () => ({
  quickCaptureList: vi.fn(),
  quickCaptureState: vi.fn(),
  quickCaptureMarkHandled: vi.fn(),
  quickCaptureConvertToTask: vi.fn(),
  quickCaptureDelete: vi.fn(),
}));

import {
  quickCaptureDelete,
  quickCaptureList,
  quickCaptureState,
} from "../lib/bridge";

const listMock = vi.mocked(quickCaptureList);
const stateMock = vi.mocked(quickCaptureState);
const deleteMock = vi.mocked(quickCaptureDelete);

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
  it("首屏取一页：取满 50 条才有更多，计数来自后端快照", async () => {
    const page = Array.from({ length: CAPTURE_PAGE_SIZE }, (_, i) => item(`a${i}`));
    listMock.mockResolvedValueOnce(page);
    await useCaptureStore.getState().load();
    const s = useCaptureStore.getState();
    expect(s.items).toHaveLength(CAPTURE_PAGE_SIZE);
    expect(s.hasMore).toBe(true);
    expect(s.inboxCount).toBe(120);
    expect(s.totalCount).toBe(300);
    expect(s.totalCountLoaded).toBe(true);
    expect(listMock).toHaveBeenCalledWith("inbox", CAPTURE_PAGE_SIZE, 0);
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
    const first = Array.from({ length: CAPTURE_PAGE_SIZE }, (_, i) => item(`p${i}`));
    listMock.mockResolvedValueOnce(first);
    await useCaptureStore.getState().load();

    // 第二页里混入一条与第一页重复的记录（模拟期间有新记录插入导致位移）。
    const second = [item("p0"), item("n1"), item("n2")];
    listMock.mockResolvedValueOnce(second);
    await useCaptureStore.getState().loadMore();

    const s = useCaptureStore.getState();
    expect(listMock).toHaveBeenLastCalledWith("inbox", CAPTURE_PAGE_SIZE, CAPTURE_PAGE_SIZE);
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
    const first = Array.from({ length: CAPTURE_PAGE_SIZE }, (_, i) => item(`f${i}`));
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
    const first = Array.from({ length: CAPTURE_PAGE_SIZE }, (_, i) => item(`r${i}`));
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
    const first = Array.from({ length: CAPTURE_PAGE_SIZE }, (_, i) => item(`d${i}`));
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
    const first = Array.from({ length: CAPTURE_PAGE_SIZE }, (_, i) => item(`e${i}`));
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
    const first = Array.from({ length: CAPTURE_PAGE_SIZE }, (_, i) => item(`c${i}`));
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
