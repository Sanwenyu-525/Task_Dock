// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOfficeRuntimeViewer } from "./officePreviewRuntime";
import {
  OFFICE_PREVIEW_MAX_BYTES, isLegacyOfficePreviewExt, isOfficePreviewExt,
  mountOfficePreview, officePreviewFailureKind, officePreviewFamily,
  type OfficePreviewPosition,
} from "./officePreview";

vi.mock("./officePreviewRuntime", () => ({ createOfficeRuntimeViewer: vi.fn() }));

const createViewer = vi.mocked(createOfficeRuntimeViewer);
const position: OfficePreviewPosition = { index: 0, total: 3, kind: "page", label: "1", layoutComplete: true };

function fakeViewer() {
  return {
    load: vi.fn(async (_input: ArrayBuffer) => {}),
    destroy: vi.fn(), resize: vi.fn(), goTo: vi.fn(async (_index: number) => {}),
    getPosition: vi.fn(() => ({ ...position })),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

beforeEach(() => { vi.clearAllMocks(); });

describe("Office 格式与错误归属", () => {
  it.each([
    ["doc", "docx"], ["DOCX", "docx"], [".docm", "docx"], ["dotm", "docx"], ["odt", "docx"], ["ott", "docx"],
    ["xls", "xlsx"], ["xlsx", "xlsx"], ["xlsm", "xlsx"], ["xltm", "xlsx"], ["ods", "xlsx"],
    ["ppt", "pptx"], ["pptx", "pptx"], ["pptm", "pptx"], ["pps", "pptx"], ["odp", "pptx"],
  ])("%s 路由到 %s", (ext, family) => {
    expect(isOfficePreviewExt(ext)).toBe(true);
    expect(officePreviewFamily(ext)).toBe(family);
  });

  it("RTF 使用正文预览；未知和二进制工作簿不冒充支持", () => {
    expect(isOfficePreviewExt("rtf")).toBe(true);
    expect(officePreviewFamily("rtf")).toBeNull();
    for (const ext of ["pdf", "key", "xlsb", "zip", "txt"]) expect(isOfficePreviewExt(ext)).toBe(false);
    expect(isLegacyOfficePreviewExt("DOC")).toBe(true);
    expect(isLegacyOfficePreviewExt("docx")).toBe(false);
  });

  it.each([
    [{ code: "ooxml-resource-limit" }, "limit"], [{ code: "ooxml-decoded-image-limit" }, "limit"],
    [{ code: "encrypted" }, "encrypted"], [{ code: "unsupported-content" }, "unsupported"],
    [{ code: "not-ooxml" }, "invalid"], [{ name: "TimeoutError" }, "timeout"],
    [{ code: "office-runtime-unavailable" }, "runtime"],
    [new Error("路径或正文都不用于错误归属"), "unknown"], [null, "unknown"],
  ])("按结构化字段归属错误", (error, kind) => expect(officePreviewFailureKind(error)).toBe(kind));
});

describe("Office 会话生命周期", () => {
  it("已取消、超限或不支持的输入不会创建 Viewer", async () => {
    const signal = AbortSignal.abort();
    const host = document.createElement("div");
    await expect(mountOfficePreview(host, new Uint8Array(1), "doc", { signal })).rejects.toMatchObject({ name: "AbortError" });
    await expect(mountOfficePreview(host, new Uint8Array(OFFICE_PREVIEW_MAX_BYTES + 1), "docx")).rejects.toMatchObject({ code: "office-input-limit" });
    await expect(mountOfficePreview(host, new Uint8Array(1), "rtf")).rejects.toMatchObject({ code: "unsupported-content" });
    expect(createViewer).not.toHaveBeenCalled();
  });

  it("模块加载期间取消，模块就绪后销毁且不读取文档", async () => {
    const pending = deferred<ReturnType<typeof fakeViewer>>();
    const viewer = fakeViewer();
    createViewer.mockReturnValueOnce(pending.promise);
    const controller = new AbortController();
    const mounted = mountOfficePreview(document.createElement("div"), new Uint8Array([1]), "doc", { signal: controller.signal });
    controller.abort();
    pending.resolve(viewer);
    await expect(mounted).rejects.toMatchObject({ name: "AbortError" });
    expect(viewer.load).not.toHaveBeenCalled();
    expect(viewer.destroy).toHaveBeenCalledTimes(1);
  });

  it("解析期间取消立即结束等待并销毁；迟到成功不发布状态", async () => {
    const pending = deferred<void>();
    const viewer = fakeViewer();
    viewer.load.mockReturnValueOnce(pending.promise);
    createViewer.mockResolvedValueOnce(viewer);
    const controller = new AbortController();
    const onPositionChange = vi.fn();
    const mounted = mountOfficePreview(document.createElement("div"), new Uint8Array([1]), "doc", {
      signal: controller.signal, onPositionChange,
    });
    await vi.waitFor(() => expect(viewer.load).toHaveBeenCalled());
    controller.abort();
    await expect(mounted).rejects.toMatchObject({ name: "AbortError" });
    pending.resolve();
    expect(viewer.destroy).toHaveBeenCalledTimes(1);
    expect(onPositionChange).not.toHaveBeenCalled();
  });

  it("旧版输入在 Worker 转移后仍完整保留，允许正文回退", async () => {
    const viewer = fakeViewer();
    viewer.load.mockImplementationOnce(async (input) => {
      structuredClone(input, { transfer: [input] });
      throw Object.assign(new Error("binary subset"), { code: "unsupported-content" });
    });
    createViewer.mockResolvedValueOnce(viewer);
    const bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]);
    await expect(mountOfficePreview(document.createElement("div"), bytes, "doc")).rejects.toMatchObject({ code: "unsupported-content" });
    expect(Array.from(bytes)).toEqual([0xd0, 0xcf, 0x11, 0xe0]);
    expect(viewer.destroy).toHaveBeenCalledTimes(1);
  });

  it("只把当前视图范围交给解析器，不泄漏同一缓冲区前后内容", async () => {
    const viewer = fakeViewer();
    createViewer.mockResolvedValueOnce(viewer);
    const bytes = new Uint8Array([99, 1, 2, 88]).subarray(1, 3);
    const session = await mountOfficePreview(document.createElement("div"), bytes, "docx");
    expect(Array.from(new Uint8Array(viewer.load.mock.calls[0][0]))).toEqual([1, 2]);
    session.destroy();
  });

  it("原错误原样抛出前完成清理，不丢失库错误码或 details", async () => {
    const viewer = fakeViewer();
    const error = { code: "unsupported-content", details: { reason: "source-subset" } };
    viewer.load.mockRejectedValueOnce(error);
    createViewer.mockResolvedValueOnce(viewer);
    await expect(mountOfficePreview(document.createElement("div"), new Uint8Array([1]), "doc")).rejects.toBe(error);
    expect(viewer.destroy).toHaveBeenCalledTimes(1);
  });

  it("导航钳制索引、关闭幂等；关闭后忽略迟到事件", async () => {
    const viewer = fakeViewer();
    createViewer.mockResolvedValueOnce(viewer);
    const onPositionChange = vi.fn(), onPartial = vi.fn(), onError = vi.fn();
    const session = await mountOfficePreview(document.createElement("div"), new Uint8Array([1]), "docx", { onPositionChange, onPartial, onError });
    const callbacks = createViewer.mock.calls[0][3];
    callbacks.onPartial();
    expect(onPartial).toHaveBeenCalledTimes(1);
    await session.goTo(100);
    expect(viewer.goTo).toHaveBeenLastCalledWith(2);
    await session.goTo(Number.NaN);
    expect(viewer.goTo).toHaveBeenLastCalledWith(0);
    session.resize();
    expect(viewer.resize).toHaveBeenCalledTimes(1);
    session.destroy();
    session.destroy();
    onPositionChange.mockClear();
    callbacks.onPositionChange(position);
    callbacks.onPartial();
    callbacks.onError(new Error("late"));
    session.resize();
    expect(onPositionChange).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onPartial).toHaveBeenCalledTimes(1);
    expect(viewer.destroy).toHaveBeenCalledTimes(1);
    expect(viewer.resize).toHaveBeenCalledTimes(1);
    await expect(session.goTo(1)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("渐进排版的后台错误停止会话并保留错误对象", async () => {
    const viewer = fakeViewer();
    createViewer.mockResolvedValueOnce(viewer);
    const onError = vi.fn();
    await mountOfficePreview(document.createElement("div"), new Uint8Array([1]), "docx", { onError });
    const error = { code: "ooxml-resource-limit" };
    createViewer.mock.calls[0][3].onError(error);
    expect(onError).toHaveBeenCalledWith(error);
    expect(viewer.destroy).toHaveBeenCalledTimes(1);
  });

  it("load 完成前的后台错误不会被 AbortError 覆盖", async () => {
    const pending = deferred<void>();
    const viewer = fakeViewer();
    viewer.load.mockReturnValueOnce(pending.promise);
    createViewer.mockResolvedValueOnce(viewer);
    const mounted = mountOfficePreview(document.createElement("div"), new Uint8Array([1]), "doc");
    await vi.waitFor(() => expect(viewer.load).toHaveBeenCalled());
    const error = { code: "unsupported-content", details: { reason: "source-subset" } };
    createViewer.mock.calls[0][3].onError(error);
    pending.resolve();
    await expect(mounted).rejects.toBe(error);
    expect(viewer.destroy).toHaveBeenCalledTimes(1);
  });
});
