/**
 * @vitest-environment jsdom
 *
 * R14.2.1 P2-02：快速预览请求身份。
 *
 * 索引不能只按「目录 + 路径 + 条目数 + 目标版本」派生：关闭弹窗后 `nav` 状态仍在，
 * 相同文件重开时会沿用上一次的浏览位置。请求身份必须由容器（面板）在每次用户
 * 发起预览时生成，关闭重开必得新 id——首次渲染即落到用户指定的文件。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import type { FsEntry } from "../../lib/bridge";

const bridgeMocks = vi.hoisted(() => ({
  fsOpen: vi.fn(async () => undefined),
  fsStat: vi.fn(),
  fsReadText: vi.fn(),
  fsReadBinary: vi.fn(),
  fsPreviewImage: vi.fn(),
  fsPreviewMediaUrl: vi.fn(),
  fsReleasePreviewUrl: vi.fn(),
}));

const dirMock = vi.hoisted(() => ({
  subscribeDir: vi.fn(() => () => undefined),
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
}));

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

import QuickPreviewDialog, { type PreviewRequest } from "./QuickPreviewDialog";

const textMock = bridgeMocks.fsReadText;
const stageText = () => document.querySelector(".fw-preview-stage")?.textContent ?? "";
const stagePath = () => document.querySelector(".fw-preview-stage")?.getAttribute("data-preview-path") ?? null;

function entry(name: string, modifiedMs = 1_700_000_000_000, size = name.length): FsEntry {
  return { name, kind: "file", ext: "md", size, modifiedMs, hidden: false, category: "code" };
}

/** 请求身份显式传入：测试要能区分「同参数的新请求」与「同一请求的重渲染」。 */
function request(requestId: string, dir: string, path: string, entries: FsEntry[]): PreviewRequest {
  return { requestId, paneId: "p1", dir, path, entries };
}

/**
 * 模拟真实容器：`request` 从 null 打开、关闭回 null。
 * `api.open` 等价于面板收到一次 `taskdock-fw-preview` 后生成新 requestId 并 setState。
 */
function createHarness() {
  const api: { open: (value: PreviewRequest | null) => void } = { open: () => undefined };
  function Harness() {
    const [value, setValue] = useState<PreviewRequest | null>(null);
    api.open = setValue;
    return <QuickPreviewDialog request={value} onClose={() => setValue(null)} />;
  }
  return { api, Harness };
}

function open(api: { open: (value: PreviewRequest | null) => void }, value: PreviewRequest | null): void {
  act(() => api.open(value));
}

beforeEach(() => {
  textMock.mockReset().mockImplementation(async (path: string) => ({
    path,
    size: 1,
    truncated: false,
    encoding: "UTF-8",
    content: `CONTENT:${path}`,
  }));
});

afterEach(() => cleanup());

describe("每次用户发起预览都是独立请求", () => {
  it("A 已浏览到 C，关闭后重新打开 A：首次渲染就是 A 的指定文件，不复用上次位置", async () => {
    const { api, Harness } = createHarness();
    render(<Harness />);

    const entries = [entry("a1.md"), entry("a2.md"), entry("a3.md")];
    open(api, request("r1", "D:\\A", "D:\\A\\a1.md", entries));
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a1.md"));

    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a2.md"));
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a3.md"));

    open(api, null);
    expect(stagePath()).toBeNull();

    textMock.mockClear();
    open(api, request("r2", "D:\\A", "D:\\A\\a1.md", entries));
    // 首帧就必须是 a1：没有「先挂 a3 再用 effect 修正」的中间态。
    expect(stagePath()).toBe("D:\\A\\a1.md");
    expect(textMock.mock.calls.map(([path]) => path)).toEqual(["D:\\A\\a1.md"]);
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a1.md"));
  });

  it("相同文件连续打开两次：第二次仍从该文件开始，且请求内左右切换照旧可用", async () => {
    const { api, Harness } = createHarness();
    render(<Harness />);
    const entries = [entry("a1.md"), entry("a2.md"), entry("a3.md")];

    open(api, request("r1", "D:\\A", "D:\\A\\a2.md", entries));
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a2.md"));
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a3.md"));
    open(api, null);

    open(api, request("r2", "D:\\A", "D:\\A\\a2.md", entries));
    expect(stagePath()).toBe("D:\\A\\a2.md");
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a2.md"));

    // 同一请求内部：左右切换保留当前位置。
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a3.md"));
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a2.md"));
  });

  it("相同目录文件列表重排：目标文件不在原 index，打开仍落到目标文件", async () => {
    const { api, Harness } = createHarness();
    render(<Harness />);

    const before = [entry("a1.md"), entry("a2.md"), entry("a3.md")];
    open(api, request("r1", "D:\\A", "D:\\A\\a3.md", before));
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a3.md"));
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a2.md"));
    open(api, null);

    // 目录被重新排序（新增条目 + 顺序变化）：目标仍是 a3，但 index 从 2 变成 1。
    const after = [entry("a0.md"), entry("a3.md"), entry("a1.md"), entry("a2.md"), entry("a4.md")];
    open(api, request("r2", "D:\\A", "D:\\A\\a3.md", after));
    expect(stagePath()).toBe("D:\\A\\a3.md");
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a3.md"));
    // 左移落到新列表的 index 0（不是旧列表的 index 1 = a2），右移回到 a3。
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(stagePath()).toBe("D:\\A\\a0.md");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\a3.md"));
    expect(stagePath()).toBe("D:\\A\\a3.md");
  });

  it("同名文件不同目录：请求身份与目录一起决定目标，不串到上一个目录的同名文件", async () => {
    const { api, Harness } = createHarness();
    render(<Harness />);

    const aEntries = [entry("same.md", 1_700_000_000_000, 10), entry("other.md")];
    open(api, request("r1", "D:\\A", "D:\\A\\same.md", aEntries));
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\same.md"));

    const bEntries = [entry("same.md", 1_700_000_002_000, 20)];
    open(api, request("r2", "D:\\B", "D:\\B\\same.md", bEntries));
    expect(stagePath()).toBe("D:\\B\\same.md");
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\B\\same.md"));
    expect(stageText()).not.toContain("CONTENT:D:\\A\\same.md");
  });

  it("目标文件版本变化：重开时按新 size/mtime 重新读取，不复用旧内容", async () => {
    const { api, Harness } = createHarness();
    render(<Harness />);

    open(api, request("r1", "D:\\A", "D:\\A\\v.md", [entry("v.md", 1_700_000_000_000, 10)]));
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\A\\v.md"));
    expect(textMock).toHaveBeenCalledTimes(1);
    open(api, null);

    // 同路径新版本：size 与 mtime 都变，必须重新读盘。
    open(api, request("r2", "D:\\A", "D:\\A\\v.md", [entry("v.md", 1_700_000_010_000, 30)]));
    await waitFor(() => expect(textMock).toHaveBeenCalledTimes(2));
    expect(textMock.mock.calls[1][0]).toBe("D:\\A\\v.md");
    expect(stagePath()).toBe("D:\\A\\v.md");
    // 只有一个舞台，没有残留旧实例。
    expect(document.querySelectorAll(".fw-preview-stage")).toHaveLength(1);
  });

  it("快速切换请求：B 打开时 A 的读取尚未返回，首帧与最终内容都只属于 B", async () => {
    const { api, Harness } = createHarness();
    render(<Harness />);

    let resolveA!: (value: unknown) => void;
    const pendingA = new Promise((resolve) => {
      resolveA = resolve;
    });
    textMock.mockImplementation(async (path: string) => {
      if (path.endsWith("a1.md")) return pendingA;
      return { path, size: 1, truncated: false, encoding: "UTF-8", content: `CONTENT:${path}` };
    });

    open(api, request("r1", "D:\\A", "D:\\A\\a1.md", [entry("a1.md")]));
    open(api, request("r2", "D:\\B", "D:\\B\\b1.md", [entry("b1.md")]));
    // 首帧直接是 B：既没有残留 A 的舞台，也只挂一个内容实例。
    expect(stagePath()).toBe("D:\\B\\b1.md");
    expect(document.querySelectorAll(".fw-preview-stage")).toHaveLength(1);
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\B\\b1.md"));

    // A 的结果晚到也不能回填。
    resolveA({ path: "D:\\A\\a1.md", size: 1, truncated: false, encoding: "UTF-8", content: "CONTENT:D:\\A\\a1.md" });
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\B\\b1.md"));
    expect(stageText()).not.toContain("CONTENT:D:\\A\\a1.md");
  });

  it("旧请求的 IPC 结果晚到：不覆盖新请求的内容", async () => {
    const { api, Harness } = createHarness();
    render(<Harness />);

    let resolveA!: (value: unknown) => void;
    const pendingA = new Promise((resolve) => {
      resolveA = resolve;
    });
    textMock.mockImplementation(async (path: string) => {
      if (path.endsWith("a1.md")) return pendingA;
      return { path, size: 1, truncated: false, encoding: "UTF-8", content: `CONTENT:${path}` };
    });

    open(api, request("r1", "D:\\A", "D:\\A\\a1.md", [entry("a1.md")]));
    open(api, request("r2", "D:\\B", "D:\\B\\b1.md", [entry("b1.md")]));
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\B\\b1.md"));

    resolveA({ path: "D:\\A\\a1.md", size: 1, truncated: false, encoding: "UTF-8", content: "CONTENT:D:\\A\\a1.md" });
    await waitFor(() => expect(stageText()).toContain("CONTENT:D:\\B\\b1.md"));
    expect(stageText()).not.toContain("CONTENT:D:\\A\\a1.md");
  });
});
