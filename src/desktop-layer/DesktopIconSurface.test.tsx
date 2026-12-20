// @vitest-environment jsdom
//! P2 桌面层图标视图：四分区、真实图标占位、双击打开、右键基础菜单、双击空白隐身。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const setHidden = vi.fn();
vi.mock("../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopLayer")>();
  return {
    ...actual,
    desktopLayerSetHidden: (hidden: boolean) => setHidden(hidden),
  };
});

const fsOpen = vi.fn();
const fsOpenWith = vi.fn();
const fsReveal = vi.fn();
const fsShowProperties = vi.fn();
vi.mock("../lib/bridge/files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/files")>();
  return {
    ...actual,
    fsOpen: (path: string) => fsOpen(path),
    fsOpenWith: (path: string) => fsOpenWith(path),
    fsReveal: (path: string) => fsReveal(path),
    fsShowProperties: (path: string) => fsShowProperties(path),
  };
});

const shelfAddPaths = vi.fn();
vi.mock("../lib/bridge/shelf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/shelf")>();
  return { ...actual, shelfAddPaths: (...args: unknown[]) => shelfAddPaths(...args) };
});
vi.mock("../lib/errorReport", () => ({ reportError: vi.fn() }));
vi.mock("./cabin/CabinFileIcon", () => ({
  default: ({ item }: { item: { name: string } }) => <span data-testid="icon-stub">{item.name}</span>,
}));

import DesktopIconSurface from "./DesktopIconSurface";
import type { DesktopFiles } from "../lib/bridge/desktopLayer";

const FILES: DesktopFiles = {
  user_desktop: "C:\\Users\\demo\\Desktop",
  public_desktop: "C:\\Users\\Public\\Desktop",
  items: [
    {
      id: "C:\\Users\\demo\\Desktop\\Task_Dock",
      name: "Task_Dock",
      path: "C:\\Users\\demo\\Desktop\\Task_Dock",
      is_dir: true,
      ext: "",
      size: 0,
      modified_ms: 2,
      zone: "dev",
    },
    {
      id: "C:\\Users\\demo\\Desktop\\readme.md",
      name: "readme.md",
      path: "C:\\Users\\demo\\Desktop\\readme.md",
      is_dir: false,
      ext: "md",
      size: 12,
      modified_ms: 1,
      zone: "docs",
    },
  ],
};

beforeEach(() => {
  setHidden.mockReset();
  setHidden.mockResolvedValue({});
  fsOpen.mockReset();
  fsOpen.mockResolvedValue(undefined);
  fsOpenWith.mockReset();
  fsReveal.mockReset();
  fsShowProperties.mockReset();
  shelfAddPaths.mockReset();
  shelfAddPaths.mockResolvedValue({});
});

afterEach(() => cleanup());

describe("DesktopIconSurface", () => {
  it("渲染四分区与真实文件项，空分区有明确提示", () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    expect(screen.getByTestId("desktop-layer-icons")).toBeTruthy();
    expect(screen.getAllByTestId("desktop-layer-desktop-item")).toHaveLength(2);
    expect(screen.getByTestId("desktop-layer-zone-dev").textContent).toContain("Task_Dock");
    expect(screen.getByTestId("desktop-layer-zone-docs").textContent).toContain("readme.md");
    expect(screen.getByTestId("desktop-layer-zone-inbox").textContent).toContain("这个分区暂时为空");
  });

  it("双击图标走统一打开路径，单击只选中", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[0];
    fireEvent.click(item);
    expect(item.getAttribute("data-selected")).toBe("true");
    expect(fsOpen).not.toHaveBeenCalled();
    fireEvent.click(item);
    await waitFor(() =>
      expect(fsOpen).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop\\Task_Dock"),
    );
  });

  it("右键菜单提供打开方式、定位、暂存与属性，暂存传递完整路径", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[1];
    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    const menu = await screen.findByTestId("desktop-layer-icon-menu");
    expect(menu.textContent).toContain("在资源管理器中显示");
    const shelfAction = screen.getByRole("menuitem", { name: "暂存到 Task Dock" });
    fireEvent.pointerDown(shelfAction);
    expect(screen.getByTestId("desktop-layer-icon-menu")).toBeTruthy();
    fireEvent.click(shelfAction);
    await waitFor(() =>
      expect(shelfAddPaths).toHaveBeenCalledWith(
        ["C:\\Users\\demo\\Desktop\\readme.md"],
        "reference",
        "drag",
      ),
    );
  });

  it("双击空白区域调用隐身（隐藏全部桌面层图标，只留恢复入口）", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const surface = screen.getByTestId("desktop-layer-icons");
    fireEvent.click(surface);
    expect(setHidden).not.toHaveBeenCalled();
    fireEvent.click(surface);
    await waitFor(() => expect(setHidden).toHaveBeenCalledWith(true));
  });
});