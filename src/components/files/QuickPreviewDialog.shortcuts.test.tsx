/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FsEntry } from "../../lib/bridge";
import { FW_EVENT } from "../../lib/filesWorkspace/events";
import QuickPreviewDialog from "./QuickPreviewDialog";

vi.mock("../../hooks/useLocale", async () => {
  const { messages } = await import("../../locales/zh-CN/files-inspection");
  return { useLocale: () => ({ t: (key: string) => messages[key as keyof typeof messages] ?? key }) };
});
vi.mock("./preview/FilePreviewContent", () => ({ default: () => <div>预览正文</div> }));

afterEach(cleanup);

function entry(name: string): FsEntry {
  return { name, kind: "file", ext: name.split(".").pop() ?? "", size: 10, modifiedMs: 1, hidden: false, category: "" };
}

describe("快速预览快捷键说明", () => {
  it.each([
    ["文档.pdf", "PageUp/PageDown 滚动或翻页 · Ctrl+滚轮缩放"],
    ["图片.png", "Ctrl+滚轮缩放"],
    ["笔记.txt", "Ctrl+滚轮调整字号"],
    ["归档.zip", null],
  ])("%s 只显示当前预览实际支持的操作，说明无需激活按钮", (name, contentHint) => {
    render(<QuickPreviewDialog request={{
      requestId: name, paneId: "p1", dir: "D:\\test", path: name, entries: [entry(name)],
    }} onClose={vi.fn()} />);
    const hint = screen.getByRole("dialog").querySelector(".fw-preview-shortcut-help")!;
    expect(hint.textContent).toBe([contentHint, "Escape 关闭"].filter(Boolean).join(" · "));
    expect(hint.closest("button")).toBeNull();
    expect(hint.hasAttribute("tabindex")).toBe(false);
    expect(screen.queryByRole("button", { name: /快捷键说明/ })).toBeNull();
    expect(hint.textContent).not.toContain("Ctrl+S");
    expect(hint.textContent).not.toContain("切换文件");
  });

  it("多文件队列提示切换，不将 PDF 页码与文件切换混为一谈", () => {
    render(<QuickPreviewDialog request={{
      requestId: "pdf-queue", paneId: "p1", dir: "D:\\test", path: "文档.pdf",
      entries: [entry("文档.pdf"), entry("笔记.txt")],
    }} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog").querySelector(".fw-preview-shortcut-help")?.textContent)
      .toBe("← → 切换文件 · PageUp/PageDown 滚动或翻页 · Ctrl+滚轮缩放 · Escape 关闭");
  });
});

describe("快速预览删除权限", () => {
  it("只读预览隔离删除按钮和 Delete 快捷键，退出只读后保留默认删除行为", () => {
    const request = {
      requestId: "shelf-readonly", paneId: "p1", dir: "D:\\test",
      path: "D:\\test\\a.txt", entries: [entry("a.txt")],
    };
    const backgroundShortcut = vi.fn((event: KeyboardEvent) => {
      if (event.key !== "Delete") return;
      window.dispatchEvent(new CustomEvent(FW_EVENT.requestDelete));
    });
    const deletion = vi.fn((event: Event) => { event.preventDefault(); });
    window.addEventListener("keydown", backgroundShortcut);
    window.addEventListener(FW_EVENT.requestDelete, deletion);
    try {
      const view = render(<QuickPreviewDialog request={request} onClose={vi.fn()} allowDelete={false} />);
      const deleteButtonName = /删除|fw\.action\.delete/;
      expect(screen.queryByRole("button", { name: deleteButtonName })).toBeNull();

      fireEvent.keyDown(window, { key: "Delete" });
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Delete", shiftKey: true });
      expect(backgroundShortcut).not.toHaveBeenCalled();
      expect(deletion).not.toHaveBeenCalled();

      view.rerender(<QuickPreviewDialog request={request} onClose={vi.fn()} />);
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Delete" });
      expect(backgroundShortcut).toHaveBeenCalledTimes(1);
      deletion.mockClear();

      fireEvent.click(screen.getByRole("button", { name: deleteButtonName }));
      expect(deletion).toHaveBeenCalledTimes(1);
      expect(deletion.mock.calls[0]?.[0]).toMatchObject({
        detail: { paneId: "p1", paths: [request.path], permanent: false },
      });
    } finally {
      window.removeEventListener("keydown", backgroundShortcut);
      window.removeEventListener(FW_EVENT.requestDelete, deletion);
    }
  });
});
