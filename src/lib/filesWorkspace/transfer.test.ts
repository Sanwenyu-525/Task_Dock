//! 跨目录传输契约：冲突预检、成功项清理、刷新目录、F5/F6 目标选择。

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/bridge", () => ({
  fsStat: vi.fn(),
}));

import { fsStat } from "../../lib/bridge";
import {
  detectTransferConflicts,
  filterTransferablePaths,
  movedSourcesToClear,
  remainingSourcesAfterTransfer,
  pickAutomaticTarget,
  transferRefreshDirs,
} from "./transfer";

const stat = vi.mocked(fsStat);

beforeEach(() => {
  stat.mockReset();
});

describe("detectTransferConflicts", () => {
  it("只返回目标已存在的项，并带目标类型", async () => {
    stat.mockResolvedValue([
      { path: "D:\\b\\a.txt", exists: true, kind: "file" } as never,
      { path: "D:\\b\\b.txt", exists: false, kind: "missing" } as never,
    ]);
    const conflicts = await detectTransferConflicts(["D:\\a\\a.txt", "D:\\a\\b.txt"], "D:\\b");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].source).toBe("D:\\a\\a.txt");
    expect(conflicts[0].target).toBe("D:\\b\\a.txt");
    expect(conflicts[0].targetKind).toBe("file");
  });

  it("自身/同目录投递在预检前被拒绝，不发 IPC", async () => {
    const conflicts = await detectTransferConflicts(["D:\\a\\same.txt"], "D:\\a");
    expect(conflicts).toEqual([]);
    expect(stat).not.toHaveBeenCalled();
  });

  it("同批同名也预警，不能拿现有目标的身份授权其中一项覆盖", async () => {
    stat.mockResolvedValue([
      { path: "D:\\b\\ONE.txt", exists: true, kind: "file", transferIdentity: "1:2:3:4" } as never,
    ]);
    const conflicts = await detectTransferConflicts(["D:\\a\\One.txt", "D:\\c\\ONE.txt"], "D:\\b");
    expect(conflicts).toHaveLength(2);
    expect(conflicts.every(c => c.batchCollision && !c.targetIdentity)).toBe(true);
  });

  it("目标目录还没有该名称时也识别批内重名", async () => {
    stat.mockResolvedValue([]);
    const conflicts = await detectTransferConflicts(["D:\\a\\One.txt", "D:\\c\\ONE.txt"], "D:\\b");
    expect(conflicts.map(c => [c.targetKind, c.batchCollision])).toEqual([["missing", true], ["missing", true]]);
  });

  it("超过 100 项时按批查询", async () => {
    stat.mockResolvedValue([]);
    const paths = Array.from({ length: 205 }, (_, index) => `D:\\a\\f${index}.txt`);
    await detectTransferConflicts(paths, "D:\\b");
    expect(stat).toHaveBeenCalledTimes(3);
  });
});

describe("移动成功后的来源清理", () => {
  it("只清除 ok 项；失败/partial 保留选择", () => {
    const report = {
      operationId: "op",
      attempted: 3,
      ok: 1,
      failed: 1,
      skipped: 0,
      partial: 1,
      entries: [
        { source: "D:\\a\\ok.txt", target: "D:\\b\\ok.txt", status: "ok" as const, reason: null },
        { source: "D:\\a\\fail.txt", target: null, status: "failed" as const, reason: "权限" },
        { source: "D:\\a\\partial.txt", target: "D:\\b\\partial.txt", status: "partial" as const, reason: "源未删" },
      ],
    };
    expect(movedSourcesToClear(report)).toEqual(["D:\\a\\ok.txt"]);
  });

  it("取消后未处理项不在报告里：按成功集合保留全部未处理源", () => {
    const report = {
      operationId: "op",
      attempted: 1,
      ok: 1,
      failed: 0,
      skipped: 0,
      partial: 0,
      entries: [
        { source: "D:\\a\\ok.txt", target: "D:\\b\\ok.txt", status: "ok" as const, reason: null },
      ],
    };
    const original = ["D:\\a\\ok.txt", "D:\\a\\later.txt", "D:\\a\\never.txt"];
    expect(remainingSourcesAfterTransfer(report, original)).toEqual([
      "D:\\a\\later.txt",
      "D:\\a\\never.txt",
    ]);
  });

  it("报告缺失时保留全部来源（禁止把未确认当成功清理）", () => {
    expect(remainingSourcesAfterTransfer(null, ["D:\\a\\x.txt", "D:\\a\\y.txt"])).toEqual([
      "D:\\a\\x.txt",
      "D:\\a\\y.txt",
    ]);
  });

  it("Windows 路径比较忽略大小写", () => {
    const report = {
      operationId: "op",
      attempted: 1,
      ok: 1,
      failed: 0,
      skipped: 0,
      partial: 0,
      entries: [
        { source: "D:\\A\\OK.TXT", target: "D:\\b\\OK.TXT", status: "ok" as const, reason: null },
      ],
    };
    expect(remainingSourcesAfterTransfer(report, ["d:\\a\\ok.txt", "d:\\a\\keep.txt"])).toEqual([
      "d:\\a\\keep.txt",
    ]);
  });
});

describe("刷新目录集合", () => {
  it("目标目录 + 所有源父目录，去重且不丢大小写", () => {
    const dirs = transferRefreshDirs(["D:\\a\\x.txt", "D:\\a\\sub\\y.txt", "C:\\c\\z.txt"], "D:\\b");
    expect(dirs).toContain("D:\\b");
    expect(dirs).toContain("D:\\a");
    expect(dirs).toContain("D:\\a\\sub");
    expect(dirs).toContain("C:\\c");
    expect(new Set(dirs.map((dir) => dir.toLowerCase())).size).toBe(dirs.length);
  });
});

describe("F5/F6 目标选择", () => {
  const paneIds = ["p1", "p2", "p3"];
  it("只有一个其他窗格时直接选中", () => {
    expect(pickAutomaticTarget({ sourcePaneId: "p1", paneIds: ["p1", "p2"], lastTargetPaneId: null })).toEqual({
      paneId: "p2",
      needsPicker: false,
    });
  });
  it("多窗格优先上次目标", () => {
    expect(pickAutomaticTarget({ sourcePaneId: "p1", paneIds, lastTargetPaneId: "p3" })).toEqual({
      paneId: "p3",
      needsPicker: false,
    });
  });
  it("多窗格无上次目标时要求选择器", () => {
    expect(pickAutomaticTarget({ sourcePaneId: "p1", paneIds, lastTargetPaneId: null })).toEqual({
      paneId: null,
      needsPicker: true,
    });
  });
  it("只剩当前窗格时返回 null", () => {
    expect(pickAutomaticTarget({ sourcePaneId: "p1", paneIds: ["p1"], lastTargetPaneId: null })).toEqual({
      paneId: null,
      needsPicker: false,
    });
  });
});

describe("系统来源路径安全过滤（FW-FILE-005）", () => {
  it("自引用/源在目标子树内拒绝，普通外部路径放行（CF_HDROP 粘贴复用同一边界）", () => {
    expect(filterTransferablePaths(["D:\\dst"], "D:\\dst")).toEqual([]);
    expect(filterTransferablePaths(["D:\\dst\\sub"], "D:\\dst\\sub\\inner")).toEqual([]);
    expect(filterTransferablePaths(["C:\\outside\\f.txt"], "D:\\dst")).toEqual([
      "C:\\outside\\f.txt",
    ]);
  });

  it("源目录的直接子级放进同级目标不受父级规则影响", () => {
    // 源的父目录 == 目标 → 视为「已在目标内」拒绝（原语义保持）。
    expect(filterTransferablePaths(["D:\\dst\\a.txt"], "D:\\dst")).toEqual([]);
  });
});
