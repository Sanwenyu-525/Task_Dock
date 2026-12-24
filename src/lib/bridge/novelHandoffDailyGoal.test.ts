import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommand = vi.hoisted(() => vi.fn());

vi.mock("../errors", () => ({ invokeCommand }));

import {
  novelDailyGoalGet,
  novelDailyGoalRecordDesktop,
  novelDailyGoalSet,
  novelHandoffGet,
  novelHandoffSaveComputer,
} from "./novel";

describe("novel handoff / daily goal bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeCommand.mockResolvedValue({});
  });

  it("uses the contracted snake_case commands and camelCase args", async () => {
    await novelHandoffGet("p1");
    expect(invokeCommand).toHaveBeenCalledWith("novel_handoff_get", { projectId: "p1" });

    await novelHandoffSaveComputer({
      projectId: "p1",
      chapterId: "c2",
      paragraphIndex: 3,
      mode: "edit",
      percent: 68,
    });
    expect(invokeCommand).toHaveBeenCalledWith("novel_handoff_save_computer", {
      projectId: "p1",
      chapterId: "c2",
      paragraphIndex: 3,
      mode: "edit",
      percent: 68,
    });

    await novelDailyGoalGet("p1");
    expect(invokeCommand).toHaveBeenCalledWith("novel_daily_goal_get", { projectId: "p1" });

    await novelDailyGoalSet("p1", 1000, [1, 2, 3, 4, 5, 6, 0]);
    expect(invokeCommand).toHaveBeenCalledWith("novel_daily_goal_set", {
      projectId: "p1",
      dailyTarget: 1000,
      restDays: [1, 2, 3, 4, 5, 6, 0],
    });

    await novelDailyGoalRecordDesktop("p1", 420);
    expect(invokeCommand).toHaveBeenCalledWith("novel_daily_goal_record_desktop", {
      projectId: "p1",
      deltaWords: 420,
    });
  });
});
