//! 能力中心统一的时间展示：本地化到分钟，避免表格/卡片里直接露出 ISO 字符串。
//! 无法解析的旧值按原样返回，保证诊断信息不丢。

export function formatCapabilityTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
