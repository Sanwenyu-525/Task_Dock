/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CapabilityAssemblyPreview, CapabilityContextTaskBinding } from "../../../lib/bridge";
import type { Translator } from "./shared";

const api = vi.hoisted(() => ({ capabilityContextPreview: vi.fn(), capabilityContextTaskBindingGet: vi.fn(), capabilityContextTaskBindingSet: vi.fn() }));
vi.mock("../../../lib/bridge", () => api);
import { useContextPreviewBinding } from "./useContextPreviewBinding";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const translate: Translator = (key) => key;
const onError = vi.fn();
const onNotice = vi.fn();
const binding = (taskId: string): CapabilityContextTaskBinding => ({ taskId, profileId: "p1", projectId: "project", updatedAt: "2026-12-06T00:00:00Z" });
const draft = { id: "p1", name: "Profile", description: "", projectId: "project", config: { kbIds: [], skillIds: [], mcpTools: [], taskIds: [], rules: "" } };

beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

it("任务候选快速切换时旧回包不能覆盖最新任务", async () => {
  const first = deferred<CapabilityContextTaskBinding>();
  api.capabilityContextTaskBindingGet.mockImplementation((id: string) => id === "t1" ? first.promise : Promise.resolve(binding("t2")));
  const hook = renderHook(() => useContextPreviewBinding(translate, "profile-1", onError, onNotice));
  act(() => { void hook.result.current.selectTask("t1"); void hook.result.current.selectTask("t2"); });
  await waitFor(() => expect(hook.result.current.binding?.taskId).toBe("t2"));
  await act(async () => first.resolve(binding("t1")));
  expect(hook.result.current.binding?.taskId).toBe("t2");
});

it("任务保存请求晚于 Profile 切换返回时丢弃旧成功提示和绑定", async () => {
  api.capabilityContextTaskBindingGet.mockResolvedValue(binding("t1"));
  const saving = deferred<CapabilityContextTaskBinding>();
  api.capabilityContextTaskBindingSet.mockReturnValue(saving.promise);
  const hook = renderHook(({ identity }) => useContextPreviewBinding(translate, identity, onError, onNotice), { initialProps: { identity: "p1" } });
  await act(async () => hook.result.current.selectTask("t1"));
  act(() => { void hook.result.current.saveBinding("p2"); });
  hook.rerender({ identity: "p2" });
  await act(async () => saving.resolve({ ...binding("t1"), profileId: "p2" }));
  expect(hook.result.current.binding).toBeNull();
  expect(hook.result.current.bindingBusy).toBe(false);
  expect(onNotice).not.toHaveBeenCalled();
});

it("旧任务读取失败不清除新任务，也不显示旧错误", async () => {
  const first = deferred<CapabilityContextTaskBinding>();
  api.capabilityContextTaskBindingGet.mockImplementation((id: string) => id === "t1" ? first.promise : Promise.resolve(binding("t2")));
  const hook = renderHook(() => useContextPreviewBinding(translate, "p1", onError, onNotice));
  act(() => { void hook.result.current.selectTask("t1"); void hook.result.current.selectTask("t2"); });
  await waitFor(() => expect(hook.result.current.binding?.taskId).toBe("t2"));
  await act(async () => first.reject(new Error("旧错误")));
  expect(hook.result.current.binding?.taskId).toBe("t2");
  expect(onError).not.toHaveBeenCalled();
});

it("预览请求失败晚于草稿重置时不污染新草稿", async () => {
  const pending = deferred<CapabilityAssemblyPreview>();
  api.capabilityContextPreview.mockReturnValue(pending.promise);
  const hook = renderHook(() => useContextPreviewBinding(translate, "p1", onError, onNotice));
  act(() => { void hook.result.current.runPreview(draft, "", "4000"); });
  act(() => hook.result.current.reset());
  await act(async () => pending.reject(new Error("旧预览错误")));
  expect(hook.result.current.preview).toEqual({ data: null, loading: false, error: null });
});

it("无已有绑定时仍保存真实所选任务，解绑后保留任务以便再次绑定", async () => {
  api.capabilityContextTaskBindingGet.mockResolvedValue(null);
  api.capabilityContextTaskBindingSet.mockImplementation(async (taskId: string, profileId: string) => ({ ...binding(taskId), profileId }));
  const hook = renderHook(() => useContextPreviewBinding(translate, "p1", onError, onNotice));
  await act(async () => hook.result.current.selectTask("new-task"));
  expect(hook.result.current.selectedTaskId).toBe("new-task");
  expect(hook.result.current.binding).toBeNull();
  await act(async () => hook.result.current.saveBinding("p1"));
  expect(api.capabilityContextTaskBindingSet).toHaveBeenLastCalledWith("new-task", "p1", null);
  await act(async () => hook.result.current.unbind());
  expect(hook.result.current.selectedTaskId).toBe("new-task");
  expect(hook.result.current.binding).toBeNull();
  await act(async () => hook.result.current.saveBinding("p2"));
  expect(api.capabilityContextTaskBindingSet).toHaveBeenLastCalledWith("new-task", "p2", null);
});

it("旧任务保存迟到成功不能覆盖新选择的未绑定任务", async () => {
  api.capabilityContextTaskBindingGet.mockResolvedValue(null);
  const pending = deferred<CapabilityContextTaskBinding>();
  api.capabilityContextTaskBindingSet.mockReturnValue(pending.promise);
  const hook = renderHook(() => useContextPreviewBinding(translate, "p1", onError, onNotice));
  await act(async () => hook.result.current.selectTask("t1"));
  act(() => { void hook.result.current.saveBinding("p1"); });
  await act(async () => hook.result.current.selectTask("t2"));
  await act(async () => pending.resolve(binding("t1")));
  expect(hook.result.current.selectedTaskId).toBe("t2");
  expect(hook.result.current.binding).toBeNull();
  expect(onNotice).not.toHaveBeenCalled();
});
