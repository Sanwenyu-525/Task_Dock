/** @vitest-environment jsdom */
//! 暂存架卡片来源标记：origin=mobile_capture 显示「移动端采集」徽标；
//! 其他来源不渲染该标记。

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ShelfItem } from "../../lib/bridge";
import { resetOverlayStack } from "../../lib/overlayStack";
import ShelfItemCard from "./ShelfItemCard";

function item(over: Partial<ShelfItem> = {}): ShelfItem {
  return {
    id: "s-1",
    kind: "file",
    display_name: "报告.pdf",
    source_kind: "picker",
    storage_mode: "reference",
    original_path: "D:/Docs/报告.pdf",
    managed_path: null,
    content: null,
    byte_size: 1024,
    file_ext: "pdf",
    favorite: false,
    pinned: false,
    exists_state: "ok",
    group_id: null,
    scene_id: null,
    note: "",
    expire_at: null,
    created_at: "2026-11-05T00:00:00Z",
    updated_at: "2026-11-05T00:00:00Z",
    ...over,
  };
}

function renderCard(over: Partial<ShelfItem> = {}, opts: { layout?: "list" | "grid"; thumbUrl?: string | null } = {}) {
  return render(
    <ShelfItemCard
      item={item(over)}
      selected={false}
      layout={opts.layout ?? "list"}
      thumbUrl={opts.thumbUrl ?? null}
      menuItems={[]}
      imageSource={{ readImage: async () => null }}
      dragOut={async () => ({ effect: "copy", count: 1, missing_ids: [] })}
      onOpen={() => {}}
      onToggleSelect={() => {}}
      onPreview={() => {}}
    />,
  );
}

beforeEach(() => {
  resetOverlayStack();
});

afterEach(() => {
  cleanup();
});

describe("ShelfItemCard 来源标记", () => {
  it("origin=mobile_capture 时显示「移动端采集」徽标", () => {
    renderCard({ origin: "mobile_capture" });
    expect(screen.getByText("移动端采集")).toBeTruthy();
  });

  it("其他来源不显示移动端采集徽标", () => {
    renderCard({ origin: null });
    expect(screen.queryByText("移动端采集")).toBeNull();
  });

  it("文件夹使用独立的大图标样式，与普通文件区分", () => {
    const { container } = renderCard({
      kind: "folder",
      display_name: "小说工作空间",
      file_ext: null,
      storage_mode: "reference",
    });
    const thumb = container.querySelector(".shelf-thumb--folder");
    expect(thumb).toBeTruthy();
    expect(thumb?.querySelector("svg")?.getAttribute("width")).toBe("30");
    expect(container.querySelector(".shelf-thumb.file-tone-doc")).toBeNull();
  });

  it("普通文件使用独立紧凑预览样式，与文件夹大图标区分", () => {
    const { container } = renderCard({ kind: "file" });
    expect(container.querySelector(".shelf-thumb--folder")).toBeNull();
    expect(container.querySelector(".shelf-thumb--file")).toBeTruthy();
    expect(container.querySelector(".shelf-thumb--image")).toBeNull();
    // 普通文件的类型图标放大到 24（列表紧凑行内仍留 10px 呼吸）。
    expect(container.querySelector(".shelf-thumb svg")?.getAttribute("width")).toBe("24");
  });

  it("图片条目使用独立图片预览类，真实缩略图渲染为 img", () => {
    const { container } = renderCard(
      { kind: "image", display_name: "场景.png", file_ext: "png" },
      { layout: "grid", thumbUrl: "data:image/png;base64,preview" },
    );
    const thumb = container.querySelector(".shelf-thumb--image");
    expect(thumb).toBeTruthy();
    expect(thumb?.querySelector("img")).toBeTruthy();
    // 图片不再挂普通文件的扩展名角标。
    expect(container.querySelector(".shelf-thumb--file")).toBeNull();
    expect(container.querySelector(".shelf-thumb-ext")).toBeNull();
  });

  it("网格中普通文件显示扩展名角标，列表模式由 CSS 隐藏", () => {
    const grid = renderCard({ kind: "file", file_ext: "pdf" }, { layout: "grid" });
    expect(grid.container.querySelector(".shelf-thumb-ext")?.textContent).toBe("PDF");
    grid.unmount();

    const list = renderCard({ kind: "file", file_ext: "pdf" }, { layout: "list" });
    expect(list.container.querySelector(".shelf-thumb-ext")).toBeTruthy();
  });
});
