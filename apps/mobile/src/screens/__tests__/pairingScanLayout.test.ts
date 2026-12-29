/* @vitest-environment jsdom */
// 配对新设备页扫码态回归（2026-12-26）：
// 1) 布局：取景占满 AppBar 以下整块区域（从底部往上约 90%），取景窗在舞台正中，
//    权限提示、说明与 Personal Hub 入口收在底部面板；
// 2) 权限：未授权进入扫码态自动弹系统权限询问弹窗（每次进入扫码只自动问一次），拒绝一次后
//    仍继续弹系统询问；系统标记「不再询问」时不自动弹窗，面板主操作改为「手动输入配对码」、
//    「去系统设置」只作兜底文字链；主动切回扫码才弹应用自己的 PermissionSheet（不是原生 Alert）。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({
  requestPermission: vi.fn(async () => ({ granted: true, canAskAgain: true })),
  openSettings: vi.fn(async () => undefined),
  permission: { granted: false, canAskAgain: true } as { granted: boolean; canAskAgain: boolean },
  back: vi.fn(),
  push: vi.fn(),
}));

vi.mock("react-native", async () => {
  const R = await import("react");
  const flatten = (style: unknown): Record<string, unknown> => {
    if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten));
    return style && typeof style === "object" ? (style as Record<string, unknown>) : {};
  };
  const withStyle = (tag: string, extra = {}) => (props: {
    children?: React.ReactNode;
    style?: unknown;
    accessibilityLabel?: string;
    testID?: string;
  }) =>
    R.createElement(
      tag,
      {
        "data-style": JSON.stringify(flatten(props.style)),
        "aria-label": props.accessibilityLabel,
        ...extra,
      },
      props.children,
    );
  class Value {
    setValue() {}
    stopAnimation() {}
    interpolate() {
      return 0;
    }
  }
  return {
    Text: withStyle("span"),
    View: withStyle("div"),
    ScrollView: withStyle("div", { "data-scroll": "true" }),
    TextInput: () => null,
    ActivityIndicator: () => null,
    Animated: {
      Value,
      View: withStyle("div"),
      loop: () => ({ start() {}, stop() {} }),
      sequence: () => ({}),
      timing: () => ({ start() {}, stop() {} }),
    },
    Easing: { inOut: (fn: unknown) => fn, quad: (value: number) => value },
    Keyboard: { dismiss: vi.fn() },
    Linking: { openSettings: page.openSettings },
    Platform: { OS: "android" },
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFill: {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  };
});
vi.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [page.permission, page.requestPermission],
}));
vi.mock("../../components/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/Badge", () => ({ Badge: () => null }));
vi.mock("../../components/GlassCard", () => ({
  GlassCard: ({ children }: React.PropsWithChildren) => React.createElement("div", null, children),
}));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../components/PermissionSheet", () => ({
  PermissionSheet: (props: {
    visible: boolean;
    title: string;
    message: string;
    primaryLabel: string;
    onPrimary: () => void;
    fallbackLabel: string;
    onFallback: () => void;
  }) =>
    props.visible
      ? React.createElement(
          "div",
          { "data-permission-sheet": "true" },
          React.createElement("span", null, props.title),
          React.createElement("p", null, props.message),
          React.createElement(
            "button",
            { "aria-label": props.primaryLabel, onClick: props.onPrimary },
            props.primaryLabel,
          ),
          React.createElement(
            "button",
            { "aria-label": props.fallbackLabel, onClick: props.onFallback },
            props.fallbackLabel,
          ),
        )
      : null,
}));
vi.mock("../../components/PressableScale", () => ({
  PressableScale: (
    props: React.PropsWithChildren<{ onPress: () => void; disabled?: boolean; accessibilityLabel: string }>,
  ) =>
    React.createElement(
      "button",
      { "aria-label": props.accessibilityLabel, onClick: props.onPress, disabled: props.disabled },
      props.children,
    ),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("../../lib/keyboard", () => ({ useKeyboardHeight: () => 0 }));
vi.mock("../../lib/safeLog", () => ({ safeLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));
vi.mock("../../theme/MotionProvider", () => ({ useReduceMotion: () => true }));
vi.mock("../../db/syncConnection", () => ({
  loadConnection: vi.fn(async () => null),
  loadOrCreateDeviceUid: vi.fn(async () => "device-uid-test"),
  saveConnection: vi.fn(async () => undefined),
}));
vi.mock("../../lib/sync/linkState", () => ({
  AUTHORIZATION_LABEL: {},
  CONNECTION_LABEL: {},
  failureKindFromError: () => "unknown",
  hydrateLinkState: vi.fn(async () => undefined),
  reportLinkFailure: vi.fn(),
  reportLinkPaired: vi.fn(),
  useLinkState: () => ({ loaded: true, authorization: "unpaired", connection: "offline" }),
}));
vi.mock("../../lib/sync/pendingPairing", () => ({
  consumePendingPairing: () => null,
  subscribePendingPairing: () => () => undefined,
}));
vi.mock("../../lib/sync/postPairProbe", () => ({ probeConnectionAfterPairing: vi.fn() }));

import { PairingScreen } from "../PairingScreen";

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

const styleOf = (el: Element) => JSON.parse(el.getAttribute("data-style") ?? "{}") as Record<string, unknown>;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const sheet = () => host.querySelector<HTMLElement>('[data-permission-sheet="true"]');
const sheetButton = (label: string) =>
  sheet()?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null;

async function renderPairing() {
  await act(async () => {
    root.render(React.createElement(PairingScreen, { nav: { back: page.back, push: page.push } as never }));
  });
  await act(async () => undefined);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  page.permission = { granted: false, canAskAgain: true };
  page.requestPermission.mockResolvedValue({ granted: true, canAskAgain: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("配对新设备 · 扫码态布局", () => {
  it("取景占满 AppBar 以下整块舞台，取景窗居中，提示与入口收在底部面板", async () => {
    await renderPairing();

    // 扫码态不走滚动页：AppBar 之下就是整屏舞台
    expect(host.querySelector('[data-scroll="true"]')).toBeNull();
    const stage = host.firstElementChild!;
    expect(styleOf(stage).flex).toBe(1);

    // 取景窗：390 * 0.66 -> 257 的正方形，放在 flex:1 且两轴居中的容器里
    const scanWindow = Array.from(host.querySelectorAll("[data-style]")).find((el) => {
      const s = styleOf(el);
      return s.width === 257 && s.height === 257;
    });
    expect(scanWindow).not.toBeUndefined();
    const center = scanWindow!.parentElement!;
    expect(styleOf(center)).toMatchObject({ flex: 1, alignItems: "center", justifyContent: "center" });

    // 底部面板承载权限提示、取景说明、安全说明与 Personal Hub 入口
    expect(button("允许使用相机")).not.toBeNull();
    expect(host.textContent).toContain("将桌面端二维码放入框内");
    expect(host.textContent).toContain("配对码 120 秒内有效 · 仅限局域网");
    expect(button("打开 Personal Hub 配对")).not.toBeNull();
  });

  it("切到手动输入回到滚动表单，再切回扫描回到整屏取景", async () => {
    await renderPairing();

    await act(async () => button("手动输入")!.click());
    expect(host.querySelector('[data-scroll="true"]')).not.toBeNull();
    expect(host.textContent).toContain("连接并配对");
    expect(button("允许使用相机")).toBeNull();

    await act(async () => button("扫描二维码")!.click());
    expect(host.querySelector('[data-scroll="true"]')).toBeNull();
    expect(button("允许使用相机")).not.toBeNull();
  });
});

describe("配对新设备 · 相机权限交互", () => {
  it("未授权进入扫码态：自动弹一次系统权限询问，授权结果未知前不重复申请", async () => {
    await renderPairing();

    expect(page.requestPermission).toHaveBeenCalledTimes(1);
    expect(sheet()).toBeNull();

    // 切走再切回扫码态：视为重新进入扫码，再自动询问一次
    await act(async () => button("手动输入")!.click());
    expect(page.requestPermission).toHaveBeenCalledTimes(1);
    await act(async () => button("扫描二维码")!.click());
    expect(page.requestPermission).toHaveBeenCalledTimes(2);
  });

  it("拒绝一次但仍可再问：点「允许使用相机」继续弹系统权限，不引导去设置", async () => {
    page.requestPermission.mockResolvedValue({ granted: false, canAskAgain: true });

    await renderPairing();

    expect(page.requestPermission).toHaveBeenCalledTimes(1);
    expect(sheet()).toBeNull();
    expect(button("去系统设置开启相机")).toBeNull();
    expect(button("允许使用相机")).not.toBeNull();

    await act(async () => button("允许使用相机")!.click());
    expect(page.requestPermission).toHaveBeenCalledTimes(2);
    expect(page.openSettings).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();
  });

  it("自动申请后系统不再询问：不自动弹任何弹窗，面板主操作改为「手动输入配对码」，去设置仅作兜底文字链", async () => {
    page.requestPermission.mockResolvedValue({ granted: false, canAskAgain: false });

    await renderPairing();

    expect(page.requestPermission).toHaveBeenCalledTimes(1);
    expect(sheet()).toBeNull();
    expect(button("允许使用相机")).toBeNull();
    expect(host.textContent).toContain("相机权限已被系统关闭");

    // 主操作：改用不依赖相机的手动输入
    const manualPrimary = button("手动输入配对码");
    expect(manualPrimary).not.toBeNull();
    await act(async () => manualPrimary!.click());
    expect(host.querySelector('[data-scroll="true"]')).not.toBeNull();
    expect(host.textContent).toContain("连接并配对");

    // 回到扫码态，验证兜底文字链才走系统设置
    await act(async () => button("扫描二维码")!.click());
    expect(page.openSettings).not.toHaveBeenCalled();
    expect(button("去系统设置开启相机")).not.toBeNull();
    await act(async () => button("去系统设置开启相机")!.click());
    expect(page.openSettings).toHaveBeenCalledTimes(1);
  });

  it("系统已标记不再询问：进入不调用系统申请也不自动弹窗；手动切回「扫描二维码」才弹应用内 PermissionSheet", async () => {
    page.permission = { granted: false, canAskAgain: false };

    await renderPairing();

    expect(page.requestPermission).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();

    await act(async () => button("手动输入")!.click());
    expect(host.querySelector('[data-scroll="true"]')).not.toBeNull();

    // 主动切回扫码：弹应用自己的 PermissionSheet（不是原生 Alert），主操作是手动输入
    await act(async () => button("扫描二维码")!.click());
    expect(sheet()).not.toBeNull();
    expect(sheet()!.textContent).toContain("相机权限已关闭");
    expect(sheet()!.textContent).toContain("系统不再弹出相机授权询问");
    expect(sheetButton("手动输入配对码")).not.toBeNull();
    expect(sheetButton("去系统设置开启相机")).not.toBeNull();

    await act(async () => sheetButton("手动输入配对码")!.click());
    expect(sheet()).toBeNull();
    expect(host.querySelector('[data-scroll="true"]')).not.toBeNull();
    expect(host.textContent).toContain("连接并配对");

    // 再切回扫码：弹层兜底按钮仍然指向系统设置
    await act(async () => button("扫描二维码")!.click());
    await act(async () => sheetButton("去系统设置开启相机")!.click());
    expect(page.openSettings).toHaveBeenCalledTimes(1);
    expect(sheet()).toBeNull();
  });

  it("已有相机权限：不弹任何权限弹窗", async () => {
    page.permission = { granted: true, canAskAgain: true };

    await renderPairing();

    expect(page.requestPermission).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();
  });
});