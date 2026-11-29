/**
 * @vitest-environment jsdom
 *
 * 顶栏垃圾桶：只订阅拖拽坐标登记 trash 落点，不直接发删除 IPC。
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
  right: 30,
  bottom: 30,
  width: 30,
  height: 30,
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
    const onOpenRecycle = vi.fn();
    const view = render(<TrashDropTarget enabled onOpenRecycle={onOpenRecycle} />);
    const el = view.container.querySelector<HTMLElement>("[data-fw-trash-drop]");
    expect(el).not.toBeNull();
    vi.spyOn(el as HTMLElement, "getBoundingClientRect").mockReturnValue(RECT);

    act(() => {
      startFwDrag({ kind: "files", paths: ["C:\\a\\f.txt"], fromPaneId: "p" }, 15, 15);
    });
    expect(el?.classList.contains("is-armed")).toBe(true);
    expect(getFwDragState().hover).toEqual({ type: "trash", paneId: TRASH_DROP_PANE_ID });

    act(() => {
      // 进入其它窗格：垃圾桶必须先释放，不能把 hover 留在自己身上。
      moveFwDrag(300, 300, {});
      // 目标窗格随后上报 center；垃圾桶的清理不能覆盖它。
    });
    expect(getFwDragState().hover).toBeNull();

    act(() => {
      moveFwDrag(15, 15, {});
    });
    expect(getFwDragState().hover).toEqual({ type: "trash", paneId: TRASH_DROP_PANE_ID });

    act(() => {
      // 视觉边界外 4px 仍在 6px 扩大的命中区。
      moveFwDrag(34, 15, {});
    });
    expect(getFwDragState().hover).toEqual({ type: "trash", paneId: TRASH_DROP_PANE_ID });

    act(() => {
      finishFwDrag();
    });
    expect(el?.classList.contains("is-armed")).toBe(false);
    expect(getFwDragState().hover).toBeNull();
    fireEvent.click(el as HTMLElement);
    expect(onOpenRecycle).toHaveBeenCalledTimes(1);
  });

  it("标签拖拽经过时不登记 trash", () => {
    const view = render(<TrashDropTarget enabled onOpenRecycle={() => {}} />);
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
    const view = render(<TrashDropTarget enabled={false} onOpenRecycle={() => {}} />);
    const el = view.container.querySelector<HTMLElement>("[data-fw-trash-drop]");
    vi.spyOn(el as HTMLElement, "getBoundingClientRect").mockReturnValue(RECT);

    act(() => {
      startFwDrag({ kind: "files", paths: ["C:\\a\\f.txt"], fromPaneId: "p" }, 15, 15);
    });
    expect(el?.classList.contains("is-armed")).toBe(false);
    expect(getFwDragState().hover).toBeNull();
  });
});
