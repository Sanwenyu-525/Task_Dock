/**
 * @vitest-environment jsdom
 */
//! CaptureDeliveryDialog：批量投递分区展示（新建 / 已存在 / 失败），失败项只重发失败 id。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CaptureDeliveryDialog from "./CaptureDeliveryDialog";

const GROUP = {
  id: "g-work",
  name: "工作",
  builtin: false,
  sort_order: 1,
  item_count: 2,
  icon_key: "briefcase" as const,
  color_token: "blue" as const,
  file_count: 2,
  folder_count: 0,
};

const api = vi.hoisted(() => ({
  shelfGroups: vi.fn(),
  quickCaptureBatchDeliver: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bridge")>()),
  ...api,
}));

beforeEach(() => {
  vi.clearAllMocks();
  api.shelfGroups.mockResolvedValue([GROUP]);
});

afterEach(cleanup);

describe("CaptureDeliveryDialog", () => {
  it("分区展示新建/已存在/失败，重试只重发失败 id，已成功项不重跑", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const onClose = vi.fn();
    api.quickCaptureBatchDeliver
      .mockResolvedValueOnce({
        requested: 3,
        delivered: 1,
        duplicate: 1,
        failed: 1,
        items: [
          {
            capture_id: "cap-1",
            status: "delivered",
            target_id: "g-work",
            reason: null,
            shelf_item_id: "shelf-1",
          },
          {
            capture_id: "cap-2",
            status: "duplicate",
            target_id: "g-work",
            reason: null,
            shelf_item_id: "shelf-1",
          },
          {
            capture_id: "cap-3",
            status: "failed",
            target_id: "g-work",
            reason: "记录不存在或已删除",
            shelf_item_id: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        requested: 1,
        delivered: 1,
        duplicate: 0,
        failed: 0,
        items: [
          {
            capture_id: "cap-3",
            status: "delivered",
            target_id: "g-work",
            reason: null,
            shelf_item_id: "shelf-3",
          },
        ],
      });

    render(
      <CaptureDeliveryDialog
        open
        captureIds={["cap-1", "cap-2", "cap-3"]}
        onClose={onClose}
        onDone={onDone}
      />,
    );

    // 分区选择是全局 Select：只有一个分区时自动选中，触发器直接显示分区名。
    const target = await screen.findByRole("combobox", { name: "目标分区" });
    expect(target.textContent).toContain("工作");
    await user.click(screen.getByRole("button", { name: /投递 3 条/ }));

    await waitFor(() =>
      expect(api.quickCaptureBatchDeliver).toHaveBeenCalledWith(
        ["cap-1", "cap-2", "cap-3"],
        "g-work",
      ),
    );
    // 失败项分区展示，带原因；对话框保留供重试。
    expect(await screen.findByText(/新建 1，已存在 1，失败 1/)).toBeTruthy();
    expect(screen.getByText("记录不存在或已删除")).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();

    // 重试只重发失败 id；cap-1/cap-2 不重跑。
    await user.click(screen.getByRole("button", { name: /重试（1）/ }));
    await waitFor(() =>
      expect(api.quickCaptureBatchDeliver).toHaveBeenCalledWith(["cap-3"], "g-work"),
    );
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith({ delivered: 2, duplicate: 1, failed: 0 }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("全部成功后自动关闭并回传汇总", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const onClose = vi.fn();
    api.quickCaptureBatchDeliver.mockResolvedValueOnce({
      requested: 2,
      delivered: 2,
      duplicate: 0,
      failed: 0,
      items: [
        {
          capture_id: "cap-1",
          status: "delivered",
          target_id: "g-work",
          reason: null,
          shelf_item_id: "shelf-1",
        },
        {
          capture_id: "cap-2",
          status: "delivered",
          target_id: "g-work",
          reason: null,
          shelf_item_id: "shelf-2",
        },
      ],
    });

    render(
      <CaptureDeliveryDialog
        open
        captureIds={["cap-1", "cap-2"]}
        onClose={onClose}
        onDone={onDone}
      />,
    );

    await user.click(await screen.findByRole("button", { name: /投递 2 条/ }));
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith({ delivered: 2, duplicate: 0, failed: 0 }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
