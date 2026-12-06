/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsEntry } from "../../lib/bridge";
import type { OfficePreviewOptions, OfficePreviewSession } from "../../lib/filesWorkspace/officePreview";
import type { FilePreviewTarget } from "../../lib/filesWorkspace/previewSelection";

const mocks = vi.hoisted(() => ({ binary: vi.fn(), mount: vi.fn() }));
vi.mock("../../lib/bridge", async (original) => ({
  ...await original<typeof import("../../lib/bridge")>(),
  fsReadBinary: mocks.binary,
}));
vi.mock("../../lib/filesWorkspace/officePreview", async (original) => ({
  ...await original<typeof import("../../lib/filesWorkspace/officePreview")>(),
  mountOfficePreview: mocks.mount,
}));
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }),
}));

import QuickPreviewDialog from "./QuickPreviewDialog";
import FilePreviewPane from "./FilePreviewPane";
import { useUiStore } from "../../store/useUiStore";

const sessions: OfficePreviewSession[] = [];
function entry(name: string): FsEntry {
  return { name, kind: "file", ext: name.split(".").at(-1) ?? "", category: "doc", size: 3, modifiedMs: 1, hidden: false };
}
function target(name: string): FilePreviewTarget {
  return { paneId: "p1", dir: "D:\\a", path: `D:\\a\\${name}`, name, size: 3, entry: entry(name),
    revision: { path: `D:\\a\\${name}`, size: 3, modifiedMs: 1 } };
}
function paneProps(name: string) {
  return { target: target(name), summary: { count: 1, files: 1, dirs: 0, bytes: 3, unknownSizeCount: 0, folder: null },
    width: 360, suspended: false, pageActive: true, onClose: vi.fn(), onCommitWidth: vi.fn(), onNotice: vi.fn() };
}
beforeEach(() => {
  sessions.length = 0;
  mocks.binary.mockReset().mockImplementation(async (path) => ({ path, size: 3, base64: btoa("abc"), truncated: false }));
  mocks.mount.mockReset().mockImplementation(async (host: HTMLElement, _bytes, _ext, options: OfficePreviewOptions) => {
    host.appendChild(document.createElement("canvas"));
    const position = { index: 0, total: 2, label: "1", kind: "page" as const, layoutComplete: true };
    const session = { destroy: vi.fn(() => host.replaceChildren()), resize: vi.fn(),
      getPosition: () => position, goTo: vi.fn(async () => options.onPositionChange?.(position)) };
    sessions.push(session);
    return session;
  });
  useUiStore.setState({ toasts: [], toast: null });
});
afterEach(cleanup);

describe("Office 格式从正常预览入口共享同一渲染器", () => {
  it.each(["doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp"])("%s 在弹窗中进入原版式预览", async (ext) => {
    const name = `document.${ext}`;
    const view = render(<QuickPreviewDialog request={{ requestId: name, paneId: "p1", dir: "D:\\a",
      path: `D:\\a\\${name}`, entries: [entry(name)] }} onClose={vi.fn()} />);
    await screen.findByText("fw.preview.office.readOnly");
    expect(mocks.binary).toHaveBeenCalledWith(`D:\\a\\${name}`, 64 * 1024 * 1024);
    expect(mocks.mount.mock.calls[0][2]).toBe(ext);
    expect(document.querySelector('.fw-preview-content[data-kind="office"] canvas')).toBeTruthy();
    expect(document.querySelector(".fw-preview-layout-media")).toBeTruthy();
    view.unmount();
    expect(sessions[0].destroy).toHaveBeenCalledTimes(1);
  });

  it("侧栏共用阅读器与顶部工具栏，挂起与离开页面会释放会话", async () => {
    const props = paneProps("document.docx");
    const view = render(<FilePreviewPane {...props} />);
    await screen.findByText("fw.preview.office.readOnly");
    expect(document.querySelector(".fw-preview-office > .fw-preview-toolbar")).toBeTruthy();
    expect(document.querySelector('.fw-preview-content[data-kind="office"] canvas')).toBeTruthy();
    view.rerender(<FilePreviewPane {...props} suspended />);
    expect(sessions[0].destroy).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".fw-preview-office")).toBeNull();
    view.rerender(<FilePreviewPane {...props} />);
    await waitFor(() => expect(mocks.mount).toHaveBeenCalledTimes(2));
    view.rerender(<FilePreviewPane {...props} pageActive={false} />);
    expect(sessions[1].destroy).toHaveBeenCalledTimes(1);
  });

  it("Canvas 拥有方向键，文件导航按钮仍能切换并销毁旧会话", async () => {
    render(<QuickPreviewDialog request={{ requestId: "keys", paneId: "p1", dir: "D:\\a",
      path: "D:\\a\\one.xlsx", entries: [entry("one.xlsx"), entry("two.xlsx")] }} onClose={vi.fn()} />);
    await screen.findByText("fw.preview.office.readOnly");
    const canvas = document.querySelector("canvas");
    expect(canvas).toBeTruthy();
    fireEvent.keyDown(canvas!, { key: "ArrowRight" });
    expect(mocks.mount).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText(/^fw\.preview\.next/));
    await waitFor(() => expect(mocks.mount).toHaveBeenCalledTimes(2));
    expect(sessions[0].destroy).toHaveBeenCalledTimes(1);
  });
});
