//! 共享粘贴内核（clipboardPaste）单测：系统剪贴板文件归一/读取与来源判定。

import { beforeEach, describe, expect, it, vi } from "vitest";

const readClipboardForPaste = vi.hoisted(() => vi.fn());
vi.mock("../bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../bridge")>();
  return { ...actual, clipboardReadFilesForPaste: (...a: unknown[]) => readClipboardForPaste(...a) };
});

import {
  normalizeClipboardFiles,
  readSystemClipboardFiles,
  resolveClipboardPasteSource,
} from "./clipboardPaste";
import { clearFwClipboard, getFwClipboard, setFwClipboard } from "./interactions";

beforeEach(() => {
  readClipboardForPaste.mockReset();
  clearFwClipboard();
});

describe("normalizeClipboardFiles", () => {
  it("非数组/非字符串/空项安全丢弃；按 Windows 口径保序去重", () => {
    expect(normalizeClipboardFiles(null)).toEqual([]);
    expect(normalizeClipboardFiles("C:\\a")).toEqual([]);
    expect(
      normalizeClipboardFiles([" C:\\a ", "", 42, "c:\\A", "C:\\b", "C:\\b", "  "]),
    ).toEqual(["C:\\a", "C:\\b"]);
  });
});

describe("readSystemClipboardFiles", () => {
  it("无文件载荷（纯文本/图片/空）→ null", async () => {
    readClipboardForPaste.mockResolvedValue(null);
    await expect(readSystemClipboardFiles()).resolves.toBeNull();
    readClipboardForPaste.mockResolvedValue({ sequence: 2, files: [] });
    await expect(readSystemClipboardFiles()).resolves.toBeNull();
    readClipboardForPaste.mockResolvedValue({ sequence: 2, files: ["  ", ""] });
    await expect(readSystemClipboardFiles()).resolves.toBeNull();
  });

  it("返回归一后的文件列表并保留序列号", async () => {
    readClipboardForPaste.mockResolvedValue({
      sequence: 7,
      files: ["C:\\a\\x.txt", " C:\\b\\dir ", "c:\\A\\X.TXT"],
    });
    await expect(readSystemClipboardFiles()).resolves.toEqual({
      sequence: 7,
      files: ["C:\\a\\x.txt", "C:\\b\\dir"],
    });
  });

  it("IPC 异常向上抛出（由调用方决定是否内联提示）", async () => {
    readClipboardForPaste.mockRejectedValue(new Error("clipboard busy"));
    await expect(readSystemClipboardFiles()).rejects.toThrow("clipboard busy");
  });
});

describe("resolveClipboardPasteSource（完整页口径）", () => {
  it("无内部剪贴板且系统为文件 → system；两者皆无 → null 且仍探测过系统剪贴板", async () => {
    readClipboardForPaste.mockResolvedValue({ sequence: 5, files: ["D:\\sys\\a.txt"] });
    await expect(resolveClipboardPasteSource()).resolves.toEqual({
      kind: "system",
      sequence: 5,
      files: ["D:\\sys\\a.txt"],
    });

    readClipboardForPaste.mockResolvedValue(null);
    await expect(resolveClipboardPasteSource()).resolves.toBeNull();
    expect(readClipboardForPaste).toHaveBeenCalledTimes(2);
  });

  it("内部剪贴板存在且系统序列号未变（或未知）→ 内部优先", async () => {
    setFwClipboard({ mode: "copy", paths: ["D:\\src\\a.txt"], sourcePaneId: "pane-1" });
    readClipboardForPaste.mockResolvedValue({ sequence: 1, files: ["D:\\sys\\x.txt"] });
    const src = await resolveClipboardPasteSource();
    expect(src?.kind).toBe("internal");
    if (src?.kind === "internal") {
      expect(src.mode).toBe("copy");
      expect(src.paths).toBe(getFwClipboard()?.paths);
    }
  });

  it("内部剪贴板带序列号且系统序列号已变且为文件 → 系统优先；内部载荷不动", async () => {
    setFwClipboard({ mode: "cut", paths: ["D:\\src\\a.txt"], sourcePaneId: "pane-1" });
    const clipPaths = getFwClipboard()!.paths;
    // 模拟 Ctrl+X 时记录到的系统序列号。
    (getFwClipboard() as { sysSeqAtSet?: number }).sysSeqAtSet = 3;
    readClipboardForPaste.mockResolvedValue({ sequence: 9, files: ["D:\\sys\\new.txt"] });
    const src = await resolveClipboardPasteSource();
    expect(src).toEqual({ kind: "system", sequence: 9, files: ["D:\\sys\\new.txt"] });
    expect(getFwClipboard()?.mode).toBe("cut");
    expect(getFwClipboard()?.paths).toBe(clipPaths);
  });

  it("内部剪切保留 paths 同一引用（供 after 清理时做身份比对）", async () => {
    setFwClipboard({ mode: "cut", paths: ["D:\\src\\a.txt"], sourcePaneId: "pane-2" });
    const clip = getFwClipboard()!;
    readClipboardForPaste.mockRejectedValue(new Error("boom"));
    const src = await resolveClipboardPasteSource();
    expect(src?.kind).toBe("internal");
    if (src?.kind === "internal") {
      expect(src.mode).toBe("cut");
      expect(src.paths).toBe(clip.paths);
      expect(src.sourcePaneId).toBe("pane-2");
    }
  });

  it("系统剪贴板读取异常按「读不到」处理：有内部载荷仍粘贴内部；无内部载荷返回 null", async () => {
    readClipboardForPaste.mockRejectedValue(new Error("boom"));
    await expect(resolveClipboardPasteSource()).resolves.toBeNull();
    setFwClipboard({ mode: "copy", paths: ["D:\\src\\a.txt"] });
    const src = await resolveClipboardPasteSource();
    expect(src?.kind).toBe("internal");
  });
});