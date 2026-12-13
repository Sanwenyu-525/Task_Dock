/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { imagePreviewSource, validateDesignImageFile, type DesignImportApi, type DesignImageSummary } from "../../lib/componentLibrary/designImportApi";
import DesignImportView from "./DesignImportView";

const record: DesignImageSummary = {
  id: "image-01", title: "编辑器侧栏", requirement: "保留阅读区宽度", fileName: "editor.png",
  mime: "image/png", width: 360, height: 180, createdAt: "2026-12-12T00:00:00Z",
};
const provide = () => ({
  list: vi.fn<DesignImportApi["list"]>().mockResolvedValue([]),
  readPreview: vi.fn<DesignImportApi["readPreview"]>().mockResolvedValue({ mime: "image/png", base64: "aW1hZ2U=" }),
});

afterEach(cleanup);

describe("DesignImportView", () => {
  it("读取旧图片分页，保留首批且没有独立上传入口", async () => {
    const api = provide();
    const firstPage = Array.from({ length: 50 }, (_, index) => ({ ...record, id: "old-" + index, title: "历史 " + index }));
    api.list.mockResolvedValueOnce(firstPage).mockResolvedValueOnce([record]);
    render(<DesignImportView projectId="project-1" api={api} />);
    expect(await screen.findByText("历史 0")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看更多图片" }));
    expect(await screen.findByText(record.title)).toBeTruthy();
    expect(screen.getByText("历史 0")).toBeTruthy();
    expect(api.list).toHaveBeenNthCalledWith(2, "project-1", 50);
    expect(screen.queryByRole("button", { name: "导入图片" })).toBeNull();
  });

  it("读取失败明确提示，同时可原范围重试", async () => {
    const api = provide();
    api.list.mockRejectedValueOnce(new Error("disk unavailable")).mockResolvedValueOnce([record]);
    render(<DesignImportView projectId={null} api={api} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("还没有导入的图片。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText(record.title)).toBeTruthy();
  });
  it("读回真实列表；关闭图片预览后，忽略旧回执", async () => {
    const api = provide();
    api.list.mockResolvedValueOnce([record]);
    let finish!: (value: { mime: string; base64: string }) => void;
    api.readPreview.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<DesignImportView projectId="project-2" api={api} />);
    const trigger = await screen.findByRole("button", { name: "放大图片：编辑器侧栏" });
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "编辑器侧栏" });
    fireEvent.click(within(dialog).getByRole("button"));
    await act(async () => finish({ mime: "image/png", base64: "aW1hZ2U=" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("不接受 SVG 或空文件", () => {
    expect(validateDesignImageFile(new File(["<svg />"], "vector.svg", { type: "image/svg+xml" }))).toBe(false);
    expect(validateDesignImageFile(new File([], "empty.png", { type: "image/png" }))).toBe(false);
    expect(imagePreviewSource({ mime: "image/svg+xml", base64: "PHN2Zz4=" })).toBeNull();
  });
});
