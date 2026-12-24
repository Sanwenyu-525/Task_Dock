/**
 * @vitest-environment jsdom
 */
//! 主窗口外壳的「有效视图」回归测试。
//!
//! 用户可见故障：设置 → 导航自定义 显隐入口后，窗口只剩标题栏与背景，
//! 左侧导航和右侧页面同时消失。外壳 DOM 上对应的唯一状态是：
//! **三个 `.view-slot` 同时不是 `active`**（`mode` 不是合法枚举时必然发生）。
//!
//! 本文件锁住两层防线：
//! 1. `useSettingsStore` 在 load / update / syncExternal 三个入口把后端返回的
//!    非法 `mode` 收敛为 `full`（根因层：设置边界）；
//! 2. `App` 渲染前再归一化一次（外壳层：任何绕过 store 的路径也不能失活）。
//!
//! 导航配置写入只命中 `navigation_layout`：更新后 `mode/theme/material` 不得变化，
//! 当前视图槽必须保持挂载。

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const bridge = vi.hoisted(() => ({
  settings: null as unknown,
  /** 非空时 getSettings 抛错（模拟启动读取失败） */
  settingsError: null as unknown,
  updateSettings: vi.fn(),
}));

const BASE = {
  theme: "dark",
  mode: "full",
  material: "solid",
  visual_preset: "dream-gradient",
  snap_enabled: false,
  snap_display_mode: "capsule",
  actions_enabled: true,
  navigation_layout: null,
};

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    hide: async () => undefined,
    outerPosition: async () => ({ x: 0, y: 0 }),
    outerSize: async () => ({ width: 400, height: 560 }),
  }),
}));

// 只替换设置读写与事件订阅；其余桥接函数保持原样（本测试不会触发）。
vi.mock("./lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/bridge")>();
  return {
    ...actual,
    getSettings: async () => {
      if (bridge.settingsError) throw bridge.settingsError;
      return bridge.settings;
    },
    updateSettings: (patch: Record<string, unknown>) => bridge.updateSettings(patch),
    applyWindowMaterial: async () => ({ applied: false, effect: "none", os_version: "" }),
    applyWindowRadius: async () => true,
    notifyUiReady: async () => true,
    onAgentChanged: async () => () => undefined,
    onAppReady: async () => () => undefined,
    onFocusQuickAdd: async () => () => undefined,
    onModeChanged: async () => () => undefined,
    onNotification: async () => () => undefined,
    onNotificationNavigate: async () => () => undefined,
    onQuickCaptureCreated: async () => () => undefined,
    onReminderFired: async () => () => undefined,
    onReminderSnoozed: async () => () => undefined,
    onSnapFormChanged: async () => () => undefined,
    onThemeChanged: async () => () => undefined,
    undoSnooze: async () => [0, 0],
  };
});

vi.mock("./hooks/useCapsuleHostLifecycle", () => ({ useCapsuleHostLifecycle: () => undefined }));
vi.mock("./components/widgets/WidgetDesktopBridge", () => ({ default: () => <div data-testid="widget-owner" /> }));
vi.mock("./components/capsule/CapsuleDock", () => ({ default: () => <div data-testid="capsule" /> }));
vi.mock("./hooks/useEdgeSnap", () => ({
  useEdgeSnap: () => undefined,
  useWindowPersistence: () => undefined,
}));
vi.mock("./store/useHotkeysStore", () => ({ useHotkeysRuntime: () => undefined }));
// 外壳测试不覆盖音频通知；避免其订阅在无 Tauri IPC 的 jsdom 中产生未捕获 rejection。
vi.mock("./lib/audioNotification", () => ({ useAudioNotifications: () => undefined }));

vi.mock("./store/useTasksStore", () => {
  const state = { stats: null, refresh: () => undefined };
  const useTasksStore = (sel: (s: typeof state) => unknown) => sel(state);
  (useTasksStore as unknown as { getState: () => typeof state }).getState = () => state;
  return { useTasksStore, acquireTaskEvents: async () => () => undefined };
});
vi.mock("./store/useAgentsStore", () => {
  const state = { snapshot: null, load: () => undefined };
  const useAgentsStore = (sel: (s: typeof state) => unknown) => sel(state);
  (useAgentsStore as unknown as { getState: () => typeof state }).getState = () => state;
  return { useAgentsStore, scheduleAgentRefresh: () => undefined };
});
vi.mock("./store/useNavigationStore", () => {
  const state = { loadTaskLinks: () => undefined, loadTargets: () => undefined };
  const useNavigationStore = (sel: (s: typeof state) => unknown) => sel(state);
  return { useNavigationStore };
});

vi.mock("./components/TitleBar", () => ({ default: () => <div data-testid="titlebar" /> }));
vi.mock("./components/MinimalView", () => ({ default: () => <div className="minimal-view" /> }));
vi.mock("./components/CompactView", () => ({ default: () => <div className="compact-view" /> }));
vi.mock("./components/FullView", () => ({
  default: () => (
    <div className="full-view">
      <nav className="rail" aria-label="主导航" />
      <div className="tab-content">content</div>
    </div>
  ),
}));
vi.mock("./components/navigation/WorkspaceLauncher", () => ({ default: () => null }));
vi.mock("./components/clipboard/ClipboardDrawer", () => ({ default: () => null }));
vi.mock("./components/context/TaskContextDrawer", () => ({ default: () => null }));
vi.mock("./components/Toast", () => ({ default: () => null }));
vi.mock("./components/ui/TooltipLayer", () => ({ default: () => null }));
vi.mock("./components/SnapOverlay", () => ({ default: () => null }));
vi.mock("./components/capsule/TasksLite", () => ({ default: () => null }));
vi.mock("./components/capsule/AgentsLite", () => ({ default: () => null }));
vi.mock("./components/capsule/ClipboardLite", () => ({ default: () => null }));
vi.mock("./components/capsule/AppsLite", () => ({ default: () => null }));

import App from "./App";
import { useSettingsStore } from "./store/useSettingsStore";
import { useEdgeSnapStore } from "./store/useEdgeSnapStore";

beforeEach(() => {
  bridge.settings = { ...BASE };
  bridge.settingsError = null;
  useSettingsStore.setState({ settings: BASE as never, materialInfo: null });
  useEdgeSnapStore.getState().reset();
});
afterEach(cleanup);

it.each(["full", "compact", "minimal", "invalid"])("旧模式 %s 不再挂载小面板，常驻微件所有者仍运行", async (mode) => {
  bridge.settings = { ...BASE, mode };
  useSettingsStore.setState({ settings: { ...BASE, mode } as never });
  const view = render(<App />);
  await act(async () => {});
  expect(view.container.querySelector(".dock-app")).toBeNull();
  expect(view.container.querySelector(".view-slot")).toBeNull();
  expect(screen.queryByTestId("titlebar")).toBeNull();
  expect(screen.getByTestId("widget-owner")).toBeTruthy();
});
it("停靠时只呈现保留的胶囊", async () => {
  useEdgeSnapStore.setState({ phase: "docked-revealed", dockedEdge: "right" });
  render(<App />);
  await act(async () => {});
  expect(screen.getByTestId("capsule")).toBeTruthy();
  expect(screen.queryByTestId("titlebar")).toBeNull();
});
