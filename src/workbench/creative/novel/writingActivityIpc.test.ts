import { describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelWritingActivityClear, novelWritingActivityGet, novelWritingActivitySettingsSave } from "./writingActivityIpc";

describe("写作活动 IPC camelCase 契约", () => {
  it("读取明确月份与后端本月", async () => {
    await novelWritingActivityGet("p1", "2026-12");
    expect(invoke).toHaveBeenLastCalledWith("novel_writing_activity_get", { projectId: "p1", month: "2026-12" });
    await novelWritingActivityGet("p1");
    expect(invoke).toHaveBeenLastCalledWith("novel_writing_activity_get", { projectId: "p1", month: undefined });
  });
  it("提交开关和完整时区，删除明确日期或全书", async () => {
    await novelWritingActivitySettingsSave("p1", { enabled: false, timezone: "+05:30" });
    expect(invoke).toHaveBeenLastCalledWith("novel_writing_activity_settings_save", { projectId: "p1", enabled: false, timezone: "+05:30" });
    await novelWritingActivityClear("p1", "2026-12-07");
    expect(invoke).toHaveBeenLastCalledWith("novel_writing_activity_clear", { projectId: "p1", date: "2026-12-07" });
    await novelWritingActivityClear("p1");
    expect(invoke).toHaveBeenLastCalledWith("novel_writing_activity_clear", { projectId: "p1", date: undefined });
  });
});
