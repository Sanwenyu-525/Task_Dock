/* @vitest-environment jsdom */
// J 口述面板的真实识别副作用与取消/插入/灵感/权限路径。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { VoiceDraftingSheet } from "../VoiceDraftingSheet";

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
}));

const toastMock = mocks.toast;
const createNoteMock = mocks.createNote;
const getCapabilitiesMock = mocks.getCapabilities;
const listenOnceMock = mocks.listenOnce;
const cancelMock = mocks.cancel;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];

beforeEach(() => {
  vi.clearAllMocks();
  getCapabilitiesMock.mockResolvedValue({
    available: true,
    onDevice: false,
    permission: true,
    sdkInt: 34,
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
    vi.mocked(RN.PermissionsAndroid.request).mockResolvedValue(
      RN.PermissionsAndroid.RESULTS.DENIED,
    );
    getCapabilitiesMock.mockResolvedValueOnce({
      available: true,
      onDevice: false,
      permission: false,
      sdkInt: 34,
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
      reason: "没有可用的语音识别服务",
    });
    const unavailable = mount();
    await waitForText(unavailable.host, "没有可用的语音识别服务");
  });
});
