import { describe, expect, it } from "vitest";
import {
  formatChapterLabel,
  formatHandoffClock,
  formatHandoffTime,
  formatParagraphLabel,
  parseCompanionHandoff,
  resolveHandoffView,
} from "../novelHandoff";
import {
  addDailyWords,
  formatDailyGoalSummary,
  getLocalDayKey,
  mergeLocalPhoneWords,
  parseCompanionDailyGoal,
} from "../novelDailyGoal";
import {
  consumePendingHandoffTarget,
  setPendingHandoffTarget,
} from "../novelHandoffLaunch";

const now = new Date(2026, 11, 24, 15, 42, 0).getTime();

describe("novel handoff pure helpers", () => {
  it("解析顶层或 settings.handoff，并兼容旧快照字段", () => {
    const top = parseCompanionHandoff({
      handoff: {
        computer: {
          chapterId: "c2",
          chapterTitle: "退潮后的航线",
          paragraphIndex: 2,
          mode: "read",
          percent: 36,
          updatedAt: now,
        },
        chapters: [{ id: "c2", title: "退潮后的航线" }],
      },
    });
    expect(top.computer).toMatchObject({
      chapterId: "c2",
      paragraphIndex: 2,
      mode: "read",
      percent: 36,
    });
    expect(top.chapters).toHaveLength(1);

    const nested = parseCompanionHandoff({
      settings: {
        handoff: {
          phone: { chapterId: "c1", updated_at: now, mode: "edit" },
          chapters: [{ id: "c1", title: "起雾" }],
        },
      },
    });
    expect(nested.phone).toMatchObject({ chapterId: "c1", mode: "edit" });
    expect(nested.chapters[0].title).toBe("起雾");
  });

  it("接受快照表保存的 JSON 字符串（真机书架接力卡依赖此入口）", () => {
    const payload = JSON.stringify({
      handoff: {
        computer: {
          chapterId: "c2",
          chapterTitle: "第二章 隧道",
          paragraphIndex: 1,
          mode: "edit",
          percent: 0,
          updatedAt: now,
        },
        chapters: [{ id: "c2", title: "第二章 隧道" }],
      },
      dailyGoal: {
        date: "2026-12-24",
        target: 1200,
        restDays: [0],
        todayWords: { computer: 300, phone: 0, total: 300 },
        achieved: false,
        updatedAt: now,
      },
    });
    expect(parseCompanionHandoff(payload).computer).toMatchObject({ chapterId: "c2" });
    expect(parseCompanionDailyGoal(payload, now)?.todayWords.total).toBe(300);
    expect(parseCompanionHandoff("{bad json").computer).toBeNull();
    expect(parseCompanionDailyGoal("{bad json", now)).toBeNull();
  });

  it("坏数据降级为空快照，不抛异常", () => {
    expect(parseCompanionHandoff(null)).toEqual({
      computer: null,
      phone: null,
      chapters: [],
    });
    expect(parseCompanionHandoff({ handoff: "bad" }).computer).toBeNull();
  });

  it("格式化今天/昨天/日期、章节与段落", () => {
    expect(formatHandoffTime(now, now)).toBe("今天 15:42");
    expect(formatHandoffTime(now - 86_400_000, now)).toBe("昨天 15:42");
    expect(formatHandoffTime(new Date(2026, 11, 20, 9, 5).getTime(), now)).toBe(
      "12月20日 09:05",
    );
    expect(formatHandoffClock(now)).toBe("15:42");
    expect(formatParagraphLabel(2)).toBe("第 3 段");
    expect(formatChapterLabel("退潮后的航线", 2)).toBe("第 2 章 退潮后的航线");
    expect(formatChapterLabel("第二章 退潮后的航线", 2)).toBe("第二章 退潮后的航线");
  });

  it("章节删除时标记 missing；本机更新时标记需要二选一", () => {
    const handoff = parseCompanionHandoff({
      handoff: {
        computer: { chapterId: "deleted", updatedAt: 1000 },
        chapters: [{ id: "c1", title: "起雾" }],
      },
    });
    const missing = resolveHandoffView({ handoff, now });
    expect(missing.chapterExists).toBe(false);
    expect(missing.chapterMissing).toBe(true);

    const valid = parseCompanionHandoff({
      handoff: {
        computer: { chapterId: "c1", updatedAt: 1000 },
        chapters: [{ id: "c1", title: "起雾" }],
      },
    });
    const newerLocal = resolveHandoffView({
      handoff: valid,
      now,
      localUpdatedAt: 2000,
    });
    expect(newerLocal.chapterExists).toBe(true);
    expect(newerLocal.hasNewerLocal).toBe(true);
    expect(newerLocal.isStale).toBe(true);
    expect(newerLocal.locationLabel).toContain("第 1 章 起雾 · 第 1 段");
  });
});

describe("novel daily goal pure helpers", () => {
  it("解析目标、休息日和两端字数；休息日优先于达标状态", () => {
    const goal = parseCompanionDailyGoal({
      dailyGoal: {
        date: "2026-12-24",
        target: 1000,
        restDays: [4],
        todayWords: { computer: 620, phone: 230 },
      },
    }, now);
    expect(goal).not.toBeNull();
    expect(goal).toMatchObject({
      target: 1000,
      restDays: [4],
      isRestDay: true,
      achieved: false,
    });
    expect(goal?.todayWords.total).toBe(850);
    expect(formatDailyGoalSummary(goal!)).toMatchObject({
      status: "rest",
      stateLabel: "今日休息 · 不计目标",
      denominatorLabel: "",
    });
  });

  it("未达标、达标和未设目标文案", () => {
    const behind = parseCompanionDailyGoal({
      dailyGoal: { target: 1000, todayWords: { computer: 650, phone: 0 } },
    }, now)!;
    expect(formatDailyGoalSummary(behind).stateLabel).toBe("未达标 · 还差 350 字");

    const done = parseCompanionDailyGoal({
      dailyGoal: { target: 1000, todayWords: { computer: 620, phone: 460 } },
    }, now)!;
    expect(done.achieved).toBe(true);
    expect(formatDailyGoalSummary(done).stateLabel).toBe("今日已达标 +80 字");

    const exactlyDone = parseCompanionDailyGoal({
      dailyGoal: { target: 1000, todayWords: { computer: 1000, phone: 0 } },
    }, now)!;
    expect(formatDailyGoalSummary(exactlyDone).stateLabel).toBe("今日已达标");

    const unset = parseCompanionDailyGoal({
      dailyGoal: { target: null, todayWords: { computer: 300, phone: 150 } },
    }, now)!;
    expect(formatDailyGoalSummary(unset)).toMatchObject({
      status: "unset",
      valueLabel: "—",
      stateLabel: "今日未设目标",
    });
  });

  it("手机来源取快照与本机值的最大值；跨天不合并旧快照", () => {
    const today = getLocalDayKey(now);
    const goal = parseCompanionDailyGoal({
      dailyGoal: {
        date: today,
        target: 1000,
        todayWords: { computer: 620, phone: 230 },
      },
    }, now)!;

    const merged = mergeLocalPhoneWords(goal, 320, now);
    expect(merged.todayWords.phone).toBe(320);
    expect(merged.todayWords.total).toBe(940);

    const nextDay = now + 86_400_000;
    const crossDay = mergeLocalPhoneWords(goal, 50, nextDay);
    expect(crossDay.date).toBe(getLocalDayKey(nextDay));
    expect(crossDay.todayWords.phone).toBe(50);
    expect(crossDay.todayWords.computer).toBe(0);
    expect(crossDay.todayWords.total).toBe(50);
  });

  it("字数累计只接受正数并按本地日归零", () => {
    const day = getLocalDayKey(now);
    expect(addDailyWords(null, 120, now)).toEqual({ day, words: 120 });
    expect(addDailyWords({ day, words: 120 }, 80, now)).toEqual({ day, words: 200 });
    expect(addDailyWords({ day, words: 200 }, -10, now)).toEqual({ day, words: 200 });

    const tomorrow = now + 86_400_000;
    expect(addDailyWords({ day, words: 200 }, 30, tomorrow)).toEqual({
      day: getLocalDayKey(tomorrow),
      words: 30,
    });
  });
});

describe("pending handoff target", () => {
  it("按 project+chapter 消费，不匹配章节时保留", () => {
    const target = {
      projectId: "p1",
      chapterId: "c2",
      paragraphIndex: 2,
      mode: "read" as const,
      source: "computer" as const,
    };
    const signal = new AbortController().signal;
    setPendingHandoffTarget(target, signal);
    expect(consumePendingHandoffTarget("p1", "c1", signal, "read")).toBeNull();
    expect(consumePendingHandoffTarget("p1", "c2", signal, "read")).toEqual(target);
    expect(consumePendingHandoffTarget("p1", "c2", signal, "read")).toBeNull();
  });
});
