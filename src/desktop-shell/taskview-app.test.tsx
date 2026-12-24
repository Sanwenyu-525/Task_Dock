/**
 * @vitest-environment jsdom
 */
//! 任务视图页面：加载成功/空态/失败重试、点击激活并收起、悬停关闭刷新、Esc 收起、键盘导航。

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TaskViewApp from "./TaskViewApp";

const state = vi.hoisted(() => ({
  windows: vi.fn(),
  activate: vi.fn(async () => undefined),
  closeWindow: vi.fn(async () => undefined),
  closeTaskView: vi.fn(async () => undefined),
  desktopAction: vi.fn(async () => undefined),
  moveToNextDesktop: vi.fn(async () => undefined),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    getSettings: vi.fn(async () => ({ theme: "dark", visual_preset: "frosted" })),
    onSettingsChanged: vi.fn(async () => () => {}),
    desktopShellTaskviewWindows: state.windows,
    desktopShellTaskviewActivate: state.activate,
    desktopShellTaskviewCloseWindow: state.closeWindow,
    desktopShellCloseTaskView: state.closeTaskView,
    desktopShellTaskviewDesktopAction: state.desktopAction,
    desktopShellTaskviewMoveWindowToNextDesktop: state.moveToNextDesktop,
  };
});

const sample = [
  {
    hwnd: 101,
    title: "记事本",
    app_name: "记事本",
    exe_path: "C:\\Windows\\notepad.exe",
    is_foreground: true,
    is_minimized: false,
    thumbnail_data_url: "data:image/png;base64,aaa",
  },
  {
    hwnd: 102,
    title: "VS Code",
    app_name: "Visual Studio Code",
    exe_path: "C:\\Program Files\\Code.exe",
    is_foreground: false,
    is_minimized: true,
    thumbnail_data_url: null,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  state.windows.mockResolvedValue(sample);
});

afterEach(cleanup);

describe("TaskViewApp", () => {
  it("loads and renders real window cards with title and app name", async () => {
    const user = userEvent.setup();
    render(<TaskViewApp />);

    await waitFor(() => expect(screen.getByLabelText("记事本")).toBeTruthy());
    expect(screen.getByLabelText("VS Code")).toBeTruthy();
    expect(screen.getByText("Visual Studio Code")).toBeTruthy();
    expect(state.windows).toHaveBeenCalledTimes(1);
    void user;
  });

  it("activates the clicked window and closes the task view", async () => {
    const user = userEvent.setup();
    render(<TaskViewApp />);

    await waitFor(() => expect(screen.getByLabelText("记事本")).toBeTruthy());
    await user.click(screen.getByLabelText("记事本"));

    await waitFor(() => expect(state.activate).toHaveBeenCalledWith(101));
    await waitFor(() => expect(state.closeTaskView).toHaveBeenCalled());
  });

  it("closes the hovered window and refreshes the list", async () => {
    const user = userEvent.setup();
    render(<TaskViewApp />);

    await waitFor(() => expect(screen.getByLabelText("VS Code")).toBeTruthy());
    const closeButtons = screen.getAllByRole("button", { name: "关闭窗口" });
    await user.click(closeButtons[1]);

    await waitFor(() => expect(state.closeWindow).toHaveBeenCalledWith(102));
    expect(state.windows).toHaveBeenCalledTimes(2);
  });

  it("shows the empty state when there are no switchable windows", async () => {
    state.windows.mockResolvedValue([]);
    render(<TaskViewApp />);

    await waitFor(() => expect(screen.getByText("没有可切换的窗口")).toBeTruthy());
  });

  it("switches virtual desktops with ← / → when the current desktop has no windows", async () => {
    state.windows.mockResolvedValue([]);
    const user = userEvent.setup();
    render(<TaskViewApp />);
    await waitFor(() => expect(screen.getByText("没有可切换的窗口")).toBeTruthy());

    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(state.desktopAction).toHaveBeenCalledWith("next"));
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(state.desktopAction).toHaveBeenCalledWith("prev"));
    expect(state.activate).not.toHaveBeenCalled();
    expect(state.closeTaskView).not.toHaveBeenCalled();
  });

  it("retries after a load failure and recovers on success", async () => {
    state.windows
      .mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValueOnce(sample);
    const user = userEvent.setup();
    render(<TaskViewApp />);

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "重试" }));

    await waitFor(() => expect(screen.getByLabelText("记事本")).toBeTruthy());
    expect(state.windows).toHaveBeenCalledTimes(2);
  });

  it("closes the task view on Escape", async () => {
    const user = userEvent.setup();
    render(<TaskViewApp />);
    await waitFor(() => expect(screen.getByLabelText("记事本")).toBeTruthy());

    await user.keyboard("{Escape}");
    await waitFor(() => expect(state.closeTaskView).toHaveBeenCalled());
  });

  it("navigates with arrow keys and activates the highlighted card on Enter", async () => {
    const user = userEvent.setup();
    render(<TaskViewApp />);
    await waitFor(() => expect(screen.getByLabelText("记事本")).toBeTruthy());

    const dialog = screen.getByRole("dialog");
    await user.click(dialog);
    await user.keyboard("{ArrowRight}");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(state.activate).toHaveBeenCalledWith(102));
    await waitFor(() => expect(state.closeTaskView).toHaveBeenCalled());
  });

  it("forwards virtual desktop actions without activating cards on toolbar Enter", async () => {
    const user = userEvent.setup();
    render(<TaskViewApp />);
    await waitFor(() => expect(screen.getByLabelText("记事本")).toBeTruthy());

    await user.click(screen.getByTestId("taskview-desktop-next"));
    await waitFor(() => expect(state.desktopAction).toHaveBeenCalledWith("next"));
    expect(state.activate).not.toHaveBeenCalled();

    const prev = screen.getByTestId("taskview-desktop-prev");
    prev.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(state.desktopAction).toHaveBeenCalledWith("prev"));
    expect(state.activate).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("taskview-desktop-new"));
    await waitFor(() => expect(state.desktopAction).toHaveBeenCalledWith("new"));
    await user.click(screen.getByTestId("taskview-desktop-close"));
    await waitFor(() => expect(state.desktopAction).toHaveBeenCalledWith("close_current"));
  });

  it("keeps the task view open and reports errors from virtual desktop actions", async () => {
    state.desktopAction.mockRejectedValueOnce(new Error("快捷键失败"));
    const user = userEvent.setup();
    render(<TaskViewApp />);
    await waitFor(() => expect(screen.getByLabelText("记事本")).toBeTruthy());

    await user.click(screen.getByTestId("taskview-desktop-new"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("快捷键失败"));
    expect(screen.getByLabelText("记事本")).toBeTruthy();
  });

  it("moves a window to the next desktop, refreshes the list and does not activate it", async () => {
    const user = userEvent.setup();
    render(<TaskViewApp />);
    await waitFor(() => expect(screen.getByLabelText("记事本")).toBeTruthy());

    state.windows.mockResolvedValueOnce([sample[1]]);
    await user.click(screen.getByTestId("taskview-move-next-101"));
    await waitFor(() => expect(state.moveToNextDesktop).toHaveBeenCalledWith(101));
    await waitFor(() => expect(state.windows).toHaveBeenCalledTimes(2));
    expect(state.activate).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("记事本")).toBeNull();
  });

  it("keeps the window and reports a failed move to the next desktop", async () => {
    state.moveToNextDesktop.mockRejectedValueOnce(new Error("当前只有一个虚拟桌面"));
    const user = userEvent.setup();
    render(<TaskViewApp />);
    await waitFor(() => expect(screen.getByLabelText("记事本")).toBeTruthy());

    await user.click(screen.getByTestId("taskview-move-next-101"));
    await waitFor(() =>
      expect(screen.getByTestId("taskview-move-error").textContent).toContain("当前只有一个虚拟桌面"),
    );
    expect(screen.getByLabelText("记事本")).toBeTruthy();
    expect(state.windows).toHaveBeenCalledTimes(1);
  });
});
