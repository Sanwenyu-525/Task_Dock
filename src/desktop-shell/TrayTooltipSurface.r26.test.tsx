/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const wire = vi.hoisted(() => ({ post: vi.fn(), subscribe: vi.fn() }));
vi.mock("../lib/errors", async original => ({ ...await original<typeof import("../lib/errors")>(), invokeCommand: wire.post }));
vi.mock("@tauri-apps/api/event", async original => ({ ...await original<typeof import("@tauri-apps/api/event")>(), listen: wire.subscribe }));
vi.mock("./useShellTheme", () => ({ useShellTheme: () => {} }));
import TrayTooltipSurface from "./TrayTooltipSurface";
import { latestTrayTooltip, trayTipSpec, type TrayTipSnapshot } from "./trayTooltipTransport";

const empty: TrayTipSnapshot = { epoch: 1, seq: 0, active: true, spec: null };
let notify: (event: { payload: TrayTipSnapshot }) => void;
beforeEach(() => {
  wire.post.mockReset(); wire.subscribe.mockReset();
  wire.post.mockResolvedValue(empty);
  wire.subscribe.mockImplementation(async (_name, handler) => { notify=handler; return () => {}; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains("ds-island-tip") ? 150 : 500;
    const height = 30;
    return { width, height, left:0, top:0, right:width, bottom:height, x:0, y:0, toJSON:()=>({}) } as DOMRect;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("独立surface先实测，不消费迟到spec，原生复位时清除提示", async () => {
  render(<TrayTooltipSurface />);
  await waitFor(() => expect(wire.post).toHaveBeenCalledWith("desktop_shell_tray_tooltip", { request: { action: "surfaceReady" } }));
  const current = { ...empty, seq: 2, spec: { text: "当前提示", anchorRight: 100, above: 46 } };
  act(() => notify({ payload: current }));
  const tip = screen.getByRole("tooltip");
  expect(tip.textContent).toBe("当前提示");
  expect(tip.style.visibility).toBe("visible");
  expect(tip.style.bottom).toBe("46px");
  await waitFor(() => expect(wire.post).toHaveBeenCalledWith("desktop_shell_tray_tooltip", {
    request: { action: "layoutReady", epoch: 1, seq: 2 },
  }));
  act(() => notify({ payload: { ...current, seq: 1, spec: { ...current.spec, text: "旧提示" } } }));
  expect(screen.getByRole("tooltip").textContent).toBe("当前提示");
  act(() => notify({ payload: { epoch: 2, seq: 0, active: false, spec: null } }));
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => notify({ payload: current }));
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("右锚点转换与原生epoch/seq排序不依赖浮层固定舞台宽", () => {
  expect(trayTipSpec({ text: "音量", anchorDx: 100, above: 60 }, 432)).toEqual({
    text: "音量", anchorRight: 116, above: 60,
  });
  const next = { ...empty, epoch: 2 };
  expect(latestTrayTooltip(next, { ...empty, seq: 99 })).toBe(next);
});

it("退出/预览期间旧hover和旧layout响应不能重新挂载提示，恢复后仅新epoch可显示", async () => {
  render(<TrayTooltipSurface />);
  await waitFor(() => expect(wire.post).toHaveBeenCalledWith("desktop_shell_tray_tooltip", { request: { action: "surfaceReady" } }));
  const oldTip = { ...empty, seq: 9, spec: { text: "退出前", anchorRight: 25, above: 60 } };
  act(() => notify({ payload: oldTip }));
  expect(screen.getByRole("tooltip").textContent).toBe("退出前");
  act(() => notify({ payload: { epoch: 2, seq: 0, active: false, spec: null } }));
  expect(screen.queryByRole("tooltip")).toBeNull();
  // A delayed hover event cannot restore disabled content, even with a larger seq.
  act(() => notify({ payload: { ...oldTip, seq: 20 } }));
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => notify({ payload: { epoch: 3, seq: 0, active: true, spec: null } }));
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => notify({ payload: { ...oldTip, seq: 21 } }));
  expect(screen.queryByRole("tooltip")).toBeNull();
  const fresh = { ...oldTip, epoch: 3, seq: 1, spec: { ...oldTip.spec, text: "恢复后新提示" } };
  act(() => notify({ payload: fresh }));
  expect(screen.getByRole("tooltip").textContent).toBe("恢复后新提示");
  await waitFor(() => expect(wire.post).toHaveBeenCalledWith("desktop_shell_tray_tooltip", {
    request: { action: "layoutReady", epoch: 3, seq: 1 },
  }));
});
