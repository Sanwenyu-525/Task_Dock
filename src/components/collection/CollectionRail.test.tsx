/**
 * @vitest-environment jsdom
 */
//! 左栏分区计数口径：主计数用 file_count，folder_count 只作辅助说明；
//! 不允许再用 item_count 把文件夹混进「文件数」，也不允许把 0 文件的分区折叠掉。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const bridge = vi.hoisted(() => ({
  shelfDropTargets: vi.fn(async () => [] as unknown[]),
}));

vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bridge")>()),
  ...bridge,
}));

import CollectionRail from "./CollectionRail";
import { useShelfStore } from "../../store/useShelfStore";
import { useDropTargetsStore } from "../../store/useDropTargetsStore";

function group(id: string, name: string, fileCount: number, folderCount: number) {
  return {
    id,
    name,
    builtin: id === "shelf-default",
    sort_order: 0,
    item_count: fileCount + folderCount,
    icon_key: "folder" as const,
    color_token: "neutral" as const,
    file_count: fileCount,
    folder_count: folderCount,
  };
}

const stats = {
  total: 12,
  file_count: 8,
  image_count: 0,
  folder_count: 4,
  link_count: 0,
  text_count: 0,
  managed_bytes: 0,
  disk_bytes: 0,
  quota_mb: 2048,
};

beforeEach(() => {
  bridge.shelfDropTargets.mockResolvedValue([]);
  useDropTargetsStore.setState({
    targets: [],
    loading: false,
    loaded: true,
    lastProbeAt: null,
    error: null,
    ops: {},
    reports: {},
    reportNames: {},
    lastTargetId: null,
    manageRequest: 0,
  });
  useShelfStore.setState({
    groups: [],
    stats,
    items: [],
    total: 0,
    filter: { search: "", kind: "all", group_id: "all", favorite_only: false },
  });
});

afterEach(cleanup);

describe("CollectionRail 空间口径", () => {
  it("存储目录占用用 disk_bytes，托管配额用 managed_bytes / quota_mb，进度条不混用目录占用", () => {
    useShelfStore.setState({
      stats: {
        ...stats,
        disk_bytes: 1374389535,
        managed_bytes: 805306368,
        quota_mb: 2048,
      },
    });
    const { container } = render(<CollectionRail />);

    expect(screen.getByText("存储目录占用")).toBeTruthy();
    expect(screen.getByText("1.28 GB")).toBeTruthy();
    expect(screen.getByText("托管配额")).toBeTruthy();
    expect(screen.getByText("768 MB / 2048 MB")).toBeTruthy();

    const bar = container.querySelector('[role="progressbar"]');
    expect(bar).toBeTruthy();
    expect(bar?.getAttribute("aria-valuenow")).toBe("38");
    // 进度条分子是 768 MB / 2048 MB，而不是 disk_bytes 的 1.28 GB。
    expect((bar?.querySelector("i") as HTMLElement).style.width).toBe("37.5%");
  });

  it("统计不可用时标注估算值，且不渲染伪造的配额百分比", () => {
    useShelfStore.setState({
      stats: null,
      items: [
        {
          id: "a",
          kind: "file",
          display_name: "a.pdf",
          source_kind: "picker",
          storage_mode: "reference",
          original_path: "D:/a.pdf",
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
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
        },
      ],
      total: 1,
    });
    const { container } = render(<CollectionRail />);

    expect(screen.getByText("估算")).toBeTruthy();
    expect(screen.getByText(/已知大小估算/)).toBeTruthy();
    expect(screen.getByText("配额未知")).toBeTruthy();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
    expect(container.textContent).not.toContain("0%");
  });

  it("quota_mb 为 0 时显示未设置配额，不渲染进度条", () => {
    useShelfStore.setState({ stats: { ...stats, quota_mb: 0, managed_bytes: 2048 } });
    const { container } = render(<CollectionRail />);
    expect(screen.getByText("未设置配额")).toBeTruthy();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });
});

describe("CollectionRail 分区计数", () => {
  it("主计数显示 file_count，folder_count 单独说明，不混入 item_count", () => {
    useShelfStore.setState({
      groups: [group("work", "工作资料", 4, 2)],
    });
    render(<CollectionRail />);

    const button = screen.getByRole("button", { name: /工作资料/ });
    expect(button.textContent).toContain("4");
    expect(button.textContent).toContain("2 个文件夹");
    expect(button.textContent).not.toContain("6");
  });

  it("folder_count=0 不显示辅助说明；0 文件分区仍保留入口", () => {
    useShelfStore.setState({
      groups: [group("empty", "空分区", 0, 0)],
    });
    render(<CollectionRail />);

    const button = screen.getByRole("button", { name: /空分区/ });
    expect(button).toBeTruthy();
    expect(button.textContent).not.toContain("个文件夹");
    expect(button.textContent).toContain("0");
  });
});
