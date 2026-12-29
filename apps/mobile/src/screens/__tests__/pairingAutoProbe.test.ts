/* @vitest-environment jsdom */
// 配对页真实流程：确认二维码 → /v1/pair → 自动 /v1/ping，把全局链路与本机 lastSeenAt 推进到在线。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  closeDatabase,
  openDatabase,
} from "../../db/database";
import {
  clearConnection,
  loadConnection,
  readToken,
} from "../../db/syncConnection";
import { __resetLinkState, getLinkState } from "../../lib/sync/linkState";
import {
  clearPendingPairing,
  offerPairingUri,
} from "../../lib/sync/pendingPairing";
import type { FetchLike, HttpResponseLike } from "../../lib/sync/pairClient";
import { PairingScreen } from "../PairingScreen";

const page = vi.hoisted(() => ({
  fetch: vi.fn<FetchLike>(),
  createSecureFetch: vi.fn(),
  toast: vi.fn(),
  back: vi.fn(),
  push: vi.fn(),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const host = (tag: string) => ({ children }: { children?: React.ReactNode }) =>
    React.createElement(tag, null, children);
  class Value {
    setValue() {}
    stopAnimation() {}
    interpolate() {
      return 0;
    }
  }
  return {
    Text: host("span"),
    View: host("div"),
    ScrollView: host("div"),
    TextInput: () => null,
    ActivityIndicator: () => null,
    Animated: {
      Value,
      View: host("div"),
      loop: () => ({ start() {}, stop() {} }),
      sequence: () => ({}),
      timing: () => ({ start() {}, stop() {} }),
    },
    Easing: { inOut: (fn: unknown) => fn, quad: (value: number) => value },
    Keyboard: { dismiss: vi.fn() },
    Alert: { alert: vi.fn() },
    Linking: { openSettings: vi.fn(async () => undefined) },
    Platform: { OS: "android" },
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFill: {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  };
});
vi.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: false, canAskAgain: true }, vi.fn(async () => ({ granted: true }))],
}));
vi.mock("../../components/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/Badge", () => ({ Badge: () => null }));
vi.mock("../../components/GlassCard", () => ({ GlassCard: ({ children }: React.PropsWithChildren) => children }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../components/PermissionSheet", () => ({ PermissionSheet: () => null }));
vi.mock("../../components/PressableScale", () => ({
  PressableScale: (props: React.PropsWithChildren<{ onPress: () => void; disabled?: boolean; accessibilityLabel: string }>) =>
    React.createElement(
      "button",
      { "aria-label": props.accessibilityLabel, onClick: props.onPress, disabled: props.disabled },
      props.children,
    ),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: page.toast }) }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0 }) }));
vi.mock("../../lib/keyboard", () => ({ useKeyboardHeight: () => 0 }));
vi.mock("../../lib/safeLog", () => ({ safeLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));
vi.mock("../../theme/MotionProvider", () => ({ useReduceMotion: () => true }));
vi.mock("../../lib/sync/secureFetch", () => ({
  createSecureFetch: (...args: unknown[]) => {
    page.createSecureFetch(...args);
    return page.fetch;
  },
  lastObservedServerFingerprint: () => null,
}));

const TOKEN = "e".repeat(64);
const TLS_FP = "f".repeat(64);
const PAIR_URI =
  "taskdock://pair?v=2&host=192.0.2.10&port=47822&code=123456&name=" +
  encodeURIComponent("书房电脑") +
  `&instance=inst-1&fp=1A2B3C4D&tls=${TLS_FP}`;

const pairOk: HttpResponseLike = {
  ok: true,
  status: 200,
  json: async () => ({
    api_version: 2,
    token: TOKEN,
    device_id: "device-1",
    server_name: "书房电脑",
    paired_at: "2026-12-26T07:00:00Z",
  }),
};
const pingOk: HttpResponseLike = {
  ok: true,
  status: 200,
  json: async () => ({ ok: true, server_name: "书房电脑", device_id: "device-1" }),
};

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

async function renderPairing() {
  await act(async () => {
    root.render(React.createElement(PairingScreen, { nav: { back: page.back, push: page.push } }));
  });
  expect(host.textContent).toContain("确认桌面端");
}

async function confirmPair() {
  await act(async () => {
    button("确认配对").click();
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  __resetLinkState();
  clearPendingPairing();
  await closeDatabase();
  await openDatabase();
  await clearConnection();
  host = document.createElement("div");
  root = createRoot(host);
  expect(offerPairingUri(PAIR_URI)).toBe(true);
});

afterEach(async () => {
  await act(async () => root.unmount());
  clearPendingPairing();
  vi.restoreAllMocks();
  await closeDatabase();
});

describe("配对成功后自动探测", () => {
  it("配对后自动 ping 成功：页面与链路状态都显示在线，本机记录 lastSeenAt", async () => {
    page.fetch.mockImplementation(async (url) => {
      if (url.endsWith("/v1/pair")) return pairOk;
      if (url.endsWith("/v1/ping")) return pingOk;
      throw new Error(`未预期的请求: ${url}`);
    });

    await renderPairing();
    await confirmPair();
    await vi.waitFor(() => expect(getLinkState().connection).toBe("online"));
    await act(async () => undefined);

    expect(host.textContent).toContain("配对成功");
    expect(host.textContent).toContain("授权「已配对」· 连接「在线」");
    expect(getLinkState()).toMatchObject({ authorization: "paired", connection: "online" });

    const urls = page.fetch.mock.calls.map(([url]) => url);
    expect(urls).toEqual(["https://192.0.2.10:47822/v1/pair", "https://192.0.2.10:47822/v1/ping"]);
    const [, pingInit] = page.fetch.mock.calls[1];
    expect(pingInit.method).toBe("GET");
    expect(pingInit.headers?.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(page.createSecureFetch).toHaveBeenLastCalledWith({ pin: TLS_FP }, null);
    expect((await loadConnection())?.lastSeenAt).toBeTruthy();
    expect(page.toast).not.toHaveBeenCalled();
  });

  it("配对后 ping 网络失败：配对仍成功，但显示已配对+离线且不弹提示、不删凭据", async () => {
    page.fetch.mockImplementation(async (url) => {
      if (url.endsWith("/v1/pair")) return pairOk;
      if (url.endsWith("/v1/ping")) throw new Error("ECONNREFUSED");
      throw new Error(`未预期的请求: ${url}`);
    });

    await renderPairing();
    await confirmPair();
    await vi.waitFor(() => expect(getLinkState().connection).toBe("offline"));
    await act(async () => undefined);

    expect(host.textContent).toContain("配对成功");
    expect(host.textContent).toContain("授权「已配对」· 连接「离线 · 电脑不可达」");
    expect(getLinkState()).toMatchObject({
      authorization: "paired",
      connection: "offline",
      lastFailure: "offline",
    });
    expect(await readToken()).toBe(TOKEN);
    expect((await loadConnection())?.lastSeenAt).toBeNull();
    expect(page.toast).not.toHaveBeenCalled();
  });
});