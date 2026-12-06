// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
const openWorkbench = vi.hoisted(() => vi.fn());
vi.mock("./workbenchNav", () => ({ openWorkbench }));
import { openDevWorkbenchInMainWindow } from "./mainWindowNavigation";
it("旧主窗开发入口转交工作台协议并保留请求编号", async () => {
  openWorkbench.mockResolvedValue({ ok: true, pending: false, status: "succeeded", error: null });
  const result = await openDevWorkbenchInMainWindow({ requestId: 42, devProjectId: "dev-2" });
  expect(openWorkbench).toHaveBeenLastCalledWith({ tab: "workbench", devProjectId: "dev-2" }, { requestId: 42 });
  expect(result.status).toBe("succeeded");
});
it("未保存内容的最终取消回执保留，不伪装成已导航", async () => {
  const cancelled = { ok: false, pending: false, status: "cancelled", error: null };
  openWorkbench.mockResolvedValue({ ok: false, pending: true, status: "pending", error: null, settled: Promise.resolve(cancelled) });
  const settled = vi.fn();
  const result = await openDevWorkbenchInMainWindow({ requestId: 43, devProjectId: "dev-2" }, { onSettled: settled });
  expect(result.pending).toBe(true);
  await vi.waitFor(() => expect(settled).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelled", ok: false })));
});
