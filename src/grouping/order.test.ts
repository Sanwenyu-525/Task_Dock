//! 公共分区排序纯函数测试：上移/下移、拖到目标、固定首位、完整集合校验。
//! 不接触 React / Tauri。

import { describe, expect, it } from "vitest";

import {
  ANY_GROUP_ORDER,
  applyGroupOrder,
  fixedFirst,
  moveGroupByOffset,
  reorderGroupBefore,
  validateGroupOrder,
} from "./order";

const groups = [{ id: "default" }, { id: "a" }, { id: "b" }, { id: "c" }];

describe("moveGroupByOffset", () => {
  it("上移/下移在自由策略下生效", () => {
    const down = moveGroupByOffset(groups, "b", 1, ANY_GROUP_ORDER);
    expect(down.next?.map((group) => group.id)).toEqual(["default", "a", "c", "b"]);
    const up = moveGroupByOffset(groups, "c", -1, ANY_GROUP_ORDER);
    expect(up.next?.map((group) => group.id)).toEqual(["default", "a", "c", "b"]);
  });

  it("越界返回 out-of-range 且不产生新数组", () => {
    expect(moveGroupByOffset(groups, "default", -1, ANY_GROUP_ORDER).error?.code).toBe(
      "out-of-range",
    );
    expect(moveGroupByOffset(groups, "c", 1, ANY_GROUP_ORDER).error?.code).toBe(
      "out-of-range",
    );
  });

  it("固定首位策略禁止把固定分区移出第一位", () => {
    const policy = fixedFirst("default");
    expect(moveGroupByOffset(groups, "default", 1, policy).error?.code).toBe("fixed-first");
    // 其他分区可以移动到固定分区之后，但不能插到它前面。
    const next = moveGroupByOffset(groups, "c", -1, policy).next;
    expect(next?.map((group) => group.id)).toEqual(["default", "a", "c", "b"]);
  });
});

describe("reorderGroupBefore", () => {
  it("把 source 拖到 target 当前位置", () => {
    const result = reorderGroupBefore(groups, "a", "c", ANY_GROUP_ORDER);
    expect(result.next?.map((group) => group.id)).toEqual(["default", "b", "a", "c"]);
  });

  it("source === target 原样返回", () => {
    expect(
      reorderGroupBefore(groups, "a", "a", ANY_GROUP_ORDER).next?.map((group) => group.id),
    ).toEqual(["default", "a", "b", "c"]);
  });

  it("未知 ID 返回 not-found", () => {
    expect(reorderGroupBefore(groups, "missing", "a", ANY_GROUP_ORDER).error?.code).toBe(
      "not-found",
    );
  });

  it("固定首位策略不会把其他分区插到固定分区前面", () => {
    const policy = fixedFirst("default");
    const result = reorderGroupBefore(groups, "c", "default", policy);
    expect(result.next?.map((group) => group.id)).toEqual(["default", "c", "a", "b"]);
    expect(result.error).toBeNull();
  });
});

describe("validateGroupOrder", () => {
  it("完整无重复集合通过", () => {
    expect(
      validateGroupOrder(["default", "a", "b"], ["a", "default", "b"], ANY_GROUP_ORDER),
    ).toBeNull();
  });

  it("空列表拒绝", () => {
    expect(validateGroupOrder(["a"], [], ANY_GROUP_ORDER)?.code).toBe("empty");
  });

  it("重复 ID 拒绝", () => {
    expect(validateGroupOrder(["a", "b"], ["a", "a"], ANY_GROUP_ORDER)?.code).toBe(
      "duplicate-id",
    );
  });

  it("遗漏现有分区拒绝", () => {
    expect(validateGroupOrder(["a", "b"], ["a"], ANY_GROUP_ORDER)?.code).toBe("missing-id");
  });

  it("包含未知分区拒绝", () => {
    expect(validateGroupOrder(["a", "b"], ["a", "unknown"], ANY_GROUP_ORDER)?.code).toBe(
      "unknown-id",
    );
  });

  it("固定首位被违反拒绝", () => {
    const policy = fixedFirst("default");
    expect(
      validateGroupOrder(["default", "a"], ["a", "default"], policy)?.code,
    ).toBe("fixed-first");
  });

  it("固定首位满足时通过", () => {
    const policy = fixedFirst("default");
    expect(validateGroupOrder(["default", "a"], ["default", "a"], policy)).toBeNull();
  });
});

describe("applyGroupOrder", () => {
  it("按 id 顺序重排；不完整时原样返回", () => {
    expect(applyGroupOrder(groups, ["c", "a", "default", "b"]).map((group) => group.id)).toEqual([
      "c",
      "a",
      "default",
      "b",
    ]);
    expect(applyGroupOrder(groups, ["a", "b"]).map((group) => group.id)).toEqual([
      "default",
      "a",
      "b",
      "c",
    ]);
  });
});
