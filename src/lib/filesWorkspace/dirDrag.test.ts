import { describe, expect, it } from "vitest";
import {
  DIR_DRAG_MIME,
  getDirDragPath,
  hasDirDragType,
  setDirDragData,
} from "./dirDrag";

function makeTransfer(initialTypes: string[] = []) {
  const store = new Map<string, string>();
  const types = [...initialTypes];
  return {
    get types() {
      return types;
    },
    effectAllowed: "uninitialized" as DataTransfer["effectAllowed"],
    setData(type: string, value: string) {
      if (!types.includes(type)) types.push(type);
      store.set(type, value);
    },
    getData(type: string) {
      return store.get(type) ?? "";
    },
  };
}

describe("内部目录拖拽协议（application/x-taskdock-dir）", () => {
  it("写入路径后带内部 MIME，effectAllowed=move，可读回路径", () => {
    const dt = makeTransfer();
    setDirDragData(dt, "  D:\\Work\\Project  ");
    expect(dt.types).toContain(DIR_DRAG_MIME);
    expect(dt.effectAllowed).toBe("move");
    expect(hasDirDragType(dt)).toBe(true);
    expect(getDirDragPath(dt)).toBe("D:\\Work\\Project");
  });

  it("外部文件拖入（仅 Files / text/uri-list）不被识别为内部目录拖拽", () => {
    for (const external of [makeTransfer(["Files"]), makeTransfer(["text/uri-list"])]) {
      expect(hasDirDragType(external)).toBe(false);
      expect(getDirDragPath(external)).toBeNull();
    }
  });

  it("空路径不写入；无 dataTransfer 安全返回 false / null", () => {
    const dt = makeTransfer();
    setDirDragData(dt, "   ");
    expect(dt.types).not.toContain(DIR_DRAG_MIME);
    expect(hasDirDragType(null)).toBe(false);
    expect(getDirDragPath(undefined)).toBeNull();
  });
});