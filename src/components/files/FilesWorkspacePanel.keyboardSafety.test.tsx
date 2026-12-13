/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DirLoadLimitError, getDirState, loadAllDir, SELECT_ALL_MAX_ENTRIES, type LoadAllDirResult } from "../../lib/filesWorkspace/dirCache";
import { FW_EVENT } from "../../lib/filesWorkspace/events";
import { FILE_WORKSPACE_SETTING_KEY } from "../../lib/filesWorkspace/persist";
import { useFilesWorkspaceStore as store } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import FilesWorkspacePanel from "./FilesWorkspacePanel";

vi.mock("../../lib/filesWorkspace/dirCache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/filesWorkspace/dirCache")>()),
  loadAllDir: vi.fn(),
}));
vi.mock("./FilePane", () => ({
  default: ({ paneId }: { paneId: string }) => <div data-testid={paneId} />,
}));
vi.mock("../../lib/bridge", () => ({
  isFileJobTerminal: vi.fn(() => true),
  fsPlaces: vi.fn(async () => []),
  fsJobs: vi.fn(async () => []),
  onRecycleJobProgress: vi.fn(async () => () => {}),
}));

let listeners: AbortController;
const undoLayout = vi.fn(() => true);
const originalUndo = store.getState().undoLayout;

beforeEach(async () => {
  listeners = new AbortController();
  undoLayout.mockClear();
  const panes = ["left", "right"].map((paneId) => ({
    paneId, activeTabId: paneId, tabs: [{ tabId: paneId, path: "D:\\demo" }],
  }));
  useSettingsStore.setState({ settings: { [FILE_WORKSPACE_SETTING_KEY]: {
    version: 1, states: { global: {
      panes, activePaneId: "right", tree: { type: "split", id: "split-1", direction: "horizontal",
        ratio: 0.5, first: { type: "pane", paneId: "left" }, second: { type: "pane", paneId: "right" } },
    } }, templates: [], recentTemplates: [],
  } } } as never);
  store.setState({ hydrated: false, undoLayout });
  render(<FilesWorkspacePanel project={null} />);
  await screen.findByTestId("right");
});

afterEach(() => {
  listeners.abort();
  cleanup();
  store.setState({ undoLayout: originalUndo });
});

describe("file workspace keyboard action ownership", () => {
  it.each([false, true])("Delete requests pane confirmation with permanent=%s", (permanent) => {
    const paths = ["D:\\demo\\one.txt", "D:\\demo\\two.txt"];
    const details: unknown[] = [];
    window.addEventListener(FW_EVENT.requestDelete, e => details.push((e as CustomEvent).detail),
      { signal: listeners.signal });
    act(() => store.getState().setSelection("right", paths, paths[0]));
    fireEvent.keyDown(window, { key: "Delete", shiftKey: permanent });
    expect(details).toEqual([{ paneId: "right", paths, permanent }]);
  });

  it("does not delete another pane's selection", () => {
    const handler = vi.fn();
    window.addEventListener(FW_EVENT.requestDelete, handler, { signal: listeners.signal });
    act(() => store.getState().setSelection("left", ["D:\\demo\\old.txt"], "D:\\demo\\old.txt"));
    expect(store.getState().activePaneId).toBe("right");
    fireEvent.keyDown(window, { key: "Delete", shiftKey: true });
    expect(handler).not.toHaveBeenCalled();
  });

  it("ignores a delayed Ctrl+A result after leaving and returning to the same directory", async () => {
    let finish!: (result: LoadAllDirResult) => void;
    vi.mocked(loadAllDir).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.keyDown(window, { key: "a", code: "KeyA", ctrlKey: true });
    expect(finish).toBeTypeOf("function");
    act(() => {
      store.getState().openInPane("right", "D:\\other", "replace");
      store.getState().openInPane("right", "D:\\demo", "replace");
      store.getState().setSelection("right", ["D:\\demo\\current.txt"]);
    });
    await act(async () => {
      finish({ paths: ["D:\\demo\\stale.txt"], entries: [], loaded: 1, pages: 1 });
    });
    expect(store.getState().selection.right?.paths).toEqual(["D:\\demo\\current.txt"]);
  });

  it("does not bypass the selection limit when the directory is already cached", async () => {
    const dir = "D:\\cached-over-limit";
    const keep = `${dir}\\keep.txt`;
    act(() => {
      store.getState().openInPane("right", dir, "replace");
      store.getState().setSelection("right", [keep]);
    });
    const entry = { name: "keep.txt", kind: "file", ext: "txt", size: 1, modifiedMs: null, hidden: false, category: "text" };
    Object.assign(getDirState(dir, false), {
      listing: Array(SELECT_ALL_MAX_ENTRIES + 1).fill(entry), hasMore: false, loading: false, truncated: false,
    });
    vi.mocked(loadAllDir).mockRejectedValueOnce(new DirLoadLimitError(SELECT_ALL_MAX_ENTRIES + 1, SELECT_ALL_MAX_ENTRIES));
    await act(async () => { fireEvent.keyDown(window, { key: "a", code: "KeyA", ctrlKey: true }); });
    expect(loadAllDir).toHaveBeenLastCalledWith(dir, false, expect.objectContaining({ maxEntries: SELECT_ALL_MAX_ENTRIES }));
    expect(store.getState().selection.right?.paths).toEqual([keep]);
  });

  it.each([true, false])("Ctrl+Z targets the active pane before layout undo (handled=%s)", (handled) => {
    const targets: unknown[] = [];
    window.addEventListener(FW_EVENT.undoDelete, e => {
      targets.push((e as CustomEvent).detail);
      if (handled) e.preventDefault();
    }, { signal: listeners.signal });
    fireEvent.keyDown(window, { key: "z", code: "KeyZ", ctrlKey: true });
    expect(targets).toEqual(["right"]);
    expect(undoLayout).toHaveBeenCalledTimes(handled ? 0 : 1);
  });
});
