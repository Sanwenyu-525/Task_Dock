// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { useNovelEntityEditor, type NovelEntityEditorAdapter } from "./useNovelEntityEditor";
import { entityDeletePreview } from "./entityDeleteFixtures";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";

type Draft = { name: string; body: string };
type Row = Draft & { id: string; projectId: string; revision?: number };
const row: Row = { id: "ca", projectId: "p1", name: "人物", body: "原文", revision: 1 };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}
function setup() {
  const adapter: NovelEntityEditorAdapter<Draft, Row> = {
    kind: "character", empty: { name: "", body: "" }, toDraft: ({ name, body }) => ({ name, body }),
    get: vi.fn().mockResolvedValue(row), save: vi.fn().mockResolvedValue({ ...row, revision: 2 }), remove: vi.fn().mockResolvedValue({ ok: true }),
  };
  const refresh = vi.fn().mockResolvedValue(undefined), onRow = vi.fn(), onNotice = vi.fn();
  const props = { projectId: "p1", rows: [row], archived: false };
  const h = renderHook((p) => useNovelEntityEditor({ ...p, adapter, noun: "人物", refresh, onRow, onNotice }), { initialProps: props });
  act(() => { h.result.current.select(row); });
  return { h, adapter, refresh, onRow, onNotice, props };
}
beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(entityDeletePreview()); });
afterEach(cleanup);

it("保存发送进入编辑时的版本，阻止重复提交及写入期间切换", async () => {
  const { h, adapter, onNotice } = setup();
  const pending = deferred<Row>(); vi.mocked(adapter.save).mockReturnValue(pending.promise);
  act(() => h.result.current.setDraft({ name: "我的草稿", body: "改文" }));
  expect(dirtyModuleGuard()?.label()).toBe("人物档案编辑");
  let save!: Promise<Row | null>;
  act(() => { save = h.result.current.save(); void h.result.current.save(); });
  expect(adapter.save).toHaveBeenCalledTimes(1);
  expect(adapter.save).toHaveBeenCalledWith("p1", { name: "我的草稿", body: "改文" }, "ca", 1);
  act(() => { expect(h.result.current.select({ ...row, id: "cb" })).toBe(false); h.result.current.discard(); });
  expect(h.result.current.draft.name).toBe("我的草稿");
  await act(async () => { pending.resolve({ ...row, name: "我的草稿", body: "改文", revision: 2 }); await save; });
  expect(h.result.current.dirty).toBe(false); expect(h.result.current.busy).toBe(false);
  expect(onNotice).toHaveBeenCalledWith("ok", "人物已更新");
});

it("外部新版本与重读均保留脏草稿及原版本，明确放弃后才采用新版本", async () => {
  const { h, adapter, props } = setup();
  act(() => h.result.current.setDraft({ name: "我的草稿", body: "改文" }));
  const updated = { ...row, name: "CLI 修改", revision: 4 };
  h.rerender({ ...props, rows: [updated] });
  expect(h.result.current.problem).toContain("外部修改"); expect(h.result.current.canSave).toBe(false);
  await act(async () => { await h.result.current.save(); }); expect(adapter.save).not.toHaveBeenCalled();
  vi.mocked(adapter.get).mockResolvedValue(updated);
  await act(async () => { await h.result.current.reread(); });
  expect(h.result.current.draft.name).toBe("我的草稿"); expect(h.result.current.problem).toContain("外部修改");
  act(() => h.result.current.discard());
  expect(h.result.current.draft.name).toBe("CLI 修改"); expect(h.result.current.canSave).toBe(true);
  await act(async () => { await h.result.current.save(); }); expect(adapter.save).toHaveBeenLastCalledWith("p1", expect.anything(), "ca", 4);
});

it("无版本数据禁止保存，搜索过滤不清空已选择的草稿", async () => {
  const { h, adapter, props } = setup();
  act(() => { h.result.current.select({ ...row, id: "legacy", revision: undefined }); });
  expect(h.result.current.problem).toContain("缺少读取时的版本");
  await act(async () => { await h.result.current.save(); }); expect(adapter.save).not.toHaveBeenCalled();
  act(() => h.result.current.setDraft({ name: "保留草稿", body: "改文" }));
  h.rerender({ ...props, rows: [] });
  expect(h.result.current.selectedId).toBe("legacy"); expect(h.result.current.draft.name).toBe("保留草稿");
  act(() => { expect(h.result.current.startNew()).toBe(false); expect(h.result.current.select(row)).toBe(false); });
});

it("A到B再回A后旧保存响应和旧入口不能污染新会话或释放新操作", async () => {
  const { h, adapter, props, onRow, onNotice } = setup();
  const first = deferred<Row>(), second = deferred<Row>();
  vi.mocked(adapter.save).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const oldSave = h.result.current.save;
  let old!: Promise<Row | null>, current!: Promise<Row | null>;
  act(() => { old = oldSave(); });
  h.rerender({ ...props, projectId: "p2", rows: [] }); h.rerender(props);
  act(() => { h.result.current.select(row); });
  act(() => { current = h.result.current.save(); });
  await act(async () => { await oldSave(); first.resolve({ ...row, name: "旧结果", revision: 2 }); await old; });
  expect(onRow).not.toHaveBeenCalled(); expect(onNotice).not.toHaveBeenCalledWith("ok", expect.anything());
  expect(h.result.current.busy).toBe(true);
  await act(async () => { second.resolve({ ...row, name: "新结果", revision: 3 }); await current; });
  expect(h.result.current.draft.name).toBe("新结果"); expect(h.result.current.busy).toBe(false);
});

it("卸载后读写结果不回填，归档后不能写入", async () => {
  const { h, adapter, onRow, props } = setup();
  h.rerender({ ...props, archived: true });
  await act(async () => { await h.result.current.save(); await h.result.current.requestDelete(); });
  expect(adapter.save).not.toHaveBeenCalled(); expect(invoke).not.toHaveBeenCalled();
  h.rerender(props); const pending = deferred<Row>(); vi.mocked(adapter.get).mockReturnValue(pending.promise);
  let read!: Promise<void>; act(() => { read = h.result.current.reread(); }); h.unmount();
  await act(async () => { pending.resolve({ ...row, revision: 9 }); await read; }); expect(onRow).not.toHaveBeenCalled();
});

it("删除必须先取得完整预览，确认携带该预览版本与指纹，冲突后须重新预览", async () => {
  const { h, adapter } = setup();
  await act(async () => { await h.result.current.remove(); }); expect(adapter.remove).not.toHaveBeenCalled();
  const preview = entityDeletePreview("p1", "ca", "服务端人物", "character", 8); preview.impact.arcsDeleted = 2;
  invoke.mockResolvedValue(preview);
  await act(async () => { await h.result.current.requestDelete(); });
  expect(h.result.current.deleteTarget?.impact.arcsDeleted).toBe(2);
  vi.mocked(adapter.remove).mockRejectedValueOnce(new Error("影响已变化"));
  await act(async () => { await h.result.current.remove(); });
  expect(adapter.remove).toHaveBeenCalledWith("ca", { expectedRevision: 8, previewHash: "preview-original" });
  expect(h.result.current.deleteTarget).toBeNull(); expect(h.result.current.draft.name).toBe("人物");
  await act(async () => { await h.result.current.remove(); }); expect(adapter.remove).toHaveBeenCalledTimes(1);
  await act(async () => { await h.result.current.requestDelete(); });
  await act(async () => { await h.result.current.remove(); }); expect(adapter.remove).toHaveBeenCalledTimes(2);
  expect(h.result.current.selectedId).toBeNull();
});

it("缺少任一影响计数或声称删除章节正文的预览不能打开确认", async () => {
  const { h } = setup();
  for (const mutate of [
    (v: ReturnType<typeof entityDeletePreview>) => { delete v.impact.arcNodesDeleted; },
    (v: ReturnType<typeof entityDeletePreview>) => { v.impact.chaptersDeleted = 1; },
    (v: ReturnType<typeof entityDeletePreview>) => { v.impact.worldviewsDeleted = 1; },
  ]) {
    const preview = entityDeletePreview(); mutate(preview); invoke.mockResolvedValue(preview);
    await act(async () => { await h.result.current.requestDelete(); }); expect(h.result.current.deleteTarget).toBeNull();
  }
});

it("成功写入但刷新失败时标明提交已成功，采用保存结果且不误报写入失败", async () => {
  const { h, refresh, onNotice } = setup(); refresh.mockRejectedValueOnce(new Error("读取故障"));
  await act(async () => { await h.result.current.save(); });
  expect(h.result.current.error).toContain("已保存，但列表刷新失败");
  expect(h.result.current.row?.revision).toBe(2); expect(h.result.current.dirty).toBe(false);
  expect(onNotice).not.toHaveBeenCalledWith("error", expect.anything());
});
