// 一句话建任务解析器（domain/quickTaskParse.ts）：
// 移植桌面 nlp.rs 的确定性规则，覆盖日期/时刻/相对时间/提前提醒/重复与「不猜」回退。
import { describe, expect, it } from "vitest";

import { describeRecurrence, parseRecurrence, weekdayNum } from "../recurrence";
import { buildQuickTaskDraft, parseQuickTaskText } from "../quickTaskParse";

// 2026-12-23 星期三 10:00（本地时区）
const NOW = new Date(2026, 11, 23, 10, 0, 0, 0).getTime();
const local = (
  y: number,
  m: number,
  d: number,
  h = 0,
  min = 0,
): number => new Date(y, m - 1, d, h, min, 0, 0).getTime();

describe("parseQuickTaskText：日期 + 时刻", () => {
  it("明天下午三点开会", () => {
    const r = parseQuickTaskText("明天下午三点开会", NOW);
    expect(r.title).toBe("开会");
    expect(r.dueAt).toBe(local(2026, 12, 24, 15, 0));
    expect(r.hasExplicitTime).toBe(true);
    expect(r.dateOnly).toBe(false);
    expect(r.matched).toEqual(["明天", "下午三点"]);
  });

  it("后天晚上八点检查代码", () => {
    const r = parseQuickTaskText("后天晚上八点检查代码", NOW);
    expect(r.title).toBe("检查代码");
    expect(r.dueAt).toBe(local(2026, 12, 25, 20, 0));
  });

  it("今晚8点发布", () => {
    const r = parseQuickTaskText("今晚8点发布", NOW);
    expect(r.title).toBe("发布");
    expect(r.dueAt).toBe(local(2026, 12, 23, 20, 0));
  });

  it("下周三下午2点评审", () => {
    const r = parseQuickTaskText("下周三下午2点评审", NOW);
    expect(r.title).toBe("评审");
    expect(r.dueAt).toBe(local(2026, 12, 30, 14, 0));
    expect(weekdayNum(new Date(r.dueAt ?? 0))).toBe(3);
  });

  it("HH:MM 与中文半点", () => {
    expect(parseQuickTaskText("明天 14:30 开会", NOW).dueAt).toBe(local(2026, 12, 24, 14, 30));
    expect(parseQuickTaskText("明天下午三点半开会", NOW).dueAt).toBe(
      local(2026, 12, 24, 15, 30),
    );
  });

  it("12月31日交报告", () => {
    const r = parseQuickTaskText("12月31日交报告", NOW);
    expect(r.title).toBe("交报告");
    expect(r.dueAt).toBe(local(2026, 12, 31, 9, 0));
    expect(r.dateOnly).toBe(true);
    expect(r.hasExplicitTime).toBe(false);
  });

  it("标题清理：去掉时间词与两端标点", () => {
    const r = parseQuickTaskText("明天下午三点，开会。", NOW);
    expect(r.title).toBe("开会");
  });
});

describe("parseQuickTaskText：只识别到日期时的默认 09:00", () => {
  it("明天交水费 → 明天 09:00，并标记 dateOnly", () => {
    const r = parseQuickTaskText("明天交水费", NOW);
    expect(r.title).toBe("交水费");
    expect(r.dueAt).toBe(local(2026, 12, 24, 9, 0));
    expect(r.hasExplicitTime).toBe(false);
    expect(r.dateOnly).toBe(true);
  });
});

describe("parseQuickTaskText：相对时间", () => {
  it("30 分钟后提醒我喝水", () => {
    const r = parseQuickTaskText("30 分钟后提醒我喝水", NOW);
    expect(r.title).toBe("提醒我喝水");
    expect(r.dueAt).toBe(NOW + 30 * 60_000);
    expect(r.hasExplicitTime).toBe(true);
  });

  it("半小时后回电话 / 马上出发", () => {
    expect(parseQuickTaskText("半小时后回电话", NOW)).toMatchObject({
      title: "回电话",
      dueAt: NOW + 30 * 60_000,
    });
    expect(parseQuickTaskText("马上出发", NOW)).toMatchObject({
      title: "出发",
      dueAt: NOW + 5 * 60_000,
    });
  });
});

describe("parseQuickTaskText：提前提醒", () => {
  it("提前30分钟 明天下午三点开会", () => {
    const r = parseQuickTaskText("提前30分钟 明天下午三点开会", NOW);
    expect(r.title).toBe("开会");
    expect(r.advanceMinutes).toBe(30);
    expect(r.dueAt).toBe(local(2026, 12, 24, 15, 0));
  });
});

describe("parseQuickTaskText：重复规则", () => {
  it("每周一早上九点提交周报", () => {
    const r = parseQuickTaskText("每周一早上九点提交周报", NOW);
    expect(r.title).toBe("提交周报");
    const rule = parseRecurrence(r.recurrenceRule);
    expect(rule).toMatchObject({ freq: "weekly", interval: 1, by_weekday: [1] });
    expect(rule ? describeRecurrence(rule) : "").toBe("每周一");
    expect(r.dueAt).toBe(local(2026, 12, 28, 9, 0));
  });

  it("每月3号还信用卡：本月已过则落到下月 3 日 09:00", () => {
    const r = parseQuickTaskText("每月3号还信用卡", NOW);
    expect(r.title).toBe("还信用卡");
    const rule = parseRecurrence(r.recurrenceRule);
    expect(rule).toMatchObject({ freq: "monthly", interval: 1, by_monthday: 3 });
    expect(r.dueAt).toBe(local(2027, 1, 3, 9, 0));
    expect(r.hasExplicitTime).toBe(false);
  });

  it("每周一至周五早上九点站会：当天 9 点已过则顺延到下一个工作日", () => {
    const r = parseQuickTaskText("每周一至周五早上九点站会", NOW);
    expect(r.title).toBe("站会");
    const rule = parseRecurrence(r.recurrenceRule);
    expect(rule?.by_weekday).toEqual([1, 2, 3, 4, 5]);
    // 今天是周三 10:00，今天 9:00 已过 → 明天（周四）9:00
    expect(r.dueAt).toBe(local(2026, 12, 24, 9, 0));
  });

  it("每个工作日九点查看邮件", () => {
    const r = parseQuickTaskText("每个工作日九点查看邮件", NOW);
    expect(r.title).toBe("查看邮件");
    const rule = parseRecurrence(r.recurrenceRule);
    expect(rule).toMatchObject({ freq: "weekly", interval: 1, by_weekday: [1, 2, 3, 4, 5] });
    expect(r.dueAt).toBe(local(2026, 12, 24, 9, 0));
  });

  it("每两周星期一下午两点开会", () => {
    const r = parseQuickTaskText("每两周星期一下午两点开会", NOW);
    expect(r.title).toBe("开会");
    const rule = parseRecurrence(r.recurrenceRule);
    expect(rule).toMatchObject({ freq: "weekly", interval: 2, by_weekday: [1] });
    expect(r.dueAt).toBe(local(2026, 12, 28, 14, 0));
  });

  it("每两个月 10 日缴费：interval = 2", () => {
    const r = parseQuickTaskText("每两个月 10 日缴费", NOW);
    expect(r.title).toBe("缴费");
    const rule = parseRecurrence(r.recurrenceRule);
    expect(rule).toMatchObject({ freq: "monthly", interval: 2, by_monthday: 10 });
    expect(r.dueAt).toBe(local(2027, 2, 10, 9, 0));
  });

  it("每月最后一个工作日交报表", () => {
    const r = parseQuickTaskText("每月最后一个工作日交报表", NOW);
    expect(r.title).toBe("交报表");
    const rule = parseRecurrence(r.recurrenceRule);
    expect(rule).toMatchObject({
      freq: "monthly",
      interval: 1,
      by_weekday: [1, 2, 3, 4, 5],
      by_setpos: -1,
    });
    expect(rule ? describeRecurrence(rule) : "").toBe("每月最后一个工作日");
    // 2026-12-31 是周四，也是 12 月最后一个工作日
    expect(r.dueAt).toBe(local(2026, 12, 31, 9, 0));
  });
});

describe("parseQuickTaskText：不猜与回退", () => {
  it("买牛奶：没有时间词就不产生结构化字段", () => {
    const r = parseQuickTaskText("买牛奶", NOW);
    expect(r.title).toBe("买牛奶");
    expect(r.dueAt).toBeNull();
    expect(r.recurrenceRule).toBeNull();
    expect(r.advanceMinutes).toBeNull();
    expect(r.matched).toEqual([]);
  });

  it("空字符串不崩", () => {
    const r = parseQuickTaskText("   ", NOW);
    expect(r.title).toBe("");
    expect(r.dueAt).toBeNull();
  });
});

describe("buildQuickTaskDraft：确认卡草稿与默认提醒", () => {
  it("有截止时间：默认到点提醒，原话完整保留为描述", () => {
    const draft = buildQuickTaskDraft("明天下午三点开会", NOW);
    expect(draft.structured).toBe(true);
    expect(draft.title).toBe("开会");
    expect(draft.description).toBe("明天下午三点开会");
    expect(draft.dueAt).toBe(local(2026, 12, 24, 15, 0));
    expect(draft.remindAt).toBe(local(2026, 12, 24, 15, 0));
    expect(draft.advanceMinutes).toBeNull();
    expect(draft.dueInPast).toBe(false);
  });

  it("说了提前提醒：默认 remindAt = 截止时间 - 提前量", () => {
    const draft = buildQuickTaskDraft("提前30分钟 明天下午三点开会", NOW);
    expect(draft.dueAt).toBe(local(2026, 12, 24, 15, 0));
    expect(draft.remindAt).toBe(local(2026, 12, 24, 14, 30));
    expect(draft.advanceMinutes).toBe(30);
  });

  it("只识别到日期：默认 09:00 且提醒落在 09:00", () => {
    const draft = buildQuickTaskDraft("明天交水费", NOW);
    expect(draft.dueAt).toBe(local(2026, 12, 24, 9, 0));
    expect(draft.remindAt).toBe(local(2026, 12, 24, 9, 0));
    expect(draft.parsed.dateOnly).toBe(true);
  });

  it("没有时间词：structured=false，不排提醒", () => {
    const draft = buildQuickTaskDraft("买牛奶", NOW);
    expect(draft.structured).toBe(false);
    expect(draft.dueAt).toBeNull();
    expect(draft.remindAt).toBeNull();
    expect(draft.title).toBe("买牛奶");
  });

  it("今天 9 点已经过去：dueInPast=true，不排提醒", () => {
    const draft = buildQuickTaskDraft("今天9点交房租", NOW);
    expect(draft.dueAt).toBe(local(2026, 12, 23, 9, 0));
    expect(draft.structured).toBe(true);
    expect(draft.dueInPast).toBe(true);
    expect(draft.remindAt).toBeNull();
  });

  it("提前后的提醒时刻已过：reminderInPast=true，不排提醒", () => {
    const draft = buildQuickTaskDraft("提前2小时 30分钟后开会", NOW);
    expect(draft.dueAt).toBe(NOW + 30 * 60_000);
    expect(draft.dueInPast).toBe(false);
    expect(draft.reminderInPast).toBe(true);
    expect(draft.remindAt).toBeNull();
    expect(draft.advanceMinutes).toBeNull();
  });
});