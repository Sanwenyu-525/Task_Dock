/* @vitest-environment jsdom */
// 远程动作面板（S4.2）：目录渲染、按钮接线、未配对与目录读取失败的分支。
// 只替换网络边界（features/actions/service），页面、校验与幂等键都用真实实现。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RemoteActionsScreen } from "../RemoteActionsScreen";

const page = vi.hoisted(() => ({
  toast: vi.fn(),
  push: vi.fn(),
  back: vi.fn(),
  loadConnection: vi.fn(),
  readToken: vi.fn(),
  fetchCatalog: vi.fn(),
  runWorkflow: vi.fn(),
  cancelWorkflow: vi.fn(),
  launchScenario: vi.fn(),
  pushClipboard: vi.fn(),
}));

vi.mock("react-native", async () => {
  const R = await import("react");
  const host = (tag: string) => ({ children, style }: { children?: React.ReactNode; style?: unknown }) =>
    R.createElement(tag, { "data-style": style ? "styled" : undefined }, children);
  return {
    Text: host("span"),
    View: host("div"),
    ScrollView: host("div"),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    TextInput: (props: {
      accessibilityLabel?: string;
      value?: string;
      onChangeText?: (value: string) => void;
      placeholder?: string;
    }) =>
      R.createElement("textarea", {
        "aria-label": props.accessibilityLabel,
        placeholder: props.placeholder,
        value: props.value ?? "",
        onChange: (event: { target: { value: string } }) => props.onChangeText?.(event.target.value),
      }),
  };
});
vi.mock("../../components/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/GlassCard", () => ({
  GlassCard: ({ children }: React.PropsWithChildren) => React.createElement("div", null, children),
}));
vi.mock("../../components/SettingSection", () => ({
  SettingSection: ({ children, title }: React.PropsWithChildren<{ title?: string }>) =>
    React.createElement("section", { "data-title": title }, children),
}));
vi.mock("../../components/StatusPill", () => ({ StatusPill: () => null }));
vi.mock("../../components/PressableScale", () => ({
  PressableScale: (
    props: React.PropsWithChildren<{ onPress: () => void; disabled?: boolean; accessibilityLabel: string }>,
  ) =>
    React.createElement(
      "button",
      {
        "aria-label": props.accessibilityLabel,
        onClick: props.onPress,
        disabled: props.disabled,
      },
      props.children,
    ),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: page.toast }) }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0 }) }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));
vi.mock("../../db/syncConnection", () => ({
  loadConnection: page.loadConnection,
  readToken: page.readToken,
}));
vi.mock("../../features/actions/service", () => ({
  fetchCatalog: page.fetchCatalog,
  runWorkflow: page.runWorkflow,
  cancelWorkflow: page.cancelWorkflow,
  launchScenario: page.launchScenario,
  pushClipboard: page.pushClipboard,
  describeActionFailure: (record: { reason?: string; error?: string }) =>
    record.reason || record.error || "桌面端未执行该动作",
}));

const META = {
  baseUrl: "https://192.0.2.1:47822",
  host: "192.0.2.1",
  port: 47822,
  serverName: "书房电脑",
  deviceId: "phone",
  platform: "android",
  instanceId: "A",
  fingerprint: "12345678",
  tlsFingerprint: "b".repeat(64),
  pairedAt: "2026-12-19T00:00:00Z",
};

const CATALOG = {
  workflows: [
    {
      id: "wf-1",
      name: "早间例行",
      description: "打开工作台",
      enabled: true,
      stepCount: 3,
    },
    {
      id: "wf-off",
      name: "停用的流程",
      description: "",
      enabled: false,
      stepCount: 1,
    },
  ],
  scenarios: [
    { id: "sc-1", name: "写代码", appCount: 2, urlCount: 1, folderCount: 0 },
  ],
};

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = (label: string) =>
  act(async () => {
    button(label).click();
    await flushMicrotasks();
  });
const flushMicrotasks = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const renderScreen = async () => {
  await act(async () => {
    root.render(React.createElement(RemoteActionsScreen, { nav: { push: page.push, back: page.back } }));
    await flushMicrotasks();
  });
};
const typeInto = async (label: string, value: string) => {
  const input = host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const ACTION_ID = "0123456789abcdef0123456789abcdef";
const ok = (result?: Record<string, unknown>) => ({
  id: ACTION_ID,
  type: "workflow.run",
  status: "succeeded",
  result,
  createdAt: "2026-12-19T00:00:00Z",
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  page.loadConnection.mockResolvedValue(META);
  page.readToken.mockResolvedValue("t".repeat(64));
  page.fetchCatalog.mockResolvedValue(CATALOG);
  page.runWorkflow.mockResolvedValue(ok({ run_id: "12345678-aaaa-bbbb-cccc-123456789012" }));
  page.cancelWorkflow.mockResolvedValue(ok());
  page.launchScenario.mockResolvedValue(ok());
  page.pushClipboard.mockResolvedValue(ok());
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

describe("RemoteActionsScreen", () => {
  it("已配对：展示工作流与场景目录，停用的工作流不能点运行", async () => {
    await renderScreen();
    expect(host.textContent).toContain("书房电脑");
    expect(host.textContent).toContain("早间例行");
    expect(host.textContent).toContain("3 个步骤");
    expect(host.textContent).toContain("已停用");
    expect(host.textContent).toContain("写代码");
    expect(host.textContent).toContain("2 个应用 · 1 个网址 · 0 个目录");
    expect(button("运行工作流 停用的流程").disabled).toBe(true);
    expect(button("运行工作流 早间例行").disabled).toBe(false);
  });

  it("运行工作流：调用 runWorkflow(id, 幂等键) 并展示成功结果；取消走 cancelWorkflow", async () => {
    await renderScreen();
    await click("运行工作流 早间例行");
    expect(page.runWorkflow).toHaveBeenCalledTimes(1);
    const [workflowId, idempotencyKey] = page.runWorkflow.mock.calls[0] as [string, string];
    expect(workflowId).toBe("wf-1");
    expect(idempotencyKey).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(page.toast).toHaveBeenCalledWith("已在「书房电脑」上启动：早间例行", "success");
    expect(host.textContent).toContain("已启动 · 运行 12345678…");

    await click("取消运行工作流 早间例行");
    expect(page.cancelWorkflow).toHaveBeenCalledTimes(1);
    expect((page.cancelWorkflow.mock.calls[0] as [string, string])[0]).toBe("wf-1");
    expect(host.textContent).toContain("已请求取消运行");
  });

  it("动作执行失败时如实显示桌面端给的原因，不报成功", async () => {
    page.runWorkflow.mockResolvedValue({
      id: ACTION_ID,
      type: "workflow.run",
      status: "failed",
      error: "action_target_not_found",
      reason: "工作流不存在",
      createdAt: "2026-12-19T00:00:00Z",
    });
    await renderScreen();
    await click("运行工作流 早间例行");
    expect(page.toast).toHaveBeenCalledWith("没有执行：工作流不存在", "danger");
    expect(host.textContent).toContain("工作流不存在");
  });

  it("进入场景：调用 launchScenario(id, 幂等键)", async () => {
    await renderScreen();
    await click("进入场景 写代码");
    expect(page.launchScenario).toHaveBeenCalledTimes(1);
    expect((page.launchScenario.mock.calls[0] as [string, string])[0]).toBe("sc-1");
    expect(host.textContent).toContain("已让电脑进入该场景");
  });

  it("剪贴板：输入文本后可发送，空文本时按钮禁用", async () => {
    await renderScreen();
    expect(button("发送到电脑剪贴板").disabled).toBe(true);
    await typeInto("要发送到电脑剪贴板的文本", "把这段文字送到电脑");
    await act(async () => {
      await flushMicrotasks();
    });
    expect(button("发送到电脑剪贴板").disabled).toBe(false);
    await click("发送到电脑剪贴板");
    expect(page.pushClipboard).toHaveBeenCalledTimes(1);
    const [text, key] = page.pushClipboard.mock.calls[0] as [string, string];
    expect(text).toBe("把这段文字送到电脑");
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(host.textContent).toContain("已写入电脑剪贴板");
  });

  it("未配对：不读目录，点「去配对」进入配对页", async () => {
    page.loadConnection.mockResolvedValue(null);
    page.readToken.mockResolvedValue(null);
    await renderScreen();
    expect(page.fetchCatalog).not.toHaveBeenCalled();
    expect(host.textContent).toContain("尚未配对");
    await click("去配对");
    expect(page.push).toHaveBeenCalledWith("pairing");
  });

  it("目录读取失败：显示原因并可重试成功", async () => {
    page.fetchCatalog.mockRejectedValueOnce(new Error("连接超时"));
    await renderScreen();
    expect(host.textContent).toContain("读取目录失败");
    expect(host.textContent).toContain("连接超时");
    expect(host.textContent).not.toContain("早间例行");
    await click("重新读取目录");
    expect(page.fetchCatalog).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("早间例行");
    expect(host.textContent).not.toContain("读取目录失败");
  });
});