//! 概览分区纯计算：数值区间、关注项判定与展示行类型。
//!
//! 从 `OverviewSegment.tsx` 拆出；不依赖 React、不读 locale、不发起 IPC，
//! 输入输出与拆分前逐值一致；文案拼装仍在 `OverviewSegment.useOverviewModel`。

/** 有效百分比的最小/最大值（null 不参与；不足两个点返回 null）。 */
export interface TrendRange {
  min: number;
  max: number;
}

/**
 * 有效百分比的最小/最大值（null 不参与；不足两个点返回 null）。
 */
export function percentRange(values: ReadonlyArray<number | null>): TrendRange | null {
  const valid = values.filter(
    (value): value is number => value !== null && Number.isFinite(value),
  );
  if (valid.length < 2) return null;
  return { min: Math.min(...valid), max: Math.max(...valid) };
}

/** 压力等级是否值得在关注摘要里出现（未知/正常不进入）。 */
export function isAttention(level: string, anomaly: unknown): boolean {
  return Boolean(anomaly) || level === "attention" || level === "critical";
}

/** 关注摘要里的一条项：名称 + 状态文案 + 展示等级。 */
export interface AttentionItem {
  key: string;
  name: string;
  status: string;
  level: string;
}

/** 主卡事实行：已用 / 剩余 / 总量。 */
export interface FactRow {
  key: string;
  label: string;
  value: string;
}
