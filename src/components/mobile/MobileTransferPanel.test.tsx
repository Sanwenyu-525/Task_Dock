/**
 * @vitest-environment jsdom
 */
//! 手机互传页面级分区：文件互传 / 屏幕控制 / 手机投屏三个 pane 的挂载、切换与键盘导航。
//!
//! 子面板各自的数据加载由 VirtualDisplaySection.test.tsx、MobileCastSection.test.tsx 覆盖；
//! 这里只断言页面信息架构与「切换不保留旧 pane、重新进入重新挂载」的行为。

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const mounts = vi.hoisted(() => ({ screen: 0, files: 0, cast: 0 }));

vi.mock("../settings/MobileSyncSection", () => ({
  default: () => {
    mounts.files += 1;
    return <div>文件互传内容</div>;
  },
}));

vi.mock("./VirtualDisplaySection", () => ({
  default: () => {
    mounts.screen += 1;
    return <div>屏幕控制面板</div>;
  },
}));

vi.mock("./MobileCastSection", () => ({
  default: () => {
    mounts.cast += 1;
    return <div>手机投屏面板</div>;
  },
}));

import MobileTransferPanel from "./MobileTransferPanel";
import { requestMobilePane, takeMobilePane } from "../../lib/mobilePaneIntent";

afterEach(() => {
  cleanup();
  takeMobilePane();
  mounts.screen = 0;
  mounts.files = 0;
  mounts.cast = 0;
});

describe("MobileTransferPanel", () => {
  it("默认进入文件互传，另外两个窗格不挂载", () => {
    render(<MobileTransferPanel />);

    expect(screen.getByText("文件互传内容")).toBeTruthy();
    expect(screen.queryByText("屏幕控制面板")).toBeNull();
    expect(screen.queryByText("手机投屏面板")).toBeNull();
    expect(screen.getByRole("tab", { name: /文件互传/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(mounts.files).toBe(1);
    expect(mounts.screen).toBe(0);
    expect(mounts.cast).toBe(0);
  });

  it("切换到屏幕控制只挂载当前 pane，切回后重新挂载", async () => {
    const user = userEvent.setup();
    render(<MobileTransferPanel />);

    await user.click(screen.getByRole("tab", { name: /屏幕控制/ }));
    expect(screen.getByText("屏幕控制面板")).toBeTruthy();
    expect(screen.queryByText("文件互传内容")).toBeNull();
    expect(mounts.screen).toBe(1);

    await user.click(screen.getByRole("tab", { name: /文件互传/ }));
    expect(screen.getByText("文件互传内容")).toBeTruthy();
    expect(screen.queryByText("屏幕控制面板")).toBeNull();
    expect(mounts.screen).toBe(1);

    await user.click(screen.getByRole("tab", { name: /屏幕控制/ }));
    expect(screen.getByText("屏幕控制面板")).toBeTruthy();
    expect(mounts.screen).toBe(2);
  });

  it("手机投屏独立挂载，切走后卸载", async () => {
    const user = userEvent.setup();
    render(<MobileTransferPanel />);

    await user.click(screen.getByRole("tab", { name: /手机投屏/ }));
    expect(screen.getByText("手机投屏面板")).toBeTruthy();
    expect(screen.queryByText("文件互传内容")).toBeNull();
    expect(screen.queryByText("屏幕控制面板")).toBeNull();
    expect(mounts.cast).toBe(1);

    await user.click(screen.getByRole("tab", { name: /文件互传/ }));
    expect(screen.queryByText("手机投屏面板")).toBeNull();
  });

  it("根节点接入 ui-page-frame 查询容器，滚动体保留 mobile-body 容器", () => {
    const { container } = render(<MobileTransferPanel />);
    const root = container.querySelector(".mobile-transfer-panel");
    expect(root?.classList.contains("page-fill")).toBe(true);
    expect(root?.classList.contains("ui-page-frame")).toBe(true);
    const body = container.querySelector(".mobile-body");
    expect(body?.classList.contains("page-scroll")).toBe(true);
    expect(body?.classList.contains("mobile-body")).toBe(true);
  });

  it("页签只保留图标 + 标题的单行文字，说明交给页头副标题", () => {
    const { container } = render(<MobileTransferPanel />);
    const tabs = [...container.querySelectorAll<HTMLButtonElement>(".mobile-pane-tab")];
    expect(tabs.map((tab) => tab.textContent)).toEqual(["文件互传", "屏幕控制", "手机投屏"]);
    expect(container.querySelector(".mobile-pane-tab-hint")).toBeNull();
    for (const tab of tabs) {
      expect(tab.querySelector(".ui-horizontal-tab-label")).toBeTruthy();
    }
  });

  it("左右方向键在三个功能区之间循环移动，Home/End 跳到首尾", async () => {
    const user = userEvent.setup();
    render(<MobileTransferPanel />);

    screen.getByRole("tab", { name: /文件互传/ }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText("屏幕控制面板")).toBeTruthy();

    await user.keyboard("{ArrowRight}");
    expect(screen.getByText("手机投屏面板")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /手机投屏/ }).getAttribute("aria-selected")).toBe(
      "true",
    );

    // 末尾再右移回到第一个
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText("文件互传内容")).toBeTruthy();

    await user.keyboard("{End}");
    expect(screen.getByText("手机投屏面板")).toBeTruthy();

    await user.keyboard("{Home}");
    expect(screen.getByText("文件互传内容")).toBeTruthy();
  });

  it("跨窗口 sub 意图（胶囊「查看投屏画面 / 屏幕控制」）落到对应窗格且只消费一次", async () => {
    requestMobilePane("cast");
    render(<MobileTransferPanel />);
    expect(screen.getByText("手机投屏面板")).toBeTruthy();
    expect(screen.queryByText("文件互传内容")).toBeNull();

    cleanup();
    // 一次性消费：重新挂载回到默认「文件互传」，意图不残留
    render(<MobileTransferPanel />);
    expect(screen.getByText("文件互传内容")).toBeTruthy();

    // 页面已挂载时收到意图（同窗深链）也切到对应窗格
    requestMobilePane("screen");
    await waitFor(() => expect(screen.getByText("屏幕控制面板")).toBeTruthy());
  });
});