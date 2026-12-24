/**
 * @vitest-environment jsdom
 */
//! 液态玻璃镜头位移场与浮岛玻璃层：验证 SDF 位移方向、三通道色散比例及 SVG filter 接线。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import {
  LIQUID_LENS_SPECS,
  computeLensMapData,
  createLiquidLensMapUrl,
  liquidLensScales,
} from "./liquidLens";
import { IslandGlass } from "./IslandGlass";

const MAP_PIXEL = { r: 0, g: 1, b: 2, a: 3 } as const;

function pixelAt(width: number, x: number, y: number) {
  const data = computeLensMapData(width, 32, 8);
  const offset = (y * width + x) * 4;
  return {
    r: data[offset + MAP_PIXEL.r],
    g: data[offset + MAP_PIXEL.g],
    b: data[offset + MAP_PIXEL.b],
    a: data[offset + MAP_PIXEL.a],
  };
}

function Probe({ backdrop }: { backdrop: string | null }) {
  const ref = useRef<HTMLDivElement | null>(null);
  return (
    <div ref={ref} className="ds-island ds-dock-pill">
      <IslandGlass kind="dock" backdrop={backdrop} pillRef={ref} />
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("液态玻璃镜头位移场", () => {
  it("中心保持中性灰，四边法线指向内部，上下与左右位移方向相反", () => {
    const width = 64;
    expect(pixelAt(width, 32, 16)).toEqual({ r: 128, g: 128, b: 128, a: 255 });
    expect(pixelAt(width, 0, 16).r).toBeGreaterThan(250);
    expect(pixelAt(width, width - 1, 16).r).toBeLessThan(5);
    expect(pixelAt(width, 32, 0).g).toBeGreaterThan(250);
    expect(pixelAt(width, 32, 31).g).toBeLessThan(5);
  });

  it("三通道位移按 fringe 放大 / 收拢，形成窄色散", () => {
    expect(liquidLensScales(LIQUID_LENS_SPECS.dock)).toEqual({ r: 33, g: 30, b: 27 });
    const tray = liquidLensScales(LIQUID_LENS_SPECS.tray);
    expect(tray.r).toBeGreaterThan(tray.g);
    expect(tray.g).toBeGreaterThan(tray.b);
  });

  it("无 2D canvas 时安全返回 null，不阻断浮岛渲染", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(createLiquidLensMapUrl(120, 56, 8)).toBeNull();
  });
});

describe("IslandGlass 浮岛玻璃层", () => {
  it("有快照时渲染折射副本、高光与 SVG 位移 filter，薄染色留在岛根背景不覆盖快照", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 24,
      top: 24,
      right: 624,
      bottom: 80,
      width: 600,
      height: 56,
      x: 24,
      y: 24,
      toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      createImageData: (width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
        width,
        height,
      }),
      putImageData: () => {},
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,map");

    const { container } = render(<Probe backdrop="data:image/png;base64,desk" />);
    const refract = container.querySelector(".ds-island-refract") as HTMLElement;
    const bg = container.querySelector(".ds-island-refract-bg--dock") as HTMLElement;
    expect(refract).not.toBeNull();
    expect(refract.style.filter).toContain("url(#dsLiquidLensDock)");
    expect(bg.style.backgroundImage).toContain("data:image/png;base64,desk");
    expect(container.querySelector(".ds-island-tint")).toBeNull();
    expect(container.querySelector(".ds-liquid-sheen")).not.toBeNull();

    const filter = container.querySelector("svg.ds-lens-defs filter");
    expect(filter?.getAttribute("id")).toBe("dsLiquidLensDock");
    expect(filter?.getAttribute("width")).toBe("600");
    const displacements = [...container.querySelectorAll("feDisplacementMap")];
    expect(displacements.map((node) => node.getAttribute("scale"))).toEqual(["33", "30", "27"]);
    expect(container.querySelector("feImage")?.getAttribute("href")).toBe("data:image/png;base64,map");
  });

  it("无快照时不渲染折射层和 filter，只保留高光，薄染色由岛根背景透出", () => {
    const { container } = render(<Probe backdrop={null} />);
    expect(container.querySelector(".ds-island-refract")).toBeNull();
    expect(container.querySelector(".ds-lens-defs")).toBeNull();
    expect(container.querySelector(".ds-island-tint")).toBeNull();
    expect(container.querySelector(".ds-liquid-sheen")).not.toBeNull();
  });
});