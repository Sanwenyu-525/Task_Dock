//! 快速抽屉纯函数测试：分区过滤截断、路径回退与暂存架预览计数。

import { describe, expect, it } from "vitest";
import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import type { ShelfItem, ShelfPage } from "../../lib/contracts/models";
import {
  DRAWER_PREVIEW_LIMIT,
  DRAWER_SHELF_LIMIT,
  normalizeDrawerZone,
  shelfPreview,
  zonePath,
  zonePreview,
} from "./drawerModel";

function file(id: string, zone: NonNullable<DesktopFileItem["auto_zone"]>): DesktopFileItem {
  return {
    id,
    name: `${id}.txt`,
    path: `C:\\Users\\demo\\Desktop\\${id}.txt`,
    is_dir: false,
    ext: "txt",
    size: 10,
    modified_ms: 100,
    zone,
    auto_zone: zone,
  };
}

function shelfItem(id: string): ShelfItem {
  return {
    id,
    kind: "file",
    display_name: `${id}.pdf`,
    source_kind: "picker",
    storage_mode: "reference",
    original_path: null,
    managed_path: null,
    content: null,
    byte_size: 10,
    file_ext: "pdf",
    favorite: false,
    pinned: false,
    exists_state: "ok",
    group_id: null,
    scene_id: null,
    note: "",
    expire_at: null,
    created_at: "",
    updated_at: "",
  };
}

describe("drawerModel", () => {
  it("按分区过滤并截取预览，保留总数与剩余数", () => {
    const items = [
      ...Array.from({ length: DRAWER_PREVIEW_LIMIT + 2 }, (_, index) => file(`docs-${index}`, "docs")),
      file("dev-0", "dev"),
    ];
    const preview = zonePreview(items, "docs");
    expect(preview.total).toBe(DRAWER_PREVIEW_LIMIT + 2);
    expect(preview.items).toHaveLength(DRAWER_PREVIEW_LIMIT);
    expect(preview.hidden).toBe(2);
    expect(zonePreview(items, "apps")).toEqual({ total: 0, items: [], hidden: 0 });
  });

  it("暂存架预览使用 total 并截断条目", () => {
    const page: ShelfPage = {
      total: 9,
      items: Array.from({ length: DRAWER_SHELF_LIMIT + 1 }, (_, index) => shelfItem(`s-${index}`)),
    };
    const preview = shelfPreview(page);
    expect(preview.items).toHaveLength(DRAWER_SHELF_LIMIT);
    expect(preview.total).toBe(9);
    expect(preview.hidden).toBe(5);
    expect(shelfPreview(null)).toEqual({ total: 0, items: [], hidden: 0 });
  });

  it("分区路径优先用户桌面并回退公共桌面，非法分区名返回 null", () => {
    expect(zonePath({ items: [], user_desktop: "C:\\Users\\demo\\Desktop", public_desktop: "C:\\Public\\Desktop" })).toBe(
      "C:\\Users\\demo\\Desktop",
    );
    expect(zonePath({ items: [], user_desktop: null, public_desktop: "C:\\Public\\Desktop" })).toBe(
      "C:\\Public\\Desktop",
    );
    expect(zonePath(null)).toBe("");
    expect(normalizeDrawerZone("docs")).toBe("docs");
    expect(normalizeDrawerZone("shelf")).toBe("shelf");
    expect(normalizeDrawerZone("unknown")).toBeNull();
    expect(normalizeDrawerZone(null)).toBeNull();
  });
});