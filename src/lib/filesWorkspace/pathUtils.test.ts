//! 路径工具单测（Windows 语义）。

import { describe, expect, it } from "vitest";

import {
  basename,
  breadcrumbSegments,
  estimateCrumbsWidth,
  isSameOrChildPath,
  isSubPath,
  joinPath,
  normalizePath,
  parentOf,
  pickCrumbView,
  samePath,
} from "./pathUtils";

describe("normalizePath", () => {
  it("统一分隔符并去尾部反斜杠", () => {
    expect(normalizePath("D:/Develop/task_dock/")).toBe("D:\\Develop\\task_dock");
    expect(normalizePath("C:\\")).toBe("C:\\");
    expect(normalizePath("c:\\")).toBe("c:\\");
  });
});

describe("basename / parentOf", () => {
  it("取末段与父目录", () => {
    expect(basename("D:\\a\\MyGame")).toBe("MyGame");
    expect(basename("D:\\")).toBe("D:盘");
    expect(parentOf("D:\\a\\MyGame")).toBe("D:\\a");
    expect(parentOf("D:\\MyGame")).toBe("D:\\");
    expect(parentOf("D:\\")).toBeNull();
  });

  it("到达 UNC 共享根后不再向上跳转到服务器名", () => {
    expect(parentOf("\\\\server\\share\\dir")).toBe("\\\\server\\share");
    expect(parentOf("\\\\server\\share\\")).toBeNull();
    expect(parentOf("\\\\?\\UNC\\server\\share\\dir")).toBe("\\\\?\\UNC\\server\\share");
    expect(parentOf("\\\\?\\UNC\\server\\share\\")).toBeNull();
  });
});

describe("joinPath / samePath / isSubPath", () => {
  it("拼接与大小写不敏感比较", () => {
    expect(joinPath("D:\\a", "b.txt")).toBe("D:\\a\\b.txt");
    expect(samePath("D:\\A\\b", "d:\\a\\B")).toBe(true);
    expect(isSubPath("D:\\a", "D:\\a\\b\\c")).toBe(true);
    expect(isSubPath("D:\\a", "D:\\ab")).toBe(false);
    expect(isSubPath("D:\\a", "D:\\a")).toBe(false);
  });

  it("盘符根可以包含真实子项，但不包含自身或其他盘", () => {
    expect(isSubPath("D:\\", "d:/目录/文件.txt")).toBe(true);
    expect(isSubPath("D:\\", "D:\\")).toBe(false);
    expect(isSubPath("D:\\", "E:\\文件.txt")).toBe(false);
    expect(isSubPath("", "\\\\server\\share")).toBe(false);
  });
});

describe("isSameOrChildPath（路径分量边界）", () => {
  it("兄弟目录不算子路径：D:\\Projects\\A 不包含 D:\\Projects\\AB", () => {
    expect(isSameOrChildPath("D:\\Projects\\A", "D:\\Projects\\AB")).toBe(false);
    expect(isSameOrChildPath("D:\\Projects\\A", "D:\\Projects\\A2\\x.txt")).toBe(false);
  });

  it("自身与真实子路径都算在内（大小写不敏感）", () => {
    expect(isSameOrChildPath("D:\\Projects\\A", "D:\\Projects\\A")).toBe(true);
    expect(isSameOrChildPath("D:\\Projects\\A", "d:\\projects\\a\\sub\\x.txt")).toBe(true);
  });

  it("盘符根与 UNC 根同样按分量判断", () => {
    expect(isSameOrChildPath("D:\\", "D:\\a.txt")).toBe(true);
    expect(isSameOrChildPath("D:\\", "D:\\")).toBe(true);
    expect(isSameOrChildPath("D:\\", "E:\\a.txt")).toBe(false);
    expect(isSameOrChildPath("\\\\srv\\share", "\\\\srv\\share\\a.txt")).toBe(true);
    expect(isSameOrChildPath("\\\\srv\\share", "\\\\srv\\share2\\a.txt")).toBe(false);
  });
});

describe("breadcrumbSegments", () => {  it("盘符路径分段", () => {
    const segs = breadcrumbSegments("D:\\Games\\MyGame\\Source");
    expect(segs[0]).toEqual({ name: "D:盘", path: "D:\\" });
    expect(segs.map((s) => s.name)).toEqual(["D:盘", "Games", "MyGame", "Source"]);
    // 只有根段保留尾部分隔符：段的 path 直接进提示条，带 `\` 会显示成 `D:\Games\`。
    expect(segs[segs.length - 1].path).toBe("D:\\Games\\MyGame\\Source");
  });

  it("中间段的 path 也不带尾部分隔符（可直接展示/导航）", () => {
    const segs = breadcrumbSegments("D:\\Develop\\task_dock\\src");
    expect(segs.map((s) => s.path)).toEqual([
      "D:\\",
      "D:\\Develop",
      "D:\\Develop\\task_dock",
      "D:\\Develop\\task_dock\\src",
    ]);
  });

  it("UNC 路径分段", () => {
    const segs = breadcrumbSegments("\\\\server\\share\\dir");
    expect(segs.map((s) => s.name)).toEqual(["server", "share", "dir"]);
    expect(segs[0].path).toBe("\\\\server");
  });
});

describe("面包屑自适应视图（pickCrumbView/estimateCrumbsWidth）", () => {
  const deep = breadcrumbSegments("D:\\小说\\群生纪\\2024\\第一章");

  it("宽容器（估算宽度+余量）渲染全部段落", () => {
    const need = estimateCrumbsWidth(deep.map((c) => c.name));
    expect(pickCrumbView(deep, need + 40)).toEqual({ mode: "full" });
  });

  it("窄容器折叠中段：保留首段与末两段", () => {
    const view = pickCrumbView(deep, 140);
    expect(view.mode).toBe("collapsed");
    if (view.mode === "collapsed") {
      expect(view.segments).toHaveLength(3);
      expect(view.segments[0].path).toBe(deep[0].path);
      expect(view.segments[view.segments.length - 1].path).toBe(deep[deep.length - 1].path);
      expect(view.segments[view.segments.length - 1].name).toBe("第一章");
    }
  });

  it("恰好装得下时也显示完整路径（估算值即阈值）", () => {
    expect(pickCrumbView(deep, estimateCrumbsWidth(deep.map((c) => c.name)))).toEqual({
      mode: "full",
    });
  });

  it("宽度未知（0）沿用旧的按段数规则：≤3 段全显、>3 段折叠", () => {
    expect(pickCrumbView(deep.slice(0, 3), 0)).toEqual({ mode: "full" });
    const collapsed = pickCrumbView(deep, 0);
    expect(collapsed.mode).toBe("collapsed");
    if (collapsed.mode === "collapsed") expect(collapsed.segments).toHaveLength(3);
  });

  it("CJK 与 ASCII 估算有区分度：同段数的纯 ASCII 路径更容易放下", () => {
    const ascii = breadcrumbSegments("D:\\a\\b\\c\\d");
    const cjk = breadcrumbSegments("D:\\小说\\群生纪\\2024\\第一章");
    const width = estimateCrumbsWidth(cjk.map((c) => c.name)) - 1;
    expect(pickCrumbView(ascii, width).mode).toBe("full");
    expect(pickCrumbView(cjk, width).mode).toBe("collapsed");
  });
});
