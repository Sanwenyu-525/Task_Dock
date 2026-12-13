import {
  formatLifeDate,
  normalizeCurrency,
  parseLifeDateInput,
  type LifePurchaseInput,
  type LifePurchaseRow,
} from "../../domain/life";

export interface PurchaseForm {
  mode: "create" | "edit";
  eventId: string | null;
  originalOccurredAt: number | null;
  name: string;
  dateText: string;
  quantity: string;
  unit: string;
  total: string;
  currency: string;
  merchant: string;
  category: string;
  note: string;
}

export function emptyPurchaseForm(currency: string): PurchaseForm {
  return {
    mode: "create",
    eventId: null,
    originalOccurredAt: null,
    name: "",
    dateText: formatLifeDate(Date.now()),
    quantity: "",
    unit: "",
    total: "",
    currency,
    merchant: "",
    category: "",
    note: "",
  };
}

export function editPurchaseForm(purchase: LifePurchaseRow, category: string): PurchaseForm {
  const scale = purchase.amountScale;
  const minor = purchase.totalPriceMinor;
  const factor = 10 ** scale;
  const total = minor === null ? "" : scale === 0 ? String(minor)
    : `${Math.floor(minor / factor)}.${String(minor % factor).padStart(scale, "0")}`;
  return {
    mode: "edit",
    eventId: purchase.eventId,
    originalOccurredAt: purchase.occurredAt,
    name: purchase.itemName,
    dateText: formatLifeDate(purchase.occurredAt),
    quantity: purchase.quantityValue ?? "",
    unit: purchase.quantityUnit,
    total,
    currency: purchase.currency,
    merchant: purchase.merchant,
    category,
    note: purchase.note,
  };
}

/** 日期只显示到天：未修改该天时保留原绝对时刻，避免编辑备注改变历史顺序。 */
export function purchaseFormInput(form: PurchaseForm): LifePurchaseInput {
  const name = form.name.trim();
  if (!name) throw new Error("请填写商品名称");
  const date = parseLifeDateInput(form.dateText);
  if (date === null) throw new Error("日期格式应为 YYYY-MM-DD");
  const total = form.total.trim();
  if (total && !form.currency) throw new Error("填写金额时必须选择货币");
  return {
    name,
    occurredAt: form.originalOccurredAt !== null &&
      formatLifeDate(form.originalOccurredAt) === form.dateText.trim()
      ? form.originalOccurredAt : date,
    quantityValue: form.quantity.trim() || null,
    quantityUnit: form.unit.trim() || null,
    totalPrice: total || null,
    currency: form.currency ? normalizeCurrency(form.currency) : null,
    merchant: form.merchant.trim() || null,
    category: form.category.trim() || null,
    note: form.note.trim() || null,
  };
}
