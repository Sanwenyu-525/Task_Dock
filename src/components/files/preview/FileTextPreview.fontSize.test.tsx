/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./useTextPreview", () => ({
  useTextPreview: () => ({
    preview: { content: "第一行\n第二行", encoding: "UTF-8", size: 20, truncated: false },
    loading: false, error: null, retry: vi.fn(),
  }),
}));

import FileTextPreview from "./FileTextPreview";

afterEach(cleanup);

describe("预览共用字号控件", () => {
  it("仍从 12px 开始，滚轮保持指针下内容比例，按钮不重设滚动锚点", () => {
    render(<FileTextPreview path="D:\\文本.txt" name="文本.txt" size={20} />);
    const root = document.querySelector<HTMLElement>(".fw-preview-text")!;
    const scroll = document.querySelector<HTMLElement>(".fw-preview-text-scroll")!;
    expect(scroll.style.getPropertyValue("--fw-preview-font-size")).toBe("12px");
    Object.defineProperty(scroll, "scrollHeight", {
      configurable: true,
      get: () => scroll.style.getPropertyValue("--fw-preview-font-size") === "12px" ? 1000 : 1200,
    });
    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue({ top: 10 } as DOMRect);
    scroll.scrollTop = 100;
    expect(fireEvent.wheel(root, { deltaY: -100, ctrlKey: true, clientY: 60 })).toBe(false);
    expect(scroll.style.getPropertyValue("--fw-preview-font-size")).toBe("13px");
    expect(scroll.scrollTop).toBe(130);
    fireEvent.click(screen.getByRole("button", { name: "增大字号" }));
    expect(scroll.style.getPropertyValue("--fw-preview-font-size")).toBe("14px");
    expect(scroll.scrollTop).toBe(130);
  });
});
