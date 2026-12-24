/**
 * @vitest-environment jsdom
 */
//! `useMobileCastCore` 的帧节流选项（胶囊会话行缩略图 + 沉浸预览用）。
//!
//! 手机投屏按 24fps 推帧；胶囊 340×440 面板如果逐帧 setState，整块面板每秒
//! 重渲染 24 次。节流模式只保留最新一帧、按 `frameThrottleMs`（胶囊用 500ms
//! ≈2fps）合并落 state——这里锁住：合并、只落最新、结束事件不把旧帧画回来、
//! 不订阅帧时不注册监听。完整页投屏面板不传节流（逐帧），由
//! `MobileCastSection.test.tsx` 覆盖。

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  MobileCastFrameEvent,
  MobileCastStateEvent,
  MobileCastStatus,
} from "../../lib/contracts/models";

const h = vi.hoisted(() => ({
  frame: null as ((event: { payload: MobileCastFrameEvent }) => void) | null,
  state: null as ((event: { payload: MobileCastStateEvent }) => void) | null,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    if (name === "mobile-cast-frame") {
      h.frame = handler as (event: { payload: MobileCastFrameEvent }) => void;
    }
    if (name === "mobile-cast-state") {
      h.state = handler as (event: { payload: MobileCastStateEvent }) => void;
    }
    return () => {};
  }),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    mobileCastStatus: vi.fn(),
    mobileCastStop: vi.fn(async () => true),
  };
});

import { mobileCastStatus } from "../../lib/bridge";
import { useMobileCastCore, type MobileCastCore } from "./useMobileCastCore";

const statusMock = vi.mocked(mobileCastStatus);

const LIVE: MobileCastStatus = {
  enabled: true,
  listening: true,
  port: 47823,
  fingerprint: "a".repeat(64),
  error: null,
  session: {
    session: "s1",
    device_id: "d1",
    device_name: "Pixel 8",
    width: 1080,
    height: 2400,
    fps: 24,
    frames: 120,
    bytes: 900_000,
    started_at: "2026-12-15T02:00:00Z",
  },
};

function frameEvent(overrides: Partial<MobileCastFrameEvent> = {}): MobileCastFrameEvent {
  return {
    session: "s1",
    seq: 1,
    width: 1080,
    height: 2400,
    bytes: 2048,
    frames: 1,
    fps: 24,
    ts: Date.now(),
    data: "data:image/png;base64,AAAA",
    ...overrides,
  };
}

/** 每次 render 计数 +1：用来断言节流没有把每一帧都变成一次重渲染。 */
let renders = 0;

function Probe({ options }: { options: Parameters<typeof useMobileCastCore>[0] }) {
  renders += 1;
  const core: MobileCastCore = useMobileCastCore(options);
  return (
    <div>
      <span data-testid="seq">{core.frame?.seq ?? "none"}</span>
      <span data-testid="live">{String(core.live)}</span>
      <span data-testid="stale">{core.staleSeconds}</span>
    </div>
  );
}

beforeEach(() => {
  h.frame = null;
  h.state = null;
  renders = 0;
  statusMock.mockReset().mockResolvedValue(LIVE);
});

afterEach(() => {
  cleanup();
});

describe("useMobileCastCore：帧节流", () => {
  it("24fps 帧流合并到 ~2fps：只落最新一帧，整段帧流只带来一次重渲染", async () => {
    render(<Probe options={{ subscribeFrames: true, frameThrottleMs: 500 }} />);
    await waitFor(() => expect(h.frame).not.toBeNull());
    await waitFor(() => expect(screen.getByTestId("live").textContent).toBe("true"));
    const base = renders;

    await act(async () => {
      for (let seq = 1; seq <= 10; seq += 1) {
        h.frame?.({ payload: frameEvent({ seq, frames: seq }) });
      }
    });
    // 还没到节拍：state 里没有帧，也没有为 10 帧各重渲染一次
    expect(screen.getByTestId("seq").textContent).toBe("none");
    expect(renders).toBe(base);

    await waitFor(() => expect(screen.getByTestId("seq").textContent).toBe("10"), {
      timeout: 2_000,
    });
    // 10 帧只落 1 次帧状态；最多再加一次 staleSeconds 秒级刷新（帧落 state 时
    // 距发出已过约半个节拍，四舍五入可能从 0 变 1），绝不是 10 次。
    expect(renders - base).toBeLessThanOrEqual(3);
  });

  it("冻结阈值读取共享 5s：帧 ts 落后时 staleSeconds 立刻反映真实滞后", async () => {
    render(<Probe options={{ subscribeFrames: true, frameThrottleMs: 100 }} />);
    await waitFor(() => expect(h.frame).not.toBeNull());
    await act(async () => {
      h.frame?.({ payload: frameEvent({ seq: 7, ts: Date.now() - 7_000 }) });
    });
    await waitFor(() => expect(screen.getByTestId("seq").textContent).toBe("7"), {
      timeout: 2_000,
    });
    await waitFor(
      () => expect(Number(screen.getByTestId("stale").textContent)).toBeGreaterThanOrEqual(7),
      { timeout: 2_000 },
    );
  });

  it("会话结束事件清空待落帧与当前帧，节拍到来也不会把旧帧画回来", async () => {
    render(<Probe options={{ subscribeFrames: true, frameThrottleMs: 200 }} />);
    await waitFor(() => expect(h.frame).not.toBeNull());
    await act(async () => {
      h.frame?.({ payload: frameEvent({ seq: 3 }) });
      h.state?.({ payload: { phase: "ended", session: null, error: null } });
    });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(screen.getByTestId("seq").textContent).toBe("none");
  });

  it("subscribeFrames:false 不注册逐帧监听，状态监听照常", async () => {
    render(<Probe options={{ subscribeFrames: false }} />);
    await waitFor(() => expect(statusMock).toHaveBeenCalled());
    expect(h.frame).toBeNull();
    expect(h.state).not.toBeNull();
  });
});