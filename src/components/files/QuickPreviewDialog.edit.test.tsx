/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FsEntry } from "../../lib/bridge";
import { FW_EVENT, type FwEventDetailMap } from "../../lib/filesWorkspace/events";
import QuickPreviewDialog, { type PreviewRequest } from "./QuickPreviewDialog";

vi.mock("../../hooks/useLocale", () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock("./preview/FilePreviewContent", () => ({ default: () => <div>preview</div> }));

const DIR = "D:\\preview-edit";
const path = (name: string) => `${DIR}\\${name}`;
const entry = (name: string): FsEntry => ({
  name, kind: "file", ext: name.split(".").pop()!, size: 12, modifiedMs: 10, hidden: false, category: "",
});
const request = (names: string[], requestId = "edit-1"): PreviewRequest => ({
  requestId, paneId: "pane-1", dir: DIR, path: path(names[0]), entries: names.map(entry),
});
const edit = () => screen.getByRole("button", { name: "fw.action.edit" });
const next = () => screen.getByRole("button", { name: /^fw\.preview\.next/ });

afterEach(cleanup);

describe("快速预览内置编辑交接", () => {
  it("编辑当前 B，并保留预览的排序及可编辑文件快照", async () => {
    const onEdit = vi.fn();
    render(<QuickPreviewDialog request={request(["z.txt", "image.png", "a.docx", "b.ts", "old.doc"])} onClose={vi.fn()} onEdit={onEdit} />);
    fireEvent.click(next());
    expect(screen.queryByRole("button", { name: "fw.action.edit" })).toBeNull();
    fireEvent.click(next());
    expect(edit()).toBeTruthy();
    fireEvent.click(next());
    await act(async () => fireEvent.click(edit()));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ path: path("b.ts") }), [
      { path: path("z.txt"), kind: "text" }, { path: path("a.docx"), kind: "docx" }, { path: path("b.ts"), kind: "text" },
    ]);
    expect(screen.getByRole("button", { name: "fw.preview.openDefault" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fw.action.delete" })).toBeTruthy();
  });

  it.each(["image.png", "report.pdf", "old.doc", "program.exe"])("%s 保留默认程序与删除，不提供内置编辑", (name) => {
    render(<QuickPreviewDialog request={request([name])} onClose={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "fw.action.edit" })).toBeNull();
    expect(screen.getByRole("button", { name: "fw.preview.openDefault" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fw.action.delete" })).toBeTruthy();
  });

  it("校验等待时只交接一次，保持目标并暂停导航与删除", async () => {
    let finish!: () => void;
    const onEdit = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<QuickPreviewDialog request={request(["a.txt", "b.txt"])} onClose={vi.fn()} onEdit={onEdit} />);
    fireEvent.click(edit());
    fireEvent.click(edit());
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(edit().getAttribute("aria-busy")).toBe("true");
    expect(next().hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "fw.action.delete" }).hasAttribute("disabled")).toBe(true);
    expect(document.querySelector(".fw-preview-stage")?.getAttribute("data-preview-path")).toBe(path("a.txt"));
    await act(async () => finish());
    expect(next().hasAttribute("disabled")).toBe(false);
  });

  it("预览中已成功删除的文件不会进入编辑队列", async () => {
    const onEdit = vi.fn();
    const onDelete = (event: Event) => {
      const detail = (event as CustomEvent<FwEventDetailMap["requestDelete"]>).detail;
      event.preventDefault();
      detail.preview?.onJobStarted(Promise.resolve([path("a.txt")]));
    };
    window.addEventListener(FW_EVENT.requestDelete, onDelete);
    try {
      render(<QuickPreviewDialog request={request(["a.txt", "b.docx", "c.txt"])} onClose={vi.fn()} onEdit={onEdit} />);
      fireEvent.click(screen.getByRole("button", { name: "fw.action.delete" }));
      await waitFor(() => expect(document.querySelector(".fw-preview-stage")?.getAttribute("data-preview-path")).toBe(path("b.docx")));
      await act(async () => fireEvent.click(edit()));
      expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ path: path("b.docx") }), [
        { path: path("b.docx"), kind: "docx" }, { path: path("c.txt"), kind: "text" },
      ]);
    } finally {
      window.removeEventListener(FW_EVENT.requestDelete, onDelete);
    }
  });
});
