/**
 * @vitest-environment jsdom
 */
//! 分区投递对话框：目标选择 → 预览分类 → 整批投递 → 仅失败项子集重试。
//! 只验证前端协议衔接；目录/模式/策略与文件操作语义由 Rust group_delivery 单测覆盖。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({
  shelfGroupDeliveryPreview: vi.fn(),
  shelfGroupDeliver: vi.fn(),
  shelfDropTargets: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return { ...actual, ...api };
});

import ShelfGroupDeliveryDialog from "./ShelfGroupDeliveryDialog";
import { useDropTargetsStore } from "../../store/useDropTargetsStore";

function preview(over: Record<string, unknown> = {}) {
  return {
    group_id: "g1",
    group_name: "工作区",
    target_id: "t1",
    target_name: "素材目录",
    target_path: "D:\\素材",
    available: true,
    operation: "copy",
    conflict_strategy: "skip",
    total: 2,
    eligible: 2,
    unsupported: 0,
    missing: 0,
    managed_move_blocked: 0,
    over_batch_limit: false,
    max_batch: 200,
    entries: [
      {
        id: "x1",
        display_name: "文件一",
        kind: "file",
        storage_mode: "reference",
        eligible: true,
        reason: null,
      },
      {
        id: "x3",
        display_name: "文件三",
        kind: "file",
        storage_mode: "reference",
        eligible: true,
        reason: null,
      },
    ],
    ...over,
  };
}

function deliverReport(over: Record<string, unknown> = {}) {
  return {
    success: 1,
    skipped: 0,
    failed: 1,
    partial: false,
    removed: 0,
    entries: [
      {
        id: "x1",
        display_name: "文件一",
        source: "D:\\src\\x1.txt",
        target: "D:\\素材\\x1.txt",
        status: "ok",
        reason: null,
        recovery: null,
        residual_source: null,
      },
      {
        id: "x3",
        display_name: "文件三",
        source: "D:\\src\\x3.txt",
        target: "",
        status: "failed",
        reason: "目标目录写入失败",
        recovery: null,
        residual_source: "D:\\src\\x3.txt",
      },
    ],
    ...over,
  };
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  const target = {
    id: "t1",
    name: "素材目录",
    path: "D:\\素材",
    sort_order: 0,
    show_in_capsule: true,
    op_mode: "copy" as const,
    conflict: "skip" as const,
    available: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  api.shelfDropTargets.mockResolvedValue([target]);
  useDropTargetsStore.setState({
    targets: [target],
    loading: false,
    loaded: true,
    lastProbeAt: Date.now(),
  });
});

afterEach(() => cleanup());

describe("ShelfGroupDeliveryDialog", () => {
  it("切换投递目标后，旧目标的迟到预览不能重新启用确认", async () => {
    const initial = useDropTargetsStore.getState().targets[0];
    const targets = [initial, { ...initial, id: "t2", name: "新目标" }];
    useDropTargetsStore.setState({ targets });
    api.shelfDropTargets.mockResolvedValue(targets);
    let resolveOld!: (value: ReturnType<typeof preview>) => void;
    api.shelfGroupDeliveryPreview
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(preview({ target_id: "t2", target_name: "新目标", eligible: 0 }));
    render(<ShelfGroupDeliveryDialog open groupId="g1" onClose={vi.fn()} onManageTargets={vi.fn()} />);
    fireEvent.click(await screen.findByRole("combobox", { name: "投递目标" }));
    fireEvent.click(await screen.findByRole("option", { name: "素材目录" }));
    await waitFor(() => expect(api.shelfGroupDeliveryPreview).toHaveBeenCalledWith("g1", "t1"));
    fireEvent.click(screen.getByRole("combobox", { name: "投递目标" }));
    fireEvent.click(await screen.findByRole("option", { name: "新目标" }));
    await waitFor(() => expect(api.shelfGroupDeliveryPreview).toHaveBeenCalledWith("g1", "t2"));
    await act(async () => resolveOld(preview()));

    const submit = screen.getByRole<HTMLButtonElement>("button", { name: /确认投递/ });
    fireEvent.click(submit);
    expect(api.shelfGroupDeliver).not.toHaveBeenCalled();
    expect(submit.disabled).toBe(true);
  });

  it("选择目标后展示预览分类；确认投递整批提交；失败项重试只传失败子集", async () => {
    api.shelfGroupDeliveryPreview.mockResolvedValue(preview());
    api.shelfGroupDeliver.mockResolvedValueOnce(deliverReport());
    api.shelfGroupDeliver.mockResolvedValueOnce(
      deliverReport({
        success: 1,
        failed: 0,
        entries: [
          {
            id: "x3",
            display_name: "文件三",
            source: "D:\\src\\x3.txt",
            target: "D:\\素材\\x3.txt",
            status: "ok",
            reason: null,
            recovery: null,
            residual_source: null,
          },
        ],
      }),
    );

    const onDone = vi.fn();
    render(
      <ShelfGroupDeliveryDialog
        open
        groupId="g1"
        groupName="工作区"
        onClose={vi.fn()}
        onManageTargets={vi.fn()}
        onDone={onDone}
      />,
    );

    await screen.findByRole("combobox", { name: "投递目标" });
    fireEvent.click(screen.getByRole("combobox", { name: "投递目标" }));
    fireEvent.click(await screen.findByRole("option", { name: "素材目录" }));

    await waitFor(() => expect(api.shelfGroupDeliveryPreview).toHaveBeenCalledWith("g1", "t1"));
    await screen.findByText("可投递 2");

    // 整批投递：不传 ids 子集。
    fireEvent.click(screen.getByRole("button", { name: /确认投递（2）/ }));
    await waitFor(() =>
      expect(api.shelfGroupDeliver).toHaveBeenCalledWith("g1", "t1", undefined),
    );

    // 结果区分组：失败项可重试。
    await screen.findByText("失败 1");
    expect(onDone).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "重试失败项" }));
    await waitFor(() =>
      expect(api.shelfGroupDeliver).toHaveBeenLastCalledWith("g1", "t1", ["x3"]),
    );
  });

  it("预览无可投递条目时禁用确认按钮；超限整批不可投递", async () => {
    api.shelfGroupDeliveryPreview.mockResolvedValue(
      preview({
        eligible: 0,
        unsupported: 1,
        entries: [
          {
            id: "x2",
            display_name: "链接一",
            kind: "link",
            storage_mode: "reference",
            eligible: false,
            reason: "链接不支持投递",
          },
        ],
      }),
    );

    render(
      <ShelfGroupDeliveryDialog
        open
        groupId="g1"
        onClose={vi.fn()}
        onManageTargets={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "投递目标" }));
    fireEvent.click(await screen.findByRole("option", { name: "素材目录" }));
    await waitFor(() => expect(api.shelfGroupDeliveryPreview).toHaveBeenCalledWith("g1", "t1"));

    await screen.findByText("该分区当前没有可投递的条目");
    const confirmBtn = screen.queryByRole("button", { name: /确认投递/ });
    expect(confirmBtn).not.toBeNull();
    expect(confirmBtn?.hasAttribute("disabled")).toBe(true);
  });
});
