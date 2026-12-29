/**
 * @vitest-environment jsdom
 */
//! 章节切换下拉：分组渲染、当前章高亮打勾、键盘导航、选中回调、外部点击关闭。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import switcherCss from "./manuscriptChapterSwitcher.css?raw";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ManuscriptChapterSwitcher,
  type ChapterSwitcherGroup,
} from "./ManuscriptChapterSwitcher";
import type { NovelChapterSummary } from "./types";

function makeChapter(
  id: string,
  title: string,
  volumeId: string | null,
  wordCount: number,
  sortOrder: number,
): NovelChapterSummary {
  return {
    id,
    projectId: "p1",
    volumeId,
    title,
    wordCount,
    sortOrder,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    contentSha256: null,
  };
}

const groups: ChapterSwitcherGroup[] = [
  {
    volumeId: "v1",
    title: "第一卷",
    rows: [
      makeChapter("c1", "第一章", "v1", 1200, 1),
      makeChapter("c2", "第二章", "v1", 900, 2),
    ],
  },
  {
    volumeId: "v2",
    title: "第二卷",
    rows: [makeChapter("c3", "第三章", "v2", 1500, 1)],
  },
  {
    volumeId: null,
    title: "未分卷",
    rows: [makeChapter("c4", "番外", null, 300, 1)],
  },
];

function renderSwitcher(selectedId: string | null, onSelect = vi.fn()) {
  return render(
    <ManuscriptChapterSwitcher
      selectedId={selectedId}
      groups={groups}
      triggerLabel="第 1 章 · 第一章"
      onSelect={onSelect}
    />,
  );
}

afterEach(() => cleanup());

describe("ManuscriptChapterSwitcher", () => {
  it("触发器带正确的列表盒可访问属性，菜单初始收起", () => {
    renderSwitcher("c1");
    const trigger = screen.getByRole("button", { name: "切换章节" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBeTruthy();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("点击触发器展开分组菜单，当前章带选中态与打勾", () => {
    renderSwitcher("c1");
    fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(screen.getByText("第一卷")).toBeTruthy();
    expect(screen.getByText("第二卷")).toBeTruthy();

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(4);
    const current = screen.getByRole("option", { name: /第一章/ });
    expect(current.getAttribute("aria-selected")).toBe("true");
    expect(current.querySelector(".msx-switcher-check svg")).toBeTruthy();
    const other = screen.getByRole("option", { name: /第二章/ });
    expect(other.getAttribute("aria-selected")).toBe("false");
  });

  it("在正文滚动容器之外使用公共浮层锚定，列表滚动本身不会关闭或移动正文", () => {
    const wrapper = renderSwitcher("c1");
    const trigger = screen.getByRole("button", { name: "切换章节" });
    fireEvent.click(trigger);
    const menu = screen.getByRole("listbox");
    const host = menu.closest(".ui-popover-host") as HTMLElement;
    expect(host).toBeTruthy();
    expect(host.style.position).toBe("fixed");
    expect(wrapper.container.contains(menu)).toBe(false);
    expect(document.body.contains(menu)).toBe(true);
    fireEvent.scroll(menu);
    expect(screen.getByRole("listbox")).toBe(menu);
    fireEvent.scroll(wrapper.container);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("打开及键盘导航仅滚动列表，不调用会滚动外层正文的 scrollIntoView", () => {
    const scroll = vi.fn();
    const prior = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    try {
      renderSwitcher("c4");
      fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
      const menu = screen.getByRole("listbox");
      fireEvent.keyDown(menu, { key: "Home" });
      expect(document.activeElement).toBe(screen.getByRole("option", { name: /第一章/ }));
      expect(scroll).not.toHaveBeenCalled();
    } finally {
      if (prior) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", prior);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("点击选项调用 onSelect 并关闭菜单", () => {
    const onSelect = vi.fn();
    renderSwitcher("c1", onSelect);
    fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
    fireEvent.click(screen.getByRole("option", { name: /第三章/ }));
    expect(onSelect).toHaveBeenCalledWith("c3");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("键盘：方向键下移、Enter 选中当前章", () => {
    const onSelect = vi.fn();
    renderSwitcher("c1", onSelect);
    const trigger = screen.getByRole("button", { name: "切换章节" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeTruthy();

    // 当前章从 c1 起始，下移一格到 c2。
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("c2");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("目录在菜单打开时重排，Enter 仍选择键盘原先指向的章节", () => {
    const onSelect = vi.fn();
    const host = renderSwitcher("c1", onSelect);
    fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    const second = screen.getByRole("option", { name: /第二章/ });
    expect(document.activeElement).toBe(second);
    const reordered = [{ ...groups[0], rows: [...groups[0].rows].reverse() }, ...groups.slice(1)];
    host.rerender(<ManuscriptChapterSwitcher selectedId="c1" groups={reordered} triggerLabel="第一章" onSelect={onSelect} />);
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("c2");
  });

  it("当前键盘候选从活动目录删除时收起并回焦，不替用户选别章", () => {
    const onSelect = vi.fn();
    const host = renderSwitcher("c1", onSelect);
    const trigger = screen.getByRole("button", { name: "切换章节" });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    const remaining = [{ ...groups[0], rows: groups[0].rows.slice(0, 1) }, ...groups.slice(1)];
    host.rerender(<ManuscriptChapterSwitcher selectedId="c1" groups={remaining} triggerLabel="第一章" onSelect={onSelect} />);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("Esc 关闭菜单并把焦点还给触发器", () => {
    renderSwitcher("c1");
    const trigger = screen.getByRole("button", { name: "切换章节" });
    fireEvent.click(trigger);
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("点击外部区域关闭菜单", () => {
    renderSwitcher("c1");
    fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

it("门户内 Tab/Shift+Tab 收起菜单，从标题按钮的原DOM位置继续导航，不选中其他章节", async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  render(<>
    <button type="button">前一个工具</button>
    <ManuscriptChapterSwitcher selectedId="c1" groups={groups} triggerLabel="第一章" onSelect={onSelect} />
    <button type="button">后一个工具</button>
  </>);
  const trigger = screen.getByRole("button", { name: "切换章节" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("option", { name: /第一章/ }));
  await user.tab();
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "后一个工具" }));

  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  expect(screen.getByRole("listbox")).toBeTruthy();
  await user.tab({ shift: true });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "前一个工具" }));
  expect(onSelect).not.toHaveBeenCalled();
});

it("菜单焦点被程序化转到外部控件时关闭、不抢走新焦点", () => {
  const onSelect = vi.fn();
  render(<>
    <ManuscriptChapterSwitcher selectedId="c1" groups={groups} triggerLabel="第一章" onSelect={onSelect} />
    <button type="button">其他操作</button>
  </>);
  fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
  expect(screen.getByRole("listbox")).toBeTruthy();
  const outside = screen.getByRole("button", { name: "其他操作" });
  act(() => outside.focus());
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(outside);
  expect(onSelect).not.toHaveBeenCalled();
});

it("外部切章/抽屉禁用使旧标题菜单立即退场，复用时只能选择当前有效目录", () => {
  const onSelect = vi.fn();
  const view = renderSwitcher("c1", onSelect);
  const button = () => screen.getByRole("button", { name: "切换章节" }) as HTMLButtonElement;
  fireEvent.click(button());
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
  const staleOption = screen.getByRole("option", { name: /第二章/ });
  view.rerender(<ManuscriptChapterSwitcher selectedId="c3" groups={groups} triggerLabel="第三章" onSelect={onSelect} />);
  expect(button().getAttribute("aria-description")).toBe("第三章");
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.click(staleOption);
  expect(onSelect).not.toHaveBeenCalled();

  fireEvent.click(button());
  expect(screen.getByRole("option", { name: /第三章/ }).getAttribute("aria-selected")).toBe("true");
  view.rerender(<ManuscriptChapterSwitcher selectedId="c3" groups={groups} triggerLabel="第三章" disabled onSelect={onSelect} />);
  expect(button().disabled).toBe(true);
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.keyDown(button(), { key: "ArrowDown" });
  expect(screen.queryByRole("listbox")).toBeNull();
  view.rerender(<ManuscriptChapterSwitcher selectedId="c3" groups={groups} triggerLabel="第三章" onSelect={onSelect} />);
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.click(button());
  fireEvent.click(screen.getByRole("option", { name: /第二章/ }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("c2");
});

it("空目录不制造无内容的列表；连续点击同一打开会话只接受一次选择", () => {
  const onSelect = vi.fn();
  const view = render(<ManuscriptChapterSwitcher selectedId={null} groups={[]} triggerLabel="切换章节" onSelect={onSelect} />);
  const trigger = () => screen.getByRole("button", { name: "切换章节" }) as HTMLButtonElement;
  expect(trigger().disabled).toBe(true);
  fireEvent.keyDown(trigger(), { key: "Enter" });
  expect(screen.queryByRole("listbox")).toBeNull();
  view.rerender(<ManuscriptChapterSwitcher selectedId="c1" groups={groups} triggerLabel="第一章" onSelect={onSelect} />);
  fireEvent.click(trigger());
  const option = screen.getByRole("option", { name: /第三章/ });
  act(() => { fireEvent.click(option); fireEvent.click(option); });
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("c3");
});

it("真实样式规则允许窄标题收缩，键盘焦点环不依赖选中状态", () => {
  const view = render(<><style>{switcherCss}</style>
    <ManuscriptChapterSwitcher selectedId="c1" groups={groups} triggerLabel={"特别长的章节标题".repeat(40)} onSelect={vi.fn()} />
  </>);
  const style = view.container.querySelector("style")!;
  const rules = Array.from(style.sheet!.cssRules) as CSSStyleRule[];
  const triggerRule = rules.find(rule => rule.selectorText === ".msx-switcher-trigger")!;
  expect(triggerRule.style.getPropertyValue("min-width")).toMatch(/^0(?:px)?$/);
  expect(triggerRule.style.getPropertyValue("max-width").replace(/\s/g, "")).toBe("min(100%,280px)");
  const ring = rules.find(rule => rule.selectorText?.includes(".msx-switcher-option:focus-visible"))!;
  expect(ring.style.getPropertyValue("outline")).toContain("var(--color-border-focus)");
  expect(ring.selectorText).toContain(".msx-switcher-trigger:focus-visible");
  const title = screen.getByRole("button", { name: "切换章节" });
  expect(title.getAttribute("data-tip")).toBe("特别长的章节标题".repeat(40));
});

function rect(x: number, y: number, width: number, height: number): DOMRect {
  return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => ({}) } as DOMRect;
}

it("实际章节标题Popover在窄视口有空间时从标题下方展开，靠底时同一会话翻到标题上方", async () => {
  // jsdom没有布局：只合成DOM几何，让生产Popover/floating-ui执行真实flip/size。
  let anchorTop = 80;
  const isFloating = (element: Element) => element.classList.contains("ui-popover-host");
  const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this === document.documentElement || this === document.body) return rect(0, 0, 0, 0);
    if (isFloating(this)) return rect(0, 0, 304, 300);
    return rect(130, anchorTop, 160, 28);
  });
  const descriptors: Array<[object, string, PropertyDescriptor | undefined]> = [];
  const define = (element: object, key: string, value: PropertyDescriptor) => {
    descriptors.push([element, key, Object.getOwnPropertyDescriptor(element, key)]);
    Object.defineProperty(element, key, { configurable: true, ...value });
  };
  try {
    define(HTMLElement.prototype, "offsetWidth", { get(this: HTMLElement) { return isFloating(this) ? 304 : 160; } });
    define(HTMLElement.prototype, "offsetHeight", { get(this: HTMLElement) { return isFloating(this) ? 300 : 28; } });
    define(document.documentElement, "clientWidth", { value: 320 });
    define(document.documentElement, "clientHeight", { value: 600 });
    renderSwitcher("c1");
    fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
    const menu = await screen.findByRole("listbox");
    const host = menu.closest(".ui-popover-host") as HTMLElement;
    await waitFor(() => expect(menu.getAttribute("data-placement")).toBe("bottom-start"));
    await waitFor(() => expect(host.dataset.popupMaxWidth).toBeTruthy());
    expect(Number(host.dataset.popupMaxWidth)).toBeLessThanOrEqual(304);

    anchorTop = 560;
    fireEvent.resize(window);
    await waitFor(() => expect(menu.getAttribute("data-placement")).toBe("top-start"));
    expect(screen.getByRole("listbox")).toBe(menu);
    expect(Number(host.dataset.popupMaxWidth)).toBeLessThanOrEqual(304);
  } finally {
    cleanup();
    spy.mockRestore();
    for (const [element, key, previous] of descriptors.reverse()) {
      if (previous) Object.defineProperty(element, key, previous);
      else Reflect.deleteProperty(element, key);
    }
  }
});
