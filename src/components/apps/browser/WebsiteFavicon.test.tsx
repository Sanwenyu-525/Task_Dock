// @vitest-environment jsdom
//! 网站图标组件：加载 / 成功 / 失败回退 / 同 origin 共享 / 手动刷新。

import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import WebsiteFavicon from "./WebsiteFavicon";

const navMock = vi.hoisted(() => ({ navWebsiteFavicon: vi.fn() }));

vi.mock("../../../lib/navigation", () => ({
  navWebsiteFavicon: navMock.navWebsiteFavicon,
}));

function ok(dataUrl = "data:image/png;base64,AAAA") {
  return {
    data_url: dataUrl,
    mime: "image/png",
    source_url: "https://example.com/favicon.ico",
    fetched_at: "2026-12-01T00:00:00+00:00",
    cached: false,
  };
}

beforeEach(() => {
  navMock.navWebsiteFavicon.mockReset();
});

describe("WebsiteFavicon", () => {
  it("成功后展示真实图片", async () => {
    navMock.navWebsiteFavicon.mockResolvedValue(ok());
    const { container } = render(<WebsiteFavicon url="https://a1.example.com/page" />);
    expect(container.querySelector(".website-favicon.is-loading")).toBeTruthy();
    await waitFor(() => expect(container.querySelector("img.website-favicon")).toBeTruthy());
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledWith("https://a1.example.com/page", false);
  });

  it("失败回退默认图标并带提示", async () => {
    navMock.navWebsiteFavicon.mockRejectedValue(new Error("内网地址已拒绝"));
    const { container } = render(<WebsiteFavicon url="https://a2.example.com/" />);
    await waitFor(() => expect(container.querySelector(".website-favicon.is-fallback")).toBeTruthy());
    expect(container.querySelector(".website-favicon.is-fallback")?.getAttribute("title")).toContain(
      "图标不可用",
    );
  });

  it("同一 origin 只请求一次", async () => {
    navMock.navWebsiteFavicon.mockResolvedValue(ok());
    const { container } = render(
      <div>
        <WebsiteFavicon url="https://a3.example.com/one" />
        <WebsiteFavicon url="https://a3.example.com/two" />
      </div>,
    );
    await waitFor(() =>
      expect(container.querySelectorAll("img.website-favicon").length).toBe(2),
    );
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(1);
  });

  it("手动刷新绕过缓存并回报结果", async () => {
    navMock.navWebsiteFavicon.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok("data:image/png;base64,BBBB"));
    const onResult = vi.fn();
    const { rerender, container } = render(
      <WebsiteFavicon url="https://a4.example.com/" onResult={onResult} />,
    );
    await waitFor(() => expect(container.querySelector("img")).toBeTruthy());
    rerender(<WebsiteFavicon url="https://a4.example.com/" refreshKey={1} onResult={onResult} />);
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
    expect(navMock.navWebsiteFavicon).toHaveBeenLastCalledWith("https://a4.example.com/", true);
  });
});
