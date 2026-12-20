/**
 * @vitest-environment jsdom
 */
//! 壳层指标轮询：托盘未读总数通过 notifications-changed 事件立即更新。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    desktopShellMetrics: vi.fn(),
    onDesktopShellNotificationsChanged: vi.fn(async () => () => {}),
  };
});

import { desktopShellMetrics, onDesktopShellNotificationsChanged } from "../lib/bridge";
import { useShellMetrics } from "./useShellMetrics";

const metricsMock = vi.mocked(desktopShellMetrics);
const changedMock = vi.mocked(onDesktopShellNotificationsChanged);

function Probe() {
  const { metrics } = useShellMetrics(5000);
  return <span data-testid="unread">{metrics ? metrics.unread_notifications : "loading"}</span>;
}

beforeEach(() => {
  metricsMock.mockReset();
  metricsMock.mockResolvedValue({ unread_notifications: 2 } as Awaited<ReturnType<typeof desktopShellMetrics>>);
  changedMock.mockReset();
  changedMock.mockResolvedValue(() => {});
});

afterEach(() => cleanup());

describe("useShellMetrics", () => {
  it("收到未读数事件后立即更新，卸载时释放监听", async () => {
    const onUnmount = vi.fn();
    const unlisten = vi.fn();
    changedMock.mockImplementationOnce(async (cb) => {
      // 测试用转发：模拟事件到达。
      (Probe as unknown as { emit?: (value: number) => void }).emit = (value) => cb({ unread: value });
      return () => {
        onUnmount();
        unlisten();
      };
    });
    const { unmount } = render(<Probe />);
    expect(await screen.findByText("2")).toBeTruthy();
    await waitFor(() => expect(changedMock).toHaveBeenCalledTimes(1));
    const emit = (Probe as unknown as { emit: (value: number) => void }).emit;

    act(() => emit(0));
    expect(screen.getByText("0")).toBeTruthy();
    act(() => emit(5));
    expect(screen.getByText("5")).toBeTruthy();

    unmount();
    expect(onUnmount).toHaveBeenCalledTimes(1);
  });
});