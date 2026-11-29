import { describe, expect, it } from "vitest";

import {
  FILE_CONFLICT_RESOLUTIONS,
  FILE_OPERATION_STATUSES,
  FILE_SEARCH_STATUSES,
  FOLDER_ROLES,
  isFileConflictResolution,
  isFolderRole,
  isSystemActionKind,
  validateSystemActionRequest,
} from "./contracts";

describe("Phase 1B 契约枚举", () => {
  it("目录角色与 project_folders CHECK 列表一致", () => {
    expect(FOLDER_ROLES).toEqual([
      "source",
      "assets",
      "documents",
      "build",
      "export",
      "reference",
      "cache",
      "custom",
    ]);
    for (const role of FOLDER_ROLES) expect(isFolderRole(role)).toBe(true);
    expect(isFolderRole("root")).toBe(false);
    expect(isFolderRole(null)).toBe(false);
  });

  it("冲突决策只允许后端 parse_conflict 已支持的三值", () => {
    expect(FILE_CONFLICT_RESOLUTIONS).toEqual(["skip", "overwrite", "rename"]);
    for (const value of FILE_CONFLICT_RESOLUTIONS) {
      expect(isFileConflictResolution(value)).toBe(true);
    }
    expect(isFileConflictResolution("keepBoth")).toBe(false);
    expect(isFileConflictResolution("replace")).toBe(false);
  });

  it("操作与搜索状态是封闭集合", () => {
    expect(FILE_OPERATION_STATUSES).toContain("paused");
    expect(FILE_OPERATION_STATUSES).not.toContain("done");
    expect(FILE_SEARCH_STATUSES).toContain("incomplete");
    expect(FILE_SEARCH_STATUSES).not.toContain("partial");
  });
});

describe("validateSystemActionRequest", () => {
  it("openWith 必须带 appId，其余不得带", () => {
    expect(
      validateSystemActionRequest({ kind: "openWith", path: "C:\\a.txt", appId: "notepad" }),
    ).toBeNull();
    expect(
      validateSystemActionRequest({ kind: "openWith", path: "C:\\a.txt" }),
    ).toBe("missing_app_id");
    expect(
      validateSystemActionRequest({ kind: "reveal", path: "C:\\a.txt", appId: "notepad" }),
    ).toBe("unexpected_app_id");
  });

  it("拒绝未知动作与空路径", () => {
    expect(isSystemActionKind("openDefault")).toBe(true);
    expect(isSystemActionKind("delete")).toBe(false);
    expect(
      validateSystemActionRequest({
        kind: "delete" as never,
        path: "C:\\a.txt",
      }),
    ).toBe("unknown_kind");
    expect(validateSystemActionRequest({ kind: "reveal", path: "" })).toBe("empty_path");
  });
});
