/** @vitest-environment jsdom */
// Actual tray panel DOM and original action contracts; no real Windows actions.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mock = vi.hoisted(() => ({
  list: vi.fn(),
  action: vi.fn(),
  toggle: vi.fn(),
  preview: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../lib/bridge", async original => ({
  ...await original<typeof import("../lib/bridge")>(),
  desktopShellTrayItems: mock.list,
  desktopShellTrayAction: mock.action,
  desktopShellTogglePanel: mock.toggle,
  desktopShellSetNativePreview: mock.preview,
  desktopShellRestoreNative: mock.restore,
}));

import TrayPanelList from "./panels/TrayPanelList";
import type { TrayItem, TrayItemsSnapshot } from "../lib/bridge";

const SHORTCUTS = [
  ["天气", "weather"], ["蓝牙设备", "bt"], ["系统资源", "sysmon"],
  ["网络与声音", "quick"], ["日历通知", "cal"], ["开始菜单", "menu"],
] as const;
const ITEMS: TrayItem[] = [
  { id: "lock", group: "system", label: "锁定", icon: "lock", confirm: false },
  { id: "explorer_tray:o:12:42,6:436c617368205665726765", group: "explorer", label: "Clash Verge", icon: "tray", confirm: false },
  { id: "taskdock_quit", group: "taskdock", label: "退出 Task Dock", icon: "power", confirm: true },
];
beforeEach(() => {
  mock.list.mockReset();
  for (const fn of [mock.action, mock.toggle, mock.preview, mock.restore]) {
    fn.mockReset(); fn.mockResolvedValue(undefined);
  }
});
afterEach(() => cleanup());

describe("托盘面板 R27 真实交互", () => {
  it("未返回时只显示一个紧凑读取状态，真实成功空列表才显示0项", async () => {
    let resolve!: (snapshot: TrayItemsSnapshot) => void;
    mock.list.mockImplementation(() => new Promise<TrayItemsSnapshot>(done => { resolve = done; }));
    render(<TrayPanelList />);
    const panel = screen.getByRole("dialog", { name: "托盘面板" });
    expect(within(panel).getByText("读取中…")).toBeTruthy();
    expect(within(panel).getAllByRole("status")).toHaveLength(1);
    expect(within(panel).getByRole("status").textContent).toBe("正在读取托盘项…");
    expect(within(panel).queryByText(/共s*0s*项/)).toBeNull();
    for (const heading of ["系统项", "Windows 托盘", "Task Dock"]) {
      expect(within(panel).queryByText(heading, { exact: true })).toBeNull();
    }
    for (const [label] of SHORTCUTS) expect(within(panel).getByRole("button", { name: label })).toBeTruthy();
    await act(async () => { resolve({ items: [], visible: "read", overflow: "read" }); });
    expect(within(panel).getByText("已读取 0 项 · 含 Windows 托盘")).toBeTruthy();
    expect(within(panel).getByRole("status").textContent).toBe("暂无托盘项");
    expect(within(panel).getAllByRole("status")).toHaveLength(1);
  });

  it("旧空数组覆盖未知，不冒充真实完整空列表", async () => {
    mock.list.mockResolvedValue([]);
    render(<TrayPanelList />);
    const panel = screen.getByRole("dialog", { name: "托盘面板" });
    expect(await within(panel).findByText(/Windows 托盘暂不可读取/)).toBeTruthy();
    expect(within(panel).queryByText("暂无托盘项")).toBeNull();
    expect(within(panel).getByRole("button", { name: "临时显示原生任务栏与托盘" })).toBeTruthy();
  });

  it("读取失败保留真实错误与兜底入口，不显示虚假空组或0", async () => {
    mock.list.mockRejectedValue(new Error("fixture: native read unavailable"));
    render(<TrayPanelList />);
    const panel = screen.getByRole("dialog", { name: "托盘面板" });
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toContain("托盘项读取失败");
    expect(alert.textContent).toContain("native read unavailable");
    expect(within(panel).getAllByRole("alert")).toHaveLength(1);
    expect(within(panel).getByText("读取失败")).toBeTruthy();
    expect(within(panel).queryByText(/共s*0s*项|暂无系统项|暂无 Task Dock 托盘项|未发现 Windows 托盘图标/)).toBeNull();
    expect(within(panel).queryByText("系统项")).toBeNull();
    expect(within(panel).queryByText("Task Dock", { exact: true })).toBeNull();
    expect(within(panel).getByRole("button", { name: "临时显示原生任务栏与托盘" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "切回原生任务栏（停用壳层）" })).toBeTruthy();
    expect(mock.action).not.toHaveBeenCalled();
  });

  it("Windows 应用图标在快捷功能上方，分隔线明确且未伪造应用图标身份", async () => {
    mock.list.mockResolvedValue({items: ITEMS, visible: "read", overflow: "unavailable"});
    render(<TrayPanelList />);
    const panel = screen.getByRole("dialog", { name: "托盘面板" });
    const app = await within(panel).findByRole("button", { name: "Clash Verge" });
    const grid = app.closest(".ds-tray-explorer-grid");
    const separator = within(panel).getByRole("separator", { name: "托盘应用与快捷功能分隔线" });
    const quick = within(panel).getByRole("button", { name: "天气" });
    expect(grid).toBeTruthy();
    expect(app.getAttribute("data-tip")).toBe("Clash Verge");
    expect(app.querySelector(".ds-tray-app-icon")?.getAttribute("style")).toBeNull();
    expect(app.querySelector(".ds-hi")).toBeNull();
    expect(app.compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(separator.compareDocumentPosition(quick) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(panel).getByText(/仅显示已读取的 Windows 托盘项/)).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "临时显示原生任务栏与托盘" })).toBeTruthy();
  });

  it("成功组、六入口、原托盘动作、取消/确认和原生预览均保留，控制条不在滚动体内", async () => {
    mock.list.mockResolvedValue({items: ITEMS, visible: "read", overflow: "read"});
    render(<TrayPanelList />);
    const panel = screen.getByRole("dialog", { name: "托盘面板" });
    await within(panel).findByText("Clash Verge");
    expect(within(panel).getByText("已读取 3 项 · 含 Windows 托盘")).toBeTruthy();
    for (const heading of ["系统项", "Windows 托盘 · 1", "Task Dock"]) expect(within(panel).getByText(heading)).toBeTruthy();
    const body = panel.querySelector(".ds-tray-panel-body");
    const footer = panel.querySelector(".ds-tray-panel-foot");
    expect(body?.parentElement).toBe(panel);
    expect(footer?.parentElement).toBe(panel);
    expect(body?.contains(footer)).toBe(false);
    expect(Number.parseFloat(panel.style.maxHeight)).toBeLessThanOrEqual(520);
    for (const [label, key] of SHORTCUTS) {
      const button = within(panel).getByRole("button", { name: label });
      expect(body?.contains(button)).toBe(true);
      fireEvent.click(button);
      expect(mock.toggle).toHaveBeenLastCalledWith(key);
    }
    fireEvent.click(within(panel).getByRole("button", { name: "锁定" }));
    await waitFor(() => expect(mock.action).toHaveBeenCalledWith("lock"));
    fireEvent.click(within(panel).getByRole("button", { name: "Clash Verge" }));
    await waitFor(() => expect(mock.action).toHaveBeenCalledWith("explorer_tray:o:12:42,6:436c617368205665726765"));
    const quit = within(panel).getByRole("button", { name: "退出 Task Dock" });
    fireEvent.click(quit);
    let confirm = screen.getByRole("dialog", { name: "确定要执行「退出 Task Dock」吗？" });
    expect(mock.action).not.toHaveBeenCalledWith("taskdock_quit");
    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
    expect(mock.action).not.toHaveBeenCalledWith("taskdock_quit");
    fireEvent.click(quit);
    confirm = screen.getByRole("dialog", { name: "确定要执行「退出 Task Dock」吗？" });
    fireEvent.click(within(confirm).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(mock.action).toHaveBeenCalledWith("taskdock_quit"));

    const restore = within(panel).getByRole("button", { name: "切回原生任务栏（停用壳层）" });
    expect(footer?.contains(restore)).toBe(true);
    fireEvent.click(restore);
    confirm = screen.getByRole("dialog", { name: "停用桌面壳层并切回 Windows 原生任务栏？" });
    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
    expect(mock.restore).not.toHaveBeenCalled();
    fireEvent.click(restore);
    confirm = screen.getByRole("dialog", { name: "停用桌面壳层并切回 Windows 原生任务栏？" });
    fireEvent.click(within(confirm).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(mock.restore).toHaveBeenCalledTimes(1));

    const preview = within(panel).getByRole("button", { name: "临时显示原生任务栏与托盘" });
    expect(footer?.contains(preview)).toBe(true);
    fireEvent.click(preview);
    await waitFor(() => expect(mock.preview).toHaveBeenCalledWith(true));
  });
});
