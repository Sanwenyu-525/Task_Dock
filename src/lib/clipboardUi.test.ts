import { describe, expect, it } from "vitest";
import {
  RICH_CF_HTML_BUDGET,
  RICH_EMBED_BUDGET,
  RICH_EMBED_SINGLE_IMAGE_BUDGET,
  RICH_HTML_ITEM_LIMIT,
  clipSource,
  copyPreflight,
  formatBytes,
  groupComposition,
  groupCoverSize,
  groupExcerpt,
  groupFamily,
  groupKindCounts,
  linkSummary,
  looksLikeCode,
  sourceAppKey,
  sourceAppName,
  sourceLabel,
  sourceTrustLabel,
  sourceWindowTitle,
  urlDomain,
} from "./clipboardUi";

describe("sourceAppName", () => {
  it("常见应用使用人类可读名称，而不是 exe 标识", () => {
    expect(sourceAppName("chrome.exe")).toBe("Google Chrome");
    expect(sourceAppName("MSEDGE.EXE")).toBe("Microsoft Edge");
    expect(sourceAppName("Code.exe")).toBe("Visual Studio Code");
    expect(sourceAppName("Cursor.exe")).toBe("Cursor");
    expect(sourceAppName("Trae.exe")).toBe("Trae");
    expect(sourceAppName("WeChat.exe")).toBe("微信");
    expect(sourceAppName("Weixin.exe")).toBe("微信");
    expect(sourceAppName("QQ.exe")).toBe("QQ");
    expect(sourceAppName("kugou.exe")).toBe("酷狗音乐");
    expect(sourceAppName("cloudmusic.exe")).toBe("网易云音乐");
    expect(sourceAppName("explorer.exe")).toBe("文件资源管理器");
  });

  it("大小写不敏感，完整路径与裸文件名等价", () => {
    expect(
      sourceAppName("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"),
    ).toBe("Google Chrome");
    expect(sourceAppKey("C:\\Apps\\CODE.EXE")).toBe("code.exe");
  });

  it("未知应用不猜测：只去扩展名，保留原名", () => {
    expect(sourceAppName("MyTool.exe")).toBe("MyTool");
    expect(sourceAppName("C:\\tools\\weird.bin")).toBe("weird.bin");
  });

  it("空来源与 unknown 统一显示未知应用", () => {
    expect(sourceAppName("")).toBe("未知应用");
    expect(sourceAppName("   ")).toBe("未知应用");
    expect(sourceAppName("unknown")).toBe("未知应用");
    expect(sourceAppName("UNKNOWN")).toBe("未知应用");
  });
});

describe("sourceWindowTitle", () => {
  it("浏览器标题去掉末尾重复的浏览器名，网页标题本身不动", () => {
    expect(sourceWindowTitle("chrome.exe", "Go | OpenCode Console - Google Chrome")).toBe(
      "Go | OpenCode Console",
    );
    expect(sourceWindowTitle("msedge.exe", "GitHub - Microsoft Edge")).toBe("GitHub");
    expect(sourceWindowTitle("firefox.exe", "MDN Web Docs - Mozilla Firefox")).toBe("MDN Web Docs");
  });

  it("只在末尾重复时才去掉，不动网页标题里的有效内容", () => {
    expect(sourceWindowTitle("chrome.exe", "Chrome 插件 - 我的页面")).toBe("Chrome 插件 - 我的页面");
    // 标题本身就等于浏览器名：去掉就成空串了，宁愿原样保留
    expect(sourceWindowTitle("chrome.exe", "Google Chrome")).toBe("Google Chrome");
  });

  it("非浏览器应用保留原始标题语义", () => {
    expect(sourceWindowTitle("notepad.exe", "无标题 - 记事本")).toBe("无标题 - 记事本");
  });

  it("空标题返回空串，交给调用方给占位文案", () => {
    expect(sourceWindowTitle("chrome.exe", "   ")).toBe("");
    expect(sourceWindowTitle("", "")).toBe("");
  });
});

describe("clipSource", () => {
  it("三个展示位置共用的结构：应用名 / 窗口标题 / 识别方式", () => {
    const s = clipSource({
      source_app: "chrome.exe",
      source_title: "Go | OpenCode Console - Google Chrome",
      source_kind: "owner",
    });
    expect(s.app).toBe("Google Chrome");
    expect(s.appRaw).toBe("chrome.exe");
    expect(s.window).toBe("Go | OpenCode Console");
    expect(s.windowRaw).toBe("Go | OpenCode Console - Google Chrome");
    expect(s.trust).toBe("剪贴板所有者窗口（系统记录）");
    expect(s.identified).toBe(true);
  });

  it("旧记录没有 source_kind 时，不假装知道识别方式", () => {
    const s = clipSource({ source_app: "notepad.exe", source_title: "记事本" });
    expect(s.kind).toBe("");
    expect(s.trust).toBe("旧记录未记录识别方式");
    expect(s.app).toBe("记事本");
  });

  it("无法识别的来源不冒充具体应用", () => {
    const s = clipSource({ source_app: "unknown", source_title: "", source_kind: "unknown" });
    expect(s.identified).toBe(false);
    expect(s.app).toBe("未知应用");
    // `unknown` 是后端哨兵值，不能出现在卡片 Tooltip 或详情「来源进程」里。
    expect(s.appRaw).toBe("");
    expect(s.window).toBe("");
    expect(s.windowRaw).toBe("");
    expect(s.trust).toBe("未能识别来源");
  });
});

describe("sourceTrustLabel", () => {
  it("四档文案都不把系统记录说成实际写入方", () => {
    expect(sourceTrustLabel("owner")).toBe("剪贴板所有者窗口（系统记录）");
    expect(sourceTrustLabel("foreground")).toBe("前台窗口（推断来源）");
    expect(sourceTrustLabel("unknown")).toBe("未能识别来源");
    expect(sourceTrustLabel("")).toContain("旧记录");
    for (const kind of ["owner", "foreground", "unknown", ""]) {
      expect(sourceTrustLabel(kind)).not.toContain("确认");
      expect(sourceTrustLabel(kind)).not.toContain("真实写入");
    }
  });
});

describe("sourceLabel", () => {
  it("单行摘要：应用 · 窗口", () => {
    expect(sourceLabel("chrome.exe", "Go | OpenCode Console - Google Chrome")).toBe(
      "Google Chrome · Go | OpenCode Console",
    );
    expect(sourceLabel("unknown", "")).toBe("未知应用");
  });
});

describe("copyPreflight", () => {
  const MB = 1024 * 1024;

  it("没有图片时不产生内嵌警告", () => {
    const p = copyPreflight([{ kind: "text", byte_size: 12 }]);
    expect(p.images).toBe(0);
    expect(p.willEmbedAllImages).toBe(true);
    expect(p.warnings).toEqual([]);
    expect(p.totalBytes).toBe(12);
  });

  it("图片在 12 MB 内嵌预算内时说明 Base64 体积", () => {
    const p = copyPreflight([{ kind: "image", byte_size: 1 * MB }]);
    expect(p.willEmbedAllImages).toBe(true);
    expect(p.estimatedEmbedBytes).toBe(Math.ceil((1 * MB * 4) / 3));
    expect(p.warnings[0]).toContain("内嵌 1 张图片");
    expect(p.warnings[0]).toContain(formatBytes(p.estimatedEmbedBytes));
  });

  it("图片超过预算时明确降级为占位符并给出替代方案", () => {
    const p = copyPreflight([{ kind: "image", byte_size: RICH_EMBED_BUDGET + 1 }]);
    expect(p.willEmbedAllImages).toBe(false);
    expect(p.warnings.join("；")).toContain("占位符");
    expect(p.warnings.join("；")).toContain("逐项粘贴");
  });

  it("单张图片超过 8 MB 预算时同样提示降级", () => {
    const p = copyPreflight([
      { kind: "image", byte_size: RICH_EMBED_SINGLE_IMAGE_BUDGET + 1 },
      { kind: "image", byte_size: 1 * MB },
    ]);
    expect(p.images).toBe(2);
    expect(p.willEmbedAllImages).toBe(false);
    expect(p.warnings.join("；")).toContain("单张 8 MB");
  });

  it("图片原始字节未超 12 MB、但组合 CF_HTML 超 24 MB 时提示整份载荷可能无法写入", () => {
    // 两张 6 MB：单张未超 8 MB、合计未超 12 MB，图片内嵌预算本身可容纳；
    // 但与 8 MB HTML + 4 MB 文本组合后 CF_HTML 仍会超过 24 MB。
    const p = copyPreflight([
      { kind: "image", byte_size: 6 * MB },
      { kind: "image", byte_size: 6 * MB },
      { kind: "html", byte_size: 8 * MB },
      { kind: "text", byte_size: 4 * MB },
    ]);
    expect(p.willEmbedAllImages).toBe(true);
    expect(p.payloadTooLarge).toBe(true);
    expect(p.estimatedCfHtmlBytes).toBeGreaterThan(RICH_CF_HTML_BUDGET);
    expect(p.warnings.join("；")).toContain("整份富文本预计");
    expect(p.warnings.join("；")).toContain("系统剪贴板上限");
    // 图片内嵌与整份载荷是两种不同限制，不能混为一谈。
    expect(p.warnings.join("；")).not.toContain("超出部分会降级为占位符");
  });

  it("图片超 12 MB 但组合仍在 24 MB 内时只提示部分内容无法内嵌", () => {
    const p = copyPreflight([{ kind: "image", byte_size: 13 * MB }]);
    expect(p.willEmbedAllImages).toBe(false);
    expect(p.payloadTooLarge).toBe(false);
    expect(p.warnings.join("；")).toContain("超出部分会降级为占位符");
    expect(p.warnings.join("；")).not.toContain("整份富文本预计");
  });

  it("预检结果明确以实际复制结果为最终事实源", () => {
    const p = copyPreflight([{ kind: "image", byte_size: 1 * MB }]);
    expect(p.warnings.join("；")).toContain("最终以实际复制结果为准");
  });

  it("文件条目区分文件本体与富文本名称清单", () => {
    const p = copyPreflight([{ kind: "files", byte_size: 0 }]);
    expect(p.files).toBe(1);
    expect(p.warnings.join("；")).toContain("只保留名称清单");
  });

  it("超大富文本提示降级为纯文本", () => {
    const p = copyPreflight([{ kind: "html", byte_size: RICH_HTML_ITEM_LIMIT + 1 }]);
    expect(p.oversizedHtml).toBe(1);
    expect(p.warnings.join("；")).toContain("降级为纯文本");
  });

  it("混合分组同时统计图片与文件并累计总大小", () => {
    const p = copyPreflight([
      { kind: "text", byte_size: 10 },
      { kind: "image", byte_size: 2 * MB },
      { kind: "files", byte_size: 30 },
    ]);
    expect(p.images).toBe(1);
    expect(p.imageBytes).toBe(2 * MB);
    expect(p.files).toBe(1);
    expect(p.totalBytes).toBe(10 + 2 * MB + 30);
    expect(p.willEmbedAllImages).toBe(true);
  });

  it("非法大小按 0 处理，不产生 NaN", () => {
    const p = copyPreflight([{ kind: "text", byte_size: Number.NaN }]);
    expect(p.totalBytes).toBe(0);
    expect(Number.isNaN(p.estimatedEmbedBytes)).toBe(false);
  });

  it("2GB 文件只按文件名清单估算，本体字节不计入 CF_HTML 预算", () => {
    const p = copyPreflight([
      { kind: "files", byte_size: 2 * 1024 * MB, file_paths: ["D:/archive/超大文件报告.pdf"] },
    ]);
    // 资源统计仍如实展示文件本体大小……
    expect(p.totalBytes).toBe(2 * 1024 * MB);
    // ……但富文本载荷只含文件名，不得误报整份 CF_HTML 超限。
    expect(p.payloadTooLarge).toBe(false);
    expect(p.estimatedCfHtmlBytes).toBeLessThan(RICH_CF_HTML_BUDGET);
  });

  it("多个大文件的本体字节都不进入富文本载荷估算", () => {
    const big = 500 * MB;
    const p = copyPreflight([
      { kind: "files", byte_size: big, file_paths: ["archive-a.zip"] },
      { kind: "files", byte_size: big, file_paths: ["archive-b.zip"] },
    ]);
    expect(p.totalBytes).toBe(2 * big);
    expect(p.payloadTooLarge).toBe(false);
    expect(p.estimatedCfHtmlBytes).toBeLessThan(RICH_CF_HTML_BUDGET);
  });

  it("文件载荷估算与本体大小无关，只随文件名清单变化", () => {
    const name = `a&b<c>d"e'f 中文😀.txt`;
    const small = copyPreflight([
      { kind: "files", byte_size: 100, file_paths: [`D:/dir/${name}`] },
    ]);
    const huge = copyPreflight([
      { kind: "files", byte_size: 999_999_999, file_paths: [`D:/dir/${name}`] },
    ]);
    // 本体大小不同，CF_HTML 载荷估算必须一致（只由文件名 + 标签 + 头部决定）。
    expect(small.estimatedCfHtmlBytes).toBe(huge.estimatedCfHtmlBytes);
    // 特殊字符转义与中文/Emoji 多字节必须计入，估算不得明显低于文件名本身。
    expect(small.estimatedCfHtmlBytes).toBeGreaterThan(name.length);
  });

  it("图片内嵌预算（12MB）与 CF_HTML 总预算（24MB）分别判定", () => {
    // 13MB 单图：超 12MB 内嵌预算 → 部分占位；但 base64 后仍在 24MB 总预算内。
    const mixed = copyPreflight([{ kind: "image", byte_size: 13 * MB }]);
    expect(mixed.willEmbedAllImages).toBe(false);
    expect(mixed.payloadTooLarge).toBe(false);
    // 两张 6MB 图 + 8MB HTML + 4MB 文本：内嵌可容纳，组合后超 24MB 总预算。
    const overAll = copyPreflight([
      { kind: "image", byte_size: 6 * MB },
      { kind: "image", byte_size: 6 * MB },
      { kind: "html", byte_size: 8 * MB },
      { kind: "text", byte_size: 4 * MB },
    ]);
    expect(overAll.willEmbedAllImages).toBe(true);
    expect(overAll.payloadTooLarge).toBe(true);
  });

  it("文件条目非法大小按 0 处理，文件名估算不产生 NaN", () => {
    const p = copyPreflight([
      { kind: "files", byte_size: Number.NaN, file_paths: ["x.txt"] },
    ]);
    expect(p.totalBytes).toBe(0);
    expect(Number.isNaN(p.estimatedCfHtmlBytes)).toBe(false);
    expect(Number.isNaN(p.estimatedEmbedBytes)).toBe(false);
  });
});

describe("urlDomain", () => {
  it("http/https 提取域名", () => {
    expect(urlDomain("https://example.com/a/b?x=1")).toBe("example.com");
    expect(urlDomain("http://127.0.0.1:8080/x")).toBe("127.0.0.1");
    // URL API 对国际化域名返回 punycode 形式（标准行为，且能防同形异义字符伪装）
    expect(urlDomain("  https://文档.example.cn/  ")).toBe("xn--7dvp7d.example.cn");
  });

  it("非 http/https 与解析失败返回空串，不产出假域名", () => {
    expect(urlDomain("javascript:alert(1)")).toBe("");
    expect(urlDomain("file:///C:/Windows")).toBe("");
    expect(urlDomain("not a url")).toBe("");
    expect(urlDomain("")).toBe("");
  });
});

describe("looksLikeCode", () => {
  it("缩进 + 关键字共现的代码判为 true", () => {
    const js = [
      "function add(a, b) {",
      "  const sum = a + b;",
      "  return sum;",
      "}",
    ].join("\n");
    expect(looksLikeCode(js)).toBe(true);

    const rust = [
      "fn main() {",
      "    let x = vec![1, 2, 3];",
      "    for v in &x {",
      "        println!(\"{}\", v);",
      "    }",
      "}",
    ].join("\n");
    expect(looksLikeCode(rust)).toBe(true);
  });

  it("普通中文/英文段落判为 false（自然语言反信号）", () => {
    const zh = [
      "task_dock 是一个 Windows 桌面任务启动器。",
      "这次升级把剪贴板变成轻量的多类型内容管理器。",
      "不同类型的内容提供专属的详情和操作，交互保持统一。",
    ].join("\n");
    expect(looksLikeCode(zh)).toBe(false);

    const en = [
      "The quick brown fox jumps over the lazy dog near the river bank.",
      "Then it ran across the field and disappeared into the woods.",
      "Nobody saw where it went, and the story ends there.",
    ].join("\n");
    expect(looksLikeCode(en)).toBe(false);
  });

  it("Markdown 列表与短文本不误判", () => {
    expect(looksLikeCode("- 第一项\n- 第二项\n- 第三项")).toBe(false);
    expect(looksLikeCode("单行内容")).toBe(false);
    expect(looksLikeCode("")).toBe(false);
  });

  it("两行以内不足置信度，按普通文本处理", () => {
    expect(looksLikeCode("npm install -g pnpm\nnpx tsc --noEmit")).toBe(false);
  });

  it("JSON 带缩进与符号判为 true（等宽阅读更合适）", () => {
    const json = [
      "{",
      '  "name": "task-dock",',
      '  "version": "0.7.0",',
      '  "deps": {',
      '    "react": "18.0.0"',
      "  }",
      "}",
    ].join("\n");
    expect(looksLikeCode(json)).toBe(true);
  });
});

describe("groupKindCounts / groupFamily", () => {
  it("按类型数量判定分组族，混合内容不误判为单一类型", () => {
    expect(groupFamily({ item_count: 3, image_count: 3 })).toBe("image");
    expect(groupKindCounts({ item_count: 3, image_count: 0 })).toEqual({
      image: 0,
      text: 3,
      html: 0,
      url: 0,
      files: 0,
    });
    expect(
      groupFamily({
        item_count: 3,
        image_count: 2,
        kind_counts: { image: 2, text: 1, html: 0, url: 0, files: 0 },
      }),
    ).toBe("mixed");
    expect(
      groupFamily({
        item_count: 2,
        image_count: 0,
        kind_counts: { image: 0, text: 0, html: 0, url: 2, files: 0 },
      }),
    ).toBe("link");
    expect(
      groupFamily({
        item_count: 2,
        image_count: 0,
        kind_counts: { image: 0, text: 0, html: 0, url: 0, files: 2 },
      }),
    ).toBe("files");
  });

  it("类型数量合并 html 与 text，并按固定顺序展示", () => {
    expect(
      groupComposition({
        item_count: 5,
        image_count: 2,
        kind_counts: { image: 2, text: 1, html: 1, url: 1, files: 0 },
      }),
    ).toEqual(["2 张截图", "2 段文本", "1 个链接"]);
  });
});

describe("groupExcerpt / linkSummary", () => {
  it("图片预览不作为文本摘要，长文本截断", () => {
    expect(groupExcerpt({ preview: "图片 1920×1080" })).toBe("");
    expect(groupExcerpt({ preview: "图片" })).toBe("");
    const long = "很长的文本".repeat(40);
    const out = groupExcerpt({ preview: long });
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(121);
  });

  it("类型判定不靠字符串形状：没有图片的分组保留原文摘要", () => {
    // 组里确实没有图片时，「图片 1476×1198」可能就是用户真的复制的内容，
    // 不能凭字符串形状就断定它是图片预览。
    expect(
      groupExcerpt({
        preview: "图片 1476×1198",
        kind_counts: { image: 0, text: 1, html: 0, url: 0, files: 0 },
        item_count: 1,
        image_count: 0,
      }),
    ).toBe("图片 1476×1198");
    // 组里有图片时，尺寸描述不作为文本摘要
    expect(
      groupExcerpt({
        preview: "图片 1476×1198",
        kind_counts: { image: 1, text: 0, html: 0, url: 0, files: 0 },
        item_count: 1,
        image_count: 1,
      }),
    ).toBe("");
  });

  it("链接摘要优先域名，路径作为次要信息", () => {
    expect(linkSummary("https://www.example.com/a/b?x=1")).toEqual({
      domain: "example.com",
      rest: "/a/b?x=1",
    });
    expect(linkSummary("not-a-url")).toEqual({ domain: "", rest: "not-a-url" });
  });

  it("封面尺寸只读取已有元数据", () => {
    expect(groupCoverSize([{ image_width: 1920, image_height: 1080 }])).toBe("1920×1080");
    expect(groupCoverSize([])).toBe("");
    expect(groupCoverSize(undefined)).toBe("");
  });
});
