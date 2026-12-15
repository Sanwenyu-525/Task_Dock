// @vitest-environment jsdom
//! 网站图标组件：加载 / 成功 / 失败回退 / 同 origin 共享 / 手动刷新。

import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import WebsiteFavicon from "./WebsiteFavicon";
import {
  faviconCacheEntryForTests,
  refreshWebsiteFavicon,
  resetFaviconCacheForTests,
} from "./websiteFaviconCache";

const navMock = vi.hoisted(() => ({ navWebsiteFavicon: vi.fn() }));

vi.mock("../../lib/navigation", () => ({
  navWebsiteFavicon: navMock.navWebsiteFavicon,
}));

function ok(dataUrl = "data:image/png;base64,AAAA") {
  return {
    data_url: dataUrl,
    mime: "image/png",
    source_url: "https://example.com/favicon.ico",
    fetched_at: new Date().toISOString(),
    cached: false,
  };
}

beforeEach(() => {
  resetFaviconCacheForTests();
  navMock.navWebsiteFavicon.mockReset();
});

afterEach(cleanup);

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

  it("超过200条同域不同路径保持共享快照且只请求一次", async () => {
    navMock.navWebsiteFavicon.mockResolvedValue(ok());
    const urls = Array.from({ length: 205 }, (_, index) => `https://shared.example.com/page/${index}`);
    const view = (name: string) => <div>{urls.map((url) => (
      <WebsiteFavicon key={url} url={url} name={name} />
    ))}</div>;
    const { container, rerender } = render(view("初次打开"));
    await waitFor(() => expect(container.querySelectorAll("img.website-favicon")).toHaveLength(205));
    rerender(view("重新渲染"));
    expect(container.querySelectorAll("img.website-favicon")).toHaveLength(205);
    expect(container.querySelector(".is-loading")).toBeNull();
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(1);
  });

  it("超过200个挂载中的origin不会被逐出，卸载后仍限制最近缓存", async () => {
    navMock.navWebsiteFavicon.mockResolvedValue(ok());
    const urls = Array.from({ length: 205 }, (_, index) => `https://site-${index}.example.com/page`);
    const view = (name: string) => <div>{urls.map((url) => (
      <WebsiteFavicon key={url} url={url} name={name} />
    ))}</div>;
    const { container, rerender, unmount } = render(view("初次打开"));
    await waitFor(() => expect(container.querySelectorAll("img.website-favicon")).toHaveLength(205));
    rerender(view("重新渲染"));
    expect(container.querySelectorAll("img.website-favicon")).toHaveLength(205);
    expect(container.querySelector(".is-loading")).toBeNull();
    expect(urls.every((url) => faviconCacheEntryForTests(url) !== null)).toBe(true);
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(205);
    unmount();
    expect(urls.filter((url) => faviconCacheEntryForTests(url) !== null)).toHaveLength(200);
    expect(faviconCacheEntryForTests(urls[0])).toBeNull();
    expect(faviconCacheEntryForTests(urls[204])).toBeTruthy();
  });

  it("已卸载的在途请求完成后也只保留200个最近origin", async () => {
    let finish!: (result: ReturnType<typeof ok>) => void;
    navMock.navWebsiteFavicon.mockReturnValue(new Promise<ReturnType<typeof ok>>((resolve) => {
      finish = resolve;
    }));
    const urls = Array.from({ length: 205 }, (_, index) => `https://pending-${index}.example.com/`);
    const { unmount } = render(<div>{urls.map((url) => <WebsiteFavicon key={url} url={url} />)}</div>);
    await waitFor(() => expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(4));
    unmount();
    await act(async () => finish(ok()));
    await waitFor(() => expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(205));
    expect(urls.filter((url) => faviconCacheEntryForTests(url) !== null)).toHaveLength(200);
  });

  it("冷却结束后同次挂载重绘保留备用图标，重新挂载允许重试", async () => {
    navMock.navWebsiteFavicon.mockRejectedValueOnce(new Error("暂时不可用")).mockResolvedValueOnce(ok());
    const url = "https://cooldown.example.com/";
    const { container, rerender, unmount } = render(<WebsiteFavicon url={url} name="Cold" />);
    await waitFor(() => expect(container.querySelector(".website-favicon.is-fallback")).toBeTruthy());
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 31_000);
    try {
      rerender(<WebsiteFavicon url={url} name="Cold again" />);
      expect(container.querySelector(".website-favicon.is-fallback")).toBeTruthy();
      expect(container.querySelector(".website-favicon.is-loading")).toBeNull();
      expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(now + 8 * 86400000);
      rerender(<WebsiteFavicon url={url} name="Still cold" />);
      expect(container.querySelector(".website-favicon.is-fallback")).toBeTruthy();
      unmount();
      const retry = render(<WebsiteFavicon url={url} />);
      await waitFor(() => expect(retry.container.querySelector("img.website-favicon")).toBeTruthy());
      expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it("手动刷新绕过缓存并回报结果", async () => {
    navMock.navWebsiteFavicon.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok("data:image/png;base64,BBBB"));
    const url = "https://a4.example.com/";
    const { container } = render(<WebsiteFavicon url={url} />);
    await waitFor(() => expect(container.querySelector("img")).toBeTruthy());
    await act(async () => { await refreshWebsiteFavicon(url); });
    expect(container.querySelector("img")?.src).toBe("data:image/png;base64,BBBB");
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
    expect(navMock.navWebsiteFavicon).toHaveBeenLastCalledWith(url, true);
  });

  it("在途普通请求被强刷取代，两张卡片同步，随后可从另一张卡片再刷新", async () => {
    let finishNormal!: (result: ReturnType<typeof ok>) => void;
    let finishForce!: (result: ReturnType<typeof ok>) => void;
    const normal = new Promise<ReturnType<typeof ok>>((resolve) => { finishNormal = resolve; });
    const forced = new Promise<ReturnType<typeof ok>>((resolve) => { finishForce = resolve; });
    navMock.navWebsiteFavicon.mockReturnValueOnce(normal).mockReturnValueOnce(forced)
      .mockResolvedValueOnce(ok("data:image/png;base64,CCCC"));
    const { container } = render(
      <div>
        <WebsiteFavicon url="https://race.example.com/one" />
        <WebsiteFavicon url="https://race.example.com/two" />
      </div>,
    );
    await waitFor(() => expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(1));
    const firstRefresh = refreshWebsiteFavicon("https://race.example.com/one");
    await act(async () => finishNormal(ok()));
    expect(navMock.navWebsiteFavicon).toHaveBeenLastCalledWith("https://race.example.com/one", true);
    expect(container.querySelectorAll("img")).toHaveLength(0);
    await act(async () => {
      finishForce(ok("data:image/png;base64,BBBB"));
      await firstRefresh;
    });
    expect([...container.querySelectorAll("img")].map((img) => img.src)).toEqual([
      "data:image/png;base64,BBBB", "data:image/png;base64,BBBB",
    ]);
    await act(async () => { await refreshWebsiteFavicon("https://race.example.com/two"); });
    expect(navMock.navWebsiteFavicon).toHaveBeenLastCalledWith("https://race.example.com/two", true);
    expect([...container.querySelectorAll("img")].map((img) => img.src)).toEqual([
      "data:image/png;base64,CCCC", "data:image/png;base64,CCCC",
    ]);
  });

  it("同源并发手动刷新复用同一请求，完成后允许再次刷新", async () => {
    let finish!: (result: ReturnType<typeof ok>) => void;
    navMock.navWebsiteFavicon.mockReturnValueOnce(new Promise<ReturnType<typeof ok>>((resolve) => {
      finish = resolve;
    })).mockResolvedValueOnce(ok("data:image/png;base64,CCCC"));
    const first = refreshWebsiteFavicon("https://manual.example.com/one");
    const second = refreshWebsiteFavicon("https://manual.example.com/two");
    expect(second).toBe(first);
    await waitFor(() => expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(1));
    await act(async () => {
      finish(ok());
      await first;
    });
    await refreshWebsiteFavicon("https://manual.example.com/two");
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
    expect(navMock.navWebsiteFavicon).toHaveBeenLastCalledWith("https://manual.example.com/two", true);
  });

  it("手动刷新失败向调用方报错并保留已有图标，重新挂载不重放刷新", async () => {
    navMock.navWebsiteFavicon.mockResolvedValueOnce(ok()).mockRejectedValueOnce(new Error("刷新失败"));
    const url = "https://manual-failed.example.com/";
    const first = render(<WebsiteFavicon url={url} />);
    await waitFor(() => expect(first.container.querySelector("img")).toBeTruthy());
    await act(async () => { await expect(refreshWebsiteFavicon(url)).rejects.toThrow("刷新失败"); });
    expect(first.container.querySelector("img")?.src).toBe("data:image/png;base64,AAAA");
    first.unmount();
    const second = render(<WebsiteFavicon url={url} />);
    expect(second.container.querySelector("img")?.src).toBe("data:image/png;base64,AAAA");
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
  });

  it("手动刷新后编辑网址只普通加载新origin，重绘和重挂载不重放刷新", async () => {
    navMock.navWebsiteFavicon.mockResolvedValue(ok());
    const firstUrl = "https://manual-edit.example.com/";
    const secondUrl = "https://manual-edited.example.com/new";
    const first = render(<WebsiteFavicon url={firstUrl} />);
    await waitFor(() => expect(first.container.querySelector("img")).toBeTruthy());
    await act(async () => { await refreshWebsiteFavicon(firstUrl); });
    first.rerender(<WebsiteFavicon url={secondUrl} />);
    await waitFor(() => expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(3));
    expect(navMock.navWebsiteFavicon).toHaveBeenLastCalledWith(secondUrl, false);
    first.rerender(<WebsiteFavicon url={secondUrl} name="重新渲染" />);
    first.unmount();
    render(<WebsiteFavicon url={secondUrl} />);
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(3);
    expect(navMock.navWebsiteFavicon.mock.calls.filter(([, force]) => force)).toHaveLength(1);
  });

  it("手动刷新origin被200条LRU淘汰后重新挂载只普通加载", async () => {
    navMock.navWebsiteFavicon.mockResolvedValue(ok());
    const url = "https://manual-evicted.example.com/";
    const first = render(<WebsiteFavicon url={url} />);
    await waitFor(() => expect(first.container.querySelector("img")).toBeTruthy());
    await act(async () => { await refreshWebsiteFavicon(url); });
    first.unmount();
    const urls = Array.from({ length: 205 }, (_, index) => `https://eviction-${index}.example.com/`);
    const other = render(<div>{urls.map((item) => <WebsiteFavicon key={item} url={item} />)}</div>);
    await waitFor(() => expect(other.container.querySelectorAll("img")).toHaveLength(205));
    other.unmount();
    expect(faviconCacheEntryForTests(url)).toBeNull();
    const remounted = render(<WebsiteFavicon url={url} />);
    await waitFor(() => expect(remounted.container.querySelector("img")).toBeTruthy());
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(208);
    expect(navMock.navWebsiteFavicon).toHaveBeenLastCalledWith(url, false);
    expect(navMock.navWebsiteFavicon.mock.calls.filter(([, force]) => force)).toHaveLength(1);
  });

  it("渲染失败只重试一次，冷却期内重新进入仍显示首字母", async () => {
    navMock.navWebsiteFavicon.mockResolvedValue(ok());
    const url = "https://broken.example.com/";
    const { unmount, container } = render(<WebsiteFavicon url={url} name="Broken" />);
    await waitFor(() => expect(container.querySelector("img")).toBeTruthy());
    fireEvent.error(container.querySelector("img")!);
    await waitFor(() => expect(container.querySelector("img")).toBeTruthy());
    fireEvent.error(container.querySelector("img")!);
    await waitFor(() => expect(container.querySelector(".website-favicon-letter")?.textContent).toBe("B"));
    unmount();
    const second = render(<WebsiteFavicon url={url} name="Broken" />);
    expect(second.container.querySelector(".website-favicon-letter")?.textContent).toBe("B");
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
    expect(navMock.navWebsiteFavicon.mock.calls.every(([, force]) => force === false)).toBe(true);
  });

  it("后端时间超过七天时重新挂载会取新图标", async () => {
    navMock.navWebsiteFavicon
      .mockResolvedValueOnce({ ...ok(), fetched_at: new Date(Date.now() - 8 * 86400000).toISOString() })
      .mockResolvedValueOnce(ok("data:image/png;base64,BBBB"));
    const url = "https://expiry.example.com/";
    const first = render(<WebsiteFavicon url={url} />);
    await waitFor(() => expect(first.container.querySelector("img")?.src).toContain("AAAA"));
    first.unmount();
    const second = render(<WebsiteFavicon url={url} />);
    await waitFor(() => expect(second.container.querySelector("img")?.src).toContain("BBBB"));
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
  });
});
