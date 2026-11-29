/**
 * @vitest-environment jsdom
 *
 * 顶栏垃圾桶：只订阅拖拽坐标登记 trash 落点，不直接发删除 IPC。
 * 组件是非导航容器（架构 §2.5.4）：点击导航已归还「文件/回收站」Tabs。
 * 面板级落点执行见 FilesWorkspacePanel.dragLifecycle.test.tsx。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (k: string) => k, locale: "zh-CN" }),
}));

import TrashDropTarget from "./TrashDropTarget";
import {
  finishFwDrag,
  getFwDragState,
  moveFwDrag,
  startFwDrag,
  TRASH_DROP_PANE_ID,
} from "../../lib/filesWorkspace/interactions";

const RECT = {
  left: 0,
  top: 0,
  right: 44,
  bottom: 44,
  width: 44,
  height: 44,
  x: 0,
  y: 0,
  toJSON: () => {},
} as DOMRect;

beforeEach(() => {
  finishFwDrag();
});

afterEach(() => {
  finishFwDrag();
  cleanup();
});

describe("TrashDropTarget", () => {
  it("文件进入垃圾桶矩形时登记 trash，离开后只清自己的落点", () => {
    const view = render(<TrashDropTarget enabled />);
    const el = view.container.querySelector<HTMLElement>("[data-fw-trash-drop]");
    expect(el).not.toBeNull();
    vi.spyOn(el as HTMLElement, "getBoundingClientRect").mockReturnValue(RECT);

    act(() => {
      startFwDrag({ kind: "files", paths: ["C:\\a\\f.txt"], fromPaneId: "p" }, 15, 15);
    });
    expect(el?.classList.contains("is-armed")).toBe(true);
    expect(el?.classList.contains("is-over")).toBe(true);
    expect(getFwDragState().hover).toEqual({ type: "trash", paneId: TRASH_DROP_PANE_ID });

    act(() => {
      // 进入其它窗格：垃圾桶必须先释放，不能把 hover 留在自己身上。
      moveFwDrag(300, 300, {});
    });
    expect(getFwDragState().hover).toBeNull();
    expect(el?.classList.contains("is-over")).toBe(false);

    act(() => {
      moveFwDrag(15, 15, {});
    });
    expect(getFwDragState().hover).toEqual({ type: "trash", paneId: TRASH_DROP_PANE_ID });

    act(() => {
      finishFwDrag();
    });
    expect(el?.classList.contains("is-armed")).toBe(false);
    expect(getFwDragState().hover).toBeNull();
  });

  it("命中区与视觉边界一致：外扩容差 ≤4px，超出即不命中", () => {
    const view = render(<TrashDropTarget enabled />);
    const el = view.container.querySelector<HTMLElement>("[data-fw-trash-drop]")!;
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue(RECT);

    act(() => {
      startFwDrag({ kind: "files", paths: ["C:\\a\\f.txt"], fromPaneId: "p" }, 20, 20);
    });
    // 视觉边界外 3px：仍在 4px 容差内。
    act(() => {
      moveFwDrag(47, 20, {});
    });
    expect(getFwDragState().hover).toEqual({ type: "trash", paneId: TRASH_DROP_PANE_ID });

    // 边界外 5px：超出容差，必须释放落点。
    act(() => {
      moveFwDrag(49, 20, {});
    });
    expect(getFwDragState().hover).toBeNull();
  });

  it("组件是非导航容器：点击不再打开回收站（导航归「文件/回收站」Tabs）", () => {
    const view = render(<TrashDropTarget enabled />);
    const el = view.container.querySelector<HTMLElement>("[data-fw-trash-drop]")!;
    expect(el.tagName).toBe("DIV");
    expect(el.getAttribute("role")).toBeNull();
    expect(el.getAttribute("tabindex")).toBeNull();
    // 点击不产生任何副作用（拖放状态不受影响，也没有可触发的导航回调）。
    fireEvent.click(el);
    expect(getFwDragState().hover).toBeNull();
    expect(el.classList.contains("is-armed")).toBe(false);
  });

  it("标签拖拽经过时不登记 trash", () => {
    const view = render(<TrashDropTarget enabled />);
    const el = view.container.querySelector<HTMLElement>("[data-fw-trash-drop]");
    vi.spyOn(el as HTMLElement, "getBoundingClientRect").mockReturnValue(RECT);

    act(() => {
      startFwDrag({ kind: "tabs", tabIds: ["t1"], fromPaneId: "p", paths: ["C:\\a"] }, 15, 15);
    });
    expect(el?.classList.contains("is-armed")).toBe(false);
    expect(getFwDragState().hover).toBeNull();
    expect(getFwDragState().effect).toBe("tab");
  });

  it("禁用时即便文件经过也不登记", () => {
    const view = render(<TrashDropTarget enabled={false} />);
    const el = view.container.querySelector<HTMLElement>("[data-fw-trash-drop]");
    vi.spyOn(el as HTMLElement, "getBoundingClientRect").mockReturnValue(RECT);

    act(() => {
      startFwDrag({ kind: "files", paths: ["C:\\a\\f.txt"], fromPaneId: "p" }, 15, 15);
    });
    expect(el?.classList.contains("is-armed")).toBe(false);
    expect(getFwDragState().hover).toBeNull();
  });
});
