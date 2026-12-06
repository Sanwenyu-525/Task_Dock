/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";

import { parseOptionalNumber, parseSortOrder } from "./numericInput";

describe("parseOptionalNumber", () => {
  it("接受合法整数与小数", () => {
    expect(parseOptionalNumber("10", "目标值")).toEqual({ ok: true, value: 10 });
    expect(parseOptionalNumber(" 0.5 ", "目标值")).toEqual({ ok: true, value: 0.5 });
    expect(parseOptionalNumber("0", "目标值")).toEqual({ ok: true, value: 0 });
  });

  it("空输入 = 显式清空（null），不是「没改」也不是 0", () => {
    expect(parseOptionalNumber("", "目标值")).toEqual({ ok: true, value: null });
    expect(parseOptionalNumber("   ", "目标值")).toEqual({ ok: true, value: null });
  });

  it("负数被拒绝", () => {
    const result = parseOptionalNumber("-1", "目标值");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("不能小于 0");
  });

  it("非数字 / NaN / Infinity 被拒绝，绝不转成 null", () => {
    for (const raw of ["abc", "NaN", "Infinity", "-Infinity", "1e309", "0x10"]) {
      const result = parseOptionalNumber(raw, "目标值");
      expect(result.ok, raw).toBe(false);
    }
  });

  it("排序必须是整数", () => {
    expect(parseSortOrder("3")).toEqual({ ok: true, value: 3 });
    expect(parseSortOrder("")).toEqual({ ok: true, value: null });
    expect(parseSortOrder("3.5").ok).toBe(false);
    expect(parseSortOrder("-2").ok).toBe(false);
  });
});
