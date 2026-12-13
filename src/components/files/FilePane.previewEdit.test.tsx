/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEditorRequest } from "./editor/FileEditorDialog";
import { FW_EVENT, type FwEventDetailMap } from "../../lib/filesWorkspace/events";

const editor = vi.hoisted(() => ({ request: null as FileEditorRequest | null }));
vi.mock("./editor/FileEditorDialog", () => ({ default: (props: { request: FileEditorRequest }) => {
  editor.request = props.request;
  return <div role="dialog" aria-label="existing-editor" />;
} }));
vi.mock("../../hooks/useLocale", () => ({ useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }) }));
vi.mock("../../lib/bridge", () => {
  return {
    fsListDir: vi.fn(async () => ({ path: DIR, entries: [entry("a.txt"), entry("b.txt")], hasMore: false, truncated: false, nextOffset: 2 })),
    fsDirSignature: vi.fn(async () => ({ exists: true, isDir: true, modifiedMs: 1 })),
    fsJobs: vi.fn(async () => []),
  };
});

import FilePane from "./FilePane";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { bindSettingsStore, __flushFilesWorkspaceWrites } from "../../lib/filesWorkspace/persist";

const DIR = "D:\\preview-edit-pane";
const path = (name: string) => `${DIR}\\${name}`;
const entry = (name: string) => ({ name, kind: "file" as const, ext: "txt", size: 10, modifiedMs: 1, hidden: false, category: "text" });
const memSettings = {
  settings: {} as Record<string, unknown>,
  async update(patch: Record<string, unknown>) { Object.assign(memSettings.settings, patch); },
};
bindSettingsStore(() => memSettings);

const request: FwEventDetailMap["requestEdit"] = {
  paneId: "pane-1", dir: DIR, path: path("b.txt"), kind: "text",
  files: [{ path: path("b.txt"), kind: "text" }, { path: path("a.txt"), kind: "text" }],
};
function dispatch(detail = request) {
  const event = new CustomEvent(FW_EVENT.requestEdit, { detail, cancelable: true });
  fireEvent(window, event);
  return event;
}
async function renderPane(pageActive = true, layoutEditMode = false) {
  render(<FilePane paneId="pane-1" active pageActive={pageActive} layoutEditMode={layoutEditMode}
    projectRoot={null} onHoverZone={() => {}} dropHint={null} />);
  await screen.findAllByText("a.txt");
}

beforeEach(() => {
  editor.request = null;
  memSettings.settings = {};
  useFilesWorkspaceStore.getState().hydrate({
    tree: { type: "pane", paneId: "pane-1" },
    panes: [{ paneId: "pane-1", tabs: [{ tabId: "t1", path: DIR }], activeTabId: "t1" }],
    activePaneId: "pane-1",
  }, "global");
  useFilesWorkspaceStore.getState().setSelection("pane-1", [path("a.txt")], path("a.txt"));
});
afterEach(async () => {
  cleanup();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("来源窗格接受预览编辑请求", () => {
  it("复用已有编辑器并保留原选区，已存在编辑会话时拒绝覆盖", async () => {
    await renderPane();
    expect(dispatch().defaultPrevented).toBe(true);
    expect(screen.getByRole("dialog", { name: "existing-editor" })).toBeTruthy();
    expect(editor.request).toMatchObject({ path: request.path, kind: request.kind, files: request.files });
    const accepted = editor.request;
    expect(dispatch({ ...request, path: path("a.txt") }).defaultPrevented).toBe(false);
    expect(editor.request).toBe(accepted);
    expect(useFilesWorkspaceStore.getState().selection["pane-1"].paths).toEqual([path("a.txt")]);
  });

  it.each(["pane", "directory", "target"])("请求%s不属于当前来源时拒绝", async (reason) => {
    await renderPane();
    const detail = { ...request };
    if (reason === "pane") detail.paneId = "pane-2";
    else if (reason === "directory") detail.dir = "D:\\other";
    else detail.path = "D:\\other\\b.txt";
    expect(dispatch(detail).defaultPrevented).toBe(false);
    expect(editor.request).toBeNull();
  });

  it.each(["hidden", "layout"])("%s 时不接受编辑交接", async (reason) => {
    await renderPane(reason !== "hidden", reason === "layout");
    expect(dispatch().defaultPrevented).toBe(false);
    expect(editor.request).toBeNull();
  });
});
