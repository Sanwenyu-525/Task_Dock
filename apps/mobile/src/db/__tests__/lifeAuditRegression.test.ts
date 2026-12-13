import { beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import {
  createDocumentLink, createPurchase, createReceiptEvent, getDocumentLink,
  markDocumentUploaded, relinkDocument, setDocumentLinkTransferState,
  getItemHistory, getEventDetail, updatePurchase, forgetDocumentFileUpload, markDocumentFileUploaded,
} from "../life";
import { editPurchaseForm, purchaseFormInput } from "../../lib/life/purchaseForm";

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
  await getDatabase().runAsync(
    `INSERT INTO capture_assets
      (id, kind, source, name, local_path, mime, byte_size, state, created_at, updated_at)
     VALUES ('receipt', 'photo', 'camera', '小票.jpg', '/tmp/receipt.jpg',
             'image/jpeg', 100, 'saved', 1, 1)`,
  );
});

describe("生活票据完整性回归", () => {
  it("同次购买有重复商品行时次数按事件计算，间隔取不同购买事件", async () => {
    const first = await createPurchase({ name: "大米", occurredAt: new Date(2026, 11, 1).getTime() });
    const latest = await createPurchase({ name: "大米", occurredAt: new Date(2026, 11, 4, 15).getTime() });
    await getDatabase().runAsync(
      `INSERT INTO life_event_items
        (id, event_id, item_id, item_name_snapshot, created_at, updated_at)
       VALUES ('same-event-second-line', ?, ?, '大米', 1, 1)`, [latest.eventId, first.itemId],
    );
    const history = await getItemHistory(first.itemId);
    expect(history?.purchases).toHaveLength(3);
    expect(history?.totalCount).toBe(2);
    expect(history?.intervalDays).toBe(3);
  });

  it("只修改备注时保留原购买时分秒和已保存单价；禁止变更隐藏单价的货币", async () => {
    const at = new Date(2026, 11, 5, 16, 45, 12, 345).getTime();
    const saved = await createPurchase({ name: "大米", occurredAt: at, totalPrice: "100", currency: "JPY" });
    await getDatabase().runAsync(
      "UPDATE life_event_items SET unit_price_minor = 150, amount_scale = 2 WHERE id = ?", [saved.itemRowId],
    );
    const purchase = (await getItemHistory(saved.itemId))!.purchases[0];
    const form = { ...editPurchaseForm(purchase, ""), note: "补备注", total: "" };
    await updatePurchase(saved.eventId, purchaseFormInput(form));
    expect(await getEventDetail(saved.eventId)).toMatchObject({
      occurredAt: at, items: [{ unitPriceMinor: 150, amountScale: 2, note: "补备注" }],
    });
    await expect(updatePurchase(saved.eventId, { ...purchaseFormInput(form), currency: "CNY" }))
      .rejects.toThrow("此记录含已保存单价，请保留原货币");
  });

  it("拒绝负文件大小和没有远端引用的已传输状态，不产生关联或 outbox", async () => {
    const { eventId } = await createPurchase({ name: "大米", occurredAt: 1 });
    const input = {
      ownerType: "event" as const, ownerId: eventId, documentRef: "receipt",
      documentSource: "capture_asset" as const, documentName: "小票",
    };
    await expect(createDocumentLink({ ...input, byteSize: -1 })).rejects.toThrow("非负整数");
    await expect(createDocumentLink({ ...input, transferState: "transferred" }))
      .rejects.toThrow("实际传输成功");
    const db = getDatabase();
    expect(await db.getFirstAsync("SELECT COUNT(*) AS n FROM life_document_links"))
      .toEqual({ n: 0 });
    expect(await db.getFirstAsync("SELECT COUNT(*) AS n FROM outbox WHERE entity = 'life_document_link'"))
      .toEqual({ n: 0 });
  });

  it("独立票据也拒绝非法文件大小和时间，失败不创建生活事件", async () => {
    await expect(createReceiptEvent({ name: "小票", assetId: "receipt", mime: "image/jpeg", byteSize: -1 }))
      .rejects.toThrow("非负整数");
    await expect(createReceiptEvent({ name: "小票", assetId: "receipt", mime: "image/jpeg", byteSize: 1, occurredAt: NaN }))
      .rejects.toThrow("有效");
    expect(await getDatabase().getFirstAsync("SELECT COUNT(*) AS n FROM life_events")).toEqual({ n: 0 });
  });

  it("状态接口不能绕过原图上传结果直接标记 transferred", async () => {
    const { linkId } = await createReceiptEvent({ name: "小票", assetId: "receipt", mime: "image/jpeg", byteSize: 100 });
    await expect(setDocumentLinkTransferState(linkId, "transferred")).rejects.toThrow("远端引用");
    expect((await getDocumentLink(linkId))?.transferState).toBe("local");
  });

  it("改关联到已有票据时保留目标已导入电脑的引用，原始素材不删除", async () => {
    const source = await createReceiptEvent({ name: "小票", assetId: "receipt", mime: "image/jpeg", byteSize: 100 });
    const target = await createPurchase({ name: "大米", occurredAt: 1 });
    const targetLink = await createDocumentLink({
      ownerType: "event", ownerId: target.eventId, documentRef: "receipt",
      documentSource: "capture_asset", documentName: "小票",
    });
    await markDocumentUploaded(targetLink, { shelfItemId: "shelf-complete" });
    expect(await relinkDocument(source.linkId, "event", target.eventId)).toBe(targetLink);
    expect(await getDocumentLink(source.linkId)).toBeNull();
    expect(await getDocumentLink(targetLink)).toMatchObject({
      remoteRef: "shelf-complete", remoteSource: "shelf_item", transferState: "transferred",
      localUri: "/tmp/receipt.jpg",
    });
    expect(await getDatabase().getFirstAsync("SELECT COUNT(*) AS n FROM capture_assets"))
      .toEqual({ n: 1 });
  });

  it("只清除仍匹配的过期文件引用，不清除后来完成的暂存架导入结果", async () => {
    const { linkId } = await createReceiptEvent({ name: "小票", assetId: "receipt", mime: "image/jpeg", byteSize: 100 });
    await markDocumentFileUploaded(linkId, { remoteFileId: "old-file" });
    await forgetDocumentFileUpload(linkId, "old-file", "local");
    expect(await getDocumentLink(linkId)).toMatchObject({ remoteRef: null, remoteSource: null, transferState: "local" });
    await markDocumentUploaded(linkId, { shelfItemId: "new-shelf" });
    await forgetDocumentFileUpload(linkId, "old-file", "local");
    expect(await getDocumentLink(linkId)).toMatchObject({ remoteRef: "new-shelf", remoteSource: "shelf_item", transferState: "transferred" });
  });
});
