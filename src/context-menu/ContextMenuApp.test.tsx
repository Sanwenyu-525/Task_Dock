/**
 * @vitest-environment jsdom
 */
//! 液态玻璃菜单交互测试：结构渲染、勾选态同步、动作分发与键盘导航。
//! Tauri IPC（invoke / listen）打桩，业务断言只看调用参数与 DOM 状态。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

type InvokeArgs = Record<string, unknown>;
const invokeMock = vi.fn<(cmd: string, args?: InvokeArgs) => Promise<unknown>>();
const listenHandlers = new Map<string, (e: { payload?: unknown }) => void>();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: InvokeArgs) => invokeMock(cmd, args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: (e: { payload?: unknown }) => void) => {
    listenHandlers.set(event, cb);
    return Promise.resolve(() => listenHandlers.delete(event));
  },
}));

import ContextMenuApp from "./ContextMenuApp";

function settingsStub(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    theme: "system",
    mode: "full",
    material: "solid",
    visual_preset: "dream-gradient",
    autostart: false,
    snap_enabled: true,
    hotkey_enabled: true,
    snap_display_mode: "capsule",
    ...overrides,
  };
}

function snapshotOf(s: ReturnType<typeof settingsStub>) {
  return {
    mode: s.mode,
    theme: s.theme,
    autostart: s.autostart,
    visual_preset: s.visual_preset,
    snap_display_mode: s.snap_display_mode,
  };
}

/** 动作默认成功并回传最新快照（与后端 MenuActionResult 协议一致）。 */
let actionResult: { ok: boolean; error?: string; snapshot?: unknown } | null = null;

/** 触发后端「菜单即将显示」事件（默认按新协议：首帧 + seq=1）。 */
function fireShow(payload: Record<string, unknown> = { variant: "tray", seq: 1, first_show: true }) {
  listenHandlers.get("context-menu-show")?.({ payload });
}

function fitCallCount() {
  return invokeMock.mock.calls.filter(([cmd]) => cmd === "fit_context_menu").length;
}

function lastInvoke(cmd: string) {
  const calls = invokeMock.mock.calls.filter(([c]) => c === cmd);
  return calls[calls.length - 1];
}

beforeEach(() => {
  listenHandlers.clear();
  actionResult = null;
  invokeMock.mockReset();
  invokeMock.mockImplementation((cmd) => {
    if (cmd === "get_settings") return Promise.resolve(settingsStub());
    if (cmd === "context_menu_action") {
      return Promise.resolve(actionResult ?? { ok: true, snapshot: snapshotOf(settingsStub()) });
    }
    return Promise.resolve();
  });
});

afterEach(() => cleanup());

describe("渲染结构", () => {
  it("渲染五组标题与全部 14 个菜单项", async () => {
    const { container } = render(<ContextMenuApp />);
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    const groupLabels = ["常用操作", "界面形态", "吸附方式", "外观与系统", "退出操作"];
    for (const label of groupLabels) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    // 分组顺序与视觉顺序一致（键盘导航按同一展平顺序）
    expect(screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(
      groupLabels,
    );
    expect(container.querySelectorAll(".menu-sep")).toHaveLength(4);
    expect(screen.getAllByRole("menuitem")).toHaveLength(5); // 显示/隐藏 · 快速添加 · 快速捕获 · 打开完整工作台 · 退出
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(8); // 3 形态 + 2 吸附方式 + 3 主题
    expect(screen.getAllByRole("menuitemcheckbox")).toHaveLength(1); // 自启动
    // 14 个可交互项，没有多余的按钮混进菜单
    expect(container.querySelectorAll("button")).toHaveLength(14);
  });

  it("勾选态与设置快照同步（mode=compact / theme=dark / 自启动开）", async () => {
    invokeMock.mockImplementation((cmd) =>
      cmd === "get_settings"
        ? Promise.resolve(settingsStub({ mode: "compact", theme: "dark", autostart: true }))
        : Promise.resolve(),
    );
    fireShow();
    render(<ContextMenuApp />);
    await waitFor(() => expect(screen.getByRole("menuitemradio", { name: "紧凑模式（旧版兼容）" }).getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByRole("menuitemradio", { name: "深色主题" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "切换极简悬浮" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("menuitemcheckbox", { name: "开机自启动" }).getAttribute("aria-checked")).toBe("true");
  });

  it("收到 theme-changed 事件时勾选态实时更新（与主窗同步）", async () => {
    render(<ContextMenuApp />);
    await waitFor(() => expect(screen.getByRole("menuitemradio", { name: "跟随系统" }).getAttribute("aria-checked")).toBe("true"));
    listenHandlers.get("theme-changed")?.({ payload: "dark" });
    await waitFor(() => expect(screen.getByRole("menuitemradio", { name: "深色主题" }).getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByRole("menuitemradio", { name: "跟随系统" }).getAttribute("aria-checked")).toBe("false");
  });

  it("收到 snap-form-changed 事件时吸附方式勾选态实时更新", async () => {
    render(<ContextMenuApp />);
    await waitFor(() =>
      expect(screen.getByRole("menuitemradio", { name: "胶囊隐藏" }).getAttribute("aria-checked")).toBe("true"),
    );
    listenHandlers.get("snap-form-changed")?.({ payload: "full" });
    await waitFor(() =>
      expect(screen.getByRole("menuitemradio", { name: "完整面板" }).getAttribute("aria-checked")).toBe("true"),
    );
    expect(screen.getByRole("menuitemradio", { name: "胶囊隐藏" }).getAttribute("aria-checked")).toBe("false");
  });
});

describe("动作分发", () => {
  it("点击菜单项调用后端动作（退出）", async () => {
    const user = userEvent.setup();
    render(<ContextMenuApp />);
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    await user.click(screen.getByRole("menuitem", { name: "退出" }));
    expect(lastInvoke("context_menu_action")?.[1]).toEqual({ action: "quit" });
  });

  it("点击单选项调用带参数动作（mode:compact）", async () => {
    const user = userEvent.setup();
    render(<ContextMenuApp />);
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    await user.click(screen.getByRole("menuitemradio", { name: "紧凑模式（旧版兼容）" }));
    expect(lastInvoke("context_menu_action")?.[1]).toEqual({ action: "mode:compact" });
  });

  it("挂载即回传实测内容高度（首开前完成 fit，无跳动）", async () => {
    render(<ContextMenuApp />);
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    // 不触发 show 事件：挂载后 rAF 内就应回传高度
    await waitFor(() => expect(lastInvoke("fit_context_menu")).toBeTruthy());
    const args = lastInvoke("fit_context_menu")?.[1] as { height: number };
    expect(args).toHaveProperty("height");
    // 宽度是设计常量，不回传（避免测量回环漂移）
    expect(args).not.toHaveProperty("width");
  });

  it("动作成功时以返回快照渲染勾选态（不做乐观更新）", async () => {
    const user = userEvent.setup();
    // 点击「深色主题」：后端成功后返回 theme=dark 的快照
    actionResult = { ok: true, snapshot: { ...snapshotOf(settingsStub()), theme: "dark" } };
    render(<ContextMenuApp />);
    await screen.findByRole("menu");
    await user.click(screen.getByRole("menuitemradio", { name: "深色主题" }));
    await waitFor(() =>
      expect(screen.getByRole("menuitemradio", { name: "深色主题" }).getAttribute("aria-checked")).toBe("true"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("动作失败时显示行内反馈并回读权威快照（不虚假显示成功）", async () => {
    const user = userEvent.setup();
    // 后端主题持久化失败：ok=false + 当前真实快照（theme 仍是 system）
    actionResult = { ok: false, error: "切换主题失败：数据库错误", snapshot: snapshotOf(settingsStub()) };
    render(<ContextMenuApp />);
    await screen.findByRole("menu");
    await user.click(screen.getByRole("menuitemradio", { name: "深色主题" }));
    // 行内错误反馈出现
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("切换主题失败"));
    // 权威快照回读：勾选态不得虚假变化（跟随系统仍是勾选项）
    expect(screen.getByRole("menuitemradio", { name: "跟随系统" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "深色主题" }).getAttribute("aria-checked")).toBe("false");
  });

  it("IPC 异常（invoke reject）同样给出反馈并回读状态", async () => {
    const user = userEvent.setup();
    invokeMock.mockImplementation((cmd) => {
      if (cmd === "get_settings") return Promise.resolve(settingsStub());
      if (cmd === "context_menu_action") return Promise.reject(new Error("ipc down"));
      return Promise.resolve();
    });
    render(<ContextMenuApp />);
    await screen.findByRole("menu");
    await user.click(screen.getByRole("menuitem", { name: "退出" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("菜单命令未响应"));
  });

  it("动作在途时忽略重复点击/回车（同一命令只发一次）", async () => {
    const user = userEvent.setup();
    const deferred: { resolve?: (value: unknown) => void } = {};
    invokeMock.mockImplementation((cmd) => {
      if (cmd === "get_settings") return Promise.resolve(settingsStub());
      if (cmd === "context_menu_action") {
        return new Promise((resolve) => {
          deferred.resolve = resolve;
        });
      }
      return Promise.resolve();
    });
    render(<ContextMenuApp />);
    const menu = await screen.findByRole("menu");
    await user.click(screen.getByRole("menuitem", { name: "退出" }));
    await waitFor(() => expect(menu.getAttribute("aria-busy")).toBe("true"));

    // 事务未结束：再次点击/回车不得并发触发第二条命令
    await user.click(screen.getByRole("menuitem", { name: "退出" }));
    await user.keyboard("{Enter}");
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "context_menu_action"),
    ).toHaveLength(1);

    deferred.resolve?.({ ok: true, snapshot: snapshotOf(settingsStub()) });
    await waitFor(() => expect(menu.getAttribute("aria-busy")).toBeNull());
  });
});

describe("吸附方式", () => {
  it("默认/缺省快照勾选「胶囊隐藏」（老库无该字段也按后端默认展示）", async () => {
    invokeMock.mockImplementation((cmd) =>
      cmd === "get_settings"
        ? Promise.resolve({ ...settingsStub(), snap_display_mode: undefined })
        : Promise.resolve(),
    );
    render(<ContextMenuApp />);
    await waitFor(() =>
      expect(screen.getByRole("menuitemradio", { name: "胶囊隐藏" }).getAttribute("aria-checked")).toBe("true"),
    );
    expect(screen.getByRole("menuitemradio", { name: "完整面板" }).getAttribute("aria-checked")).toBe("false");
  });

  it("快照 snap_display_mode=full 时勾选「完整面板」", async () => {
    invokeMock.mockImplementation((cmd) =>
      cmd === "get_settings"
        ? Promise.resolve(settingsStub({ snap_display_mode: "full" }))
        : Promise.resolve(),
    );
    render(<ContextMenuApp />);
    await waitFor(() =>
      expect(screen.getByRole("menuitemradio", { name: "完整面板" }).getAttribute("aria-checked")).toBe("true"),
    );
    expect(screen.getByRole("menuitemradio", { name: "胶囊隐藏" }).getAttribute("aria-checked")).toBe("false");
  });

  it("点击「完整面板」调用 snap-form:full，成功快照回传后勾选态更新", async () => {
    const user = userEvent.setup();
    actionResult = {
      ok: true,
      snapshot: { ...snapshotOf(settingsStub()), snap_display_mode: "full" },
    };
    render(<ContextMenuApp />);
    await screen.findByRole("menu");
    await user.click(screen.getByRole("menuitemradio", { name: "完整面板" }));
    expect(lastInvoke("context_menu_action")?.[1]).toEqual({ action: "snap-form:full" });
    await waitFor(() =>
      expect(screen.getByRole("menuitemradio", { name: "完整面板" }).getAttribute("aria-checked")).toBe("true"),
    );
    expect(screen.getByRole("menuitemradio", { name: "胶囊隐藏" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("后端失败：行内反馈，权威快照仍勾选「胶囊隐藏」（不虚假勾选）", async () => {
    const user = userEvent.setup();
    actionResult = {
      ok: false,
      error: "切换吸附方式失败：数据库错误",
      snapshot: snapshotOf(settingsStub()),
    };
    render(<ContextMenuApp />);
    await screen.findByRole("menu");
    await user.click(screen.getByRole("menuitemradio", { name: "完整面板" }));
    expect(lastInvoke("context_menu_action")?.[1]).toEqual({ action: "snap-form:full" });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("切换吸附方式失败"));
    expect(screen.getByRole("menuitemradio", { name: "胶囊隐藏" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "完整面板" }).getAttribute("aria-checked")).toBe("false");
  });

  it("IPC 异常：反馈并回读权威快照，吸附组不残留乐观勾选", async () => {
    const user = userEvent.setup();
    invokeMock.mockImplementation((cmd) => {
      if (cmd === "get_settings") return Promise.resolve(settingsStub());
      if (cmd === "context_menu_action") return Promise.reject(new Error("ipc down"));
      return Promise.resolve();
    });
    render(<ContextMenuApp />);
    await screen.findByRole("menu");
    await user.click(screen.getByRole("menuitemradio", { name: "完整面板" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("菜单命令未响应"));
    expect(screen.getByRole("menuitemradio", { name: "胶囊隐藏" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "完整面板" }).getAttribute("aria-checked")).toBe("false");
  });
});

describe("键盘交互", () => {
  it("show 后初始焦点落在勾选项，↑↓ 移动，Enter 触发当前项", async () => {
    const user = userEvent.setup();
    invokeMock.mockImplementation((cmd) =>
      cmd === "get_settings"
        ? Promise.resolve(settingsStub({ mode: "compact", theme: "dark" }))
        : Promise.resolve(),
    );
    render(<ContextMenuApp />);
    const menu = await screen.findByRole("menu");
    fireShow();
    // 初始焦点：第一个勾选项 = 紧凑模式（快照 mode=compact，兼容项殿后）
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "紧凑模式（旧版兼容）" })),
    );
    // ↓ 移到下一项（下一组：吸附方式「胶囊隐藏」），Enter 触发
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "胶囊隐藏" })),
    );
    await user.keyboard("{Enter}");
    expect(lastInvoke("context_menu_action")?.[1]).toEqual({ action: "snap-form:capsule" });
    void menu;
  });

  it("键盘导航顺序：界面形态 → 吸附方式 → 外观与系统，Enter 触发吸附动作", async () => {
    const user = userEvent.setup();
    invokeMock.mockImplementation((cmd) =>
      cmd === "get_settings"
        ? Promise.resolve(
            settingsStub({ mode: "minimal", theme: "system", snap_display_mode: "capsule" }),
          )
        : Promise.resolve(),
    );
    render(<ContextMenuApp />);
    await screen.findByRole("menu");
    fireShow();
    // 初始焦点：第一个勾选项 = 切换极简悬浮（open-workbench 是一次性动作不参与勾选）
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "切换极简悬浮" })),
    );
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "紧凑模式（旧版兼容）" })),
    );
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "胶囊隐藏" })),
    );
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "完整面板" })),
    );
    await user.keyboard("{Enter}");
    expect(lastInvoke("context_menu_action")?.[1]).toEqual({ action: "snap-form:full" });
  });

  it("Escape 关闭菜单（调用 hide_context_menu）", async () => {
    const user = userEvent.setup();
    render(<ContextMenuApp />);
    await screen.findByRole("menu");
    fireShow();
    // 初始焦点落在勾选项（跟随系统 = menuitemradio）
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("role")?.startsWith("menuitem")).toBe(true),
    );
    await user.keyboard("{Escape}");
    expect(lastInvoke("hide_context_menu")).toBeTruthy();
  });
});

describe("入场动画去重（后端 first_show 权威）", () => {
  it("first_show=true 才重挂载一次并重新 fit（播放入场动画）", async () => {
    const { container } = render(<ContextMenuApp />);
    await screen.findByRole("menu");
    // 挂载即完成一次 fit（首开前收放窗口，避免先显示 620 高再缩小）
    await waitFor(() => expect(fitCallCount()).toBe(1));
    const before = container.querySelector(".liquid-context-menu");
    fireShow({ variant: "tray", seq: 1, first_show: true });
    // 重挂载：DOM 节点被替换（key=showTick），CSS 入场动画从头播放一次
    await waitFor(() =>
      expect(container.querySelector(".liquid-context-menu")).not.toBe(before),
    );
    // 重挂载后再测一次高度（窗口尺寸随内容更新）
    await waitFor(() => expect(fitCallCount()).toBe(2));
  });

  it("已显示时的重复请求（first_show=false）不重挂载、不重复 fit", async () => {
    const { container } = render(<ContextMenuApp />);
    await screen.findByRole("menu");
    fireShow({ variant: "tray", seq: 1, first_show: true });
    await waitFor(() => expect(fitCallCount()).toBe(2));
    const shown = container.querySelector(".liquid-context-menu");
    // 后端把第二次右键合并成「保持显示」：同节点保持，动画不重播
    fireShow({ variant: "tray", seq: 1, first_show: false });
    await waitFor(() =>
      expect(container.querySelector(".liquid-context-menu")).toBe(shown),
    );
    expect(fitCallCount()).toBe(2);
  });

  it("同一 seq 的首帧事件被重复投递只播一次动画", async () => {
    const { container } = render(<ContextMenuApp />);
    await screen.findByRole("menu");
    fireShow({ variant: "tray", seq: 1, first_show: true });
    await waitFor(() => expect(fitCallCount()).toBe(2));
    const once = container.querySelector(".liquid-context-menu");
    // 同一帧事件被重复投递（例如监听器重复注册）：seq 未变 → 不重放
    fireShow({ variant: "tray", seq: 1, first_show: true });
    await waitFor(() => expect(container.querySelector(".liquid-context-menu")).toBe(once));
    expect(fitCallCount()).toBe(2);
  });

  it("关闭后再次打开（seq 递增）重新播放动画", async () => {
    const { container } = render(<ContextMenuApp />);
    await screen.findByRole("menu");
    fireShow({ variant: "tray", seq: 1, first_show: true });
    await waitFor(() => expect(fitCallCount()).toBe(2));
    const firstOpening = container.querySelector(".liquid-context-menu");
    // 已显示时的重复请求不重放
    fireShow({ variant: "tray", seq: 1, first_show: false });
    // 关闭后重新右键：后端给出新的 seq 且 first_show=true → 重新挂载播放
    fireShow({ variant: "tray", seq: 2, first_show: true });
    await waitFor(() =>
      expect(container.querySelector(".liquid-context-menu")).not.toBe(firstOpening),
    );
    await waitFor(() => expect(fitCallCount()).toBe(3));
  });

  it("已显示但切换变体（first_show=false）只换条目，不重挂载", async () => {
    const { container } = render(<ContextMenuApp />);
    await screen.findByRole("menu");
    fireShow({ variant: "tray", seq: 1, first_show: true });
    await waitFor(() => expect(fitCallCount()).toBe(2));
    const shown = container.querySelector(".liquid-context-menu");
    // 标签菜单（与托盘共用同一窗口）：条目切到三项，但不重播动画
    fireShow({ variant: "tab", seq: 2, first_show: false });
    await waitFor(() => expect(screen.getAllByRole("menuitem")).toHaveLength(3));
    expect(container.querySelector(".liquid-context-menu")).toBe(shown);
    expect(fitCallCount()).toBe(2);
  });
});
