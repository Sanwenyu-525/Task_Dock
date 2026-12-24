// @vitest-environment jsdom
//! 桌面层视图设置与角标展示：查看菜单勾选态、自动排列、网格对齐属性、Shell 叠标与刷新重取。

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopViewPrefs } from "../lib/bridge/desktopLayer";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const viewPrefsSet = vi.fn();
const shellBadges = vi.fn();
const itemOrderReplace = vi.fn();
const zoneReplace = vi.fn();
vi.mock("../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopLayer")>();
  return {
    ...actual,
    desktopLayerViewPrefsSet: (prefs: unknown) => viewPrefsSet(prefs),
    desktopLayerShellBadges: (paths: string[], force?: boolean) => shellBadges(paths, force),
    desktopLayerItemOrderReplace: (order: string[]) => itemOrderReplace(order),
    desktopLayerZoneOverridesReplace: (overrides: Record<string, string>) => zoneReplace(overrides),
  };
});

vi.mock("../lib/bridge/files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/files")>();
  return {
    ...actual,
    fsThumbnail: () => Promise.resolve(null),
    fsWindowsNewMenuList: () =>
      Promise.resolve({ session: "new-session", items: [] as Array<{ id: number | null; label: string; disabled: boolean }> }),
    fsWindowsNewMenuDismiss: () => Promise.resolve(undefined),
  };
});

vi.mock("../lib/bridge/clipboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/clipboard")>();
  return { ...actual, clipboardReadFilesForPaste: () => Promise.resolve(null) };
});

vi.mock("../lib/errorReport", () => ({ reportError: vi.fn() }));

import DesktopIconSurface from "./DesktopIconSurface";
import { clearIconOverlayCache } from "./useIconOverlays";
import type { DesktopFileItem, DesktopFiles } from "../lib/bridge/desktopLayer";

function item(name: string, overrides: Partial<DesktopFileItem> = {}): DesktopFileItem {
  const path = `C:\\Users\\demo\\Desktop\\${name}`;
  return {
    id: path,
    name,
    path,
    is_dir: false,
    ext: "txt",
    size: 1,
    modified_ms: 1,
    auto_zone: "docs",
    zone: "docs",
    ...overrides,
  };
}

const FILES: DesktopFiles = {
  user_desktop: "C:\\Users\\demo\\Desktop",
  public_desktop: null,
  items: [
    item("Task_Dock", { is_dir: true, ext: "", zone: "dev", auto_zone: "dev" }),
    item("readme.md", { ext: "md" }),
  ],
};

function Harness({ initial }: { initial: DesktopFiles }) {
  const [files, setFiles] = useState(initial);
  return (
    <DesktopIconSurface
      files={files}
      loading={false}
      error={null}
      onRefresh={() => {}}
      onFiles={setFiles}
    />
  );
}

function openBlankMenu() {
  fireEvent.contextMenu(screen.getByTestId("desktop-layer-icons"), { clientX: 80, clientY: 90 });
}

beforeEach(() => {
  viewPrefsSet.mockReset();
  shellBadges.mockReset();
  shellBadges.mockResolvedValue({});
  itemOrderReplace.mockReset();
  itemOrderReplace.mockResolvedValue(FILES);
  zoneReplace.mockReset();
  zoneReplace.mockResolvedValue(FILES);
  clearIconOverlayCache();
});

afterEach(() => cleanup());

describe("DesktopIconSurface 视图设置与角标", () => {
  it("空白右键查看分组显示三个入口与默认勾选态，点击写入视图偏好", async () => {
    viewPrefsSet.mockImplementation(async (prefs: DesktopViewPrefs) => ({
      ...FILES,
      view_prefs: prefs,
    }));
    render(<Harness initial={FILES} />);
    openBlankMenu();
    const viewMenu = await screen.findByTestId("desktop-layer-view-menu");
    expect(viewMenu.textContent).toContain("查看");
    expect(viewMenu.textContent).toContain("刷新");
    const auto = screen.getByTestId("desktop-layer-auto-arrange");
    const snap = screen.getByTestId("desktop-layer-snap-grid");
    expect(auto.getAttribute("aria-checked")).toBe("false");
    expect(auto.textContent).toContain("自动排列图标");
    expect(snap.getAttribute("aria-checked")).toBe("true");
    expect(snap.textContent).toContain("将图标与网格对齐");
    expect(
      screen.getByTestId("desktop-layer-zone-docs").querySelector(".dli-grid")?.getAttribute("data-snap-grid"),
    ).toBe("true");

    fireEvent.click(auto);
    await waitFor(() =>
      expect(viewPrefsSet).toHaveBeenCalledWith({ auto_arrange: true, snap_to_grid: true, sort_by: "name", icon_size: "medium", show_icons: true }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    openBlankMenu();
    const autoAfter = await screen.findByTestId("desktop-layer-auto-arrange");
    expect(autoAfter.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByTestId("desktop-layer-snap-grid"));
    await waitFor(() =>
      expect(viewPrefsSet).toHaveBeenLastCalledWith({ auto_arrange: true, snap_to_grid: false, sort_by: "name", icon_size: "medium", show_icons: true }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      screen.getByTestId("desktop-layer-zone-docs").querySelector(".dli-grid")?.getAttribute("data-snap-grid"),
    ).toBe("false");
  });

  it("空白右键可切换排序方式、图标尺寸与显示开关并即时写入视图偏好", async () => {
    viewPrefsSet.mockImplementation(async (prefs: DesktopViewPrefs) => ({
      ...FILES,
      view_prefs: prefs,
    }));
    render(<Harness initial={FILES} />);
    const surface = screen.getByTestId("desktop-layer-icons");
    expect(surface.getAttribute("data-icon-size")).toBe("medium");
    expect(surface.getAttribute("data-show-icons")).toBe("true");

    openBlankMenu();
    expect(screen.getByTestId("desktop-layer-sort-menu").textContent).toContain("排序方式");
    expect(screen.getByTestId("desktop-layer-sort-name").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("desktop-layer-sort-date").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("desktop-layer-size-large").getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByTestId("desktop-layer-sort-date"));
    await waitFor(() =>
      expect(viewPrefsSet).toHaveBeenLastCalledWith({
        auto_arrange: true,
        snap_to_grid: true,
        sort_by: "date",
        icon_size: "medium",
        show_icons: true,
      }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    openBlankMenu();
    expect(screen.getByTestId("desktop-layer-sort-date").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("desktop-layer-size-large"));
    await waitFor(() =>
      expect(viewPrefsSet).toHaveBeenLastCalledWith({
        auto_arrange: true,
        snap_to_grid: true,
        sort_by: "date",
        icon_size: "large",
        show_icons: true,
      }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("desktop-layer-icons").getAttribute("data-icon-size")).toBe("large");

    openBlankMenu();
    fireEvent.click(screen.getByTestId("desktop-layer-show-icons"));
    await waitFor(() =>
      expect(viewPrefsSet).toHaveBeenLastCalledWith({
        auto_arrange: true,
        snap_to_grid: true,
        sort_by: "date",
        icon_size: "large",
        show_icons: false,
      }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("desktop-layer-icons").getAttribute("data-show-icons")).toBe("false");
  });

  it("空白右键可切换排序方向，方向写入视图偏好并回显勾选态", async () => {
    viewPrefsSet.mockImplementation(async (prefs: DesktopViewPrefs) => ({
      ...FILES,
      view_prefs: prefs,
    }));
    render(<Harness initial={FILES} />);
    openBlankMenu();
    const toggle = await screen.findByTestId("desktop-layer-sort-direction");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.textContent).toContain("升序排列");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(viewPrefsSet).toHaveBeenLastCalledWith({
        auto_arrange: false,
        snap_to_grid: true,
        sort_by: "name",
        sort_desc: true,
        icon_size: "medium",
        show_icons: true,
      }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    openBlankMenu();
    const toggleAfter = await screen.findByTestId("desktop-layer-sort-direction");
    expect(toggleAfter.getAttribute("aria-checked")).toBe("true");
    expect(toggleAfter.textContent).toContain("降序排列");
  });

  it("自动排列按文件夹优先与名称自然升序展示，并禁用手动排序拖拽", async () => {
    const autoFiles: DesktopFiles = {
      ...FILES,
      view_prefs: { auto_arrange: true, snap_to_grid: true, sort_by: "name", icon_size: "medium", show_icons: true },
      items: [
        item("b.txt"),
        item("a.txt"),
        item("ZFolder", { is_dir: true, ext: "" }),
        item("dev.ts", { ext: "ts", zone: "dev", auto_zone: "dev" }),
      ],
    };
    render(<DesktopIconSurface files={autoFiles} loading={false} error={null} onRefresh={() => {}} />);
    const docs = screen.getByTestId("desktop-layer-zone-docs");
    const names = within(docs)
      .getAllByTestId("desktop-layer-desktop-item")
      .map((node) => node.querySelector(".dli-item-name")?.textContent);
    expect(names).toEqual(["ZFolder", "a.txt", "b.txt"]);

    const source = within(docs).getAllByTestId("desktop-layer-desktop-item")[2];
    const target = within(docs).getAllByTestId("desktop-layer-desktop-item")[1];
    fireEvent.pointerDown(source, { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(target, { buttons: 1, pointerId: 1, clientX: 30, clientY: 30 });
    expect(target.getAttribute("data-drop-before")).toBeNull();
    expect(target.getAttribute("data-drop-after")).toBeNull();
    fireEvent.pointerUp(document, { pointerId: 1 });
    await Promise.resolve();
    expect(itemOrderReplace).not.toHaveBeenCalled();
  });

  it("批量读取 Shell 叠标并叠加到图标右下角，刷新代次变化时强制重取", async () => {
    const badgeMap = {
      "c:\\users\\demo\\desktop\\readme.md": "data:image/png;base64,QUJD",
    };
    shellBadges.mockResolvedValue(badgeMap);
    const { rerender } = render(
      <DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} refreshKey={0} />,
    );
    await waitFor(() => expect(shellBadges).toHaveBeenCalledWith(FILES.items.map((entry) => entry.path), false));
    const badges = await screen.findAllByTestId("desktop-layer-file-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0].getAttribute("src")).toBe("data:image/png;base64,QUJD");

    rerender(
      <DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} refreshKey={1} />,
    );
    await waitFor(() =>
      expect(shellBadges).toHaveBeenLastCalledWith(FILES.items.map((entry) => entry.path), true),
    );
  });

  it("按场景隐藏分区：编码场景不渲染文档资料分区，Ctrl+A 只选可见项", async () => {
    render(
      <DesktopIconSurface
        scene="coding"
        files={FILES}
        loading={false}
        error={null}
        onRefresh={() => {}}
      />,
    );
    expect(screen.queryByTestId("desktop-layer-zone-docs")).toBeNull();
    expect(screen.getByTestId("desktop-layer-zone-dev")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-zone-apps")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-zone-inbox")).toBeTruthy();
    expect(screen.getAllByTestId("desktop-layer-desktop-item")).toHaveLength(1);

    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    await waitFor(() =>
      expect(document.querySelectorAll('[data-testid="desktop-layer-desktop-item"][data-selected]')).toHaveLength(1),
    );
  });
});
