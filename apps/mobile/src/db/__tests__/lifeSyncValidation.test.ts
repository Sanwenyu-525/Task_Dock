import { beforeEach, describe, expect, it } from "vitest";
import type { Change } from "../../lib/sync/protocol";
import { MAX_AMOUNT_MINOR } from "../../domain/life";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { createPurchase } from "../life";
import { applyPullChanges } from "../sync";

let itemId: string;
let eventId: string;

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
  const saved = await createPurchase({ name: "大米", occurredAt: 1 });
  itemId = saved.itemId;
  eventId = saved.eventId;
  await getDatabase().runAsync("DELETE FROM outbox");
});

function line(fields: Record<string, unknown>): Change {
  return { entity: "life_event_item", id: "remote-line", rev: 1, deleted: false, updated_at: 1,
    fields: { eventId, itemId, itemNameSnapshot: "大米", totalPriceMinor: 100, currency: "CNY", amountScale: 2, ...fields } };
}

describe("生活同步边界", () => {
  it.each([
    { totalPriceMinor: MAX_AMOUNT_MINOR + 1 },
    { totalPriceMinor: -1 },
    { unitPriceMinor: 0.5 },
    { totalPriceMinor: "100" },
    { amountScale: 1.5 },
    { quantityValue: "1e3" },
    { totalPriceMinor: 100, currency: "" },
  ])("非法购买字段保留为 invalid，绝不截断落库：%j", async (fields) => {
    const result = await applyPullChanges([line(fields)]);
    expect(result.rejected).toBe(1);
    expect(await getDatabase().getFirstAsync("SELECT id FROM life_event_items WHERE id = 'remote-line'"))
      .toBeNull();
    expect(await getDatabase().getFirstAsync("SELECT reason FROM life_sync_deferred WHERE target_id = 'remote-line'"))
      .toEqual({ reason: "invalid" });
  });

  it("同步接受历史数量0、历史JPY两位精度和金额上限", async () => {
    const result = await applyPullChanges([line({ quantityValue: "0", currency: "JPY", totalPriceMinor: MAX_AMOUNT_MINOR })]);
    expect(result.applied).toBe(1);
    expect(await getDatabase().getFirstAsync("SELECT quantity_value, total_price_minor, amount_scale FROM life_event_items WHERE id = 'remote-line'"))
      .toEqual({ quantity_value: "0", total_price_minor: MAX_AMOUNT_MINOR, amount_scale: 2 });
  });

  it.each([
    { byteSize: -1 },
    { byteSize: 1.5 },
    { transferState: "transferred" },
    { remoteRef: "file", remoteSource: null },
  ])("非法票据不落业务表，保留待处理诊断：%j", async (fields) => {
    const change: Change = { entity: "life_document_link", id: "bad-link", rev: 1, deleted: false,
      updated_at: 1, fields: { ownerType: "event", ownerId: eventId, documentRef: "remote-asset",
        documentSource: "capture_asset", documentName: "小票", transferState: "local", ...fields } };
    const result = await applyPullChanges([change]);
    expect(result.rejected).toBe(1);
    expect(await getDatabase().getFirstAsync("SELECT id FROM life_document_links WHERE id = 'bad-link'"))
      .toBeNull();
    expect(await getDatabase().getFirstAsync("SELECT reason FROM life_sync_deferred WHERE target_id = 'bad-link'"))
      .toEqual({ reason: "invalid" });
  });
});
