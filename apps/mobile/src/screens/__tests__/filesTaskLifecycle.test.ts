/* @vitest-environment jsdom */
// 真实页面、任务协调器、SQLite 与 fileIo；只替换原生宿主和网络边界。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { closeDatabase, openDatabase } from "../../db/database";
import type { PairedConnection } from "../../db/syncConnection";
import { __resetFs, File } from "../../test/mocks/expo-file-system";
import type { FileClient, RemoteFile } from "../../lib/sync/files";
import { sha256Hex } from "../../lib/sync/sha256";

const page = vi.hoisted(() => ({
  coordinator: null as ReturnType<typeof import("../../lib/sync/fileTransferTasks")["createFileTransferCoordinator"]> | null,
  client: null as FileClient | null,
  meta: null as PairedConnection | null,
  toast: vi.fn(),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const host = (tag: string) => (props: Record<string, unknown>) => React.createElement(tag,
    { "aria-label": props.accessibilityLabel as string | undefined }, props.children as React.ReactNode);
  return { View: host("div"), Text: host("span"), ScrollView: host("div"),
    ActivityIndicator: host("span"), RefreshControl: () => null,
    Alert: { alert: vi.fn() }, StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 } };
});
vi.mock("../../components/AppBar", async () => ({ AppBar: (props: { title: string }) => React.createElement("div", null, props.title) }));
vi.mock("../../components/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/FileTypeIcon", () => ({ FileTypeIcon: () => null, fileTypeOf: () => "text" }));
vi.mock("../../components/GlassCard", async () => ({ GlassCard: (props: { children: React.ReactNode }) => React.createElement("div", null, props.children) }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../components/PressableScale", async () => ({
  PressableScale: (props: { children: React.ReactNode; onPress?: () => void; disabled?: boolean; accessibilityLabel?: string }) =>
    React.createElement("button", { onClick: props.onPress, disabled: props.disabled, "aria-label": props.accessibilityLabel }, props.children),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: page.toast }) }));
vi.mock("../../feedback/ToastLayoutProvider", () => ({ useToastBottomAnchor: () => ({ onLayout() {} }) }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
vi.mock("../../theme/ThemeProvider", async () => {
  const { palette } = await import("../../theme/tokens");
  return { useTheme: () => ({ tokens: palette("light"), scheme: "light" }) };
});
vi.mock("../../db/syncConnection", () => ({ loadConnection: async () => page.meta, readToken: async () => "b".repeat(64) }));
vi.mock("../../lib/sync/secureFetch", () => ({ createSecureFetch: () => async () => { throw new Error("unexpected network"); } }));
vi.mock("../../lib/sync/files", async (original) => {
  const actual = await original<typeof import("../../lib/sync/files")>();
  return { ...actual, createFileClient: () => page.client };
});
vi.mock("../../lib/sync/fileTransferTasks", async (original) => {
  const actual = await original<typeof import("../../lib/sync/fileTransferTasks")>();
  return { ...actual, fileTransferTasks: {
    subscribe: (callback: (id?: string) => void) => page.coordinator!.subscribe(callback),
    list: () => page.coordinator!.list(), get: (id: string) => page.coordinator!.get(id),
    recordOpenFailure: (uri: string, error: string, unavailable?: boolean) => page.coordinator!.recordOpenFailure(uri, error, unavailable),
    resume: (id: string) => page.coordinator!.resume(id),
  } };
});
vi.mock("../../lib/sync/linkState", () => ({
  useLinkState: () => ({ loaded: true, authorization: "paired", connection: "online", lastSuccessAt: null }),
  AUTHORIZATION_LABEL: { paired: "已配对" }, CONNECTION_LABEL: { online: "在线" },
  authorizationTone: () => "ok", connectionTone: () => "ok", hydrateLinkState: async () => {},
  reportLinkChecking() {}, reportLinkFailure() {}, reportLinkOnline() {}, reportLinkUnknown() {},
}));

import { createFileTransferCoordinator, fileTransferIdentity } from "../../lib/sync/fileTransferTasks";
import { FilesScreen } from "../FilesScreen";

const mounts: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> = [];
async function mount() {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); mounts.push({ root, host });
  await act(async () => { root.render(React.createElement(FilesScreen, { nav: { push() {}, back() {} } })); });
  await act(async () => { await Promise.resolve(); });
  return { root, host };
}

beforeEach(async () => {
  await closeDatabase(); await openDatabase(); __resetFs();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const { root, host } of mounts.splice(0)) { await act(async () => root.unmount()); host.remove(); }
  page.coordinator?.setForeground(false); await page.coordinator?.drain();
  await closeDatabase();
});

it("FilesScreen 接入在途任务、卸载、完成后重挂载仍展示本机已保存结果", async () => {
  page.meta = { baseUrl: "https://desktop:47822", host: "desktop", port: 47822,
    serverName: "电脑", deviceId: "device-a", platform: "android", instanceId: "desktop-a",
    fingerprint: "aabbccdd", tlsFingerprint: "a".repeat(64), pairedAt: "2026-12-06T00:00:00Z", lastSeenAt: null };
  const bytes = Uint8Array.from([1, 2, 3, 4]);
  const remote: RemoteFile = { id: "f".repeat(32), direction: "to_phone", name: "page-result.txt",
    size: 4, sha256: sha256Hex(bytes), status: "ready", chunk_size: 4, chunks: 1, received_chunks: 1,
    created_at: "2026-12-06T00:00:00Z", updated_at: "2026-12-06T00:00:00Z", completed_at: null };
  let release!: () => void; let entered!: () => void;
  const block = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  page.client = {
    list: async () => [remote], create: async () => remote, uploadChunk: async () => remote, complete: async () => remote,
    downloadChunk: async () => { entered(); await block; return bytes; }, remove: vi.fn(),
    importToShelf: async () => remote, shelfGroups: async () => [], cancel: vi.fn(), cancelList: vi.fn(),
  };
  page.coordinator = createFileTransferCoordinator({ connection: async () => page.meta,
    token: async () => "b".repeat(64), client: async () => page.client! });
  page.coordinator.setForeground(true);
  await page.coordinator.enqueueDownload(remote, "mem://page-result", fileTransferIdentity(page.meta));
  await started;
  const first = await mount();
  expect(first.host.textContent).toContain("传输中");
  await act(async () => first.root.unmount()); mounts.splice(mounts.findIndex((entry) => entry.root === first.root), 1); first.host.remove();
  expect(page.client.cancel).not.toHaveBeenCalled();
  release(); await page.coordinator.drain();
  const second = await mount();
  expect(second.host.textContent).toContain("已完成");
  expect(second.host.querySelector('[aria-label="打开已接收 page-result.txt"]')).not.toBeNull();
  expect((await page.coordinator.list())[0].localUri).toBe("mem://page-result/page-result.txt");
  expect(page.client.remove).not.toHaveBeenCalled();

  new File("mem://page-result/page-result.txt").delete();
  await act(async () => {
    (second.host.querySelector('[aria-label="打开已接收 page-result.txt"]') as HTMLButtonElement).click();
  });
  expect((await page.coordinator.list())[0]).toMatchObject({ state: "failed", localUri: null });
  expect(second.host.querySelector('[aria-label="下载 page-result.txt"]')).not.toBeNull();
  await act(async () => {
    (second.host.querySelector('[aria-label="继续 page-result.txt"]') as HTMLButtonElement).click();
    await page.coordinator!.drain();
  });
  expect((await page.coordinator.list())[0].state).toBe("completed");
  expect(second.host.querySelector('[aria-label="打开已接收 page-result.txt"]')).not.toBeNull();
});
