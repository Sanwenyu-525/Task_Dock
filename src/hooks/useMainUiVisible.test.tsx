/**
 * @vitest-environment jsdom
 */
//! useMainUiVisible / useFullViewVisible：页面活跃状态派生的契约测试。
//!
//! 这两个钩子是「导航显隐与资源生命周期」的消费者门控判据：
//! - 停靠胶囊期（display:none + inert）主界面不可见；
//! - docked-full 是完整面板停靠态，主界面仍完整可见；
//! - useFullViewVisible 还要求 mode=full（DeferredView 保活下其他模式的
//!   FullView 子树仍是挂载态，但不可见）。
//! 只从既有 store 派生：断言相位/模式矩阵，不引入新状态源。

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

import { useEdgeSnapStore } from "../store/useEdgeSnapStore";
import { useSettingsStore } from "../store/useSettingsStore";
import {
  isMainUiVisible,
  isFullViewVisible,
  useFullViewVisible,
  useMainUiVisible,
} from "./useMainUiVisible";
import {
  WorkbenchPageActiveContext,
  __resetWindowHostForTests,
  setWindowHostRole,
} from "../lib/windowHost";

describe("useMainUiVisible / useFullViewVisible", () => {
  beforeEach(() => {
    useEdgeSnapStore.setState({ phase: "free", dockedEdge: null });
    useSettingsStore.setState({ settings: null });
    __resetWindowHostForTests();
  });
  afterEach(() => {
    cleanup();
    __resetWindowHostForTests();
  });

  it("后台主窗不再承载完整页面，旧模式/停靠状态都不能激活页面消费者", () => {
    const main = renderHook(() => useMainUiVisible());
    const full = renderHook(() => useFullViewVisible());
    for (const phase of ["free", "docked-full", "docked-revealed"] as const) {
      act(() => useEdgeSnapStore.setState({ phase }));
      expect(main.result.current).toBe(false);
      expect(full.result.current).toBe(false);
      expect(isFullViewVisible()).toBe(false);
      expect(isMainUiVisible()).toBe(false);
    }
  });

  it("工作台宿主：主窗口模式/停靠相位不再影响页面可见性", () => {
    setWindowHostRole("workbench");
    act(() => {
      useSettingsStore.setState({ settings: { mode: "minimal" } as never });
      useEdgeSnapStore.setState({ phase: "docked-hidden" });
    });
    expect(isMainUiVisible()).toBe(true);
    expect(isFullViewVisible()).toBe(true);
    const main = renderHook(() => useMainUiVisible());
    expect(main.result.current).toBe(true);
    const full = renderHook(() => useFullViewVisible());
    expect(full.result.current).toBe(true);
  });

  it("工作台内隐藏路由（已访问但被切换走）按页面活跃上下文暂停消费者", () => {
    setWindowHostRole("workbench");
    const hidden = renderHook(() => useFullViewVisible(), {
      wrapper: ({ children }) => (
        <WorkbenchPageActiveContext.Provider value={false}>
          {children}
        </WorkbenchPageActiveContext.Provider>
      ),
    });
    expect(hidden.result.current).toBe(false);
    const shown = renderHook(() => useMainUiVisible(), {
      wrapper: ({ children }) => (
        <WorkbenchPageActiveContext.Provider value={true}>
          {children}
        </WorkbenchPageActiveContext.Provider>
      ),
    });
    expect(shown.result.current).toBe(true);
  });
});
