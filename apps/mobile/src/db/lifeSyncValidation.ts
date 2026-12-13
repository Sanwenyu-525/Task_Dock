import { MAX_AMOUNT_MINOR, normalizeCurrency, normalizeQuantity } from "../domain/life";
import type { Change } from "../lib/sync/protocol";

export function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

export function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

export function parseAliases(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** 同步复制接受旧行数量 0 与旧货币精度，但不截断非法金额或伪造原图传输结果。 */
export function invalidLifeChange(change: Change): string | null {
  if (change.deleted) return null;
  const fields = change.fields;
  if (change.entity === "life_event_item") {
    for (const value of [fields.unitPriceMinor, fields.totalPriceMinor]) {
      if (value != null && (typeof value !== "number" || !Number.isSafeInteger(value)
        || value < 0 || value > MAX_AMOUNT_MINOR)) return "购买金额必须为范围内的非负整数";
    }
    const scale = fields.amountScale ?? 2;
    if (typeof scale !== "number" || !Number.isInteger(scale) || scale < 0 || scale > 3) {
      return "购买金额精度无效";
    }
    try {
      const currency = normalizeCurrency(asString(fields.currency));
      if (!currency && (fields.unitPriceMinor != null || fields.totalPriceMinor != null)) {
        return "购买金额缺少货币";
      }
      const quantity = fields.quantityValue;
      if (quantity != null && !(typeof quantity === "string" && /^0{1,12}(?:\.0{1,3})?$/.test(quantity))) {
        if (typeof quantity !== "string") return "购买数量格式无效";
        normalizeQuantity(quantity);
      }
    } catch {
      return "购买数量或货币格式无效";
    }
  }
  if (change.entity === "life_document_link") {
    const bytes = fields.byteSize;
    if (bytes != null && (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0)) {
      return "票据文件大小必须是非负整数";
    }
    const ref = asString(fields.remoteRef).trim();
    const source = asString(fields.remoteSource);
    if ((ref || source) && (!ref || !["file", "shelf_item"].includes(source))) {
      return "票据远端引用与来源必须完整";
    }
    const state = fields.transferState ?? "local";
    if (!["local", "metadata_only", "transferred", "missing"].includes(asString(state))) {
      return "票据传输状态无效";
    }
    if (state === "transferred" && !ref) return "已传输票据缺少远端引用";
  }
  return null;
}
