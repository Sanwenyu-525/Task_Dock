//! 壳层 v2 数据纯函数单测：日历网格、任务分组、容量/相对时间/蓝牙图标推断。

import { describe, expect, it } from "vitest";
import {
  aqiBadgeTone,
  batteryPercentLabel,
  bluetoothDeviceIcon,
  calendarMatrix,
  clampMediaSeek,
  clampPercent,
  formatGb,
  formatMediaTime,
  formatRelativeTime,
  formatRemainingMinutes,
  formatTb,
  isoDate,
  localDateOfIso,
  localTimeOfIso,
  mediaSourceLabel,
  monthKey,
  parseMonthKey,
  primaryDisk,
  tasksByLocalDate,
} from "./shellDataModel";
import type { DesktopShellAgendaTask, DiskInfo } from "../lib/bridge";

function task(id: string, dueAt: string): DesktopShellAgendaTask {
  return { id, title: `任务 ${id}`, due_at: dueAt, status: "pending", priority: 2, category: "工作" };
}

describe("calendarMatrix", () => {
  it("生成 6×7 网格并以周一开头（2026-12 首日为周二）", () => {
    const cells = calendarMatrix(2026, 11, "2026-12-19");
    expect(cells).toHaveLength(42);
    expect(cells[0].date).toBeNull();
    expect(cells[1]).toMatchObject({ date: "2026-12-01", day: 1, inMonth: true });
    expect(cells.find((cell) => cell.date === "2026-12-19")?.isToday).toBe(true);
    expect(cells[31]).toMatchObject({ date: "2026-12-31", day: 31, inMonth: true });
    expect(cells[32].day).toBeNull();
  });
});

describe("month helpers", () => {
  it("格式化与解析 YYYY-MM", () => {
    expect(monthKey(2026, 0)).toBe("2026-01");
    expect(parseMonthKey("2026-12")).toEqual({ year: 2026, monthIndex: 11 });
    expect(parseMonthKey("2026-13")).toBeNull();
    expect(parseMonthKey("bad")).toBeNull();
  });
});

describe("tasksByLocalDate", () => {
  it("按本地日期分组并格式化时间", () => {
    const localIso = new Date(2026, 11, 19, 9, 30).toISOString();
    expect(localDateOfIso(localIso)).toBe("2026-12-19");
    expect(localTimeOfIso(localIso)).toBe("09:30");
    const map = tasksByLocalDate([task("a", localIso), task("b", localIso)]);
    expect(map.get("2026-12-19")?.map((item) => item.id)).toEqual(["a", "b"]);
    expect(isoDate(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});

describe("format helpers", () => {
  it("容量、百分比、剩余时间", () => {
    const gb = 1024 ** 3;
    expect(formatGb(22.7 * gb)).toBe("22.7 GB");
    expect(formatTb(1024 * gb)).toBe("1.0 TB");
    expect(clampPercent(120)).toBe(100);
    expect(clampPercent(-3)).toBe(0);
    expect(batteryPercentLabel(86)).toBe("86%");
    expect(batteryPercentLabel(null)).toBe("--%");
    expect(formatRemainingMinutes(260)).toBe("约 4 小时 20 分钟");
    expect(formatRemainingMinutes(null)).toBe("");
  });

  it("天气 AQI 徽标色调映射", () => {
    expect(aqiBadgeTone("优")).toBe("good");
    expect(aqiBadgeTone("良")).toBe("mod");
    expect(aqiBadgeTone("轻度污染")).toBe("light");
    expect(aqiBadgeTone("中度污染")).toBe("mid");
    expect(aqiBadgeTone(null)).toBe("mid");
  });

  it("相对时间", () => {
    const now = Date.parse("2026-12-19T12:00:00Z");
    expect(formatRelativeTime("2026-12-19T11:59:40Z", now)).toBe("刚刚");
    expect(formatRelativeTime("2026-12-19T11:48:00Z", now)).toBe("12 分钟前");
    expect(formatRelativeTime("2026-12-19T09:00:00Z", now)).toBe("3 小时前");
  });

  it("系统盘优先选择 C:，蓝牙设备名推断图标", () => {
    const disk = (letter: string): DiskInfo => ({
      letter, label: "", total_bytes: 100, free_bytes: 50, used_bytes: 50, percent: 50,
    });
    expect(primaryDisk([disk("D:"), disk("C:")])?.letter).toBe("C:");
    expect(primaryDisk([])).toBeNull();
    expect(bluetoothDeviceIcon("AirPods Pro")).toBe("headphones");
    expect(bluetoothDeviceIcon("MX Master 3S")).toBe("mouse");
    expect(bluetoothDeviceIcon("Keychron K3")).toBe("keyboard");
    expect(bluetoothDeviceIcon("Xbox 手柄")).toBe("gamepad");
    expect(bluetoothDeviceIcon("未知设备")).toBe("bluetooth");
  });

  it("媒体时间、跳转夹取与来源应用名称", () => {
    expect(formatMediaTime(48000)).toBe("0:48");
    expect(formatMediaTime(214000)).toBe("3:34");
    expect(formatMediaTime(-5)).toBe("0:00");
    expect(clampMediaSeek(107000, 214000)).toBe(107000);
    expect(clampMediaSeek(-10, 214000)).toBe(0);
    expect(clampMediaSeek(999999, 214000)).toBe(214000);
    expect(clampMediaSeek(500, 0)).toBe(0);
    expect(mediaSourceLabel("cloudmusic.exe")).toBe("网易云音乐");
    expect(mediaSourceLabel("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic")).toBe("媒体播放器");
    expect(mediaSourceLabel("Spotify.exe")).toBe("Spotify");
    expect(mediaSourceLabel("C:\\Program Files\\Foobar2000\\foobar2000.exe")).toBe("foobar2000");
    expect(mediaSourceLabel("")).toBe("系统媒体");
  });
});