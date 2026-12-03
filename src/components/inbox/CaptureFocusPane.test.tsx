/**
 * @vitest-environment jsdom
 */
//! CaptureFocusPane 行为测试：keyset 首屏、逐条处理推进、失败停留与快捷键。

import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CaptureFocusPane from "./CaptureFocusPane";
import { useUiStore } from "../../store/useUiStore";
import type { CaptureItem } from "../../lib/bridge";

const api = vi.hoisted(() => ({
  quickCaptureFocusPage: vi.fn(),
  quickCaptureMarkHandled: vi.fn(),
  quickCaptureConvertToTask: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bridge")>()),
  ...api,
}));

function item(id: string, content: string): CaptureItem {
  return {
    id,
    client_id: `c-${id}`,
    kind: "text",
    content,
    url: null,
    note: null,
    status: "inbox",
    task_id: null,
    source: "quick-capture",
    created_at: "2026-12-02T01:00:00Z",
    updated_at: "2026-12-02T01:00:00Z",
    attachments: [],
  };
}

const page = {
  items: [item("a", "第一条待处理"), item("b", "第二条待处理")],
  total: 2,
  next_cursor: null,
  has_more: false,
  session_token: "session-1",
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  api.quickCaptureFocusPage.mockResolvedValue(page);
  api.quickCaptureMarkHandled.mockImplementation(async (id: string) => ({
    ...item(id, id),
    status: "handled",
  }));
  useUiStore.setState({ toasts: [], toast: null });
});

describe("CaptureFocusPane", () => {
  it("首屏按冻结筛选读取，标记成功后自动进入下一条", async () => {
    const user = userEvent.setup();
    render(
      <CaptureFocusPane
        status="inbox"
        kind="text"
        query="待处理"
        onExit={vi.fn()}
        onChanged={vi.fn(async () => undefined)}
      />,
    );

    expect(await screen.findByText("第一条待处理")).toBeTruthy();
    expect(screen.getByText("第 1 / 2 条")).toBeTruthy();
    expect(api.quickCaptureFocusPage).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "inbox",
        kind: "text",
        query: "待处理",
        limit: 30,
      }),
    );

    await user.click(screen.getByRole("button", { name: /标记已处理/ }));
    await waitFor(() => expect(api.quickCaptureMarkHandled).toHaveBeenCalledWith("a"));
    expect(await screen.findByText("第二条待处理")).toBeTruthy();
    expect(screen.getByText("第 2 / 2 条")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /标记已处理/ }));
    await waitFor(() => expect(api.quickCaptureMarkHandled).toHaveBeenCalledWith("b"));
    expect(await screen.findByText("本轮专注处理完成")).toBeTruthy();
  });

  it("处理失败时停留在当前条目并显示真实错误", async () => {
    const user = userEvent.setup();
    api.quickCaptureMarkHandled.mockRejectedValueOnce(new Error("数据库不可用"));
    render(
      <CaptureFocusPane
        status="inbox"
        kind="all"
        query=""
        onExit={vi.fn()}
        onChanged={vi.fn(async () => undefined)}
      />,
    );

    expect(await screen.findByText("第一条待处理")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /标记已处理/ }));
    expect(await screen.findByText("数据库不可用")).toBeTruthy();
    expect(screen.getByText("第一条待处理")).toBeTruthy();
    expect(screen.queryByText("第二条待处理")).toBeNull();
  });

  it("J / ArrowDown 推进下一条，Esc 退出", async () => {
    const onExit = vi.fn();
    render(
      <CaptureFocusPane
        status="inbox"
        kind="all"
        query=""
        onExit={onExit}
        onChanged={vi.fn(async () => undefined)}
      />,
    );

    expect(await screen.findByText("第一条待处理")).toBeTruthy();
    fireEvent.keyDown(window, { key: "j" });
    expect(await screen.findByText("第二条待处理")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("首条上一条禁用；末条跳过进入结算，统计与集合一致", async () => {
    const user = userEvent.setup();
    render(
      <CaptureFocusPane
        status="inbox"
        kind="all"
        query=""
        onExit={vi.fn()}
        onChanged={vi.fn(async () => undefined)}
      />,
    );

    expect(await screen.findByText("第一条待处理")).toBeTruthy();
    // 首条：上一条禁用。
    const prevBtn = screen.getByRole("button", { name: /上一条/ }) as HTMLButtonElement;
    expect(prevBtn.disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: /跳过/ }));
    expect(await screen.findByText("第二条待处理")).toBeTruthy();
    // 末条跳过进入结算。
    await user.click(screen.getByRole("button", { name: /跳过/ }));
    expect(await screen.findByText("本轮专注处理完成")).toBeTruthy();
    // 结算数字与集合一致：浏览 2、跳过 2、失败 0。
    expect(screen.getByText(/浏览 2/)).toBeTruthy();
    expect(screen.getByText(/跳过 2/)).toBeTruthy();
    expect(screen.getByText(/失败 0/)).toBeTruthy();
  });

  it("返回上一条不丢失已处理集合", async () => {
    const user = userEvent.setup();
    api.quickCaptureFocusPage.mockResolvedValueOnce({
      items: [item("a", "甲条"), item("b", "乙条"), item("c", "丙条")],
      total: 3,
      next_cursor: null,
      has_more: false,
      session_token: "session-3",
    });
    render(
      <CaptureFocusPane
        status="inbox"
        kind="all"
        query=""
        onExit={vi.fn()}
        onChanged={vi.fn(async () => undefined)}
      />,
    );

    expect(await screen.findByText("甲条")).toBeTruthy();
    // 前进到乙条并标记成功。
    fireEvent.keyDown(window, { key: "j" });
    expect(await screen.findByText("乙条")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /标记已处理/ }));
    await waitFor(() => expect(api.quickCaptureMarkHandled).toHaveBeenCalledWith("b"));
    expect(await screen.findByText("丙条")).toBeTruthy();

    // 返回上一条再前进：已处理集合在往返后不丢失。
    await user.click(screen.getByRole("button", { name: /上一条/ }));
    expect(await screen.findByText("乙条")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /下一条/ }));
    expect(await screen.findByText("丙条")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /跳过/ }));
    expect(await screen.findByText("本轮专注处理完成")).toBeTruthy();
    expect(screen.getByText(/已处理 1/)).toBeTruthy();
    expect(screen.getByText(/跳过 2/)).toBeTruthy();
  });

  it("退出按钮与 Esc 走同一出口，并统一触发 onChanged 刷新", async () => {
    const onExit = vi.fn();
    const onChanged = vi.fn(async () => undefined);
    const { rerender } = render(
      <CaptureFocusPane
        status="inbox"
        kind="all"
        query=""
        onExit={onExit}
        onChanged={onChanged}
      />,
    );
    expect(await screen.findByText("第一条待处理")).toBeTruthy();

    await userEvent.setup().click(screen.getByRole("button", { name: /退出专注/ }));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1);

    rerender(
      <CaptureFocusPane
        status="inbox"
        kind="all"
        query=""
        onExit={onExit}
        onChanged={onChanged}
      />,
    );
    expect(await screen.findByText("第一条待处理")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onExit).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});
