// 文档扫描的透视校正落盘：四角坐标必须原样交给原生，结果必须替换 staging 源文件
// （失败时不能把原页搞丢），记录里的宽高/摘要要与新文件一致。
//
// 用真实 SQLite + 内存文件系统；只替换相册/透视校正/缩略图这几个原生边界。
import { beforeEach, describe, expect, it, vi } from "vitest";

const WARP_DIR = "file:///data/user/0/dev.taskdock.mobile/cache/taskdock-scan";
const WARP_URI = `${WARP_DIR}/warped.jpg`;

const media = vi.hoisted(() => ({
  warpError: null as null | Error,
}));

vi.mock("../album", () => ({
  createPdfFromImages: vi.fn(),
  createThumbnail: async () => null,
  resolveDisplayName: async () => null,
  saveToSystemGallery: async () => ({ uri: "content://media/external/images/1", displayName: "a.jpg", size: 8 }),
  transformImage: vi.fn(),
  warpQuad: vi.fn(async () => {
    if (media.warpError) throw media.warpError;
    return { uri: `${WARP_DIR}/warped.jpg`, width: 900, height: 1200, mime: "image/jpeg", size: 64 };
  }),
}));

import * as repo from "../../../db/captureAssets";
import { closeDatabase, openDatabase } from "../../../db/database";
import { __activeFiles, __resetFs, __seedFile } from "../../../test/mocks/expo-file-system";

import { warpQuad } from "../album";
import { transformStagedAsset } from "../service";

import type { Quad } from "../../../domain/scan/corners";

const STAGING_DIR = "file:///data/user/0/dev.taskdock.mobile/files/taskdock-captures/staging";

/** 梯形四角：归一化坐标，上窄下宽，模拟斜着拍的 A4 纸。 */
const QUAD: Quad = {
  tl: { x: 0.18, y: 0.06 },
  tr: { x: 0.86, y: 0.1 },
  br: { x: 0.94, y: 0.92 },
  bl: { x: 0.1, y: 0.88 },
};

async function scanPage() {
  const bytes = new Uint8Array(48).fill(7);
  const file = __seedFile(STAGING_DIR, "扫描页-01.jpg", bytes);
  return repo.createStagedAsset({
    kind: "scan",
    source: "scan",
    name: "扫描页-01.jpg",
    localPath: file.uri,
    mime: "image/jpeg",
    byteSize: bytes.length,
    width: 1080,
    height: 1440,
  });
}

beforeEach(async () => {
  vi.restoreAllMocks();
  await closeDatabase();
  await openDatabase();
  __resetFs();
  __seedFile(WARP_DIR, "warped.jpg", new Uint8Array(64).fill(3));
  media.warpError = null;
});

describe("文档扫描：四角透视校正", () => {
  it("四角原样传给原生，结果替换 staging 源文件并刷新宽高", async () => {
    const asset = await scanPage();
    const updated = await transformStagedAsset(asset, { warp: QUAD });

    expect(vi.mocked(warpQuad)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(warpQuad).mock.calls[0][0]).toBe(asset.localPath);
    expect(vi.mocked(warpQuad).mock.calls[0][1]).toEqual(QUAD);

    expect(updated.id).toBe(asset.id);
    expect(updated.localPath).not.toBe(asset.localPath);
    expect(updated.localPath ?? "").toContain("/staging/");
    expect(updated.byteSize).toBe(64);
    expect(updated.width).toBe(900);
    expect(updated.height).toBe(1200);
    // 内容变了，旧摘要必须清掉，不能留下与文件不符的 SHA-256。
    expect(updated.sha256).toBeNull();
    expect(updated.state).toBe("staged");
  });

  it("旧 staging 文件与原生缓存文件都不残留", async () => {
    const asset = await scanPage();
    const updated = await transformStagedAsset(asset, { warp: QUAD });

    const files = __activeFiles();
    expect(files).not.toContain(asset.localPath);
    expect(files).not.toContain(WARP_URI);
    expect(files).toContain(updated.localPath);
    expect(files.filter((uri) => uri.includes("/staging/"))).toHaveLength(1);
  });

  it("原生失败时不改动原页，记录仍指向原文件", async () => {
    const asset = await scanPage();
    media.warpError = new Error("四角位置无效");

    await expect(transformStagedAsset(asset, { warp: QUAD })).rejects.toThrow("四角位置无效");

    const after = await repo.getAsset(asset.id);
    expect(after?.localPath).toBe(asset.localPath);
    expect(after?.width).toBe(1080);
    expect(__activeFiles()).toContain(asset.localPath);
  });

  it("名字带非 jpg 扩展名时校正后归一为 .jpg", async () => {
    const bytes = new Uint8Array(16).fill(5);
    const file = __seedFile(STAGING_DIR, "扫描页.png", bytes);
    const asset = await repo.createStagedAsset({
      kind: "scan",
      source: "scan",
      name: "扫描页.png",
      localPath: file.uri,
      mime: "image/png",
      byteSize: bytes.length,
    });

    const updated = await transformStagedAsset(asset, { warp: QUAD });
    expect(updated.name).toBe("扫描页.jpg");
  });
});