//! 快速抽屉页面：初始状态同步、分区图标网格、暂存托盘预览、关闭与错误态。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const desktopFiles = vi.fn();
const shelfList = vi.fn();
const drawerState = vi.fn();
let drawerListener: ((event: { open: boolean; zone: string | null }) => void) | null = null;

vi.mock("../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopLayer")>();
  return {
    ...actual,
    desktopLayerDesktopFiles: () => desktopFiles(),
  };
});
vi.mock("../lib/bridge/shelf", () => ({
  shelfList: (opts?: unknown) => shelfList(opts),
}));
vi.mock("../lib/bridge/desktopLayerDrawer", () => ({
  onDesktopLayerDrawer: (cb: (event: { open: boolean; zone: string | null }) => void) => {
    drawerListener = cb;
    return Promise.resolve(() => {});
  },
  desktopLayerDrawerState: () => drawerState(),
  normalizeDrawerZone: (value: unknown) => value,
}));
vi.mock("./cabin/CabinFileIcon", () => ({
  default: ({ item }: { item: { name: string } }) => (
    <span data-testid="drawer-file-icon">{item.name}</span>
  ),
}));

import DesktopLayerDrawer from "./DesktopLayerDrawer";

const FILES = {
  user_desktop: "C:\\Users\\demo\\Desktop",
  public_desktop: "C:\\Users\\Public\\Desktop",
  items: [
    {
      id: "docs-1",
      name: "report.md",
      path: "C:\\Users\\demo\\Desktop\\report.md",
      is_dir: false,
      ext: "md",
      size: 128,
      modified_ms: 100,
      zone: "docs",
      auto_zone: "docs",
    },
    {
      id: "docs-2",
      name: "notes.txt",
      path: "C:\\Users\\demo\\Desktop\\notes.txt",
      is_dir: false,
      ext: "txt",
      size: 64,
      modified_ms: 90,
      zone: "docs",
      auto_zone: "docs",
    },
    {
      id: "dev-1",
      name: "task_dock",
      path: "C:\\Users\\demo\\Desktop\\task_dock",
      is_dir: true,
      ext: "",
      size: 0,
      modified_ms: 80,
      zone: "dev",
      auto_zone: "dev",
    },
  ],
};

const SHELF = {
  total: 6,
  items: [
    {
      id: "s1",
      kind: "file",
      display_name: "方案.pdf",
      source_kind: "picker",
      storage_mode: "reference",
      original_path: null,
      managed_path: null,
      content: null,
      byte_size: 10,
      file_ext: "pdf",
      favorite: false,
      pinned: false,
      exists_state: "ok",
      group_id: null,
      scene_id: null,
      note: "",
      expire_at: null,
      created_at: "",
      updated_at: "",
    },
    {
      id: "s2",
      kind: "link",
      display_name: "设计稿",
      source_kind: "url",
      storage_mode: "link",
      original_path: null,
      managed_path: null,
      content: null,
      byte_size: 0,
      file_ext: null,
      favorite: false,
      pinned: false,
      exists_state: "ok",
      group_id: null,
      scene_id: null,
      note: "",
      expire_at: null,
      created_at: "",
      updated_at: "",
    },
  ],
};

async function emit(event: { open: boolean; zone: string | null }) {
  await act(async () => {
    drawerListener?.(event);
  });
}

beforeEach(() => {
  drawerListener = null;
  desktopFiles.mockReset();
  desktopFiles.mockResolvedValue(FILES);
  shelfList.mockReset();
  shelfList.mockResolvedValue(SHELF);
  drawerState.mockReset();
  drawerState.mockResolvedValue({ open: false, zone: null });
});

afterEach(() => cleanup());

describe("DesktopLayerDrawer", () => {
  it("挂载时按当前状态同步打开，并展示分区标题、路径、数量与真实图标网格", async () => {
    drawerState.mockResolvedValue({ open: true, zone: "docs" });
    render(<DesktopLayerDrawer />);
    const root = await screen.findByTestId("desktop-layer-drawer");
    await waitFor(() => expect(root.hasAttribute("data-open")).toBe(true));
    await waitFor(() => expect(root.getAttribute("data-zone")).toBe("docs"));

    expect(screen.getByTestId("desktop-layer-drawer-count").textContent).toContain("2");
    expect(screen.getByTestId("desktop-layer-drawer-grid").textContent).toContain("report.md");
    expect(screen.getByTestId("desktop-layer-drawer-grid").textContent).not.toContain("task_dock");
    expect(screen.getByTestId("desktop-layer-drawer").textContent).toContain("C:\\Users\\demo\\Desktop");
    expect(desktopFiles).toHaveBeenCalled();
  });

  it("收到事件后切换到暂存托盘预览，关闭事件清除打开态", async () => {
    render(<DesktopLayerDrawer />);
    const root = await screen.findByTestId("desktop-layer-drawer");
    await waitFor(() => expect(drawerListener).not.toBeNull());
    await emit({ open: true, zone: "shelf" });
    await waitFor(() => expect(root.getAttribute("data-zone")).toBe("shelf"));
    await waitFor(() => expect(shelfList).toHaveBeenCalledWith({ sort: "recent", limit: 4 }));
    const shelf = await screen.findByTestId("desktop-layer-drawer-shelf");
    expect(shelf.textContent).toContain("方案.pdf");
    expect(shelf.textContent).toContain("设计稿");
    expect(screen.getByTestId("desktop-layer-drawer-count").textContent).toContain("6");
    expect(root.textContent).toContain("还有 4 项");

    await emit({ open: false, zone: null });
    await waitFor(() => expect(root.hasAttribute("data-open")).toBe(false));
  });

  it("复用同一分区先显示加载状态，之后才使用真实新文件与数量", async () => {
    let resolveRefresh: (value: typeof FILES) => void = () => {};
    const next = { ...FILES, items: [FILES.items[1]] };
    drawerState.mockResolvedValue({ open: true, zone: "docs" });
    desktopFiles.mockResolvedValueOnce(FILES).mockImplementationOnce(() =>
      new Promise<typeof FILES>((resolve) => { resolveRefresh = resolve; })
    );
    render(<DesktopLayerDrawer />);
    await waitFor(() => expect(screen.getByTestId("desktop-layer-drawer-grid").textContent).toContain("report.md"));

    await emit({ open: true, zone: "docs" });
    expect(screen.getByTestId("desktop-layer-drawer-loading")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-drawer-count").textContent).toBe("—");
    expect(screen.queryByTestId("desktop-layer-drawer-grid")).toBeNull();
    await act(async () => { resolveRefresh(next); });
    await waitFor(() => expect(screen.getByTestId("desktop-layer-drawer-grid").textContent).toContain("notes.txt"));
    expect(screen.getByTestId("desktop-layer-drawer-grid").textContent).not.toContain("report.md");
    expect(screen.getByTestId("desktop-layer-drawer-count").textContent).toContain("1");
  });

  it("旧分区迟到响应不覆盖当前抽屉或清掉它的加载状态", async () => {
    let resolveOld: (value: typeof FILES) => void = () => {};
    desktopFiles.mockImplementationOnce(() =>
      new Promise<typeof FILES>((resolve) => { resolveOld = resolve; })
    ).mockResolvedValueOnce(FILES);
    render(<DesktopLayerDrawer />);
    await waitFor(() => expect(drawerListener).not.toBeNull());
    await emit({ open: true, zone: "docs" });
    await waitFor(() => expect(desktopFiles).toHaveBeenCalledTimes(1));
    await emit({ open: true, zone: "dev" });
    await waitFor(() => expect(screen.getByTestId("desktop-layer-drawer-grid").textContent).toContain("task_dock"));

    await act(async () => { resolveOld({ ...FILES, items: [] }); });
    expect(screen.getByTestId("desktop-layer-drawer-grid").textContent).toContain("task_dock");
    expect(screen.getByTestId("desktop-layer-drawer-count").textContent).toContain("1");
  });

  it("读取失败时展示错误信息，事件优先于迟到的初始状态", async () => {
    let resolveState: (value: { open: boolean; zone: string | null }) => void = () => {};
    drawerState.mockReturnValue(
      new Promise<{ open: boolean; zone: string | null }>((resolve) => {
        resolveState = resolve;
      }),
    );
    desktopFiles.mockRejectedValue(new Error("disk boom"));
    render(<DesktopLayerDrawer />);
    await waitFor(() => expect(drawerListener).not.toBeNull());
    await emit({ open: true, zone: "dev" });
    await waitFor(() => expect(screen.getByTestId("desktop-layer-drawer-error")).toBeTruthy());
    await act(async () => {
      resolveState({ open: true, zone: "docs" });
    });
    expect(screen.getByTestId("desktop-layer-drawer").getAttribute("data-zone")).toBe("dev");
  });
});

describe("shortcut-display R1 real drawer", () => {
  it("常用应用快速抽屉只隐藏显示后缀，原路径保留", async () => {
    drawerState.mockResolvedValue({open:true,zone:"apps"});
    desktopFiles.mockResolvedValue({
      ...FILES,
      items:[{...FILES.items[0],id:"shortcut-1",name:"中文 应用.LNK",
        path:"C:/Desktop/中文 应用.LNK",ext:"lnk",is_dir:false,zone:"apps",auto_zone:"apps"}],
    });
    render(<DesktopLayerDrawer />);
    const grid = await screen.findByTestId("desktop-layer-drawer-grid");
    expect(grid.querySelector(".dld-file")?.getAttribute("title")).toBe("C:/Desktop/中文 应用.LNK");
    expect(grid.querySelector(".dld-file-name")?.textContent).toBe("中文 应用");
  });
});
