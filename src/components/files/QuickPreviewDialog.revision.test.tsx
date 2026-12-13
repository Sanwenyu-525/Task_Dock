/**
 * @vitest-environment jsdom
 *
 * R14.2 P2：快速预览文件版本一致性。
 *
 * 弹窗打开期间内容保持稳定；目录事件检测到同路径新版本时只提示，
 * 用户显式刷新后才换 revision、释放旧媒体 token 并重建播放器。
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsEntry, FsStat } from "../../lib/bridge";

const bridgeMocks = vi.hoisted(() => ({
  fsOpen: vi.fn(async () => undefined),
  fsStat: vi.fn(),
  fsReadText: vi.fn(),
  fsReadBinary: vi.fn(),
  fsPreviewImage: vi.fn(),
  fsPreviewMediaUrl: vi.fn(),
  fsReleasePreviewUrl: vi.fn(),
}));

const dirMock = vi.hoisted(() => {
  const listeners = new Set<(state: unknown) => void>();
  return {
    listeners,
    subscribeDir: vi.fn((_path: string, _hidden: boolean, listener: (state: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    getDirState: vi.fn(() => ({
      path: "",
      showHidden: false,
      listing: null,
      truncated: false,
      hasMore: false,
      diskScanned: null,
      loading: false,
      error: null,
      signatureModifiedMs: null,
      fetchedAt: 0,
    })),
  };
});

vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("../../lib/filesWorkspace/dirCache", () => dirMock);
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
  }),
}));

import { useUiStore } from "../../store/useUiStore";
import QuickPreviewDialog, { type PreviewRequest } from "./QuickPreviewDialog";

const mediaMock = bridgeMocks.fsPreviewMediaUrl;
const releaseMock = bridgeMocks.fsReleasePreviewUrl;
const statMock = bridgeMocks.fsStat;

function videoEntry(size = 10, modifiedMs = 1_700_000_000_000): FsEntry {
  return { name: "v.mp4", kind: "file", ext: "mp4", size, modifiedMs, hidden: false, category: "video" };
}

let requestSeq = 0;
function requestFor(entry: FsEntry): PreviewRequest {
  requestSeq += 1;
  return { requestId: `req-${requestSeq}`, paneId: "p1", dir: "D:\\a", path: "D:\\a\\v.mp4", entries: [entry] };
}

function emit(listing: FsEntry[], dir = "D:\\a"): void {
  const state = {
    path: dir,
    showHidden: false,
    listing,
    truncated: false,
    hasMore: false,
    diskScanned: null,
    loading: false,
    error: null,
    signatureModifiedMs: null,
    fetchedAt: Date.now(),
  };
  for (const listener of dirMock.listeners) listener(state);
}

const stat = (size: number, modifiedMs: number): FsStat => ({
  path: "D:\\a\\v.mp4",
  exists: true,
  kind: "file",
  size,
  createdMs: 1_600_000_000_000,
  modifiedMs,
  accessedMs: modifiedMs,
  attributes: [],
  readonly: false,
  hidden: false,
  childCount: null,
  childTruncated: false,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const stagePath = () => document.querySelector(".fw-preview-stage")?.getAttribute("data-preview-path") ?? null;

beforeEach(() => {
  dirMock.listeners.clear();
  mediaMock.mockReset().mockResolvedValueOnce("media://v1").mockResolvedValueOnce("media://v2");
  releaseMock.mockReset().mockResolvedValue(undefined);
  statMock.mockReset().mockResolvedValue([stat(20, 1_700_000_002_000)]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("弹窗打开期间的文件版本变化", () => {
  it.each([
    ["旧后端未返回分类", undefined, "fw.preview.refreshUnconfirmed"],
    ["文件确实不存在", "notFound", "fw.preview.refreshMissing"],
    ["权限不足", "permissionDenied", "fw.preview.refreshUnconfirmed"],
  ] as const)("刷新收到%s时提示准确并保留当前预览", async (_label, metadataError, expectedToast) => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    const toast = vi.spyOn(useUiStore.getState(), "showToast");
    const unavailable: FsStat = {
      ...stat(0, 0),
      exists: false,
      kind: "missing",
      size: null,
      createdMs: null,
      modifiedMs: null,
      accessedMs: null,
      ...(metadataError === undefined ? {} : { metadataError }),
    };
    statMock.mockResolvedValueOnce([unavailable]);
    const request = requestFor(videoEntry());
    render(<QuickPreviewDialog request={request} onClose={() => undefined} />);
    await waitFor(() => expect(document.querySelector(".fw-preview-video")).toBeTruthy());

    act(() => emit([videoEntry(20, 1_700_000_002_000)]));
    await screen.findByText("fw.preview.staleHint");
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.refresh" }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expectedToast, { kind: "error" }));
    const otherToast = expectedToast === "fw.preview.refreshMissing"
      ? "fw.preview.refreshUnconfirmed"
      : "fw.preview.refreshMissing";
    expect(toast).not.toHaveBeenCalledWith(otherToast, { kind: "error" });
    expect(statMock).toHaveBeenCalledWith([request.path]);
    expect(stagePath()).toBe(request.path);
    expect(mediaMock).toHaveBeenCalledTimes(1);
    expect(releaseMock).not.toHaveBeenCalled();
  });

  it("检测到新版本只提示，不自动换内容；显式刷新后释放旧 token 并重建一个播放器", async () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    render(<QuickPreviewDialog request={requestFor(videoEntry())} onClose={() => undefined} />);

    await waitFor(() => expect(document.querySelector(".fw-preview-video")).toBeTruthy());
    expect(mediaMock).toHaveBeenCalledTimes(1);
    expect(stagePath()).toBe("D:\\a\\v.mp4");

    // 目录事件带来新版本：只显示提示，不重建内容。
    act(() => emit([videoEntry(20, 1_700_000_002_000)]));
    await screen.findByText("fw.preview.staleHint");
    expect(mediaMock).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("video")).toHaveLength(1);
    expect(releaseMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("fw.preview.refresh"));

    await waitFor(() => expect(mediaMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://v1"));
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("video")).toHaveLength(1);
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("fw.preview.staleHint")).toBeNull());
  });

  it("切换目录后同名文件：上一个目录的 listing 不参与新目录的过期判断", async () => {
    const { rerender } = render(
      <QuickPreviewDialog request={requestFor(videoEntry())} onClose={() => undefined} />,
    );
    await waitFor(() => expect(document.querySelector(".fw-preview-video")).toBeTruthy());

    // A 目录里同名文件被改写：提示成立。
    act(() => emit([videoEntry(20, 1_700_000_002_000)], "D:\\a"));
    await screen.findByText("fw.preview.staleHint");

    // 切到 B 目录的同名 v.mp4（请求身份、目录都变）：上一目录的观察不得沿用。
    rerender(
      <QuickPreviewDialog
        request={{
          requestId: "req-b",
          paneId: "p1",
          dir: "D:\\b",
          path: "D:\\b\\v.mp4",
          entries: [videoEntry()],
        }}
        onClose={() => undefined}
      />,
    );
    await waitFor(() => expect(document.querySelector(".fw-preview-video")).toBeTruthy());
    expect(stagePath()).toBe("D:\\b\\v.mp4");
    expect(screen.queryByText("fw.preview.staleHint")).toBeNull();

    // B 目录自己报告新版本时才提示。
    act(() => emit([videoEntry(20, 1_700_000_002_000)], "D:\\b"));
    await screen.findByText("fw.preview.staleHint");
  });

  it.each(["success", "failure"] as const)(
    "同一路径重开后，旧刷新 %s 不覆盖内容或解除新刷新忙态",
    async (oldOutcome) => {
      vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
      vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
      const toast = vi.spyOn(useUiStore.getState(), "showToast");
      const old = deferred<FsStat[]>();
      const fresh = deferred<FsStat[]>();
      statMock.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
      mediaMock.mockResolvedValueOnce("media://v3");
      const onClose = () => undefined;
      const { rerender } = render(<QuickPreviewDialog request={requestFor(videoEntry())} onClose={onClose} />);
      await waitFor(() => expect(document.querySelector("video")?.getAttribute("src")).toBe("media://v1"));

      act(() => emit([videoEntry(20, 1_700_000_002_000)]));
      fireEvent.click(await screen.findByRole("button", { name: "fw.preview.refresh" }));
      await waitFor(() => expect(statMock).toHaveBeenCalledTimes(1));

      rerender(<QuickPreviewDialog request={null} onClose={onClose} />);
      rerender(<QuickPreviewDialog request={requestFor(videoEntry(30, 1_700_000_003_000))} onClose={onClose} />);
      await waitFor(() => expect(document.querySelector("video")?.getAttribute("src")).toBe("media://v2"));
      act(() => emit([videoEntry(40, 1_700_000_004_000)]));
      const refresh = await screen.findByRole("button", { name: "fw.preview.refresh" });
      expect((refresh as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(refresh);
      expect(statMock).toHaveBeenCalledTimes(2);

      await act(async () => {
        if (oldOutcome === "success") old.resolve([stat(20, 1_700_000_002_000)]);
        else old.reject(new Error("late access denied"));
      });
      expect(document.querySelector("video")?.getAttribute("src")).toBe("media://v2");
      expect(mediaMock).toHaveBeenCalledTimes(2);
      expect((screen.getByRole("button", { name: "fw.preview.refreshing" }) as HTMLButtonElement).disabled).toBe(true);
      expect(toast).not.toHaveBeenCalled();

      await act(async () => fresh.resolve([stat(40, 1_700_000_004_000)]));
      await waitFor(() => expect(document.querySelector("video")?.getAttribute("src")).toBe("media://v3"));
      expect(screen.queryByText("fw.preview.staleHint")).toBeNull();
      expect(mediaMock).toHaveBeenCalledTimes(3);
    },
  );

  it("同一次预览切换文件后，新文件可刷新且旧错误不串入", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    const toast = vi.spyOn(useUiStore.getState(), "showToast");
    const old = deferred<FsStat[]>();
    const next = deferred<FsStat[]>();
    const second = { ...videoEntry(), name: "next.mp4" };
    const updated = { ...videoEntry(20, 1_700_000_002_000), name: second.name };
    const request = requestFor(videoEntry());
    statMock.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    mediaMock.mockResolvedValueOnce("media://v3");
    render(<QuickPreviewDialog request={{ ...request, entries: [...request.entries, second] }} onClose={() => undefined} />);
    act(() => emit([videoEntry(20, 1_700_000_002_000), updated]));
    fireEvent.click(await screen.findByRole("button", { name: "fw.preview.refresh" }));
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.next：next.mp4" }));
    const refresh = await screen.findByRole("button", { name: "fw.preview.refresh" });
    expect((refresh as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(refresh);
    expect(statMock).toHaveBeenLastCalledWith(["D:\\a\\next.mp4"]);

    await act(async () => old.reject(new Error("old file denied")));
    expect(toast).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "fw.preview.refreshing" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => next.resolve([{ ...stat(20, 1_700_000_002_000), path: "D:\\a\\next.mp4" }]));
    expect(screen.queryByText("fw.preview.staleHint")).toBeNull();
  });

  it("在同一次预览中切走再切回，旧刷新成功也不能换掉当前版本", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    const old = deferred<FsStat[]>();
    const next = deferred<FsStat[]>();
    const request = requestFor(videoEntry());
    statMock.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    mediaMock.mockResolvedValueOnce("media://returned").mockResolvedValueOnce("media://refreshed");
    render(<QuickPreviewDialog request={{ ...request, entries: [...request.entries, { ...videoEntry(), name: "next.mp4" }] }} onClose={() => undefined} />);

    act(() => emit([videoEntry(20, 1_700_000_002_000), { ...videoEntry(), name: "next.mp4" }]));
    fireEvent.click(await screen.findByRole("button", { name: "fw.preview.refresh" }));
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.next：next.mp4" }));
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.previous：v.mp4" }));

    fireEvent.click(await screen.findByRole("button", { name: "fw.preview.refresh" }));
    expect(statMock).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.querySelector("video")?.getAttribute("src")).toBe("media://returned"));
    await act(async () => old.resolve([stat(20, 1_700_000_002_000)]));
    expect(document.querySelector("video")?.getAttribute("src")).toBe("media://returned");
    expect((screen.getByRole("button", { name: "fw.preview.refreshing" }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => next.resolve([stat(20, 1_700_000_002_000)]));
    await waitFor(() => expect(document.querySelector("video")?.getAttribute("src")).toBe("media://refreshed"));
    expect(screen.queryByText("fw.preview.staleHint")).toBeNull();
  });

  it("刷新 IPC 失败：保留旧内容并给出可读错误，不出现第二个播放器", async () => {
    statMock.mockRejectedValueOnce(new Error("access denied"));
    render(<QuickPreviewDialog request={requestFor(videoEntry())} onClose={() => undefined} />);
    await waitFor(() => expect(document.querySelector(".fw-preview-video")).toBeTruthy());
    act(() => emit([videoEntry(20, 1_700_000_002_000)]));
    await screen.findByText("fw.preview.staleHint");

    fireEvent.click(screen.getByText("fw.preview.refresh"));
    await waitFor(() => expect(statMock).toHaveBeenCalledWith(["D:\\a\\v.mp4"]));

    // toast 交给全局 store，弹窗保持原内容与原播放器。
    expect(document.querySelectorAll("video")).toHaveLength(1);
    expect(mediaMock).toHaveBeenCalledTimes(1);
    expect(releaseMock).not.toHaveBeenCalled();
  });
});
