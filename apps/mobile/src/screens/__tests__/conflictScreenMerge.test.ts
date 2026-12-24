/* @vitest-environment jsdom */
// 冲突页「按字段合并」交互：合并面板展开、逐字段选择、应用后调用合并数据层并触发同步。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConflictScreen } from "../ConflictScreen";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  listSyncConflicts: vi.fn(),
  resolveConflictWithLocal: vi.fn(),
  resolveConflictWithServer: vi.fn(),
  resolveLifeNameConflict: vi.fn(),
  readPreview: vi.fn(),
  resolveMerge: vi.fn(),
  syncNow: vi.fn(),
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
  };
});
vi.mock("../../components/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/Badge", () => ({ Badge: () => null }));
vi.mock("../../components/EmptyState", () => ({
  EmptyState: ({ title }: { title: string }) => React.createElement("div", null, title),
}));
vi.mock("../../components/GlassCard", () => ({
  GlassCard: ({ children }: React.PropsWithChildren) => React.createElement("div", null, children),
}));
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
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));
vi.mock("../../lib/sync/engine", () => ({ syncNow: mocks.syncNow }));
vi.mock("../../db/sync", () => ({
  isLifeNameConflict: () => false,
  listSyncConflicts: mocks.listSyncConflicts,
  resolveConflictWithLocal: mocks.resolveConflictWithLocal,
  resolveConflictWithServer: mocks.resolveConflictWithServer,
  resolveLifeNameConflict: mocks.resolveLifeNameConflict,
}));
vi.mock("../../db/conflictMerge", () => ({
  readConflictMergePreview: mocks.readPreview,
  resolveConflictWithMerge: mocks.resolveMerge,
}));

const CONFLICT = {
  op_id: "op-1",
  entity: "task",
  target_id: "t-1",
  reason: "revision_mismatch",
  server_json: JSON.stringify({
    entity: "task",
    id: "t-1",
    rev: 7,
    deleted: false,
    fields: { title: "桌面标题" },
    updated_at: 100,
  }),
  created_at: 1000,
};

const PREVIEW = {
  entity: "task",
  mergeable: true,
  reason: null,
  fields: [
    { key: "title", label: "标题", localText: "本机标题", serverText: "桌面标题", differs: true },
    { key: "description", label: "描述", localText: "本机描述", serverText: "桌面描述", differs: true },
    { key: "remindAt", label: "提醒时间", localText: "未设置", serverText: "未设置", differs: false },
  ],
};

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const click = async (label: string) => {
  await act(async () => {
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
    await flush();
  });
};
const renderScreen = async () => {
  await act(async () => {
    root.render(React.createElement(ConflictScreen, { nav: { back: vi.fn() } as never }));
    await flush();
  });
};

beforeEach(() => {
  mocks.toast.mockReset();
  mocks.syncNow.mockReset().mockResolvedValue({});
  mocks.resolveMerge.mockReset().mockResolvedValue(undefined);
  mocks.listSyncConflicts.mockReset().mockResolvedValue([CONFLICT]);
  mocks.readPreview.mockReset().mockResolvedValue(PREVIEW);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe("ConflictScreen 按字段合并", () => {
  it("展开合并面板、切换字段选择并应用合并后重新同步", async () => {
    await renderScreen();
    expect(host.textContent).toContain("按字段合并（2 项不同）");
    expect(host.querySelector('button[aria-label="标题 使用桌面端"]')).toBeNull();

    await click("按字段合并");
    expect(host.textContent).toContain("本机标题");
    expect(host.textContent).toContain("桌面标题");
    expect(host.textContent).toContain("本机描述");
    expect(host.textContent).toContain("桌面描述");

    await click("标题 使用桌面端");
    await click("应用合并并重新发送");

    expect(mocks.resolveMerge).toHaveBeenCalledTimes(1);
    const [calledConflict, choices] = mocks.resolveMerge.mock.calls[0];
    expect(calledConflict.op_id).toBe("op-1");
    expect(choices.title).toBe("server");
    expect(choices.description).toBe("local");
    expect(mocks.syncNow).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith("已按字段合并并重新发送", "success");
  });

  it("预览不可合并或两端没有差异时不展示按字段合并入口", async () => {
    mocks.readPreview.mockResolvedValue({
      entity: "task",
      mergeable: true,
      reason: null,
      fields: [{ key: "title", label: "标题", localText: "相同", serverText: "相同", differs: false }],
    });
    await renderScreen();
    expect(host.textContent).not.toContain("按字段合并");

    await act(async () => {
      mocks.readPreview.mockResolvedValue({
        entity: null,
        mergeable: false,
        reason: "该记录类型暂不支持按字段合并",
        fields: [],
      });
      await root.unmount();
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
    });
    await renderScreen();
    expect(host.textContent).not.toContain("按字段合并");
  });
});