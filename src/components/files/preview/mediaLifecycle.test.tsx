/**
 * @vitest-environment jsdom
 *
 * R14.2 P1：媒体元素生命周期。
 *
 * 重点不是「DOM 里没有播放器」，而是卸载/切版本时媒体元素真的被 `pause()`、
 * `src` 被清空并 `load()`，且 token 恰好释放一次。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, act } from "@testing-library/react";

const bridgeMocks = vi.hoisted(() => ({
  fsPreviewMediaUrl: vi.fn(),
  fsReleasePreviewUrl: vi.fn(),
}));

vi.mock("../../../lib/bridge", () => bridgeMocks);
vi.mock("../../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
  }),
}));

import FileAudioPreview from "./FileAudioPreview";
import FileVideoPreview from "./FileVideoPreview";

const mediaMock = vi.mocked(bridgeMocks.fsPreviewMediaUrl);
const releaseMock = vi.mocked(bridgeMocks.fsReleasePreviewUrl);

let pauseSpy: ReturnType<typeof vi.spyOn>;
let loadSpy: ReturnType<typeof vi.spyOn>;
let playSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mediaMock.mockReset();
  releaseMock.mockReset().mockResolvedValue(undefined);
  pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("音频", () => {
  it("音频时长从未知变为有效再失效时，跳转滑块同步更新", async () => {
    mediaMock.mockResolvedValue("media://audio-duration");
    render(<FileAudioPreview path="D:\\a\\duration.mp3" name="duration.mp3" size={10} />);
    const el = await waitFor(() => {
      const node = document.querySelector("audio");
      expect(node?.getAttribute("src")).toBe("media://audio-duration");
      return node as HTMLAudioElement;
    });
    let duration = Infinity;
    Object.defineProperty(el, "duration", { configurable: true, get: () => duration });
    const seek = screen.getByRole("slider", { name: "fw.preview.audio.seek" }) as HTMLInputElement;

    fireEvent.loadedMetadata(el);
    expect(seek.disabled).toBe(true);
    expect(seek.max).toBe("0");

    duration = 95;
    fireEvent.durationChange(el);
    expect(seek.disabled).toBe(false);
    expect(seek.max).toBe("95");

    duration = NaN;
    fireEvent.durationChange(el);
    expect(seek.disabled).toBe(true);
    expect(seek.max).toBe("0");
  });


  it("卸载时 pause + 清空 src + load，token 只释放一次", async () => {
    mediaMock.mockResolvedValue("media://audio-1");
    const { unmount } = render(<FileAudioPreview path="D:\\a\\a.mp3" name="a.mp3" size={10} />);
    const el = await waitFor(() => {
      const node = document.querySelector("audio");
      expect(node).toBeTruthy();
      return node as HTMLAudioElement;
    });

    unmount();

    await waitFor(() => expect(pauseSpy).toHaveBeenCalled());
    await waitFor(() => expect(el.hasAttribute("src")).toBe(false));
    expect(loadSpy).toHaveBeenCalled();
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-1"));
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("播放失败（NotSupportedError）：停止元素、释放当前 token 并显示错误", async () => {
    mediaMock.mockResolvedValue("media://audio-bad");
    render(<FileAudioPreview path="D:\\a\\bad.mp3" name="bad.mp3" size={10} />);
    const el = await waitFor(() => {
      const node = document.querySelector("audio");
      expect(node).toBeTruthy();
      return node as HTMLAudioElement;
    });

    playSpy.mockRejectedValueOnce(Object.assign(new Error("decode failed"), { name: "NotSupportedError" }));
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());

    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
    expect(el.hasAttribute("src")).toBe(false);
    // 失败必须释放活跃 token，不能挂着等 TTL。
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-bad"));
    expect(releaseMock).toHaveBeenCalledTimes(1);
    // 也已经没有媒体元素：hook 清空了 URL，内容切到错误态。
    expect(document.querySelector("audio")).toBeNull();
  });

  it("解码失败（error 事件）：释放 token，之后卸载不重复释放", async () => {
    mediaMock.mockResolvedValue("media://audio-err");
    const { unmount } = render(<FileAudioPreview path="D:\\a\\x.mp3" name="x.mp3" size={10} />);
    const el = await waitFor(() => {
      const node = document.querySelector("audio");
      expect(node).toBeTruthy();
      return node as HTMLAudioElement;
    });
    Object.defineProperty(el, "error", { configurable: true, value: { code: 4 } });
    fireEvent.error(el);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-err"));
    expect(releaseMock).toHaveBeenCalledTimes(1);

    unmount();
    await waitFor(() => expect(pauseSpy).toHaveBeenCalled());
    // 卸载清理不得再发一次释放 IPC。
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("失败后点击重试：旧 token 只释放一次，新 token 重新登记", async () => {
    mediaMock.mockResolvedValueOnce("media://audio-r1").mockResolvedValueOnce("media://audio-r2");
    render(<FileAudioPreview path="D:\\a\\r.mp3" name="r.mp3" size={10} />);
    const el = await waitFor(() => {
      const node = document.querySelector("audio");
      expect(node?.getAttribute("src")).toBe("media://audio-r1");
      return node as HTMLAudioElement;
    });
    Object.defineProperty(el, "error", { configurable: true, value: { code: 4 } });
    fireEvent.error(el);
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-r1"));
    expect(releaseMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    await waitFor(() => expect(mediaMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://audio-r2"));
    // 旧 token 不会因为重试再释放一次。
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("失败后快速关闭：释放恰好一次，不留下二次释放", async () => {
    mediaMock.mockResolvedValue("media://audio-fast");
    const { unmount } = render(<FileAudioPreview path="D:\\a\\f.mp3" name="f.mp3" size={10} />);
    const el = await waitFor(() => {
      const node = document.querySelector("audio");
      expect(node).toBeTruthy();
      return node as HTMLAudioElement;
    });
    Object.defineProperty(el, "error", { configurable: true, value: { code: 4 } });
    fireEvent.error(el);
    unmount();
    await waitFor(() => expect(releaseMock).toHaveBeenCalledTimes(1));
    expect(releaseMock).toHaveBeenCalledWith("media://audio-fast");
  });

  // 50 次「渲染 → 失败 → 重试」串行循环，单次约 100ms，默认 5s 超时在负载下会误报；
  // 断言不变，这里只放宽该压测用例自己的超时。
  it("连续 50 次失败后重试：每个 token 恰好释放一次，不泄漏", { timeout: 20_000 }, async () => {
    let seq = 0;
    mediaMock.mockImplementation(async () => {
      seq += 1;
      return `media://audio-fail-${seq}`;
    });
    render(<FileAudioPreview path="D:\\a\\loop.mp3" name="loop.mp3" size={10} />);
    for (let i = 1; i <= 50; i += 1) {
      await waitFor(() => expect(mediaMock).toHaveBeenCalledTimes(i));
      const el = await waitFor(() => {
        const node = document.querySelector("audio");
        expect(node?.getAttribute("src")).toBe(`media://audio-fail-${i}`);
        return node as HTMLAudioElement;
      });
      Object.defineProperty(el, "error", { configurable: true, value: { code: 4 } });
      fireEvent.error(el);
      await waitFor(() => expect(releaseMock).toHaveBeenCalledWith(`media://audio-fail-${i}`));
      if (i < 50) {
        fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
      }
    }
    expect(releaseMock).toHaveBeenCalledTimes(50);
    expect(new Set(releaseMock.mock.calls.map(([url]) => url as string)).size).toBe(50);
    expect(document.querySelector("audio")).toBeNull();
  });

  it("播放请求进行中用户主动暂停：AbortError 不显示错误", async () => {
    mediaMock.mockResolvedValue("media://audio-slow");
    render(<FileAudioPreview path="D:\\a\\slow.mp3" name="slow.mp3" size={10} />);
    const el = await waitFor(() => {
      const node = document.querySelector("audio");
      expect(node).toBeTruthy();
      return node as HTMLAudioElement;
    });
    let paused = true;
    Object.defineProperty(el, "paused", { configurable: true, get: () => paused });
    let rejectPlay!: (error: unknown) => void;
    playSpy.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectPlay = reject;
        }),
    );

    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));
    // 播放已开始（WebView 里 paused 变 false），用户点同一个按钮暂停。
    paused = false;
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));

    await act(async () => {
      rejectPlay(new DOMException("play interrupted by pause", "AbortError"));
      await Promise.resolve();
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(releaseMock).not.toHaveBeenCalled();
    expect(document.querySelector("audio")).toBeTruthy();
  });

  it("播放请求进行中切换文件：旧 Promise 被拒绝也不污染新实例", async () => {
    mediaMock.mockResolvedValueOnce("media://audio-old").mockResolvedValueOnce("media://audio-new");
    const { rerender } = render(<FileAudioPreview path="D:\\a\\old.mp3" name="old.mp3" size={10} />);
    const oldEl = await waitFor(() => {
      const node = document.querySelector("audio");
      expect(node?.getAttribute("src")).toBe("media://audio-old");
      return node as HTMLAudioElement;
    });
    let rejectOld!: (error: unknown) => void;
    playSpy.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectOld = reject;
        }),
    );
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));

    rerender(<FileAudioPreview path="D:\\a\\new.mp3" name="new.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://audio-new"));

    await act(async () => {
      rejectOld(new DOMException("play interrupted by load", "AbortError"));
      await Promise.resolve();
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://audio-new");
    // 旧 token 已因路径切换释放；新 token 仍活跃。
    expect(releaseMock).toHaveBeenCalledWith("media://audio-old");
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(oldEl.hasAttribute("src")).toBe(false);
  });

  it("版本切换：旧音频先停止并释放旧 token，新版本重新取 URL", async () => {
    mediaMock.mockResolvedValueOnce("media://audio-v1").mockResolvedValueOnce("media://audio-v2");
    const { rerender } = render(<FileAudioPreview path="D:\\a\\a.mp3" name="a.mp3" size={10} revisionKey="v1" />);
    const first = await waitFor(() => {
      const node = document.querySelector("audio");
      expect(node?.getAttribute("src")).toBe("media://audio-v1");
      return node as HTMLAudioElement;
    });

    rerender(<FileAudioPreview path="D:\\a\\a.mp3" name="a.mp3" size={20} revisionKey="v2" />);
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://audio-v2"));

    expect(pauseSpy).toHaveBeenCalled();
    expect(first.hasAttribute("src")).toBe(false);
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-v1"));
  });

  it("连续 50 次版本切换：每个 token 恰好释放一次，不重复释放", { timeout: 20_000 }, async () => {
    let seq = 0;
    mediaMock.mockImplementation(async () => {
      seq += 1;
      return `media://audio-${seq}`;
    });
    const { rerender } = render(<FileAudioPreview path="D:\\a\\a.mp3" name="a.mp3" size={10} revisionKey="v0" />);
    await waitFor(() => expect(mediaMock).toHaveBeenCalledTimes(1));

    for (let i = 1; i <= 50; i += 1) {
      rerender(<FileAudioPreview path="D:\\a\\a.mp3" name="a.mp3" size={10 + i} revisionKey={`v${i}`} />);
      await waitFor(() => expect(mediaMock).toHaveBeenCalledTimes(i + 1));
    }

    cleanup();
    await waitFor(() => expect(releaseMock).toHaveBeenCalledTimes(51));
    const released = releaseMock.mock.calls.map(([url]) => url as string);
    expect(new Set(released).size).toBe(51);
    expect(pauseSpy.mock.calls.length).toBeGreaterThanOrEqual(51);
  });

  // ── R14.2.2 P2-05：play() 拒绝的错误分类 ────────────────────────────────
  it("NotAllowedError：显示播放被策略阻止的提示，并释放当前 token", async () => {
    mediaMock.mockResolvedValue("media://audio-blocked");
    render(<FileAudioPreview path="D:\\a\\blocked.mp3" name="blocked.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")).toBeTruthy());

    playSpy.mockRejectedValueOnce(new DOMException("play blocked", "NotAllowedError"));
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));

    const alert = await waitFor(() => screen.getByRole("alert"));
    expect(alert.textContent).toContain("fw.preview.playbackBlocked");
    expect(alert.textContent).not.toContain("fw.preview.playbackFailed");
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-blocked"));
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(document.querySelector("audio")).toBeNull();
  });

  it("NotSupportedError：显示格式/解码错误提示（与权限阻止区分）", async () => {
    mediaMock.mockResolvedValue("media://audio-unsupported");
    render(<FileAudioPreview path="D:\\a\\u.mp3" name="u.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")).toBeTruthy());

    playSpy.mockRejectedValueOnce(new DOMException("no decoder", "NotSupportedError"));
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));

    const alert = await waitFor(() => screen.getByRole("alert"));
    expect(alert.textContent).toContain("fw.preview.playbackFormat");
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-unsupported"));
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("EncodingError：同样归为格式/解码错误", async () => {
    mediaMock.mockResolvedValue("media://audio-encoding");
    render(<FileAudioPreview path="D:\\a\\e.mp3" name="e.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")).toBeTruthy());

    playSpy.mockRejectedValueOnce(new DOMException("bad bytes", "EncodingError"));
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));

    const alert = await waitFor(() => screen.getByRole("alert"));
    expect(alert.textContent).toContain("fw.preview.playbackFormat");
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-encoding"));
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("普通 Error（无 name）：给通用播放失败反馈，不再静默吞掉", async () => {
    mediaMock.mockResolvedValue("media://audio-generic");
    render(<FileAudioPreview path="D:\\a\\g.mp3" name="g.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")).toBeTruthy());

    playSpy.mockRejectedValueOnce(new Error("device busy"));
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));

    const alert = await waitFor(() => screen.getByRole("alert"));
    expect(alert.textContent).toContain("fw.preview.playbackError");
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-generic"));
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(document.querySelector("audio")).toBeNull();
  });

  it("AbortError（元素仍挂载且未暂停）：不显示错误、不动 token", async () => {
    mediaMock.mockResolvedValue("media://audio-abort");
    render(<FileAudioPreview path="D:\\a\\ab.mp3" name="ab.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")).toBeTruthy());

    playSpy.mockRejectedValueOnce(new DOMException("interrupted", "AbortError"));
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(releaseMock).not.toHaveBeenCalled();
    expect(document.querySelector("audio")).toBeTruthy();
  });

  it("已卸载元素的晚到 rejection：不报错、不重复释放", async () => {
    mediaMock.mockResolvedValue("media://audio-late");
    const { unmount } = render(<FileAudioPreview path="D:\\a\\late.mp3" name="late.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")).toBeTruthy());

    let rejectLate!: (error: unknown) => void;
    playSpy.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectLate = reject;
        }),
    );
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));
    unmount();
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-late"));

    await act(async () => {
      rejectLate(new Error("late failure"));
      await Promise.resolve();
    });

    expect(screen.queryByRole("alert")).toBeNull();
    // 卸载时已释放一次；晚到的 rejection 不能再发一次。
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("新媒体实例存在时旧 rejection（普通 Error）到达：不污染新实例", async () => {
    mediaMock.mockResolvedValueOnce("media://audio-old2").mockResolvedValueOnce("media://audio-new2");
    const { rerender } = render(<FileAudioPreview path="D:\\a\\old2.mp3" name="old2.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://audio-old2"));

    let rejectOld!: (error: unknown) => void;
    playSpy.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectOld = reject;
        }),
    );
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));

    rerender(<FileAudioPreview path="D:\\a\\new2.mp3" name="new2.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://audio-new2"));

    await act(async () => {
      rejectOld(new Error("old promise failed"));
      await Promise.resolve();
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://audio-new2");
    expect(releaseMock).toHaveBeenCalledWith("media://audio-old2");
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("失败 → 重试 → 关闭：两个 token 各释放一次，无泄漏", async () => {
    mediaMock.mockResolvedValueOnce("media://audio-t1").mockResolvedValueOnce("media://audio-t2");
    const { unmount } = render(<FileAudioPreview path="D:\\a\\t.mp3" name="t.mp3" size={10} />);
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://audio-t1"));

    playSpy.mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"));
    fireEvent.click(screen.getByLabelText("fw.preview.audio.play"));
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://audio-t1"));
    expect(releaseMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://audio-t2"));
    expect(releaseMock).toHaveBeenCalledTimes(1);

    unmount();
    await waitFor(() => expect(releaseMock).toHaveBeenCalledTimes(2));
    const released = releaseMock.mock.calls.map(([url]) => url as string);
    expect(released).toEqual(["media://audio-t1", "media://audio-t2"]);
  });
});

describe("视频", () => {
  it("卸载时 pause + 清空 src + load，token 只释放一次", async () => {
    mediaMock.mockResolvedValue("media://video-1");
    const { unmount } = render(<FileVideoPreview path="D:\\a\\a.mp4" name="a.mp4" size={10} />);
    const el = await waitFor(() => {
      const node = document.querySelector("video");
      expect(node).toBeTruthy();
      return node as HTMLVideoElement;
    });

    unmount();

    await waitFor(() => expect(pauseSpy).toHaveBeenCalled());
    await waitFor(() => expect(el.hasAttribute("src")).toBe(false));
    expect(loadSpy).toHaveBeenCalled();
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://video-1"));
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("解码失败后停止视频、释放 token 并显示错误", async () => {
    mediaMock.mockResolvedValue("media://video-bad");
    const { unmount } = render(<FileVideoPreview path="D:\\a\\bad.mp4" name="bad.mp4" size={10} />);
    const el = await waitFor(() => {
      const node = document.querySelector("video");
      expect(node).toBeTruthy();
      return node as HTMLVideoElement;
    });

    fireEvent.error(el);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
    expect(el.hasAttribute("src")).toBe(false);
    await waitFor(() => expect(releaseMock).toHaveBeenCalledWith("media://video-bad"));
    expect(releaseMock).toHaveBeenCalledTimes(1);

    // 失败后再卸载：token 已经释放过，不得重复发 IPC。
    unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});
