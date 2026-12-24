/**
 * @vitest-environment jsdom
 */
//! 胶囊文件面板首页的外部拖入（系统资源管理器 → 首页）：走真实 `lib/fileDrop` 消费者回调，
//! 只把 `registerFileDropConsumer` 换成捕获器（原生 OLE 无法在 jsdom 复现）。

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeDirSection } from "../../lib/filesWorkspace/persist";

const bridge = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsPlaces: vi.fn(),
  fsKnownFoldersList: vi.fn(),
  fsDirSignature: vi.fn(),
  fsStat: vi.fn(),
  fsJobs: vi.fn(),
  fsJobReport: vi.fn(),
  fsCopyJobStart: vi.fn(),
  onRecycleJobProgress: vi.fn(),
  dragPayloadDiscard: vi.fn(),
}));

vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: vi.fn(async () => ({ ok: true, status: "succeeded" })),
  openWorkbenchHome: vi.fn(async () => ({ ok: true, status: "succeeded" })),
}));
vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    ...bridge,
    updateSettings: vi.fn(async (patch: Record<string, unknown>) => {
      const { useSettingsStore } = await import("../../store/useSettingsStore");
      const cur = (useSettingsStore.getState().settings ?? {}) as Record<string, unknown>;
      return { ...cur, ...patch };
    }),
  };
});

interface TestConsumer {
  id: string;
  priority: number;
  claim: () => boolean;
  onEnter?: (point: { x: number; y: number } | null) => void;
  onOver?: (point: { x: number; y: number } | null) => void;
  onLeave?: () => void;
  onAccepted?: (probe: unknown, point: { x: number; y: number } | null, meta: { operationId: string }) => void;
  onDrop: (paths: string[], point: { x: number; y: number } | null) => void;
  onPayload?: (
    payload: { kind: string; paths?: string[] },
    point: { x: number; y: number } | null,
    meta: { operationId: string; failures?: unknown[]; skipped?: number },
  ) => void;
}
const dropMock = vi.hoisted(() => ({ current: null as TestConsumer | null }));
vi.mock("../../lib/fileDrop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/fileDrop")>();
  return {
    ...actual,
    registerFileDropConsumer: (consumer: unknown) => {
      dropMock.current = consumer as TestConsumer;
      return () => {
        if (dropMock.current === consumer) dropMock.current = null;
      };
    },
  };
});

import FilesLite from "./FilesLite";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import { FILE_WORKSPACE_SETTING_KEY } from "../../lib/filesWorkspace/persist";
import { __resetDirCacheForTests, resetDirEventBridgeForTests } from "../../lib/filesWorkspace/dirCache";

const PINNED_A = "D:\\Home\\Alpha";
const NEW_DIR = "D:\\New\\Project";
const DIR_B = "D:\\New\\Beta";
const FILE = "D:\\New\\note.txt";
const BAD = "D:\\New\\missing";
const POINT = { x: 10, y: 10 };
const originalElementFromPoint = document.elementFromPoint;

function stat(path: string, over: Record<string, unknown> = {}) {
  return {
    path,
    exists: true,
    kind: "dir",
    size: null,
    createdMs: null,
    modifiedMs: null,
    accessedMs: null,
    attributes: [],
    readonly: false,
    hidden: false,
    childCount: null,
    childTruncated: false,
    ...over,
  };
}

const statMap = new Map<string, ReturnType<typeof stat>>();

function mockStats(): void {
  bridge.fsStat.mockImplementation(async (paths: string[]) =>
    paths.map((p) => statMap.get(p.toLowerCase()) ?? stat(p, { exists: false, kind: "missing" })),
  );
}

function hydrateStore(pinned: string[], sections: HomeDirSection[] = []): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [],
      activePaneId: "pane-1",
      pinnedDirs: pinned,
      dirSections: sections,
      recentDirs: [],
    },
    "global",
  );
}

function noticeText(): string {
  return document.querySelector(".cap-file-notice")?.textContent ?? "";
}

function mockHit(el: Element | null): void {
  document.elementFromPoint = () => el;
}

function sectionDrop(sectionId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-fs-section-drop="${sectionId}"]`);
  if (!el) throw new Error(`missing section wrapper: ${sectionId}`);
  return el;
}

function listEl(): HTMLElement {
  const el = document.querySelector<HTMLElement>(".cap-fs-list");
  if (!el) throw new Error("missing .cap-fs-list");
  return el;
}

function quickEl(): HTMLElement {
  const el = document.querySelector<HTMLElement>(".cap-fs-quick");
  if (!el) throw new Error("missing .cap-fs-quick");
  return el;
}

async function renderHome(pinned: string[], sections: HomeDirSection[] = []) {
  hydrateStore(pinned, sections);
  const view = render(<FilesLite />);
  await waitFor(() => expect(dropMock.current).toBeTruthy());
  return { view, consumer: dropMock.current! };
}

beforeEach(() => {
  cleanup();
  __resetDirCacheForTests();
  resetDirEventBridgeForTests();
  dropMock.current = null;
  statMap.clear();
  localStorage.clear();
  for (const fn of Object.values(bridge)) fn.mockReset();
  bridge.fsPlaces.mockResolvedValue([]);
  bridge.fsKnownFoldersList.mockResolvedValue([]);
  bridge.fsJobs.mockResolvedValue([]);
  bridge.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridge.onRecycleJobProgress.mockResolvedValue(() => {});
  bridge.dragPayloadDiscard.mockResolvedValue(true);
  mockStats();
  useFilesWorkspaceStore.setState({ hydrated: false, pinnedDirs: [], recentDirs: [], dirSections: [] });
  useSettingsStore.setState({
    settings: { [FILE_WORKSPACE_SETTING_KEY]: { version: 1, states: {}, templates: [], recentTemplates: [] } } as never,
  });
  useUiStore.setState({ toasts: [] });
  document.elementFromPoint = originalElementFromPoint;
});

afterEach(() => {
  cleanup();
  document.elementFromPoint = originalElementFromPoint;
});

describe("FilesLite 首页外部拖入：悬停高亮与落点", () => {
  it("首页注册唯一消费者；分区 / 快捷访问 / 列表分别高亮，null 坐标清除", async () => {
    const { consumer } = await renderHome(
      [PINNED_A],
      [{ id: "sec-work", name: "工作", dirs: [], collapsed: false }],
    );
    expect(consumer.id).toBe("capsule-files-home-drop");
    expect(consumer.claim()).toBe(true);

    mockHit(sectionDrop("sec-work"));
    act(() => consumer.onEnter?.(POINT));
    await waitFor(() => expect(sectionDrop("sec-work").className).toContain("is-drop-over"));

    mockHit(sectionDrop("sec-work").querySelector(".cap-fs-section-name"));
    act(() => consumer.onOver?.(POINT));
    await waitFor(() => expect(sectionDrop("sec-work").className).toContain("is-drop-over"));

    mockHit(document.querySelector(".cap-fs-quick-area"));
    act(() => consumer.onOver?.(POINT));
    await waitFor(() => expect(quickEl().className).toContain("is-drop-over"));
    expect(sectionDrop("sec-work").className).not.toContain("is-drop-over");

    mockHit(listEl());
    act(() => consumer.onOver?.(POINT));
    await waitFor(() => expect(listEl().className).toContain("is-drop-over"));
    expect(quickEl().className).toContain("is-drop-over");
    expect(sectionDrop("sec-work").className).not.toContain("is-drop-over");

    act(() => consumer.onOver?.(null));
    await waitFor(() => expect(listEl().className).not.toContain("is-drop-over"));
    expect(quickEl().className).not.toContain("is-drop-over");
  });

  it("未命中首页可投区域（头部）不写入并提示落点；point=null 同样拒绝", async () => {
    const { consumer } = await renderHome([PINNED_A]);
    statMap.set(NEW_DIR.toLowerCase(), stat(NEW_DIR));
    mockHit(document.querySelector(".cap-head"));
    act(() => consumer.onDrop([NEW_DIR], POINT));
    await waitFor(() =>
      expect(noticeText()).toBe("请拖到文件首页的快捷访问、最近列表或分区区域"),
    );
    expect(bridge.fsStat).not.toHaveBeenCalled();
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([PINNED_A]);

    act(() => consumer.onDrop([NEW_DIR], null));
    await waitFor(() => expect(noticeText()).toContain("请拖到文件首页"));
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([PINNED_A]);
  });
});

describe("FilesLite 首页外部拖入：目录落库", () => {
  it("外部目录拖到首页列表空白/「最近」区域 → 加入未分区 chips", async () => {
    statMap.set(NEW_DIR.toLowerCase(), stat(NEW_DIR));
    const { consumer } = await renderHome([PINNED_A]);
    mockHit(listEl());
    act(() => consumer.onDrop([NEW_DIR], POINT));
    await waitFor(() => expect(noticeText()).toBe("已添加 1 个目录"));
    const pinned = useFilesWorkspaceStore.getState().pinnedDirs;
    expect(pinned.some((p) => p.toLowerCase() === NEW_DIR.toLowerCase())).toBe(true);
    expect(
      screen.getByRole("button", { name: "进入「Project」" }).closest(".cap-fs-quick-area"),
    ).toBeTruthy();
    expect(document.querySelector(".cap-fs-item[data-dir-path]")?.getAttribute("data-dir-path")).not.toBe(
      NEW_DIR,
    );
  });

  it("外部目录拖到顶部快捷访问 → 加入未分区 chips", async () => {
    statMap.set(NEW_DIR.toLowerCase(), stat(NEW_DIR));
    const { consumer } = await renderHome([PINNED_A]);
    mockHit(document.querySelector(".cap-fs-quick-area"));
    act(() => consumer.onDrop([NEW_DIR], POINT));
    await waitFor(() => expect(noticeText()).toBe("已添加 1 个目录"));
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toContain(NEW_DIR);
    expect(screen.getByRole("button", { name: "进入「Project」" }).closest(".cap-fs-quick")).toBeTruthy();
  });

  it("外部目录拖到分区 → 加入首页并归属该分区", async () => {
    statMap.set(NEW_DIR.toLowerCase(), stat(NEW_DIR));
    const { consumer } = await renderHome(
      [PINNED_A],
      [{ id: "sec-work", name: "工作", dirs: [], collapsed: false }],
    );
    mockHit(sectionDrop("sec-work"));
    act(() => consumer.onDrop([NEW_DIR], POINT));
    await waitFor(() => expect(noticeText()).toBe("已将 1 个目录放入分区「工作」"));
    const state = useFilesWorkspaceStore.getState();
    expect(state.pinnedDirs).toContain(NEW_DIR);
    const work = state.dirSections?.find((s) => s.id === "sec-work");
    expect(work?.dirs).toContain(NEW_DIR);
    const card = screen.getByRole("button", { name: "进入「Project」" });
    expect(card.closest('[data-fs-section-drop="sec-work"]')).toBeTruthy();
  });

  it("已在首页的目录重复拖入 → 去重并提示，不重复写入", async () => {
    statMap.set(PINNED_A.toLowerCase(), stat(PINNED_A));
    const { consumer } = await renderHome([PINNED_A]);
    mockHit(listEl());
    act(() => consumer.onDrop([PINNED_A], POINT));
    await waitFor(() => expect(noticeText()).toBe("该目录已在首页"));
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([PINNED_A]);
  });

  it("已在其他分区的目录拖到目标分区 → 移入目标分区（不重复新增）", async () => {
    statMap.set(PINNED_A.toLowerCase(), stat(PINNED_A));
    const { consumer } = await renderHome(
      [PINNED_A],
      [
        { id: "sec-work", name: "工作", dirs: [], collapsed: false },
        { id: "sec-other", name: "其他", dirs: [PINNED_A], collapsed: false },
      ],
    );
    mockHit(sectionDrop("sec-work"));
    act(() => consumer.onDrop([PINNED_A], POINT));
    await waitFor(() => expect(noticeText()).toBe("已将 1 个目录放入分区「工作」"));
    const sections = useFilesWorkspaceStore.getState().dirSections ?? [];
    expect(sections.find((s) => s.id === "sec-other")?.dirs).toEqual([]);
    expect(sections.find((s) => s.id === "sec-work")?.dirs).toEqual([PINNED_A]);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([PINNED_A]);
  });

  it("多目录 + 文件 + 无效路径混合一次拖入：目录成功归入分区，其余真实提示", async () => {
    statMap.set(NEW_DIR.toLowerCase(), stat(NEW_DIR));
    statMap.set(DIR_B.toLowerCase(), stat(DIR_B));
    statMap.set(FILE.toLowerCase(), stat(FILE, { kind: "file", size: 12 }));
    const { consumer } = await renderHome(
      [],
      [{ id: "sec-work", name: "工作", dirs: [], collapsed: false }],
    );
    mockHit(sectionDrop("sec-work"));
    act(() => consumer.onDrop([NEW_DIR, FILE, DIR_B, BAD], POINT));
    await waitFor(() => expect(noticeText()).toContain("已添加 2 个目录并放入分区「工作」"));
    expect(noticeText()).toContain("1 个不是文件夹，请进入目录后拖入文件");
    expect(noticeText()).toContain("1 个路径不可用");
    const state = useFilesWorkspaceStore.getState();
    expect(state.pinnedDirs).toEqual([DIR_B, NEW_DIR]);
    expect(state.dirSections?.find((s) => s.id === "sec-work")?.dirs).toEqual([NEW_DIR, DIR_B]);
  });

  it("只拖入外部文件 → 不加入目录，提示进入目录后拖入文件", async () => {
    statMap.set(FILE.toLowerCase(), stat(FILE, { kind: "file", size: 12 }));
    const { consumer } = await renderHome([PINNED_A]);
    mockHit(listEl());
    act(() => consumer.onDrop([FILE], POINT));
    await waitFor(() => expect(noticeText()).toBe("首页仅支持拖入文件夹，请进入目录后拖入文件"));
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([PINNED_A]);
  });

  it("只拖入无效路径 → 提示不存在或不可访问且不写入", async () => {
    const { consumer } = await renderHome([PINNED_A]);
    mockHit(listEl());
    act(() => consumer.onDrop([BAD], POINT));
    await waitFor(() => expect(noticeText()).toBe("拖入的路径不存在或不可访问，未添加目录"));
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([PINNED_A]);
  });

  it("首页目录已达 12 个上限 → 新目录不写入并提示上限", async () => {
    const full = Array.from({ length: 12 }, (_, index) => `D:\\Full\\Dir${index}`);
    statMap.set(NEW_DIR.toLowerCase(), stat(NEW_DIR));
    const { consumer } = await renderHome(full);
    mockHit(listEl());
    act(() => consumer.onDrop([NEW_DIR], POINT));
    await waitFor(() =>
      expect(noticeText()).toBe("1 个未添加：首页目录已达上限（最多 12 个）"),
    );
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toHaveLength(12);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).not.toContain(NEW_DIR);
  });

  it("原生桥 local-files 载荷 → 正常加入首页并释放会话", async () => {
    statMap.set(NEW_DIR.toLowerCase(), stat(NEW_DIR));
    const { consumer } = await renderHome([PINNED_A]);
    mockHit(listEl());
    act(() =>
      consumer.onPayload?.(
        { kind: "local-files", paths: [NEW_DIR] },
        POINT,
        { operationId: "op-local", failures: [], skipped: 0 },
      ),
    );
    await waitFor(() => expect(noticeText()).toBe("已添加 1 个目录"));
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toContain(NEW_DIR);
    await waitFor(() =>
      expect(bridge.dragPayloadDiscard).toHaveBeenCalledWith("op-local"),
    );
  });

  it("富载荷只支持本地文件夹：非本地载荷放弃并提示", async () => {
    const { consumer } = await renderHome([PINNED_A]);
    mockHit(listEl());
    act(() =>
      consumer.onPayload?.(
        { kind: "image", paths: [] },
        POINT,
        { operationId: "op-1", failures: [], skipped: 0 },
      ),
    );
    await waitFor(() => expect(noticeText()).toBe("首页仅支持拖入本地文件夹"));
    expect(bridge.dragPayloadDiscard).toHaveBeenCalledWith("op-1");
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([PINNED_A]);
  });
});