import { describe, expect, it } from "vitest";
import type { LifePurchaseRow } from "../../../domain/life";
import { editPurchaseForm, emptyPurchaseForm, purchaseFormInput } from "../purchaseForm";

function purchase(): LifePurchaseRow {
  return {
    itemRowId: "row", eventId: "event", itemId: "item", itemName: "大米",
    occurredAt: new Date(2026, 11, 5, 16, 45, 12, 345).getTime(), createdAt: 1,
    merchant: "超市", quantityValue: "1", quantityUnit: "袋", unitPriceMinor: 150,
    totalPriceMinor: 10050, currency: "JPY", amountScale: 2, note: "", links: [],
  };
}

describe("购买表单保存", () => {
  it("只修改备注时保留原购买时刻与历史金额精度", () => {
    const original = purchase();
    const form = editPurchaseForm(original, "粮油");
    expect(form.total).toBe("100.50");
    expect(purchaseFormInput({ ...form, note: "补备注" })).toMatchObject({
      occurredAt: original.occurredAt, totalPrice: "100.50", note: "补备注",
    });
  });

  it("明确修改日期时使用新的本地日期", () => {
    const form = editPurchaseForm(purchase(), "");
    const input = purchaseFormInput({ ...form, dateText: "2026-12-04" });
    expect(input.occurredAt).toBe(new Date(2026, 11, 4).getTime());
  });

  it("快捷表单只填名称可以保存，金额必须搭配货币，非法日期被拒绝", () => {
    const form = { ...emptyPurchaseForm(""), name: "  牛奶  " };
    expect(purchaseFormInput(form).name).toBe("牛奶");
    expect(() => purchaseFormInput({ ...form, total: "5" })).toThrow("必须选择货币");
    expect(() => purchaseFormInput({ ...form, dateText: "2026-02-30" })).toThrow("日期格式");
  });
});
