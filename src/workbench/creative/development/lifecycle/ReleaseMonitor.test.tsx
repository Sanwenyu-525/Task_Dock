// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { lifecycleRelease } from "./lifecycleFixtures.testHelpers";
import { ReleaseMonitor } from "./ReleaseMonitor";

const api = vi.hoisted(() => ({ queryReleaseMonitor: vi.fn(), runMonitorAction: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycleDelivery", () => api);
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

const release = { ...lifecycleRelease(), status: "published" as const };
const endpoint = "https://example.org/health";
const view = { endpoint, history: [], revision: 2, issueRevision: null, issueStatus: null, fixes: [[release.id, release.version]] };
const failure = { failure: "HTTP 503", endpoint, issueId: null, planId: null };
const linked = { ...failure, issueId: "bug", planId: "plan" };
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
function open(writable = true) {
  const result = render(<ReleaseMonitor root="a" release={release} writable={writable} onSelect={vi.fn()} onChanged={vi.fn()}
    plans={[{ id: "plan", title: "当前计划", active: true, archived: false }, { id: "old", title: "已归档", active: false, archived: true }]} />);
  fireEvent.click(button("上线监控"));
  return result;
}

it("健康检查异常转 Bug，修复后复测，必须填写人工验收说明", async () => {
  const events = [
    { action: "check", sequence: 1, healthy: false, incident: failure },
    { action: "file", sequence: 2, incident: linked },
    { action: "resolve", sequence: 3, incident: linked },
    { action: "retest", sequence: 4, incident: linked, healthy: true, testedRevision: 2, testedRelease: release.id, evidenceId: "log" },
    { action: "close", sequence: 5, incident: null },
  ];
  api.queryReleaseMonitor.mockResolvedValueOnce(view);
  for (const [i, event] of events.entries()) {
    api.runMonitorAction.mockResolvedValueOnce(event);
    api.queryReleaseMonitor.mockResolvedValueOnce({ ...view, history: [event], revision: i ? 3 : 2,
      issueStatus: [null, "open", "resolved", "resolved", null][i], issueRevision: [null, 1, 2, 2, null][i] });
  }
  open();
  fireEvent.click(await screen.findByRole("button", { name: "立即检查" }));
  const plan = await screen.findByLabelText("反馈计划");
  expect(screen.queryByText("已归档")).toBeNull();
  expect(button("转为 Bug").disabled).toBe(true);
  fireEvent.change(plan, { target: { value: "plan" } });
  fireEvent.click(button("转为 Bug"));
  fireEvent.change(await screen.findByLabelText("修复说明"), { target: { value: "恢复服务" } });
  fireEvent.click(button("登记修复"));
  fireEvent.change(await screen.findByLabelText("复测版本"), { target: { value: release.id } });
  fireEvent.click(button("复测并记录证据"));
  const note = await screen.findByLabelText("验收说明");
  expect(button("确认验收并关闭故障").disabled).toBe(true);
  fireEvent.change(note, { target: { value: "业务恢复" } });
  fireEvent.click(button("确认验收并关闭故障"));
  await screen.findByText("故障已验收关闭");
  expect(api.runMonitorAction.mock.calls.map(([,r]) => r.action)).toEqual(events.map(e => e.action));
  expect(api.runMonitorAction).toHaveBeenLastCalledWith("a",expect.objectContaining({
    action: "close", sequence: 4, issueRevision: 2, revision: 3, endpoint, note: "业务恢复",
  }));
});

it("定时检查在出现故障时停止，关闭窗口后不再请求", async () => {
  api.queryReleaseMonitor.mockResolvedValueOnce(view).mockResolvedValue({ ...view, history: [{ sequence: 1, action: "check", incident: failure }] });
  api.runMonitorAction.mockResolvedValue({ incident: failure });
  const result = open();
  const toggle = await screen.findByRole("checkbox");
  vi.useFakeTimers();
  fireEvent.click(toggle);
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(api.runMonitorAction).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(120000); });
  expect(api.runMonitorAction).toHaveBeenCalledTimes(1);
  result.unmount();
  await vi.advanceTimersByTimeAsync(60000);
  expect(api.runMonitorAction).toHaveBeenCalledTimes(1);
});

it("归档只读且地址缺失时提示配置", async () => {
  api.queryReleaseMonitor.mockResolvedValue({ ...view, endpoint: null, config: "development-health.json" });
  open(false);
  await waitFor(() => expect(screen.getByText(/development-health.json/)).toBeTruthy());
  expect(button("立即检查").disabled).toBe(true);
  expect(api.runMonitorAction).not.toHaveBeenCalled();
});
