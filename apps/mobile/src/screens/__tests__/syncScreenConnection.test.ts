/* @vitest-environment jsdom */
// 用实际页面、配对存储、链路状态和 ping 客户端，手动控制异步响应返回的顺序。
import * as SecureStore from "expo-secure-store";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { insertAttachmentInTx } from "../../db/attachments";
import { addCapture } from "../../db/captures";
import { closeDatabase, getDatabase, openDatabase } from "../../db/database";
import * as lifeSync from "../../db/lifeSync";
import { loadConnection, saveConnection } from "../../db/syncConnection";
import * as syncDb from "../../db/sync";
import type { SyncLastResult } from "../../db/sync";
import { AppError } from "../../lib/errors";
import { loadSyncStatus, saveAutoSyncSettings } from "../../lib/sync/autoSync";
import { __resetLinkState, getLinkState, reportLinkPaired } from "../../lib/sync/linkState";
import type { FetchLike, HttpResponseLike } from "../../lib/sync/pairClient";
import { DeviceScreen } from "../DeviceScreen";
import { SyncScreen } from "../SyncScreen";

const page = vi.hoisted(() => ({
  alert: vi.fn<(title: string, body: string, buttons: { onPress?: () => void }[]) => void>(),
  toast: vi.fn(),
  fetch: vi.fn<FetchLike>(),
  sync: vi.fn<() => Promise<SyncLastResult>>(),
  transfer: vi.fn(),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const host = (tag: string) => ({ children }: { children?: React.ReactNode }) =>
    React.createElement(tag, null, children);
  return {
    Text: host("span"), View: host("div"), ScrollView: host("div"),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Alert: { alert: page.alert },
  };
});
vi.mock("../../components/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/Badge", () => ({ Badge: () => null }));
vi.mock("../../components/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/EntryRow", () => ({ EntryRow: () => null }));
vi.mock("../../components/FeatureIconPlaceholder", () => ({ FeatureIconPlaceholder: () => null }));
vi.mock("../../components/StatusPill", () => ({ StatusPill: () => null }));
vi.mock("../../components/GlassCard", () => ({ GlassCard: ({ children }: React.PropsWithChildren) => children }));
vi.mock("../../components/SettingSection", () => ({ SettingSection: ({ children }: React.PropsWithChildren) => children }));
vi.mock("../../components/SettingRow", () => ({ SettingRow: () => null }));
vi.mock("../../components/SettingActionRow", () => ({ SettingActionRow: () => null }));
vi.mock("../../components/ToggleSwitch", () => ({ ToggleSwitch: () => null }));
vi.mock("../../components/PressableScale", () => ({
  PressableScale: (props: React.PropsWithChildren<{ onPress: () => void; disabled?: boolean; accessibilityLabel: string }>) =>
    React.createElement("button", {
      "aria-label": props.accessibilityLabel, onClick: props.onPress, disabled: props.disabled,
    }, props.children),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: page.toast }) }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0 }) }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));
vi.mock("../../lib/sync/secureFetch", () => ({ createSecureFetch: () => page.fetch }));
vi.mock("../../lib/sync/engine", () => ({ isSyncing: () => false, syncNow: page.sync }));
vi.mock("../../lib/sync/attachmentTransfer", () => ({ transferPendingAttachments: page.transfer }));

const meta = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "原电脑",
  deviceId: "phone", platform: "android", instanceId: "A", fingerprint: "12345678",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-12T00:00:00Z",
};
const syncResult = {
  at: 1, pulled: 8, applied: 8, deleted: 0, stale: 0, deferred: 0, rejected: 0, skipped: 0, pushed: 1, conflicts: 0,
};
const pingOk = { ok: true, status: 200, json: async () => ({ ok: true, server_name: meta.serverName }) };
const unauthorized = { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) };
const pairedAt = "2026-12-12T00:01:00Z";

function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = (label: string) => act(async () => { button(label).click(); });
const renderScreen = (screen: typeof SyncScreen) => act(async () => {
  root.render(React.createElement(screen, { nav: { back() {}, push() {} } }));
});

async function replaceConnection(sameDevice = false) {
  await act(async () => {
    await saveConnection({
      token: "c".repeat(64),
      meta: sameDevice ? meta : { ...meta, instanceId: "B", serverName: "新电脑" },
    });
    reportLinkPaired(pairedAt);
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  page.transfer.mockResolvedValue({ sent: 0 });
  page.alert.mockImplementation((_title, _body, buttons) => buttons[1].onPress?.());
  __resetLinkState();
  await openDatabase();
  await saveConnection({ token: "a".repeat(64), meta });
  await saveAutoSyncSettings({ autoTransferAttachments: true });
  host = document.createElement("div");
  root = createRoot(host);
  await renderScreen(SyncScreen);
  expect(host.textContent).toContain("原电脑");
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  await closeDatabase();
});

it.each([pingOk, unauthorized])("换配后迟到的 ping $status 不得改写新连接、授权或提示", async (response) => {
  const ping = pending<HttpResponseLike>();
  page.fetch.mockReturnValueOnce(ping.promise);
  await click("测试连接");
  expect(getLinkState().connection).toBe("checking");
  await replaceConnection();
  await act(async () => ping.resolve(response));
  expect(await loadConnection()).toMatchObject({ instanceId: "B", lastSeenAt: null });
  expect(getLinkState()).toMatchObject({ authorization: "paired", connection: "unknown", lastSuccessAt: pairedAt });
  expect(page.toast).not.toHaveBeenCalled();
  expect(host.textContent).toContain("新电脑");
  expect(button("测试连接").disabled).toBe(false);
});

it("解除配对后迟到的探活不能恢复已配对状态", async () => {
  const ping = pending<HttpResponseLike>();
  page.fetch.mockReturnValueOnce(ping.promise);
  await click("测试连接");
  await click("解除本机配对");
  await act(async () => ping.resolve(pingOk));
  expect(await loadConnection()).toBeNull();
  expect(getLinkState().authorization).toBe("unpaired");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("已解除本机配对", "success", "bottom");
  expect(host.textContent).not.toContain("原电脑");
});

it("旧页面不能拿重新授权后的令牌发出探活", async () => {
  await saveConnection({ token: "c".repeat(64), meta });
  page.fetch.mockResolvedValueOnce(pingOk);
  await click("测试连接");
  expect(page.fetch.mock.calls.length).toBe(0);
  expect(page.toast).not.toHaveBeenCalled();
});

it("读取令牌时发生重配，旧读取结果不可报告令牌缺失", async () => {
  const reading = pending<string | null>();
  const token = vi.spyOn(SecureStore, "getItemAsync").mockReturnValueOnce(reading.promise);
  await click("测试连接");
  expect(token).toHaveBeenCalledTimes(1);
  await act(async () => {
    const write = saveConnection({ token: "c".repeat(64), meta });
    reading.resolve(null);
    await write;
    reportLinkPaired(pairedAt);
  });
  expect(page.fetch).not.toHaveBeenCalled();
  expect(page.toast).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("令牌缺失");
});

it("本轮正常探活记录时间，授权拒绝仍可见", async () => {
  page.fetch.mockResolvedValueOnce(pingOk).mockResolvedValueOnce(unauthorized);
  await click("测试连接");
  expect(getLinkState().connection).toBe("online");
  expect((await loadConnection())?.lastSeenAt).toBe(getLinkState().lastSuccessAt);
  expect(page.toast).toHaveBeenCalledWith("连接正常：原电脑", "success", "bottom");
  await click("测试连接");
  expect(getLinkState().authorization).toBe("auth_invalid");
  expect(page.toast).toHaveBeenCalledWith(expect.stringContaining("令牌已失效"), "danger", "bottom");
});

it("缺少固定指纹时拒绝探活并提示重新配对", async () => {
  await act(async () => {
    await saveConnection({ token: "a".repeat(64), meta: { ...meta, tlsFingerprint: "" } });
    reportLinkPaired(pairedAt);
  });
  await click("测试连接");
  expect(page.fetch.mock.calls.length).toBe(0);
  expect(getLinkState().authorization).toBe("security_error");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("缺少桌面端 TLS 指纹，请重新扫码配对", "danger", "bottom");
});

it("旧探活被拒绝时，新探活仍在进行", async () => {
  const oldPing = pending<HttpResponseLike>();
  const newPing = pending<HttpResponseLike>();
  page.fetch.mockReturnValueOnce(oldPing.promise).mockReturnValueOnce(newPing.promise);
  await click("测试连接");
  await replaceConnection();
  await click("测试连接");
  expect(page.fetch.mock.calls.length).toBe(2);
  await act(async () => oldPing.resolve(unauthorized));
  expect(getLinkState()).toMatchObject({ authorization: "paired", connection: "checking" });
  expect(button("测试连接").disabled).toBe(true);
  expect(page.toast).not.toHaveBeenCalled();
  await act(async () => newPing.resolve({ ...pingOk, json: async () => ({ ok: true }) }));
  expect(button("测试连接").disabled).toBe(false);
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("连接正常：新电脑", "success", "bottom");
});

it.each(["成功", "失败"])("同一设备重新授权后，手动同步迟到的%s不提示或发送附件", async (result) => {
  const sync = pending<SyncLastResult>();
  page.sync.mockReturnValueOnce(sync.promise);
  await click("立即同步");
  expect(button("立即同步").disabled).toBe(true);
  await replaceConnection(true);
  await act(async () => {
    if (result === "成功") sync.resolve(syncResult);
    else sync.reject(new Error("旧连接断开"));
  });
  expect(page.toast).not.toHaveBeenCalled();
  expect(page.transfer).not.toHaveBeenCalled();
  expect(button("立即同步").disabled).toBe(false);
  expect(host.textContent).not.toContain("接收 8");
});

it("手动同步的配对取消静默结束，当前连接的真实失败照常提示", async () => {
  page.sync.mockRejectedValueOnce(new AppError("validation", "已换配", undefined, "cancelled"))
    .mockRejectedValueOnce(new Error("网络断开"));
  await click("立即同步");
  expect(page.toast).not.toHaveBeenCalled();
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("同步失败：网络断开", "danger", "bottom");
});

it("旧同步未返回也可以启动新同步，迟到的结果不解除新按钮的忙碌态", async () => {
  const oldSync = pending<SyncLastResult>();
  const newSync = pending<SyncLastResult>();
  page.sync.mockReturnValueOnce(oldSync.promise).mockReturnValueOnce(newSync.promise);
  await click("立即同步");
  await replaceConnection();
  await click("立即同步");
  expect(page.sync).toHaveBeenCalledTimes(2);
  await act(async () => oldSync.resolve(syncResult));
  expect(button("立即同步").disabled).toBe(true);
  expect(page.toast).not.toHaveBeenCalled();
  await act(async () => newSync.resolve({ ...syncResult, applied: 3 }));
  expect(button("立即同步").disabled).toBe(false);
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("同步完成：接收 3，发送 1", "success", "bottom");
});

it("同步成功后已经发起的附件传输，不把迟到的回执提示给另一配对", async () => {
  const transfer = pending<{ sent: number }>();
  page.sync.mockResolvedValueOnce(syncResult);
  page.transfer.mockReturnValueOnce(transfer.promise);
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("同步完成：接收 8，发送 1", "success", "bottom");
  expect(page.transfer).toHaveBeenCalledOnce();
  await replaceConnection();
  await act(async () => transfer.resolve({ sent: 1 }));
  expect(page.toast).toHaveBeenCalledOnce();
});

it.each(["成功", "失败"])("手动同步后刷新较慢，迟到的%s不能恢复原设备或启动附件发送", async (result) => {
  const slow = pending<number>();
  vi.spyOn(lifeSync, "countDeferredLifeChanges").mockReturnValueOnce(slow.promise);
  page.sync.mockResolvedValueOnce(syncResult);
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledOnce();
  await replaceConnection();
  await act(async () => {
    if (result === "成功") slow.resolve(4);
    else slow.reject(new Error("旧读取失败"));
  });
  expect(host.textContent).toContain("新电脑");
  expect(host.textContent).not.toContain("原电脑");
  expect(page.toast).toHaveBeenCalledOnce();
  expect(page.transfer).not.toHaveBeenCalled();
});

it.each(["成功", "失败"])("手动发送附件期间换配，迟到的%s不影响新设备的发送按钮和提示", async (result) => {
  const { capture } = await addCapture("附件测试");
  await insertAttachmentInTx(getDatabase(), "capture", capture!.id, {
    kind: "image", name: "test.jpg", mime: "image/jpeg", size: 3, localUri: "mem://test.jpg",
  }, Date.now());
  await act(async () => { await loadSyncStatus(); });
  const oldTransfer = pending<{ sent: number }>();
  const newTransfer = pending<{ sent: number }>();
  page.transfer.mockReturnValueOnce(oldTransfer.promise).mockReturnValueOnce(newTransfer.promise);
  const label = "发送待传附件到电脑";
  await click(label);
  await replaceConnection();
  await click(label);
  expect(page.transfer).toHaveBeenCalledTimes(2);
  await act(async () => {
    if (result === "成功") oldTransfer.resolve({ sent: 1 });
    else oldTransfer.reject(new Error("旧连接失败"));
  });
  expect(button(label).disabled).toBe(true);
  expect(page.toast).not.toHaveBeenCalled();
  await act(async () => newTransfer.resolve({ sent: 1 }));
  expect(button(label).disabled).toBe(false);
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("已发送 1 个附件到电脑", "success", "bottom");
});

for (const [name, screen] of [["同步页", SyncScreen], ["设备页", DeviceScreen]] as const) {
  it(`${name}解除弹窗只作用于用户看到的配对，迟到确认不得清理新连接或游标`, async () => {
    await renderScreen(screen);
    page.alert.mockImplementationOnce(() => {});
    await click("解除本机配对");
    expect(page.alert.mock.calls[0][1]).toContain("原电脑");
    await replaceConnection();
    await syncDb.saveSyncCursor("123");
    await act(async () => { page.alert.mock.calls[0][2][1].onPress?.(); });
    expect(await loadConnection()).toMatchObject({ instanceId: "B" });
    expect(await syncDb.loadSyncCursor()).toBe("123");
    expect(getLinkState().authorization).toBe("paired");
    expect(page.toast).not.toHaveBeenCalled();
    expect(host.textContent).toContain("新电脑");
  });

  it(`${name}凭据已解除但清理同步失败时退出配对态并说明清理失败`, async () => {
    await renderScreen(screen);
    vi.spyOn(syncDb, "resetSyncState").mockRejectedValueOnce(new Error("存储不可用"));
    await click("解除本机配对");
    expect(await loadConnection()).toBeNull();
    expect(getLinkState().authorization).toBe("unpaired");
    expect(host.textContent).not.toContain("原电脑");
    expect(button("配对新设备")).not.toBeNull();
    expect(page.toast.mock.calls.map(([text, tone]) => [text, tone])).toEqual([
      ["已解除本机配对，但同步状态清理失败：存储不可用", "warn"],
    ]);
  });

  it(`${name}解除期间又开始配对，旧解除结果不得覆盖新设备`, async () => {
    await renderScreen(screen);
    const cleanup = pending<void>();
    const reset = vi.spyOn(syncDb, "resetSyncState").mockReturnValueOnce(cleanup.promise);
    await click("解除本机配对");
    const wasDisabled = button("解除本机配对")?.disabled;
    const buttonText = button("解除本机配对")?.textContent;
    const pendingText = host.textContent;
    await act(async () => {
      const replacement = saveConnection({ token: "c".repeat(64), meta: { ...meta, instanceId: "B", serverName: "新电脑" } });
      cleanup.resolve();
      await replacement;
      reportLinkPaired(pairedAt);
    });
    expect(reset).toHaveBeenCalledOnce();
    expect(wasDisabled).toBe(true);
    expect(buttonText).toContain("正在解除");
    expect(pendingText).not.toContain("正在测试连接");
    expect(page.toast).not.toHaveBeenCalled();
    expect(getLinkState().authorization).toBe("paired");
    expect(host.textContent).toContain("新电脑");
  });
}
