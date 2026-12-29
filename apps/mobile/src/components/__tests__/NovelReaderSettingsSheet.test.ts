/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NovelReaderSettingsSheet } from "../NovelReaderSettingsSheet";
import { NovelFontSizeSlider } from "../NovelFontSizeSlider";
import { DEFAULT_NOVEL_READER_SETTINGS } from "../../lib/novelReaderSettings";

const slider = vi.hoisted(() => ({
  pan: {} as Record<string, (...args: any[]) => any>,
  layout: undefined as ((event: any) => void) | undefined,
  tap: undefined as ((event: any) => void) | undefined,
  step: undefined as ((event: any) => void) | undefined,
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const host = (tag: string) => (p: Record<string, any>) => {
    if (p.accessibilityRole === "adjustable") {
      slider.layout = p.onLayout;
      slider.step = p.onAccessibilityAction;
    }
    return React.createElement(tag, { "aria-label": p.accessibilityLabel }, p.children);
  };
  return {
    View: host("div"), Text: host("span"), ScrollView: host("div"),
    Pressable: (p: Record<string, any>) => {
      if (p.accessible === false) slider.tap = p.onPress;
      return React.createElement("button", { "aria-label": p.accessibilityLabel, onClick: p.onPress, disabled: p.disabled }, p.children);
    },
    PanResponder: { create: (pan: typeof slider.pan) => { slider.pan = pan; return { panHandlers: {} }; } },
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1, absoluteFillObject: {} },
    useWindowDimensions: () => ({ width: 320, height: 540 }),
  };
});
vi.mock("../BottomSheet", async () => {
  const React = await import("react");
  return { BottomSheet: (p: Record<string, any>) => p.visible ? React.createElement("div", { role: "dialog" }, p.children) : null };
});
vi.mock("../SegmentedControl", async () => {
  const React = await import("react");
  return { SegmentedControl: (p: Record<string, any>) => React.createElement("div", { "aria-label": p.accessibilityLabel },
    p.options.map((option: { value: string; label: string }) => React.createElement("button", {
      key: option.value, "aria-pressed": p.value === option.value, "aria-label": option.label,
      onClick: () => p.onChange(option.value),
    }, option.label))) };
});
vi.mock("../icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: Array<{ host: HTMLDivElement; root: ReturnType<typeof createRoot> }> = [];
afterEach(() => {
  while (mounted.length) {
    const { host, root } = mounted.pop()!;
    act(() => root.unmount());
    host.remove();
  }
  slider.pan = {};
  slider.layout = slider.tap = slider.step = undefined;
});
function render(element: React.ReactElement) {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host); act(() => root.render(element));
  mounted.push({ host, root });
  return host;
}
function sheet(overrides: Partial<React.ComponentProps<typeof NovelReaderSettingsSheet>> = {}) {
  return render(React.createElement(NovelReaderSettingsSheet, {
    visible: true, projectName: "测试用例", settings: DEFAULT_NOVEL_READER_SETTINGS,
    onChange: vi.fn(), onReset: vi.fn(), onClose: vi.fn(),
    pageModesAvailable: true, curlAvailable: true, ...overrides,
  }));
}
function button(host: HTMLElement, label: string) { return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`); }

describe("NovelReaderSettingsSheet", () => {
  it("正常提供四种真实模式，仅分页模式显示横向操作说明", () => {
    const onChange = vi.fn();
    const host = sheet({ onChange });
    for (const label of ["连续滚动", "左右滑动", "无动画", "拟真翻页"]) expect(button(host, label)).not.toBeNull();
    expect(button(host, "连续滚动")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).not.toContain("向左滑动下一页");
    act(() => button(host, "左右滑动")?.click());
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_NOVEL_READER_SETTINGS, pageMode: "slide" });
    const paged = sheet({ settings: { ...DEFAULT_NOVEL_READER_SETTINGS, pageMode: "slide" } });
    expect(paged.textContent).toContain("向左滑动下一页");
  });
  it("安装包没有拟真组件时保留原偏好，并明确当前使用连续滚动", () => {
    const onChange = vi.fn();
    const host = sheet({ settings: { ...DEFAULT_NOVEL_READER_SETTINGS, pageMode: "curl" }, curlAvailable: false, onChange });
    expect(button(host, "拟真翻页")).toBeNull();
    expect(button(host, "连续滚动")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("当前安装包不可用，暂用连续滚动");
    expect(host.textContent).not.toContain("向左滑动下一页");
    expect(onChange).not.toHaveBeenCalled();
  });
  it("快速连续更改字号后再翻页，后一项的完整设置不会还原前一项", () => {
    const onChange = vi.fn();
    const host = sheet({ onChange });
    act(() => {
      button(host, "增大字号")?.click();
      button(host, "增大字号")?.click();
      button(host, "无动画")?.click();
    });
    expect(onChange.mock.calls.map(([settings]) => settings.fontSize)).toEqual([18, 19, 19]);
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_NOVEL_READER_SETTINGS, fontSize: 19, pageMode: "instant" });
  });
  it("保存失败提供真实重试操作，保存中不误称已完成", () => {
    const retry = vi.fn();
    const pending = sheet({ saveStatus: "saving" });
    expect(pending.textContent).toContain("正在保存本机偏好");
    expect(button(pending, "重试保存阅读设置")).toBeNull();
    const failed = sheet({ saveStatus: "failed", onRetrySave: retry });
    expect(failed.textContent).toContain("尚未保存");
    act(() => button(failed, "重试保存阅读设置")?.click());
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe("NovelFontSizeSlider", () => {
  const event = (locationX: number) => ({ nativeEvent: { locationX } });
  const gesture = (dx: number, dy: number, numberActiveTouches = 1) => ({ dx, dy, numberActiveTouches });
  it("竖向滚动从滑块区域开始也不抢手势、不改字号", () => {
    const onChange = vi.fn();
    render(React.createElement(NovelFontSizeSlider, { min: 14, max: 24, value: 17, onChange, accessibilityLabel: "字号" }));
    act(() => slider.layout?.({ nativeEvent: { layout: { width: 222 } } }));
    expect(slider.pan.onStartShouldSetPanResponder()).toBe(false);
    expect(slider.pan.onMoveShouldSetPanResponderCapture(null, gesture(3, 40))).toBe(false);
    expect(slider.pan.onMoveShouldSetPanResponder(null, gesture(4, 1))).toBe(false);
    expect(slider.pan.onMoveShouldSetPanResponder(null, gesture(30, 28))).toBe(false);
    expect(slider.pan.onMoveShouldSetPanResponder(null, gesture(30, 1, 2))).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });
  it("点击、明确横向拖动及读屏逐档操作仍有效，重复位置和额外触点不提交", () => {
    const onChange = vi.fn();
    render(React.createElement(NovelFontSizeSlider, { min: 14, max: 24, value: 17, onChange, accessibilityLabel: "字号" }));
    act(() => slider.layout?.({ nativeEvent: { layout: { width: 222 } } }));
    act(() => slider.tap?.(event(111)));
    expect(slider.pan.onMoveShouldSetPanResponderCapture(null, gesture(22, 3))).toBe(true);
    act(() => {
      slider.pan.onPanResponderGrant(event(111));
      slider.pan.onPanResponderMove(event(211), gesture(30, 1));
      slider.pan.onPanResponderMove(event(211), gesture(31, 1));
      slider.pan.onPanResponderMove(event(11), gesture(32, 1, 2));
      slider.step?.({ nativeEvent: { actionName: "decrement" } });
    });
    expect(onChange.mock.calls.map(([value]) => value)).toEqual([19, 24, 23]);
  });
});
