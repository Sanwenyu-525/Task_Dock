import type { OfficePreviewText } from "./officePreviewText";

export const MAX_TEXT_LENGTH = 512 * 1024;
const SKIP_DESTINATIONS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "objdata", "datafield", "fldinst",
  "header", "headerl", "headerr", "headerf", "footer", "footerl", "footerr", "footerf", "filetbl",
  "listtable", "listoverridetable", "rsidtbl", "xmlnstbl", "latentstyles",
]);
const TEXT_CONTROLS: Record<string, string> = {
  par: "\n", line: "\n", tab: "\t", cell: "\t", row: "\n", page: "\n\n", sect: "\n\n",
  lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", bullet: "•", endash: "–", emdash: "—",
};
const CODE_PAGES: Record<number, string> = {
  0: "windows-1252", 936: "gbk", 950: "big5", 932: "shift_jis", 949: "euc-kr", 65001: "utf-8",
};
const letter = (byte: number) => (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122);
const digit = (byte: number) => byte >= 48 && byte <= 57;

function clipText(text: string): OfficePreviewText {
  const truncated = text.length > MAX_TEXT_LENGTH;
  let end = MAX_TEXT_LENGTH;
  if (truncated && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff
    && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end--;
  return { text: text.slice(0, end), truncated };
}

/** 仅提取正文；按 RTF 字节/token 语义跳过备用字符和二进制，不尝试还原富文本。 */
export function extractRtfText(bytes: Uint8Array): OfficePreviewText {
  let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while ([9, 10, 13, 32].includes(bytes[i])) i++;
  if (!new TextDecoder().decode(bytes.subarray(i, i + 6)).match(/^\{\\rtf\d/)) {
    throw new Error("文件缺少 RTF 标头");
  }
  let state = { uc: 1, skip: false, hidden: false, decoder: new TextDecoder("windows-1252") };
  const stack: typeof state[] = [];
  const parts: string[] = [];
  let pending: number[] = [], length = 0, fallback = 0;
  const append = (text: string) => {
    const clipped = text.slice(0, MAX_TEXT_LENGTH + 1 - length);
    if (clipped) { parts.push(clipped); length += clipped.length; }
  };
  const flush = (final = true) => {
    if (pending.length || final) append(state.decoder.decode(new Uint8Array(pending), { stream: !final }));
    pending = [];
  };
  const byteText = (byte: number) => {
    if (fallback > 0) { fallback--; return; }
    if (state.skip || state.hidden) return;
    pending.push(byte);
    if (pending.length >= 4096) flush(false);
  };

  while (i < bytes.length && length <= MAX_TEXT_LENGTH) {
    const byte = bytes[i++];
    if (byte === 123) {
      flush();
      if (stack.length >= 512) throw new Error("RTF 组嵌套超出预览上限");
      stack.push(state);
      state = { ...state };
      fallback = 0;
    } else if (byte === 125) {
      flush();
      const parent = stack.pop();
      if (!parent) throw new Error("RTF 组边界不匹配");
      state = parent;
      fallback = 0;
      if (!stack.length) break;
    } else if (byte === 92) {
      const symbol = bytes[i++];
      if (symbol === 39) {
        const hex = String.fromCharCode(...bytes.subarray(i, i + 2));
        if (!/^[\da-f]{2}$/i.test(hex)) throw new Error("RTF 十六进制字符不完整");
        i += 2;
        byteText(parseInt(hex, 16));
        continue;
      }
      if (symbol === 123 || symbol === 125 || symbol === 92) { byteText(symbol); continue; }
      flush();
      if (!letter(symbol)) {
        if (symbol === 42) state.skip = true;
        else if (fallback > 0) fallback--;
        else if (!state.skip && !state.hidden) {
          append(symbol === 126 ? "\u00a0" : symbol === 95 ? "\u2011" : symbol === 45 ? "\u00ad" : "");
        }
        continue;
      }
      const start = i - 1;
      while (letter(bytes[i])) i++;
      if (i - start > 32) throw new Error("RTF 控制字超出长度上限");
      const word = String.fromCharCode(...bytes.subarray(start, i));
      const sign = bytes[i] === 45 ? (i++, -1) : 1;
      const numberStart = i;
      while (digit(bytes[i])) i++;
      if (i - numberStart > 10) throw new Error("RTF 控制字参数超出上限");
      const value = i > numberStart ? sign * Number(String.fromCharCode(...bytes.subarray(numberStart, i))) : undefined;
      if (bytes[i] === 32) i++;
      if (word === "bin") {
        if (value === undefined || value < 0 || value > bytes.length - i) throw new Error("RTF 二进制数据不完整");
        i += value;
        if (fallback > 0) fallback--;
      } else if (SKIP_DESTINATIONS.has(word)) state.skip = true;
      else if (state.skip) continue;
      else if (word === "uc" && value !== undefined) {
        if (value < 0 || value > 32767) throw new Error("RTF Unicode 备用字符数无效");
        state.uc = value;
      } else if (word === "u" && value !== undefined) {
        if (value < -32768 || value > 65535) throw new Error("RTF Unicode 字符无效");
        if (!state.hidden) append(String.fromCharCode(value & 0xffff));
        fallback = state.uc;
      } else if (fallback > 0) fallback--;
      else if (word === "ansicpg" && value !== undefined) {
        state.decoder = new TextDecoder(CODE_PAGES[value] ?? `windows-${value}`);
      } else if (word === "v") state.hidden = value !== 0;
      else if (!state.hidden) append(TEXT_CONTROLS[word] ?? "");
    } else if (byte !== 10 && byte !== 13) byteText(byte);
  }
  flush();
  if (length <= MAX_TEXT_LENGTH && stack.length) throw new Error("RTF 组未闭合");
  const result = clipText(parts.join(""));
  return { ...result, text: result.text.trim() };
}

self.onmessage = async ({ data }: MessageEvent<{ bytes: Uint8Array; ext: string }>) => {
  try {
    if (data.ext === "rtf") {
      self.postMessage(extractRtfText(data.bytes));
    } else {
      const { default: init, WasmDocument } = await import("office-oxide-wasm/web");
      await init();
      const doc = new WasmDocument(data.bytes, data.ext);
      try {
        const text = doc.plainText();
        self.postMessage(clipText(text));
      } finally {
        doc.free();
      }
    }
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : String(cause) });
  }
};
