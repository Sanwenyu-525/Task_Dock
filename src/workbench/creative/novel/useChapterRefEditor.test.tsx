// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelEntityRefList: vi.fn(), novelEntityRefAdd: vi.fn(), novelEntityRefUpdate: vi.fn(), novelEntityRefDelete: vi.fn(), novelEntityRefReorder: vi.fn() }));
vi.mock("./ipc", () => api);
import { useChapterRefEditor } from "./useChapterRefEditor";
import { refHero, refAlly } from "./chapterContextFixtures";
import { __resetChapterRefOpsForTests } from "./chapterRefOps";
import { __resetWindowHostForTests, setWindowHostRole } from "../../../lib/windowHost";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import type { NovelEntityRef } from "./types";

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((res) => { resolve = res; }); return { promise, resolve }; }
const props = { projectId: "p1", chapterId: "c1", chapterLabel: "第一章", archived: false };
async function setup() {
  const onNotice = vi.fn();
  const h = renderHook((p) => useChapterRefEditor({ ...p, onNotice }), { initialProps: props });
  await waitFor(() => expect(h.result.current.refsReady).toBe(true)); return { h, onNotice };
}
beforeEach(() => {
  // 外部改动刷新由 useFullViewVisible() 门控，只有工作台宿主才订阅；
  // 本用例验证 CLI 写入后的补读与草稿冲突，必须按真实工作台窗口运行。
  setWindowHostRole("workbench");
  vi.resetAllMocks(); __resetChapterRefOpsForTests(); useAgentOperationsStore.setState({ recent: [] });
  api.novelEntityRefList.mockResolvedValue({ refs: [refHero, refAlly], refsRevision: 1 });
  api.novelEntityRefUpdate.mockResolvedValue({ reference: { ...refHero, note: "保存后的备注", revision: 2 } });
  api.novelEntityRefAdd.mockResolvedValue({ reference: refAlly }); api.novelEntityRefDelete.mockResolvedValue({ ok: true });
  api.novelEntityRefReorder.mockResolvedValue({ refs: [{ ...refAlly, sortOrder: 0 }, { ...refHero, sortOrder: 1 }], refsRevision: 2 });
});
afterEach(() => { cleanup(); __resetChapterRefOpsForTests(); __resetWindowHostForTests(); });

it("四种写操作都发送读取时的聚合版本，零版本有效", async () => {
  api.novelEntityRefList.mockResolvedValue({ refs: [refHero, refAlly], refsRevision: 0 });
  const { h } = await setup();
  await act(async () => { await h.result.current.addRef({ entityType: "character", entityId: "new", name: "新人", note: "", appearanceType: "mentioned", busyKey: "add-new" }); });
  expect(api.novelEntityRefAdd).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 0, chapterId: "c1" }));
  await act(async () => { await h.result.current.moveRef(h.result.current.refs, refHero, 1); });
  expect(api.novelEntityRefReorder).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 0, orderedRefIds: ["r2", "r1"] }));
  await act(async () => { await h.result.current.updateRef(refHero, { appearanceType: "mentioned" }, "appearance"); });
  expect(api.novelEntityRefUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 2 }));
  await act(async () => { await h.result.current.removeRef(refHero); });
  expect(api.novelEntityRefDelete).toHaveBeenLastCalledWith("r1", 2);
});

it("缺少版本时只展示读取结果，所有写入口都拒绝", async () => {
  api.novelEntityRefList.mockResolvedValue({ refs: [refHero, refAlly] }); const { h } = await setup();
  expect(h.result.current.refsError).toContain("引用版本缺失"); expect(h.result.current.writable).toBe(false);
  await act(async () => {
    await h.result.current.addRef({ entityType: "character", entityId: "new", name: "新人", note: "", appearanceType: "mentioned", busyKey: "add" });
    await h.result.current.updateRef(refHero, { appearanceType: "mentioned" }, "appearance");
    await h.result.current.removeRef(refHero); await h.result.current.moveRef(h.result.current.refs, refHero, 1);
  });
  for (const fn of [api.novelEntityRefAdd, api.novelEntityRefUpdate, api.novelEntityRefDelete, api.novelEntityRefReorder]) expect(fn).not.toHaveBeenCalled();
});

it("CLI 刷新保留备注和其原版本；重读不能把旧草稿提升成新版本", async () => {
  const { h } = await setup(); act(() => h.result.current.setNote(refHero, "我的草稿"));
  api.novelEntityRefList.mockResolvedValue({ refs: [{ ...refHero, note: "CLI 备注" }, refAlly], refsRevision: 3 });
  act(() => useAgentOperationsStore.setState({ recent: [{ id: "external", projectId: "p1", resourceKind: "novel.entity_refs", status: "committed" } as AgentOperation] }));
  await waitFor(() => expect(h.result.current.noteConflict(refHero)).toBe(true));
  expect(h.result.current.noteValue(refHero)).toBe("我的草稿");
  await act(async () => { await h.result.current.load(); await h.result.current.commitNote(refHero); });
  expect(api.novelEntityRefUpdate).not.toHaveBeenCalled(); expect(h.result.current.noteValue(refHero)).toBe("我的草稿");
  act(() => h.result.current.discardNote("r1")); expect(h.result.current.noteValue(h.result.current.refs[0])).toBe("CLI 备注");
});

it("未收到刷新前的冲突保留草稿，不自动重试或读取新版本覆盖", async () => {
  const { h } = await setup(); act(() => h.result.current.setNote(refHero, "旧基线草稿"));
  api.novelEntityRefUpdate.mockRejectedValueOnce(new Error("资源版本冲突"));
  await act(async () => { await h.result.current.commitNote(refHero); });
  expect(api.novelEntityRefUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ note: "旧基线草稿", expectedRevision: 1 }));
  expect(h.result.current.noteValue(refHero)).toBe("旧基线草稿"); expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(1);
  expect(api.novelEntityRefList).toHaveBeenCalledTimes(1); expect(h.result.current.writeError).toContain("资源版本冲突");
});

it("存在备注草稿时不顺手修改类型、重排或解绑，已删除引用的草稿仍可复制和放弃", async () => {
  const { h } = await setup(); act(() => h.result.current.setNote(refHero, "不要丢弃"));
  await act(async () => { await h.result.current.updateRef(refHero, { appearanceType: "mentioned" }, "appearance"); await h.result.current.removeRef(refHero); await h.result.current.moveRef(h.result.current.refs, refHero, 1); });
  expect(api.novelEntityRefUpdate).not.toHaveBeenCalled(); expect(api.novelEntityRefDelete).not.toHaveBeenCalled(); expect(api.novelEntityRefReorder).not.toHaveBeenCalled();
  api.novelEntityRefList.mockResolvedValue({ refs: [], refsRevision: 4 });
  await act(async () => { await h.result.current.load(); });
  expect(h.result.current.orphanNotes[0][1].value).toBe("不要丢弃");
  act(() => h.result.current.discardNote("r1")); expect(h.result.current.orphanNotes).toEqual([]);
});

it("刷新失败保留行与草稿，但暂停写入直到取得新快照", async () => {
  const { h } = await setup(); act(() => h.result.current.setNote(refHero, "保留"));
  api.novelEntityRefList.mockRejectedValueOnce(new Error("读取故障"));
  await act(async () => { await h.result.current.load(); });
  expect(h.result.current.refs).toHaveLength(2); expect(h.result.current.noteValue(refHero)).toBe("保留");
  expect(h.result.current.writable).toBe(false); expect(h.result.current.refsError).toContain("读取故障");
});

it("切模块卸载后写锁仍有效，完成后由新面板重读且旧面板不弹提示", async () => {
  const pending = deferred<{ reference: NovelEntityRef }>(); api.novelEntityRefUpdate.mockReturnValueOnce(pending.promise);
  const first = await setup(); act(() => first.h.result.current.setNote(refHero, "旧面板提交"));
  let request!: Promise<void>; act(() => { request = first.h.result.current.commitNote(refHero); }); first.h.unmount();
  const second = await setup(); expect(second.h.result.current.busy).toBe(true);
  api.novelEntityRefList.mockResolvedValue({ refs: [{ ...refHero, note: "旧面板提交" }], refsRevision: 2 });
  await act(async () => { pending.resolve({ reference: { ...refHero, note: "旧面板提交", revision: 2 } }); await request; });
  await waitFor(() => expect(second.h.result.current.refs[0].note).toBe("旧面板提交"));
  expect(second.h.result.current.busy).toBe(false); expect(first.onNotice).not.toHaveBeenCalled();
});

it("A到B再回A时旧入口被拒绝，旧读响应不会覆盖新范围", async () => {
  const { h } = await setup(); const oldRemove = h.result.current.removeRef;
  const pending = deferred<{ refs: NovelEntityRef[]; refsRevision: number }>(); api.novelEntityRefList.mockReturnValueOnce(pending.promise);
  h.rerender({ ...props, chapterId: "c2" }); h.rerender(props);
  await waitFor(() => expect(h.result.current.refsReady).toBe(true));
  await act(async () => { await oldRemove(refHero); pending.resolve({ refs: [], refsRevision: 90 }); });
  expect(api.novelEntityRefDelete).not.toHaveBeenCalled(); expect(h.result.current.refs).toHaveLength(2);
});
