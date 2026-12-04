// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { clampZoom, fitBounds, GraphCanvas, screenToWorld, useGraphViewport, worldToScreen, zoomAtPoint } from "./index";

afterEach(cleanup);
const initial = { pan: { x: 12, y: -20 }, zoom: 1.25 };
const anchor = { x: 40, y: 80 };

it("converts coordinates both ways, preserves a zoom anchor and clamps invalid or oversized input", () => {
  const world = screenToWorld(anchor, initial);
  expect(worldToScreen(world, initial)).toEqual(anchor);
  const zoomed = zoomAtPoint(initial, 100, anchor);
  expect(zoomed.zoom).toBe(2.5);
  expect(worldToScreen(world, zoomed)).toEqual(anchor);
  expect(clampZoom(NaN)).toBe(1);
  expect(clampZoom(-100)).toBe(0.35);
});

it("fits real bounds with padding, including empty and line bounds, and delays zero-container fit", () => {
  expect(fitBounds(null, { width: 0, height: 100 })).toBeNull();
  expect(fitBounds(null, { width: 200, height: 100 })).toEqual({ pan: { x: 100, y: 50 }, zoom: 1 });
  expect(fitBounds({ x: 10, y: 30, width: 120, height: 60 }, { width: 200, height: 100 }, 10))
    .toEqual({ pan: { x: 100 - 70 * (80 / 60), y: 50 - 60 * (80 / 60) }, zoom: 80 / 60 });
  expect(fitBounds({ x: 0, y: 0, width: 0, height: 1000 }, { width: 400, height: 300 })?.zoom).toBe(0.35);
});

function Harness({fitKey, revision = 0}: {fitKey?: number; revision?: number}) {
  const { viewport, setViewport } = useGraphViewport();
  return <GraphCanvas ariaLabel="共享画布" worldSize={{width: 400, height: 200}}
    viewport={viewport} onViewportChange={setViewport} interactionMode="browse"
    fitBounds={{x: 0, y: 0, width: 150 + revision, height: 90}} fitKey={fitKey}
  ><button type="button">节点</button>
    <svg><path data-graph-interactive="true" data-testid="edge" d="M0 0L30 30" /></svg>
  </GraphCanvas>;
}
const viewport = () => screen.getByRole("region", {name: "共享画布"});
const worldStyle = () => viewport().querySelector<HTMLElement>(".shared-graph-world")!.style.transform;

it("pans in screen pixels, ignores foreground targets and releases on pointercancel or lost capture", () => {
  render(<Harness />);
  const host = viewport();
  host.setPointerCapture = vi.fn();
  host.hasPointerCapture = vi.fn(() => true);
  host.releasePointerCapture = vi.fn();
  const node = screen.getByRole("button", {name: "节点"});
  fireEvent.pointerDown(node, {clientX: 1, clientY: 1, pointerId: 1});
  fireEvent.pointerMove(node, {clientX: 10, clientY: 10, pointerId: 1});
  fireEvent.pointerDown(screen.getByTestId("edge"), {clientX: 1, clientY: 1, pointerId: 6});
  fireEvent.pointerMove(host, {clientX: 10, clientY: 10, pointerId: 6});
  expect(worldStyle()).toBe("translate(0px, 0px) scale(1)");
  fireEvent.pointerDown(host, {clientX: 5, clientY: 8, pointerId: 2});
  fireEvent.pointerMove(host, {clientX: 35, clientY: 20, pointerId: 99});
  expect(worldStyle()).toBe("translate(0px, 0px) scale(1)");
  fireEvent.pointerMove(host, {clientX: 20, clientY: 18, pointerId: 2});
  fireEvent.pointerCancel(host, {pointerId: 2});
  fireEvent.pointerMove(host, {clientX: 100, clientY: 100, pointerId: 2});
  expect(worldStyle()).toBe("translate(15px, 10px) scale(1)");
  fireEvent.pointerDown(host, {clientX: 30, clientY: 30, pointerId: 3});
  fireEvent.lostPointerCapture(host, {pointerId: 3});
  fireEvent.pointerMove(host, {clientX: 100, clientY: 100, pointerId: 3});
  expect(worldStyle()).toBe("translate(15px, 10px) scale(1)");
  expect(host.setPointerCapture).toHaveBeenCalledTimes(2);
});

it("anchors wheel zoom and fits only on a new explicit generation, not later resize", () => {
  const {rerender} = render(<Harness />);
  Object.defineProperty(viewport(), "clientWidth", { configurable: true, value: 400 });
  Object.defineProperty(viewport(), "clientHeight", { configurable: true, value: 200 });
  fireEvent.wheel(viewport(), {deltaY: -100, clientX: 100, clientY: 80});
  const [_, x, y, zoom] = worldStyle().match(/translate\((.+)px, (.+)px\) scale\((.+)\)/)!;
  expect(Number(x) + 100 * Number(zoom)).toBeCloseTo(100);
  expect(Number(y) + 80 * Number(zoom)).toBeCloseTo(80);
  rerender(<Harness fitKey={1} />);
  const fitted = worldStyle();
  fireEvent.keyDown(viewport(), {key: "ArrowLeft"});
  const manuallyChanged = worldStyle();
  expect(manuallyChanged).not.toBe(fitted);
  Object.defineProperty(viewport(), "clientWidth", { configurable: true, value: 500 });
  rerender(<Harness fitKey={1} revision={5} />);
  expect(worldStyle()).toBe(manuallyChanged);
  rerender(<Harness fitKey={2} revision={5} />);
  expect(worldStyle()).not.toBe(manuallyChanged);
});

it("defers initial fit while unmeasured and releases its ResizeObserver", () => {
  let trigger: (() => void) | undefined;
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { trigger = callback; }
    observe() {}
    disconnect() { disconnect(); }
  });
  try {
    const {unmount} = render(<Harness fitKey={0} />);
    expect(worldStyle()).toBe("translate(0px, 0px) scale(1)");
    Object.defineProperty(viewport(), "clientWidth", { value: 500 });
    Object.defineProperty(viewport(), "clientHeight", { value: 360 });
    act(() => trigger?.());
    const fitted = worldStyle();
    expect(fitted).not.toBe("translate(0px, 0px) scale(1)");
    fireEvent.keyDown(viewport(), { key: "ArrowRight" });
    const moved = worldStyle();
    act(() => trigger?.());
    expect(worldStyle()).toBe(moved);
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("uses independent SVG pattern ids in simultaneous canvases", () => {
  const {container} = render(<><Harness /><Harness /></>);
  const ids = Array.from(container.querySelectorAll("pattern"), (p) => p.id);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
});
