/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NovelAnnotationRecoveryPanel } from "../NovelAnnotationRecoveryPanel";
import type { AnnotationRecoveryEntry, AnnotationRecoveryPage } from "../../db/novelAnnotationSync";

const fake = vi.hoisted(() => ({ read: vi.fn(), capture: vi.fn(), copy: vi.fn(), toast: vi.fn() }));
vi.mock("../../db/novelAnnotationSync", () => ({
  readAnnotationRecovery: fake.read,
  formatAnnotationRecoveryText: (entry: AnnotationRecoveryEntry, sourceName: string) => `${sourceName} ${entry.local.excerpt} ${entry.local.note}`,
}));
vi.mock("../../db/novelProgress", () => ({ captureNovelProgressPermit: fake.capture }));
vi.mock("../../features/tools/shared/nativeTools", () => ({ writeClipboard: fake.copy }));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: fake.toast }) }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }) }));
vi.mock("../icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("react-native", async () => {
  const React = await import("react");
  const host = (tag: string) => (props: Record<string, any>) => React.createElement(tag, { role: props.role }, props.children);
  return {
    View: host("div"), Text: host("span"), ActivityIndicator: (p: Record<string, any>) => React.createElement("span", { "aria-label": p.accessibilityLabel }),
    Pressable: (p: Record<string, any>) => React.createElement("button", { onClick: p.onPress, "aria-label": p.accessibilityLabel }, p.children),
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
  };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: Array<{ host: HTMLDivElement; root: ReturnType<typeof createRoot> }> = [];
const valid: AnnotationRecoveryEntry = {
  key: "retired:1", kind: "retired", annotationId: "fixture", local: { projectId: "p1", chapterId: "c1", paragraphIndex: 0,
    excerpt: "合法原文", note: "合法历史意见", anchorHash: null, chapterHash: null, timestamp: 1 }, localDeleted: false,
  server: null, serverDeleted: false, serverRev: 0, pending: null, resolution: null, eventAt: 2, state: "pending",
};
const page = (overrides: Partial<AnnotationRecoveryPage> = {}): AnnotationRecoveryPage => ({
  sourceBinding: "fixture-source", sourceName: "测试设备", projectId: "p1", entries: [], hasMore: false,
  unreadableCount: 0, unknownProjectCount: 0, ...overrides,
});
async function flush() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); }
type LegacyAnnotationRecoveryPage = Omit<AnnotationRecoveryPage, "unreadableCount" | "unknownProjectCount">;
async function mount(result: AnnotationRecoveryPage | LegacyAnnotationRecoveryPage) {
  const sourceSignal = new AbortController().signal;
  fake.capture.mockResolvedValue({ signal: sourceSignal }); fake.read.mockResolvedValue(result); fake.copy.mockResolvedValue(undefined);
  const host = document.createElement("div"); document.body.appendChild(host); const root = createRoot(host);
  const render = (projectId = "p1", version = 1) => act(() => root.render(React.createElement(NovelAnnotationRecoveryPanel, { projectId, sourceSignal, version })));
  render(); mounted.push({ host, root });
  await press(host, "批注历史与恢复");
  return { host, render };
}
async function press(host: HTMLElement, text: string) {
  const button = Array.from(host.querySelectorAll("button")).find(item => item.textContent?.includes(text) || item.getAttribute("aria-label") === text);
  expect(button).toBeDefined(); await act(async () => button?.click()); await flush();
}
afterEach(() => {
  while (mounted.length) { const { host, root } = mounted.pop()!; act(() => root.unmount()); host.remove(); }
  vi.resetAllMocks();
});
describe("read-only annotation recovery", () => {
  it("同时显示可读原始记录、当前作品损坏数与无法归属记录数；可读项仍能复制", async () => {
    const { host } = await mount(page({ entries: [valid], unreadableCount: 2, unknownProjectCount: 7 }));
    expect(host.textContent).toContain("2 条本页历史无法核对，原始记录仍保留");
    expect(host.textContent).toContain("7 条当前来源历史无法确认作品归属，未归入本作品");
    expect(host.textContent).toContain("合法原文");
    await press(host, "原章节不在活动目录"); await press(host, "复制这条历史批注备份");
    expect(fake.copy).toHaveBeenCalledOnce();
    expect(fake.copy).toHaveBeenCalledWith("测试设备 合法原文 合法历史意见");
    expect(fake.read).toHaveBeenLastCalledWith(expect.objectContaining({ signal: expect.anything() }), "p1", 20);
  });
  it.each([page({ unreadableCount: 3 }), page({ unknownProjectCount: 3 }), page({ hasMore: true })])("全部不可读或还有后页时不得误显示无历史", async result => {
    const { host } = await mount(result);
    expect(host.textContent).not.toContain("暂无退役章节批注或冲突历史");
    if (result.hasMore) {
      await press(host, "查看更多");
      expect(fake.read).toHaveBeenLastCalledWith(expect.anything(), "p1", 40);
    }
  });
  it("兼容旧响应未提供损坏计数的真实空态", async () => {
    const previous: LegacyAnnotationRecoveryPage = { sourceBinding: "fixture-source", sourceName: "测试设备", projectId: "p1", entries: [], hasMore: false };
    const { host } = await mount(previous);
    expect(host.textContent).toContain("暂无退役章节批注或冲突历史");
  });
  it("从旧作品发起的延后复制不会在已切换作品后写入剪贴板", async () => {
    const original = page({ entries: [valid] });
    const { host, render } = await mount(original);
    await press(host, "原章节不在活动目录");
    let complete!: (value: AnnotationRecoveryPage) => void;
    fake.read.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    await press(host, "复制这条历史批注备份");
    render("p2"); await flush();
    await act(async () => complete(original)); await flush();
    expect(fake.copy).not.toHaveBeenCalled();
    expect(fake.toast).not.toHaveBeenCalled();
  });
});
