/**
 * @vitest-environment jsdom
 *
 * 快速预览文件级灯箱导航（2026-12-05）。
 *
 * 覆盖：目标定位、上一个/下一个、首末边界、单文件隐藏、目录排除、
 * 不支持预览仍可切换、加载失败后仍可切换、连续点击/按键不丢步、
 * 路径大小写、目标缺失退化、会话快照稳定、外壳尺寸策略与按钮节点稳定。
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsEntry } from "../../lib/bridge";

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string, params?: Record<string, string | number>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    fsOpen: vi.fn(),
    fsReadBinary: vi.fn(),
    fsPreviewImage: vi.fn(),
    fsPreviewMediaUrl: vi.fn(),
    fsReadText: vi.fn(),
    fsReleasePreviewUrl: vi.fn(),
  };
});

import { fsReadText } from "../../lib/bridge";
import QuickPreviewDialog, { type PreviewRequest } from "./QuickPreviewDialog";
import { useUiStore } from "../../store/useUiStore";

const textMock = vi.mocked(fsReadText);

function entry(name: string, category: string, ext: string): FsEntry {
  return { name, kind: "file", ext, size: 1024, modifiedMs: 1700000000000, hidden: false, category };
}
const doc = (name: string) => entry(name, "doc", name.split(".").pop() ?? "");
const code = (name: string) => entry(name, "code", "ts");
const dir = (name: string): FsEntry => ({
  name,
  kind: "dir",
  ext: "",
  size: null,
  modifiedMs: null,
  hidden: false,
  category: "folder",
});

const DIR = "D:\\a";
let requestSeq = 0;
function requestFor(path: string, entries: FsEntry[], requestId?: string): PreviewRequest {
  requestSeq += 1;
  return {
    requestId: requestId ?? `nav-${requestSeq}`,
    paneId: "p1",
    dir: DIR,
    path,
    entries,
  };
}

const stagePath = () =>
  document.querySelector(".fw-preview-stage")?.getAttribute("data-preview-path") ?? null;
const nextButton = () => screen.getByLabelText(/^fw\.preview\.next(?:：|$)/);
const prevButton = () => screen.getByLabelText(/^fw\.preview\.previous(?:：|$)/);
const isDisabled = (el: HTMLElement) => el.hasAttribute("disabled");
const navCount = () => document.querySelectorAll(".fw-preview-nav-btn").length;

beforeEach(() => {
  requestSeq = 0;
  textMock.mockReset();
  textMock.mockResolvedValue({
    path: "D:\\a\\b.ts",
    size: 3,
    truncated: false,
    encoding: "UTF-8",
    content: "ok",
  });
  useUiStore.setState({ toasts: [], toast: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("文件级灯箱导航", () => {
  it("异步交接期间保持点击目标，完成后恢复文件导航", async () => {
    let finish!: () => void;
    const onReturn = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<QuickPreviewDialog request={requestFor("D:\\a\\b.zip", [doc("a.zip"), doc("b.zip"), doc("c.zip")])} onClose={() => undefined} onReturnToPanel={onReturn} />);
    fireEvent.click(screen.getByText("fw.preview.backToPanel"));
    expect(onReturn.mock.calls[0]?.length).toBe(1);
    expect(isDisabled(nextButton())).toBe(true);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(stagePath()).toBe("D:\\a\\b.zip");
    expect(screen.getByText("fw.preview.returning").getAttribute("aria-busy")).toBe("true");
    await act(async () => { finish(); });
    expect(isDisabled(nextButton())).toBe(false);
    fireEvent.click(nextButton());
    expect(stagePath()).toBe("D:\\a\\c.zip");
  });

  it("文件箭头的无障碍名称与提示包含目标文件名，头部保留标题和实时序号", () => {
    render(<QuickPreviewDialog request={requestFor("D:\\a\\b.zip", [doc("a.zip"), doc("b.zip"), doc("c.zip")])} onClose={() => undefined} />);
    expect(prevButton().getAttribute("aria-label")).toBe("fw.preview.previous：a.zip");
    expect(nextButton().getAttribute("aria-label")).toBe("fw.preview.next：c.zip");
    expect(nextButton().getAttribute("data-tip")).toContain("c.zip");
    expect(screen.getByRole("heading", { name: "fw.preview.title" })).toBeTruthy();
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("fw.preview.title");
    expect(document.querySelector(".fw-preview-file-index")?.getAttribute("aria-live")).toBe("polite");
    expect(document.querySelector(".ui-dialog-foot .btn.primary")).toBeNull();
  });

  it("快照为空时保留请求的绝对路径，不改开来源目录的同名文件", async () => {
    render(<QuickPreviewDialog request={requestFor("E:\\other\\only.zip", [])} onClose={() => undefined} />);
    expect(stagePath()).toBe("E:\\other\\only.zip");
    expect(navCount()).toBe(0);
    expect(document.querySelector(".fw-file-head-dir")?.textContent).toBe("E:\\other");
    expect(document.querySelector(".fw-preview-shortcut-help")?.getAttribute("data-tip")).not.toContain("fw.preview.shortcut.files");
    expect(document.querySelector(".fw-preview-shortcut-help")?.getAttribute("data-tip")).toContain("fw.preview.shortcut.close");
    await waitFor(() => expect(useUiStore.getState().toasts.some((item) => item.message.startsWith("fw.preview.targetMissing"))).toBe(true));
  });

  it("首次打开落到请求目标，文件序号由索引与列表长度派生", () => {
    render(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\b.zip", [doc("a.zip"), doc("b.zip"), doc("c.zip")])}
        onClose={() => undefined}
      />,
    );

    expect(stagePath()).toBe("D:\\a\\b.zip");
    expect(document.querySelectorAll(".fw-preview-navigation-rail").length).toBe(2);
    expect(navCount()).toBe(2);
    // FileInfoHeader 展示当前文件名；序号在 Dialog 头插槽里，与 PDF 页码分开。
    expect(screen.getAllByText("b.zip").length).toBeGreaterThan(0);
    expect(document.querySelector(".fw-preview-file-index")?.textContent).toContain(
      "fw.preview.fileIndex",
    );
  });

  it("上一个/下一个只复用现有索引与列表；切换文件不重新挂载导航按钮", () => {
    render(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\b.zip", [doc("a.zip"), doc("b.zip"), doc("c.zip")])}
        onClose={() => undefined}
      />,
    );
    const next = nextButton();

    fireEvent.click(next);
    expect(stagePath()).toBe("D:\\a\\c.zip");
    // 节点身份不变：按钮属于外壳，不随内容重新挂载，焦点不会丢。
    expect(screen.getByLabelText(/^fw\.preview\.next(?:：|$)/)).toBe(next);
    expect(isDisabled(next)).toBe(true);

    fireEvent.click(prevButton());
    expect(stagePath()).toBe("D:\\a\\b.zip");
    expect(isDisabled(screen.getByLabelText(/^fw\.preview\.next(?:：|$)/))).toBe(false);
  });

  it("首文件禁用上一个、末文件禁用下一个，且不循环", () => {
    render(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\a.zip", [doc("a.zip"), doc("b.zip"), doc("c.zip")])}
        onClose={() => undefined}
      />,
    );
    expect(isDisabled(prevButton())).toBe(true);
    expect(isDisabled(nextButton())).toBe(false);

    fireEvent.click(nextButton());
    fireEvent.click(nextButton());
    expect(stagePath()).toBe("D:\\a\\c.zip");
    expect(isDisabled(nextButton())).toBe(true);
    fireEvent.click(nextButton());
    expect(stagePath()).toBe("D:\\a\\c.zip");
    fireEvent.click(prevButton());
    expect(stagePath()).toBe("D:\\a\\b.zip");
  });

  it("只有一个文件：两侧轨道都不渲染，也不留占位", () => {
    render(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\only.zip", [doc("only.zip")])}
        onClose={() => undefined}
      />,
    );
    expect(navCount()).toBe(0);
    expect(screen.queryByLabelText(/^fw\.preview\.next(?:：|$)/)).toBeNull();
    expect(document.querySelector(".fw-preview-stage-shell")?.className).not.toContain(
      "is-navigable",
    );
  });

  it("目录不进导航列表；不支持预览的文件保留切换能力", () => {
    render(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\a.zip", [dir("sub"), doc("a.zip"), doc("b.zip")])}
        onClose={() => undefined}
      />,
    );
    expect(document.querySelector(".fw-preview-file-index")?.textContent).toContain('"total":2');
    fireEvent.click(nextButton());
    expect(stagePath()).toBe("D:\\a\\b.zip");
    // 不支持预览的 ZIP 仍走统一占位，而不是被踢出列表。
    expect(screen.getByText("fw.preview.unsupported")).toBeTruthy();
    fireEvent.click(nextButton());
    expect(stagePath()).toBe("D:\\a\\b.zip");
  });

  it("加载失败后仍能切换文件", async () => {
    textMock.mockRejectedValueOnce(new Error("read failed"));
    render(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\a.ts", [code("a.ts"), code("b.ts")])}
        onClose={() => undefined}
      />,
    );
    await screen.findByRole("alert");
    fireEvent.click(nextButton());
    expect(stagePath()).toBe("D:\\a\\b.ts");
    await waitFor(() => expect(textMock).toHaveBeenCalledWith("D:\\a\\b.ts", 512 * 1024));
  });

  it("同一帧连续点击不丢步（相对移动基于同步游标）", () => {
    render(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\a.zip", [
          doc("a.zip"),
          doc("b.zip"),
          doc("c.zip"),
          doc("d.zip"),
        ])}
        onClose={() => undefined}
      />,
    );
    const next = nextButton();
    act(() => {
      next.click();
      next.click();
      next.click();
    });
    expect(stagePath()).toBe("D:\\a\\d.zip");
    expect(document.querySelector(".fw-preview-file-index")?.textContent).toContain('"index":4');
  });

  it("连续方向键切换不丢步，且输入控件内不劫持", () => {
    render(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\a.zip", [doc("a.zip"), doc("b.zip"), doc("c.zip")])}
        onClose={() => undefined}
      />,
    );
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(stagePath()).toBe("D:\\a\\c.zip");

    // 修饰键不触发普通文件切换
    fireEvent.keyDown(window, { key: "ArrowLeft", ctrlKey: true });
    expect(stagePath()).toBe("D:\\a\\c.zip");
  });

  it("路径比较按 samePath：大小写/分隔符差异也能定位目标", () => {
    render(
      <QuickPreviewDialog
        request={requestFor("d:/A/A1.MD", [doc("a1.md"), doc("b2.md")])}
        onClose={() => undefined}
      />,
    );
    expect(stagePath()).toBe("D:\\a\\a1.md");
    expect(isDisabled(nextButton())).toBe(false);
  });

  it("目标不在快照中：退化为单文件并提示，不打开列表第一个文件", async () => {
    render(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\missing.zip", [doc("a.zip"), doc("b.zip")])}
        onClose={() => undefined}
      />,
    );
    expect(navCount()).toBe(0);
    expect(stagePath()).toBe("D:\\a\\missing.zip");
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((item) => item.message.startsWith("fw.preview.targetMissing"))).toBe(true),
    );
  });

  it("同一 requestId 内目录重排不改变导航快照；新 requestId 才重置", () => {
    const req = requestFor("D:\\a\\a.zip", [doc("a.zip"), doc("b.zip"), doc("c.zip")]);
    const { rerender } = render(
      <QuickPreviewDialog request={req} onClose={() => undefined} />,
    );
    rerender(
      <QuickPreviewDialog
        request={{ ...req, entries: [doc("c.zip"), doc("b.zip"), doc("a.zip")] }}
        onClose={() => undefined}
      />,
    );
    fireEvent.click(nextButton());
    expect(stagePath()).toBe("D:\\a\\b.zip");

    rerender(
      <QuickPreviewDialog
        request={requestFor("D:\\a\\b.zip", [doc("a.zip"), doc("b.zip"), doc("c.zip")])}
        onClose={() => undefined}
      />,
    );
    expect(stagePath()).toBe("D:\\a\\b.zip");
  });

  it("多文件会话外壳不随内容类型改变，导航按钮始终在外壳而非内容区", () => {
    const req = requestFor("D:\\a\\a.zip", [doc("a.zip"), doc("b.ts"), doc("c.txt")]);
    render(<QuickPreviewDialog request={req} onClose={() => undefined} />);

    const panel = document.querySelector(".ui-dialog.fw-preview-panel") as HTMLElement;
    expect(panel.className).toContain("fw-preview-layout-media");
    const shell = document.querySelector(".fw-preview-stage-shell") as HTMLElement;
    const stage = document.querySelector(".fw-preview-stage") as HTMLElement;
    expect(shell.className).toContain("is-navigable");
    expect(stage.querySelectorAll(".fw-preview-nav-btn").length).toBe(0);
    expect(shell.querySelectorAll(".fw-preview-nav-btn").length).toBe(2);

    const next = nextButton();
    fireEvent.click(next);
    expect(panel.className).toContain("fw-preview-layout-media");
    expect(stage.getAttribute("data-kind")).toBe("text");
    expect(screen.getByLabelText(/^fw\.preview\.next(?:：|$)/)).toBe(next);

    fireEvent.click(next);
    expect(panel.className).toContain("fw-preview-layout-media");
    expect(document.querySelector(".fw-preview-stage")?.getAttribute("data-kind")).toBe("text");
  });
});
