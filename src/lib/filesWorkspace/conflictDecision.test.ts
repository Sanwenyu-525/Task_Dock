//! 冲突决策纯函数契约：可替换判定、整批套用、决策构造、是否存在可替换项。

import { describe, expect, it } from "vitest";
import type { ConflictStrategy, TransferConflict } from "./transfer";
import {
  anyReplaceAllowed,
  buildConflictDecisions,
  canReplaceConflict,
  choicesForAll,
  conflictsDecidable,
} from "./conflictDecision";

const file = (over: Partial<TransferConflict> = {}): TransferConflict => ({
  source: "D:\\a\\file.txt",
  target: "D:\\dest\\file.txt",
  targetKind: "file",
  targetIdentity: "identity-1",
  decisionVersion: 1,
  ...over,
});

describe("canReplaceConflict", () => {
  it("可复核的普通文件允许替换", () => {
    expect(canReplaceConflict(file())).toBe(true);
  });

  it("目录 / 链接不允许替换", () => {
    expect(canReplaceConflict(file({ targetKind: "dir" }))).toBe(false);
    expect(canReplaceConflict(file({ targetKind: "link" }))).toBe(false);
  });

  it("缺少目标身份时不允许替换（无法复核同名掉包）", () => {
    expect(canReplaceConflict(file({ targetIdentity: undefined }))).toBe(false);
  });

  it("批内重名不允许替换（身份属于整批，不能授权其中一项覆盖）", () => {
    expect(canReplaceConflict(file({ batchCollision: true }))).toBe(false);
  });
});

describe("conflictsDecidable", () => {
  it("全部带决策版本 1 才可确认", () => {
    expect(conflictsDecidable([file(), file({ source: "D:\\a\\b.txt" })])).toBe(true);
  });

  it("任一项缺失或版本为 0 时禁用确认", () => {
    expect(conflictsDecidable([file(), file({ decisionVersion: 0 })])).toBe(false);
    expect(conflictsDecidable([file({ decisionVersion: undefined })])).toBe(false);
  });

  it("空批视为可决策（UI 不会展示整批按钮）", () => {
    expect(conflictsDecidable([])).toBe(true);
  });
});

describe("choicesForAll", () => {
  it("rename / skip 原样套用", () => {
    const conflicts = [file(), file({ source: "D:\\a\\b.txt", target: "D:\\dest\\b.txt" })];
    expect([...choicesForAll(conflicts, "skip").values()]).toEqual(["skip", "skip"]);
    expect([...choicesForAll(conflicts, "rename").values()]).toEqual(["rename", "rename"]);
  });

  it("整批替换时不可替换的行回落为保留两者", () => {
    const conflicts = [
      file(),
      file({ source: "D:\\a\\dir", target: "D:\\dest\\dir", targetKind: "dir" }),
      file({ source: "D:\\a\\dup.txt", target: "D:\\dest\\dup.txt", batchCollision: true }),
    ];
    const choices = choicesForAll(conflicts, "overwrite");
    expect(choices.get(conflicts[0].source)).toBe("overwrite");
    expect(choices.get(conflicts[1].source)).toBe("rename");
    expect(choices.get(conflicts[2].source)).toBe("rename");
  });
});

describe("buildConflictDecisions", () => {
  it("缺省决策为保留两者，不带身份", () => {
    const decisions = buildConflictDecisions([file()], new Map());
    expect(decisions).toEqual([{ source: "D:\\a\\file.txt", strategy: "rename" }]);
  });

  it("替换决策携带目标身份；不可替换的选择回落 rename 且不带身份", () => {
    const conflicts = [
      file(),
      file({ source: "D:\\a\\dir", target: "D:\\dest\\dir", targetKind: "dir" }),
    ];
    const choices = new Map<string, ConflictStrategy>([
      [conflicts[0].source, "overwrite"],
      [conflicts[1].source, "overwrite"],
    ]);
    expect(buildConflictDecisions(conflicts, choices)).toEqual([
      { source: "D:\\a\\file.txt", strategy: "overwrite", targetIdentity: "identity-1" },
      { source: "D:\\a\\dir", strategy: "rename" },
    ]);
  });

  it("跳过决策不携带身份", () => {
    const decisions = buildConflictDecisions(
      [file()],
      new Map([["D:\\a\\file.txt", "skip"]]),
    );
    expect(decisions).toEqual([{ source: "D:\\a\\file.txt", strategy: "skip" }]);
  });
});

describe("anyReplaceAllowed", () => {
  it("存在可替换行时为 true", () => {
    expect(anyReplaceAllowed([file({ targetKind: "dir" }), file()])).toBe(true);
  });

  it("全部不可替换时为 false", () => {
    expect(
      anyReplaceAllowed([file({ targetKind: "dir" }), file({ batchCollision: true })]),
    ).toBe(false);
  });

  it("空批为 false", () => {
    expect(anyReplaceAllowed([])).toBe(false);
  });
});
