import { describe, expect, it } from "vitest";
import { applyTextEdits, bytesFromBase64, bytesToBase64, decodeEditableText, encodeEditableText } from "./textEncoding";

describe("文件编辑器文本编码与换行", () => {
  it("UTF-8 中文、emoji、混合换行往返保持所有字节", () => {
    const bytes = new TextEncoder().encode("中文😀\r\n第二行\n第三行\r末行");
    const model = decodeEditableText(bytes);
    expect(model.text).toBe("中文😀\n第二行\n第三行\n末行");
    expect(model.newlineLabel).toBe("mixed");
    expect(encodeEditableText(model)).toEqual(bytes);
  });

  it.each(["UTF-8 BOM", "UTF-16 LE", "UTF-16 BE"] as const)("%s 保留 BOM、中文和 CRLF", (encoding) => {
    const original = { ...decodeEditableText(new TextEncoder().encode("你好😀\r\n下一行\r\n")), encoding };
    const bytes = encodeEditableText(original);
    const decoded = decodeEditableText(bytes);
    expect(decoded.encoding).toBe(encoding);
    expect(decoded.raw).toBe(original.raw);
    expect(encodeEditableText(decoded)).toEqual(bytes);
  });

  it("多处编辑只替换相应字节位置，不改动其他行的换行", () => {
    const model = decodeEditableText(new TextEncoder().encode("一\r\n二\n三\r四"));
    const next = applyTextEdits(model, [{ from: 0, to: 1, insert: "壹" }, { from: 4, to: 5, insert: "叁" }]);
    expect(next.raw).toBe("壹\r\n二\n叁\r四");
    expect(next.text).toBe("壹\n二\n叁\n四");
  });

  it("新增换行采用原文件主要格式，删除换行不残留 CR", () => {
    const model = decodeEditableText(new TextEncoder().encode("一\r\n二\r\n三"));
    const next = applyTextEdits(model, [{ from: 1, to: 2, insert: "" }, { from: 5, to: 5, insert: "\n末行" }]);
    expect(next.raw).toBe("一二\r\n三\r\n末行");
  });

  it("拒绝损坏 UTF-8、损坏 UTF-16 和二进制，绝不有损替换", () => {
    for (const bytes of [new Uint8Array([0xe4, 0xb8]), new Uint8Array([0xff, 0xfe, 0x00]), new Uint8Array([65, 0, 66])]) {
      expect(() => decodeEditableText(bytes)).toThrow();
    }
  });

  it("完整二进制 Base64 往返支持大于函数参数上限的文件", () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => index % 256);
    expect(bytesFromBase64(bytesToBase64(bytes))).toEqual(bytes);
  });
});
