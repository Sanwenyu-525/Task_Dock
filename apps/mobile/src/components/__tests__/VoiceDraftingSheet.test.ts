/* @vitest-environment jsdom */
// J 口述面板的真实识别副作用与取消/插入/灵感/权限路径。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { VoiceDraftingSheet } from "../VoiceDraftingSheet";

const rnState = vi.hoisted(() => ({
  appStateListeners: [] as Array<(state: string) => void>,
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (key === "children" || key === "style" || key === "hitSlop") continue;
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole") next.role = value;
      else if (key === "accessibilityState") next["aria-disabled"] = String(
        (value as { disabled?: boolean }).disabled ?? false,
      );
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
      { ...clean(props), onClick: props.onPress as (() => void) | undefined },
      props.children as React.ReactNode,
    );
  return {
    View: host("div"),
    Text: host("span"),
    Pressable,
    ActivityIndicator: host("div"),
    Animated: {
      View: host("div"),
      Value: class {
        stopAnimation() {}
      },
      timing: () => ({ start: () => undefined }),
      sequence: () => ({ start: () => undefined }),
      loop: () => ({ start: () => undefined, stop: () => undefined }),
    },
    Linking: { openSettings: vi.fn(async () => undefined) },
    AppState: {
      currentState: "active",
      addEventListener: (_type: string, listener: (state: string) => void) => {
        rnState.appStateListeners.push(listener);
        return {
          remove: () => {
            const index = rnState.appStateListeners.indexOf(listener);
            if (index >= 0) rnState.appStateListeners.splice(index, 1);
          },
        };
      },
    },
    PermissionsAndroid: {
      RESULTS: { GRANTED: "granted", DENIED: "denied" },
      PERMISSIONS: { RECORD_AUDIO: "android.permission.RECORD_AUDIO" },
      request: vi.fn(async () => "granted"),
    },
    StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1 },
  };
});

vi.mock("../BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement(
            "div",
            { role: "dialog", "aria-label": props.accessibilityLabel as string },
            props.children as React.ReactNode,
          )
        : null,
  };
});

vi.mock("../icons/AppIcon", () => ({ AppIcon: () => null }));
const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  createNote: vi.fn(async (_input: unknown) => ({ id: "note-1" })),
  getCapabilities: vi.fn(),
  listenOnce: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
  openServiceSettings: vi.fn(async () => true),
}));

vi.mock("../../feedback/ToastProvider", () => ({
  useToast: () => ({ showToast: mocks.toast }),
}));
vi.mock("../../db/notes", () => ({ createNote: mocks.createNote }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0 }) }));
vi.mock("../../../modules/speech-recognition", () => ({
  getSpeechCapabilities: mocks.getCapabilities,
  listenOnce: mocks.listenOnce,
  stopSpeechListening: mocks.stop,
  cancelSpeechListening: mocks.cancel,
  openSpeechServiceSettings: mocks.openServiceSettings,
}));

const toastMock = mocks.toast;
const createNoteMock = mocks.createNote;
const getCapabilitiesMock = mocks.getCapabilities;
const listenOnceMock = mocks.listenOnce;
const cancelMock = mocks.cancel;
const openServiceSettingsMock = mocks.openServiceSettings;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];

beforeEach(() => {
  vi.clearAllMocks();
  rnState.appStateListeners.length = 0;
  getCapabilitiesMock.mockResolvedValue({
    available: true,
    onDevice: false,
    permission: true,
    sdkInt: 34,
    servicePackage: null,
    reason: null,
  });
});

afterEach(() => {
  while (mounted.length) {
    const item = mounted.pop()!;
    act(() => item.root.unmount());
    item.host.remove();
  }
});

function mount(props: {
  selection?: { start: number; end: number };
  onInsert?: (...args: unknown[]) => void;
  onClose?: () => void;
} = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onInsert = props.onInsert ?? vi.fn();
  const onClose = props.onClose ?? vi.fn();
  act(() => {
    root.render(
      React.createElement(VoiceDraftingSheet, {
        visible: true,
        chapterTitle: "退潮后的航线",
        content: "旧码头露出黑色礁石。",
        selection: props.selection ?? { start: 0, end: 0 },
        onClose,
        onInsert,
      }),
    );
  });
  mounted.push({ root, host });
  return { host, onInsert, onClose };
}

function button(host: HTMLElement, label: string): HTMLButtonElement {
  const el = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!el) throw new Error(`缺少按钮：${label}`);
  return el;
}

async function click(el: Element) {
  await act(async () => {
    (el as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function emitAppState(state: string) {
  act(() => {
    rnState.appStateListeners.forEach((listener) => listener(state));
  });
}

async function waitForText(host: HTMLElement, text: string) {
  for (let i = 0; i < 30; i += 1) {
    if (host.textContent?.includes(text)) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error(`等待文本超时：${text}；实际：${host.textContent}`);
}

function deferredListen() {
  let resolve: (value: { text: string; onDevice: boolean }) => void = () => undefined;
  const promise = new Promise<{ text: string; onDevice: boolean }>((res) => {
    resolve = res;
  });
  listenOnceMock.mockReturnValue(promise);
  return { resolve };
}

describe("VoiceDraftingSheet", () => {
  it("取消听写只释放麦克风并关闭，不插入草稿", async () => {
    deferredListen();
    const { host, onInsert, onClose } = mount();
    await waitForText(host, "正在听写");

    await click(button(host, "取消口述"));

    expect(cancelMock).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onInsert).not.toHaveBeenCalled();
  });

  it("停止并识别成功后，无选区走光标插入；有选区走替换", async () => {
    const listen = deferredListen();
    const cursor = mount({ selection: { start: 3, end: 3 } });
    await waitForText(cursor.host, "正在听写");
    await click(button(cursor.host, "停止口述并预览"));
    await act(async () => {
      listen.resolve({ text: "灯塔还亮着。", onDevice: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForText(cursor.host, "插入光标处");
    await click(button(cursor.host, "插入光标处"));

    expect(cursor.onInsert).toHaveBeenCalledWith(
      "灯塔还亮着。",
      "cursor",
      { start: 3, end: 3 },
      { onDevice: false },
    );

    const replaceListen = deferredListen();
    const replace = mount({ selection: { start: 0, end: 5 } });
    await waitForText(replace.host, "正在听写");
    await click(button(replace.host, "停止口述并预览"));
    await act(async () => {
      replaceListen.resolve({ text: "新句子", onDevice: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForText(replace.host, "替换所选");
    await click(button(replace.host, "替换所选文字"));

    expect(replace.onInsert).toHaveBeenCalledWith(
      "新句子",
      "replace",
      { start: 0, end: 5 },
      { onDevice: true },
    );
  });

  it("聆听过程中收到 partial 立即显示，停止后进入预览", async () => {
    const listen = deferredListen();
    const { host } = mount();
    await waitForText(host, "正在听写");

    const firstCall = listenOnceMock.mock.calls[0][0] as {
      onPartial?: (text: string) => void;
    };
    await act(async () => {
      firstCall.onPartial?.("隧道尽头");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForText(host, "隧道尽头");

    await click(button(host, "停止口述并预览"));
    await act(async () => {
      listen.resolve({ text: "隧道尽头亮起一盏灯。", onDevice: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForText(host, "插入光标处");
    expect(host.textContent).toContain("隧道尽头亮起一盏灯。");
  });

  it("一段自然结束后自动重启下一段，停止时合并两段且不重复", async () => {
    let segment = 0;
    let resolveFirst: (value: { text: string; onDevice: boolean }) => void =
      () => undefined;
    let resolveSecond: (value: { text: string; onDevice: boolean }) => void =
      () => undefined;
    listenOnceMock.mockImplementation(() => {
      segment += 1;
      if (segment === 1) {
        return new Promise<{ text: string; onDevice: boolean }>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise<{ text: string; onDevice: boolean }>((resolve) => {
        resolveSecond = resolve;
      });
    });

    const { host } = mount();
    await waitForText(host, "正在听写");

    await act(async () => {
      resolveFirst({ text: "第一句。", onDevice: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // 段间重启间隔 180ms，等待第二次识别启动。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 280));
    });
    expect(listenOnceMock).toHaveBeenCalledTimes(2);

    const secondCall = listenOnceMock.mock.calls[1][0] as {
      onPartial?: (text: string) => void;
    };
    await act(async () => {
      secondCall.onPartial?.("第二");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForText(host, "第一句。第二");

    await click(button(host, "停止口述并预览"));
    await act(async () => {
      resolveSecond({ text: "第二句。", onDevice: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForText(host, "插入光标处");
    expect(host.textContent).toContain("第一句。第二句。");
  });

  it("空识别不插入并显示重试；存灵感落库且不改草稿", async () => {
    const listen = deferredListen();
    const { host, onInsert } = mount();
    await waitForText(host, "正在听写");
    await click(button(host, "停止口述并预览"));
    await act(async () => {
      listen.resolve({ text: "   \n", onDevice: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForText(host, "没听清，再试一次");
    expect(onInsert).not.toHaveBeenCalled();

    const successListen = deferredListen();
    await click(button(host, "再试一次"));
    await waitForText(host, "正在听写");
    // 连续听写模式下，一段定稿后会继续监听；用户点“停止”才进入确认预览。
    await click(button(host, "停止口述并预览"));
    await act(async () => {
      successListen.resolve({ text: "只存灵感的一段。", onDevice: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForText(host, "存为灵感");
    await click(button(host, "存为灵感"));

    expect(createNoteMock).toHaveBeenCalledOnce();
    const note = createNoteMock.mock.calls[0][0] as { title: string; body: string };
    expect(note.title).toContain("口述片段·退潮后的航线");
    expect(note.body).toContain("只存灵感的一段。");
    expect(toastMock).toHaveBeenCalledWith(`已存为灵感：${note.title}`);
    expect(onInsert).not.toHaveBeenCalled();
  });

  it("权限拒绝显示去设置；不可用显示原因", async () => {
    const RN = await import("react-native");
    // 仅本用例拒绝：clearAllMocks 不会清掉持久 mockImplementation，
    // 否则 DENIED 会泄漏到后面“授权后重新读取能力”的复验用例。
    vi.mocked(RN.PermissionsAndroid.request).mockResolvedValueOnce(
      RN.PermissionsAndroid.RESULTS.DENIED,
    );
    getCapabilitiesMock.mockResolvedValueOnce({
      available: true,
      onDevice: false,
      permission: false,
      sdkInt: 34,
      servicePackage: null,
      reason: null,
    });
    const denied = mount();
    await waitForText(denied.host, "需要麦克风权限才能口述");
    await click(button(denied.host, "去设置"));
    const { Linking } = await import("react-native");
    expect(Linking.openSettings).toHaveBeenCalledOnce();

    getCapabilitiesMock.mockResolvedValueOnce({
      available: false,
      onDevice: false,
      permission: true,
      sdkInt: 34,
      servicePackage: null,
      reason: "没有可用的语音识别服务",
    });
    const unavailable = mount();
    await waitForText(unavailable.host, "没有可用的语音识别服务");
  });

  it("授权后重新读取能力：语音服务自身缺权限不被误判为 TaskDock 缺权限", async () => {
    getCapabilitiesMock
      .mockResolvedValueOnce({
        available: true,
        onDevice: false,
        permission: false,
        sdkInt: 34,
        servicePackage: null,
        reason: null,
      })
      .mockResolvedValueOnce({
        available: true,
        onDevice: false,
        permission: true,
        sdkInt: 34,
        servicePackage: "com.vivo.ai.copilot",
        reason: null,
      });
    listenOnceMock.mockRejectedValueOnce({
      code: "permission",
      message: "缺少麦克风权限，请在系统设置中允许",
    });

    const { host } = mount();
    await waitForText(host, "系统语音服务未获麦克风权限");
    expect(host.textContent).not.toContain("需要麦克风权限才能口述");
    expect(getCapabilitiesMock).toHaveBeenCalledTimes(2);
    expect(listenOnceMock).toHaveBeenCalledTimes(1);
  });

  it("语音服务有包名时显示一句短指引，去开启打开该服务设置，回前台自动复验", async () => {
    getCapabilitiesMock.mockResolvedValueOnce({
      available: true,
      onDevice: false,
      permission: true,
      sdkInt: 34,
      servicePackage: "com.vivo.ai.copilot",
      reason: null,
    });
    listenOnceMock
      .mockRejectedValueOnce({ code: "permission", message: "缺少麦克风权限" })
      .mockResolvedValueOnce({ text: "再次听写的内容", onDevice: false });

    const { host } = mount();
    await waitForText(host, "系统语音服务未获麦克风权限");
    expect(host.textContent).toContain("请在系统设置中为语音服务开启麦克风权限。");
    expect(host.textContent).not.toContain("需要麦克风权限才能口述");
    expect(host.querySelector('button[aria-label="去开启"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="去设置"]')).toBeNull();

    await click(button(host, "去开启"));
    expect(openServiceSettingsMock).toHaveBeenCalledWith("com.vivo.ai.copilot");

    // 从设置返回前台：仍在服务权限面板时自动重试一次。
    emitAppState("active");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(listenOnceMock).toHaveBeenCalledTimes(2);
  });

  it("拿不到语音服务包名时给手动路径，点击仅提示，不跳 TaskDock 设置", async () => {
    getCapabilitiesMock.mockResolvedValueOnce({
      available: true,
      onDevice: false,
      permission: true,
      sdkInt: 34,
      servicePackage: null,
      reason: null,
    });
    listenOnceMock.mockRejectedValueOnce({ code: "permission", message: "缺少麦克风权限" });

    const { host } = mount();
    await waitForText(host, "系统语音服务未获麦克风权限");
    expect(host.textContent).toContain(
      "请在系统设置 → 应用管理 → 语音服务中开启麦克风权限。",
    );

    await click(button(host, "去开启"));
    expect(openServiceSettingsMock).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith(
      "请到系统设置 → 应用管理 → 语音服务中开启麦克风权限",
      "danger",
    );
    const { Linking } = await import("react-native");
    expect(Linking.openSettings).not.toHaveBeenCalled();
  });

  it("打开语音服务设置失败时 toast 兜底，不跳 TaskDock 自己的应用信息", async () => {
    getCapabilitiesMock.mockResolvedValueOnce({
      available: true,
      onDevice: false,
      permission: true,
      sdkInt: 34,
      servicePackage: "com.vivo.ai.copilot",
      reason: null,
    });
    listenOnceMock.mockRejectedValueOnce({ code: "permission", message: "缺少麦克风权限" });
    openServiceSettingsMock.mockResolvedValueOnce(false);

    const { host } = mount();
    await waitForText(host, "系统语音服务未获麦克风权限");
    await click(button(host, "去开启"));

    expect(toastMock).toHaveBeenCalledWith(
      "请到系统设置 → 应用管理 → 语音服务中开启麦克风权限",
      "danger",
    );
    const { Linking } = await import("react-native");
    expect(Linking.openSettings).not.toHaveBeenCalled();
  });
});
