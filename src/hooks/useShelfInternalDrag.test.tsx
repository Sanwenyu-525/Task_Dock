/**
 * @vitest-environment jsdom
 */
//! Alt+拖动到垃圾桶：阈值、命中、取消与卸载清理。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useShelfInternalDrag } from "./useShelfInternalDrag";

const TRASH = { left: 100, top: 100, right: 160, bottom: 160 };
const GROUP = { left: 200, top: 100, right: 320, bottom: 160 };

function inside(rect: typeof TRASH | null, x: number, y: number): boolean {
  return Boolean(rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
}

function Harness({
  enabled = true,
  onDrop,
  onGroupDrop,
  onCancel,
  rect = TRASH,
  groupRect = null,
  ids = ["a", "b"],
}: {
  enabled?: boolean;
  onDrop: (ids: string[]) => void;
  onGroupDrop?: (ids: string[], groupId: string | null) => void;
  onCancel?: () => void;
  rect?: typeof TRASH | null;
  groupRect?: typeof TRASH | null;
  ids?: string[];
}) {
  const drag = useShelfInternalDrag({
    enabled,
    getTrashRect: () => rect as DOMRect | null,
    onDrop,
    getGroupTarget: (x, y) => (inside(groupRect, x, y) ? "work" : null),
    onGroupDrop,
    onCancel,
  });
  return (
    <div>
      <button
        type="button"
        data-testid="card"
        onPointerDown={(event) => drag.start(event, ids)}
      >
        卡片
      </button>
      <span data-testid="state">
        {drag.active ? "active" : "idle"}|
        {drag.overTrash ? "over" : "out"}|
        {drag.overGroupId ?? "-"}|
        {drag.point ? `${drag.point.x},${drag.point.y}` : "-"}
      </span>
    </div>
  );
}

afterEach(() => cleanup());

describe("useShelfInternalDrag", () => {
  it("Alt+拖动越过阈值后松开在垃圾桶上才触发删除", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, { button: 0, altKey: true, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(document, { clientX: 130, clientY: 130, pointerId: 1 });
    expect(screen.getByTestId("state").textContent).toContain("active|over");
    fireEvent.pointerUp(document, { clientX: 130, clientY: 130, pointerId: 1 });

    expect(onDrop).toHaveBeenCalledWith(["a", "b"]);
    expect(screen.getByTestId("state").textContent).toContain("idle|out");
  });

  it("普通拖动（未按 Alt）不启动内部手势", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const card = screen.getByTestId("card");
    fireEvent.pointerDown(card, { button: 0, clientX: 10, clientY: 10, pointerId: 2 });
    fireEvent.pointerMove(document, { clientX: 130, clientY: 130, pointerId: 2 });
    fireEvent.pointerUp(document, { clientX: 130, clientY: 130, pointerId: 2 });
    expect(onDrop).not.toHaveBeenCalled();
    expect(screen.getByTestId("state").textContent).toContain("idle|out");
  });

  it("位移未超过阈值时松手不删除", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const card = screen.getByTestId("card");
    fireEvent.pointerDown(card, { button: 0, altKey: true, clientX: 120, clientY: 120, pointerId: 3 });
    fireEvent.pointerMove(document, { clientX: 122, clientY: 121, pointerId: 3 });
    fireEvent.pointerUp(document, { clientX: 122, clientY: 121, pointerId: 3 });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("在垃圾桶外松手只取消，不触发 onDrop", () => {
    const onDrop = vi.fn();
    const onCancel = vi.fn();
    render(<Harness onDrop={onDrop} onCancel={onCancel} />);
    const card = screen.getByTestId("card");
    fireEvent.pointerDown(card, { button: 0, altKey: true, clientX: 10, clientY: 10, pointerId: 4 });
    fireEvent.pointerMove(document, { clientX: 300, clientY: 300, pointerId: 4 });
    fireEvent.pointerUp(document, { clientX: 300, clientY: 300, pointerId: 4 });
    expect(onDrop).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("blur 取消并清除拖动态", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const card = screen.getByTestId("card");
    fireEvent.pointerDown(card, { button: 0, altKey: true, clientX: 10, clientY: 10, pointerId: 5 });
    fireEvent.pointerMove(document, { clientX: 130, clientY: 130, pointerId: 5 });
    fireEvent.blur(window);
    expect(screen.getByTestId("state").textContent).toContain("idle|out");
    fireEvent.pointerUp(document, { clientX: 130, clientY: 130, pointerId: 5 });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("卸载后不再回调", () => {
    const onDrop = vi.fn();
    const view = render(<Harness onDrop={onDrop} />);
    const card = screen.getByTestId("card");
    fireEvent.pointerDown(card, { button: 0, altKey: true, clientX: 10, clientY: 10, pointerId: 6 });
    fireEvent.pointerMove(document, { clientX: 130, clientY: 130, pointerId: 6 });
    view.unmount();
    fireEvent.pointerUp(document, { clientX: 130, clientY: 130, pointerId: 6 });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("Alt+拖动到分区：完整选择集交给 onGroupDrop，不静默剔除文件夹", () => {
    const onGroupDrop = vi.fn();
    render(<Harness onDrop={vi.fn()} onGroupDrop={onGroupDrop} groupRect={GROUP} ids={["a", "folder-1"]} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, { button: 0, altKey: true, clientX: 10, clientY: 10, pointerId: 7 });
    fireEvent.pointerMove(document, { clientX: 250, clientY: 130, pointerId: 7 });
    expect(screen.getByTestId("state").textContent).toContain("active|out|work");
    fireEvent.pointerUp(document, { clientX: 250, clientY: 130, pointerId: 7 });

    // hook 不做 kind 过滤：folder-1 一并交给 Store，由 Store 返回 rejected 并提示。
    expect(onGroupDrop).toHaveBeenCalledWith(["a", "folder-1"], "work");
  });

  it("垃圾桶优先于分区：重叠区域松手只触发删除", () => {
    const onDrop = vi.fn();
    const onGroupDrop = vi.fn();
    render(
      <Harness
        onDrop={onDrop}
        onGroupDrop={onGroupDrop}
        groupRect={{ left: 80, top: 80, right: 200, bottom: 200 }}
      />,
    );
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, { button: 0, altKey: true, clientX: 10, clientY: 10, pointerId: 8 });
    fireEvent.pointerMove(document, { clientX: 130, clientY: 130, pointerId: 8 });
    fireEvent.pointerUp(document, { clientX: 130, clientY: 130, pointerId: 8 });

    expect(onDrop).toHaveBeenCalledWith(["a", "b"]);
    expect(onGroupDrop).not.toHaveBeenCalled();
  });

  it("松手时重新命中分区：最后一次 move 在空处也能落入松手点的分区", () => {
    const onGroupDrop = vi.fn();
    render(<Harness onDrop={vi.fn()} onGroupDrop={onGroupDrop} groupRect={GROUP} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, { button: 0, altKey: true, clientX: 10, clientY: 10, pointerId: 9 });
    fireEvent.pointerMove(document, { clientX: 60, clientY: 130, pointerId: 9 });
    expect(screen.getByTestId("state").textContent).toContain("active|out|-");
    fireEvent.pointerUp(document, { clientX: 250, clientY: 130, pointerId: 9 });

    expect(onGroupDrop).toHaveBeenCalledWith(["a", "b"], "work");
  });
});
