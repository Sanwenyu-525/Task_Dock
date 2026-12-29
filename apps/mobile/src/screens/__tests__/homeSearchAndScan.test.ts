/* @vitest-environment jsdom */
// 首页两个交互回归（2026-12-26）：
// 1) 放大镜不再跳任务页，而是在首页展开全局搜索框，直接搜任务 / 笔记 / 速记并打开结果；
// 2) 首页有「扫描二维码」按钮，点一下直接进入配对新设备的扫码页。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HomeScreen } from "../HomeScreen";

const page = vi.hoisted(() => ({
  push: vi.fn(),
  back: vi.fn(),
  openTab: vi.fn(),
  openCreateTask: vi.fn(),
  toast: vi.fn(),
  listTasks: vi.fn(),
  listNotes: vi.fn(),
  listCaptures: vi.fn(),
  listAssets: vi.fn(),
}));

vi.mock("react-native", async () => {
  const R = await import("react");
  const host = (tag: string) => (props: { children?: React.ReactNode }) =>
    R.createElement(tag, null, props.children);
  return {
    Text: host("span"),
    View: host("div"),
    ScrollView: host("div"),
    ActivityIndicator: () => null,
    TextInput: () => null,
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  };
});
vi.mock("../../components/BrandMark", () => ({ BrandMark: () => null }));
vi.mock("../../components/EmptyState", () => ({
  EmptyState: (props: { title?: string; hint?: string }) =>
    React.createElement("div", null, props.title, props.hint),
}));
vi.mock("../../components/GlassCard", () => ({
  GlassCard: ({ children }: React.PropsWithChildren) => React.createElement("div", null, children),
}));
vi.mock("../../components/HeaderIconButton", () => ({
  HeaderIconButton: (props: { icon: string; accessibilityLabel: string; onPress: () => void }) =>
    React.createElement(
      "button",
      { "aria-label": props.accessibilityLabel, onClick: props.onPress },
      props.icon,
    ),
}));
vi.mock("../../components/IconTile", () => ({ IconTile: () => null }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../components/MetricTile", () => ({ MetricTile: () => null }));
vi.mock("../../components/ProgressBar", () => ({ ProgressBar: () => null }));
vi.mock("../../components/SectionHeader", () => ({
  SectionHeader: (props: { title: string }) => React.createElement("h3", null, props.title),
}));
vi.mock("../../components/entry/WorkbenchEntryRail", () => ({ WorkbenchEntryRail: () => null }));
vi.mock("../../components/PressableScale", () => ({
  PressableScale: (
    props: React.PropsWithChildren<{ onPress: () => void; accessibilityLabel: string }>,
  ) =>
    React.createElement(
      "button",
      { "aria-label": props.accessibilityLabel, onClick: props.onPress },
      props.children,
    ),
}));
vi.mock("../../components/SearchField", () => ({
  SearchField: (props: {
    value: string;
    onChangeText: (value: string) => void;
    accessibilityLabel: string;
    placeholder?: string;
  }) =>
    React.createElement("input", {
      "aria-label": props.accessibilityLabel,
      placeholder: props.placeholder,
      value: props.value,
      onChange: (event: { target: { value: string } }) => props.onChangeText(event.target.value),
    }),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: page.toast }) }));
vi.mock("../../db/tasks", () => ({ listTasks: page.listTasks }));
vi.mock("../../db/notes", () => ({ listNotes: page.listNotes }));
vi.mock("../../db/captures", () => ({ listCaptures: page.listCaptures }));
vi.mock("../../db/captureAssets", () => ({ listAssets: page.listAssets }));
vi.mock("../../lib/entryLayoutStore", () => ({
  useEntryLayout: () => ({ config: { visible: [] } }),
  commitEntryMove: vi.fn(),
  commitEntryOrder: vi.fn(),
  commitEntryVisibility: vi.fn(),
  resetEntryLayout: vi.fn(),
}));
vi.mock("../../lib/entryRegistry", () => ({
  entriesForIds: () => [],
  entryTargetOf: () => null,
}));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));

const TASK = {
  id: "task-1",
  title: "交房租",
  description: "每月 1 号提醒",
  status: "pending",
  priority: 0,
  category: null,
  tags: [],
  dueAt: null,
  remindAt: null,
  advanceMinutes: null,
  recurrenceRule: null,
  createdAt: 1000,
  updatedAt: 3000,
  completedAt: null,
  rev: 1,
  serverRev: 0,
};
const NOTE = {
  id: "note-1",
  title: "周末计划",
  body: "交房租前核对账单",
  pinned: false,
  favorited: false,
  createdAt: 1000,
  updatedAt: 2000,
  rev: 1,
  serverRev: 0,
};
const CAPTURE = {
  id: "capture-1",
  clientId: "client-1",
  content: "交房租 转账记录",
  kind: "text",
  createdAt: 1500,
  rev: 1,
  serverRev: 0,
};

const nav = {
  push: page.push,
  back: page.back,
  openTab: page.openTab,
  openCreateTask: page.openCreateTask,
};

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const searchInput = () =>
  host.querySelector<HTMLInputElement>('input[aria-label="在首页搜索任务、笔记和速记"]');

function typeSearch(value: string) {
  const input = searchInput();
  expect(input).not.toBeNull();
  // React 受控输入：用原生 setter 改值再派发 input 事件，onChange 才会拿到新值
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input!.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  page.listTasks.mockResolvedValue([TASK]);
  page.listNotes.mockResolvedValue([NOTE]);
  page.listCaptures.mockResolvedValue([CAPTURE]);
  page.listAssets.mockResolvedValue([]);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(HomeScreen, { version: 0, nav: nav as never }));
  });
  // 等四个数据源 Promise 落地后的首屏重渲染
  await act(async () => undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("首页全局搜索与扫码入口", () => {
  it("首页「扫描二维码」按钮一点就进入配对新设备扫码页", async () => {
    const scanButton = button("扫描二维码");
    expect(scanButton).not.toBeNull();
    await act(async () => scanButton!.click());
    expect(page.push).toHaveBeenCalledWith("pairing");
  });

  it("点首页搜索按钮不跳任务页，而是在首页展开搜索框", async () => {
    expect(searchInput()).toBeNull();
    await act(async () => button("搜索")!.click());

    expect(searchInput()).not.toBeNull();
    expect(page.openTab).not.toHaveBeenCalled();
    // 旧的「跳任务页并聚焦搜索」能力已从导航对象移除
    expect("openTaskSearch" in nav).toBe(false);
  });

  it("输入关键词同时搜任务/笔记/速记，点结果直接打开对应详情", async () => {
    await act(async () => button("搜索")!.click());
    await act(async () => typeSearch("交房租"));

    expect(host.textContent).toContain("找到 3 条");
    expect(button("任务：交房租")).not.toBeNull();
    expect(button("笔记：周末计划")).not.toBeNull();
    expect(button("速记：交房租 转账记录")).not.toBeNull();

    await act(async () => button("笔记：周末计划")!.click());
    expect(page.push).toHaveBeenLastCalledWith("note_editor", "note-1");

    await act(async () => button("任务：交房租")!.click());
    expect(page.push).toHaveBeenLastCalledWith("task_detail", undefined, undefined, "task-1");

    await act(async () => button("速记：交房租 转账记录")!.click());
    expect(page.push).toHaveBeenLastCalledWith("inbox");
  });

  it("没有命中时显示空态；点取消收起搜索框回到首页", async () => {
    await act(async () => button("搜索")!.click());
    await act(async () => typeSearch("不存在的关键词"));

    expect(host.textContent).toContain("没有找到相关内容");
    expect(button("任务：交房租")).toBeNull();

    await act(async () => button("取消搜索")!.click());
    expect(searchInput()).toBeNull();
    expect(host.textContent).toContain("工作台");
  });
});