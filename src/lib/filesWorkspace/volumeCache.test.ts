//! 卷缓存安全默认：未知不回退盘符，多源必须全部同卷才允许 move。

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../bridge", () => ({
  fsVolumeKeys: vi.fn(),
}));

import { fsVolumeKeys } from "../bridge";
import { cachedVolumeKey, invalidateVolumeCache, primeVolumeKeys, volumeDecision } from "./volumeCache";

const keys = vi.mocked(fsVolumeKeys);

beforeEach(() => {
  invalidateVolumeCache();
  keys.mockReset();
});

describe("volumeDecision", () => {
  it("缓存未命中返回 null，调用方必须按复制处理", () => {
    expect(volumeDecision(["D:\\a\\f.txt"], "D:\\b")).toBeNull();
  });

  it("明确同卷才 move", async () => {
    keys.mockResolvedValue(["\\\\?\\volume{c}\\", "\\\\?\\volume{c}\\"]);
    await primeVolumeKeys(["D:\\a\\f.txt", "D:\\b"]);
    expect(volumeDecision(["D:\\a\\f.txt"], "D:\\b")).toBe("move");
  });

  it("同盘符但卷键不同 → copy", async () => {
    keys.mockResolvedValue(["\\\\?\\volume{c1}\\", "\\\\?\\volume{c2}\\"]);
    await primeVolumeKeys(["D:\\mount-a\\f.txt", "D:\\mount-b"]);
    expect(volumeDecision(["D:\\mount-a\\f.txt"], "D:\\mount-b")).toBe("copy");
  });

  it("多源中任一源卷未知 → null，不静默按已知源移动", async () => {
    keys.mockResolvedValue(["\\\\?\\volume{c}\\", null, "\\\\?\\volume{c}\\"]);
    await primeVolumeKeys(["D:\\a\\one.txt", "D:\\a\\unknown.txt", "D:\\b"]);
    expect(volumeDecision(["D:\\a\\one.txt", "D:\\a\\unknown.txt"], "D:\\b")).toBeNull();
  });

  it("多源跨卷 → copy", async () => {
    keys.mockResolvedValue(["\\\\?\\volume{c1}\\", "\\\\?\\volume{c2}\\", "\\\\?\\volume{c1}\\"]);
    await primeVolumeKeys(["D:\\a\\one.txt", "D:\\b\\two.txt", "D:\\b"]);
    expect(volumeDecision(["D:\\a\\one.txt", "D:\\b\\two.txt"], "D:\\b")).toBe("copy");
  });

  it("缓存失效后重新变为未知", async () => {
    keys.mockResolvedValue(["k1", "k1"]);
    await primeVolumeKeys(["D:\\a\\f.txt", "D:\\b"]);
    expect(volumeDecision(["D:\\a\\f.txt"], "D:\\b")).toBe("move");
    invalidateVolumeCache(["D:\\a\\f.txt"]);
    expect(volumeDecision(["D:\\a\\f.txt"], "D:\\b")).toBeNull();
  });

  it("500 个选中项加窗格目录时，预热不超过 IPC 的单批上限", async () => {
    const target = "D:\\b";
    const sources = Array.from({ length: 500 }, (_, i) => `D:\\a\\${i}.txt`);
    keys.mockImplementation(async (paths) => {
      if (paths.length > 500) throw new Error("batch limit");
      return paths.map(() => "same-volume");
    });

    await primeVolumeKeys([target, ...sources]);

    expect(keys.mock.calls.map(([paths]) => paths.length)).toEqual([500, 1]);
    expect(volumeDecision(sources, target)).toBe("move");
  });

  it("第一批查询失败不影响后续批次，失败路径可重试", async () => {
    const sources = Array.from({ length: 500 }, (_, i) => `D:\\a\\${i}.txt`);
    const target = "D:\\b";
    keys.mockRejectedValueOnce(new Error("volume query failed"));
    keys.mockResolvedValueOnce(["target-volume"]);

    await primeVolumeKeys([...sources, target]);

    expect(cachedVolumeKey(sources[0])).toBeNull();
    expect(cachedVolumeKey(target)).toBe("target-volume");
    keys.mockResolvedValueOnce(["target-volume"]);
    await primeVolumeKeys([sources[0], target]);
    expect(keys).toHaveBeenLastCalledWith([sources[0].toLowerCase()]);
    expect(volumeDecision([sources[0]], target)).toBe("move");
  });

  it.each(["path", "all"])("失效（%s）后忽略旧查询且不清除新查询的占位", async (mode) => {
    const source = "D:\\a\\f.txt";
    const target = "D:\\b";
    let resolveOld!: (keys: string[]) => void;
    let resolveNew!: (keys: string[]) => void;
    keys.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    const old = primeVolumeKeys([source, target]);
    await vi.waitFor(() => expect(keys).toHaveBeenCalledTimes(1));

    invalidateVolumeCache(mode === "all" ? undefined : [source, target]);
    keys.mockImplementationOnce(() => new Promise((resolve) => { resolveNew = resolve; }));
    const current = primeVolumeKeys([source, target]);
    await vi.waitFor(() => expect(keys).toHaveBeenCalledTimes(2));

    resolveOld(["old", "old"]);
    await old;
    expect(volumeDecision([source], target)).toBeNull();
    await primeVolumeKeys([source, target]);
    expect(keys).toHaveBeenCalledTimes(2);

    resolveNew(["source-volume", "target-volume"]);
    await current;
    expect(volumeDecision([source], target)).toBe("copy");
  });

  it("UNC 明确同卷才 move，共享路径无法解析时保持 null", async () => {
    keys.mockResolvedValue(["\\\\srv\\share", "\\\\srv\\share"]);
    await primeVolumeKeys(["\\\\srv\\share\\a\\f.txt", "\\\\srv\\share\\b"]);
    expect(volumeDecision(["\\\\srv\\share\\a\\f.txt"], "\\\\srv\\share\\b")).toBe("move");

    invalidateVolumeCache();
    keys.mockResolvedValue([null, "\\\\srv\\share"]);
    await primeVolumeKeys(["\\\\srv\\share\\a\\f.txt", "\\\\srv\\share\\b"]);
    expect(volumeDecision(["\\\\srv\\share\\a\\f.txt"], "\\\\srv\\share\\b")).toBeNull();
  });

  it("符号链接/junction 解析到不同卷键时按 copy（模拟真机未验证）", async () => {
    keys.mockResolvedValue(["\\\\?\\volume{target-d}\\", "\\\\?\\volume{target-c}\\"]);
    await primeVolumeKeys(["D:\\link-to-c\\f.txt", "C:\\real\\b"]);
    expect(volumeDecision(["D:\\link-to-c\\f.txt"], "C:\\real\\b")).toBe("copy");
  });

  it("查询失败不缓存 null，允许下一次重试", async () => {
    keys.mockRejectedValueOnce(new Error("volume query failed"));
    await primeVolumeKeys(["D:\\a\\f.txt", "D:\\b"]);
    expect(volumeDecision(["D:\\a\\f.txt"], "D:\\b")).toBeNull();

    keys.mockResolvedValue(["k1", "k1"]);
    await primeVolumeKeys(["D:\\a\\f.txt", "D:\\b"]);
    expect(volumeDecision(["D:\\a\\f.txt"], "D:\\b")).toBe("move");
  });
});
