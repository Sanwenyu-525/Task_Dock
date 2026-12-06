export interface OfficePreviewText {
  text: string;
  truncated: boolean;
}

export function isRtfPreview(bytes: Uint8Array, ext: string): boolean {
  const format = ext.toLowerCase().replace(/^\./, "");
  return format === "rtf" || ((format === "doc" || format === "dot")
    && new TextDecoder().decode(bytes.subarray(0, 32)).trimStart().startsWith("{\\rtf"));
}

export async function readOfficePreviewText(
  bytes: Uint8Array, ext: string, signal: AbortSignal,
): Promise<OfficePreviewText> {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./officePreviewText.worker.ts", import.meta.url), { type: "module" });
  let cleanup = () => {};
  try {
    return await new Promise<OfficePreviewText>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      const deadline = setTimeout(() => reject(new DOMException("正文读取超时", "TimeoutError")), 30_000);
      signal.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<OfficePreviewText | { error: string }>) => {
        if ("error" in data) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = (event) => reject(new Error(event.message || "正文读取失败"));
      worker.onmessageerror = () => reject(new Error("未能接收文档正文"));
      cleanup = () => {
        clearTimeout(deadline);
        signal.removeEventListener("abort", abort);
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
      };
      const legacyAliases: Record<string, string> = { dot: "doc", xlt: "xls", pot: "ppt", pps: "ppt" };
      const normalized = ext.toLowerCase().replace(/^\./, "");
      const format = isRtfPreview(bytes, normalized) ? "rtf" : (legacyAliases[normalized] ?? normalized);
      // 子视图不转移/分离调用方无关的缓冲区内容。
      const input = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes : bytes.slice();
      signal.throwIfAborted();
      worker.postMessage({ bytes: input, ext: format }, [input.buffer]);
    });
  } finally {
    cleanup();
    worker.terminate();
  }
}
