/* @vitest-environment jsdom */
// QuickTaskConfirmSheet 确认卡契约：
// 展示解析结果（截止/重复/提醒/提示），确认回传标题+提醒，关掉开关或时间已过就不排提醒。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { buildQuickTaskDraft } from "../../domain/quickTaskParse";
import { QuickTaskConfirmSheet, type QuickTaskConfirmValue } from "../QuickTaskConfirmSheet";

vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (
        key === "children" ||
        key === "style" ||
        key === "contentStyle" ||
        key === "contentContainerStyle" ||
        key === "hitSlop" ||
        key === "accessibilityHint" ||
        key === "accessibilityLiveRegion" ||
        key === "placeholderTextColor" ||
        key === "underlineColorAndroid" ||
        key === "selectionColor" ||
        key === "keyboardShouldPersistTaps" ||
        key === "showsVerticalScrollIndicator" ||
        key === "bounces"
      ) {
        continue;
      }
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole" || key === "accessibilityState") continue;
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
  const TextInput = (props: Record<string, unknown>) => {
    const onChangeText = props.onChangeText as ((value: string) => void) | undefined;
    return React.createElement("input", {
      ...clean(props),
      value: props.value as string,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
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
    ActivityIndicator: () => React.createElement("span", null, "saving-indicator"),
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
  };
});

vi.mock("../BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement("div", null, props.children as React.ReactNode)
        : null,
  };
});

vi.mock("../PressableScale", async () => {
  const React = await import("react");
  return {
    PressableScale: (props: Record<string, unknown>) =>
      React.createElement(
        "button",
        {
          "aria-label": props.accessibilityLabel,
          "aria-disabled": Boolean(props.disabled),
          disabled: Boolean(props.disabled),
          onClick: props.disabled ? undefined : (props.onPress as (() => void) | undefined),
        },
        props.children as React.ReactNode,
      ),
  };
});

vi.mock("../ToggleSwitch", async () => {
  const React = await import("react");
  return {
    ToggleSwitch: (props: Record<string, unknown>) => {
      const onChange = props.onChange as ((value: boolean) => void) | undefined;
      const disabled = Boolean(props.disabled);
      return React.createElement("input", {
        type: "checkbox",
        role: "switch",
        "aria-label": props.accessibilityLabel,
        checked: Boolean(props.value),
        disabled,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
          if (disabled) return;
          onChange?.(event.target.checked);
        },
      });
    },
  };
});

vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({
    tokens: new Proxy({}, { get: () => "#000" }),
  }),
}));

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 2026-12-23 周三 10:00（本地时区）
const NOW = new Date(2026, 11, 23, 10, 0, 0, 0).getTime();
const local = (m: number, d: number, h = 0, min = 0): number =>
  new Date(2026, m - 1, d, h, min, 0, 0).getTime();

afterEach(() => {
  while (mounted.length > 0) {
    const entry = mounted.pop()!;
    act(() => {
      entry.root.unmount();
    });
    entry.host.remove();
  }
});

async function renderSheet(source: string, now = NOW) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onConfirm = vi.fn<(value: QuickTaskConfirmValue) => void>();
  const onRequestClose = vi.fn();
  const draft = buildQuickTaskDraft(source, now);
  await act(async () => {
    root.render(
      React.createElement(QuickTaskConfirmSheet, {
        visible: true,
        draft,
        now,
        onConfirm,
        onRequestClose,
      }),
    );
  });
  mounted.push({ root, host });
  return { host, onConfirm, onRequestClose };
}

function setTitle(host: HTMLDivElement, text: string) {
  const input = host.querySelector('input[aria-label="任务标题"]') as HTMLInputElement | null;
  expect(input).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )!.set!;
  setter.call(input, text);
  input!.dispatchEvent(new Event("input", { bubbles: true }));
}

function reminderSwitch(host: HTMLDivElement): HTMLInputElement {
  const input = host.querySelector('input[aria-label="提醒开关"]') as HTMLInputElement | null;
  expect(input).not.toBeNull();
  return input!;
}

function clickButton(host: HTMLDivElement, label: string) {
  const button = host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
  expect(button).not.toBeNull();
  act(() => {
    button!.click();
  });
}

describe("QuickTaskConfirmSheet：展示解析结果", () => {
  it("提前提醒 + 明天下午三点：标题/截止/提前提醒/识别来源全部展示", async () => {
    const { host } = await renderSheet("提前30分钟 明天下午三点开会");
    const text = host.textContent ?? "";
    expect(text).toContain("确认任务");
    expect(text).toContain("明天 15:00");
    expect(text).toContain("提前 30 分钟 · 明天 14:30");
    expect(text).toContain("识别自原话：提前30分钟、明天、下午三点");
    expect((host.querySelector('input[aria-label="任务标题"]') as HTMLInputElement).value).toBe(
      "开会",
    );
    expect(reminderSwitch(host).checked).toBe(true);
  });

  it("只说日期：明示默认上午 9:00", async () => {
    const { host } = await renderSheet("明天交水费");
    expect(host.textContent).toContain("明天 09:00");
    expect(host.textContent).toContain("没识别到具体几点，默认上午 9:00");
    expect(host.textContent).toContain("到点提醒 · 明天 09:00");
  });

  it("重复规则展示中文描述", async () => {
    const { host } = await renderSheet("每周一早上九点提交周报");
    expect(host.textContent).toContain("12-28 09:00");
    expect(host.textContent).toContain("每周一");
  });
});

describe("QuickTaskConfirmSheet：确认回传", () => {
  it("默认确认：回传解析标题、到点前 30 分钟提醒与提前量", async () => {
    const { host, onConfirm } = await renderSheet("提前30分钟 明天下午三点开会");
    clickButton(host, "创建任务");
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith({
      title: "开会",
      remindAt: local(12, 24, 14, 30),
      advanceMinutes: 30,
    });
  });

  it("关掉提醒开关：remindAt 与 advanceMinutes 都为空", async () => {
    const { host, onConfirm } = await renderSheet("提前30分钟 明天下午三点开会");
    act(() => {
      reminderSwitch(host).click();
    });
    expect(reminderSwitch(host).checked).toBe(false);
    clickButton(host, "创建任务");
    expect(onConfirm).toHaveBeenCalledWith({
      title: "开会",
      remindAt: null,
      advanceMinutes: null,
    });
  });

  it("改标题后按新标题创建", async () => {
    const { host, onConfirm } = await renderSheet("明天下午三点开会");
    act(() => {
      setTitle(host, "  提交周报  ");
    });
    clickButton(host, "创建任务");
    expect(onConfirm).toHaveBeenCalledWith({
      title: "提交周报",
      remindAt: local(12, 24, 15, 0),
      advanceMinutes: null,
    });
  });

  it("只说日期：默认到点（09:00）提醒", async () => {
    const { host, onConfirm } = await renderSheet("明天交水费");
    clickButton(host, "创建任务");
    expect(onConfirm).toHaveBeenCalledWith({
      title: "交水费",
      remindAt: local(12, 24, 9, 0),
      advanceMinutes: null,
    });
  });

  it("返回修改：只关确认卡，不创建任务", async () => {
    const { host, onConfirm, onRequestClose } = await renderSheet("明天下午三点开会");
    clickButton(host, "返回修改");
    expect(onRequestClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("QuickTaskConfirmSheet：时间已过的保护", () => {
  it("截止已过：提示不会排提醒、开关禁用，确认仍可建任务但不带提醒", async () => {
    const { host, onConfirm } = await renderSheet("今天9点交房租");
    expect(host.textContent).toContain("截止时间已经过去；仍可创建任务，但不会排提醒");
    expect(host.textContent).toContain("不设置提醒");
    expect(reminderSwitch(host).disabled).toBe(true);
    clickButton(host, "创建任务");
    expect(onConfirm).toHaveBeenCalledWith({
      title: "交房租",
      remindAt: null,
      advanceMinutes: null,
    });
  });

  it("提前后的提醒时刻已过：提示提醒时间已过并禁用开关", async () => {
    const { host, onConfirm } = await renderSheet("提前2小时 30分钟后开会");
    expect(host.textContent).toContain("提醒时间已经过去，不会排提醒");
    expect(reminderSwitch(host).disabled).toBe(true);
    clickButton(host, "创建任务");
    expect(onConfirm).toHaveBeenCalledWith({
      title: "开会",
      remindAt: null,
      advanceMinutes: null,
    });
  });
});