import { describe, expect, it } from "vitest";
import type { FsEntry } from "../bridge";
import {
  buildPreviewSelection,
  emptyPreviewSelection,
  resolvePreviewSelection,
  summarizePreviewSelection,
} from "./previewSelection";

const DIR = "D:\\proj";

function entry(name: string, kind: "file" | "dir", size: number | null = 100): FsEntry {
  return {
    name,
    kind,
    ext: name.includes(".") ? name.split(".").pop() ?? "" : "",
    size,
    modifiedMs: 1,
    hidden: false,
    category: kind === "dir" ? "folder" : "code",
  };
}

const ENTRIES = [entry("a.ts", "file", 10), entry("b.md", "file", 20), entry("src", "dir", null)];

describe("resolvePreviewSelection", () => {
  it("单选文件 → 预览目标（路径/大小/条目都来自真实条目）", () => {
    const target = resolvePreviewSelection(["D:\\proj\\a.ts"], ENTRIES, "p1", DIR);
    expect(target).toMatchObject({
      paneId: "p1",
      path: "D:\\proj\\a.ts",
      dir: DIR,
      name: "a.ts",
      size: 10,
    });
    expect(target?.entry.name).toBe("a.ts");
  });

  it("路径比较大小写不敏感（Windows 语义）", () => {
    expect(resolvePreviewSelection(["d:\\proj\\A.TS"], ENTRIES, "p1", DIR)?.name).toBe("a.ts");
  });

  it("多选 / 无选择 / 选中文件夹 → null（不对第一个文件做隐式预览）", () => {
    expect(resolvePreviewSelection(["D:\\proj\\a.ts", "D:\\proj\\b.md"], ENTRIES, "p1", DIR)).toBeNull();
    expect(resolvePreviewSelection([], ENTRIES, "p1", DIR)).toBeNull();
    expect(resolvePreviewSelection(["D:\\proj\\src"], ENTRIES, "p1", DIR)).toBeNull();
  });

  it("选中项被筛选隐藏（不在可见条目里）→ null", () => {
    expect(resolvePreviewSelection(["D:\\proj\\gone.ts"], ENTRIES, "p1", DIR)).toBeNull();
  });
});

describe("summarizePreviewSelection", () => {
  it("多选统计文件/文件夹/字节；被隐藏的选中项只计入总数", () => {
    const summary = summarizePreviewSelection(
      ["D:\\proj\\a.ts", "D:\\proj\\b.md", "D:\\proj\\src", "D:\\proj\\hidden.ts"],
      ENTRIES,
      DIR,
    );
    expect(summary).toMatchObject({ count: 4, files: 2, dirs: 1, bytes: 30, folder: null });
  });

  it("单选文件夹给出身份信息，但不递归统计子项", () => {
    const summary = summarizePreviewSelection(["D:\\proj\\src"], ENTRIES, DIR);
    expect(summary.folder).toMatchObject({ path: "D:\\proj\\src", name: "src" });
    expect(summary).toMatchObject({ count: 1, files: 0, dirs: 1, bytes: 0 });
  });

  it("未知大小文件不计入 bytes，并单独计数", () => {
    const withUnknown = [...ENTRIES, entry("unknown.bin", "file", null)];
    const summary = summarizePreviewSelection(
      ["D:\\proj\\a.ts", "D:\\proj\\unknown.bin"],
      withUnknown,
      DIR,
    );
    expect(summary).toMatchObject({
      count: 2,
      files: 2,
      dirs: 0,
      bytes: 10,
      unknownSizeCount: 1,
    });
  });

  it("批量选择只扫描一次目录，保留路径别名与首个匹配项", () => {
    let reads = 0;
    const visible = Array.from({ length: 200 }, (_, index) => {
      const file = entry(`file-${index}.txt`, "file", 1);
      const name = file.name;
      return Object.defineProperty(file, "name", { get: () => { reads += 1; return name; } });
    });
    const selected = Array.from({ length: 100 }, (_, index) => `d:/PROJ/FILE-${index + 100}.TXT`);
    const duplicate = entry("FILE-100.TXT", "file", 999);
    expect(summarizePreviewSelection(selected, [...visible, duplicate], DIR)).toMatchObject({
      count: 100, files: 100, bytes: 100,
    });
    expect(reads).toBe(visible.length);
  });

  it("无选择返回空统计对象", () => {
    expect(summarizePreviewSelection([], ENTRIES, DIR)).toEqual({
      count: 0,
      files: 0,
      dirs: 0,
      bytes: 0,
      unknownSizeCount: 0,
      folder: null,
    });
  });
});

describe("buildPreviewSelection / emptyPreviewSelection", () => {
  it("快照同时携带目标与统计，paneId 用于 Activity 校验", () => {
    const snapshot = buildPreviewSelection(["D:\\proj\\a.ts"], ENTRIES, "p2", DIR);
    expect(snapshot.paneId).toBe("p2");
    expect(snapshot.dir).toBe(DIR);
    expect(snapshot.target?.path).toBe("D:\\proj\\a.ts");
    expect(snapshot.summary.count).toBe(1);
  });

  it("空快照不指向任何文件", () => {
    const snapshot = emptyPreviewSelection("p1", DIR);
    expect(snapshot.target).toBeNull();
    expect(snapshot.summary.count).toBe(0);
    expect(snapshot.entries).toEqual([]);
  });

  it("来源快照保留调用方顺序、目录及不支持格式，不擅自构造导航列表", () => {
    const visible = [ENTRIES[2], entry("archive.zip", "file"), ENTRIES[1], ENTRIES[0]];
    const snapshot = buildPreviewSelection(["d:/proj/A.TS"], visible, "p1", DIR);
    expect(snapshot.target?.path).toBe("D:\\proj\\a.ts");
    expect(snapshot.entries.map((item) => item.name)).toEqual(["src", "archive.zip", "b.md", "a.ts"]);
  });
});
