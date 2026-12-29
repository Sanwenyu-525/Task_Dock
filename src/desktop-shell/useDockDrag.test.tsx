/**
 * @vitest-environment jsdom
 */
//! Dock 固定项拖拽：抬起跟手、邻位让位、松手保存新顺序、Esc 取消回位。

import { useState, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { DesktopShellApp } from "../lib/bridge";
import { pinnedDockIds, sortDockByOrder } from "./dockModel";
import { useDockDrag } from "./useDockDrag";
import { createPinOrderStore } from "./pinOrderState";

function makeApp(id: string): DesktopShellApp {
  return {
    target_id: id,
    display_name: id,
    category: "应用",
    favorite: true,
    search_keys: [id.toLowerCase()],
    last_used_at: null,
    use_count: 0,
    running: false,
    is_foreground: false,
    is_pinned: true,
  };
}

function Probe({
  apps,
  onReorder,
}: {
  apps: DesktopShellApp[];
  onReorder: (ids: string[]) => Promise<void> | void;
}) {
  const [store] = useState(() => {
    const ids = pinnedDockIds(apps);
    let revision = 0;
    const store = createPinOrderStore(async (order, ticket) => {
      expect(ticket.revision).toBe(String(revision));
      await onReorder(order);
      return { order, snapshot: { ...ticket, revision: String(++revision) } };
    }, async () => true, () => 1);
    store.observe({
      order: ids,
      snapshot: { source: "shell_complete", active_ids: [...ids].sort(), revision: "0", can_reorder: true },
    }, 1);
    return store;
  });
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const order = state.pending?.order ?? state.confirmed?.order ?? null;
  const drag = useDockDrag({
    apps: sortDockByOrder(apps, order && order.some((id, i) => id !== pinnedDockIds(apps)[i]) ? order : null),
    appsRef: hostRef,
    onReorder: ids => store.submit(ids, state.confirmed?.snapshot ?? null),
    scope: JSON.stringify(order),
  });
  return (
    <span className="ds-dock-apps" ref={hostRef} data-testid="host">
      {drag.orderedApps.map((app) => (
        <button
          key={app.target_id}
          type="button"
          className={`ds-dock-btn${drag.draggingId === app.target_id ? " is-dragging" : ""}`}
          data-dock-id={app.target_id}
          data-pinned={app.is_pinned ? "true" : "false"}
          aria-grabbed={drag.draggingId === app.target_id ? true : undefined}
          style={drag.getButtonStyle(app.target_id) as CSSProperties | undefined}
          onPointerDown={(event) => drag.onPointerDown(app, event)}
        >
          {app.display_name}
        </button>
      ))}
    </span>
  );
}

function layout(host: HTMLElement) {
  Object.defineProperty(host, "offsetLeft", { value: 100, configurable: true });
  Object.defineProperty(host, "scrollWidth", { value: 300, configurable: true });
  Object.defineProperty(host, "clientWidth", { value: 300, configurable: true });
  const buttons = Array.from(host.querySelectorAll<HTMLElement>(".ds-dock-btn"));
  buttons.forEach((button, index) => {
    Object.defineProperty(button, "offsetLeft", { value: 100 + index * 49, configurable: true });
    Object.defineProperty(button, "offsetWidth", { value: 46, configurable: true });
  });
  return buttons;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useDockDrag", () => {
  it("拖动第一项跟手浮起，邻位让位，松手后保存新顺序并抑制误触点击", async () => {
    const onReorder = vi.fn();
    const { getByTestId } = render(
      <Probe apps={[makeApp("A"), makeApp("B"), makeApp("C")]} onReorder={onReorder} />,
    );
    const host = getByTestId("host");
    const [first, second, third] = layout(host);

    fireEvent.pointerDown(first, { button: 0, pointerId: 7, clientX: 20, clientY: 20 });
    await act(async () => {
      fireEvent.pointerMove(window, { pointerId: 7, clientX: 80, clientY: 20 });
    });

    expect(first.classList.contains("is-dragging")).toBe(true);
    expect(first.getAttribute("aria-grabbed")).toBe("true");
    expect(first.style.transform).toBe("translate3d(60.00px, -7.00px, 0) scale(1.12)");
    expect(second.style.transform).toBe("translate3d(-49.00px, 0, 0)");
    expect(third.style.transform).toBe("");
    expect(onReorder).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.pointerUp(window, { pointerId: 7, clientX: 80, clientY: 20 });
      await Promise.resolve();
    });

    expect(onReorder).toHaveBeenCalledWith(["B", "A", "C"]);
    const order = Array.from(host.querySelectorAll<HTMLElement>(".ds-dock-btn")).map(
      (element) => element.dataset.dockId,
    );
    expect(order).toEqual(["B", "A", "C"]);
    expect(first.classList.contains("is-dragging")).toBe(false);
    expect(first.style.transform).toBe("");
  });

  it("拖拽中按 Esc 取消：不保存顺序并清除浮起与邻位位移", async () => {
    const onReorder = vi.fn();
    const { getByTestId } = render(
      <Probe apps={[makeApp("A"), makeApp("B"), makeApp("C")]} onReorder={onReorder} />,
    );
    const host = getByTestId("host");
    const [first, second] = layout(host);

    fireEvent.pointerDown(first, { button: 0, pointerId: 9, clientX: 20, clientY: 20 });
    await act(async () => {
      fireEvent.pointerMove(window, { pointerId: 9, clientX: 130, clientY: 60 });
    });
    expect(first.style.transform).toBe("translate3d(110.00px, 15.00px, 0) scale(1.12)");
    expect(second.style.transform).not.toBe("");

    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });

    expect(onReorder).not.toHaveBeenCalled();
    expect(first.classList.contains("is-dragging")).toBe(false);
    expect(first.style.transform).toBe("");
    expect(second.style.transform).toBe("");
    const order = Array.from(host.querySelectorAll<HTMLElement>(".ds-dock-btn")).map(
      (element) => element.dataset.dockId,
    );
    expect(order).toEqual(["A", "B", "C"]);
  });

  it("未固定运行中应用不参与拖拽重排", async () => {
    const onReorder = vi.fn();
    const running = { ...makeApp("R"), is_pinned: false, running: true };
    const { getByTestId } = render(
      <Probe apps={[makeApp("A"), running, makeApp("B")]} onReorder={onReorder} />,
    );
    const host = getByTestId("host");
    const buttons = layout(host);
    const [first, second] = buttons;

    fireEvent.pointerDown(second, { button: 0, pointerId: 11, clientX: 60, clientY: 20 });
    await act(async () => {
      fireEvent.pointerMove(window, { pointerId: 11, clientX: 160, clientY: 20 });
    });
    expect(second.classList.contains("is-dragging")).toBe(false);
    expect(onReorder).not.toHaveBeenCalled();
    // 固定项 A / B 仍可正常拖拽。
    fireEvent.pointerDown(first, { button: 0, pointerId: 12, clientX: 20, clientY: 20 });
    await act(async () => {
      fireEvent.pointerMove(window, { pointerId: 12, clientX: 120, clientY: 20 });
    });
    expect(first.classList.contains("is-dragging")).toBe(true);
  });
});
function deferredSave() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function shownOrder(host: HTMLElement) {
  return Array.from(host.querySelectorAll<HTMLElement>("[data-dock-id]")).map(el => el.dataset.dockId);
}

async function moveSlot(host: HTMLElement, from: number, to: number, pointerId: number, cancel = false) {
  const buttons = layout(host);
  const startX = 20 + from * 49;
  const endX = 20 + to * 49;
  fireEvent.pointerDown(buttons[from], { button: 0, pointerId, clientX: startX, clientY: 20 });
  await act(async () => {
    fireEvent.pointerMove(window, { pointerId, clientX: endX, clientY: 20 });
  });
  expect(buttons[from].classList.contains("is-dragging")).toBe(true);
  await act(async () => {
    if (cancel) fireEvent.keyDown(window, { key: "Escape" });
    else fireEvent.pointerUp(window, { pointerId, clientX: endX, clientY: 20 });
  });
}

describe("Dock 连续拖拽保存", () => {
  it("第一笔完成不能提前清除第二笔拖拽的乐观顺序", async () => {
    const a = deferredSave();
    const b = deferredSave();
    const onReorder = vi.fn<(ids: string[]) => Promise<void>>()
      .mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise);
    const { getByTestId } = render(<Probe apps={["A","B","C"].map(makeApp)} onReorder={onReorder} />);
    const host = getByTestId("host");
    await moveSlot(host, 0, 1, 21);
    expect(shownOrder(host)).toEqual(["B","A","C"]);
    await moveSlot(host, 2, 0, 22);
    expect(shownOrder(host)).toEqual(["C","B","A"]);
    expect(onReorder).toHaveBeenCalledTimes(1);
    await act(async () => a.resolve());
    expect(onReorder).toHaveBeenNthCalledWith(2, ["C","B","A"]);
    expect(shownOrder(host)).toEqual(["C","B","A"]);
    await act(async () => b.resolve());
    expect(shownOrder(host)).toEqual(["C","B","A"]);
  });

  it("取消下一次拖拽不丢弃上一笔已经松手、正在保存的顺序", async () => {
    const a = deferredSave();
    const onReorder = vi.fn<(ids: string[]) => Promise<void>>(() => a.promise);
    const { getByTestId } = render(<Probe apps={["A","B","C"].map(makeApp)} onReorder={onReorder} />);
    const host = getByTestId("host");
    await moveSlot(host, 0, 1, 23);
    expect(shownOrder(host)).toEqual(["B","A","C"]);
    await moveSlot(host, 2, 0, 24, true);
    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(shownOrder(host)).toEqual(["B","A","C"]);
    await act(async () => a.resolve());
    expect(shownOrder(host)).toEqual(["B","A","C"]);
  });
});
