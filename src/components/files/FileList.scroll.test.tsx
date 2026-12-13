/**
 * @vitest-environment jsdom
 *
 * A06 文件工作区：滚动锚点恢复与缓存有界的定向回归（第六轮 + 2026-11-29 专项）。
 * - 以「首个可见文件 + 视口内偏移」为锚点，中间条目重排/替换也能回到原文件；
 * - 锚点定位用「名称→索引」映射，非名称排序（数组不按名称有序）不再失配；
 * - 锚点文件被删除时落到名称最近邻，条目减少时钳制到有效滚动范围；
 * - 同一路径两个标签位置独立；列表↔网格、网格三档密度切换按同一文件连续恢复；
 * - restoredRef 按会话键/viewMode/gridSize/目录代际/列数重置，不只首挂载恢复一次；
 * - LRU 有界且活跃标签受保护；关闭标签经 prune 释放缓存；网格模式按行/列恢复。
 */

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  __resetScrollCache();
});

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string) => key,
  }),
}));

import FileList, {
  BOTTOM_PAD,
  TOP_PAD,
  __resetScrollCache,
  __scrollCacheForTest,
  pruneScrollSessions,
  type FileListProps,
} from "./FileList";
import type { FsEntry } from "../../lib/bridge";

const LIST_ROW_H = 26;
const HEAD_H = 26;
/** 默认网格档 medium：卡片高 140 + 行间 10；滚动锚点按该行高校验。 */
const GRID_ROW_H = 140 + 10;
/** 行空间之前的固定偏移（表头 + 顶部留白）；保存/恢复/断言统一走这一换算。 */
const CONTENT_TOP = HEAD_H + TOP_PAD;

const entry = (name: string, index: number): FsEntry => ({
  name,
  kind: "file",
  ext: "txt",
  size: 100 + index,
  modifiedMs: 1,
  hidden: false,
  category: "text",
});

const many = Array.from({ length: 60 }, (_, i) => entry(`file-${String(i).padStart(3, "0")}.txt`, i));
const few = many.slice(0, 4);

const baseProps: Omit<FileListProps, "entries" | "dirPath" | "viewMode"> = {
  selectedPaths: new Set(),
  activePath: null,
  dropTargetPath: null,
  thumbnails: false,
  onEntryPointerDown: vi.fn(),
  onEntryActivate: vi.fn(),
  onEntryContextMenu: vi.fn(),
  onBodyPointerDown: vi.fn(),
  onBodyContextMenu: vi.fn(),
};

function bodyOf(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>(".fw-body")!;
}

function scrollOf(container: HTMLElement | null): number {
  return container?.querySelector<HTMLElement>(".fw-body")?.scrollTop ?? -1;
}

function mount(props: Partial<FileListProps> & { entries: FsEntry[]; dirPath: string; viewMode: "list" | "grid" }) {
  return render(<FileList {...baseProps} {...props} />);
}

/** 按列表几何换算「当前首个可见条目」的名称，验证恢复到了正确文件。 */
function firstVisibleListName(container: HTMLElement, entries: FsEntry[]): string {
  const scrollTop = scrollOf(container);
  const index = Math.max(0, Math.floor(Math.max(0, scrollTop - CONTENT_TOP) / LIST_ROW_H));
  return entries[Math.min(index, entries.length - 1)]?.name ?? "";
}

function scrollAndRemember(
  view: ReturnType<typeof mount>,
  top: number,
): void {
  const body = bodyOf(view.container);
  body.scrollTop = top;
  body.dispatchEvent(new Event("scroll"));
}

describe("滚动锚点恢复", () => {
  it("中间条目重排（数量/首末不变）后仍恢复到原锚点文件", () => {
    const dir = "D:\\anchor-reorder";
    const first = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:reorder" });
    // 350 = 表头 26 + 顶部留白 12 + 12×26：首可见行顶对齐视口顶（file-012）。
    scrollAndRemember(first, 350);
    expect(firstVisibleListName(first.container, many)).toBe("file-012.txt");
    cleanup();

    // 删除 file-005（锚点之前），插入 file-020a（锚点之后）：数量/首末不变，
    // 但 file-012 的索引从 12 变为 11。旧「首末签名」会错误恢复到 file-013。
    const reordered = [...many.filter((item) => item.name !== "file-005.txt")];
    reordered.splice(
      reordered.findIndex((item) => item.name === "file-021.txt"),
      0,
      entry("file-020a.txt", 20),
    );
    const second = mount({ entries: reordered, dirPath: dir, viewMode: "list", sessionKey: "tab:reorder" });
    expect(scrollOf(second.container)).toBe(HEAD_H + 11 * LIST_ROW_H + TOP_PAD);
    expect(firstVisibleListName(second.container, reordered)).toBe("file-012.txt");
  });

  it("锚点文件被删除时落到名称最近邻，而不是旧像素位置上的无关文件", () => {
    const dir = "D:\\anchor-deleted";
    const first = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:deleted" });
    scrollAndRemember(first, 350);
    cleanup();

    const withoutAnchor = many.filter((item) => item.name !== "file-012.txt");
    const second = mount({ entries: withoutAnchor, dirPath: dir, viewMode: "list", sessionKey: "tab:deleted" });
    expect(scrollOf(second.container)).toBe(HEAD_H + 12 * LIST_ROW_H + TOP_PAD);
    expect(firstVisibleListName(second.container, withoutAnchor)).toBe("file-013.txt");
  });

  it("条目减少时把锚点钳制到有效滚动范围之内", () => {
    const dir = "D:\\shrink";
    const first = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:shrink" });
    scrollAndRemember(first, 350);
    cleanup();

    const second = mount({ entries: few, dirPath: dir, viewMode: "list", sessionKey: "tab:shrink" });
    const restored = scrollOf(second.container);
    // jsdom clientHeight 为 0：有效上限 = 表头 + 顶部留白 + 条目数 × 行高。
    expect(restored).toBe(HEAD_H + 3 * LIST_ROW_H + TOP_PAD);
    expect(restored).toBeLessThanOrEqual(CONTENT_TOP + few.length * LIST_ROW_H);
    expect(firstVisibleListName(second.container, few)).toBe("file-003.txt");
  });

  it("滚回顶部保存 0 偏移，重挂载后锚点文件回到内容顶部（表头之下、留白之下）", () => {
    const dir = "D:\\back-to-top";
    const first = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:top" });
    scrollAndRemember(first, 350);
    scrollAndRemember(first, 0);
    cleanup();

    const second = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:top" });
    // 恢复 = row*rowH + offset + headOffset + TOP_PAD：锚点行顶对齐内容顶 →
    // scrollTop 恰为表头 + 顶部留白高度。
    expect(scrollOf(second.container)).toBe(HEAD_H + TOP_PAD);
    expect(firstVisibleListName(second.container, many)).toBe("file-000.txt");
  });

  it("同一路径两个标签的锚点位置独立，互不覆盖", () => {
    const dir = "D:\\same-dir";
    const first = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:t1" });
    scrollAndRemember(first, 338);
    cleanup();

    const second = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:t2" });
    scrollAndRemember(second, 676);
    cleanup();

    const restore1 = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:t1" });
    expect(scrollOf(restore1.container)).toBe(338);
    cleanup();

    const restore2 = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:t2" });
    expect(scrollOf(restore2.container)).toBe(676);
  });

  it("列表 ↔ 网格切换按锚点文件连续恢复；切回列表仍回到原列表锚点", () => {
    const dir = "D:\\mode-switch";
    const first = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:mode" });
    scrollAndRemember(first, 350); // 锚点 file-012，偏移 0（不含表头/顶部留白）
    expect(firstVisibleListName(first.container, many)).toBe("file-012.txt");
    cleanup();

    // 恢复不再比对 viewMode：file-012 → 索引 12 → jsdom 2 列第 6 行；
    // 网格无表头，恢复 = row*rowH + offset + TOP_PAD。
    const grid = mount({ entries: many, dirPath: dir, viewMode: "grid", sessionKey: "tab:mode" });
    expect(scrollOf(grid.container)).toBe(6 * GRID_ROW_H + TOP_PAD);
    cleanup();

    const listAgain = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:mode" });
    expect(scrollOf(listAgain.container)).toBe(HEAD_H + 12 * LIST_ROW_H + TOP_PAD);
    expect(firstVisibleListName(listAgain.container, many)).toBe("file-012.txt");
  });

  it("网格密度三档切换后同一文件保持在相近视口位置", () => {
    const dir = "D:\\density-switch";
    const first = mount({
      entries: many,
      dirPath: dir,
      viewMode: "grid",
      gridSize: "medium",
      sessionKey: "tab:density",
    });
    // 312 = 顶部留白 12 + 2×150（网格无表头）：锚点 file-004（2 列索引 4），偏移 0。
    scrollAndRemember(first, TOP_PAD + 2 * GRID_ROW_H);
    cleanup();

    // large 档行高 196+12=208；file-004 仍落在 2 列第 2 行，同一文件不跳。
    const large = mount({
      entries: many,
      dirPath: dir,
      viewMode: "grid",
      gridSize: "large",
      sessionKey: "tab:density",
    });
    expect(scrollOf(large.container)).toBe(2 * (196 + 12) + TOP_PAD);
  });

  it("非名称排序（数组不按名称有序）下锚点映射仍精确定位", () => {
    const dir = "D:\\date-order";
    const byDateDesc = [...many].reverse(); // 模拟修改日期降序：名称完全逆序
    const first = mount({ entries: byDateDesc, dirPath: dir, viewMode: "list", sessionKey: "tab:date" });
    scrollAndRemember(first, 350);
    const anchorName = firstVisibleListName(first.container, byDateDesc);
    expect(anchorName).toBe("file-047.txt");
    cleanup();

    // 名称→索引映射不依赖名称有序；旧二分查找在逆序数组下会定位到错误条目。
    const second = mount({ entries: byDateDesc, dirPath: dir, viewMode: "list", sessionKey: "tab:date" });
    expect(scrollOf(second.container)).toBe(HEAD_H + 12 * LIST_ROW_H + TOP_PAD);
    expect(firstVisibleListName(second.container, byDateDesc)).toBe(anchorName);
  });

  it("目录内容代际变化后重新按锚点回写滚动，不只首挂载恢复一次", () => {
    const dir = "D:\\regen";
    const view = mount({ entries: many, dirPath: dir, viewMode: "list", sessionKey: "tab:regen" });
    scrollAndRemember(view, 350); // 锚点 file-012，偏移 0
    // 锚点之前删除一个条目：file-012 索引 12 → 11；同挂载重渲染应重新锚定。
    const fewer = many.filter((item) => item.name !== "file-005.txt");
    view.rerender(
      <FileList {...baseProps} entries={fewer} dirPath={dir} viewMode="list" sessionKey="tab:regen" />,
    );
    expect(scrollOf(view.container)).toBe(HEAD_H + 11 * LIST_ROW_H + TOP_PAD);
    expect(firstVisibleListName(view.container, fewer)).toBe("file-012.txt");
  });

  it("网格模式按行/列锚定，条目重排后恢复到原单元格所在行", () => {
    const dir = "D:\\grid-anchor";
    const first = mount({ entries: many, dirPath: dir, viewMode: "grid", sessionKey: "tab:grid" });
    // 312 = 顶部留白 12 + 2×150（网格无表头）：锚点 file-004（2 列索引 4）。
    scrollAndRemember(first, TOP_PAD + 2 * GRID_ROW_H);
    cleanup();

    // 删除 file-002（锚点前），插入 file-020a（锚点后）：file-004 的索引 4 → 3，
    // 网格 2 列（jsdom 宽度为 0 时最小 2 列），恢复行从 2 → 1。
    const reordered = many.filter((item) => item.name !== "file-002.txt");
    reordered.splice(
      reordered.findIndex((item) => item.name === "file-021.txt"),
      0,
      entry("file-020a.txt", 20),
    );
    const second = mount({ entries: reordered, dirPath: dir, viewMode: "grid", sessionKey: "tab:grid" });
    expect(scrollOf(second.container)).toBe(1 * GRID_ROW_H + TOP_PAD);
  });

  it("无会话缓存时用持久化锚点恢复（模拟重启后首次挂载）", () => {
    const dir = "D:\\restart";
    const view = mount({
      entries: many,
      dirPath: dir,
      viewMode: "list",
      sessionKey: "tab:restart",
      initialScroll: { anchorName: "file-012.txt", anchorOffset: 0, viewMode: "list" },
    });
    expect(scrollOf(view.container)).toBe(HEAD_H + 12 * LIST_ROW_H + TOP_PAD);
    expect(firstVisibleListName(view.container, many)).toBe("file-012.txt");
  });

  it("持久化锚点恢复不比对 viewMode（该字段只写不比对，版本 1 兼容）", () => {
    const dir = "D:\\persist-mode";
    const view = mount({
      entries: many,
      dirPath: dir,
      viewMode: "list",
      sessionKey: "tab:persist-mode",
      initialScroll: { anchorName: "file-012.txt", anchorOffset: 0, viewMode: "grid" },
    });
    expect(scrollOf(view.container)).toBe(HEAD_H + 12 * LIST_ROW_H + TOP_PAD);
    expect(firstVisibleListName(view.container, many)).toBe("file-012.txt");
  });

  it("滚动后节流回调持久化锚点；卸载前冲刷最后位置", async () => {
    const dir = "D:\\persist-callback";
    const onScrollAnchorChange = vi.fn();
    const view = mount({
      entries: many,
      dirPath: dir,
      viewMode: "list",
      sessionKey: "tab:persist",
      onScrollAnchorChange,
    });
    scrollAndRemember(view, 350);
    await waitFor(() => expect(onScrollAnchorChange).toHaveBeenCalled());
    const last = onScrollAnchorChange.mock.calls.at(-1)?.[0];
    // 偏移口径不含表头/顶部留白：visibleTop(312) - row(12)*26 = 0。
    expect(last).toEqual({ anchorName: "file-012.txt", anchorOffset: 0, viewMode: "list" });
  });

  it("虚拟化内容高度包含顶部起始与末尾结束留白（TOP_PAD+rows*rowH+BOTTOM_PAD）", () => {
    const { container } = mount({ entries: many, dirPath: "D:\\content-pad", viewMode: "list" });
    const inner = container.querySelector<HTMLElement>('[role="listbox"] > div')!;
    expect(inner.style.height).toBe(`${TOP_PAD + many.length * LIST_ROW_H + BOTTOM_PAD}px`);
    // scrollTop=0 时窗口首行 start=0：首行视觉起点下移 TOP_PAD，不贴表头。
    const offset = inner.firstElementChild as HTMLElement;
    expect(offset.style.top).toBe(`${TOP_PAD}px`);
  });
});

describe("外部拖入成功定位", () => {
  it("新建回执把已可见的行移到视口中线，不移动选择", async () => {
    const dirPath = "D:\\new-centered";
    const picked = dirPath + "\\file-004.txt";
    const created = dirPath + "\\file-010.txt";
    const props = { ...baseProps, entries: many, dirPath, viewMode: "list" as const, selectedPaths: new Set([picked]) };
    const view = render(<FileList {...props} />);
    const body = bodyOf(view.container);
    Object.defineProperty(body, "clientHeight", { configurable: true, value: 356 });
    scrollAndRemember(view, 68);
    const rowTop = HEAD_H + TOP_PAD + 10 * LIST_ROW_H;
    expect(rowTop).toBeGreaterThanOrEqual(body.scrollTop + HEAD_H);
    expect(rowTop + LIST_ROW_H).toBeLessThanOrEqual(body.scrollTop + body.clientHeight);

    const savedDropPaths = [created];
    view.rerender(<FileList {...props} savedDropPaths={savedDropPaths} centerSavedPath />);
    expect(scrollOf(view.container)).toBe(TOP_PAD + 10 * LIST_ROW_H - (356 - HEAD_H - LIST_ROW_H) / 2);
    fireEvent.scroll(body);
    const row = (path: string) => Array.from(view.container.querySelectorAll<HTMLElement>("[data-fw-path]"))
      .find((node) => node.dataset.fwPath === path);
    await waitFor(() => expect(row(created)?.dataset.fwDropSaved).toBe("true"));
    expect(row(created)?.getAttribute("aria-selected")).toBe("false");
    expect(row(picked)?.getAttribute("aria-selected")).toBe("true");
  });

  it("滚动到虚拟列表中尚未渲染的文件，只短亮成功条目，不改变选区", async () => {
    const dirPath = "D:\\drop-feedback";
    const originalSelection = dirPath + "\\file-002.txt";
    const targetPath = dirPath + "\\file-048.txt";
    const savedDropPaths = [targetPath];
    const props = {
      ...baseProps,
      entries: many,
      dirPath,
      viewMode: "list" as const,
      selectedPaths: new Set([originalSelection]),
    };
    const view = render(<FileList {...props} />);
    const row = (path: string) => Array.from(
      view.container.querySelectorAll<HTMLElement>("[data-fw-path]"),
    ).find((node) => node.dataset.fwPath === path);

    expect(row(originalSelection)?.getAttribute("aria-selected")).toBe("true");
    expect(row(targetPath)).toBeUndefined();

    view.rerender(<FileList {...props} savedDropPaths={savedDropPaths} />);
    expect(scrollOf(view.container)).toBeGreaterThan(0);
    // jsdom does not generate a scroll event for programmatic scrollTop changes.
    fireEvent.scroll(bodyOf(view.container));
    await waitFor(() => expect(row(targetPath)?.dataset.fwDropSaved).toBe("true"));
    expect(row(targetPath)?.getAttribute("aria-selected")).toBe("false");
    expect(view.container.querySelectorAll("[data-fw-drop-saved]")).toHaveLength(1);

    view.rerender(<FileList {...props} />);
    expect(row(targetPath)?.dataset.fwDropSaved).toBeUndefined();
    fireEvent.scroll(bodyOf(view.container), { target: { scrollTop: 0 } });
    await waitFor(() => expect(row(originalSelection)?.getAttribute("aria-selected")).toBe("true"));
  });
});


describe("缓存容量与释放", () => {
  it("LRU 有界：超容量淘汰非活跃会话，活跃标签位置受保护", () => {
    const { remember, cache, active, max } = __scrollCacheForTest;
    for (let i = 0; i < max; i += 1) {
      remember(`tab:inactive-${i}`, { anchorName: `f${i}.txt`, anchorOffset: 10 + i, viewMode: "list" });
    }
    active.add("tab:active-1");
    active.add("tab:active-2");
    remember("tab:active-1", { anchorName: "a1.txt", anchorOffset: 300, viewMode: "list" });
    remember("tab:active-2", { anchorName: "a2.txt", anchorOffset: 301, viewMode: "list" });

    expect(cache.size).toBeLessThanOrEqual(max);
    expect(cache.has("tab:active-1")).toBe(true);
    expect(cache.has("tab:active-2")).toBe(true);
  });

  it("pruneScrollSessions 释放已关闭标签的缓存，保留存活标签与路径兜底", () => {
    const { remember, cache } = __scrollCacheForTest;
    remember("tab:alive", { anchorName: "a.txt", anchorOffset: 120, viewMode: "list" });
    remember("tab:closed", { anchorName: "b.txt", anchorOffset: 90, viewMode: "list" });
    remember("path:D:\\fallback", { anchorName: "c.txt", anchorOffset: 40, viewMode: "list" });

    pruneScrollSessions(new Set(["alive"]));

    expect(cache.has("tab:alive")).toBe(true);
    expect(cache.has("tab:closed")).toBe(false);
    expect(cache.has("path:D:\\fallback")).toBe(true);
  });
});
