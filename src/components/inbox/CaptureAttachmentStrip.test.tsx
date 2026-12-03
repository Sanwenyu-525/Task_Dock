/**
 * @vitest-environment jsdom
 */
//! 收集箱图片附件：缩略图数量、超过 4 张折叠、点击查看大图与左右切换。
//! 图片字节都在后端，这里只验证「按 ID 读取 + 展示」的编排。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import type { CaptureAttachment } from "../../lib/bridge";
import { useUiStore } from "../../store/useUiStore";
import { __resetLocaleForTests, setLocalePreference } from "../../i18n";

const bridge = vi.hoisted(() => ({
  quickCaptureAttachmentThumb: vi.fn(),
  quickCaptureAttachmentPreview: vi.fn(),
  quickCaptureAttachmentToShelf: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bridge")>()),
  ...bridge,
}));

import CaptureAttachmentStrip from "./CaptureAttachmentStrip";

function attachment(id: string): CaptureAttachment {
  return { id, mime: "image/png", byte_size: 2048, width: 640, height: 360, position: 0 };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetLocaleForTests();
  bridge.quickCaptureAttachmentThumb.mockImplementation(async (id: string) => `data:image/png;base64,${id}`);
  bridge.quickCaptureAttachmentPreview.mockImplementation(
    async (id: string) => `data:image/png;base64,full-${id}`,
  );
  bridge.quickCaptureAttachmentToShelf.mockResolvedValue(undefined);
  useUiStore.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  __resetLocaleForTests();
});

describe("收集箱图片附件", () => {
  it("空数组不渲染任何东西（旧记录保持原样）", () => {
    const { container } = render(<CaptureAttachmentStrip attachments={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("最多展示 4 张缩略图，其余折叠成 +N", async () => {
    const list = ["a", "b", "c", "d", "e", "f"].map((id) => attachment(`strip1-${id}`));
    render(<CaptureAttachmentStrip attachments={list} />);
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /查看第 \d 张图片大图/ })).toHaveLength(4),
    );
    expect(screen.getByRole("button", { name: "查看全部 6 张图片" }).textContent).toBe("+2");
  });

  it("点击缩略图打开大图（原图按需读取，不拿缩略图冒充）", async () => {
    render(<CaptureAttachmentStrip attachments={[attachment("strip2-a")]} />);
    await waitFor(() => expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "查看第 1 张图片大图" }));
    expect(await screen.findByRole("dialog", { name: "图片预览" })).toBeTruthy();
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentPreview).toHaveBeenCalledWith("strip2-a"),
    );
    const img = document.querySelector(".inbox-image-stage img") as HTMLImageElement;
    expect(img?.getAttribute("src")).toContain("full-strip2-a");
  });

  it("多图可左右切换，标题与按钮状态跟随当前索引", async () => {
    const list = [attachment("strip3-a"), attachment("strip3-b")];
    render(<CaptureAttachmentStrip attachments={list} />);
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /查看第 \d 张图片大图/ })).toHaveLength(2),
    );
    fireEvent.click(screen.getByRole("button", { name: "查看第 1 张图片大图" }));
    expect(await screen.findByText("图片 1 / 2")).toBeTruthy();
    const prev = screen.getByRole("button", { name: "上一张" }) as HTMLButtonElement;
    expect(prev.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "下一张" }));
    expect(await screen.findByText("图片 2 / 2")).toBeTruthy();
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentPreview).toHaveBeenCalledWith("strip3-b"),
    );
    expect((screen.getByRole("button", { name: "下一张" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("缩略图读取失败时显示占位而不是空白按钮", async () => {
    bridge.quickCaptureAttachmentThumb.mockRejectedValueOnce(new Error("文件不存在"));
    render(<CaptureAttachmentStrip attachments={[attachment("strip4-a")]} />);
    const button = await screen.findByRole("button", { name: "查看第 1 张图片大图" });
    await waitFor(() => expect(button.className).toContain("is-pending"));
  });

  it("列表模式只读取展示范围内的缩略图", async () => {
    const list = ["a", "b", "c", "d", "e", "f"].map((id) => attachment(`range-${id}`));
    render(<CaptureAttachmentStrip attachments={list} />);
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalledTimes(4),
    );
    const ids = bridge.quickCaptureAttachmentThumb.mock.calls.map((call) => call[0]);
    expect(ids).toEqual(["range-a", "range-b", "range-c", "range-d"]);
  });

  it("保存到暂存架成功：原条目与附件保留", async () => {
    render(<CaptureAttachmentStrip attachments={[attachment("save-ok")]} />);
    await waitFor(() => expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "查看第 1 张图片大图" }));
    const save = await screen.findByRole("button", { name: "保存当前图片到暂存架" });
    fireEvent.click(save);
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentToShelf).toHaveBeenCalledWith("save-ok"),
    );
    expect(useUiStore.getState().toasts.some((t) => t.message.includes("已保存到暂存架"))).toBe(
      true,
    );
    // 没有删除/迁移原附件，列表仍能再次打开同一张。
    expect(screen.getByRole("button", { name: "查看第 1 张图片大图" })).toBeTruthy();
  });

  it("保存失败：原条目保留并给出错误提示", async () => {
    bridge.quickCaptureAttachmentToShelf.mockRejectedValueOnce(new Error("磁盘已满"));
    render(<CaptureAttachmentStrip attachments={[attachment("save-fail")]} />);
    await waitFor(() => expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "查看第 1 张图片大图" }));
    fireEvent.click(await screen.findByRole("button", { name: "保存当前图片到暂存架" }));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((t) => t.message.includes("磁盘已满"))).toBe(true),
    );
    expect(screen.getByRole("button", { name: "查看第 1 张图片大图" })).toBeTruthy();
  });

  it("多次点击保存只产生一次请求", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    bridge.quickCaptureAttachmentToShelf.mockImplementationOnce(() => gate);
    render(<CaptureAttachmentStrip attachments={[attachment("save-once")]} />);
    await waitFor(() => expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "查看第 1 张图片大图" }));
    const save = await screen.findByRole("button", { name: "保存当前图片到暂存架" });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(bridge.quickCaptureAttachmentToShelf).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  });

  it("同一附件在列表与详情同时展示时共用一次在途保存", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    bridge.quickCaptureAttachmentToShelf.mockImplementationOnce(() => gate);
    const shared = attachment("save-shared");
    render(
      <>
        <CaptureAttachmentStrip attachments={[shared]} />
        <CaptureAttachmentStrip attachments={[shared]} variant="detail" />
      </>,
    );
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "查看第 1 张图片大图" })).toHaveLength(2),
    );
    const thumbs = screen.getAllByRole("button", { name: "查看第 1 张图片大图" });
    fireEvent.click(thumbs[0]);
    fireEvent.click(thumbs[1]);
    const saves = await screen.findAllByRole("button", { name: "保存当前图片到暂存架" });
    expect(saves).toHaveLength(2);
    fireEvent.click(saves[0]);
    fireEvent.click(saves[1]);
    expect(bridge.quickCaptureAttachmentToShelf).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect(bridge.quickCaptureAttachmentToShelf).toHaveBeenCalledTimes(1));
  });

  it("多个附件条同时挂载时全局缩略图并发不超过 4", async () => {
    let release!: (url: string) => void;
    let gate!: Promise<string>;
    gate = new Promise<string>((resolve) => {
      release = resolve;
    });
    // 前 4 个请求占满并发；后面 4 个必须排队，直到前面的释放。
    bridge.quickCaptureAttachmentThumb.mockImplementation(() => gate);
    const a = ["q1", "q2", "q3", "q4"].map((id) => attachment(id));
    const b = ["q5", "q6", "q7", "q8"].map((id) => attachment(id));
    render(
      <>
        <CaptureAttachmentStrip attachments={a} />
        <CaptureAttachmentStrip attachments={b} />
      </>,
    );
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalledTimes(4),
    );
    const first = bridge.quickCaptureAttachmentThumb.mock.calls.map((c) => c[0]);
    expect(first).toEqual(["q1", "q2", "q3", "q4"]);
    release("data:image/png;base64,x");
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalledTimes(8),
    );
  });
});

describe("CaptureAttachmentStrip · en-US", () => {
  beforeEach(() => {
    setLocalePreference("en-US");
  });

  it("缩略图、预览、导航、保存与成功 Toast 全部使用英文且无中文静态文案", async () => {
    const list = ["a", "b", "c", "d", "e", "f"].map((id) => attachment(`en-${id}`));
    render(<CaptureAttachmentStrip attachments={list} />);

    const thumbs = await screen.findAllByRole("button", { name: /View image \d at full size/ });
    expect(thumbs).toHaveLength(4);
    expect(thumbs[0].getAttribute("data-tip")).toBe("Image 1 · click to view");
    expect(screen.getByRole("button", { name: "View all 6 images" }).textContent).toBe("+2");

    fireEvent.click(thumbs[0]);
    expect(await screen.findByRole("dialog", { name: "Image preview" })).toBeTruthy();
    expect(await screen.findByText("Image 1 / 6")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Image 2 / 6")).toBeTruthy();
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentPreview).toHaveBeenLastCalledWith("en-b"),
    );

    let release!: () => void;
    bridge.quickCaptureAttachmentToShelf.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save current image to shelf" }));
    const save = screen.getByRole("button", { name: "Save current image to shelf" });
    expect(save.textContent).toContain("Saving…");
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        useUiStore
          .getState()
          .toasts.some((t) => t.message === "Saved to shelf (original capture kept)"),
      ).toBe(true),
    );

    const bodyText = document.body.textContent ?? "";
    expect(bodyText).not.toMatch(/图片|预览|上一张|下一张|保存到暂存架|正在读取/);
  });

  it("加载原图时显示英文 loading 状态", async () => {
    let resolvePreview!: (value: string | null) => void;
    bridge.quickCaptureAttachmentPreview.mockImplementationOnce(
      () => new Promise<string | null>((resolve) => (resolvePreview = resolve)),
    );
    render(<CaptureAttachmentStrip attachments={[attachment("en-loading")]} />);
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalledWith("en-loading"),
    );
    fireEvent.click(screen.getByRole("button", { name: "View image 1 at full size" }));
    expect(await screen.findByText("Loading original image…")).toBeTruthy();
    await act(async () => {
      resolvePreview("data:image/png;base64,full");
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByText("Loading original image…")).toBeNull(),
    );
  });

  it("原图不存在与保存失败都使用英文提示，保留真实错误详情", async () => {
    bridge.quickCaptureAttachmentPreview.mockResolvedValueOnce(null);
    bridge.quickCaptureAttachmentToShelf.mockRejectedValueOnce(new Error("disk full"));
    render(<CaptureAttachmentStrip attachments={[attachment("en-error")]} />);
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalledWith("en-error"),
    );
    fireEvent.click(screen.getByRole("button", { name: "View image 1 at full size" }));
    expect(await screen.findByText("Original image not found")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save current image to shelf" }));
    await waitFor(() =>
      expect(
        useUiStore.getState().toasts.some((t) => t.message === "Could not save to shelf: disk full"),
      ).toBe(true),
    );
  });
});
