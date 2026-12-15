// @vitest-environment jsdom
//! 工作台透视的档位映射、DOM 挂点、原生磨砂与首帧提示契约（2026-12-15 三审）。
//!
//! 只测前端可独立验证的部分：
//! - 档位归一化与单调性（越深越透，且卡片面永远比窗口底实）；
//! - `html[data-see-through*]` 的写入/清除（alpha 数值归 CSS，JS 只写语义属性）；
//! - 原生磨砂的调用时机：只在「开启 + 最大化」时挂，失败或非最大化一律不挂；
//! - localStorage 首帧提示的往返与损坏兜底；写库入参与失败提示。
//!
//! 真实 Acrylic 合成由真机验收覆盖，jsdom 只验证调用契约。

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const backdrop = vi.hoisted(() => vi.fn(async (_enabled: boolean, _theme: string) => true));
vi.mock("../lib/bridge/system", () => ({ applySeeThroughBackdrop: backdrop }));

import { useSettingsStore } from "../store/useSettingsStore";
import { useUiStore } from "../store/useUiStore";
import {
  DEFAULT_SEE_THROUGH_LEVEL,
  SEE_THROUGH_HINT_KEY,
  applySeeThroughToDocument,
  readSeeThroughHint,
  resolveSeeThroughLevel,
  seeThroughSurfaceAlpha,
  useSeeThroughDocument,
  useWorkbenchSeeThrough,
  writeSeeThroughHint,
} from "./useWorkbenchSeeThrough";

const update = vi.fn();

function seedSettings(patch: Record<string, unknown> = {}) {
  useSettingsStore.setState({
    settings: {
      theme: "system",
      visual_preset: "frosted",
      workbench_see_through_enabled: false,
      workbench_see_through_level: "medium",
      ...patch,
    } as never,
    update: update as never,
  });
}

function setMaximized(value: boolean) {
  document.documentElement.dataset.windowMaximized = value ? "true" : "false";
}

beforeEach(() => {
  update.mockReset();
  update.mockResolvedValue(undefined);
  backdrop.mockReset();
  backdrop.mockResolvedValue(true);
  localStorage.clear();
  useUiStore.setState({ toasts: [], toast: null } as never);
  document.documentElement.removeAttribute("data-see-through");
  document.documentElement.removeAttribute("data-see-through-level");
  document.documentElement.removeAttribute("data-see-through-blur");
  document.documentElement.dataset.theme = "light";
  delete document.documentElement.dataset.windowMaximized;
});

afterEach(cleanup);

describe("档位表", () => {
  it("三档都是「窗口底更透、卡片面更实」，缺省档与 Rust 默认值一致", () => {
    const soft = seeThroughSurfaceAlpha("soft");
    const medium = seeThroughSurfaceAlpha("medium");
    const deep = seeThroughSurfaceAlpha("deep");

    // 越深越透：窗口底与卡片面都必须单调下降。
    expect(soft.app).toBeGreaterThan(medium.app);
    expect(medium.app).toBeGreaterThan(deep.app);
    expect(soft.card).toBeGreaterThan(medium.card);
    expect(medium.card).toBeGreaterThan(deep.card);
    // 面必须够实：三审的教训是卡片太透会让后面的文字压上来。
    for (const level of [soft, medium, deep]) {
      expect(level.card).toBeGreaterThan(level.app);
      expect(level.card).toBeGreaterThanOrEqual(0.8);
      expect(level.app).toBeGreaterThan(0);
    }
    expect(DEFAULT_SEE_THROUGH_LEVEL).toBe("medium");
  });

  it("未知/损坏档位回退 medium，不返回 undefined", () => {
    expect(resolveSeeThroughLevel("deep")).toBe("deep");
    expect(resolveSeeThroughLevel("soft")).toBe("soft");
    for (const bad of [undefined, null, "", "ultra", 55, {}]) {
      expect(resolveSeeThroughLevel(bad)).toBe("medium");
    }
    expect(seeThroughSurfaceAlpha("ultra" as never)).toEqual(seeThroughSurfaceAlpha("medium"));
  });
});

describe("DOM 挂点", () => {
  it("开启时只写语义属性（档位归 CSS），关闭时连模糊标记一起清掉", () => {
    applySeeThroughToDocument(true, "deep");
    const root = document.documentElement;
    expect(root.getAttribute("data-see-through")).toBe("true");
    expect(root.getAttribute("data-see-through-level")).toBe("deep");
    // alpha 数值改由 CSS 按「档位 × 是否原生模糊」给，JS 不再写内联变量。
    expect(root.style.getPropertyValue("--wb-see-through-app")).toBe("");
    expect(root.style.getPropertyValue("--wb-see-through-card")).toBe("");

    root.setAttribute("data-see-through-blur", "true");
    applySeeThroughToDocument(false, "deep");
    expect(root.hasAttribute("data-see-through")).toBe(false);
    expect(root.hasAttribute("data-see-through-level")).toBe(false);
    expect(root.hasAttribute("data-see-through-blur")).toBe(false);
  });
});

describe("首帧提示", () => {
  it("写进去再读出来是同一份状态", () => {
    writeSeeThroughHint({ enabled: true, level: "soft" });
    expect(readSeeThroughHint()).toEqual({ enabled: true, level: "soft" });
    expect(localStorage.getItem(SEE_THROUGH_HINT_KEY)).toContain("soft");
  });

  it("缺失/损坏/非法档位都安全兜底", () => {
    expect(readSeeThroughHint()).toBeNull();
    localStorage.setItem(SEE_THROUGH_HINT_KEY, "{not json");
    expect(readSeeThroughHint()).toBeNull();
    localStorage.setItem(SEE_THROUGH_HINT_KEY, JSON.stringify({ enabled: 1, level: "ultra" }));
    expect(readSeeThroughHint()).toEqual({ enabled: false, level: "medium" });
  });

  it("设置到达后按真值打属性并回写提示", async () => {
    seedSettings({ workbench_see_through_enabled: true, workbench_see_through_level: "soft" });
    renderHook(() => useSeeThroughDocument());

    await waitFor(() =>
      expect(document.documentElement.getAttribute("data-see-through")).toBe("true"),
    );
    expect(document.documentElement.getAttribute("data-see-through-level")).toBe("soft");
    expect(readSeeThroughHint()).toEqual({ enabled: true, level: "soft" });
  });

  it("设置尚未到达时不写提示（避免把默认关闭当成用户选择）", () => {
    useSettingsStore.setState({ settings: null, update: update as never });
    renderHook(() => useSeeThroughDocument());

    expect(document.documentElement.hasAttribute("data-see-through")).toBe(false);
    expect(readSeeThroughHint()).toBeNull();
  });
});

describe("原生磨砂（Acrylic）", () => {
  it("最大化 + 开启时才挂，成功后标记 blur=true", async () => {
    setMaximized(true);
    seedSettings({ workbench_see_through_enabled: true });
    renderHook(() => useSeeThroughDocument());

    await waitFor(() =>
      expect(document.documentElement.getAttribute("data-see-through-blur")).toBe("true"),
    );
    // 先按不可用渲染，拿到原生结果再升级：宁可慢半拍也不让裸文字先透上来。
    expect(backdrop).toHaveBeenCalledWith(true, "light");
  });

  it("非最大化不挂原生磨砂（DWM 会越过圆角画方形模糊）", async () => {
    setMaximized(false);
    seedSettings({ workbench_see_through_enabled: true });
    renderHook(() => useSeeThroughDocument());

    await waitFor(() => expect(backdrop).toHaveBeenCalled());
    expect(backdrop).toHaveBeenLastCalledWith(false, "light");
    expect(document.documentElement.getAttribute("data-see-through-blur")).toBe("false");
  });

  it("原生调用失败时退到兜底档（blur=false）", async () => {
    setMaximized(true);
    backdrop.mockResolvedValue(false);
    seedSettings({ workbench_see_through_enabled: true });
    renderHook(() => useSeeThroughDocument());

    await waitFor(() => expect(backdrop).toHaveBeenCalledWith(true, "light"));
    await waitFor(() =>
      expect(document.documentElement.getAttribute("data-see-through-blur")).toBe("false"),
    );
  });

  it("关闭透视时清理原生层", async () => {
    seedSettings({ workbench_see_through_enabled: false });
    renderHook(() => useSeeThroughDocument());

    await waitFor(() => expect(backdrop).toHaveBeenCalledWith(false, "light"));
    expect(document.documentElement.getAttribute("data-see-through-blur")).toBe("false");
  });

  it("深色主题下发给原生层的是 dark（tint 不同）", async () => {
    setMaximized(true);
    document.documentElement.dataset.theme = "dark";
    seedSettings({ workbench_see_through_enabled: true });
    renderHook(() => useSeeThroughDocument());

    await waitFor(() => expect(backdrop).toHaveBeenCalledWith(true, "dark"));
  });
});

describe("写入管道", () => {
  it("未开启时点开关写 enabled=true，文案为「开启透视」", async () => {
    seedSettings();
    const { result } = renderHook(() => useWorkbenchSeeThrough());
    expect(result.current.label).toBe("开启透视（窗口半透明）");

    await result.current.toggle();
    expect(update).toHaveBeenCalledWith({ workbench_see_through_enabled: true });
  });

  it("已开启时点开关写 enabled=false，文案为「退出透视」", async () => {
    seedSettings({ workbench_see_through_enabled: true });
    const { result } = renderHook(() => useWorkbenchSeeThrough());
    expect(result.current.label).toBe("退出透视（恢复不透明）");

    await result.current.toggle();
    expect(update).toHaveBeenCalledWith({ workbench_see_through_enabled: false });
  });

  it("选档位同时打开开关（用户挑档位就是要看透视）", async () => {
    seedSettings();
    const { result } = renderHook(() => useWorkbenchSeeThrough());

    await result.current.selectLevel("deep");
    expect(update).toHaveBeenCalledWith({
      workbench_see_through_level: "deep",
      workbench_see_through_enabled: true,
    });
  });

  it("写库失败弹真实原因，不静默", async () => {
    seedSettings();
    update.mockRejectedValueOnce(new Error("disk full"));
    const { result } = renderHook(() => useWorkbenchSeeThrough());

    await result.current.toggle();

    await waitFor(() => expect(useUiStore.getState().toasts).toHaveLength(1));
    expect(useUiStore.getState().toasts[0]?.message).toContain("disk full");
    expect(useUiStore.getState().toasts[0]?.kind).toBe("error");
  });
});