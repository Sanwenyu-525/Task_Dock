/**
 * @vitest-environment jsdom
 */
//! Dock 固定项拖拽：抬起跟手、邻位让位、松手保存新顺序、Esc 取消回位。

import { useState, useRef, type CSSProperties } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { DesktopShellApp } from "../lib/bridge";
import { sortDockByOrder } from "./dockModel";
import { useDockDrag } from "./useDockDrag";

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
  onReorder: (ids: string[]) => void;
}) {
  const [current, setCurrent] = useState(apps);
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const drag = useDockDrag({
    apps: current,
    appsRef: hostRef,
    onReorder: (ids) => {
      onReorder(ids);
      setCurrent((prev) => sortDockByOrder(prev, ids));
    },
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