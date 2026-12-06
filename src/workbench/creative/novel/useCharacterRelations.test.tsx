// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLayoutEffect } from "react";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { relation } from "./characterRelationFixtures";

const api = vi.hoisted(() => ({ novelCharacterRelationList: vi.fn(),
  novelCharacterRelationSave: vi.fn(), novelCharacterRelationDelete: vi.fn(), novelCharacterRelationDeletePreview: vi.fn() }));
const visibility = vi.hoisted(() => ({ visible: true }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => visibility.visible }));
import { useCharacterRelations } from "./useCharacterRelations";

let operation = 0;
function publish(projectId = "p1", status: AgentOperation["status"] = "committed") {
  act(() => useAgentOperationsStore.setState({ recent: [{ id: `relation-${++operation}`,
    resourceKind: "novel.character_relation", projectId, status } as AgentOperation] }));
}
function props() { return { projectId: "p1", characterId: "ca", archived: false, onNotice: vi.fn() }; }
const preview = { projectId: "p1", target: relation, impact: { relationStages: 2 }, previewHash: "relation-proof" };
beforeEach(() => {
  vi.clearAllMocks(); visibility.visible = true; operation = 0;
  useAgentOperationsStore.setState({ recent: [] });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
  api.novelCharacterRelationSave.mockResolvedValue({ relation });
  api.novelCharacterRelationDelete.mockResolvedValue({ ok: true });
  api.novelCharacterRelationDeletePreview.mockResolvedValue(preview);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("外部更新刷新关系并保留新增草稿，解除使用当前可见版本", async () => {
  const { result } = renderHook(() => useCharacterRelations(props()));
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  act(() => { result.current.setRelationTarget("cb"); result.current.setRelationDesc("尚未提交"); });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [{ ...relation, revision: 2, description: "外部更新" }] });
  publish();
  await waitFor(() => expect(result.current.relations[0].revision).toBe(2));
  expect(result.current.relationDesc).toBe("尚未提交");
  expect(result.current.relationTarget).toBe("cb");
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelCharacterRelationDeletePreview.mockResolvedValue({ ...preview, target: { ...relation, revision: 2 } });
  await act(async () => { await result.current.previewRemoval("r1"); });
  expect(api.novelCharacterRelationDelete).not.toHaveBeenCalled();
  await act(async () => { await result.current.confirmRemoval(); });
  expect(api.novelCharacterRelationDelete).toHaveBeenCalledWith("p1", "r1", 2, "relation-proof");
  expect(result.current.relations).toHaveLength(0);
  expect(result.current.relationDesc).toBe("尚未提交");
});

it("缺少版本时只刷新，用户再次操作前不能自动解除", async () => {
  api.novelCharacterRelationList.mockResolvedValueOnce({ relations: [{ ...relation, revision: undefined }] });
  const input = props();
  const { result } = renderHook(() => useCharacterRelations(input));
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  await act(async () => { await result.current.previewRemoval("r1"); });
  expect(api.novelCharacterRelationDeletePreview).not.toHaveBeenCalled();
  expect(api.novelCharacterRelationDelete).not.toHaveBeenCalled();
  expect(input.onNotice).toHaveBeenCalledWith("error", expect.stringContaining("版本未读取"));
  await waitFor(() => expect(result.current.relations[0].revision).toBe(1));
  await act(async () => { await result.current.previewRemoval("r1"); });
  await act(async () => { await result.current.confirmRemoval(); });
  expect(api.novelCharacterRelationDelete).toHaveBeenCalledTimes(1);
});

it("关系阶段提交后回读父关系的新版本并保留新增草稿", async () => {
  const { result } = renderHook(() => useCharacterRelations(props()));
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  act(() => result.current.setRelationDesc("关系草稿"));
  api.novelCharacterRelationList.mockResolvedValue({ relations: [{ ...relation, revision: 2 }] });
  act(() => useAgentOperationsStore.setState({ recent: [{ id: "stage-parent", projectId: "p1",
    resourceKind: "novel.relation_stage", status: "committed" } as AgentOperation] }));
  await waitFor(() => expect(result.current.relations[0].revision).toBe(2));
  expect(result.current.relationDesc).toBe("关系草稿");
});

it("过期解除失败后回读新版本，保留草稿且不自动重试", async () => {
  const input = props();
  const { result } = renderHook(() => useCharacterRelations(input));
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  act(() => result.current.setRelationDesc("保留此稿"));
  await act(async () => { await result.current.previewRemoval("r1"); });
  api.novelCharacterRelationDelete.mockRejectedValue(new Error("版本冲突"));
  api.novelCharacterRelationList.mockResolvedValue({ relations: [{ ...relation, revision: 2 }] });
  publish();
  await waitFor(() => expect(result.current.relations[0].revision).toBe(2));
  await act(async () => { await result.current.confirmRemoval(); });
  expect(api.novelCharacterRelationDelete).toHaveBeenCalledTimes(1);
  expect(api.novelCharacterRelationDelete).toHaveBeenCalledWith("p1", "r1", 1, "relation-proof");
  expect(result.current.removal).toBeNull();
  expect(result.current.relations[0].revision).toBe(2);
  expect(result.current.relationDesc).toBe("保留此稿");
  expect(input.onNotice).toHaveBeenCalledWith("error", expect.stringContaining("版本冲突"));
});

it("切项目后晚到保存响应不清除新草稿，也不发旧项目成功提示", async () => {
  const input = props();
  const { result, rerender } = renderHook((p) => useCharacterRelations(p), { initialProps: input });
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  let resolve!: (value: unknown) => void;
  api.novelCharacterRelationSave.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  act(() => { result.current.setRelationTarget("cb"); result.current.setRelationDesc("旧草稿"); });
  act(() => { void result.current.addRelation(); });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  rerender({ ...input, projectId: "p2", characterId: "p2-person" });
  act(() => result.current.setRelationDesc("新项目草稿"));
  await act(async () => { resolve({ relation }); });
  expect(result.current.relationDesc).toBe("新项目草稿");
  expect(result.current.relationBusy).toBe(false);
  expect(input.onNotice).not.toHaveBeenCalledWith("ok", "关系已保存");
});

it("切人物后的旧失败读取不能污染新人物关系", async () => {
  let reject!: (error: Error) => void;
  api.novelCharacterRelationList.mockReturnValueOnce(new Promise((_done, fail) => { reject = fail; }));
  const input = props();
  const { result, rerender } = renderHook((p) => useCharacterRelations(p), { initialProps: input });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [{ ...relation, description: "新人关系" }] });
  rerender({ ...input, characterId: "cb" });
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  await act(async () => { reject(new Error("旧读取失败")); });
  expect(result.current.relations[0].description).toBe("新人关系");
  expect(result.current.relationError).toBeNull();
  expect(input.onNotice).not.toHaveBeenCalled();
});

it("隐藏时暂停，恢复后补读；可见期间忽略其他项目与失败提交", async () => {
  const input = props();
  const { result, rerender } = renderHook(() => useCharacterRelations(input));
  await waitFor(() => expect(result.current.relationLoading).toBe(false));
  vi.useFakeTimers();
  publish("p2"); publish("p1", "failed");
  act(() => vi.advanceTimersByTime(300));
  expect(api.novelCharacterRelationList).toHaveBeenCalledTimes(1);
  vi.useRealTimers(); visibility.visible = false; rerender();
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] }); publish();
  expect(api.novelCharacterRelationList).toHaveBeenCalledTimes(1);
  visibility.visible = true; rerender();
  await waitFor(() => expect(result.current.relations).toHaveLength(0));
  expect(api.novelCharacterRelationList).toHaveBeenCalledTimes(2);
});

it("同一轮重复提交只写一次", async () => {
  const { result } = renderHook(() => useCharacterRelations(props()));
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  let resolve!: (value: unknown) => void;
  api.novelCharacterRelationSave.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  act(() => result.current.setRelationTarget("cb"));
  act(() => { void result.current.addRelation(); void result.current.addRelation(); });
  expect(api.novelCharacterRelationSave).toHaveBeenCalledTimes(1);
  await act(async () => { resolve({ relation }); });
  expect(result.current.relationBusy).toBe(false);
});

it("切换人物后旧事件处理器不能写入先前的人物关系", async () => {
  const input = props();
  const { result, rerender } = renderHook((p) => useCharacterRelations(p), { initialProps: input });
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  act(() => result.current.setRelationTarget("cb"));
  const previous = result.current;
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  rerender({ ...input, characterId: "cb" });
  await act(async () => { await previous.addRelation(); await previous.previewRemoval("r1"); await previous.confirmRemoval(); });
  expect(api.novelCharacterRelationSave).not.toHaveBeenCalled();
  expect(api.novelCharacterRelationDeletePreview).not.toHaveBeenCalled();
  expect(api.novelCharacterRelationDelete).not.toHaveBeenCalled();
  expect(input.onNotice).not.toHaveBeenCalled();
});

it("归档后旧事件处理器也不能继续写入", async () => {
  const input = props();
  const { result, rerender } = renderHook((p) => useCharacterRelations(p), { initialProps: input });
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  act(() => result.current.setRelationTarget("cb"));
  await act(async () => { await result.current.previewRemoval("r1"); });
  const previous = result.current;
  rerender({ ...input, archived: true });
  await act(async () => { await previous.addRelation(); await previous.confirmRemoval(); });
  expect(api.novelCharacterRelationSave).not.toHaveBeenCalled();
  expect(api.novelCharacterRelationDelete).not.toHaveBeenCalled();
});

it("卸载后保留的处理器不能再提交或解除关系", async () => {
  const { result, unmount } = renderHook(() => useCharacterRelations(props()));
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  act(() => result.current.setRelationTarget("cb"));
  await act(async () => { await result.current.previewRemoval("r1"); });
  const previous = result.current;
  unmount();
  await act(async () => { await previous.addRelation(); await previous.confirmRemoval(); });
  expect(api.novelCharacterRelationSave).not.toHaveBeenCalled();
  expect(api.novelCharacterRelationDelete).not.toHaveBeenCalled();
});

it("切换人物的首个提交周期立即隐藏旧列表和草稿，不能使用旧版本解除", async () => {
  const input = props();
  let transition: { rows: number; draft: string; loading: boolean } | undefined;
  const { result, rerender } = renderHook((p) => {
    const state = useCharacterRelations(p);
    useLayoutEffect(() => {
      if (p.characterId !== "cb") return;
      transition = { rows: state.relations.length, draft: state.relationDesc, loading: state.relationLoading };
      void state.previewRemoval("r1");
      void state.addRelation();
    }, [p.characterId]);
    return state;
  }, { initialProps: input });
  await waitFor(() => expect(result.current.relations).toHaveLength(1));
  act(() => { result.current.setRelationTarget("cb"); result.current.setRelationDesc("旧人物草稿"); });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  rerender({ ...input, characterId: "cb" });
  expect(transition).toEqual({ rows: 0, draft: "", loading: true });
  expect(api.novelCharacterRelationSave).not.toHaveBeenCalled();
  expect(api.novelCharacterRelationDelete).not.toHaveBeenCalled();
  expect(input.onNotice).not.toHaveBeenCalled();
});
