/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { ReadAloudBar } from "../ReadAloudBar";

vi.mock("../icons/AppIcon", () => ({ AppIcon: () => null }));

vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (
        key === "children" ||
        key === "style" ||
        key === "contentStyle" ||
        key === "hitSlop" ||
        key === "accessibilityHint" ||
        key === "accessibilityLiveRegion" ||
        key === "accessibilityState" ||
        key === "numberOfLines" ||
        key === "allowFontScaling"
      ) {
        continue;
      }
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole") continue;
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
        "aria-disabled": Boolean(props.disabled),
        disabled: Boolean(props.disabled),
        onClick: props.onPress as (() => void) | undefined,
      },
      props.children as React.ReactNode,
    );
  return {
    View: host("div"),
    Text: host("span"),
    Pressable,
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
  };
});

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  while (mounted.length > 0) {
    const entry = mounted.pop()!;
    act(() => entry.root.unmount());
  }
});

function renderBar(props: Parameters<typeof ReadAloudBar>[0]) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(ReadAloudBar, props)));
  mounted.push({ root, host });
  return host;
}

const baseProps = {
  status: "playing" as const,
  index: 0,
  total: 6,
  rate: 1 as const,
  bottomInset: 24,
  onToggle: vi.fn(),
  onPrev: vi.fn(),
  onNext: vi.fn(),
  onCycleRate: vi.fn(),
  onExit: vi.fn(),
};

describe("ReadAloudBar", () => {
  it("显示朗读状态、段数和语速，并触发播放控制", () => {
    const host = renderBar(baseProps);
    expect(host.textContent).toContain("朗读中");
    expect(host.textContent).toContain("1 / 6");
    expect(host.textContent).toContain("1.0×");

    act(() => {
      host.querySelector('[aria-label="暂停朗读"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(baseProps.onToggle).toHaveBeenCalledTimes(1);

    act(() => {
      host.querySelector('[aria-label="下一段"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(baseProps.onNext).toHaveBeenCalledTimes(1);

    act(() => {
      host.querySelector('[aria-label="朗读语速，当前 1.0×"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(baseProps.onCycleRate).toHaveBeenCalledTimes(1);

    act(() => {
      host.querySelector('[aria-label="退出朗读"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(baseProps.onExit).toHaveBeenCalledTimes(1);
  });

  it("暂停时显示指定提示，末段禁用下一段", () => {
    const host = renderBar({
      ...baseProps,
      status: "paused",
      index: 5,
      pausedHint: "已暂停 · 继续从当前段朗读",
    });
    expect(host.textContent).toContain("已暂停 · 继续从当前段朗读");
    expect(host.querySelector('[aria-label="下一段"]')?.getAttribute("disabled")).not.toBeNull();
    expect(host.querySelector('[aria-label="继续朗读"]')).not.toBeNull();
  });

  it("读完显示本章读完并停在末段", () => {
    const host = renderBar({ ...baseProps, status: "finished", index: 5 });
    expect(host.textContent).toContain("本章读完");
    expect(host.textContent).toContain("6 / 6");
    expect(host.querySelector('[aria-label="下一段"]')?.getAttribute("disabled")).not.toBeNull();
  });

  it("空章节时前后段和播放按钮均禁用", () => {
    const host = renderBar({ ...baseProps, index: 0, total: 0 });
    expect(host.textContent).toContain("0 / 0");
    expect(host.querySelector('[aria-label="上一段"]')?.getAttribute("disabled")).not.toBeNull();
    expect(host.querySelector('[aria-label="下一段"]')?.getAttribute("disabled")).not.toBeNull();
    expect(host.querySelector('[aria-label="暂停朗读"]')?.getAttribute("disabled")).not.toBeNull();
  });
});
