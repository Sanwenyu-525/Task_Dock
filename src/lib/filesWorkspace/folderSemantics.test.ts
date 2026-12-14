import { describe, expect, it } from "vitest";
import {
  KNOWN_FOLDER_CONCEPTS,
  buildFolderNameMatcher,
  rankFolderCandidates,
  scoreFolder,
  tokenizeFolderQuery,
} from "./folderSemantics";

const desktopPath = "D:\\one drive\\OneDrive\\桌面";
const novelPath = "D:\\one drive\\OneDrive\\桌面\\小说\\群生纪\\第一卷·源潮初鸣\\正文\\第二卷";

describe("目录语义匹配", () => {
  it("中文关键词命中同名目录，得分最高", () => {
    expect(scoreFolder("桌面", "桌面", desktopPath)).toEqual({ score: 100, reason: "exact" });
  });

  it("英文关键词经同义概念命中中文目录", () => {
    const scored = scoreFolder("desktop", "桌面", desktopPath, "desktop");
    expect(scored?.reason).toBe("synonym");
    expect(scored!.score).toBeGreaterThanOrEqual(80);
  });

  it("中文关键词经同义概念命中英文目录", () => {
    const scored = scoreFolder("桌面", "Desktop", "C:\\Users\\me\\Desktop");
    expect(scored?.reason).toBe("synonym");
  });

  it("精确名称 > 名称开头 > 名称包含", () => {
    const exact = scoreFolder("桌面", "桌面", desktopPath)!.score;
    const prefix = scoreFolder("桌面", "桌面备份", "D:\\桌面备份")!.score;
    const contains = scoreFolder("桌面", "我的桌面归档", "D:\\我的桌面归档")!.score;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(contains);
  });

  it("父目录名命中路径：正文 能找到 正文/第二卷", () => {
    const scored = scoreFolder("正文", "第二卷", "D:\\novel\\第一卷\\正文\\第二卷");
    expect(scored).toEqual({ score: 66, reason: "path" });
  });

  it("多词查询要求每个词都命中，取最低分为基线", () => {
    const scored = scoreFolder("小说 第二卷", "第二卷", "D:\\novel\\小说\\第二卷");
    expect(scored?.score).toBe(69);
    expect(scoreFolder("小说 第三卷", "第二卷", "D:\\novel\\小说\\第二卷")).toBeNull();
  });

  it("复制粘贴的绝对路径按路径前缀命中", () => {
    const scored = scoreFolder("d:\\novel", "第二卷", "D:\\novel\\第二卷");
    expect(scored?.reason).toBe("path");
    expect(scored!.score).toBe(98);
  });

  it("无关关键词与空查询都不命中", () => {
    expect(scoreFolder("桌面", "下载", "D:\\Downloads")).toBeNull();
    expect(scoreFolder("   ", "桌面", desktopPath)).toBeNull();
    expect(tokenizeFolderQuery("  ")).toEqual([]);
  });

  it("盘符查询按首字母收口，长词不误伤盘卷", () => {
    expect(scoreFolder("d盘", "D:", "D:\\", "drive")).toEqual({ score: 94, reason: "prefix" });
    expect(scoreFolder("c盘", "D:", "D:\\", "drive")).toBeNull();
    expect(scoreFolder("desktop", "D:", "D:\\", "drive")).toBeNull();
  });

  it("单字术语只认精确输入，章节名不会被当成盘卷", () => {
    expect(scoreFolder("第二卷", "第二卷", novelPath)).toEqual({ score: 100, reason: "exact" });
    expect(scoreFolder("第二卷", "C:", "C:\\", "drive")).toBeNull();
    expect(scoreFolder("卷", "D:", "D:\\", "drive")).toEqual({ score: 86, reason: "synonym" });
    const ranked = rankFolderCandidates(
      [
        { path: novelPath, name: "第二卷" },
        { path: "D:\\", name: "D:", concept: "drive" },
        { path: "C:\\", name: "C:", concept: "drive" },
      ],
      "第二卷",
    );
    expect(ranked.map((hit) => hit.path)).toEqual([novelPath]);
  });

  it("顺序子序列给近似分，且不进入深度扫描预筛", () => {
    expect(scoreFolder("dsk", "Desktop", "D:\\Desktop")).toEqual({ score: 34, reason: "fuzzy" });
    expect(buildFolderNameMatcher("dsk")("Desktop")).toBe(false);
  });

  it("深度扫描预筛只放过名称相关的目录", () => {
    const desktopMatcher = buildFolderNameMatcher("desktop");
    expect(desktopMatcher("桌面")).toBe(true);
    expect(desktopMatcher("临时")).toBe(false);
  });
});

describe("候选排序", () => {
  it("同路径去重（大小写与分隔符不敏感）并保留最高分", () => {
    const ranked = rankFolderCandidates(
      [
        { path: "D:\\Novel\\第二卷", name: "第二卷" },
        { path: "d:/novel/第二卷", name: "第二卷" },
        { path: "D:\\Novel\\第一卷", name: "第一卷" },
      ],
      "第二卷",
    );
    expect(ranked.map((item) => item.path)).toEqual(["D:\\Novel\\第二卷"]);
  });

  it("按分数排序并遵守条数上限", () => {
    const ranked = rankFolderCandidates(
      [
        { path: "D:\\a\\桌面备份", name: "桌面备份" },
        { path: "D:\\b\\桌面", name: "桌面" },
        { path: "D:\\c\\我的桌面", name: "我的桌面" },
      ],
      "桌面",
      2,
    );
    expect(ranked.map((item) => item.name)).toEqual(["桌面", "桌面备份"]);
  });

  it("空查询不返回任何候选", () => {
    expect(rankFolderCandidates([{ path: "D:\\桌面", name: "桌面" }], "")).toEqual([]);
  });
});

describe("已知文件夹概念", () => {
  it("八类 Windows 已知文件夹都有术语概念", () => {
    expect(Object.keys(KNOWN_FOLDER_CONCEPTS)).toHaveLength(8);
    expect(KNOWN_FOLDER_CONCEPTS.desktop).toBe("desktop");
    expect(KNOWN_FOLDER_CONCEPTS.saved_games).toBe("savedGames");
  });
});