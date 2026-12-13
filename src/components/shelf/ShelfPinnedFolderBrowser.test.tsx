// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FsEntry } from "../../lib/contracts/models";
import type { DirState } from "../../lib/filesWorkspace/dirCache";
import type { PaneSearchResult } from "../../lib/filesWorkspace/paneSearch";
import ShelfPinnedFolderBrowser, { type ShelfPinnedFolderBrowserProps } from "./ShelfPinnedFolderBrowser";
import type { ShelfDirectoryBrowserProvider } from "./shelfDependencyTypes";

const root = "D:\\isolated-fixture";
const child = root + "\\alpha";
const nested = child + "\\nested";

function entry(name: string, kind: FsEntry["kind"] = "file", size = 10): FsEntry {
  return {
    name, kind, ext: kind === "file" ? "txt" : "", size: kind === "file" ? size : null,
    modifiedMs: null, hidden: false, category: kind === "dir" ? "folder" : kind === "link" ? "link" : "text",
  };
}

function listing(path: string, items: FsEntry[] | null, patch: Partial<DirState> = {}): DirState {
  return {
    path, showHidden: false, listing: items, truncated: false, hasMore: false, limitReached: false,
    diskScanned: items?.length ?? null, loading: false, error: null, signatureModifiedMs: null,
    fetchedAt: 0, ...patch,
  };
}

function setup(states: DirState[]) {
  const snapshots = new Map(states.map((state) => [state.path, state]));
  const listeners = new Map<string, (state: DirState) => void>();
  const unsubscribe = vi.fn();
  const provider = {
    read: vi.fn((path) => snapshots.get(path) ?? listing(path, null)),
    subscribe: vi.fn((path, listener) => {
      listeners.set(path, listener);
      return () => {
        unsubscribe(path);
        if (listeners.get(path) === listener) listeners.delete(path);
      };
    }),
    load: vi.fn(),
    poll: vi.fn(),
    refresh: vi.fn(async () => true),
    loadMore: vi.fn(),
    search: vi.fn<ShelfDirectoryBrowserProvider["search"]>(async () => null),
    renderPreview: vi.fn((request, close) => request
      ? <div role="dialog" aria-label="合成预览"><button type="button" onClick={close}>关闭预览</button></div>
      : null),
    openInFilesWorkspace: vi.fn<ShelfDirectoryBrowserProvider["openInFilesWorkspace"]>(() => ({ ok: true })),
  } satisfies ShelfDirectoryBrowserProvider;
  const props = {
    rootPath: root, rootName: "固定根", provider, onBack: vi.fn(), onRelocate: vi.fn(),
    onStage: vi.fn(async (paths: string[], _groupId: string): ReturnType<ShelfPinnedFolderBrowserProps["onStage"]> => ({ added: paths.length, failed: [] })),
    groups: [{ id: "draft", name: "临时分区" }, { id: "review", name: "审阅分区" }],
    defaultGroupId: "draft",
  } satisfies ShelfPinnedFolderBrowserProps;
  function publish(state: DirState) {
    snapshots.set(state.path, state);
    listeners.get(state.path)?.(state);
  }
  const { rerender, unmount } = render(<ShelfPinnedFolderBrowser {...props} />);
  return { props, provider, listeners, unsubscribe, publish, rerender, unmount };
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const crumbs = () => within(screen.getByRole("navigation", { name: "当前文件夹路径" }));

afterEach(cleanup);

describe("固定文件夹浏览", () => {
  it("进入两级目录、预览实际路径、加入选定分区并按面包屑返回", async () => {
    const { props, provider } = setup([
      listing(root, [entry("alpha", "dir")]),
      listing(child, [entry("nested", "dir")]),
      listing(nested, [entry("review.txt"), entry("shortcut", "link")]),
    ]);
    click("进入 alpha");
    click("进入 nested");
    expect(provider.load.mock.calls).toEqual([[root], [child], [nested]]);
    expect(crumbs().getByRole("button", { name: "固定根" }).getAttribute("title")).toBe(root);
    expect(crumbs().getByRole("button", { name: "alpha" }).getAttribute("title")).toBe(child);
    expect(crumbs().getByText("nested").getAttribute("aria-current")).toBe("location");

    click("预览 review.txt");
    expect(provider.renderPreview).toHaveBeenCalledWith(
      expect.objectContaining({ path: nested + "\\review.txt", dir: nested, entries: expect.arrayContaining([entry("review.txt")]) }),
      expect.any(Function),
    );
    expect(screen.getByRole("dialog", { name: "合成预览" })).toBeTruthy();
    click("关闭预览");
    expect(screen.queryByRole("dialog", { name: "合成预览" })).toBeNull();

    expect(screen.getByRole("checkbox", { name: "选择 shortcut" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 review.txt" }));
    fireEvent.click(screen.getByRole("combobox", { name: "加入暂存架的分区" }));
    fireEvent.click(screen.getByRole("option", { name: "审阅分区" }));
    click("加入暂存架");
    expect(props.onStage).toHaveBeenCalledExactlyOnceWith([nested + "\\review.txt"], "review");
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "选择 review.txt" })).toHaveProperty("checked", false));

    fireEvent.click(crumbs().getByRole("button", { name: "alpha" }));
    expect(screen.getByRole("heading", { name: "alpha" })).toBeTruthy();
    fireEvent.click(crumbs().getByRole("button", { name: "固定根" }));
    expect(screen.getByRole("heading", { name: "固定根" })).toBeTruthy();
    click("返回暂存架");
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it("区分读取失败和目录为空，并在刷新成功后展示新列表", async () => {
    const { provider, publish } = setup([listing(root, null, { error: "ACCESS_DENIED" })]);
    expect(screen.getByRole("alert").textContent).toContain("目录读取失败：");
    expect(screen.queryByText("这个文件夹是空的。")).toBeNull();
    provider.refresh.mockImplementationOnce(async () => {
      publish(listing(root, [entry("recovered.txt")]));
      return true;
    });
    click("刷新");
    expect(provider.refresh).toHaveBeenCalledExactlyOnceWith(root);
    expect(await screen.findByRole("button", { name: "预览 recovered.txt" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toHaveProperty("disabled", false));
  });

  it("仅续约当前可见目录，切目录、切页、文档隐藏和卸载不保留旧轮询", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      const { props, provider, rerender, unmount } = setup([
        listing(root, [entry("alpha", "dir")]),
        listing(child, [entry("inside.txt")]),
      ]);
      const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
      expect(provider.poll.mock.calls).toEqual([[root]]);
      rerender(<ShelfPinnedFolderBrowser {...props} />);
      tick(4000);
      expect(provider.poll.mock.calls).toEqual([[root], [root]]);

      click("进入 alpha");
      tick(4000);
      expect(provider.poll.mock.calls).toEqual([[root], [root], [child], [child]]);
      visibility.mockReturnValue("hidden");
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      tick(12000);
      expect(provider.poll).toHaveBeenCalledTimes(4);
      visibility.mockReturnValue("visible");
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(provider.poll).toHaveBeenLastCalledWith(child);
      expect(provider.poll).toHaveBeenCalledTimes(5);
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(provider.poll).toHaveBeenCalledTimes(5);

      rerender(<ShelfPinnedFolderBrowser {...props} visible={false} />);
      tick(8000);
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(provider.poll).toHaveBeenCalledTimes(5);
      rerender(<ShelfPinnedFolderBrowser {...props} visible />);
      expect(provider.poll).toHaveBeenLastCalledWith(child);
      expect(provider.poll).toHaveBeenCalledTimes(6);
      click("返回上级文件夹");
      expect(provider.poll).toHaveBeenLastCalledWith(root);
      expect(provider.poll).toHaveBeenCalledTimes(7);
      unmount();
      tick(8000);
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(provider.poll).toHaveBeenCalledTimes(7);
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it("目录失效后不会在同路径恢复时重新打开旧预览或勾选同名文件", () => {
    const { publish } = setup([listing(root, [entry("report.txt")])]);
    const selected = () => screen.getByRole("checkbox", { name: "选择 report.txt" });
    fireEvent.click(selected());
    click("预览 report.txt");
    expect(screen.getByRole("dialog", { name: "合成预览" })).toBeTruthy();

    // An access error does not establish that the directory disappeared.
    act(() => publish(listing(root, [entry("report.txt")], { error: "ACCESS_DENIED" })));
    expect(screen.getByRole("dialog", { name: "合成预览" })).toBeTruthy();
    expect(selected()).toHaveProperty("checked", true);

    act(() => publish(listing(root, null, { error: "DIR_MISSING" })));
    expect(screen.queryByRole("dialog", { name: "合成预览" })).toBeNull();
    act(() => publish(listing(root, [entry("report.txt")])));
    expect(screen.queryByRole("dialog", { name: "合成预览" })).toBeNull();
    expect(selected()).toHaveProperty("checked", false);
    expect(screen.getByRole("button", { name: "加入暂存架" })).toHaveProperty("disabled", true);
  });

  it("部分暂存成功后只重试失败项", async () => {
    const { props } = setup([listing(root, [entry("alpha.txt"), entry("beta.txt")])]);
    const select = (name: string) => screen.getByRole("checkbox", { name: "选择 " + name });
    const failedPath = root + "\\beta.txt";
    props.onStage.mockResolvedValueOnce({ added: 1, failed: [{ path: failedPath, reason: "permission denied" }] });
    fireEvent.click(select("alpha.txt"));
    fireEvent.click(select("beta.txt"));
    click("加入暂存架");
    expect((await screen.findByRole("alert")).textContent).toContain("已暂存 1 项，1 项失败");
    expect(select("alpha.txt")).toHaveProperty("checked", false);
    expect(select("beta.txt")).toHaveProperty("checked", true);
    click("加入暂存架");
    expect(props.onStage).toHaveBeenLastCalledWith([failedPath], "draft");
    await waitFor(() => expect(select("beta.txt")).toHaveProperty("checked", false));
  });

  it("目标分区消失时保留选择且不自动存入未分组", async () => {
    const { props, rerender } = setup([listing(root, [entry("keep.txt")])]);
    const checked = () => screen.getByRole("checkbox", { name: "选择 keep.txt" });
    fireEvent.click(checked());
    rerender(<ShelfPinnedFolderBrowser {...props} groups={[{ id: "review", name: "审阅分区" }]} />);
    const submit = screen.getByRole("button", { name: "加入暂存架" });
    expect(submit).toHaveProperty("disabled", true);
    expect(checked()).toHaveProperty("checked", true);
    expect(screen.getByText("原分区已不可用，请重新选择。")).toBeTruthy();
    fireEvent.click(submit);
    expect(props.onStage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("combobox", { name: "加入暂存架的分区" }));
    fireEvent.click(screen.getByRole("option", { name: "未分组" }));
    click("加入暂存架");
    expect(props.onStage).toHaveBeenCalledExactlyOnceWith([root + "\\keep.txt"], "none");
    await waitFor(() => expect(checked()).toHaveProperty("checked", false));
  });

  it("通过次要入口打开准确的当前子目录，路径失效时不跳转", () => {
    const { provider, publish } = setup([
      listing(root, [entry("alpha", "dir")]),
      listing(child, [entry("nested", "dir")]),
      listing(nested, [entry("inside.txt")]),
    ]);
    click("进入 alpha");
    click("进入 nested");
    click("在文件工作区打开");
    expect(provider.openInFilesWorkspace).toHaveBeenCalledExactlyOnceWith(nested);
    act(() => publish(listing(nested, null, { error: "DIR_MISSING" })));
    const open = screen.getByRole("button", { name: "在文件工作区打开" });
    expect(open).toHaveProperty("disabled", true);
    fireEvent.click(open);
    expect(provider.openInFilesWorkspace).toHaveBeenCalledTimes(1);
    click("返回上级文件夹");
    expect(screen.getByRole("heading", { name: "alpha" })).toBeTruthy();
  });

  it("切入子目录后忽略已退订目录的迟到回调", () => {
    const { listeners, unsubscribe } = setup([
      listing(root, [entry("alpha", "dir")]),
      listing(child, [entry("current.txt")]),
    ]);
    const stale = listeners.get(root);
    expect(stale).toBeTypeOf("function");
    click("进入 alpha");
    expect(unsubscribe).toHaveBeenCalledWith(root);
    expect(screen.getByRole("button", { name: "预览 current.txt" })).toBeTruthy();
    act(() => stale?.(listing(root, [entry("stale.txt")])));
    expect(screen.queryByRole("button", { name: "预览 stale.txt" })).toBeNull();
    expect(screen.getByRole("button", { name: "预览 current.txt" })).toBeTruthy();
    expect(crumbs().getByText("alpha").getAttribute("aria-current")).toBe("location");
  });

  it("同目录列表更新时废弃旧完整搜索并重新搜索", async () => {
    const oldFile = entry("before.txt");
    const newFile = entry("after.txt");
    const { provider, publish } = setup([listing(root, [oldFile])]);
    const full = (entries: FsEntry[]): PaneSearchResult => ({
      entries, scanned: entries.length, hitCount: entries.length, truncated: false,
      failedDirs: 0, cancelled: false, complete: true,
    });
    provider.search.mockResolvedValueOnce(full([oldFile])).mockResolvedValueOnce(full([newFile]));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索当前文件夹" }), { target: { value: "txt" } });
    await waitFor(() => expect(screen.queryByText("正在搜索当前目录，暂显示已加载的匹配项。")).toBeNull());
    expect(screen.getByRole("button", { name: "预览 before.txt" })).toBeTruthy();

    act(() => publish(listing(root, [newFile])));
    expect(screen.queryByRole("button", { name: "预览 before.txt" })).toBeNull();
    expect(screen.getByRole("button", { name: "预览 after.txt" })).toBeTruthy();
    expect(screen.getByText("正在搜索当前目录，暂显示已加载的匹配项。")).toBeTruthy();
    await waitFor(() => expect(provider.search).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("正在搜索当前目录，暂显示已加载的匹配项。")).toBeNull());
  });

  it("目录更新后不接受旧快照尚未返回的搜索", async () => {
    const oldFile = entry("old.txt");
    const newFile = entry("new.txt");
    const { provider, publish } = setup([listing(root, [oldFile])]);
    const full = (item: FsEntry): PaneSearchResult => ({
      entries: [item], scanned: 1, hitCount: 1, truncated: false,
      failedDirs: 0, cancelled: false, complete: true,
    });
    let finishOld!: (result: PaneSearchResult) => void;
    provider.search.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }))
      .mockResolvedValueOnce(full(newFile));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索当前文件夹" }), { target: { value: "txt" } });
    await waitFor(() => expect(provider.search).toHaveBeenCalledTimes(1));
    act(() => publish(listing(root, [newFile])));
    await act(async () => { finishOld(full(oldFile)); });
    expect(screen.queryByRole("button", { name: "预览 old.txt" })).toBeNull();
    expect(screen.getByRole("button", { name: "预览 new.txt" })).toBeTruthy();
    await waitFor(() => expect(provider.search).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("正在搜索当前目录，暂显示已加载的匹配项。")).toBeNull());
  });

  it("搜索以当前目录和隐藏设置发出请求，保留排序方向", async () => {
    const first = entry("Alpha.txt", "file", 10);
    const last = entry("Zulu.txt", "file", 30);
    const { provider } = setup([listing(root, [first, last], { showHidden: true })]);
    const result: PaneSearchResult = {
      entries: [first, last], scanned: 2, hitCount: 2, truncated: false, failedDirs: 0, cancelled: false, complete: true,
    };
    provider.search.mockResolvedValueOnce(result);
    click("当前为升序，切换为降序");
    fireEvent.change(screen.getByRole("textbox", { name: "搜索当前文件夹" }), { target: { value: " txt " } });
    await waitFor(() => expect(provider.search).toHaveBeenCalledExactlyOnceWith(
      { path: root, query: "txt", filter: "all", showHidden: true }, expect.any(Object),
    ));
    await waitFor(() => expect(screen.queryByText("正在搜索当前目录，暂显示已加载的匹配项。")).toBeNull());
    const rows = within(screen.getByRole("list", { name: "搜索结果" })).getAllByRole("button");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["预览 Zulu.txt", "预览 Alpha.txt"]);
  });
});
