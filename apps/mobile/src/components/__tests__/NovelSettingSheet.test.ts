/* @vitest-environment jsdom */
// 设定速查面板（E）契约：未同步空态 / 同步状态卡与更新确认 / 搜索与本章分组 /
// 人物关系单步跳转 / 阅读定位 / 编辑提及。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelSettingSheet } from "../NovelSettingSheet";
import type { CompanionData } from "../../lib/novelCompanion";

vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (key === "children" || key === "style" || key === "contentContainerStyle" || key === "hitSlop") continue;
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole") next.role = value;
      else if (key === "accessibilityState") next["aria-selected"] = (value as { selected?: boolean }).selected;
      else if (key.startsWith("on")) continue;
      else next[key] = value;
    }
    return next;
  };
  const host = (tag: string) => (props: Record<string, unknown>) =>
    React.createElement(tag, clean(props), props.children as React.ReactNode);
  const Pressable = (props: Record<string, unknown>) =>
    React.createElement("button", { ...clean(props), onClick: props.onPress as (() => void) | undefined }, props.children as React.ReactNode);
  const TextInput = (props: Record<string, unknown>) =>
    React.createElement("textarea", {
      ...clean(props),
      value: props.value as string,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
        (props.onChangeText as ((v: string) => void) | undefined)?.(e.target.value),
    });
  return {
    View: host("div"),
    Text: host("span"),
    Pressable,
    TextInput,
    ScrollView: host("div"),
    StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1 },
  };
});

vi.mock("../BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible ? React.createElement("div", { role: "dialog", "aria-label": props.accessibilityLabel as string }, props.children as React.ReactNode) : null,
  };
});
vi.mock("../icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];
afterEach(() => {
  while (mounted.length) {
    const item = mounted.pop()!;
    act(() => item.root.unmount());
    item.host.remove();
  }
});

function makeData(): CompanionData {
  return {
    version: 1,
    projectId: "p1",
    generatedAt: 1_766_000_000_000,
    changes: ["新增人物：老周"],
    chapters: [{ id: "c1", title: "起雾", sortOrder: 1 }],
    entries: [
      {
        id: "zhou", kind: "character", name: "老周", aliases: ["守塔人"], summary: "守塔老人",
        detail: "守了三十年灯塔。", faction: "守夜人", personality: ["沉默"], relations: [
          { targetId: "lin", targetName: "林夏", type: "旧识", description: "故友之女" },
        ],
        chapterIds: ["c1"], timeLabel: "", chapterTitles: { c1: "起雾" },
      },
      {
        id: "lin", kind: "character", name: "林夏", aliases: [], summary: "返乡青年",
        detail: "返乡青年，在码头长大。", faction: "", personality: [], relations: [], chapterIds: ["c2"], timeLabel: "", chapterTitles: {},
      },
      {
        id: "dock", kind: "location", name: "旧码头", aliases: [], summary: "木栈桥",
        detail: "", faction: "", personality: [], relations: [], chapterIds: ["c2"], timeLabel: "", chapterTitles: {},
      },
    ],
    chapterCast: { c1: { characterIds: ["zhou"], locationIds: [], worldviewIds: [] } },
    reviewIssues: [],
  };
}

interface Props {
  visible?: boolean;
  mode?: "reader" | "editor";
  chapterId?: string | null;
  ackGeneratedAt?: number | null;
  data?: CompanionData | null;
  onLocateEntry?: (e: { id: string }) => void;
  onMention?: (text: string) => void;
  onConfirmAck?: (ts: number) => void;
  onOpenSyncCenter?: () => void;
}

function mount(props: Props = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      React.createElement(NovelSettingSheet, {
        visible: true,
        onClose: () => undefined,
        mode: "reader",
        chapterId: "c1",
        chapterTitle: "起雾",
        data: makeData(),
        generatedAt: 1_766_000_000_000,
        ackGeneratedAt: 1_766_000_000_000,
        ...props,
      } as never),
    );
  });
  mounted.push({ root, host });
  return host;
}

function btn(host: HTMLElement, label: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}
async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("NovelSettingSheet", () => {
  it("无快照显示未同步空态与去同步入口", async () => {
    const onOpen = vi.fn();
    const host = mount({ data: null, onOpenSyncCenter: onOpen });
    expect(host.textContent).toContain("尚未同步电脑设定");
    await click(btn(host, "去同步中心"));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("状态卡显示计数与同步时间；ack 过期显示更新横幅，确认回调", async () => {
    const onAck = vi.fn();
    const host = mount({ ackGeneratedAt: 1, onConfirmAck: onAck });
    // 有待确认更新时横幅替代普通状态行
    expect(host.textContent).toContain("电脑设定有更新");
    expect(host.textContent).toContain("人物 2");
    expect(host.textContent).toContain("地点 1");
    expect(host.textContent).toContain("电脑设定有更新");
    await click(btn(host, "电脑设定有更新，1 项，点击更新"));
    await click(btn(host, "确认更新快照"));
    expect(onAck).toHaveBeenCalledWith(1_766_000_000_000);
  });

  it.each(["同代次内容变更", "相同内容换来源"] as const)("旧确认不能继续确认新快照：%s", async (variant) => {
    const dataA = makeData();
    const sourceA = {};
    const sourceB = variant === "相同内容换来源" ? {} : sourceA;
    const dataB = variant === "同代次内容变更" ? { ...dataA, changes: ["新快照不同正文"], entries: [{ ...dataA.entries[0], summary: "新的角色设定" }, ...dataA.entries.slice(1)] } : dataA;
    const ackA = vi.fn(); const ackB = vi.fn();
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host); mounted.push({ root, host });
    const show = (data: CompanionData, snapshotIdentity: object, onConfirmAck: typeof ackA) => act(() => root.render(
      React.createElement(NovelSettingSheet, { visible: true, onClose: () => undefined, mode: "reader", chapterId: "c1", data,
        generatedAt: data.generatedAt, ackGeneratedAt: null, snapshotIdentity, onConfirmAck } as never),
    ));
    show(dataA, sourceA, ackA);
    await click(btn(host, "电脑设定有更新，1 项，点击更新"));
    expect(btn(host, "确认更新快照")).not.toBeNull();
    show(dataB, sourceB, ackB);
    expect(btn(host, "确认更新快照")).toBeNull();
    expect(host.textContent).toContain("重新确认");
    expect(ackA).not.toHaveBeenCalled(); expect(ackB).not.toHaveBeenCalled();
    await click(btn(host, "电脑设定有更新，1 项，点击更新"));
    await click(btn(host, "确认更新快照"));
    expect(ackB).toHaveBeenCalledWith(dataB.generatedAt);
  });

  it("本章出场优先分组，搜索命中别名", async () => {
    const host = mount();
    expect(host.textContent).toContain("已同步电脑设定");
    expect(host.textContent).toContain("本章出场 · 起雾");
    expect(host.textContent).toContain("老周");
    // 全书其他默认折叠
    expect(host.textContent).not.toContain("林夏");
    await click(btn(host, "查看全书其他 2 条设定"));
    expect(host.textContent).toContain("林夏");
    expect(host.textContent).toContain("旧码头");

    const input = host.querySelector("textarea[aria-label='搜索设定']") as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "守塔人");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).toContain("老周");
    expect(host.textContent).not.toContain("旧码头");
  });

  it("人物详情关系跳转后可返回原条目；阅读模式定位回调", async () => {
    const onLocate = vi.fn();
    const host = mount({ onLocateEntry: onLocate });
    await click(btn(host, "人物 老周，查看详情"));
    expect(host.textContent).toContain("守了三十年灯塔。");
    await click(btn(host, "查看关系对象 林夏"));
    expect(host.textContent).toContain("返乡青年");
    await click(btn(host, "返回原条目"));
    expect(host.textContent).toContain("守了三十年灯塔。");
    await click(btn(host, "在正文中定位 老周"));
    expect(onLocate).toHaveBeenCalledWith(expect.objectContaining({ id: "zhou" }));
  });

  it("分类胶囊筛选真实条目；再次点击和总览入口都能恢复本章分组", async () => {
    const host = mount();
    expect(btn(host, "返回本章总览")).toBeNull();
    const place = btn(host, "地点，1 条");
    await click(place);
    expect(place?.getAttribute("aria-selected")).toBe("true");
    expect(host.textContent).toContain("旧码头");
    expect(btn(host, "人物 老周，查看详情")).toBeNull();
    await click(place);
    expect(btn(host, "人物 老周，查看详情")).not.toBeNull();
    expect(btn(host, "地点 旧码头，查看详情")).toBeNull();
    await click(btn(host, "人物，2 条"));
    await click(btn(host, "返回本章总览"));
    expect(btn(host, "查看全书其他 2 条设定")).not.toBeNull();
  });

  it("编辑模式提供提及按钮并回调名称", async () => {
    const onMention = vi.fn();
    const host = mount({ mode: "editor", onMention });
    await click(btn(host, "人物 老周，查看详情"));
    await click(btn(host, "把 老周 提及到正文"));
    expect(onMention).toHaveBeenCalledWith("老周");
  });
});
