/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isRtfPreview, readOfficePreviewText } from "./officePreviewText";

class FakeWorker {
  static all: FakeWorker[] = [];
  static postFailure: Error | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage = vi.fn((_message: { bytes: Uint8Array; ext: string }, _transfer: Transferable[]) => {
    if (FakeWorker.postFailure) throw FakeWorker.postFailure;
  });
  terminate = vi.fn();
  constructor() { FakeWorker.all.push(this); }
}
const bytes = new TextEncoder().encode("{\\rtf1 test}");
const current = () => FakeWorker.all[FakeWorker.all.length - 1];

beforeEach(() => { FakeWorker.all = []; FakeWorker.postFailure = null; vi.stubGlobal("Worker", FakeWorker); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("正文预览路由与输入边界", () => {
  it("RTF 扩展名大小写、旧 Word 的 RTF 内容与 BOM 均可识别", () => {
    expect(isRtfPreview(bytes, ".DOC")).toBe(true);
    expect(isRtfPreview(bytes, "DOT")).toBe(true);
    expect(isRtfPreview(new Uint8Array(), ".RTF")).toBe(true);
    expect(isRtfPreview(new TextEncoder().encode("\ufeff{\\rtf1 text}"), "doc")).toBe(true);
    expect(isRtfPreview(bytes, "xls")).toBe(false);
    expect(isRtfPreview(new Uint8Array([0xd0, 0xcf]), "doc")).toBe(false);
  });

  it("旧 Word 的 RTF 标头可以出现在较长的前导空白之后，且必须含版本号", () => {
    const encoder = new TextEncoder();
    expect(isRtfPreview(encoder.encode("\ufeff" + " \r\n\t".repeat(12) + String.raw`{\rtf1 text}`), "doc")).toBe(true);
    expect(isRtfPreview(encoder.encode(String.raw`{\rtfoo text}`), "dot")).toBe(false);
  });

  it.each([[".DOT", "doc"], ["XLT", "xls"], ["pot", "ppt"], ["PPS", "ppt"], ["DOC", "doc"]])(
    "旧格式别名 %s 交给 %s 提取器", async (ext, expected) => {
      const input = new Uint8Array([0xd0, 0xcf]);
      const result = readOfficePreviewText(input, ext, new AbortController().signal);
      expect(current().postMessage).toHaveBeenCalledWith({ bytes: input, ext: expected }, [input.buffer]);
      current().onmessage?.(new MessageEvent("message", { data: { text: "body", truncated: false } }));
      await expect(result).resolves.toEqual({ text: "body", truncated: false });
      expect(current().terminate).toHaveBeenCalledTimes(1);
      expect(current().onmessage).toBeNull();
    },
  );

  it("子视图只传当前范围，避免分离调用方其余缓冲区", async () => {
    const backing = new Uint8Array([99, 1, 2, 88]);
    const result = readOfficePreviewText(backing.subarray(1, 3), "doc", new AbortController().signal);
    const data = current().postMessage.mock.calls[0][0];
    expect(Array.from(data.bytes)).toEqual([1, 2]);
    expect(data.bytes.buffer).not.toBe(backing.buffer);
    current().onmessage?.(new MessageEvent("message", { data: { text: "", truncated: false } }));
    await result;
  });
});

describe("正文 Worker 生命周期", () => {
  it("已取消时不创建 Worker；等待中取消会立即终止并移除超时", async () => {
    vi.useFakeTimers();
    await expect(readOfficePreviewText(bytes, "rtf", AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeWorker.all).toHaveLength(0);
    const controller = new AbortController();
    const result = readOfficePreviewText(bytes, "rtf", controller.signal);
    const settled = expect(result).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await settled;
    expect(current().terminate).toHaveBeenCalledTimes(1);
    expect(current().onmessage).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["error", "messageerror", "replyerror", "posterror"])("%s 失败都清理 Worker 和监听", async (kind) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    if (kind === "posterror") FakeWorker.postFailure = new Error("post failed");
    const result = readOfficePreviewText(bytes, "rtf", controller.signal);
    const worker = current();
    const rejected = expect(result).rejects.toBeInstanceOf(Error);
    if (kind === "error") worker.onerror?.(new ErrorEvent("error", { message: "worker failed" }));
    else if (kind === "messageerror") worker.onmessageerror?.();
    else if (kind === "replyerror") worker.onmessage?.(new MessageEvent("message", { data: { error: "broken" } }));
    await rejected;
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("超时具有 TimeoutError 归属且及时终止 Worker", async () => {
    vi.useFakeTimers();
    const result = readOfficePreviewText(bytes, "rtf", new AbortController().signal);
    const timedOut = expect(result).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(30_000);
    await timedOut;
    expect(current().terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
