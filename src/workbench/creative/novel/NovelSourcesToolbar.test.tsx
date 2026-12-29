/**
 * @vitest-environment jsdom
 */
//! 外部资料来源工具栏的只读/归档/扫描态：前端禁用只是提示，后端门禁仍是最终防线。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";

import { NovelSourcesToolbar } from "./NovelSourcesToolbar";
import type { NovelSourceRoot, NovelSourceScanRun } from "../../../lib/bridge";

afterEach(cleanup);

const root: NovelSourceRoot = {
  id: "root-1",
  projectId: "p1",
  folderPath: "D:\\novel\\draft",
  sourceKind: "project_folder",
  role: "source",
  enabled: true,
  recursive: true,
  maxDepth: 8,
  includeHidden: false,
  includeExtensions: ["txt", "md"],
  excludePatterns: [],
  status: "ready",
  lastScanAt: null,
  lastScanId: null,
  fileCount: 12,
  readyCount: 9,
  createdAt: "2026-12-05T10:00:00+08:00",
  updatedAt: "2026-12-05T10:00:00+08:00",
};

const runningScan: NovelSourceScanRun = {
  id: "scan-1",
  projectId: "p1",
  rootId: "root-1",
  mode: "incremental",
  status: "running",
  startedAt: "2026-12-05T10:00:00+08:00",
  finishedAt: null,
  filesSeen: 3,
  filesParsed: 0,
  filesSkipped: 0,
  filesFailed: 0,
  filesNew: 0,
  filesChanged: 0,
  filesUnchanged: 0,
  filesMissing: 0,
  filesDuplicate: 0,
  bytesRead: 1024,
  budgetExceeded: false,
  errorCode: null,
  errorMessage: null,
};

function renderToolbar(overrides: Partial<ComponentProps<typeof NovelSourcesToolbar>> = {}) {
  const onAddRoot = vi.fn();
  const onStartScan = vi.fn();
  const onVerify = vi.fn();
  render(
    <NovelSourcesToolbar
      roots={[root]}
      activeRoot={root}
      activeRootId={root.id}
      archived={false}
      addBusy={false}
      scanning={false}
      scanBusy={false}
      scan={null}
      error={null}
      onSelectRoot={vi.fn()}
      onAddRoot={onAddRoot}
      onStartScan={onStartScan}
      onVerify={onVerify}
      onCancelScan={vi.fn()}
      onRequestDelete={vi.fn()}
      onClearError={vi.fn()}
      {...overrides}
    />,
  );
  return { onAddRoot, onStartScan, onVerify };
}

function button(name: string | RegExp): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

describe("NovelSourcesToolbar", () => {
  it("有待扫描目录时允许添加与扫描，并展示目录统计", () => {
    const { onStartScan, onVerify } = renderToolbar();
    // 目录选择是全局 Select：选中项由触发器文案体现。
    expect(screen.getByRole("combobox", { name: "选择来源目录" }).textContent).toContain("draft");
    expect(screen.getByText(/12 个文件/)).toBeTruthy();
    expect(button(/添加目录/).disabled).toBe(false);
    fireEvent.click(button(/扫描/));
    expect(onStartScan).toHaveBeenCalledTimes(1);
    fireEvent.click(button("重新核验"));
    expect(onVerify).toHaveBeenCalledTimes(1);
  });

  it("扫描进行中禁用扫描并显示取消", () => {
    renderToolbar({ scanning: true, scanBusy: true, scan: runningScan });
    expect(button(/扫描/).disabled).toBe(true);
    expect(button("重新核验").disabled).toBe(true);
    expect(button(/取消/).disabled).toBe(false);
    expect(screen.getByRole("status").textContent).toContain("扫描中：3 个文件");
  });

  it("目录枚举失败属于部分扫描，保留原索引且不冒充扫描预算耗尽", () => {
    renderToolbar({
      scan: {
        ...runningScan,
        status: "partial",
        finishedAt: "2026-12-05T10:01:00+08:00",
        filesSkipped: 1,
        filesMissing: 0,
        budgetExceeded: false,
        errorCode: "source_walk_incomplete",
        errorMessage: "部分目录无法读取",
      },
    });
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("部分目录读取失败，未核实索引已保留");
    expect(status.textContent).not.toContain("已触发扫描预算");
    expect(button("重新核验").disabled).toBe(false);
  });

  it("归档后仍显示目录，但所有写按钮禁用", () => {
    renderToolbar({ archived: true });
    expect((screen.getByRole("combobox", { name: "选择来源目录" }) as HTMLButtonElement).disabled).toBe(false);
    expect(button(/添加目录/).disabled).toBe(true);
    expect(button(/扫描/).disabled).toBe(true);
    expect(button("重新核验").disabled).toBe(true);
    expect(button("解除来源目录").disabled).toBe(true);
    expect(screen.getByText(/项目已归档：可以浏览目录/)).toBeTruthy();
  });

  it("工作空间目录带默认标识，且不提供解除登记入口", () => {
    renderToolbar({ workspaceRootPath: "D:\\novel\\draft" });
    expect(screen.getByRole("combobox", { name: "选择来源目录" }).textContent).toContain("工作空间目录 · D:\\novel\\draft");
    expect(screen.getByText("工作空间目录")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "解除来源目录" })).toBeNull();
  });

  it("未登记目录时扫描禁用，并提示先添加目录", () => {
    renderToolbar({ roots: [], activeRoot: null, activeRootId: null });
    expect(button(/扫描/).disabled).toBe(true);
    expect(screen.getByText(/尚未登记来源目录/)).toBeTruthy();
  });
});
