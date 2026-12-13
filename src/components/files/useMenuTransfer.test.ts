// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FW_EVENT, type FwEventDetailMap } from "../../lib/filesWorkspace/events";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import { useFilesWorkspaceStore as store } from "../../store/useFilesWorkspaceStore";
import { useMenuTransfer } from "./useMenuTransfer";

vi.mock("../../lib/filesWorkspace/folderPicker", () => ({ pickFolder: vi.fn() }));

type Request = FwEventDetailMap["requestTransfer"];
const initial = store.getState();
const from = "D:\\menu-a";
const to = "D:\\menu-b";
const paths = [from + "\\一.txt"];
const openPicker = vi.fn();
const submit = vi.fn<Parameters<typeof useMenuTransfer>[3]>().mockResolvedValue(null);
const reason = () => "unavailable";
let source: NonNullable<Request["source"]>;

function send(target?: Request["target"]) {
  const detail: Request = { effect: "move", paths, sourcePaneId: source.paneId, source, target };
  window.dispatchEvent(new CustomEvent(FW_EVENT.requestTransfer, { detail }));
}

beforeEach(() => {
  store.setState(initial);
  const paneId = initial.activePaneId;
  initial.openInPane(paneId, from, "replace");
  initial.setSelection(paneId, [...paths], paths[0]);
  source = { stateKey: initial.stateKey, paneId, tabId: store.getState().panes[paneId].activeTabId!, dir: from };
  vi.clearAllMocks();
});
afterEach(() => { cleanup(); store.setState(initial); });

describe("菜单目标传输", () => {
  it("无目标字段的旧调用仍使用原窗格选择器", () => {
    renderHook(() => useMenuTransfer(true, undefined, openPicker, submit, reason));
    send();
    expect(openPicker).toHaveBeenCalledWith({ effect: "move", paths, sourcePaneId: source.paneId });
    expect(submit).not.toHaveBeenCalled();
  });

  it("单窗格可以选任意目录，取消或目录不可用都不提交", async () => {
    renderHook(() => useMenuTransfer(true, undefined, openPicker, submit, reason));
    vi.mocked(pickFolder).mockResolvedValueOnce({ status: "cancelled" })
      .mockResolvedValueOnce({ status: "invalid", reason: "denied", path: to })
      .mockResolvedValueOnce({ status: "ok", path: to });
    for (let i = 0; i < 3; i++) send({ kind: "folderPicker" });
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit).toHaveBeenCalledWith(paths, to, "move", undefined, expect.any(Function));
    expect(openPicker).not.toHaveBeenCalled();
  });

  it("目录选择器返回之前切换项目或选区，旧动作失效", async () => {
    renderHook(() => useMenuTransfer(true, undefined, openPicker, submit, reason));
    vi.mocked(pickFolder).mockResolvedValue({ status: "ok", path: to });
    send({ kind: "folderPicker" });
    initial.setStateKey("project:other");
    await Promise.resolve();
    expect(submit).not.toHaveBeenCalled();
    initial.setStateKey(source.stateKey);
    send({ kind: "folderPicker" });
    initial.clearSelection(source.paneId);
    await Promise.resolve();
    expect(submit).not.toHaveBeenCalled();
  });

  it("显式传输等待目录返回时选区切走又回来，旧请求仍失效", async () => {
    renderHook(() => useMenuTransfer(true, undefined, openPicker, submit, reason));
    let resolvePicker!: (result: { status: "ok"; path: string }) => void;
    vi.mocked(pickFolder).mockReturnValueOnce(new Promise((resolve) => { resolvePicker = resolve; }));
    send({ kind: "folderPicker" });
    expect(pickFolder).toHaveBeenCalledTimes(1);
    initial.clearSelection(source.paneId);
    initial.setSelection(source.paneId, [...paths], paths[0]);
    resolvePicker({ status: "ok", path: to });
    await Promise.resolve();
    expect(submit).not.toHaveBeenCalled();
  });

  it("不相关窗格导航时仍允许原目标确认", () => {
    const targetPaneId = initial.splitPane(source.paneId, "horizontal")!;
    const otherPaneId = initial.splitPane(targetPaneId, "vertical")!;
    initial.openInPane(targetPaneId, to, "replace");
    initial.openInPane(otherPaneId, "D:\\third", "replace");
    initial.setActivePane(source.paneId);
    const tabId = store.getState().panes[targetPaneId].activeTabId!;
    renderHook(() => useMenuTransfer(true, undefined, openPicker, submit, reason));

    send({ kind: "pane", paneId: targetPaneId, tabId, dir: to });
    const guard = submit.mock.calls[0][4]!;
    expect(guard()).toBe(true);
    const otherPath = () => {
      const pane = store.getState().panes[otherPaneId];
      return pane.tabs.find((tab) => tab.tabId === pane.activeTabId)?.path;
    };
    const before = otherPath();
    initial.navigate(otherPaneId, "back");
    expect(otherPath()).not.toBe(before);
    expect(store.getState().activePaneId).toBe(source.paneId);
    expect(guard()).toBe(true);
  });

  it("预演或冲突决策期间目标标签导航，固定旧路径并拒绝入队", () => {
    const paneId = initial.splitPane(source.paneId, "horizontal")!;
    initial.openInPane(paneId, to, "replace");
    initial.setActivePane(source.paneId);
    const tabId = store.getState().panes[paneId].activeTabId!;
    renderHook(() => useMenuTransfer(true, undefined, openPicker, submit, reason));
    const target = { kind: "pane" as const, paneId, tabId, dir: to };
    send(target);
    const guard = submit.mock.calls[0][4]!;
    expect(guard()).toBe(true);
    initial.openInPane(paneId, "D:\\other", "replace");
    expect(guard()).toBe(false);
    initial.openInPane(paneId, to, "replace");
    expect(guard()).toBe(false);
    initial.openInPane(paneId, "D:\\other", "replace");
    send(target);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][1]).toBe(to);
  });
});
