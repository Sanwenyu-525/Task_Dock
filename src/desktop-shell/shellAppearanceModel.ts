//! 桌面壳层外观参数模型（与 Rust `desktop_shell::appearance::ShellAppearance` 对齐）。
//!
//! 设置键 `desktop_shell_appearance`：版本化 JSON；读取容错，缺失/损坏回默认。
//! clamp 区间：clarity 25–100、blur 10–64、radius 12–30、wave_gain 20–70。

/** Dock 胶囊水平位置：居中、靠左（跟随天气岛）、靠右（贴托盘岛）。 */
export type DockPosition = "center" | "left" | "right";

export const DOCK_POSITIONS: readonly DockPosition[] = ["center", "left", "right"];

/** 与 Rust `ShellAppearance` 对齐的外观参数。 */
export interface ShellAppearance {
  version: number;
  /** 玻璃透明度 25–100：越高越通透、越低越不透明（对齐原型「透明度」滑杆）。 */
  clarity: number;
  /** 背景模糊半径（px）10–64。 */
  blur: number;
  /** 液态玻璃容器圆角（px）12–30。 */
  radius: number;
  /** Dock 波浪放大开关；关闭后不再触发任何缩放。 */
  wave_enabled: boolean;
  /** 波浪最大放大比例（百分比）20–70。 */
  wave_gain: number;
  /** Dock 水平位置；默认居中。 */
  dock_position: DockPosition;
}

export const APPEARANCE_RANGES = {
  clarity: { min: 25, max: 100 },
  blur: { min: 10, max: 64 },
  radius: { min: 12, max: 30 },
  waveGain: { min: 20, max: 70 },
} as const;

/** 原型 v5/v6 默认值：clarity 82、blur 38、radius 20、波浪开、gain 46%。 */
export const DEFAULT_APPEARANCE: ShellAppearance = {
  version: 1,
  clarity: 82,
  blur: 38,
  radius: 20,
  wave_enabled: true,
  wave_gain: 46,
  dock_position: "center",
};

/** 非法或缺失的 Dock 位置回默认居中。 */
export function normalizeDockPosition(value: unknown): DockPosition {
  return value === "left" || value === "right" || value === "center" ? value : DEFAULT_APPEARANCE.dock_position;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 数值字段：缺失 / 非有限数回 fallback，再收敛到区间（对齐 Rust `number_or`）。 */
function numericField(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, min, max);
}

/** 把外部输入收敛到合法区间；布尔原样保留。 */
export function normalizeAppearance(input: Partial<ShellAppearance>): ShellAppearance {
  const fallback = DEFAULT_APPEARANCE;
  return {
    version: fallback.version,
    clarity: numericField(input.clarity, fallback.clarity, APPEARANCE_RANGES.clarity.min, APPEARANCE_RANGES.clarity.max),
    blur: numericField(input.blur, fallback.blur, APPEARANCE_RANGES.blur.min, APPEARANCE_RANGES.blur.max),
    radius: numericField(input.radius, fallback.radius, APPEARANCE_RANGES.radius.min, APPEARANCE_RANGES.radius.max),
    wave_enabled: typeof input.wave_enabled === "boolean" ? input.wave_enabled : fallback.wave_enabled,
    wave_gain: numericField(input.wave_gain, fallback.wave_gain, APPEARANCE_RANGES.waveGain.min, APPEARANCE_RANGES.waveGain.max),
    dock_position: normalizeDockPosition(input.dock_position),
  };
}

/** 从未知 JSON 解码；缺失/损坏/类型不符逐项回默认，整体失败回默认。 */
export function appearanceFromJson(value: unknown): ShellAppearance {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return normalizeAppearance(DEFAULT_APPEARANCE);
  }
  const record = value as Record<string, unknown>;
  return normalizeAppearance({
    clarity: Number(record.clarity),
    blur: Number(record.blur),
    radius: Number(record.radius),
    wave_enabled: typeof record.wave_enabled === "boolean" ? record.wave_enabled : undefined,
    wave_gain: Number(record.wave_gain),
    dock_position: normalizeDockPosition(record.dock_position),
  });
}

/** 由透明度推导玻璃底色不透明度（0–0.45）：对齐原型 `(100 - clarity) / 100 * 0.6`，
 * 越高越通透（82 → 0.108、100 → 0）；底色叠层叠在模糊快照之上，越低越不透明以保证可读。 */
export function alphaFromClarity(clarity: number): number {
  const clamped = clamp(clarity, APPEARANCE_RANGES.clarity.min, APPEARANCE_RANGES.clarity.max);
  return Math.round(((100 - clamped) / 100) * 0.6 * 1000) / 1000;
}
