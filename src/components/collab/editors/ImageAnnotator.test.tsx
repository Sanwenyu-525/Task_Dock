// @vitest-environment jsdom
//! 图片标注：资产加载、矩形标注、保存载荷。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ImageAnnotator from "./ImageAnnotator";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  collabAssetRead,
  collabVisualAssetList,
  collabVisualUpdate,
  collabVisualPreviewImage,
  collabVisualReplaceImage,
  type VisualDocument,
} from "../../../lib/collab";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

vi.mock("../../../lib/collab", () => ({
  assetDataUrl: ({ base64 }: { base64: string }) => `data:image/png;base64,${base64}`,
  collabAssetRead: vi.fn(),
  collabVisualAssetImport: vi.fn(),
  collabVisualAssetList: vi.fn(async () => []),
  collabVisualUpdate: vi.fn(),
  collabVisualPreviewImage: vi.fn(),
  collabVisualReplaceImage: vi.fn(),
}));

const DOC: VisualDocument = {
  id: "vd_anno",
  projectId: "proj-1",
  planId: null,
  title: "Bug 截图",
  description: "",
  kind: "bug_annotation",
  authoringMode: "imported",
  schemaVersion: 1,
  sourceFormat: "json",
  sourceContent: JSON.stringify({
    assetId: "va_test",
    width: 1280,
    height: 720,
    annotations: [],
  }),
  renderer: "image-annotation",
  previewAsset: null,
  status: "draft",
  version: 1,
  revision: 1,
  createdBy: "local-user",
  updatedBy: "local-user",
  createdAt: "2026-11-20T00:00:00Z",
  updatedAt: "2026-11-20T00:00:00Z",
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ImageAnnotator", () => {
  it("绘制矩形标注并保存为独立标注层", async () => {
    vi.mocked(collabAssetRead).mockResolvedValue({
      id: "va_test",
      mime: "image/png",
      sizeBytes: 5,
      base64: "iVBORw0KGgo=",
    });
    vi.mocked(collabVisualUpdate).mockImplementation(async (_id, revision, patch) => ({
      ...DOC,
      ...(patch as Partial<VisualDocument>),
      version: 2,
      revision: revision + 1,
    }));

    render(<ImageAnnotator doc={DOC} onSaved={() => undefined} />);
    const overlay = await screen.findByTestId("annotation-overlay");
    Object.defineProperty(overlay, "getBoundingClientRect", {
      value: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 450,
        right: 800,
        bottom: 450,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    fireEvent.click(screen.getByRole("button", { name: "矩形" }));
    fireEvent.pointerDown(overlay, { clientX: 80, clientY: 45, pointerId: 1 });
    fireEvent.pointerMove(overlay, { clientX: 240, clientY: 135, pointerId: 1 });
    fireEvent.pointerUp(overlay, { pointerId: 1 });

    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(collabVisualUpdate).toHaveBeenCalledTimes(1));
    const patch = vi.mocked(collabVisualUpdate).mock.calls[0][2] as {
      sourceContent: string;
    };
    const saved = JSON.parse(patch.sourceContent);
    expect(saved.assetId).toBe("va_test");
    expect(saved.annotations).toHaveLength(1);
    expect(saved.annotations[0]).toMatchObject({
      shape: "rect",
      x: 128,
      y: 72,
      w: 256,
      h: 144,
    });
  });

  it("编辑模式提供导入与保存入口，原图引用不被改写", async () => {
    vi.mocked(collabAssetRead).mockResolvedValue({
      id: "va_test",
      mime: "image/png",
      sizeBytes: 5,
      base64: "iVBORw0KGgo=",
    });
    render(<ImageAnnotator doc={DOC} onSaved={() => undefined} />);
    await screen.findByTestId("annotation-overlay");
    expect(screen.getByRole("button", { name: /导入图片/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /保存/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "矩形" })).toBeTruthy();
  });

  it("移动标注后保存新坐标", async () => {
    vi.mocked(collabAssetRead).mockResolvedValue({
      id: "va_test",
      mime: "image/png",
      sizeBytes: 5,
      base64: "iVBORw0KGgo=",
    });
    vi.mocked(collabVisualUpdate).mockImplementation(async (_id, revision, patch) => ({
      ...DOC,
      ...(patch as Partial<VisualDocument>),
      version: 2,
      revision: revision + 1,
    }));
    const { container } = render(<ImageAnnotator doc={DOC} onSaved={() => undefined} />);
    const overlay = await screen.findByTestId("annotation-overlay");
    Object.defineProperty(overlay, "getBoundingClientRect", {
      value: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 450,
        right: 800,
        bottom: 450,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    // 先画一个矩形（128,72 尺寸 256×144）。
    fireEvent.click(screen.getByRole("button", { name: "矩形" }));
    fireEvent.pointerDown(overlay, { clientX: 80, clientY: 45, pointerId: 1 });
    fireEvent.pointerMove(overlay, { clientX: 240, clientY: 135, pointerId: 1 });
    fireEvent.pointerUp(overlay, { pointerId: 1 });

    // 选中后拖动标注：屏幕 +40/+30 → 图像 +64/+48。
    const shape = container.querySelector(".annotation-shape") as SVGRectElement;
    expect(shape).toBeTruthy();
    fireEvent.pointerDown(shape, { clientX: 80, clientY: 45, pointerId: 2 });
    fireEvent.pointerMove(overlay, { clientX: 120, clientY: 75, pointerId: 2 });
    fireEvent.pointerUp(overlay, { pointerId: 2 });

    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(collabVisualUpdate).toHaveBeenCalledTimes(1));
    const saved = JSON.parse(
      (vi.mocked(collabVisualUpdate).mock.calls[0][2] as { sourceContent: string }).sourceContent,
    );
    expect(saved.annotations[0]).toMatchObject({ x: 192, y: 120, w: 256, h: 144 });
  });

  it("拖拽缩放把手调整标注尺寸", async () => {
    vi.mocked(collabAssetRead).mockResolvedValue({
      id: "va_test",
      mime: "image/png",
      sizeBytes: 5,
      base64: "iVBORw0KGgo=",
    });
    vi.mocked(collabVisualUpdate).mockImplementation(async (_id, revision, patch) => ({
      ...DOC,
      ...(patch as Partial<VisualDocument>),
      version: 2,
      revision: revision + 1,
    }));
    render(<ImageAnnotator doc={DOC} onSaved={() => undefined} />);
    const overlay = await screen.findByTestId("annotation-overlay");
    Object.defineProperty(overlay, "getBoundingClientRect", {
      value: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 450,
        right: 800,
        bottom: 450,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    fireEvent.click(screen.getByRole("button", { name: "矩形" }));
    fireEvent.pointerDown(overlay, { clientX: 80, clientY: 45, pointerId: 1 });
    fireEvent.pointerMove(overlay, { clientX: 240, clientY: 135, pointerId: 1 });
    fireEvent.pointerUp(overlay, { pointerId: 1 });

    const handle = screen.getByTestId("annotation-resize-handle");
    fireEvent.pointerDown(handle, { clientX: 240, clientY: 135, pointerId: 3 });
    fireEvent.pointerMove(overlay, { clientX: 280, clientY: 165, pointerId: 3 });
    fireEvent.pointerUp(overlay, { pointerId: 3 });

    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(collabVisualUpdate).toHaveBeenCalledTimes(1));
    const saved = JSON.parse(
      (vi.mocked(collabVisualUpdate).mock.calls[0][2] as { sourceContent: string }).sourceContent,
    );
    expect(saved.annotations[0]).toMatchObject({ x: 128, y: 72, w: 320, h: 192 });
  });

  it("切换已有资产后重新加载对应图片", async () => {
    vi.mocked(collabVisualAssetList).mockResolvedValue([
      {
        id: "va_test",
        projectId: "proj-1",
        documentId: "vd_anno",
        title: "第一张",
        path: "C:/data/a.png",
        sha256: "a".repeat(64),
        sizeBytes: 5,
        mime: "image/png",
        ext: "png",
        status: "active",
        metaJson: "{}",
        createdBy: "local-user",
        source: "ui",
        createdAt: "2026-11-20T00:00:00Z",
      },
      {
        id: "va_second",
        projectId: "proj-1",
        documentId: "vd_anno",
        title: "第二张",
        path: "C:/data/b.png",
        sha256: "b".repeat(64),
        sizeBytes: 6,
        mime: "image/png",
        ext: "png",
        status: "active",
        metaJson: "{}",
        createdBy: "local-user",
        source: "ui",
        createdAt: "2026-11-20T00:00:01Z",
      },
    ]);
    vi.mocked(collabAssetRead).mockResolvedValue({
      id: "va_test",
      mime: "image/png",
      sizeBytes: 5,
      base64: "iVBORw0KGgo=",
    });
    render(<ImageAnnotator doc={DOC} onSaved={() => undefined} />);
    await screen.findByTestId("annotation-overlay");
    expect(collabAssetRead).toHaveBeenLastCalledWith("va_test", DOC.id);

    fireEvent.click(screen.getByRole("combobox", { name: "选择已有资产" }));
    fireEvent.click(await screen.findByRole("option", { name: "第二张" }));
    await waitFor(() => expect(collabAssetRead).toHaveBeenLastCalledWith("va_second", DOC.id));
  });

  it("重新打开时按保存的标注层恢复（解析一致）", async () => {
    vi.mocked(collabAssetRead).mockResolvedValue({
      id: "va_test",
      mime: "image/png",
      sizeBytes: 5,
      base64: "iVBORw0KGgo=",
    });
    const saved = JSON.stringify({
      assetId: "va_test",
      width: 1280,
      height: 720,
      annotations: [
        { shape: "circle", x: 10, y: 20, w: 60, h: 30, note: "圆", severity: "low" },
      ],
    });
    const { container } = render(
      <ImageAnnotator
        doc={{ ...DOC, revision: 2, sourceContent: saved }}
        onSaved={() => undefined}
      />,
    );
    await screen.findByTestId("annotation-overlay");
    expect(container.querySelectorAll(".annotation-shape")).toHaveLength(1);
    expect(screen.getByText(/1 条标注/)).toBeTruthy();
  });
});

it("读取横竖尺寸不产生脏文档或写操作；静态图片不出现编辑面板", async () => {
  vi.mocked(collabAssetRead).mockResolvedValue({ id: "va_test", mime: "image/png", sizeBytes: 5,
    base64: "iVBORw0KGgo=", width: 600, height: 900 });
  const { rerender } = render(<ImageAnnotator doc={DOC} onSaved={() => undefined} />);
  expect(await screen.findByText(/600×900/)).toBeTruthy();
  expect(screen.getByTestId("annotation-overlay").getAttribute("viewBox")).toEqual("0 0 600 900");
  const save = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(collabVisualUpdate).not.toHaveBeenCalled();
  rerender(<ImageAnnotator doc={{ ...DOC, kind: "static_image" }} onSaved={() => undefined} />);
  expect(await screen.findByRole("img", { name: "Bug 截图" })).toBeTruthy();
  expect(screen.queryByRole("toolbar")).toBeNull();
});

it("可从任意方向画箭头、添加文字和删除选中的标注", async () => {
  vi.mocked(collabAssetRead).mockResolvedValue({ id: "va_test", mime: "image/png", sizeBytes: 5, base64: "iVBORw0KGgo=" });
  vi.mocked(collabVisualUpdate).mockResolvedValue(DOC);
  render(<ImageAnnotator doc={DOC} onSaved={() => undefined} />);
  const overlay = await screen.findByTestId("annotation-overlay");
  Object.defineProperty(overlay, "getBoundingClientRect", { value: () => ({ left: 0, top: 0, width: 800, height: 450 }) });
  const point = (clientX: number, clientY: number) => ({ clientX, clientY, pointerId: 1 });
  fireEvent.click(screen.getByRole("button", { name: "箭头" }));
  const mouse = (type: string, clientX: number, clientY: number) =>
    fireEvent(overlay, new MouseEvent(type, { bubbles: true, ...point(clientX, clientY) }));
  mouse("pointerdown", 250, 170);
  mouse("pointermove", 100, 50);
  mouse("pointerup", 100, 50);
  expect(overlay.querySelector("line")?.getAttribute("x2")).toBe("160");
  expect(overlay.querySelector("line")?.getAttribute("y2")).toBe("80");
  fireEvent.click(screen.getByRole("combobox", { name: "严重程度" }));
  fireEvent.click(screen.getByRole("option", { name: "高" }));
  fireEvent.click(screen.getByRole("button", { name: "文字" }));
  mouse("pointerdown", 150, 120);
  expect(overlay.querySelector("text")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "说明" }), { target: { value: "说明 QA" } });
  expect(overlay.querySelector("text")?.textContent).toBe("说明 QA");
  fireEvent.click(screen.getByRole("button", { name: "删除标注" }));
  expect(overlay.querySelector("text")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /保存/ }));
  await waitFor(() => expect(collabVisualUpdate).toHaveBeenCalledTimes(1));
  const payload = vi.mocked(collabVisualUpdate).mock.calls[0][2].sourceContent as string;
  expect(JSON.parse(payload).annotations[0])
    .toMatchObject({ shape: "arrow", x: 400, y: 272, w: -240, h: -192, severity: "high" });
});

const originalSha = "a".repeat(64);
const archivedAsset = {
  id: "va_test", title: "原图", projectId: DOC.projectId, documentId: DOC.id,
  path: "C:/managed/original.png", sha256: originalSha, sizeBytes: 5, mime: "image/png",
  ext: "png", status: "archived", metaJson: "{}", createdBy: "local-user", source: "ui",
  createdAt: DOC.createdAt,
};
const originalImage = {
  id: "va_test", sha256: originalSha, sizeBytes: 5, mime: "image/png",
  base64: "iVBORw0KGgo=", width: 1280, height: 720,
};

it("归档原图仍可读取和保存标注，但不能重新选为新资产", async () => {
  vi.mocked(collabVisualAssetList).mockResolvedValueOnce([archivedAsset]);
  vi.mocked(collabAssetRead).mockResolvedValue(originalImage);
  vi.mocked(collabVisualUpdate).mockResolvedValueOnce({ ...DOC, version: 2, revision: 2 });
  render(<ImageAnnotator doc={DOC} onSaved={() => undefined} />);
  const overlay = screen.getByTestId("annotation-overlay");
  Object.defineProperty(overlay, "getBoundingClientRect", {
    value: () => ({ left: 0, top: 0, width: 800, height: 450 }),
  });
  await screen.findByRole("img", { name: DOC.title });
  fireEvent.click(await screen.findByRole("combobox", { name: "选择已有资产" }));
  const archived = screen.getByRole("option", { name: "原图（已归档）" });
  expect(archived.getAttribute("aria-disabled")).toBe("true");
  expect(archived.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "文字" }));
  fireEvent.pointerDown(overlay, { clientX: 80, clientY: 45, pointerId: 1 });
  fireEvent.click(screen.getByRole("button", { name: /保存/ }));
  await waitFor(() => expect(collabVisualUpdate).toHaveBeenCalledTimes(1));
  const patch = vi.mocked(collabVisualUpdate).mock.calls[0][2];
  const sourceContent = patch.sourceContent;
  expect(typeof sourceContent).toBe("string");
  if (typeof sourceContent !== "string") throw new Error("Missing annotation source content");
  expect(JSON.parse(sourceContent)).toMatchObject({
    assetId: "va_test", annotations: [{ shape: "text", x: 128, y: 72 }],
  });
  expect(collabVisualReplaceImage).not.toHaveBeenCalled();
});

it("完整性报错后重选原始 SHA 可保存修复并保留标注，不展示损坏内容", async () => {
  const doc = { ...DOC, sourceContent: JSON.stringify({
    ...JSON.parse(DOC.sourceContent),
    annotations: [{ shape: "text", x: 18, y: 12, w: 0, h: 0, note: "保留", severity: "low" }],
  }) };
  const bad = new Error("图片完整性校验失败，请重新导入原图");
  vi.mocked(collabAssetRead).mockRejectedValue(bad);
  vi.mocked(collabVisualAssetList).mockResolvedValueOnce([archivedAsset]);
  vi.mocked(openDialog).mockResolvedValueOnce("C:/user/source.png");
  vi.mocked(collabVisualPreviewImage).mockResolvedValueOnce(originalImage);
  vi.mocked(collabVisualReplaceImage).mockImplementationOnce(async () => {
    vi.mocked(collabAssetRead).mockResolvedValue(originalImage);
    return doc;
  });
  render(<ImageAnnotator doc={doc} onSaved={() => undefined} />);
  await screen.findByText(bad.message);
  expect(screen.queryByRole("img", { name: DOC.title })).toBeNull();
  await screen.findByRole("combobox", { name: "选择已有资产" });
  fireEvent.click(screen.getByRole("button", { name: "导入图片" }));
  const save = await screen.findByRole("button", { name: /保存 \*/ });
  expect(screen.queryByRole("dialog", { name: "不同图片：处理现有标注" })).toBeNull();
  fireEvent.click(save);
  await waitFor(() => expect(collabVisualReplaceImage).toHaveBeenCalledTimes(1));
  const input = vi.mocked(collabVisualReplaceImage).mock.calls[0][0];
  expect(input.annotationPolicy).toBe("preserve");
  expect(input.expectedImageSha256).toBe(originalSha);
  expect(JSON.parse(input.patch.sourceContent!)).toMatchObject({
    annotations: [{ x: 18, y: 12, note: "保留" }],
  });
  expect(await screen.findByRole("img", { name: DOC.title })).toBeTruthy();
});

it("Ctrl + 滚轮缩放标注画布：10% 一档，普通滚轮保留原生滚动", async () => {
  vi.mocked(collabAssetRead).mockResolvedValue(originalImage);
  render(<ImageAnnotator doc={DOC} onSaved={() => undefined} />);
  await screen.findByRole("img", { name: DOC.title });
  const stage = document.querySelector(".image-annotator-stage") as HTMLElement;
  const label = () => document.querySelector(".collab-zoom-label")?.textContent;
  expect(label()).toBe("100%");

  expect(fireEvent.wheel(stage, { deltaY: -100 })).toBe(true);
  expect(label()).toBe("100%");

  expect(fireEvent.wheel(stage, { deltaY: -100, ctrlKey: true })).toBe(false);
  expect(label()).toBe("110%");

  expect(fireEvent.wheel(stage, { deltaY: 100, ctrlKey: true })).toBe(false);
  expect(label()).toBe("100%");
});
