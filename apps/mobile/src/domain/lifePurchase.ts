import {
  currencyDecimals,
  normalizeCurrency,
  normalizeQuantity,
  parseMoneyMinor,
  type LifeDocumentLinkInput,
  type LifePurchaseInput,
} from "./life";

/** 新增和编辑共用输入校验；历史精度由仓储读行后传入。 */
export function validatePurchase(input: LifePurchaseInput, amountScaleOverride?: number | null) {
  const name = input.name.trim();
  if (!name) throw new Error("请填写商品名称");
  if (!Number.isFinite(input.occurredAt)) throw new Error("请选择有效的购买日期");
  const quantityValue = normalizeQuantity(input.quantityValue);
  const quantityUnit = (input.quantityUnit ?? "").trim();
  if (quantityValue !== null && quantityUnit === "") throw new Error("填写数量时必须填写单位");
  const currency = normalizeCurrency(input.currency);
  const totalMinor = parseMoneyMinor(input.totalPrice, currency, amountScaleOverride);
  return {
    name,
    occurredAt: input.occurredAt,
    quantityValue,
    quantityUnit,
    totalMinor,
    currency,
    amountScale: amountScaleOverride ?? (totalMinor === null ? 2 : currencyDecimals(currency)),
    merchant: (input.merchant ?? "").trim(),
    category: (input.category ?? "").trim(),
    note: (input.note ?? "").trim(),
  };
}

export function validateLifeDocumentInput(input: LifeDocumentLinkInput): void {
  if (!input.documentRef.trim()) throw new Error("票据文件引用不能为空");
  if (input.byteSize != null && (!Number.isSafeInteger(input.byteSize) || input.byteSize < 0)) {
    throw new Error("票据文件大小必须是非负整数");
  }
  if (input.transferState === "transferred") {
    throw new Error("请在原图实际传输成功后标记已传输");
  }
}
