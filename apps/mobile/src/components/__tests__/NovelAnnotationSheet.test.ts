/* @vitest-environment jsdom */
// NovelAnnotationSheet 交互契约：
// 新建 / 已有两种文案；输入想法只更新计数；保存失败（父组件不关闭）输入保留；取消调用关闭；删除摘录入口。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelAnnotationSheet } from "../NovelAnnotationSheet";

vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (
        key === "children" ||
        key === "style" ||
        key === "contentContainerStyle" ||
        key === "hitSlop" ||
        key === "placeholderTextColor" ||
        key === "underlineColorAndroid" ||
        key === "textAlignVertical" ||
        key === "keyboardShouldPersistTaps" ||
        key === "showsVerticalScrollIndicator" ||
        key === "numberOfLines" ||
        key === "maxLength" ||
        key === "multiline"
      ) {
        continue;
      }
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole") next.role = value;
      else if (key.startsWith("on")) continue;
      else next[key] = value;
    }
    return next;
  };
  const host = (tag: string) => (props: Record<string, unknown>) =>
    React.createElement(tag, clean(props), props.children as React.ReactNode);
  const Pressable = (props: Record<string, unknown>) =>
    React.createElement(
      "button",
      {
        ...clean(props),
        onClick: props.onPress as (() => void) | undefined,
      },
      props.children as React.ReactNode,
    );
  const TextInput = (props: Record<string, unknown>) => {
    const onChangeText = props.onChangeText as ((value: string) => void) | undefined;
    return React.createElement("textarea", {
      ...clean(props),
      value: props.value as string,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
        onChangeText?.(event.target.value);
      },
    });
  };
  return {
    View: host("div"),
    Text: host("span"),
    TextInput,
    ScrollView: host("div"),
    Pressable,
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 400, height: 800 }),
  };
});

vi.mock("../BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible ? React.createElement("div", { role: "dialog" }, props.children as React.ReactNode) : null,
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

interface SheetProps {
  visible?: boolean;
  sessionKey?: string;
  bookName?: string;
  chapterNo?: number;
  paraIndex?: number;
  paragraph?: string;
  excerpt?: string;
  initialNote?: string;
  hasExisting?: boolean;
  onNoteChange?: (note: string) => void;
  onSave?: (note: string, excerpt: string) => void;
  onCancel?: () => void;
  onAskDelete?: () => void;
}

function baseProps(overrides: SheetProps = {}) {
  return {
    visible: true,
    sessionKey: "c-1:0",
    bookName: "雾港纪事",
    chapterNo: 9,
    paraIndex: 0,
    paragraph: "潮水退到很远的地方",
    excerpt: "潮水退到很远的地方",
    initialNote: "",
    hasExisting: false,
    onNoteChange: vi.fn(),
    onSave: vi.fn(),
    onCancel: vi.fn(),
    onAskDelete: vi.fn(),
    ...overrides,
  };
}

function mountSheet(overrides: SheetProps = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const props = baseProps(overrides);
  act(() => {
    root.render(React.createElement(NovelAnnotationSheet, props));
  });
  mounted.push({ root, host });
  const rerender = (next: Partial<SheetProps>) => {
    act(() => {
      root.render(React.createElement(NovelAnnotationSheet, { ...props, ...next }));
    });
  };
  return { host, props, rerender };
}

function typeNote(host: HTMLDivElement, text: string) {
  const input = host.querySelector('textarea[aria-label="想法"]') as HTMLTextAreaElement | null;
  expect(input).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(input, text);
  act(() => {
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function click(host: HTMLDivElement, label: string) {
  const button = host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
  expect(button).not.toBeNull();
  act(() => {
    button!.click();
  });
}

describe("NovelAnnotationSheet", () => {
  it("新建：标题「摘录这一段」、无删除摘录；副标题含书名 / 章节 / 第 N 段", () => {
    const { host } = mountSheet();
    expect(host.textContent).toContain("摘录这一段");
    expect(host.textContent).toContain("雾港纪事 · 第 9 章 · 第 1 段");
    expect(host.querySelector('button[aria-label="删除这条摘录与想法"]')).toBeNull();
    expect(host.querySelector('button[aria-label="保存摘录"]')).not.toBeNull();
  });

  it("按钮行保存（保存摘录）在左、取消在右，恰好两枚按钮", () => {
    const { host } = mountSheet();
    const buttons = Array.from(host.querySelectorAll("button[aria-label]")).map((b) =>
      b.getAttribute("aria-label"),
    );
    const saveIndex = buttons.indexOf("保存摘录");
    const cancelIndex = buttons.indexOf("取消");
    expect(saveIndex).toBeGreaterThanOrEqual(0);
    expect(cancelIndex).toBeGreaterThan(saveIndex);
    // 关闭按钮 + 保存 + 取消，没有第三个动作按钮
    const actionButtons = buttons.filter((label) => label === "保存摘录" || label === "取消");
    expect(actionButtons).toEqual(["保存摘录", "取消"]);
  });

  it("输入想法只原地更新计数，不触发保存；点保存才把最新文本交给调用方", () => {
    const { host, props } = mountSheet();
    expect(host.textContent).toContain("0 / 500");
    typeNote(host, "潮声像在提醒她");
    expect(host.textContent).toContain("7 / 500");
    expect(props.onNoteChange).toHaveBeenLastCalledWith("潮声像在提醒她");
    expect(props.onSave).not.toHaveBeenCalled();

    click(host, "保存摘录");
    expect(props.onSave).toHaveBeenCalledWith("潮声像在提醒她", "潮水退到很远的地方");
  });

  it("计数按规范化后的想法字数（去首尾空白）；只摘录不写想法也允许保存", () => {
    const { host, props } = mountSheet();
    typeNote(host, "  想法  ");
    expect(host.textContent).toContain("2 / 500");
    click(host, "保存摘录");
    expect(props.onSave).toHaveBeenCalledWith("  想法  ", "潮水退到很远的地方");
  });

  it("保存失败（父组件不关闭、初值不变）：面板保持打开且输入不丢", () => {
    const { host, props, rerender } = mountSheet({ hasExisting: true, initialNote: "旧想法" });
    typeNote(host, "还没保存的新想法");
    click(host, "保存修改");
    expect(props.onSave).toHaveBeenCalledWith("还没保存的新想法", "潮水退到很远的地方");
    // 模拟写盘失败：父组件只弹提示，visible / initialNote 不变
    rerender({ visible: true });
    const input = host.querySelector('textarea[aria-label="想法"]') as HTMLTextAreaElement;
    expect(input.value).toBe("还没保存的新想法");
    expect(host.textContent).toContain("8 / 500");
  });

  it("已有摘录：标题「摘录与想法」、显示保存修改与删除摘录；点删除交给调用方确认", () => {
    const { host, props } = mountSheet({ hasExisting: true, initialNote: "已有想法" });
    expect(host.textContent).toContain("摘录与想法");
    expect((host.querySelector('textarea[aria-label="想法"]') as HTMLTextAreaElement).value).toBe("已有想法");
    expect(host.textContent).toContain("4 / 500");
    click(host, "删除这条摘录与想法");
    expect(props.onAskDelete).toHaveBeenCalledTimes(1);
    click(host, "保存修改");
    expect(props.onSave).toHaveBeenCalledWith("已有想法", "潮水退到很远的地方");
  });

  it("取消直接关闭（由调用方丢弃未保存输入）", () => {
    const { host, props } = mountSheet({ hasExisting: true, initialNote: "已有想法" });
    typeNote(host, "不想保存的改动");
    click(host, "取消");
    expect(props.onCancel).toHaveBeenCalledTimes(1);
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it("删除确认期间隐藏再回到同一段落：恢复未保存输入；换段落用新初值重置", () => {
    const { host, props, rerender } = mountSheet({ hasExisting: true, initialNote: "已有想法" });
    typeNote(host, "正在编辑的想法");
    // 删除确认打开：面板短暂隐藏（调用方 onNoteChange 已记下最新输入）
    rerender({ visible: false });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    // 取消删除：回到面板，初值为最新未保存输入
    rerender({
      visible: true,
      initialNote: (props.onNoteChange as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0],
    });
    expect((host.querySelector('textarea[aria-label="想法"]') as HTMLTextAreaElement).value).toBe(
      "正在编辑的想法",
    );

    // 关闭后打开另一个段落（新 sessionKey + 新初值）：用新初值重置
    rerender({ visible: false });
    rerender({ visible: true, sessionKey: "c-1:3", paraIndex: 3, initialNote: "另一段的想法" });
    expect((host.querySelector('textarea[aria-label="想法"]') as HTMLTextAreaElement).value).toBe(
      "另一段的想法",
    );
  });
});