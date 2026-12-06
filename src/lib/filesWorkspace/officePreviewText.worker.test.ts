/** @vitest-environment jsdom */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { extractRtfText, MAX_TEXT_LENGTH } from "./officePreviewText.worker";

const wasm = vi.hoisted(() => ({ init: vi.fn(), plainText: vi.fn(), free: vi.fn(), create: vi.fn() }));
vi.mock("office-oxide-wasm/web", () => ({
  default: wasm.init,
  WasmDocument: class {
    constructor(bytes: Uint8Array, ext: string) { wasm.create(bytes, ext); }
    plainText() { return wasm.plainText(); }
    free() { wasm.free(); }
  },
}));

const bytes = (text: string) => new TextEncoder().encode(text);
const parse = (body: string) => extractRtfText(bytes(`{\\rtf1\\ansi ${body}}`));

describe("RTF 有界正文提取", () => {
  it.each([
    [String.raw`\uc0\u65B`, "AB"],
    [String.raw`\uc1\u65?B`, "AB"],
    [String.raw`\uc1\u65\'3fB`, "AB"],
    [String.raw`\uc2\u20320\'c4\'e3\u22909\'ba\'c3`, "你好"],
    [String.raw`\uc1 A{\uc0\u66C}\u68?E`, "ABCDE"],
    [String.raw`\uc0\u-10179\u-8704`, "😀"],
    [String.raw`\uc1\u123\{\u125\}\u92\\`, "{}\\"],
  ])("Unicode 与 fallback：%s", (body, text) => {
    expect(parse(body)).toEqual({ text, truncated: false });
  });

  it("中文 ANSI 连续十六进制与原始字节按 GBK 解码", () => {
    expect(parse(String.raw`\ansicpg936 \'c4\'e3\'ba\'c3`)).toEqual({ text: "你好", truncated: false });
    const prefix = bytes(String.raw`{\rtf1\ansi\ansicpg936 `);
    const input = new Uint8Array([...prefix, 0xc4, 0xe3, 0xba, 0xc3, 125]);
    expect(extractRtfText(input).text).toBe("你好");
    expect(parse(String.raw`\ansicpg950 \'a7\'41\'a6\'6e`).text).toBe("你好");
    expect(parse(String.raw`\ansicpg1252 caf\'e9`).text).toBe("café");
  });

  it("字体表、图片、隐藏目的组及字段指令不污染正文，保留字段结果", () => {
    const body = String.raw`\ansicpg65001 {\fonttbl{\f0 Font \\ \{name\};}}{\pict\pngblip 89504e470d0a}{\*\unknown SECRET{nested}}{\info{\title hidden}}正文 {\field{\*\fldinst HYPERLINK "https://example.com"}{\fldrslt 可见链接}}`;
    expect(parse(body).text).toBe("正文 可见链接");
    expect(parse(String.raw`start {\v hidden} end`).text).toBe("start  end");
  });

  it("bin 按字节数跳过，内容中的花括号和控制符不破坏目的组边界", () => {
    expect(parse("before{\\pict\\bin5 " + String.raw`}{\{}` + "}after").text).toBe("beforeafter");
    expect(parse(String.raw`before\bin4 {}\xafter`).text).toBe("beforeafter");
    const prefix = bytes(String.raw`{\rtf1\ansicpg65001 A\bin4 `);
    // UTF-8 中文为 3 字节；bin 长度不能按解码后的字符数计算。
    const input = new Uint8Array([...prefix, 0xe4, 0xb8, 0xad, 125, ...bytes("B}")]);
    expect(extractRtfText(input).text).toBe("AB");
  });

  it("分页、段落、表格分隔保留；pard 格式重置不凭空多一段", () => {
    expect(parse(String.raw`first\pard\par second\page third\line fourth\tab fifth\cell sixth\row last`).text)
      .toBe("first\nsecond\n\nthird\nfourth\tfifth\tsixth\nlast");
    expect(parse(String.raw`\uc0 \u65\par\u66`).text).toBe("A\nB");
  });

  it("大正文只输出预算内前缀，恰好达到上限不误报截断", () => {
    expect(parse("A".repeat(MAX_TEXT_LENGTH))).toEqual({ text: "A".repeat(MAX_TEXT_LENGTH), truncated: false });
    const result = parse("A".repeat(MAX_TEXT_LENGTH + 1));
    expect(result.text).toHaveLength(MAX_TEXT_LENGTH);
    expect(result.truncated).toBe(true);
    const surrogate = parse("A".repeat(MAX_TEXT_LENGTH - 1) + String.raw`\uc0\u-10179\u-8704`);
    expect(surrogate.text).toBe("A".repeat(MAX_TEXT_LENGTH - 1));
    expect(surrogate.truncated).toBe(true);
  });

  it("ANSI 多字节字符跨内部缓冲区边界不会被拆坏", () => {
    const prefix = bytes(String.raw`{\rtf1\ansicpg936 ` + "A".repeat(4095));
    const input = new Uint8Array([...prefix, 0xc4, 0xe3, 125]);
    expect(extractRtfText(input).text).toBe("A".repeat(4095) + "你");
  });

  it("空文档和 BOM 可读取；损坏 token、bin 与不闭合组明确失败", () => {
    expect(parse("")).toEqual({ text: "", truncated: false });
    expect(extractRtfText(bytes("\ufeff{\\rtf1 empty}")).text).toBe("empty");
    for (const source of ["not rtf", String.raw`{\rtf1\bin99 x}`, String.raw`{\rtf1\bin-1 x}`,
      String.raw`{\rtf1\'f}`, String.raw`{\rtf1\uc-1 x}`, String.raw`{\rtf1 text`]) {
      expect(() => extractRtfText(bytes(source))).toThrow();
    }
    expect(() => parse("{".repeat(513) + "}".repeat(513))).toThrow(/嵌套/);
  });
});

describe("正文 Worker 回复与 WASM 释放", () => {
  let post: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.clearAllMocks();
    wasm.init.mockResolvedValue(undefined);
    wasm.plainText.mockReturnValue("正文");
    post = vi.spyOn(self, "postMessage").mockImplementation(() => {});
  });
  afterEach(() => post.mockRestore());

  async function message(ext: string) {
    await self.onmessage?.(new MessageEvent("message", { data: { ext, bytes: bytes("{\\rtf1 RTF}") } }));
  }
  it("RTF 不加载 WASM，正文结构回复与旧格式一致", async () => {
    await message("rtf");
    expect(post).toHaveBeenCalledWith({ text: "RTF", truncated: false });
    expect(wasm.init).not.toHaveBeenCalled();
  });
  it("旧格式成功和提取失败都释放文档，错误发回调用端", async () => {
    await message("doc");
    expect(Array.from(wasm.create.mock.calls[0][0])).toEqual(Array.from(bytes("{\\rtf1 RTF}")));
    expect(wasm.create.mock.calls[0][1]).toBe("doc");
    expect(wasm.free).toHaveBeenCalledTimes(1);
    wasm.plainText.mockImplementationOnce(() => { throw new Error("broken document"); });
    await message("xls");
    expect(wasm.free).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith({ error: "broken document" });
  });
  it("WASM 初始化失败不会伪造文档或遗漏错误回复", async () => {
    wasm.init.mockRejectedValueOnce(new Error("wasm unavailable"));
    await message("ppt");
    expect(wasm.create).not.toHaveBeenCalled();
    expect(wasm.free).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith({ error: "wasm unavailable" });
  });
});
