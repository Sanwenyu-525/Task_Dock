// 每日写作目标（K）的快照解析、跨天归零、本机字数合并与展示派生。
// 目标、休息日只来自电脑端 companion；手机端只展示，不提供修改控件。

export interface DailyGoalWords {
  computer: number;
  phone: number;
  total: number;
}

export interface DailyGoal {
  date: string | null;
  target: number | null;
  restDays: number[];
  isRestDay: boolean;
  todayWords: DailyGoalWords;
  achieved: boolean;
  updatedAt: number | null;
}

export type DailyGoalStatus = "active" | "achieved" | "rest" | "unset";

export interface DailyGoalSummary {
  status: DailyGoalStatus;
  valueLabel: string;
  denominatorLabel: string;
  stateLabel: string;
  hint: string;
  ratio: number;
  barTone: "active" | "done" | "rest" | "empty";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 设备本地日期 key：YYYY-MM-DD。 */
export function getLocalDayKey(ms: number = Date.now()): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeDayKey(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return DAY_KEY_RE.test(text) ? text : null;
}

function asNonNegativeInteger(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function asTarget(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  // 桌面端约束 300..10000；异常小值不用于进度条，但仍保留数字展示？
  // 契约要求目标未设为 null，非法目标同样按未设置处理，避免手机展示错误分母。
  if (n < 300 || n > 10_000) return null;
  return Math.floor(n);
}

function normalizeRestDays(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const days = new Set<number>();
  for (const item of value) {
    const n = typeof item === "number" ? item : Number(item);
    if (Number.isInteger(n) && n >= 0 && n <= 6) days.add(n);
  }
  return [...days].sort((a, b) => a - b);
}

function asTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function weekdayFromDayKey(dayKey: string | null, now: number): number {
  if (!dayKey) return new Date(now).getDay();
  const parsed = new Date(`${dayKey}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? new Date(now).getDay() : parsed.getDay();
}

function normalizeWords(raw: unknown): DailyGoalWords {
  const record = isRecord(raw) ? raw : {};
  const computer = asNonNegativeInteger(record.computer ?? record.computerWords);
  const phone = asNonNegativeInteger(record.phone ?? record.phoneWords);
  const totalRaw = asNonNegativeInteger(record.total);
  return {
    computer,
    phone,
    total: totalRaw || computer + phone,
  };
}

/** 从 companion payload 顶层或 settings 内解析每日目标；没有目标字段时返回 null。 */
export function parseCompanionDailyGoal(payload: unknown, now: number = Date.now()): DailyGoal | null {
  let parsed = payload;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  if (!isRecord(parsed)) return null;
  const settings = isRecord(parsed.settings) ? parsed.settings : null;
  const source =
    isRecord(parsed.dailyGoal)
      ? parsed.dailyGoal
      : settings && isRecord(settings.dailyGoal)
        ? settings.dailyGoal
        : null;
  if (!source) return null;

  const date = normalizeDayKey(source.date ?? source.day);
  const target = asTarget(source.target ?? source.dailyTarget);
  const restDays = normalizeRestDays(source.restDays ?? source.rest_days);
  const todayWords = normalizeWords(source.todayWords ?? source.words);
  const isRestDay =
    source.isRestDay === true ||
    source.is_rest_day === true ||
    restDays.includes(weekdayFromDayKey(date, now));
  const achieved = target !== null && todayWords.total >= target;
  const updatedAt = asTime(source.updatedAt ?? source.updated_at);

  return {
    date,
    target,
    restDays,
    isRestDay,
    todayWords,
    achieved,
    updatedAt,
  };
}

export interface LocalDailyWordsRecord {
  day: string;
  words: number;
}

/**
 * 累计本机净增字数。delta 只接受正数；跨天自动从新一天的 0 开始。
 * 非法 delta 返回原记录，不产生负字数或跨天结转。
 */
export function addDailyWords(
  record: LocalDailyWordsRecord | null | undefined,
  delta: number,
  now: number = Date.now(),
): LocalDailyWordsRecord {
  if (!Number.isFinite(delta) || delta <= 0) {
    return record && DAY_KEY_RE.test(record.day) && Number.isFinite(record.words)
      ? { day: record.day, words: Math.max(0, Math.floor(record.words)) }
      : { day: getLocalDayKey(now), words: 0 };
  }

  const today = getLocalDayKey(now);
  const current = record && record.day === today ? Math.max(0, Math.floor(record.words)) : 0;
  return { day: today, words: current + Math.floor(delta) };
}

export function progressRatio(current: number, target: number | null): number {
  if (!target || target <= 0) return 0;
  if (!Number.isFinite(current) || current <= 0) return 0;
  return Math.max(0, Math.min(1, current / target));
}

export function formatDailyWords(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString("zh-CN");
}

/**
 * 合并手机本地实时字数：只在快照日期与本机今天相同（或快照缺日期但仍是当天视图）时取 max。
 * 电脑字数始终来自快照，目标/休息日也只来自快照。
 */
export function mergeLocalPhoneWords(
  goal: DailyGoal | null,
  localPhoneWords: number,
  now: number = Date.now(),
): DailyGoal {
  const today = getLocalDayKey(now);
  const localWords = Number.isFinite(localPhoneWords) ? Math.max(0, Math.floor(localPhoneWords)) : 0;

  if (!goal) {
    return {
      date: today,
      target: null,
      restDays: [],
      isRestDay: false,
      todayWords: { computer: 0, phone: localWords, total: localWords },
      achieved: false,
      updatedAt: null,
    };
  }

  const sameDay = !goal.date || goal.date === today;
  // 快照属于另一个自然日时，电脑/手机字数都不能结转到今天；目标和休息日设置仍保留。
  const computer = sameDay ? goal.todayWords.computer : 0;
  const phone = sameDay
    ? Math.max(goal.todayWords.phone, localWords)
    : localWords;
  const total = computer + phone;
  const isRestDay = sameDay
    ? goal.isRestDay
    : goal.restDays.includes(new Date(now).getDay());

  return {
    ...goal,
    date: today,
    isRestDay,
    todayWords: { computer, phone, total },
    achieved: goal.target !== null && total >= goal.target,
  };
}

export function getDailyGoalStatus(goal: DailyGoal): DailyGoalStatus {
  if (goal.target === null) return "unset";
  if (goal.isRestDay) return "rest";
  return goal.todayWords.total >= goal.target ? "achieved" : "active";
}

export function formatDailyGoalSummary(goal: DailyGoal, _now: number = Date.now()): DailyGoalSummary {
  const status = getDailyGoalStatus(goal);
  const total = goal.todayWords.total;

  if (status === "unset") {
    return {
      status,
      valueLabel: "—",
      denominatorLabel: "",
      stateLabel: "今日未设目标",
      hint: "目标由电脑端设定，点按查看明细",
      ratio: 0,
      barTone: "empty",
    };
  }

  if (status === "rest") {
    return {
      status,
      valueLabel: formatDailyWords(total),
      denominatorLabel: "",
      stateLabel: "今日休息 · 不计目标",
      hint: "休息日不计目标，点按查看两端字数",
      ratio: 0,
      barTone: "rest",
    };
  }

  const ratio = progressRatio(total, goal.target);
  if (status === "achieved") {
    const over = goal.target ? total - goal.target : 0;
    return {
      status,
      valueLabel: formatDailyWords(total),
      denominatorLabel: goal.target ? `/ ${formatDailyWords(goal.target)} 字` : "",
      stateLabel: over > 0 ? `今日已达标 +${formatDailyWords(over)} 字` : "今日已达标",
      hint: "点按查看两端字数与目标说明",
      ratio: 1,
      barTone: "done",
    };
  }

  const remaining = goal.target ? Math.max(0, goal.target - total) : 0;
  return {
    status,
    valueLabel: formatDailyWords(total),
    denominatorLabel: goal.target ? `/ ${formatDailyWords(goal.target)} 字` : "",
    stateLabel: `未达标 · 还差 ${formatDailyWords(remaining)} 字`,
    hint: "点按查看两端字数与目标说明",
    ratio,
    barTone: "active",
  };
}
