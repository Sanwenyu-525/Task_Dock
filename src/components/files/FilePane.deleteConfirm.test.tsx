/**
 * @vitest-environment jsdom
 *
 * P1 回归：右键菜单「删除 / 永久删除」确认的目标必须来自打开确认框时的选区。
 *
 * 缺陷形态：菜单项执行后 `DropdownMenu` 立即关闭 → `menu` 变为 null →
 * 由 `menu ? selection : []` 派生的 `menuSelection` 归零，确认框显示「删除 0 项」，
 * 点确认后把空数组发给后端，得到「没有要删除的项目」。
 * 本文件锁定：确认框标题的计数正确，且确认后按真实选区发起删除任务。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const dialogMock = vi.hoisted(() => ({ open: vi.fn() }));

const finalJob = {
  id: "job-1",
  kind: "delete" as const,
  status: "completed" as const,
  total: 1,
  done: 1,
  ok: 1,
  failed: 0,
  partial: 0,
  skipped: 0,
  phase: "done",
  cancelable: false,
  cancelRequested: false,
  startedMs: 1,
  finishedMs: 2,
  failures: [],
  message: null,
};

const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
  fsStat: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsCreateDir: vi.fn(),
  fsCreateFile: vi.fn(),
  fsRename: vi.fn(),
  fsOpenWith: vi.fn(),
  fsOpenTerminal: vi.fn(),
  fsShowProperties: vi.fn(),
  fsDeleteJobStart: vi.fn(),
  isFileJobTerminal: (job: { status: string }) =>
    ["completed", "partial", "failed", "cancelled"].includes(job.status),
  shelfAddPaths: vi.fn(),
  clipboardReadFilesForPaste: vi.fn(async () => null),
}));

const jobMocks = vi.hoisted(() => ({ finishFileJob: vi.fn() }));

const okReport = {
  operationId: "delete-op",
  attempted: 1,
  ok: 1,
  failed: 0,
  skipped: 0,
  partial: 0,
  entries: [{ source: "D:\\r12-delete\\note.txt", target: null, status: "ok" as const, reason: null }],
};

vi.mock("@tauri-apps/plugin-dialog", () => dialogMock);
vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("../../lib/filesWorkspace/fileJobs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/filesWorkspace/fileJobs")>();
  return { ...actual, finishFileJob: jobMocks.finishFileJob };
});
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    // 保留参数以便断言确认框的计数，不再被静默吞掉。
    t: (key: string, vars?: Record<string, string | number>) =>
      vars ? `${key}|${JSON.stringify(vars)}` : key,
    locale: "zh-CN",
  }),
}));

import FilePane from "./FilePane";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { bindSettingsStore, __flushFilesWorkspaceWrites } from "../../lib/filesWorkspace/persist";
import { clearFwClipboard } from "../../lib/filesWorkspace/interactions";

const memSettings = {
  settings: {} as Record<string, unknown>,
  async update(patch: Record<string, unknown>) {
    Object.assign(memSettings.settings, patch);
  },
};
bindSettingsStore(() => memSettings);

const DIR = "D:\\r12-delete";
const TARGET = `${DIR}\\note.txt`;

function entry(name: string) {
  return {
    name,
    kind: "file" as const,
    ext: "txt",
    size: 10,
    modifiedMs: 1700000000000,
    hidden: false,
    category: "text",
  };
}

function hydrate(): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId: "tab-1", path: DIR }], activeTabId: "tab-1" }],
      activePaneId: "pane-1",
    },
    "global",
  );
}

function renderPane() {
  return render(
    <FilePane
      paneId="pane-1"
      active
      pageActive
      onHoverZone={() => {}}
      dropHint={null}
      layoutEditMode={false}
      projectRoot={null}
    />,
  );
}

/** 选中目标文件后右键它，打开「删除」菜单项。 */
async function openDeleteDialog(itemKey: string) {
  hydrate();
  renderPane();
  // 摘要条与列表行会同时出现文件名：只取真正的列表行。
  const row = (await screen.findAllByText("note.txt"))
    .find((node) => node.closest("[data-fw-path]"))!
    .closest("[data-fw-path]") as HTMLElement;
  expect(row).toBeTruthy();
  fireEvent.pointerDown(row, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
  fireEvent.pointerUp(window, { pointerId: 1 });
  await waitFor(() => expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([TARGET]));

  fireEvent.contextMenu(row, { clientX: 120, clientY: 140 });
  await screen.findByRole("menu");
  fireEvent.click(screen.getByText(itemKey));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  return screen.findByRole("dialog");
}

beforeEach(() => {
  memSettings.settings = {};
  clearFwClipboard();
  bridgeMocks.fsListDir.mockReset();
  bridgeMocks.fsDirSignature.mockReset();
  bridgeMocks.fsDeleteJobStart.mockReset();
  jobMocks.finishFileJob.mockReset();
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridgeMocks.fsListDir.mockResolvedValue({
    path: DIR,
    truncated: false,
    hasMore: false,
    nextOffset: 1,
    entries: [entry("note.txt")],
  });
  bridgeMocks.fsDeleteJobStart.mockResolvedValue({ ...finalJob, status: "running", done: 0, ok: 0, finishedMs: 0 });
  jobMocks.finishFileJob.mockResolvedValue({ job: finalJob, report: okReport });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("删除确认的选区快照", () => {
  it("菜单关闭后确认框仍显示真实数量，并按该选区发起回收站删除", async () => {
    await openDeleteDialog("fw.menu.delete");

    // 关键回归：标题计数必须是 1，而不是菜单关闭后的 0。
    expect(screen.getByRole("dialog").textContent).toContain('"count":1');
    expect(screen.getByRole("dialog").textContent).toContain("fw.dialog.deleteTitle");

    fireEvent.click(screen.getByRole("button", { name: "fw.dialog.deleteConfirm" }));
    await waitFor(() => expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsDeleteJobStart.mock.calls[0][0]).toEqual([TARGET]);
    expect(bridgeMocks.fsDeleteJobStart.mock.calls[0][1]).toBe(false);
    // 全部成功且报告明确 ok：才移除该路径（不再无条件 clearSelection）。
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([]),
    );
  });

  it("永久删除入口同样保留选区，permanent=true", async () => {
    await openDeleteDialog("fw.menu.deletePermanent");

    expect(screen.getByRole("dialog").textContent).toContain("fw.dialog.deletePermanentTitle");
    expect(screen.getByRole("dialog").textContent).toContain('"count":1');

    fireEvent.click(screen.getByRole("button", { name: "fw.dialog.deletePermanentConfirm" }));
    await waitFor(() => expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsDeleteJobStart.mock.calls[0][0]).toEqual([TARGET]);
    expect(bridgeMocks.fsDeleteJobStart.mock.calls[0][1]).toBe(true);
  });

  it("逐项报告不可读取时保留选择，不假定全部成功", async () => {
    jobMocks.finishFileJob.mockResolvedValue({ job: finalJob, report: null });
    await openDeleteDialog("fw.menu.delete");

    fireEvent.click(screen.getByRole("button", { name: "fw.dialog.deleteConfirm" }));
    await waitFor(() => expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([TARGET]),
    );
  });
});

describe("行/卡片悬停删除（2026-11-29 验收）", () => {
  it("悬停删除按钮走同一确认链路：确认后 fsDeleteJobStart(paths,false) 进回收站", async () => {
    hydrate();
    renderPane();
    const row = (await screen.findAllByText("note.txt"))
      .find((node) => node.closest("[data-fw-path]"))!
      .closest("[data-fw-path]") as HTMLElement;
    const delBtn = row.querySelector<HTMLButtonElement>(".fw-entry-delete")!;
    expect(delBtn).toBeTruthy();
    expect(delBtn.getAttribute("aria-label")).toBe("fw.menu.delete");

    // pointerdown 不改变选区：不破坏框选/拖拽/单击选择（组件层 stopPropagation）。
    fireEvent.pointerDown(delBtn, { button: 0, pointerId: 2 });
    expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths ?? []).toEqual([]);

    fireEvent.click(delBtn);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("fw.dialog.deleteTitle");
    fireEvent.click(within(dialog).getByRole("button", { name: "fw.dialog.deleteConfirm" }));
    await waitFor(() => expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsDeleteJobStart.mock.calls[0][0]).toEqual([TARGET]);
    // 回收站语义：permanent 恒为 false，不得永久删除。
    expect(bridgeMocks.fsDeleteJobStart.mock.calls[0][1]).toBe(false);
  });
});
