/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  fsPlaces: vi.fn(async () => []), fsStat: vi.fn(async () => []), fsJobs: vi.fn(async () => []),
  fsJobStatus: vi.fn(), fsJobReport: vi.fn(), onRecycleJobProgress: vi.fn(async () => () => {}),
  clipboardSequenceNow: vi.fn(async () => 1), clipboardReadFilesForPaste: vi.fn(async () => null),
  isFileJobTerminal: vi.fn(() => true), fsCompressJobStart: vi.fn(), fsExtractJobStart: vi.fn(), fsPreviewZip: vi.fn(),
}));
const jobs = vi.hoisted(() => ({
  registerFileJob: vi.fn(), finishArchiveFileJob: vi.fn(),
  subscribeFileJobs: (listener: (jobs: unknown[]) => void) => { listener([]); return () => {}; },
}));
vi.mock("../../lib/bridge", () => bridge);
vi.mock("../../lib/filesWorkspace/fileJobs", () => jobs);
vi.mock("../../hooks/useLocale", () => ({ useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }) }));
vi.mock("./FilePane", () => ({ default: ({ paneId }: { paneId: string }) => {
  const panes = useFilesWorkspaceStore((state) => state.panes);
  const selected = useFilesWorkspaceStore((state) => state.selection[paneId]?.paths ?? EMPTY_PATHS);
  const archive = useFileArchiveActions("global", true);
  const pane = panes[paneId];
  const tab = pane?.tabs.find((item) => item.tabId === pane.activeTabId);
  const source = tab && { stateKey: "global", paneId, tabId: tab.tabId, dir: tab.path };
  return <div data-testid="archive-pane">
    <button type="button" onClick={() => {
      useFilesWorkspaceStore.getState().setSelection(paneId, [INPUT], INPUT);
      archive.menuItems([INPUT], source ?? null, true).find((item) => item.key === "createZip")?.onSelect?.();
    }}>compress</button>
    <div role="option" data-fw-path={OUTPUT} aria-selected={selected.includes(OUTPUT)}>archive output</div>
  </div>;
} }));

import FilesWorkspacePanel from "./FilesWorkspacePanel";
import { useFileArchiveActions } from "./useFileArchiveActions";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { FILE_WORKSPACE_SETTING_KEY, __flushFilesWorkspaceWrites, __resetFilesWorkspaceWrites } from "../../lib/filesWorkspace/persist";

const EMPTY_PATHS: string[] = [];
const DIR = "D:\\first-archive";
const INPUT = DIR + "\\input.txt";
const OUTPUT = DIR + "\\input.zip";
const originalUpdate = useSettingsStore.getState().update;

function externalLayout(path = "E:\\restored") {
  return { version: 1, states: { global: {
    tree: { type: "pane", paneId: "restored-pane" },
    panes: [{ paneId: "restored-pane", tabs: [{ tabId: "restored-tab", path }], activeTabId: "restored-tab" }],
    activePaneId: "restored-pane",
  } }, templates: [], recentTemplates: [] };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetFilesWorkspaceWrites();
  bridge.fsCompressJobStart.mockResolvedValue({ id: "archive-job" });
  jobs.finishArchiveFileJob.mockResolvedValue({ job: { status: "completed" }, report: null, result: { path: OUTPUT, entryCount: 1, totalBytes: 12 } });
  useFilesWorkspaceStore.setState({ hydrated: false, stateKey: "global" });
  useSettingsStore.setState({ settings: {} as never, update: async (patch) => {
    useSettingsStore.setState((state) => ({ settings: { ...state.settings, ...patch } as never }));
  } });
});
afterEach(async () => {
  cleanup();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
  useSettingsStore.setState({ settings: null, update: originalUpdate });
  __resetFilesWorkspaceWrites();
});

describe("文件现场首次保存回声与迟到初始化", () => {
  it("初次无记录时压缩成功选中的产物不被自身设置写回清除，真正外部现场仍可恢复", async () => {
    render(<FilesWorkspacePanel project={null} />);
    const paneId = useFilesWorkspaceStore.getState().activePaneId;
    act(() => { useFilesWorkspaceStore.getState().openInPane(paneId, DIR, "replace"); });
    fireEvent.click(await screen.findByRole("button", { name: "compress" }));
    await waitFor(() => expect(screen.getByRole("option").getAttribute("aria-selected")).toBe("true"));
    await act(async () => { await useFilesWorkspaceStore.getState().persistNow(); });
    expect(screen.getByRole("option").getAttribute("aria-selected")).toBe("true");
    expect(useFilesWorkspaceStore.getState().selection[paneId]?.paths).toEqual([OUTPUT]);
    act(() => useSettingsStore.setState({ settings: { [FILE_WORKSPACE_SETTING_KEY]: externalLayout() } as never }));
    expect(useFilesWorkspaceStore.getState().activePaneId).toBe("restored-pane");
    expect(useFilesWorkspaceStore.getState().panes["restored-pane"].tabs[0].path).toBe("E:\\restored");
  });

  it("设置尚未到达时仍恢复晚到的既有现场", async () => {
    useSettingsStore.setState({ settings: null });
    render(<FilesWorkspacePanel project={null} />);
    act(() => useSettingsStore.setState({ settings: { [FILE_WORKSPACE_SETTING_KEY]: externalLayout("E:\\late-initial") } as never }));
    expect(useFilesWorkspaceStore.getState().panes["restored-pane"].tabs[0].path).toBe("E:\\late-initial");
  });
});
