//! 严格文本编解码与换行保留。编辑区使用 LF；未被编辑的原始换行逐个保留。

export type TextEncoding = "UTF-8" | "UTF-8 BOM" | "UTF-16 LE" | "UTF-16 BE";
export interface EditableText {
  raw: string;
  text: string;
  encoding: TextEncoding;
  newline: string;
  newlineLabel: string;
}
export interface TextEdit { from: number; to: number; insert: string }
export class TextEncodingError extends Error {
  constructor(readonly code: "encoding" | "binary", message: string) { super(message); }
}

export function bytesFromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  }
  return btoa(chunks.join(""));
}

export function decodeEditableText(bytes: Uint8Array): EditableText {
  let encoding: TextEncoding = "UTF-8";
  let offset = 0;
  let decoder = "utf-8";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = "UTF-8 BOM"; offset = 3;
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = "UTF-16 LE"; decoder = "utf-16le"; offset = 2;
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = "UTF-16 BE"; decoder = "utf-16be"; offset = 2;
  }
  let raw: string;
  try {
    raw = new TextDecoder(decoder, { fatal: true, ignoreBOM: true }).decode(bytes.subarray(offset));
  } catch {
    throw new TextEncodingError("encoding", "无法安全识别文本编码。请使用外部编辑器转换为 UTF-8 或带 BOM 的 UTF-16 后再编辑。");
  }
  if (raw.includes("\0")) throw new TextEncodingError("binary", "此文件含二进制内容，不能作为文本编辑。");
  const counts = new Map<string, number>();
  for (const match of raw.matchAll(/\r\n|\r|\n/g)) {
    counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
  }
  const newline = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "\n";
  const labels: Record<string, string> = { "\r\n": "CRLF", "\n": "LF", "\r": "CR" };
  return {
    raw, text: raw.replace(/\r\n|\r/g, "\n"), encoding, newline,
    newlineLabel: counts.size > 1 ? "mixed" : labels[newline],
  };
}

/** CodeMirror 的变化位置均指向本次变化前的 LF 文本；一次扫描映射原始位置。 */
export function applyTextEdits(model: EditableText, edits: readonly TextEdit[]): EditableText {
  if (edits.length === 0) return model;
  const positions = [...new Set(edits.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b);
  const offsets = new Map<number, number>();
  let rawOffset = 0;
  let normalizedOffset = 0;
  for (const position of positions) {
    while (normalizedOffset < position && rawOffset < model.raw.length) {
      if (model.raw[rawOffset] === "\r" && model.raw[rawOffset + 1] === "\n") rawOffset++;
      rawOffset++; normalizedOffset++;
    }
    offsets.set(position, rawOffset);
  }
  let raw = model.raw;
  for (const edit of [...edits].reverse()) {
    const insert = edit.insert.replace(/\r\n|\r|\n/g, model.newline);
    raw = raw.slice(0, offsets.get(edit.from)) + insert + raw.slice(offsets.get(edit.to));
  }
  return { ...model, raw, text: raw.replace(/\r\n|\r/g, "\n") };
}

export function encodeEditableText(model: EditableText): Uint8Array {
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(model.raw)) {
    throw new TextEncodingError("encoding", "文本含不完整的 Unicode 字符，请修正后再保存。");
  }
  if (model.encoding === "UTF-8" || model.encoding === "UTF-8 BOM") {
    const content = new TextEncoder().encode(model.raw);
    if (model.encoding === "UTF-8") return content;
    const result = new Uint8Array(content.length + 3);
    result.set([0xef, 0xbb, 0xbf]); result.set(content, 3);
    return result;
  }
  const result = new Uint8Array(2 + model.raw.length * 2);
  const littleEndian = model.encoding === "UTF-16 LE";
  result.set(littleEndian ? [0xff, 0xfe] : [0xfe, 0xff]);
  const view = new DataView(result.buffer);
  for (let index = 0; index < model.raw.length; index++) {
    view.setUint16(2 + index * 2, model.raw.charCodeAt(index), littleEndian);
  }
  return result;
}
