/**
 * 通用拖入前端契约：类型窄化、落点可用性判定、事件载荷解析。
 *
 * 这里只测**纯函数**：不伪造原生事件，也不假设任何来源（浏览器/资源管理器/
 * 截图工具）一定会提供某种格式。判定错了会直接导致「链接被当成文件写进目录」
 * 或「网页图片被静默丢弃」，所以每条分支都要钉死。
 */

import { describe, expect, it } from "vitest";
import {
  DIRECTORY_REJECT_MESSAGE,
  canDropToDirectory,
  fileUrlOf,
  formatsLabel,
  imageUrlOf,
  labelOf,
  normalizePayloadView,
  parseProbe,
  payloadCount,
  probeFromPaths,
  type DragPayloadView,
  type DragProbe,
} from "./dragPayload";

describe("labelOf：类型 → 人类可读标签", () => {
  it("已知类型各有稳定标签", () => {
    expect(labelOf("local-files")).toBe("files");
    expect(labelOf("virtual-files")).toBe("virtual");
    expect(labelOf("image")).toBe("image");
    expect(labelOf("url")).toBe("link");
    expect(labelOf("text")).toBe("text");
    // HTML 在提示层面等同文本：都只承诺「暂存文本」。
    expect(labelOf("html")).toBe("text");
    expect(labelOf("mixed")).toBe("mixed");
  });

  it("未知/空类型一律归为未识别，不猜成文件", () => {
    expect(labelOf("unsupported")).toBe("unsupported");
    expect(labelOf("")).toBe("unsupported");
    expect(labelOf("CF_FILECONTENTS")).toBe("unsupported");
  });
});

describe("canDropToDirectory：只有会变成真实文件的类型可以投递到目录", () => {
  const view = (kind: string, parts?: { kind: string; count: number; label: string }[]) =>
    ({ kind, parts }) as unknown as DragPayloadView;

  it("本地文件 / 虚拟文件 / 图片字节可投递", () => {
    expect(canDropToDirectory(view("local-files"))).toBe(true);
    expect(canDropToDirectory(view("virtual-files"))).toBe(true);
    expect(canDropToDirectory(view("image"))).toBe(true);
  });

  it("链接 / 文本 / HTML / 未识别一律拒绝（不做隐式转换）", () => {
    expect(canDropToDirectory(view("url"))).toBe(false);
    expect(canDropToDirectory(view("text"))).toBe(false);
    expect(canDropToDirectory(view("html"))).toBe(false);
    expect(canDropToDirectory(view("unsupported"))).toBe(false);
  });

  it("混合内容：只要含文件类就能投递，纯文本混合则不能", () => {
    expect(
      canDropToDirectory(
        view("mixed", [
          { kind: "local-files", count: 1, label: "1 个本地文件" },
          { kind: "text", count: 1, label: "1 段文本" },
        ]),
      ),
    ).toBe(true);
    expect(
      canDropToDirectory(
        view("mixed", [{ kind: "virtual-files", count: 2, label: "2 个虚拟文件" }]),
      ),
    ).toBe(true);
    expect(
      canDropToDirectory(
        view("mixed", [
          { kind: "url", count: 1, label: "1 个链接" },
          { kind: "text", count: 1, label: "1 段文本" },
        ]),
      ),
    ).toBe(false);
    // 后端字段缺失时按「不可投递」处理：宁可拒绝，也不写错东西。
    expect(canDropToDirectory(view("mixed", undefined))).toBe(false);
  });

  it("拒绝文案与后端一致（不含任何来源内容）", () => {
    expect(DIRECTORY_REJECT_MESSAGE).toBe("此内容不能直接投递到文件夹");
  });
});

describe("probeFromPaths：桥未安装时的降级探测", () => {
  it("有路径即可暂存、可投递", () => {
    const probe = probeFromPaths(["C:\\a.png"]);
    expect(probe).toMatchObject({
      kind: "local-files",
      count: 1,
      canShelf: true,
      canDirectory: true,
      formats: [],
    });
  });

  it("空路径不伪装成可投递", () => {
    const probe = probeFromPaths([]);
    expect(probe.kind).toBe("unsupported");
    expect(probe.canShelf).toBe(false);
    expect(probe.canDirectory).toBe(false);
  });
});

describe("parseProbe：异常载荷必须退化为「不可投递」", () => {
  const valid: DragProbe = {
    kind: "image",
    count: 2,
    canShelf: true,
    canDirectory: true,
    formats: ["PNG", "CF_HDROP"],
  };

  it("正常载荷原样解析", () => {
    expect(parseProbe(valid)).toEqual(valid);
  });

  it("非对象/缺少 kind 返回 null（调用方据此沿用默认提示）", () => {
    expect(parseProbe(null)).toBeNull();
    expect(parseProbe(undefined)).toBeNull();
    expect(parseProbe("image")).toBeNull();
    expect(parseProbe({ count: 1 })).toBeNull();
    expect(parseProbe({ kind: 42 })).toBeNull();
  });

  it("布尔必须是真正的 true：字符串 \"true\" 不算可投递", () => {
    const probe = parseProbe({ kind: "url", canShelf: "true", canDirectory: 1 });
    expect(probe).toMatchObject({ kind: "url", canShelf: false, canDirectory: false });
  });

  it("字段越界被收敛：负数条数归零、格式名只保留字符串且最多 8 项", () => {
    const probe = parseProbe({
      kind: "mixed",
      count: -3,
      canShelf: true,
      canDirectory: false,
      formats: ["A", "B", 7, null, "C", "D", "E", "F", "G", "H", "I", "J"],
    });
    expect(probe?.count).toBe(0);
    expect(probe?.formats).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);
  });
});

describe("payloadCount / formatsLabel", () => {
  const item = { name: "a.png", size: 10, itemKind: "image" };

  it("文件类与图片按条数，混合按分项求和，单条类型为 1", () => {
    expect(
      payloadCount({ kind: "local-files", paths: ["C:\\a"], count: 3 }),
    ).toBe(3);
    expect(payloadCount({ kind: "image", items: [item], count: 2 })).toBe(2);
    expect(
      payloadCount({
        kind: "mixed",
        parts: [
          { kind: "image", count: 2, label: "2 张图片" },
          { kind: "text", count: 1, label: "1 段文本" },
        ],
      }),
    ).toBe(3);
    expect(payloadCount({ kind: "url", url: "https://example.com", isImage: false })).toBe(1);
    expect(payloadCount({ kind: "text", textPreview: "hi", chars: 2 })).toBe(1);
  });

  it("格式名只用于诊断展示：空探测结果为空白串", () => {
    const probe: DragProbe = {
      kind: "image",
      count: 1,
      canShelf: true,
      canDirectory: true,
      formats: ["PNG", "CF_HDROP"],
    };
    expect(formatsLabel(null)).toBe("");
    expect(formatsLabel({ ...probe, formats: [] })).toBe("");
    expect(formatsLabel(probe)).toBe("PNG · CF_HDROP");
  });
});

describe("imageUrlOf：只取「确实是图片本体」的网页地址", () => {
  it("url.isImage 直接给地址；普通链接不给", () => {
    expect(
      imageUrlOf({
        kind: "url",
        url: "https://files.example/file-abc?se=1",
        isImage: true,
      }),
    ).toBe("https://files.example/file-abc?se=1");
    expect(
      imageUrlOf({ kind: "url", url: "https://example.com/a", isImage: false }),
    ).toBeNull();
  });

  it("HTML 只有没有正文时才用 imageUrl（带正文的选区不是图片本体）", () => {
    expect(
      imageUrlOf({
        kind: "html",
        textPreview: "   ",
        hadImage: true,
        imageUrl: "https://cdn.example/a.webp",
      }),
    ).toBe("https://cdn.example/a.webp");
    expect(
      imageUrlOf({
        kind: "html",
        textPreview: "一段选中的正文",
        hadImage: true,
        imageUrl: "https://cdn.example/a.webp",
      }),
    ).toBeNull();
    expect(
      imageUrlOf({ kind: "html", textPreview: "", hadImage: false }),
    ).toBeNull();
  });

  it("文本 / 未识别 / 本地文件不产生下载地址", () => {
    expect(imageUrlOf({ kind: "text", textPreview: "x", chars: 1 })).toBeNull();
    expect(
      imageUrlOf({
        kind: "unsupported",
        formats: [],
        reason: "x",
        code: "DRAG_FORMAT_UNSUPPORTED",
      }),
    ).toBeNull();
    expect(imageUrlOf({ kind: "local-files", paths: [], count: 0 })).toBeNull();
  });
});

describe("normalizePayloadView：兼容旧后端的 snake_case 字段", () => {
  it("url.is_image → isImage，否则前端永远读不到图片语义", () => {
    const raw = {
      kind: "url",
      url: "https://files.oaiusercontent.com/file-abc?se=1",
      is_image: true,
    } as unknown as DragPayloadView;
    const v = normalizePayloadView(raw);
    expect(v.kind).toBe("url");
    if (v.kind === "url") expect(v.isImage).toBe(true);
    expect(imageUrlOf(v)).toBe("https://files.oaiusercontent.com/file-abc?se=1");
  });

  it("html 的 text_preview / had_image / image_url 一并归一化", () => {
    const v = normalizePayloadView({
      kind: "html",
      text_preview: "",
      had_image: true,
      image_url: "https://cdn.example/a.webp",
    } as unknown as DragPayloadView);
    expect(v.kind).toBe("html");
    if (v.kind === "html") {
      expect(v.textPreview).toBe("");
      expect(v.hadImage).toBe(true);
      expect(v.imageUrl).toBe("https://cdn.example/a.webp");
    }
    expect(imageUrlOf(v)).toBe("https://cdn.example/a.webp");
  });

  it("已是 camelCase 的载荷原样返回（不改写、不丢字段）", () => {
    const payload: DragPayloadView = {
      kind: "url",
      url: "https://x/a",
      isImage: false,
      isFile: false,
    };
    expect(normalizePayloadView(payload)).toBe(payload);
  });

  it("旧后端的 is_file 也归一化（否则文件链接永远无法下载）", () => {
    const v = normalizePayloadView({
      kind: "url",
      url: "https://x/report.pdf",
      is_image: false,
      is_file: true,
    } as unknown as DragPayloadView);
    expect(v.kind).toBe("url");
    if (v.kind === "url") expect(v.isFile).toBe(true);
    expect(fileUrlOf(v)).toBe("https://x/report.pdf");
  });
});

describe("fileUrlOf：只取「明确是文件」的网页地址", () => {
  it("isFile 为真才给地址；图片走图片下载器", () => {
    expect(
      fileUrlOf({
        kind: "url",
        url: "https://x/report.pdf?token=1",
        isImage: false,
        isFile: true,
      }),
    ).toBe("https://x/report.pdf?token=1");
    // 图片：交给图像下载器（按魔数决定扩展名），文件下载器不接手。
    expect(
      fileUrlOf({
        kind: "url",
        url: "https://files.oaiusercontent.com/file-abc",
        isImage: true,
        isFile: false,
      }),
    ).toBeNull();
    // 普通链接：不隐式下载。
    expect(
      fileUrlOf({ kind: "url", url: "https://example.com/article", isImage: false, isFile: false }),
    ).toBeNull();
    // 旧载荷没有 isFile 字段：视为不可下载，绝不猜。
    expect(
      fileUrlOf({ kind: "url", url: "https://x/a.pdf", isImage: false } as DragPayloadView),
    ).toBeNull();
  });

  it("文本 / HTML / 本地文件不产生文件下载地址", () => {
    expect(fileUrlOf({ kind: "text", textPreview: "x", chars: 1 })).toBeNull();
    expect(
      fileUrlOf({
        kind: "html",
        textPreview: "",
        hadImage: false,
        imageUrl: "https://x/a.pdf",
      }),
    ).toBeNull();
    expect(fileUrlOf({ kind: "local-files", paths: [], count: 0 })).toBeNull();
  });
});
