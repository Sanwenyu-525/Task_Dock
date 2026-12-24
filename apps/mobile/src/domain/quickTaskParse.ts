// 中文自然语言快速录入解析（移动端确定性移植，参照桌面 `src-tauri/src/nlp.rs`）。
//
// 设计原则（与桌面一致）：
// - 只识别明确的日期 / 时刻 / 重复 / 提前提醒；未识别时 dueAt = null，标题保留原文，
//   不静默猜测（「买牛奶」就是一条没有时间的任务）；
// - 识别到日期但没有时刻时默认补 09:00，并用 `dateOnly = true` / `hasExplicitTime = false`
//   标明，确认卡需要向用户明示这个默认值；
// - 解析过程可解释：`matched` 记录所有被消费掉的原文片段；
// - 纯函数、零依赖、不读系统时钟（`nowMs` 可注入），不 import db / react-native / expo。
import {
  formatAnchor,
  serializeRecurrence,
  weekdayNum,
  type RecurrenceRule,
} from "./recurrence";

export interface QuickTaskParsed {
  /** 去掉时间表达后的标题（为空则回退原文） */
  title: string;
  /** 本地时区 epoch ms；未识别到日期/时刻时为 null */
  dueAt: number | null;
  /** 序列化后的重复规则（tasks.recurrence_rule 同格式）；无重复为 null */
  recurrenceRule: string | null;
  recurrence: RecurrenceRule | null;
  /** 提前提醒的分钟数（与桌面 advance_minutes 同义） */
  advanceMinutes: number | null;
  /** 被消费掉的原文片段（用于「已识别」提示） */
  matched: string[];
  /** 是否识别到明确时刻（含「下午」这类时段默认时刻） */
  hasExplicitTime: boolean;
  /** 仅识别到日期、未识别到时刻（已补默认 09:00） */
  dateOnly: boolean;
}

export interface QuickTaskDraft {
  /** 原话（trim 后） */
  source: string;
  title: string;
  /** 原话完整保留为任务描述，时间词不会丢 */
  description: string;
  dueAt: number | null;
  /** 默认提醒时刻：到点提醒（dueAt）或提前 advanceMinutes 分钟；无时间/已过期时为 null */
  remindAt: number | null;
  advanceMinutes: number | null;
  recurrenceRule: string | null;
  parsed: QuickTaskParsed;
  /** 是否识别到需要先确认的结构化信息（截止时间或重复） */
  structured: boolean;
  /** 截止时间已经过去（仍可建任务，但不会排提醒） */
  dueInPast: boolean;
  /** 原话里说了提前提醒，但提前后的时刻已经过去 → 不排提醒 */
  reminderInPast: boolean;
}

const DAY_MS = 86_400_000;
const WEEKDAY_TAIL = "[一二三四五六日天1-7周星期礼拜、,，~至到\\-]+";

const RX_ADVANCE = /提前\s*(\d+|[一二三四五六七八九十百]+)\s*(分钟|小时|天)/;
const RX_MONTHLY_LAST_WORKDAY = /每(?:个)?月\s*最后\s*一?\s*个?\s*工作日/;
const RX_MONTHLY_LAST_WEEKDAY =
  /每(?:个)?月\s*最后\s*一?\s*个?\s*(?:星期|周|礼拜)\s*([一二三四五六日天1-7])/;
const RX_MONTHLY_NTH_WEEKDAY =
  /每(?:个)?月\s*第\s*(一|二|三|四|五|1|2|3|4|5)\s*个?\s*(?:星期|周|礼拜)\s*([一二三四五六日天1-7])/;
const RX_MONTHLY_DAY = /每\s*(两|[一二三四五六七八九十]+|\d+)?\s*(?:个)?\s*月\s*(\d{1,2})\s*[日号]/;
const RX_BIWEEKLY = new RegExp(`每两(?:个)?(?:周|星期|礼拜)\\s*(${WEEKDAY_TAIL})`);
const RX_WORKDAY = /每(?:个)?工作日/;
const RX_WEEKLY = new RegExp(`每(?:个)?(?:周|星期|礼拜)\\s*(${WEEKDAY_TAIL})`);
const RX_DAILY = /(每天|每日)/;

const RX_RELATIVE = /(\d+|[一二三四五六七八九十百]+)\s*(分钟|小时|天|周)后/;
const RX_HALF_HOUR = /半小时后/;
const RX_SOON = /马上|立刻/;

const RX_DAY_WORD = /(大后天|后天|明天|明日|今晚|明晚|今天|今日)/;
const RX_WEEKDAY_DATE = new RegExp(
  `(下下周|下周|下个周|本周|这周|这个周|周|星期|礼拜)\\s*(${WEEKDAY_TAIL})`,
);
const RX_MONTH_DAY = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/;
const RX_ISO_DATE = /(\d{4})-(\d{1,2})-(\d{1,2})/;
const RX_MD_DATE = /\b(\d{1,2})-(\d{1,2})\b/;

const RX_HHMM = /(\d{1,2}):(\d{2})/;
const RX_HOUR =
  /(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上|夜里|深夜)?\s*(\d{1,2}|[一二两三四五六七八九十]+)\s*[点时]\s*(半|\d{1,2}|[一二两三四五六七八九十]+)?\s*分?/;
const RX_PERIOD = /(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上|夜里|深夜)/;

const TITLE_TRIM = /^[\s，,。.、；;：:！!？?\-—~]+|[\s，,。.、；;：:！!？?\-—~]+$/g;

interface ScanState {
  text: string;
  matched: string[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** 中文数字 → 整数（支持 0-9999，与桌面 cn_num 同规则） */
function cnNum(raw: string): number | null {
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw);
  let section = 0;
  let number = 0;
  let seen = false;
  for (const c of raw) {
    let digit: number;
    let unit: number;
    switch (c) {
      case "零":
        digit = 0;
        unit = 1;
        break;
      case "一":
      case "壹":
        digit = 1;
        unit = 1;
        break;
      case "二":
      case "两":
      case "贰":
        digit = 2;
        unit = 1;
        break;
      case "三":
      case "叁":
        digit = 3;
        unit = 1;
        break;
      case "四":
      case "肆":
        digit = 4;
        unit = 1;
        break;
      case "五":
      case "伍":
        digit = 5;
        unit = 1;
        break;
      case "六":
      case "陆":
        digit = 6;
        unit = 1;
        break;
      case "七":
      case "柒":
        digit = 7;
        unit = 1;
        break;
      case "八":
      case "捌":
        digit = 8;
        unit = 1;
        break;
      case "九":
      case "玖":
        digit = 9;
        unit = 1;
        break;
      case "十":
        digit = 0;
        unit = 10;
        break;
      case "百":
        digit = 0;
        unit = 100;
        break;
      default:
        return null;
    }
    seen = true;
    if (unit === 1) {
      number = digit;
    } else {
      section += (number === 0 ? 1 : number) * unit;
      number = 0;
    }
  }
  return seen ? section + number : null;
}

function weekdayChar(c: string): number | null {
  switch (c) {
    case "一":
      return 1;
    case "二":
      return 2;
    case "三":
      return 3;
    case "四":
      return 4;
    case "五":
      return 5;
    case "六":
      return 6;
    case "日":
    case "天":
    case "七":
      return 7;
    default:
      return c >= "1" && c <= "7" ? Number(c) : null;
  }
}

function periodDefaultHour(period: string): number | null {
  switch (period) {
    case "凌晨":
      return 5;
    case "早上":
    case "早晨":
    case "清晨":
      return 8;
    case "上午":
      return 9;
    case "中午":
      return 12;
    case "下午":
      return 14;
    case "傍晚":
      return 18;
    case "晚上":
      return 20;
    case "夜里":
    case "深夜":
      return 22;
    default:
      return null;
  }
}

function isEveningPeriod(period: string): boolean {
  return (
    period === "下午" ||
    period === "傍晚" ||
    period === "晚上" ||
    period === "夜里" ||
    period === "深夜"
  );
}

/** 解析星期尾串：「一」「三五」「一至五」「周一至周五」「1、3」「1-5」 */
function parseWeekdayTail(tail: string): number[] {
  const out: number[] = [];
  let last: number | null = null;
  let pendingRange = false;
  for (const c of tail) {
    if (c === "周" || c === "星" || c === "期" || c === "礼" || c === "拜") continue;
    if (c === "至" || c === "到" || c === "-" || c === "~") {
      pendingRange = true;
      continue;
    }
    const wd = weekdayChar(c);
    if (wd == null) continue;
    if (pendingRange) {
      if (last != null) {
        const a = wd >= last ? last : wd;
        const b = wd >= last ? wd : last;
        for (let d = a; d <= b; d += 1) {
          if (!out.includes(d)) out.push(d);
        }
      }
      pendingRange = false;
    } else if (!out.includes(wd)) {
      out.push(wd);
    }
    last = wd;
  }
  out.sort((a, b) => a - b);
  return out;
}

/** 若 pattern 匹配：记录被消费片段并从文本中移除，返回各捕获组（缺省为空串） */
function take(pattern: RegExp, state: ScanState): string[] | null {
  const match = pattern.exec(state.text);
  if (!match) return null;
  const whole = match[0];
  if (!whole) return null;
  state.matched.push(whole);
  const index = state.text.indexOf(whole);
  if (index >= 0) {
    state.text = `${state.text.slice(0, index)} ${state.text.slice(index + whole.length)}`;
  }
  return match.slice(1).map((group) => group ?? "");
}

function consumeWhole(whole: string, state: ScanState): void {
  state.matched.push(whole);
  const index = state.text.indexOf(whole);
  if (index >= 0) {
    state.text = `${state.text.slice(0, index)} ${state.text.slice(index + whole.length)}`;
  }
}

function startOfLocalDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function addLocalDays(ms: number, days: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

function atLocalClock(dayStart: number, hour: number, minute: number): number {
  const date = new Date(dayStart);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    hour,
    minute,
    0,
    0,
  ).getTime();
}

function dayNumber(date: Date): number {
  return Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS,
  );
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

/** 构造本地日期；无效日期（如 2 月 30 日）返回 null，不自动进位 */
function makeLocalDate(year: number, monthIndex: number, day: number): Date | null {
  const date = new Date(year, monthIndex, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== monthIndex ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

function nthWeekdayInMonth(
  year: number,
  monthIndex: number,
  weekdays: number[],
  pos: number,
): Date | null {
  const hits: Date[] = [];
  const total = daysInMonth(year, monthIndex);
  for (let day = 1; day <= total; day += 1) {
    const date = new Date(year, monthIndex, day);
    if (weekdays.includes(weekdayNum(date))) hits.push(date);
  }
  if (hits.length === 0) return null;
  if (pos === -1) return hits[hits.length - 1];
  return hits[pos - 1] ?? null;
}

/**
 * 重复规则从「现在」起算的第一次发生（时刻取 hour:minute，严格晚于 nowMs）。
 * 相位原点固定为解析当天（与 formatAnchor 一致），供之后完成本期推进使用。
 */
function nextOccurrenceAtClock(
  rule: RecurrenceRule,
  nowMs: number,
  hour: number,
  minute: number,
): number | null {
  const now = new Date(nowMs);
  const todayStart = startOfLocalDay(nowMs);
  const interval = Math.max(1, rule.interval);

  if (rule.freq === "daily") {
    for (let step = 0; step <= 2_000; step += 1) {
      const candidate = atLocalClock(addLocalDays(todayStart, step), hour, minute);
      if (candidate > nowMs) return candidate;
    }
    return null;
  }

  if (rule.freq === "weekly") {
    const weekdays = rule.by_weekday.length > 0 ? rule.by_weekday : [weekdayNum(now)];
    const anchorDay = dayNumber(now);
    for (let offset = 0; offset <= 800; offset += 1) {
      const dayStart = addLocalDays(todayStart, offset);
      const date = new Date(dayStart);
      if (!weekdays.includes(weekdayNum(date))) continue;
      const weeks = Math.floor((dayNumber(date) - anchorDay) / 7);
      if (weeks % interval !== 0) continue;
      const candidate = atLocalClock(dayStart, hour, minute);
      if (candidate > nowMs) return candidate;
    }
    return null;
  }

  const anchorMonth = now.getFullYear() * 12 + now.getMonth();
  const setpos =
    rule.by_setpos != null && rule.by_weekday.length > 0 ? rule.by_setpos : null;
  for (let k = 0; k <= 1_200; k += 1) {
    const total = anchorMonth + k * interval;
    const year = Math.floor(total / 12);
    const monthIndex = ((total % 12) + 12) % 12;
    let date: Date | null;
    if (setpos != null) {
      date = nthWeekdayInMonth(year, monthIndex, rule.by_weekday, setpos);
    } else {
      const day = Math.min(
        Math.max(rule.by_monthday ?? now.getDate(), 1),
        daysInMonth(year, monthIndex),
      );
      date = new Date(year, monthIndex, day);
    }
    if (!date) continue;
    const candidate = atLocalClock(date.getTime(), hour, minute);
    if (candidate > nowMs) return candidate;
  }
  return null;
}

/** 解析一句中文快速录入文本（纯函数；`nowMs` 可注入以便测试） */
export function parseQuickTaskText(
  input: string,
  nowMs: number = Date.now(),
): QuickTaskParsed {
  const original = input.trim();
  const state: ScanState = { text: original, matched: [] };
  const matched = state.matched;

  let dueAt: number | null = null;
  let hasExplicitTime = false;
  let dateOnly = false;
  let evening = false;
  let periodSeen = false;
  let dateStart: number | null = null;
  let hourOpt: number | null = null;
  let minuteOpt: number | null = null;
  let advanceMinutes: number | null = null;
  let recurrence: RecurrenceRule | null = null;

  const todayStart = startOfLocalDay(nowMs);
  const today = new Date(todayStart);
  const anchor = formatAnchor(nowMs);
  let g: string[] | null = null;

  // 1) 提前提醒：提前30分钟 / 提前2小时
  if ((g = take(RX_ADVANCE, state))) {
    const n = cnNum(g[0]) ?? 0;
    const mins = g[1] === "小时" ? n * 60 : g[1] === "天" ? n * 1440 : n;
    if (mins > 0) advanceMinutes = mins;
  }

  // 2) 重复规则：按「最具体 → 最泛化」顺序尝试，月内位置规则先于普通每月 N 日
  if (take(RX_MONTHLY_LAST_WORKDAY, state)) {
    recurrence = {
      freq: "monthly",
      interval: 1,
      by_weekday: [1, 2, 3, 4, 5],
      by_monthday: null,
      by_setpos: -1,
      anchor,
    };
  } else if ((g = take(RX_MONTHLY_LAST_WEEKDAY, state))) {
    const wd = weekdayChar((g[0] ?? "").charAt(0));
    if (wd != null) {
      recurrence = {
        freq: "monthly",
        interval: 1,
        by_weekday: [wd],
        by_monthday: null,
        by_setpos: -1,
        anchor,
      };
    }
  } else if ((g = take(RX_MONTHLY_NTH_WEEKDAY, state))) {
    const ordRaw = g[0] ?? "";
    const ord =
      ordRaw === "一" || ordRaw === "1"
        ? 1
        : ordRaw === "二" || ordRaw === "2"
          ? 2
          : ordRaw === "三" || ordRaw === "3"
            ? 3
            : ordRaw === "四" || ordRaw === "4"
              ? 4
              : ordRaw === "五" || ordRaw === "5"
                ? 5
                : 1;
    const wd = weekdayChar((g[1] ?? "").charAt(0));
    if (wd != null) {
      recurrence = {
        freq: "monthly",
        interval: 1,
        by_weekday: [wd],
        by_monthday: null,
        by_setpos: ord,
        anchor,
      };
    }
  } else if ((g = take(RX_MONTHLY_DAY, state))) {
    const interval = cnNum(g[0] ?? "") ?? 1;
    const day = clamp(Number.parseInt(g[1] ?? "1", 10) || 1, 1, 31);
    recurrence = {
      freq: "monthly",
      interval: interval >= 1 ? interval : 1,
      by_weekday: [],
      by_monthday: day,
      by_setpos: null,
      anchor,
    };
  } else if ((g = take(RX_BIWEEKLY, state))) {
    const days = parseWeekdayTail(g[0] ?? "");
    if (days.length > 0) {
      recurrence = {
        freq: "weekly",
        interval: 2,
        by_weekday: days,
        by_monthday: null,
        by_setpos: null,
        anchor,
      };
    }
  } else if (take(RX_WORKDAY, state)) {
    recurrence = {
      freq: "weekly",
      interval: 1,
      by_weekday: [1, 2, 3, 4, 5],
      by_monthday: null,
      by_setpos: null,
      anchor,
    };
  } else if ((g = take(RX_WEEKLY, state))) {
    const days = parseWeekdayTail(g[0] ?? "");
    if (days.length > 0) {
      recurrence = {
        freq: "weekly",
        interval: 1,
        by_weekday: days,
        by_monthday: null,
        by_setpos: null,
        anchor,
      };
    }
  } else if (take(RX_DAILY, state)) {
    recurrence = {
      freq: "daily",
      interval: 1,
      by_weekday: [],
      by_monthday: null,
      by_setpos: null,
      anchor,
    };
  }

  // 3) 相对时间：N 分钟后 / 半小时后 / 马上
  if (dueAt == null && (g = take(RX_RELATIVE, state))) {
    const n = cnNum(g[0]) ?? 0;
    const unitMs =
      g[1] === "小时"
        ? 3_600_000
        : g[1] === "天"
          ? DAY_MS
          : g[1] === "周"
            ? 7 * DAY_MS
            : 60_000;
    if (n > 0) {
      dueAt = nowMs + n * unitMs;
      hasExplicitTime = true;
    }
  }
  if (dueAt == null && take(RX_HALF_HOUR, state)) {
    dueAt = nowMs + 30 * 60_000;
    hasExplicitTime = true;
  }
  if (dueAt == null && take(RX_SOON, state)) {
    dueAt = nowMs + 5 * 60_000;
    hasExplicitTime = true;
  }

  // 4) 日期词：今天 / 明天 / 后天 / 今晚…
  if (dueAt == null && (g = take(RX_DAY_WORD, state))) {
    const word = g[0] ?? "";
    const offset =
      word === "大后天"
        ? 3
        : word === "后天" || word === "明日"
          ? 2
          : word === "明天"
            ? 1
            : 0;
    dateStart = addLocalDays(todayStart, offset);
    if (word === "今晚" || word === "明晚") evening = true;
  }

  // 5) 星期表达：下周三 / 周三 / 本周五
  if (dueAt == null && dateStart == null && (g = take(RX_WEEKDAY_DATE, state))) {
    const scope = g[0] ?? "周";
    const days = parseWeekdayTail(g[1] ?? "");
    if (days.length > 0) {
      const first = days[0];
      const back = weekdayNum(today) - 1;
      const monday = addLocalDays(todayStart, -back);
      const base =
        scope === "下周" || scope === "下个周"
          ? addLocalDays(monday, 7)
          : scope === "下下周"
            ? addLocalDays(monday, 14)
            : monday;
      let date = addLocalDays(base, first - 1);
      if (date < todayStart) date = addLocalDays(date, 7);
      dateStart = date;
    }
  }

  // 6) 月日：3月5日 / 12月31号
  if (dueAt == null && dateStart == null && (g = take(RX_MONTH_DAY, state))) {
    const month = clamp(Number.parseInt(g[0] ?? "1", 10) || 1, 1, 12);
    const day = clamp(Number.parseInt(g[1] ?? "1", 10) || 1, 1, 31);
    let year = today.getFullYear();
    let date = makeLocalDate(year, month - 1, day);
    if (date && date.getTime() < todayStart) {
      year += 1;
      date = makeLocalDate(year, month - 1, day);
    }
    if (date) dateStart = date.getTime();
  }

  // 7) ISO / M-D（月-日）
  if (dueAt == null && dateStart == null && (g = take(RX_ISO_DATE, state))) {
    const year = Number.parseInt(g[0] ?? "2026", 10) || 2026;
    const month = clamp(Number.parseInt(g[1] ?? "1", 10) || 1, 1, 12);
    const day = clamp(Number.parseInt(g[2] ?? "1", 10) || 1, 1, 31);
    const date = makeLocalDate(year, month - 1, day);
    if (date) dateStart = date.getTime();
  }
  if (dueAt == null && dateStart == null && (g = take(RX_MD_DATE, state))) {
    const month = clamp(Number.parseInt(g[0] ?? "1", 10) || 1, 1, 12);
    const day = clamp(Number.parseInt(g[1] ?? "1", 10) || 1, 1, 31);
    let year = today.getFullYear();
    let date = makeLocalDate(year, month - 1, day);
    if (date && date.getTime() < todayStart) {
      year += 1;
      date = makeLocalDate(year, month - 1, day);
    }
    if (date) dateStart = date.getTime();
  }

  // 8) 时刻
  if (dueAt == null) {
    // 8a. HH:MM
    if ((g = take(RX_HHMM, state))) {
      const h = Number.parseInt(g[0] ?? "99", 10);
      const m = Number.parseInt(g[1] ?? "0", 10);
      if (h < 24 && m < 60) {
        hourOpt = h;
        minuteOpt = m;
        hasExplicitTime = true;
      }
    }
    // 8b. 下午三点 / 3点半 / 8点15分 / 九点
    if (hourOpt == null) {
      const hit = RX_HOUR.exec(state.text);
      if (hit) {
        const whole = hit[0];
        const period = hit[1] ?? "";
        const hourRaw = hit[2] ?? "";
        const minuteRaw = hit[3];
        let consumed = false;
        if (period) periodSeen = true;
        const hValue = cnNum(hourRaw);
        if (hValue != null && hValue <= 24) {
          let h = hValue;
          const minute =
            minuteRaw === "半"
              ? 30
              : minuteRaw != null
                ? (cnNum(minuteRaw) ?? 0)
                : 0;
          if (h === 24) h = 0;
          if (isEveningPeriod(period) && h < 12) h += 12;
          if (h < 24 && minute < 60) {
            hourOpt = h;
            minuteOpt = minute;
            hasExplicitTime = true;
            if (isEveningPeriod(period)) evening = true;
            consumed = true;
          }
        }
        // 仅匹配到时段词（如「下午」）也消费掉，避免 8c 重复匹配
        if (!consumed && period) consumed = true;
        if (consumed) consumeWhole(whole, state);
      }
    }
    // 8c. 仅有时段词：下午 / 晚上
    if (hourOpt == null && (g = take(RX_PERIOD, state))) {
      const period = g[0] ?? "";
      const h = periodDefaultHour(period);
      if (h != null) {
        hourOpt = h;
        hasExplicitTime = true;
        periodSeen = true;
        if (isEveningPeriod(period)) evening = true;
      }
    }
  }

  // 9) 合成 due
  if (dueAt == null) {
    if (recurrence) {
      const h = hourOpt ?? 9;
      const m = minuteOpt ?? 0;
      dueAt = nextOccurrenceAtClock(recurrence, nowMs, h, m);
      hasExplicitTime = hourOpt != null || minuteOpt != null;
    } else if (hourOpt != null || minuteOpt != null || dateStart != null) {
      const dayStart = dateStart ?? todayStart;
      let h: number;
      let m: number;
      let explicit: boolean;
      if (hourOpt != null) {
        h = hourOpt;
        m = minuteOpt ?? 0;
        explicit = true;
      } else if (evening) {
        h = 20;
        m = 0;
        explicit = true;
      } else {
        h = 9;
        m = 0;
        explicit = false;
      }
      // 「今晚 8 点」这类：时段词要求下午/晚上时，12 小时制 +12
      if (evening && h < 12) h += 12;
      // 无时段词的裸时刻：1-6 点按下午处理（待办场景惯例），7-11 按上午
      if (!periodSeen && !evening && h >= 1 && h <= 6) h += 12;
      dueAt = atLocalClock(dayStart, h, m);
      hasExplicitTime = hasExplicitTime || explicit;
      dateOnly = !explicit;
    }
  }

  // 10) 标题清理：把被消费的时间片段从原文里移除
  let title = original;
  for (const piece of matched) {
    if (piece) title = title.split(piece).join(" ");
  }
  title = title
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(TITLE_TRIM, "");
  if (!title) title = original;

  const recurrenceRule = recurrence ? serializeRecurrence(recurrence) : null;

  return {
    title,
    dueAt,
    recurrenceRule,
    recurrence,
    advanceMinutes,
    matched: [...matched],
    hasExplicitTime,
    dateOnly,
  };
}

/**
 * 把一句话转成「确认卡草稿」：解析 + 默认提醒策略。
 * - 有截止时间且还没过期：默认提醒 = 到点（dueAt）；说了「提前 X」就提前 X 分钟；
 * - 截止时间已过 / 提前后的时刻已过：不排提醒，并分别用 dueInPast / reminderInPast 明示；
 * - 没有识别到时间：structured=false，保持旧的「直接创建」路径不变。
 */
export function buildQuickTaskDraft(
  input: string,
  nowMs: number = Date.now(),
): QuickTaskDraft {
  const source = input.trim();
  const parsed = parseQuickTaskText(source, nowMs);
  const title = parsed.title.trim() || source;
  const structured = parsed.dueAt != null || parsed.recurrenceRule != null;
  const dueInPast = parsed.dueAt != null && parsed.dueAt <= nowMs;

  let remindAt: number | null = null;
  let advanceMinutes: number | null = null;
  let reminderInPast = false;
  if (parsed.dueAt != null && !dueInPast) {
    const advance =
      parsed.advanceMinutes != null && parsed.advanceMinutes > 0
        ? parsed.advanceMinutes
        : null;
    const candidate =
      advance != null ? parsed.dueAt - advance * 60_000 : parsed.dueAt;
    if (candidate > nowMs) {
      remindAt = candidate;
      advanceMinutes = advance;
    } else {
      reminderInPast = true;
    }
  }

  return {
    source,
    title,
    description: source,
    dueAt: parsed.dueAt,
    remindAt,
    advanceMinutes,
    recurrenceRule: parsed.recurrenceRule,
    parsed,
    structured,
    dueInPast,
    reminderInPast,
  };
}