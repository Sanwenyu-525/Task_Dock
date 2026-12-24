/**
 * @vitest-environment jsdom
 *
 * 新建 / 重命名名称校验内核回归：空名、非法字符、Windows 保留名、尾点尾空格、
 * 同目录重名（不区分大小写）、重命名自身不参与重名判定。
 */

import { describe, expect, it } from "vitest";
import { checkEntryName, ENTRY_NAME_REJECTION_KEYS } from "./entryName";

describe("checkEntryName", () => {
  it("普通名称 trim 后通过并返回规范化名称", () => {
    expect(checkEntryName("  新目录  ")).toEqual({ ok: true, name: "新目录" });
    expect(checkEntryName("a.txt")).toEqual({ ok: true, name: "a.txt" });
  });

  it("空名/纯空白 → empty", () => {
    expect(checkEntryName("")).toEqual({ ok: false, reason: "empty" });
    expect(checkEntryName("   ")).toEqual({ ok: false, reason: "empty" });
  });

  it("非法字符 / 控制符 / 尾点尾空格 / 保留设备名 → invalid", () => {
    for (const raw of ["a/b", "a\\b", "a:b", "a*b", "a?b", 'a"b', "a<b", "a>b", "a|b", "a\u0001b"]) {
      expect(checkEntryName(raw)).toEqual({ ok: false, reason: "invalid" });
    }
    expect(checkEntryName("abc.")).toEqual({ ok: false, reason: "invalid" });
    expect(checkEntryName("  abc.  ")).toEqual({ ok: false, reason: "invalid" });
    for (const reserved of ["CON", "con", "prn.txt", "NUL", "COM1", "lpt9.log"]) {
      expect(checkEntryName(reserved)).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("同目录重名（不区分大小写）→ duplicate", () => {
    expect(checkEntryName("A.TXT", { existingNames: ["a.txt", "Docs"] })).toEqual({
      ok: false,
      reason: "duplicate",
    });
    expect(checkEntryName("docs", { existingNames: ["a.txt", "Docs"] })).toEqual({
      ok: false,
      reason: "duplicate",
    });
  });

  it("重命名自身：currentName 不参与重名判定（大小写变更也放行）", () => {
    expect(
      checkEntryName("A.TXT", { existingNames: ["a.txt", "Docs"], currentName: "a.txt" }),
    ).toEqual({ ok: true, name: "A.TXT" });
    expect(
      checkEntryName("a.txt", { existingNames: ["a.txt", "Docs"], currentName: "a.txt" }),
    ).toEqual({ ok: true, name: "a.txt" });
    // 改成其它已存在名称仍是 duplicate。
    expect(
      checkEntryName("Docs", { existingNames: ["a.txt", "Docs"], currentName: "a.txt" }),
    ).toEqual({ ok: false, reason: "duplicate" });
  });

  it("失败原因都映射到胶囊文案键", () => {
    expect(Object.keys(ENTRY_NAME_REJECTION_KEYS).sort()).toEqual([
      "duplicate",
      "empty",
      "invalid",
    ]);
    expect(ENTRY_NAME_REJECTION_KEYS.empty).toBe("capsule.files.nameEmpty");
    expect(ENTRY_NAME_REJECTION_KEYS.invalid).toBe("capsule.files.nameInvalid");
    expect(ENTRY_NAME_REJECTION_KEYS.duplicate).toBe("capsule.files.nameDuplicate");
  });
});