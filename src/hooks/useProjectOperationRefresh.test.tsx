// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentOperation } from "../lib/bridge";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { useProjectOperationRefresh } from "./useProjectOperationRefresh";

const visibility = vi.hoisted(() => ({ visible: true }));
vi.mock("./useMainUiVisible", () => ({ useFullViewVisible: () => visibility.visible }));
const KINDS = ["novel.character"];
function operation(id: string, patch: Partial<AgentOperation> = {}): AgentOperation {
  return { id, projectId: "p1", resourceKind: "novel.character", status: "committed", ...patch } as AgentOperation;
}
function publish(...recent: AgentOperation[]) {
  act(() => useAgentOperationsStore.setState({ recent }));
}
beforeEach(() => {
  vi.useFakeTimers();
  visibility.visible = true;
  useAgentOperationsStore.setState({ recent: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("只刷新目标项目的已提交操作，去重并合并批次，允许中断恢复", () => {
  const refresh = vi.fn();
  publish(operation("historical"));
  renderHook(() => useProjectOperationRefresh("p1", KINDS, refresh));
  publish(operation("historical"), operation("wrong-project", { projectId: "p2" }),
    operation("wrong-kind", { resourceKind: "task" }), operation("pending", { status: "interrupted" }));
  act(() => vi.advanceTimersByTime(250));
  expect(refresh).not.toHaveBeenCalled();
  publish(operation("pending"), operation("second"));
  publish(operation("pending"), operation("second"));
  act(() => vi.advanceTimersByTime(250));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("项目列表可监听任意项目的已提交变更，忽略进行中的创建与业务内变更", () => {
  const refresh = vi.fn();
  const kinds = ["project"];
  renderHook(() => useProjectOperationRefresh(null, kinds, refresh));
  publish(operation("creating", { projectId: "new", resourceKind: "project", status: "running" }), operation("character"));
  act(() => vi.advanceTimersByTime(250));
  expect(refresh).not.toHaveBeenCalled();
  publish(operation("creating", { projectId: "new", resourceKind: "project" }),
    operation("renamed", { projectId: "other", resourceKind: "project" }));
  act(() => vi.advanceTimersByTime(250));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("编辑和隐藏时暂停，恢复只补读一次，卸载取消尚未触发的刷新", () => {
  const refresh = vi.fn();
  const hook = renderHook(({ blocked }) => useProjectOperationRefresh("p1", KINDS, refresh, blocked),
    { initialProps: { blocked: true } });
  publish(operation("during-edit"));
  act(() => vi.advanceTimersByTime(250));
  expect(refresh).not.toHaveBeenCalled();
  hook.rerender({ blocked: false });
  expect(refresh).toHaveBeenCalledTimes(1);
  visibility.visible = false;
  hook.rerender({ blocked: false });
  publish(operation("while-hidden"));
  act(() => vi.advanceTimersByTime(250));
  expect(refresh).toHaveBeenCalledTimes(1);
  visibility.visible = true;
  hook.rerender({ blocked: false });
  expect(refresh).toHaveBeenCalledTimes(2);
  publish(operation("cancelled"));
  hook.unmount();
  act(() => vi.advanceTimersByTime(250));
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("普通编辑结束没有外部提交时不刷新，暂停不能丢掉已排队提交", () => {
  const refresh = vi.fn();
  const hook = renderHook(({ blocked }) => useProjectOperationRefresh("p1", KINDS, refresh, blocked),
    { initialProps: { blocked: false } });
  hook.rerender({ blocked: true });
  hook.rerender({ blocked: false });
  expect(refresh).not.toHaveBeenCalled();
  publish(operation("queued"));
  hook.rerender({ blocked: true });
  act(() => vi.advanceTimersByTime(250));
  expect(refresh).not.toHaveBeenCalled();
  hook.rerender({ blocked: false });
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("暂停期间历史窗口全被替换时补读，避免相关提交已被挤出窗口", () => {
  const refresh = vi.fn();
  publish(operation("before-pause"));
  const hook = renderHook(({ blocked }) => useProjectOperationRefresh("p1", KINDS, refresh, blocked),
    { initialProps: { blocked: false } });
  hook.rerender({ blocked: true });
  publish(operation("target-evicted-later"));
  publish(...Array.from({ length: 20 }, (_, i) => operation(`other-${i}`, { projectId: "p2" })));
  hook.rerender({ blocked: false });
  expect(refresh).toHaveBeenCalledTimes(1);
});
