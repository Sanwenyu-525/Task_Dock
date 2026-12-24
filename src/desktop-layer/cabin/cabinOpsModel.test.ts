//! 桌面舱文件操作纯函数单测：文件名拆分 / 重命名草稿 / 校验 / 选区规则。

import { describe, expect, it } from "vitest";
import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import {
  applyClickSelection,
  pruneSelection,
  renameDraft,
  selectedPaths,
  selectAllItems,
  splitNameExt,
  validateRename,
} from "./cabinOpsModel";

function file(id: string, zone: DesktopFileItem["zone"] = "docs"): DesktopFileItem {
  return {
    id,
    name: id,
    path: `C:/Desktop/${id}`,
    is_dir: false,
    ext: id.split(".").pop() ?? "",
    size: 10,
    modified_ms: 0,
    zone,
  };
}

describe("splitNameExt", () => {
  it("splits base name and extension", () => {
    expect(splitNameExt("report.md")).toEqual({ base: "report", ext: "md" });
    expect(splitNameExt("archive.tar.gz")).toEqual({ base: "archive.tar", ext: "gz" });
  });

  it("treats dotfiles as a whole name and keeps folders without extension", () => {
    expect(splitNameExt(".env")).toEqual({ base: ".env", ext: "" });
    expect(splitNameExt("Task_Dock")).toEqual({ base: "Task_Dock", ext: "" });
  });
});

describe("renameDraft", () => {
  it("selects only the base name and keeps the extension", () => {
    const draft = renameDraft("report.md");
    expect(draft.value).toBe("report.md");
    expect([draft.selectStart, draft.selectEnd]).toEqual([0, 6]);
  });

  it("selects the whole name for folders and extension-less files", () => {
    const draft = renameDraft("Task_Dock");
    expect([draft.selectStart, draft.selectEnd]).toEqual([0, draft.value.length]);
  });
});

describe("validateRename", () => {
  it("rejects empty and reserved characters", () => {
    expect(validateRename("   ").ok).toBe(false);
    expect(validateRename('a/b?c*').ok).toBe(false);
  });

  it("trims and accepts a valid name", () => {
    const result = validateRename("  note.txt  ");
    expect(result).toEqual({ ok: true, next: "note.txt" });
  });
});

describe("applyClickSelection", () => {
  const ids = ["a", "b", "c", "d"];

  it("replaces selection on plain click", () => {
    const result = applyClickSelection(new Set(["a"]), "c", ids, {}, "a");
    expect([...result.next]).toEqual(["c"]);
    expect(result.anchor).toBe("c");
  });

  it("toggles on Ctrl/meta click", () => {
    const result = applyClickSelection(new Set(["a"]), "c", ids, { ctrlKey: true }, "a");
    expect([...result.next]).toEqual(["a", "c"]);
    const off = applyClickSelection(result.next, "a", ids, { metaKey: true }, "c");
    expect([...off.next]).toEqual(["c"]);
  });

  it("selects the range between anchor and target on Shift click", () => {
    const result = applyClickSelection(new Set<string>(), "d", ids, { shiftKey: true }, "b");
    expect([...result.next]).toEqual(["b", "c", "d"]);
  });

  it("falls back to single select when anchor is no longer in the list", () => {
    const result = applyClickSelection(new Set(["a"]), "c", ids, { shiftKey: true }, "missing");
    expect([...result.next]).toEqual(["c"]);
  });
});

describe("selection helpers", () => {
  const items = [file("a", "dev"), file("b", "docs"), file("c", "docs")];

  it("selects all visible ids and maps to ordered paths", () => {
    const all = selectAllItems(items);
    expect([...all]).toEqual(["a", "b", "c"]);
    expect(selectedPaths(items, new Set(["c", "a"]))).toEqual([items[0].path, items[2].path]);
  });

  it("prunes ids that are no longer alive", () => {
    const pruned = pruneSelection(new Set(["a", "gone"]), new Set(["a", "b", "c"]));
    expect([...pruned]).toEqual(["a"]);
  });
});
