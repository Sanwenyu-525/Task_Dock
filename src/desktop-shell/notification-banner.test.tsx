/**
 * @vitest-environment jsdom
 */
//! 通知横幅窗口：队列展示、6.2 秒自动收起、悬停暂停、查看打开与失败重试、忽略/关闭。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("./useShellTheme", () => ({ useShellTheme: () => {} }));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    desktopShellNotificationBanners: vi.fn(async () => []),
    desktopShellDismissNotificationBanner: vi.fn(async () => []),
    desktopShellOpenNotificationBanner: vi.fn(async () => undefined),
    onDesktopShellNotificationBanner: vi.fn(async () => () => {}),
  };
});

import NotificationBannerApp, { BANNER_AUTO_DISMISS_MS } from "./NotificationBannerApp";
import {
  desktopShellDismissNotificationBanner,
  desktopShellNotificationBanners,
  desktopShellOpenNotificationBanner,
  onDesktopShellNotificationBanner,
  type DesktopShellNotificationBanner,
} from "../lib/bridge";

const bannersMock = vi.mocked(desktopShellNotificationBanners);
const dismissMock = vi.mocked(desktopShellDismissNotificationBanner);
const openMock = vi.mocked(desktopShellOpenNotificationBanner);
const listenMock = vi.mocked(onDesktopShellNotificationBanner);

const first: DesktopShellNotificationBanner = {
  key: "td-1",
  source: "taskdock",
  app_name: "专注",
  title: "专注完成",
  body: "本轮专注 25 分钟已完成。",
  created_at: new Date().toISOString(),
};

const second: DesktopShellNotificationBanner = {
  key: "sys-9",
  source: "system",
  app_name: "微信",
  title: "新消息",
  body: "晚上好",
  created_at: new Date().toISOString(),
};

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  bannersMock.mockReset();
  bannersMock.mockResolvedValue([]);
  dismissMock.mockReset();
  dismissMock.mockResolvedValue([]);
  openMock.mockReset();
  openMock.mockResolvedValue(undefined);
  listenMock.mockReset();
  listenMock.mockResolvedValue(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("NotificationBannerApp", () => {
  it("只展示队列首条，到时自动忽略并切到下一条", async () => {
    bannersMock.mockResolvedValueOnce([first, second]);
    dismissMock.mockResolvedValueOnce([second]);
    const { container } = render(<NotificationBannerApp />);
    await flush();

    expect(screen.getByText("专注完成")).toBeTruthy();
    expect(screen.getByText("Task Dock · 专注")).toBeTruthy();
    expect(screen.queryByText("新消息")).toBeNull();
    const bar = container.querySelector(".ds-banner-progress") as HTMLElement;
    expect(bar.style.animationDuration).toBe(`${BANNER_AUTO_DISMISS_MS}ms`);

    await advance(BANNER_AUTO_DISMISS_MS - 1);
    expect(dismissMock).not.toHaveBeenCalled();
    await advance(1);
    await flush();

    expect(dismissMock).toHaveBeenCalledWith("td-1");
    expect(screen.getByText("新消息")).toBeTruthy();
    expect(screen.queryByText("专注完成")).toBeNull();
  });

  it("悬停暂停计时，移出后继续剩余时间", async () => {
    bannersMock.mockResolvedValueOnce([first]);
    const { container } = render(<NotificationBannerApp />);
    await flush();
    const card = container.querySelector(".ds-banner-card") as HTMLElement;

    fireEvent.pointerOver(card);
    await advance(3000);
    expect(dismissMock).not.toHaveBeenCalled();
    expect(container.querySelector(".ds-banner-progress")?.classList.contains("is-paused")).toBe(true);

    fireEvent.pointerLeave(card);
    expect(container.querySelector(".ds-banner-progress")?.classList.contains("is-paused")).toBe(false);
    // 已超过原本 6.2 秒截止时间，但悬停期间不计时，恢复后仍需走完剩余 6.2 秒。
    await advance(3000);
    expect(dismissMock).not.toHaveBeenCalled();
    await advance(BANNER_AUTO_DISMISS_MS - 3000 - 1);
    expect(dismissMock).not.toHaveBeenCalled();
    await advance(1);
    await flush();
    expect(dismissMock).toHaveBeenCalledWith("td-1");
  });

  it("点击查看调用打开命令并刷新剩余队列；忽略与关闭不会触发打开", async () => {
    bannersMock.mockResolvedValueOnce([first, second]).mockResolvedValueOnce([second]);
    const user = { click: async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); await flush(); } };
    render(<NotificationBannerApp />);
    await flush();

    await user.click(screen.getByRole("button", { name: "查看" }));
    expect(openMock).toHaveBeenCalledWith("td-1");
    expect(screen.getByText("新消息")).toBeTruthy();

    dismissMock.mockResolvedValueOnce([]);
    await user.click(screen.getByRole("button", { name: "忽略" }));
    expect(openMock).toHaveBeenCalledTimes(1);
    expect(dismissMock).toHaveBeenCalledWith("sys-9");
    expect(screen.queryByText("新消息")).toBeNull();
  });

  it("关闭按钮只收起横幅不打开通知中心", async () => {
    bannersMock.mockResolvedValueOnce([first]);
    render(<NotificationBannerApp />);
    await flush();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "关闭通知" }));
    });
    await flush();
    expect(dismissMock).toHaveBeenCalledWith("td-1");
    expect(openMock).not.toHaveBeenCalled();
  });

  it("打开失败时保留当前条目并可重试", async () => {
    bannersMock
      .mockResolvedValueOnce([first])
      .mockResolvedValueOnce([]);
    openMock.mockRejectedValueOnce(new Error("panel unavailable")).mockResolvedValueOnce(undefined);
    render(<NotificationBannerApp />);
    await flush();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "查看" }));
    });
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("无法打开通知中心");
    expect(screen.getByText("专注完成")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
    });
    await flush();
    expect(openMock).toHaveBeenCalledTimes(2);
    expect(openMock).toHaveBeenLastCalledWith("td-1");
    expect(screen.queryByText("专注完成")).toBeNull();
  });

  it("接收后端队列事件并切换展示", async () => {
    bannersMock.mockResolvedValueOnce([]);
    render(<NotificationBannerApp />);
    await flush();
    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /打开通知中心$/ })).toBeNull();

    const callback = listenMock.mock.calls[0][0];
    await act(async () => {
      callback({ items: [second] });
    });
    expect(screen.getByText("新消息")).toBeTruthy();
    expect(screen.getByText("微信")).toBeTruthy();
  });
});