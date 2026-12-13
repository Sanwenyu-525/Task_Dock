import { describe, expect, it } from "vitest";
import type { LifeDocumentLink } from "../../../domain/life";
import { receiptAction, receiptCountText } from "../receiptState";

const link: LifeDocumentLink = {
  id: "link", ownerType: "event", ownerId: "event", documentRef: "asset",
  documentSource: "capture_asset", documentName: "小票", mime: "image/jpeg",
  byteSize: 100, remoteRef: null, remoteSource: null, transferState: "local",
  createdAt: 1, updatedAt: 1, localUri: "/tmp/receipt.jpg",
};

describe("票据状态与可执行操作", () => {
  it("电脑文件引用不显示手机无法执行的继续导入", () => {
    const remote = { ...link, documentSource: "shelf_item" as const,
      remoteRef: "file", remoteSource: "file" as const, transferState: "metadata_only" as const };
    expect(receiptCountText(remote)).toBe("文件已传到电脑，尚未导入");
    expect(receiptAction(remote)).toBeNull();
  });

  it("上传后本机文件缺失仍可复用远端文件继续导入", () => {
    const uploaded = { ...link, localUri: null, remoteRef: "file", remoteSource: "file" as const,
      transferState: "missing" as const };
    expect(receiptAction(uploaded)).toBe("resume");
    expect(receiptCountText(uploaded)).toBe("文件已传到电脑，尚未导入");
  });

  it("只有远端 ID 而没有来源不能假装文件已到电脑", () => {
    const partial = { ...link, remoteRef: "unknown", transferState: "metadata_only" as const };
    expect(receiptCountText(partial)).toBe("仅元数据，原图未到电脑");
    expect(receiptAction(partial)).toBeNull();
  });
});
