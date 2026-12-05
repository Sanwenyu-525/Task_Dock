/**
 * @vitest-environment jsdom
 *
 * 图片预览拖拽平移接线：放大后拖动改变滚动位置；双击仍能切回适应窗口；
 * 拖拽之后的双击不再切换（movedRef 守卫）。
 *
 * jsdom 没有布局：`scrollWidth/clientWidth/scrollLeft` 用 getter 注入；
 * 指针事件按类型构造后补字段（与 `ImageLightbox.test.tsx` 的既有做法一致）。
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string) => key,
  }),
}));

vi.mock("../../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/bridge")>();
  return {
    ...actual,
    fsReadBinary: vi.fn(),
    fsPreviewImage: vi.fn(),
  };
});

import { fsReadBinary } from "../../../lib/bridge";
import FileImagePreview from "./FileImagePreview";

const binaryMock = vi.mocked(fsReadBinary);
const blobUrl = "blob:taskdock-pan-preview";
let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;

beforeEach(() => {
  binaryMock.mockReset();
  binaryMock.mockResolvedValue({
    path: "D:\\a\\big.png",
    size: 4096,
    truncated: false,
    mime: "image/png",
    base64: btoa("fake"),
  });
  createObjectURL = vi.fn(() => blobUrl);
  revokeObjectURL = vi.fn();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const viewport = () => document.querySelector<HTMLElement>(".fw-preview-image-viewport")!;
const scroll = { left: 0, top: 0 };

function defineMetric(el: HTMLElement, key: string, get: () => number, set?: (value: number) => void) {
  Object.defineProperty(el, key, { configurable: true, get, ...(set ? { set } : {}) });
}

/** 模拟 1200×800 的内容放在 400×300 的视口里。 */
function stubOverflow() {
  const el = viewport();
  scroll.left = 0;
  scroll.top = 0;
  defineMetric(el, "scrollWidth", () => 1200);
  defineMetric(el, "scrollHeight", () => 800);
  defineMetric(el, "clientWidth", () => 400);
  defineMetric(el, "clientHeight", () => 300);
  defineMetric(el, "scrollLeft", () => scroll.left, (value) => {
    scroll.left = value;
  });
  defineMetric(el, "scrollTop", () => scroll.top, (value) => {
    scroll.top = value;
  });
}

function pointer(type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientX: x, clientY: y, pointerId: 1, button: 0, pointerType: "mouse", isPrimary: true });
  viewport().dispatchEvent(event);
}

async function renderZoomed() {
  render(<FileImagePreview path="D:\\a\\big.png" name="big.png" size={4096} />);
  await screen.findByRole("img");
  fireEvent.click(screen.getByLabelText("fw.preview.zoomIn"));
  await waitFor(() => expect(viewport().dataset.fit).toBe("false"));
}

describe("FileImagePreview 拖拽平移", () => {
  it("放大后按住拖动：滚动位置按位移变化，结束时清理拖拽态", async () => {
    await renderZoomed();
    stubOverflow();

    pointer("pointerdown", 200, 200);
    expect(viewport().dataset.panning).toBe("true");

    pointer("pointermove", 150, 180);
    expect(scroll.left).toBe(50);
    expect(scroll.top).toBe(20);

    pointer("pointerup", 150, 180);
    expect(viewport().dataset.panning).toBeUndefined();
    expect(viewport().dataset.fit).toBe("false");
  });

  it("未拖拽的双击仍切回适应窗口", async () => {
    await renderZoomed();

    fireEvent.doubleClick(viewport());
    await waitFor(() => expect(viewport().dataset.fit).toBe("true"));
  });

  it("拖拽之后的双击不再切换适应状态", async () => {
    await renderZoomed();
    stubOverflow();

    pointer("pointerdown", 200, 200);
    pointer("pointermove", 120, 160);
    pointer("pointerup", 120, 160);

    fireEvent.doubleClick(viewport());
    expect(viewport().dataset.fit).toBe("false");
  });
});
