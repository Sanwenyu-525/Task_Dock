import { describe, expect, it } from "vitest";
import type { FsEntry } from "../bridge";
import { summarizeSelection } from "./selectionSummary";

function entry(
  kind: FsEntry["kind"],
  size: number | null,
  category = kind === "dir" ? "folder" : "code",
): FsEntry {
  return {
    name: `${kind}-${size ?? "unknown"}`,
    kind,
    ext: "",
    size,
    modifiedMs: 1,
    hidden: false,
    category,
  };
}

describe("summarizeSelection", () => {
  it("空选择返回零值，不产生负数/NaN", () => {
    expect(summarizeSelection([])).toEqual({
      count: 0,
      files: 0,
      dirs: 0,
      totalBytes: 0,
      unknownSizeCount: 0,
      byCategory: {},
    });
  });

  it("已知文件大小累加，未知大小单独计数", () => {
    const summary = summarizeSelection([
      entry("file", 10),
      entry("file", null),
      entry("file", 20),
      entry("file", null),
    ]);
    expect(summary).toMatchObject({
      count: 4,
      files: 4,
      dirs: 0,
      totalBytes: 30,
      unknownSizeCount: 2,
    });
  });

  it("目录只计数不递归，也不混进文件总大小", () => {
    const summary = summarizeSelection([
      entry("dir", null),
      entry("dir", null),
      entry("file", 7),
    ]);
    expect(summary).toMatchObject({
      count: 3,
      files: 1,
      dirs: 2,
      totalBytes: 7,
      unknownSizeCount: 0,
    });
    expect(summary.byCategory).toEqual({ folder: 2, code: 1 });
  });
});
