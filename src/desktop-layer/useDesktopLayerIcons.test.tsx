// @vitest-environment jsdom
//! 桌面文件数据源：前台保活监听、目录变更事件防抖重载、离开前台停止定时器。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const desktopFiles = vi.fn();
const touchWatch = vi.fn();
const listeners: Array<{ event: string; cb: (payload: unknown) => void; unlisten: () => void }> = [];
const unlisten = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, cb: (evt: { payload: unknown }) => void) => {
    listeners.push({ event, cb: (payload) => cb({ payload }), unlisten });
    return unlisten;
  }),
}));

vi.mock("../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopLayer")>();
  return {
    ...actual,
    desktopLayerDesktopFiles: () => desktopFiles(),
    desktopLayerTouchDesktopWatch: () => touchWatch(),
  };
});

vi.mock("../lib/filesWorkspace/dirCache", () => ({
  DIR_CHANGED_EVENT: "fs-dir-changed",
}));

import { useDesktopLayerIcons, DESKTOP_WATCH_TOUCH_MS } from "./useDesktopLayerIcons";

const FILES = {
  user_desktop: "C:\\Users\\demo\\Desktop",
  public_desktop: "C:\\Users\\Public\\Desktop",
  items: [
    {
      id: "C:\\Users\\demo\\Desktop\\readme.md",
      name: "readme.md",
      path: "C:\\Users\\demo\\Desktop\\readme.md",
      is_dir: false,
      ext: "md",
      size: 1,
      modified_ms: 1,
      zone: "docs",
      auto_zone: "docs",
    },
  ],
  zone_overrides: {},
  item_order: [],
  view_prefs: { auto_arrange: false, snap_to_grid: true, sort_by: "name", icon_size: "medium", show_icons: true },
};

function Probe({ active }: { active: boolean }) {
  const data = useDesktopLayerIcons(active);
  return (
    <div
      data-testid="probe"
      data-refresh={data.refreshKey}
      data-count={data.files?.items.length ?? 0}
    />
  );
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  desktopFiles.mockReset();
  desktopFiles.mockResolvedValue(FILES);
  touchWatch.mockReset();
  touchWatch.mockResolvedValue(2);
  unlisten.mockReset();
  listeners.length = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useDesktopLayerIcons", () => {
  it("前台立即保活并每 30s 续期，桌面根目录变更事件防抖后重载", async () => {
    render(<Probe active />);
    await flush();
    expect(screen.getByTestId("probe").getAttribute("data-count")).toBe("1");
    expect(desktopFiles).toHaveBeenCalledTimes(1);
    expect(touchWatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(DESKTOP_WATCH_TOUCH_MS);
      await Promise.resolve();
    });
    expect(touchWatch).toHaveBeenCalledTimes(2);

    const event = listeners.find((entry) => entry.event === "fs-dir-changed");
    expect(event).toBeTruthy();
    act(() => {
      event?.cb({ path: "D:\\Other\\Folder" });
      vi.advanceTimersByTime(300);
    });
    await flush();
    expect(desktopFiles).toHaveBeenCalledTimes(1);

    act(() => {
      event?.cb({ path: "C:\\Users\\demo\\Desktop" });
    });
    await act(async () => {
      vi.advanceTimersByTime(249);
    });
    expect(desktopFiles).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    await flush();
    expect(desktopFiles).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("probe").getAttribute("data-refresh")).toBe("1");
  });

  it("离开桌面前台后清理定时器与事件订阅，再次激活重新读取", async () => {
    const { rerender } = render(<Probe active />);
    await flush();
    expect(touchWatch).toHaveBeenCalledTimes(1);

    rerender(<Probe active={false} />);
    await flush();
    expect(unlisten).toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(DESKTOP_WATCH_TOUCH_MS * 2);
    });
    expect(touchWatch).toHaveBeenCalledTimes(1);
    expect(desktopFiles).toHaveBeenCalledTimes(1);

    rerender(<Probe active />);
    await flush();
    expect(touchWatch).toHaveBeenCalledTimes(2);
    expect(desktopFiles).toHaveBeenCalledTimes(2);
  });
});