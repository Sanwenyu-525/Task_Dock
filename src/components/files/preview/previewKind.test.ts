//! 预览类型判定纯函数：格式矩阵 / 上限 / 语言标签的唯一口径。
//! 新增格式时先改 previewKind.ts，再补这里的矩阵断言。

import { describe, expect, it } from "vitest";
import {
  PDF_MAX_BYTES,
  TEXT_PREVIEW_BYTES,
  SVG_MAX_BYTES,
  IMAGE_MAX_BYTES,
  extOf,
  getPreviewKind,
  getPreviewSizeLimit,
  isCodeLike,
  isDelimitedExt,
  isJsonExt,
  isMarkdownExt,
  isPreviewSupported,
  previewLanguage,
  previewPanelLayout,
  previewSessionLayout,
  previewTypeLabel,
} from "./previewKind";

const file = (name: string, category = "other") =>
  ({ name, category, kind: "file" as const });

describe("getPreviewKind 格式矩阵", () => {
  it.each([
    "a.png",
    "a.jpg",
    "a.jpeg",
    "a.webp",
    "a.gif",
    "a.bmp",
    "a.svg",
    "a.avif",
    "a.ico",
    "a.tif",
    "a.tiff",
  ])("图片：%s", (name) => {
    expect(getPreviewKind(file(name))).toBe("image");
  });

  it.each(["a.txt", "a.md", "a.json", "a.csv", "a.log", "a.yaml", "a.yml", "a.toml", "a.xml", "a.html", "a.css", "a.js", "a.ts", "a.jsx", "a.tsx", "a.py", "a.rs", "a.sql", "a.ini", "a.cfg"])(
    "文本/代码：%s",
    (name) => {
      expect(getPreviewKind(file(name))).toBe("text");
    },
  );

  it.each(["a.mp4", "a.webm", "a.mov", "a.m4v", "a.mkv", "a.avi"])("视频：%s", (name) => {
    expect(getPreviewKind(file(name))).toBe("video");
  });

  it.each(["README", "readme", "LICENSE", "License", "Makefile", "makefile"])(
    "真实类别为 other 的明确无后缀文本仍可预览：%s", (name) => {
      expect(getPreviewKind(file(name, "other"))).toBe("text");
      expect(isPreviewSupported(file(name, "other"))).toBe(true);
    },
  );

  it.each(["a.json5", "a.properties", "a.dart", "a.kts", "a.zsh", "a.nfo", "INFO.NFO"])(
    "真实类别为 other 的明确文本后缀仍可预览：%s", (name) => {
      expect(getPreviewKind(file(name, "other"))).toBe("text");
    },
  );

  it.each(["UNKNOWN", "payload", "README1", "README.old", "LICENSE.zip", "Makefile.backup", ".README"])(
    "不扩大到其他无后缀或相似名称：%s", (name) => {
      expect(getPreviewKind(file(name, "other"))).toBe("unsupported");
    },
  );

  it("明确文本名的目录仍不进入文件预览", () => {
    expect(getPreviewKind({ name: "README", category: "folder", kind: "dir" })).toBe("unsupported");
  });

  it.each(["a.mp3", "a.wav", "a.flac", "a.m4a", "a.aac", "a.ogg", "a.oga"])("音频：%s", (name) => {
    expect(getPreviewKind(file(name))).toBe("audio");
  });

  it("PDF 走 pdf（后端 category=doc 也不能当成 Office 二进制）", () => {
    expect(getPreviewKind(file("manual.pdf", "doc"))).toBe("pdf");
    expect(getPreviewKind(file("manual.pdf", "other"))).toBe("pdf");
  });

  it.each(["a.docx", "a.xlsx", "a.pptx", "a.doc", "a.xls", "a.ppt", "a.rtf", "a.odt", "a.ods", "a.odp", "a.docm", "a.xlsm", "a.pptm"])(
    "Office 文档进入独立解析器，不误当纯文本：%s",
    (name) => {
      expect(getPreviewKind(file(name, "doc"))).toBe("office");
      expect(getPreviewKind(file(name, "text"))).toBe("office");
      expect(isPreviewSupported(file(name, "doc"))).toBe(true);
    },
  );

  it.each(["a.xlsb", "a.zip", "a.7z", "a.exe", "a.dll"])(
    "二进制/未知格式不支持内嵌预览：%s",
    (name) => {
      expect(getPreviewKind(file(name, "doc"))).toBe("unsupported");
      expect(isPreviewSupported(file(name, "doc"))).toBe(false);
    },
  );

  it("扩展名未知时退回后端 category；目录永远不可预览", () => {
    expect(getPreviewKind(file("README", "text"))).toBe("text");
    expect(getPreviewKind(file("photo", "image"))).toBe("image");
    expect(getPreviewKind({ name: "sub", category: "folder", kind: "dir" })).toBe("unsupported");
    expect(getPreviewKind(null)).toBe("unsupported");
  });

  it("大小写扩展名归一", () => {
    expect(getPreviewKind(file("A.PNG"))).toBe("image");
    expect(getPreviewKind(file("B.Pdf"))).toBe("pdf");
  });
});

describe("getPreviewSizeLimit 上限口径", () => {
  it("图片：SVG 单独收紧，其余走原始字节上限", () => {
    expect(getPreviewSizeLimit("image", "svg")).toBe(SVG_MAX_BYTES);
    expect(getPreviewSizeLimit("image", "png")).toBe(IMAGE_MAX_BYTES);
  });

  it("PDF / 文本 / 流式媒体", () => {
    expect(getPreviewSizeLimit("pdf")).toBe(PDF_MAX_BYTES);
    expect(getPreviewSizeLimit("text")).toBe(TEXT_PREVIEW_BYTES);
    expect(getPreviewSizeLimit("office")).toBe(64 * 1024 * 1024);
    expect(getPreviewSizeLimit("video")).toBeNull();
    expect(getPreviewSizeLimit("audio")).toBeNull();
    expect(getPreviewSizeLimit("unsupported")).toBeNull();
  });
});

describe("语言标签与类型徽标", () => {
  it("常见语言有明确标签，未知扩展名回退大写", () => {
    expect(previewLanguage("ts")).toBe("TypeScript");
    expect(previewLanguage("rs")).toBe("Rust");
    expect(previewLanguage("md")).toBe("Markdown");
    expect(previewLanguage("foo")).toBe("FOO");
  });

  it("文本徽标显示语言，二进制显示扩展名", () => {
    expect(previewTypeLabel("text", "ts")).toBe("TypeScript");
    expect(previewTypeLabel("pdf", "pdf")).toBe("PDF");
    expect(previewTypeLabel("office", "docx")).toBe("DOCX");
  });

  it("纯文本不做关键字染色，代码类做", () => {
    expect(isCodeLike("txt")).toBe(false);
    expect(isCodeLike("log")).toBe(false);
    expect(isCodeLike("ts")).toBe(true);
    expect(isCodeLike("")).toBe(false);
  });

  it("extOf 把隐藏文件名当扩展名处理，空扩展名不算", () => {
    expect(extOf(".gitignore")).toBe("gitignore");
    expect(extOf("a.")).toBe("");
    expect(extOf("a.tar.gz")).toBe("gz");
  });
});

describe("结构化视图口径", () => {
  it("Markdown / CSV / TSV / JSON 的判定互不重叠", () => {
    expect(isMarkdownExt("md")).toBe(true);
    expect(isMarkdownExt("markdown")).toBe(true);
    expect(isDelimitedExt("csv")).toBe(true);
    expect(isDelimitedExt("tsv")).toBe(true);
    expect(isJsonExt("json")).toBe(true);

    expect(isDelimitedExt("md")).toBe(false);
    expect(isJsonExt("csv")).toBe(false);
    expect(isMarkdownExt("json")).toBe(false);
  });

  it("jsonc 故意不进气树形视图（允许注释，JSON.parse 必然失败）", () => {
    expect(isJsonExt("jsonc")).toBe(false);
    // 但类型判定仍是文本预览，源码视图照常可用。
    expect(getPreviewKind({ name: "a.jsonc", category: "text", kind: "file" })).toBe("text");
  });

  it("JSON5 仅走只读源码视图，不当成标准 JSON 树", () => {
    expect(isJsonExt("json5")).toBe(false);
    expect(isJsonExt("JSON5")).toBe(false);
    expect(getPreviewKind(file("settings.json5", "other"))).toBe("text");
    expect(previewLanguage("json5")).toBe("JSON5");
  });
});

describe("快速预览面板尺寸策略", () => {
  it("阅读型：Markdown / 普通文本 / 日志", () => {
    expect(previewPanelLayout("text", "md")).toBe("reading");
    expect(previewPanelLayout("text", "txt")).toBe("reading");
    expect(previewPanelLayout("text", "log")).toBe("reading");
  });

  it("工作型：源码 / JSON / CSV / 配置", () => {
    expect(previewPanelLayout("text", "ts")).toBe("work");
    expect(previewPanelLayout("text", "json")).toBe("work");
    expect(previewPanelLayout("text", "csv")).toBe("work");
    expect(previewPanelLayout("text", "yaml")).toBe("work");
  });

  it("媒体型：图片 / PDF / 视频 / 音频；不支持格式为紧凑信息面板", () => {
    for (const kind of ["image", "pdf", "video", "audio", "office"] as const) {
      expect(previewPanelLayout(kind, "")).toBe("media");
    }
    expect(previewPanelLayout("unsupported", "zip")).toBe("compact");
  });
});

describe("快速预览会话外壳策略（previewSessionLayout）", () => {
  it("多文件连续浏览：不管首个/当前文件是什么类型，都用通用 media 外壳", () => {
    expect(previewSessionLayout(2, file("a.docx"))).toBe("media");
    expect(previewSessionLayout(3, file("notes.md"))).toBe("media");
    expect(previewSessionLayout(84, file("doc.pdf"))).toBe("media");
  });

  it("单文件预览：沿用类型尺寸（阅读 / 工作 / 媒体 / 紧凑）", () => {
    expect(previewSessionLayout(1, file("notes.md"))).toBe("reading");
    expect(previewSessionLayout(1, file("a.ts"))).toBe("work");
    expect(previewSessionLayout(1, file("doc.pdf"))).toBe("media");
    expect(previewSessionLayout(1, file("a.docx"))).toBe("media");
    expect(previewSessionLayout(1, file("a.zip"))).toBe("compact");
  });

  it("没有可定位目标时不启用紧凑小窗（避免加载/定位失败塌陷）", () => {
    expect(previewSessionLayout(1, null)).toBe("media");
  });
});
