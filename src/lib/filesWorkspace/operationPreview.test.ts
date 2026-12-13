import { beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMocks = vi.hoisted(() => ({
  fsPreviewOperation: vi.fn(),
  fsStat: vi.fn(),
}));

vi.mock("../bridge", () => bridgeMocks);

import type { OperationPreview } from "../bridge";
import {
  PREVIEW_COPY_THRESHOLD,
  PREVIEW_MOVE_THRESHOLD,
  needsRecursivePreview,
  previewFileOperation,
  previewRequiresConfirmation,
  shouldPreviewTransfer,
} from "./operationPreview";

function preview(overrides: Partial<OperationPreview> = {}): OperationPreview {
  return {
    effect: "copy",
    items: 1,
    files: 1,
    dirs: 0,
    bytes: 10,
    conflicts: [],
    inaccessible: [],
    duplicates: [],
    warnings: [],
    complete: true,
    ...overrides,
  };
}

function stat(kind: "file" | "dir") {
  return {
    exists: true,
    kind,
    size: kind === "dir" ? null : 10,
    modifiedMs: 1,
    createdMs: 1,
    readonly: false,
    hidden: false,
    attributes: [],
    childCount: null,
    childTruncated: false,
  };
}

beforeEach(() => {
  bridgeMocks.fsPreviewOperation.mockReset();
  bridgeMocks.fsStat.mockReset().mockResolvedValue([stat("file")]);
});

describe("shouldPreviewTransfer", () => {
  it("复制达到阈值才预演", () => {
    expect(shouldPreviewTransfer(PREVIEW_COPY_THRESHOLD - 1, "copy")).toBe(false);
    expect(shouldPreviewTransfer(PREVIEW_COPY_THRESHOLD, "copy")).toBe(true);
  });

  it("移动阈值更低", () => {
    expect(PREVIEW_MOVE_THRESHOLD).toBeLessThan(PREVIEW_COPY_THRESHOLD);
    expect(shouldPreviewTransfer(PREVIEW_MOVE_THRESHOLD - 1, "move")).toBe(false);
    expect(shouldPreviewTransfer(PREVIEW_MOVE_THRESHOLD, "move")).toBe(true);
  });
});

describe("needsRecursivePreview", () => {
  it("小文件不预演", async () => {
    await expect(needsRecursivePreview(["D:\\a\\one.txt"], "copy")).resolves.toBe(false);
  });

  it("单个顶层目录也必须预演（不能按 paths.length=1 绕过）", async () => {
    bridgeMocks.fsStat.mockResolvedValueOnce([stat("dir")]);
    await expect(needsRecursivePreview(["D:\\a\\big-dir"], "copy")).resolves.toBe(true);
  });

  it("多个普通文件且未达阈值时不预演", async () => {
    bridgeMocks.fsStat.mockResolvedValue([stat("file"), stat("file"), stat("file")]);
    await expect(
      needsRecursivePreview(["D:\\a\\1.txt", "D:\\a\\2.txt", "D:\\a\\3.txt"], "move"),
    ).resolves.toBe(false);
  });

  it("探测不到单个源时，不能假定它是小文件", async () => {
    bridgeMocks.fsStat.mockResolvedValueOnce([{ exists: false, kind: "missing" }]);
    await expect(needsRecursivePreview(["D:\\a\\unavailable"], "copy")).resolves.toBe(true);
  });

  it("探测少返回一项时，不能跳过预演", async () => {
    bridgeMocks.fsStat.mockResolvedValueOnce([stat("file")]);
    await expect(needsRecursivePreview(["D:\\a\\one.txt", "D:\\a\\unavailable"], "move")).resolves.toBe(true);
  });

  it("多个目录任一是目录即预演", async () => {
    bridgeMocks.fsStat.mockResolvedValueOnce([stat("file"), stat("dir")]);
    await expect(
      needsRecursivePreview(["D:\\a\\one.txt", "D:\\a\\dir"], "copy"),
    ).resolves.toBe(true);
  });
});

describe("previewRequiresConfirmation", () => {
  it("递归条目达到阈值必须确认", () => {
    expect(previewRequiresConfirmation(preview({ items: PREVIEW_COPY_THRESHOLD }), "copy")).toBe(true);
    expect(previewRequiresConfirmation(preview({ items: PREVIEW_COPY_THRESHOLD - 1 }), "copy")).toBe(
      false,
    );
  });

  it("移动使用更低阈值", () => {
    expect(previewRequiresConfirmation(preview({ items: PREVIEW_MOVE_THRESHOLD }), "move")).toBe(
      true,
    );
  });

  it("递归深度/条目预算耗尽导致不完整时必须确认", () => {
    expect(previewRequiresConfirmation(preview({ items: 1, complete: false }), "copy")).toBe(true);
  });

  it("目录权限拒绝/不可访问时必须确认", () => {
    expect(
      previewRequiresConfirmation(
        preview({ items: 1, inaccessible: ["D:\\locked"] }),
        "copy",
      ),
    ).toBe(true);
  });
});

describe("previewFileOperation", () => {
  it("原样传递参数给 IPC", async () => {
    bridgeMocks.fsPreviewOperation.mockResolvedValueOnce(preview());
    await previewFileOperation({ paths: ["C:\\a"], targetDir: "D:\\b", effect: "copy" });
    expect(bridgeMocks.fsPreviewOperation).toHaveBeenCalledWith(["C:\\a"], "D:\\b", "copy");
  });
});
