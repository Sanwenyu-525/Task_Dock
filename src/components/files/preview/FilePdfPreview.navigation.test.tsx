/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerOverlay, resetOverlayStack } from "../../../lib/overlayStack";

const mocks = vi.hoisted(() => ({
  fsReadBinary: vi.fn(),
  getDocument: vi.fn(),
  GlobalWorkerOptions: {},
}));
vi.mock("../../../lib/bridge", () => ({ fsReadBinary: mocks.fsReadBinary }));
vi.mock("pdfjs-dist", () => ({
  getDocument: mocks.getDocument,
  GlobalWorkerOptions: mocks.GlobalWorkerOptions,
}));
vi.mock("../../../hooks/useLocale", () => ({ useLocale: () => ({ t: (key: string) => key }) }));

import FilePdfPreview from "./FilePdfPreview";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function setupPdf(pages = 5, pendingRenders = new Map<number, Promise<void>>()) {
  const tasks: Array<{ page: number; cancel: ReturnType<typeof vi.fn> }> = [];
  const pageProxy = (page: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => {
      const task = { page, cancel: vi.fn(), promise: pendingRenders.get(page) ?? Promise.resolve() };
      tasks.push(task);
      return task;
    },
  });
  const getPage = vi.fn(async (page: number) => pageProxy(page));
  const loadingTask = {
    promise: Promise.resolve({ numPages: pages, getPage }),
    destroy: vi.fn(async () => undefined),
  };
  mocks.getDocument.mockReturnValue(loadingTask);
  return { getPage, tasks, loadingTask, pageProxy };
}

async function openPdf() {
  const view = render(<FilePdfPreview path="D:\\docs\\sample.pdf" name="sample.pdf" size={100} />);
  const input = await screen.findByRole("textbox", { name: "fw.preview.pdf.pageInput" }) as HTMLInputElement;
  const scroll = document.querySelector(".fw-preview-pdf-scroll") as HTMLElement;
  // ready 工具栏先于首帧渲染出现，不能只用「渲染提示不存在」判断首帧已完成。
  await waitFor(() => expect(scroll.querySelector("canvas")!.style.width).not.toBe(""));
  await waitFor(() => expect(screen.queryByText("fw.preview.pdf.rendering")).toBeNull());
  Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 600 });
  return { ...view, input, scroll };
}

const nextPage = () => screen.getByRole("button", { name: "fw.preview.pdf.nextPage" });
function jumpTo(input: HTMLInputElement, page: number) {
  fireEvent.change(input, { target: { value: String(page) } });
  fireEvent.keyDown(input, { key: "Enter" });
}
function overflow(scroll: HTMLElement, top: number) {
  Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 1500 });
  scroll.scrollTop = top;
}

/** jsdom 没有 PointerEvent，按既有手势测试约定补齐真实 handler 使用的字段。 */
function pointer(target: Element, type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientX: x, clientY: y, pointerId: 1, button: 0, buttons: 1, pointerType: "mouse", isPrimary: true });
  fireEvent(target, event);
}

function captureResizeObserver() {
  let notify = () => {};
  const observe = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { notify = callback; }
    observe = observe;
    disconnect() {}
  });
  return { notify: () => notify(), observe };
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  mocks.fsReadBinary.mockResolvedValue({ base64: btoa("%PDF"), size: 100, truncated: false });
});
afterEach(() => {
  cleanup();
  resetOverlayStack();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("PDF 内容级导航", () => {
  it.each(["pointerup", "pointercancel", "lostpointercapture"])("真实 canvas 拖拽平移滚动区域，%s 接线清除会话", async (endEvent) => {
    setupPdf();
    const { scroll } = await openPdf();
    const canvas = scroll.querySelector("canvas")!;
    overflow(scroll, 100);
    Object.defineProperty(scroll, "scrollWidth", { configurable: true, value: 1600 });
    scroll.scrollLeft = 100;
    const capture = vi.fn();
    Object.assign(scroll, { setPointerCapture: capture, hasPointerCapture: () => true, releasePointerCapture: vi.fn() });
    pointer(canvas, "pointerdown", 200, 200);
    expect(scroll.dataset.panning).toBe("true");
    expect(capture).toHaveBeenCalledWith(1);
    pointer(scroll, "pointermove", 160, 170);
    expect(scroll.scrollLeft).toBe(140);
    expect(scroll.scrollTop).toBe(130);
    pointer(scroll, endEvent, 160, 170);
    expect(scroll.dataset.panning).toBeUndefined();
    pointer(scroll, "pointermove", 120, 140);
    expect(scroll.scrollLeft).toBe(140);
    expect(scroll.scrollTop).toBe(130);
  });

  it("非画布滚动区和工具栏不启动拖拽，无溢出的画布保留正常点击", async () => {
    setupPdf();
    const { scroll } = await openPdf();
    const canvas = scroll.querySelector("canvas")!;
    const capture = vi.fn();
    Object.assign(scroll, { setPointerCapture: capture });
    pointer(canvas, "pointerdown", 200, 200);
    expect(scroll.dataset.panning).toBeUndefined();
    overflow(scroll, 100);
    pointer(scroll, "pointerdown", 200, 200);
    pointer(scroll, "pointermove", 150, 150);
    expect(scroll.dataset.panning).toBeUndefined();
    expect(scroll.scrollTop).toBe(100);
    pointer(screen.getByLabelText("fw.preview.pdf.fitWidth"), "pointerdown", 200, 200);
    expect(capture).not.toHaveBeenCalled();
  });

  it("横向滚动条改变clientHeight不重渲染；真实外框高度变化只渲染一次", async () => {
    const { getPage, tasks } = setupPdf();
    const resize = captureResizeObserver();
    const { scroll } = await openPdf();
    expect(resize.observe).toHaveBeenCalledWith(scroll);
    await waitFor(() => expect(tasks).toHaveLength(1));
    expect(getPage).toHaveBeenCalledTimes(1);
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 583 });
    await act(async () => resize.notify());
    expect(getPage).toHaveBeenCalledTimes(1);
    expect(tasks).toHaveLength(1);
    Object.defineProperty(scroll, "offsetHeight", { configurable: true, value: 640 });
    await act(async () => resize.notify());
    await waitFor(() => expect(tasks).toHaveLength(2));
    await act(async () => { resize.notify(); resize.notify(); });
    expect(getPage).toHaveBeenCalledTimes(2);
    expect(tasks).toHaveLength(2);
  });

  it("无溢出直接翻页；连续按键同步推进且在首末页钳制", async () => {
    const { getPage } = setupPdf(4);
    const { input } = await openPdf();
    fireEvent.keyDown(window, { key: "PageUp" });
    expect(input.value).toBe("1");
    act(() => {
      for (let i = 0; i < 5; i += 1) window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown" }));
    });
    expect(input.value).toBe("4");
    await waitFor(() => expect(getPage).toHaveBeenLastCalledWith(4));
    fireEvent.keyDown(window, { key: "PageUp" });
    expect(input.value).toBe("3");
  });

  it.each([
    { page: 1, top: 600, key: "PageUp", expectedTop: 48 },
    { page: 5, top: 0, key: "PageDown", expectedTop: 552 },
  ])("第$page页尚可滚动时 $key 只滚动不翻页", async ({ page, top, key, expectedTop }) => {
    const { getPage } = setupPdf();
    const { input, scroll } = await openPdf();
    jumpTo(input, page);
    await waitFor(() => expect(getPage).toHaveBeenLastCalledWith(page));
    overflow(scroll, top);
    fireEvent.keyDown(window, { key });
    expect(scroll.scrollTop).toBe(expectedTop);
    expect(input.value).toBe(String(page));
  });

  it("单页 PDF 仍可用 PageDown/PageUp 阅读纵向溢出", async () => {
    setupPdf(1);
    const { input, scroll } = await openPdf();
    overflow(scroll, 0);
    fireEvent.keyDown(window, { key: "PageDown" });
    expect(scroll.scrollTop).toBe(552);
    fireEvent.keyDown(window, { key: "PageUp" });
    expect(scroll.scrollTop).toBe(0);
    expect(input.value).toBe("1");
  });

  it("溢出时先滚到边界，下一次按键才翻页", async () => {
    const { getPage } = setupPdf();
    const { input, scroll } = await openPdf();
    overflow(scroll, 800);
    fireEvent.keyDown(window, { key: "PageDown" });
    expect(scroll.scrollTop).toBe(900);
    expect(input.value).toBe("1");
    fireEvent.keyDown(window, { key: "PageDown" });
    await waitFor(() => expect(getPage).toHaveBeenLastCalledWith(2));
    await waitFor(() => expect(scroll.scrollTop).toBe(0));
    fireEvent.keyDown(window, { key: "PageUp" });
    await waitFor(() => expect(getPage).toHaveBeenLastCalledWith(1));
  });

  it("页码草稿失焦提交后立即点击下一页，以提交后的页码推进", async () => {
    const { getPage } = setupPdf();
    const { input } = await openPdf();
    fireEvent.change(input, { target: { value: "3" } });
    act(() => {
      fireEvent.blur(input);
      nextPage().click();
    });
    expect(input.value).toBe("4");
    await waitFor(() => expect(getPage).toHaveBeenLastCalledWith(4));
  });

  it("自定义缩放不选中适应模式，翻页保持缩放，切换适应宽度恢复100%", async () => {
    setupPdf();
    const { input } = await openPdf();
    fireEvent.click(screen.getByLabelText("fw.preview.zoomIn"));
    expect(screen.getByText("125%")).toBeTruthy();
    expect(screen.getByLabelText("fw.preview.pdf.fitPage").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(nextPage());
    expect(input.value).toBe("2");
    expect(screen.getByText("125%")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("fw.preview.pdf.fitWidth"));
    expect(screen.getByText("100%")).toBeTruthy();
    expect(screen.getByLabelText("fw.preview.pdf.fitWidth").getAttribute("aria-pressed")).toBe("true");
  });

  it("旧渲染晚到不消费新页回顶标记，也不改写新页阅读位置", async () => {
    const second = deferred<void>();
    const third = deferred<void>();
    const { tasks } = setupPdf(5, new Map([[2, second.promise], [3, third.promise]]));
    const { scroll } = await openPdf();
    fireEvent.click(nextPage());
    await waitFor(() => expect(tasks.some((task) => task.page === 2)).toBe(true));
    fireEvent.click(nextPage());
    await waitFor(() => expect(tasks.some((task) => task.page === 3)).toBe(true));
    expect(tasks.find((task) => task.page === 2)?.cancel).toHaveBeenCalledOnce();
    scroll.scrollTop = 123;
    await act(async () => second.resolve());
    expect(scroll.scrollTop).toBe(123);
    expect(screen.getByText("fw.preview.pdf.rendering")).toBeTruthy();
    await act(async () => third.resolve());
    expect(scroll.scrollTop).toBe(0);
    scroll.scrollTop = 77;
    fireEvent.click(screen.getByLabelText("fw.preview.zoomIn"));
    await waitFor(() => expect(screen.queryByText("fw.preview.pdf.rendering")).toBeNull());
    expect(scroll.scrollTop).toBe(77);
  });

  it("旧 getPage 晚到不启动渲染，不覆盖当前页滚动", async () => {
    const { getPage, pageProxy, tasks } = setupPdf();
    const { scroll } = await openPdf();
    const second = deferred<ReturnType<typeof pageProxy>>();
    getPage.mockImplementation((page: number) => page === 2 ? second.promise : Promise.resolve(pageProxy(page)));
    fireEvent.click(nextPage());
    await waitFor(() => expect(getPage).toHaveBeenLastCalledWith(2));
    fireEvent.click(nextPage());
    await waitFor(() => expect(tasks.some((task) => task.page === 3)).toBe(true));
    await waitFor(() => expect(screen.queryByText("fw.preview.pdf.rendering")).toBeNull());
    scroll.scrollTop = 77;
    await act(async () => second.resolve(pageProxy(2)));
    expect(tasks.some((task) => task.page === 2)).toBe(false);
    expect(scroll.scrollTop).toBe(77);
  });

  it("关闭时取消未完成渲染并销毁文档，晚到结果不回写滚动", async () => {
    const second = deferred<void>();
    const { tasks, loadingTask } = setupPdf(5, new Map([[2, second.promise]]));
    const { unmount, scroll } = await openPdf();
    fireEvent.click(nextPage());
    await waitFor(() => expect(tasks.some((task) => task.page === 2)).toBe(true));
    scroll.scrollTop = 77;
    unmount();
    expect(tasks.find((task) => task.page === 2)?.cancel).toHaveBeenCalledOnce();
    expect(loadingTask.destroy).toHaveBeenCalledOnce();
    await act(async () => second.resolve());
    expect(scroll.scrollTop).toBe(77);
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])("输入法确认 Enter 不提交页码（%j）", async (composition) => {
    const { getPage } = setupPdf();
    const { input } = await openPdf();
    fireEvent.change(input, { target: { value: "3" } });
    expect(fireEvent.keyDown(input, { key: "Enter", ...composition })).toBe(true);
    expect(getPage).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("3");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(getPage).toHaveBeenLastCalledWith(3));
  });

  it.each([{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }])("全局翻页键保留组合输入和修饰键（%j）", async (options) => {
    setupPdf();
    const { input } = await openPdf();
    fireEvent.keyDown(window, { key: "PageDown", ...options });
    expect(input.value).toBe("1");
  });

  it("更高层确认框存在时不翻页，关闭上层后恢复", async () => {
    setupPdf();
    const { input } = await openPdf();
    const root = document.createElement("div");
    document.body.append(root);
    const release = registerOverlay({ kind: "dialog", root, onEscape: vi.fn() });
    fireEvent.keyDown(window, { key: "PageDown" });
    expect(input.value).toBe("1");
    release();
    root.remove();
    fireEvent.keyDown(window, { key: "PageDown" });
    expect(input.value).toBe("2");
  });
});
