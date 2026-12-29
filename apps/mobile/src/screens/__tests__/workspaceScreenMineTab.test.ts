/* @vitest-environment jsdom */
// 工作区「我的工作区」分段回归（2026-12-23 修复）：
// 场景工作区 / 工作流是可点的真实入口（落到 remote_actions）；
// 开发工作台 / 工作现场继续保持不可点的灰色占位，说明文案只把这两项写成未接入。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceScreen } from "../WorkspaceScreen";

vi.mock("react-native", async () => {
  const R = await import("react");
  const host = (tag: string) =>
    (props: {
      children?: React.ReactNode;
      accessibilityLabel?: string;
      accessibilityState?: { disabled?: boolean };
    }) =>
      R.createElement(
        tag,
        {
          "aria-label": props.accessibilityLabel,
          "data-disabled": props.accessibilityState?.disabled ? "true" : undefined,
        },
        props.children,
      );
  return {
    Text: host("span"),
    View: host("div"),
    ScrollView: host("div"),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  };
});
vi.mock("../../components/PressableScale", () => ({
  PressableScale: (props: {
    accessibilityLabel: string;
    accessibilityHint?: string;
    onPress: () => void;
    children?: React.ReactNode;
    contentStyle?: { minHeight?: number };
  }) =>
    React.createElement(
      "button",
      {
        "aria-label": props.accessibilityLabel,
        "aria-description": props.accessibilityHint,
        "data-min-height": props.contentStyle?.minHeight,
        onClick: props.onPress,
      },
      props.children,
    ),
}));
vi.mock("../../components/SegmentedControl", () => ({
  SegmentedControl: (props: {
    options: { value: string; label: string }[];
    value: string;
    onChange: (value: string) => void;
  }) =>
    React.createElement(
      "div",
      null,
      props.options.map((option) =>
        React.createElement(
          "button",
          {
            key: option.value,
            "aria-label": option.label,
            "data-selected": option.value === props.value ? "true" : undefined,
            onClick: () => props.onChange(option.value),
          },
          option.label,
        ),
      ),
    ),
}));
vi.mock("../../components/GlassCard", () => ({
  GlassCard: ({ children }: { children?: React.ReactNode }) => React.createElement("div", null, children),
}));
vi.mock("../../components/ScreenHeader", () => ({ ScreenHeader: () => null }));
vi.mock("../../components/SectionHeader", () => ({
  SectionHeader: ({ title }: { title: string }) => React.createElement("h3", null, title),
}));
vi.mock("../../components/EntryRow", () => ({ EntryRow: () => null }));
vi.mock("../../components/FileCollectionCard", () => ({ FileCollectionCard: () => null }));
vi.mock("../../components/ProjectSpaceCard", () => ({ ProjectSpacePlaceholder: () => null }));
vi.mock("../../components/IconTile", () => ({ IconTile: () => null }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));

const push = vi.fn();
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

const renderScreen = () =>
  act(async () => {
    root.render(
      React.createElement(WorkspaceScreen, {
        nav: { push, back: vi.fn(), openTab: vi.fn(), openCreateTask: vi.fn() },
        inboxCount: 0,
      } as never),
    );
  });

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await renderScreen();
  await act(async () => {
    button("我的工作区")!.click();
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe("工作区 → 我的工作区", () => {
  it("场景工作区 / 工作流是可点入口，点按进入远程动作页", async () => {
    const scene = button("场景工作区");
    const workflow = button("工作流");
    expect(scene).not.toBeNull();
    expect(workflow).not.toBeNull();
    // 与 FeatureIconPlaceholder grid 同高（92dp），真实入口与占位混排对齐
    expect(scene!.getAttribute("data-min-height")).toBe("92");
    expect(workflow!.getAttribute("data-min-height")).toBe("92");
    expect(scene!.getAttribute("aria-description")).toContain("已配对电脑");
    expect(workflow!.getAttribute("aria-description")).toContain("工作流");

    await act(async () => {
      scene!.click();
    });
    expect(push).toHaveBeenLastCalledWith("remote_actions");
    await act(async () => {
      workflow!.click();
    });
    expect(push).toHaveBeenLastCalledWith("remote_actions");
  });

  it("开发工作台 / 工作现场仍是不可点的灰色占位，不出现为按钮", () => {
    for (const label of ["开发工作台", "工作现场"]) {
      expect(button(label)).toBeNull();
      const placeholder = host.querySelector(`[aria-label^="${label}，移动端暂未接入"]`);
      expect(placeholder).not.toBeNull();
      expect(placeholder!.getAttribute("data-disabled")).toBe("true");
      expect(placeholder!.getAttribute("aria-label")).toContain("桌面端");
    }
  });

  it("说明文案只把开发工作台 / 工作现场列为未接入，不再说四项全部未接入", () => {
    const text = host.textContent ?? "";
    expect(text).toContain("已接入远程动作：场景工作区、工作流");
    expect(text).toContain("仅桌面端：开发工作台、工作现场");
    expect(text).not.toContain("都需要桌面端工作区数据");
  });
});
