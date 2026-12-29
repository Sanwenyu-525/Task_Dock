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
  loadSyncStatus: vi.fn(),
  notifyLocalChange: vi.fn(),
  navPush: vi.fn(),
  controller: new AbortController(),
  queue: Promise.resolve() as Promise<unknown>,
  withLocalConnectionQueue: vi.fn(),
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
vi.mock("../../lib/sync/autoSync", () => ({ loadSyncStatus: mocks.loadSyncStatus }));
vi.mock("../../lib/sync/localChange", () => ({ notifyLocalChange: mocks.notifyLocalChange }));
vi.mock("../../db/syncConnection", () => ({
  connectionSignal: () => mocks.controller.signal,
  withLocalConnectionQueue: mocks.withLocalConnectionQueue,
}));
vi.mock("../../db/sync", () => ({
  isLifeNameConflict: (row: { reason: string }) => row.reason === "life_item_name_conflict",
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

const COMPLETE_RESULT = {
  at: 1, pulled: 1, applied: 1, deleted: 0, stale: 0, deferred: 0, rejected: 0, skipped: 0,
  pushed: 1, conflicts: 0, pullComplete: true,
};
const COMPLETE_STATUS = {
  queueCountsVerified: true, annotationVerified: true, pendingOps: 0, annotationReadbackPending: 0,
  protectedDrafts: 0, conflictCount: 0, annotationConflictCount: 0,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
function rotateSource() {
  const old = mocks.controller;
  mocks.controller = new AbortController();
  old.abort();
}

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
const renderScreen = async (version = 0) => {
  await act(async () => {
    root.render(React.createElement(ConflictScreen, { nav: { back: vi.fn(), push: mocks.navPush }, version }));
    await flush();
  });
};

beforeEach(() => {
  mocks.toast.mockReset();
  mocks.controller = new AbortController();
  mocks.queue = Promise.resolve();
  mocks.withLocalConnectionQueue.mockReset().mockImplementation((work: () => Promise<unknown>) => {
    const result = mocks.queue.then(work);
    mocks.queue = result.catch(() => undefined);
    return result;
  });
  mocks.navPush.mockReset();
  mocks.notifyLocalChange.mockReset();
  mocks.syncNow.mockReset().mockResolvedValue(COMPLETE_RESULT);
  mocks.loadSyncStatus.mockReset().mockResolvedValue(COMPLETE_STATUS);
  const removeConflict = async () => { mocks.listSyncConflicts.mockResolvedValue([]); };
  mocks.resolveMerge.mockReset().mockImplementation(removeConflict);
  mocks.resolveConflictWithLocal.mockReset().mockImplementation(removeConflict);
  mocks.resolveConflictWithServer.mockReset().mockImplementation(removeConflict);
  mocks.resolveLifeNameConflict.mockReset().mockImplementation(removeConflict);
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
    expect(mocks.notifyLocalChange).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith("本机决定已保存，本轮同步完成", "success");
    expect(host.textContent).toContain("暂无需要处理的冲突");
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
describe("ConflictScreen 恢复与来源守卫", () => {
  it("小说独立传输与未知实体只保留证据，不能触发通用写入，小说入口不猜项目 ID", async () => {
    mocks.listSyncConflicts.mockResolvedValue(
      ["novel_draft", "novel_progress", "novel_mobile_intake", "novel_annotation", "future_kind"].map((entity, i) =>
        ({ ...CONFLICT, entity, op_id: `special-${i}`, target_id: `opaque-${i}`, server_json: null })),
    );
    await renderScreen();
    for (const label of ["小说草稿", "小说接力", "小说摘录提交", "小说批注", "原冲突记录已保留"]) {
      expect(host.textContent).toContain(label);
    }
    expect(host.querySelector('button[aria-label="保留本机版本并重新发送"]')).toBeNull();
    expect(host.querySelector('button[aria-label="采用桌面端版本"]')).toBeNull();
    expect(host.querySelector('button[aria-label="按字段合并"]')).toBeNull();
    expect(mocks.readPreview).not.toHaveBeenCalled();
    await click("打开小说空间");
    expect(mocks.navPush).toHaveBeenCalledWith("novels");
    expect(mocks.resolveConflictWithLocal).not.toHaveBeenCalled();
    expect(mocks.resolveConflictWithServer).not.toHaveBeenCalled();
    expect(mocks.syncNow).not.toHaveBeenCalled();
  });

  it("本机决定成功但旧同步轮未发送该决定，不提示发送完成，提供已有同步入口", async () => {
    mocks.syncNow.mockResolvedValue({ ...COMPLETE_RESULT, pushed: 0 });
    mocks.loadSyncStatus.mockResolvedValue({ ...COMPLETE_STATUS, pendingOps: 1 });
    await renderScreen();
    await click("保留本机版本并重新发送");
    expect(mocks.resolveConflictWithLocal).toHaveBeenCalledTimes(1);
    expect(mocks.syncNow).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith("本机决定已保存，本轮同步尚未确认完成", "info");
    expect(mocks.toast.mock.calls.some(call => call[1] === "success")).toBe(false);
    expect(host.querySelector('button[aria-label="保留本机版本并重新发送"]')).toBeNull();
    await click("查看同步状态");
    expect(mocks.navPush).toHaveBeenCalledWith("sync");
  });

  it("本机已保存但同步失败，重新读取真实列表，重试入口不会重复创建旧决定", async () => {
    mocks.syncNow.mockRejectedValue(new Error("离线"));
    await renderScreen();
    await click("保留本机版本并重新发送");
    expect(host.textContent).toContain("本机决定已保存，可在同步中心重试发送");
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("本机决定已保存，后续同步未确认"), "warn");
    expect(host.querySelector('button[aria-label="保留本机版本并重新发送"]')).toBeNull();
    await click("查看同步状态");
    expect(mocks.resolveConflictWithLocal).toHaveBeenCalledTimes(1);
    expect(mocks.syncNow).toHaveBeenCalledTimes(1);
  });

  it("本轮再次收到同一记录的新冲突时，不提示成功，只允许处理最新快照", async () => {
    const newest = { ...CONFLICT, op_id:"op-2", server_json:JSON.stringify({
      entity:"task", id:"t-1", rev:8, deleted:false, fields:{title:"再次更新"}, updated_at:200,
    }) };
    mocks.syncNow.mockImplementation(async () => {
      mocks.listSyncConflicts.mockResolvedValue([newest]);
      return { ...COMPLETE_RESULT, pushed:0, conflicts:1 };
    });
    mocks.loadSyncStatus.mockResolvedValue({ ...COMPLETE_STATUS, conflictCount:1 });
    await renderScreen();
    await click("保留本机版本并重新发送");
    expect(mocks.toast).toHaveBeenCalledWith("本机决定已保存，桌面端再次返回冲突", "warn");
    expect(host.textContent).toContain("再次更新");
    expect(host.textContent).toContain("桌面端版本 8");
    expect(mocks.resolveConflictWithLocal).toHaveBeenCalledTimes(1);
    expect(mocks.resolveConflictWithLocal).toHaveBeenCalledWith(CONFLICT);
  });

  it("同 op ID 的新快照使原字段选择不再生效；无变化刷新保留原选择", async () => {
    await renderScreen();
    await click("按字段合并");
    await click("标题 使用桌面端");
    await renderScreen(1);
    expect(host.querySelector('button[aria-label="标题 使用桌面端"]')?.textContent).toContain("桌面端 ✓");
    const newer = { ...CONFLICT, server_json:JSON.stringify({
      entity:"task",id:"t-1",rev:8,deleted:false,fields:{title:"新版标题"},updated_at:200,
    }) };
    mocks.listSyncConflicts.mockResolvedValue([newer]);
    mocks.readPreview.mockResolvedValue({
      ...PREVIEW,
      fields:PREVIEW.fields.map(field => field.key === "title" ? { ...field, serverText:"新版标题" } : field),
    });
    await renderScreen(2);
    expect(host.querySelector('button[aria-label="标题 使用桌面端"]')).toBeNull();
    await click("按字段合并");
    expect(host.querySelector('button[aria-label="标题 使用桌面端"]')?.textContent).not.toContain("✓");
    expect(host.querySelector('button[aria-label="标题 使用本机"]')?.textContent).toContain("本机 ✓");
  });

  it("读取失败不能伪装为空；旧选择保留但写全部禁用，明确重读后才能操作", async () => {
    await renderScreen();
    await click("按字段合并");
    await click("标题 使用桌面端");
    mocks.listSyncConflicts.mockRejectedValue(new Error("数据库忙"));
    await renderScreen(1);
    expect(host.textContent).toContain("读取冲突失败");
    expect(host.textContent).not.toContain("暂无需要处理的冲突");
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="应用合并并重新发送"]')!.disabled).toBe(true);
    expect(host.querySelector('button[aria-label="标题 使用桌面端"]')?.textContent).toContain("桌面端 ✓");
    mocks.listSyncConflicts.mockResolvedValue([CONFLICT]);
    await click("重新读取冲突");
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="应用合并并重新发送"]')!.disabled).toBe(false);
    expect(host.querySelector('button[aria-label="标题 使用桌面端"]')?.textContent).toContain("桌面端 ✓");

    // A preview-level storage failure is not the same as a valid unsupported
    // model. Keep the choice visible and require a successful reread.
    mocks.readPreview.mockRejectedValue(new Error("预览暂不可读"));
    await renderScreen(2);
    expect(host.textContent).toContain("读取冲突失败");
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="应用合并并重新发送"]')!.disabled).toBe(true);
    expect(host.querySelector('button[aria-label="标题 使用桌面端"]')?.textContent).toContain("桌面端 ✓");
    mocks.readPreview.mockResolvedValue(PREVIEW);
    await click("重新读取冲突");
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="应用合并并重新发送"]')!.disabled).toBe(false);
  });

  it("双击同一决策和另一张卡不能并行创建；旧版本在写前已经实际变化会阻止提交", async () => {
    const second = { ...CONFLICT, op_id:"other", target_id:"t-2" };
    mocks.listSyncConflicts.mockResolvedValue([CONFLICT, second]);
    await renderScreen();
    const pendingWrite = deferred<void>();
    mocks.resolveConflictWithLocal.mockImplementation(() => pendingWrite.promise);
    await act(async () => {
      const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="保留本机版本并重新发送"]');
      buttons[0].click();
      buttons[0].click();
      buttons[1].click();
      await flush();
    });
    expect(mocks.resolveConflictWithLocal).toHaveBeenCalledTimes(1);
    await act(async () => {
      mocks.listSyncConflicts.mockResolvedValue([second]);
      pendingWrite.resolve();
      await flush();
    });
    const updated = { ...second, created_at:second.created_at+1 };
    mocks.listSyncConflicts.mockResolvedValue([updated]);
    await click("保留本机版本并重新发送");
    expect(mocks.resolveConflictWithLocal).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("冲突已更新"), "danger");
  });

  it("离开原冲突页后，同源在途同步结束仍发布实际持久状态，但不弹旧页反馈", async () => {
    const sending = deferred<typeof COMPLETE_RESULT>();
    mocks.syncNow.mockReturnValue(sending.promise);
    await renderScreen();
    await click("保留本机版本并重新发送");
    expect(mocks.resolveConflictWithLocal).toHaveBeenCalledTimes(1);
    await act(async () => {
      root.unmount();
      root = createRoot(host);
    });
    await act(async () => { sending.resolve(COMPLETE_RESULT); await flush(); });
    expect(mocks.loadSyncStatus).toHaveBeenCalledTimes(1);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("配对事务仍未完成时不在新信号显示 A 的延迟读取；只显示提交后的 B 列表", async () => {
    const oldRead = deferred<typeof CONFLICT[]>();
    mocks.listSyncConflicts.mockImplementationOnce(() => oldRead.promise);
    await renderScreen();
    const b = { ...CONFLICT, op_id:"b", target_id:"b", server_json:JSON.stringify({
      entity:"task",id:"b",rev:1,deleted:false,fields:{title:"B电脑"},updated_at:1,
    }) };
    const pairCommit = deferred<void>();
    const queuedPair = mocks.withLocalConnectionQueue(async () => {
      await pairCommit.promise;
      mocks.listSyncConflicts.mockResolvedValue([b]);
    });
    await act(async () => { rotateSource(); oldRead.resolve([CONFLICT]); await flush(); });
    expect(host.textContent).not.toContain("桌面标题");
    expect(host.querySelector('button[aria-label="保留本机版本并重新发送"]')).toBeNull();
    await act(async () => { pairCommit.resolve(); await queuedPair; await flush(); });
    expect(host.textContent).toContain("B电脑");
    expect(host.textContent).not.toContain("桌面标题");
  });
});
