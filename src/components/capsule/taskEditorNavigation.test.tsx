// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { useUiStore } from "../../store/useUiStore";
import type { Task } from "../../lib/bridge";
const openWorkbench = vi.hoisted(() => vi.fn());
vi.mock("../../lib/workbenchNav", () => ({ openWorkbench }));
import { openTaskEditor } from "./actions";
beforeEach(() => {
  openWorkbench.mockReset();
  openWorkbench.mockResolvedValue({ ok: true, status: "succeeded" });
  useUiStore.setState({ tab: "agents", editor: { open: false, task: null } });
});
it("胶囊编辑使用一次工作台事务传递任务身份，不把编辑器写进隐藏主窗", () => {
  openTaskEditor({ id: "task-9" } as Task);
  expect(openWorkbench).toHaveBeenCalledTimes(1);
  expect(openWorkbench).toHaveBeenCalledWith({ tab: "tasks", sub: "edit-task", taskId: "task-9" });
  expect(useUiStore.getState().editor.open).toBe(false);
  expect(useUiStore.getState().tab).toBe("agents");
});
it("胶囊新建任务显式携带创建动作", () => {
  openTaskEditor();
  expect(openWorkbench).toHaveBeenCalledWith({ tab: "tasks", sub: "new-task", taskId: undefined });
});
it("工作台拒绝时把真实原因告知用户且主窗不残留编辑意图", async () => {
  openWorkbench.mockResolvedValue({ ok: false, status: "failed", error: "任务正在保存" });
  openTaskEditor({ id: "task-9" } as Task);
  await vi.waitFor(() => expect(useUiStore.getState().toast?.message).toBe("任务正在保存"));
  expect(useUiStore.getState().editor.open).toBe(false);
});
