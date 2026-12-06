/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FsEntry } from "../../lib/bridge";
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
    ["文档.pdf", "Ctrl+滚轮缩放"],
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

  it("多文件队列提示文件切换", () => {
    render(<QuickPreviewDialog request={{
      requestId: "pdf-queue", paneId: "p1", dir: "D:\\test", path: "文档.pdf",
      entries: [entry("文档.pdf"), entry("笔记.txt")],
    }} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog").querySelector(".fw-preview-shortcut-help")?.textContent)
      .toBe("← → 切换文件 · Ctrl+滚轮缩放 · Escape 关闭");
  });
});
