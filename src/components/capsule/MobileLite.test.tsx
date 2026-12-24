/**
 * @vitest-environment jsdom
 */
//! 胶囊内「手机互传」面板的行为测试（2026-12-16：共享内核 + 后续能力接入）。
//!
//! 覆盖验收要求里的关键项：
//! 1. 面板消费共享内核：状态/设备/传输/动作与完整页同一份（不再各写一套）；
//! 2. 后续能力已接入：端口设置、TLS 指纹、面板内配对（二维码 + 6 位码 + 倒计时 +
//!    重新生成）、加入暂存架的选分组、图片缩略图、投屏画面/虚拟屏深链；
//! 3. 真实性：未开启不说运行中、读取失败不说「还没有配对」、pending 不显示「已接收」；
//! 4. 截断不静默：超出 12 条时给出完整页入口；
//! 5. 破坏性动作必须先确认，确认前不调用后端。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  settings: { mobile_sync_enabled: true, mobile_sync_port: 47822 } as Record<string, unknown>,
  update: vi.fn(),
  status: vi.fn(),
  files: vi.fn(),
  cast: vi.fn(),
  revoke: vi.fn(),
  remove: vi.fn(),
  reveal: vi.fn(),
  offer: vi.fn(),
  openInbox: vi.fn(),
  importShelf: vi.fn(),
  castStop: vi.fn(),
  pick: vi.fn(),
  thumb: vi.fn(),
  groups: vi.fn(),
  startPairing: vi.fn(),
  cancelPairing: vi.fn(),
  notifyChanged: vi.fn(),
  openWorkbench: vi.fn(),
  // 捕获 `@tauri-apps/api/event` 的监听器，测试里可按事件名推送投屏帧/状态。
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (e: { payload: unknown }) => void) => {
    let set = h.listeners.get(event);
    if (!set) {
      set = new Set();
      h.listeners.set(event, set);
    }
    const bucket = set;
    bucket.add(handler);
    return () => {
      bucket.delete(handler);
    };
  }),
}));

/** 模拟后端事件推送（与真实 Tauri `listen` 的回调形参一致：`{ payload }`）。 */
function emit(event: string, payload: unknown) {
  const set = h.listeners.get(event);
  if (!set || set.size === 0) throw new Error(`no listener registered for ${event}`);
  for (const handler of [...set]) handler({ payload });
}

vi.mock("../../lib/bridge", () => ({
  mobileSyncStatus: () => h.status(),
  mobileFileList: () => h.files(),
  mobileCastStatus: () => h.cast(),
  mobileSyncRevokeDevice: (id: string) => h.revoke(id),
  mobileFileDelete: (id: string) => h.remove(id),
  mobileFileReveal: (id: string) => h.reveal(id),
  mobileFileOffer: (paths: string[]) => h.offer(paths),
  mobileFileOpenInbox: () => h.openInbox(),
  mobileFileImportShelf: (id: string, groupId: string | null) => h.importShelf(id, groupId),
  mobileFileThumbnail: (id: string, maxPx: number) => h.thumb(id, maxPx),
  mobileCastStop: () => h.castStop(),
  mobileSyncStartPairing: () => h.startPairing(),
  mobileSyncCancelPairing: () => h.cancelPairing(),
  shelfGroups: () => h.groups(),
}));

vi.mock("../../store/useSettingsStore", () => ({
  useSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({ settings: h.settings, update: h.update }),
}));

vi.mock("../../lib/mobilePairing", () => ({
  MOBILE_SYNC_CHANGED_EVENT: "taskdock:mobile-sync-changed",
  notifyMobileSyncChanged: () => h.notifyChanged(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (...args: unknown[]) => h.pick(...args),
}));

vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...args: unknown[]) => h.openWorkbench(...args),
}));

import MobileLite from "./MobileLite";

const ONLINE = "2026-12-15T02:00:00Z";

function status(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    running: true,
    port: 47822,
    lan_ip: "192.168.1.5",
    base_url: "http://192.168.1.5:47822",
    server_name: "TaskDock",
    instance_id: "i-1",
    fingerprint: "1A2B3C4D",
    error: null,
    pairing: null,
    paired_device: null,
    devices: [
      {
        id: "d1",
        name: "Pixel 8",
        platform: "android",
        created_at: "2026-12-01T10:00:00Z",
        last_seen_at: new Date().toISOString(),
        last_ip: "192.168.1.9",
        revoked_at: null,
      },
      {
        id: "d2",
        name: "Redmi Note",
        platform: "android",
        created_at: "2026-12-02T10:00:00Z",
        last_seen_at: "2026-12-13T08:00:00Z",
        last_ip: "192.168.1.10",
        revoked_at: null,
      },
    ],
    ...overrides,
  };
}

function file(overrides: Record<string, unknown> = {}) {
  return {
    id: "f1",
    direction: "to_desktop" as const,
    name: "screenshot.png",
    size: 2048,
    sha256: "x",
    status: "ready" as const,
    chunk_size: 1024,
    chunks: 2,
    received_chunks: 2,
    created_at: "2026-12-14T08:00:00Z",
    updated_at: "2026-12-14T08:01:00Z",
    completed_at: "2026-12-14T08:01:00Z",
    shelf_item_id: null,
    shelf_imported_at: null,
    shelf_group_id: null,
    ...overrides,
  };
}

function offer(code: string) {
  return {
    code,
    expires_in_secs: 120,
    lan_ip: "192.168.1.5",
    port: 47822,
    server_name: "TaskDock",
    instance_id: "i-1",
    fingerprint: "1A2B3C4D",
    qr_payload: `taskdock://pair?v=2&host=192.168.1.5&port=47822&code=${code}&fp=1A2B3C4D`,
  };
}

const READY = file();
const PENDING = file({
  id: "f2",
  name: "pending.zip",
  size: 1024,
  status: "pending",
  chunks: 1,
  received_chunks: 0,
  completed_at: null,
});
const TO_PHONE = file({
  id: "f3",
  name: "clip.mp4",
  direction: "to_phone",
  status: "ready",
  size: 4096,
});

const NO_CAST = { enabled: true, listening: true, port: 41999, fingerprint: "fp", error: null, session: null };
const LIVE_CAST = {
  ...NO_CAST,
  session: {
    session: "s1",
    device_id: "d1",
    device_name: "Pixel 8",
    width: 1080,
    height: 2400,
    fps: 24,
    frames: 120,
    bytes: 900000,
    started_at: "2026-12-15T02:00:00Z",
  },
};

const workbenchOk = async () => ({ ok: true, status: "succeeded", error: null, requestId: 1 });

/** 模拟手机推来的一帧（与 `MobileCastFrameEvent` 同形；data 是 data URL）。 */
function castFrame(ts: number, seq = 1) {
  return {
    session: "s1",
    seq,
    width: 1080,
    height: 2400,
    bytes: 2048,
    frames: seq,
    fps: 24,
    ts,
    data: "data:image/png;base64,AAAA",
  };
}

beforeEach(async () => {
  cleanup();
  h.settings = { mobile_sync_enabled: true, mobile_sync_port: 47822 };
  h.update.mockReset().mockImplementation(async (patch: Record<string, unknown>) => {
    h.settings = { ...h.settings, ...patch };
  });
  h.status.mockReset().mockResolvedValue(status());
  h.files.mockReset().mockResolvedValue([READY, PENDING, TO_PHONE]);
  h.cast.mockReset().mockResolvedValue(NO_CAST);
  h.revoke.mockReset().mockResolvedValue(true);
  h.remove.mockReset().mockResolvedValue(true);
  h.reveal.mockReset().mockResolvedValue(undefined);
  h.offer.mockReset().mockResolvedValue([READY]);
  h.openInbox.mockReset().mockResolvedValue(undefined);
  h.importShelf.mockReset().mockImplementation(async (id: string) =>
    file({ id, shelf_item_id: "shelf-1", shelf_imported_at: ONLINE }),
  );
  h.castStop.mockReset().mockResolvedValue(true);
  h.pick.mockReset().mockResolvedValue(["/tmp/a.txt"]);
  h.thumb.mockReset().mockResolvedValue(null);
  h.groups.mockReset().mockResolvedValue([
    { id: "g1", name: "项目截图" },
    { id: "g2", name: "待整理" },
  ]);
  h.startPairing.mockReset().mockResolvedValue(offer("482913"));
  h.cancelPairing.mockReset().mockResolvedValue(undefined);
  h.notifyChanged.mockReset();
  h.openWorkbench.mockReset().mockResolvedValue(await workbenchOk());
  h.listeners.clear();
});

afterEach(() => {
  cleanup();
});

describe("MobileLite：共享内核的数据与动作", () => {
  it("服务状态、设备在线、端口与指纹都来自后端真实快照", async () => {
    render(<MobileLite />);
    await screen.findByText("运行中 · 设备 2");
    expect(screen.getByText("192.168.1.5:47822")).toBeTruthy();
    expect(screen.getByText("1A2B-3C4D")).toBeTruthy();
    expect((screen.getByRole("spinbutton", { name: "监听端口" }) as HTMLInputElement).value).toBe(
      "47822",
    );
    expect(screen.getByText("Pixel 8")).toBeTruthy();
    expect(screen.getByText("Android · 在线")).toBeTruthy();
    expect(screen.getByText("Redmi Note")).toBeTruthy();
    expect(screen.getByText(/Android · 最近连接/)).toBeTruthy();
    // pending 的传输是「接收中」，不是「已接收」
    expect(screen.getByText(/接收中 0\/1/)).toBeTruthy();
    expect(screen.getByText(/电脑 → 手机/)).toBeTruthy();
  });

  it("64 位 TLS 指纹在 340 宽面板只显示前 8 位，完整值留在 data-tip", async () => {
    const full = "1A2B3C4D5E6F7A8B9C0D1E2F3A4B5C6D7E8F9A0B1C2D3E4F5A6B7C8D9E0F1A2B";
    h.status.mockResolvedValue(status({ fingerprint: full }));
    render(<MobileLite />);
    await screen.findByText("运行中 · 设备 2");
    const fp = screen.getByText("1A2B-3C4D…");
    expect(fp.getAttribute("data-tip")).toBe(full);
  });

  it("开关写的是既有设置键", async () => {
    render(<MobileLite />);
    await screen.findByText("运行中 · 设备 2");
    const toggle = screen.getByRole("switch");
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(h.update).toHaveBeenCalledWith({ mobile_sync_enabled: false });
  });

  it("监听端口改的是既有设置键，越界值不写库", async () => {
    render(<MobileLite />);
    await screen.findByText("运行中 · 设备 2");
    const input = screen.getByRole("spinbutton", { name: "监听端口" });
    await act(async () => {
      fireEvent.change(input, { target: { value: "47900" } });
    });
    expect(h.update).toHaveBeenCalledWith({ mobile_sync_port: 47900 });
    h.update.mockClear();
    // 1024 以下属于非法端口：交给输入框失焦回弹，不把越界值写给后端
    await act(async () => {
      fireEvent.change(input, { target: { value: "80" } });
    });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("发送文件走真实文件选择与 mobile_file_offer", async () => {
    render(<MobileLite />);
    await screen.findByText("运行中 · 设备 2");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /发送文件/ }));
    });
    expect(h.pick).toHaveBeenCalled();
    expect(h.offer).toHaveBeenCalledWith(["/tmp/a.txt"]);
  });

  it("传输行就地处理：定位 → 选分组加入暂存架 → 查看暂存项", async () => {
    render(<MobileLite />);
    await screen.findByText("screenshot.png");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /在文件夹中显示 screenshot\.png/ }));
    });
    expect(h.reveal).toHaveBeenCalledWith("f1");

    // 加入暂存架先弹出面板内分组选择条（不是直接入默认分组）
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /加入暂存架 screenshot\.png/ }));
    });
    expect(screen.getByText("加入暂存架「screenshot.png」")).toBeTruthy();
    expect(h.importShelf).not.toHaveBeenCalled();
    // 分组来自真实 shelf_groups
    expect(screen.getByRole("button", { name: "项目截图" })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "项目截图" }));
    });
    expect(h.importShelf).toHaveBeenCalledWith("f1", "g1");
    // 导入成功后同一行变成「查看暂存项」，不再重复提供导入
    await screen.findByRole("button", { name: /查看暂存项 screenshot\.png/ });
    expect(screen.queryByRole("button", { name: /加入暂存架 screenshot\.png/ })).toBeNull();
  });

  it("分组选择可取消，取消不调用导入", async () => {
    render(<MobileLite />);
    await screen.findByText("screenshot.png");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /加入暂存架 screenshot\.png/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "取消" }));
    });
    expect(h.importShelf).not.toHaveBeenCalled();
    expect(screen.queryByText("加入暂存架「screenshot.png」")).toBeNull();
  });

  it("撤销设备必须先确认，确认前不调用后端", async () => {
    render(<MobileLite />);
    await screen.findByText("Pixel 8");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "撤销 Pixel 8" }));
    });
    expect(screen.getByText("撤销设备「Pixel 8」？")).toBeTruthy();
    expect(h.revoke).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    });
    expect(h.revoke).toHaveBeenCalledWith("d1");
  });

  it("删除记录同样先确认；取消不动后端", async () => {
    render(<MobileLite />);
    await screen.findByText("pending.zip");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /删除 pending\.zip/ }));
    });
    expect(screen.getByText("删除「pending.zip」？")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "取消" }));
    });
    expect(h.remove).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /删除 pending\.zip/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "删除" }));
    });
    expect(h.remove).toHaveBeenCalledWith("f2");
  });

  it("读取失败显示失败态与重试，不伪装成「还没有配对的手机」", async () => {
    h.status.mockRejectedValueOnce(new Error("boom"));
    render(<MobileLite />);
    await screen.findByText("手机互传状态读取失败");
    expect(screen.queryByText("还没有配对的手机")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
    });
    expect(h.status).toHaveBeenCalledTimes(2);
  });

  it("底栏出口把用户带到完整页", async () => {
    render(<MobileLite />);
    await screen.findByText("运行中 · 设备 2");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开手机互传" }));
    });
    expect(h.openWorkbench).toHaveBeenCalledWith({ tab: "mobile" });
  });
});

describe("MobileLite：接入后续能力", () => {
  it("配对在面板内二级视图完成：二维码 + 6 位码 + 倒计时，可重新生成与取消", async () => {
    h.startPairing
      .mockResolvedValueOnce(offer("482913"))
      .mockResolvedValueOnce(offer("703551"));
    render(<MobileLite />);
    await screen.findByText("运行中 · 设备 2");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "配对手机" }));
    });

    expect(await screen.findByText("482913")).toBeTruthy();
    expect(screen.getByRole("img", { name: "配对新设备" })).toBeTruthy();
    expect(screen.getByText(/剩余 \d+ 秒/)).toBeTruthy();
    expect(h.startPairing).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    });
    expect(await screen.findByText("703551")).toBeTruthy();

    // 取消 → 回到列表并取消服务端会话（不留下 120s 空窗口）
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "取消" }));
    });
    expect(h.cancelPairing).toHaveBeenCalled();
    expect(await screen.findByText("运行中 · 设备 2")).toBeTruthy();
  });

  it("服务未开启时配对视图给出一键「开启并生成配对码」", async () => {
    h.settings = { mobile_sync_enabled: false, mobile_sync_port: 47822 };
    render(<MobileLite />);
    await screen.findByText("已关闭");
    // 「允许手机连接」关闭时配对按钮仍可进入配对视图，由视图给出开启入口
    const pairButtons = screen.getAllByRole("button", { name: "配对手机" });
    await act(async () => {
      fireEvent.click(pairButtons[0]);
    });
    expect(screen.getByText(/允许手机连接」当前已关闭/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "开启并生成配对码" }));
    });
    expect(h.update).toHaveBeenCalledWith({ mobile_sync_enabled: true });
  });

  it("图片传输显示真实缩略图，接收中给出分片进度条", async () => {
    h.thumb.mockResolvedValue("data:image/png;base64,AAAA");
    const { container } = render(<MobileLite />);
    await screen.findByText("screenshot.png");
    await waitFor(() => expect(container.querySelector(".cap-mobile-thumb")).toBeTruthy());
    expect(h.thumb).toHaveBeenCalledWith("f1", 128);
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("0");
  });

  it("投屏会话行：查看投屏画面深链到工作台 cast 窗格，可就地停止", async () => {
    h.cast.mockResolvedValue(LIVE_CAST);
    render(<MobileLite />);
    await screen.findByText(/投屏中 · Pixel 8/);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "查看投屏画面" }));
    });
    expect(h.openWorkbench).toHaveBeenCalledWith({ tab: "mobile", sub: "cast" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "停止" }));
    });
    expect(h.castStop).toHaveBeenCalledTimes(1);
  });

  it("屏幕控制入口深链到工作台 screen 窗格", async () => {
    render(<MobileLite />);
    await screen.findByText("运行中 · 设备 2");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开屏幕控制" }));
    });
    expect(h.openWorkbench).toHaveBeenCalledWith({ tab: "mobile", sub: "screen" });
  });

  it("投屏缩略图：未收到首帧显示等待占位，收到帧后显示最新画面与实时帧率", async () => {
    h.cast.mockResolvedValue(LIVE_CAST);
    const { container } = render(<MobileLite />);
    await screen.findByText(/投屏中 · Pixel 8/);
    expect(screen.getByText("1080×2400 · 等待画面…")).toBeTruthy();
    expect(container.querySelector(".cap-mobile-castimg")).toBeNull();
    const thumb = screen.getByRole("button", { name: "展开投屏画面 · Pixel 8" });
    expect(thumb.className).toContain("is-waiting");

    await waitFor(() => expect(h.listeners.get("mobile-cast-frame")?.size).toBe(1));
    await act(async () => {
      emit("mobile-cast-frame", castFrame(Date.now()));
    });
    // 内核节流 ~2fps：一个节拍（500ms）后落进 state
    await waitFor(() => expect(container.querySelector(".cap-mobile-castimg")).toBeTruthy(), {
      timeout: 2_000,
    });
    expect(screen.getByText("1080×2400 · 24 fps")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "展开投屏画面 · Pixel 8" }).className,
    ).toContain("is-live");
  });

  it("点缩略图进沉浸预览：整面板显示画面，可停止、打开完整画面或返回列表", async () => {
    h.cast.mockResolvedValue(LIVE_CAST);
    const { container } = render(<MobileLite />);
    await screen.findByText(/投屏中 · Pixel 8/);
    await waitFor(() => expect(h.listeners.get("mobile-cast-frame")?.size).toBe(1));
    await act(async () => {
      emit("mobile-cast-frame", castFrame(Date.now()));
    });
    await waitFor(() => expect(container.querySelector(".cap-mobile-castimg")).toBeTruthy(), {
      timeout: 2_000,
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "展开投屏画面 · Pixel 8" }));
    });
    // 整面板沉浸：列表收起，画面占据面板主体
    expect(screen.queryByText("运行中 · 设备 2")).toBeNull();
    const stage = screen.getByRole("img", { name: "手机投屏 · Pixel 8" });
    expect(stage.getAttribute("src")).toContain("data:image/png");
    expect(screen.getByText("Pixel 8 · 1080×2400 · 24 fps")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "停止" }));
    });
    expect(h.castStop).toHaveBeenCalledTimes(1);

    // 返回列表：会话仍在，回到列表视图
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "返回手机互传" }));
    });
    expect(await screen.findByText(/投屏中 · Pixel 8/)).toBeTruthy();

    // 再进沉浸 → 「打开完整画面」深链到工作台 mobile+cast 窗格，并回到列表
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "展开投屏画面 · Pixel 8" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开完整画面" }));
    });
    expect(h.openWorkbench).toHaveBeenCalledWith({ tab: "mobile", sub: "cast" });
    expect(await screen.findByText("运行中 · 设备 2")).toBeTruthy();
  });

  it("投屏画面超过 5 秒没更新：缩略图与沉浸预览都标「画面已冻结」，不继续报帧率", async () => {
    h.cast.mockResolvedValue(LIVE_CAST);
    const { container } = render(<MobileLite />);
    await screen.findByText(/投屏中 · Pixel 8/);
    await waitFor(() => expect(h.listeners.get("mobile-cast-frame")?.size).toBe(1));
    await act(async () => {
      emit("mobile-cast-frame", castFrame(Date.now() - 8_000));
    });
    await waitFor(() => expect(screen.getByText("1080×2400 · 画面已冻结")).toBeTruthy(), {
      timeout: 2_000,
    });
    const thumb = screen.getByRole("button", { name: "展开投屏画面 · Pixel 8" });
    expect(thumb.className).toContain("is-frozen");
    expect(screen.queryByText("1080×2400 · 24 fps")).toBeNull();

    await act(async () => {
      fireEvent.click(thumb);
    });
    expect(screen.getByText("画面已冻结")).toBeTruthy();
    expect(screen.getByText(/画面已 \d+ 秒没有更新/)).toBeTruthy();
    expect(container.querySelector(".cap-mobile-caststat.is-frozen")).toBeTruthy();
  });

  it("沉浸预览里会话结束：如实显示「投屏已结束」并禁用停止", async () => {
    h.cast.mockResolvedValue(LIVE_CAST);
    render(<MobileLite />);
    await screen.findByText(/投屏中 · Pixel 8/);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "展开投屏画面 · Pixel 8" }));
    });
    await act(async () => {
      emit("mobile-cast-state", { phase: "ended", session: LIVE_CAST.session, error: null });
    });
    expect(screen.getAllByText("投屏已结束").length).toBeGreaterThan(0);
    expect((screen.getByRole("button", { name: "停止" }) as HTMLButtonElement).disabled).toBe(true);
    // 帧已清空：不再显示旧画面冒充仍在投
    expect(screen.queryByRole("img", { name: /手机投屏/ })).toBeNull();
  });

  it("记录超过 12 条时给出完整页入口，不静默截断", async () => {
    h.files.mockResolvedValue(
      Array.from({ length: 13 }, (_, index) =>
        file({
          id: `f-${index}`,
          name: `file-${index}.png`,
          completed_at: null,
          updated_at: `2026-12-14T08:${String(index).padStart(2, "0")}:00Z`,
        }),
      ),
    );
    render(<MobileLite />);
    await screen.findByText("还有 1 条记录在完整页");
    expect(screen.getByText("file-12.png")).toBeTruthy();
    expect(screen.queryByText("file-0.png")).toBeNull();
  });

  it("有设备但没有传输记录时给「传输记录」空占位，而不是留一大块空白", async () => {
    h.files.mockResolvedValue([]);
    render(<MobileLite />);
    await screen.findByText("Android · 在线");
    expect(screen.getByText("传输记录 · 0")).toBeTruthy();
    expect(screen.getByText("还没有传输记录")).toBeTruthy();
    expect(screen.getByText(/在手机上发送文件，或点上方「发送文件」/)).toBeTruthy();
  });

  it("确实没有设备与记录时给空态与配对入口", async () => {
    h.status.mockResolvedValue(status({ devices: [] }));
    h.files.mockResolvedValue([]);
    render(<MobileLite />);
    await screen.findByText("还没有配对的手机");
    const pairs = screen.getAllByRole("button", { name: "配对手机" });
    await act(async () => {
      fireEvent.click(pairs[pairs.length - 1]);
    });
    expect(await screen.findByText("482913")).toBeTruthy();
  });
});

describe("MobileLite：状态诚实性", () => {
  it("服务报错时显示启动失败与原因，而不是「运行中」", async () => {
    h.status.mockResolvedValue(status({ running: false, error: "端口被占用" }));
    render(<MobileLite />);
    await screen.findByText("端口被占用");
    expect(screen.getAllByText("启动失败").length).toBeGreaterThan(0);
    expect(screen.queryByText(/运行中/)).toBeNull();
  });

  it("已开启但服务没监听且无报错时如实显示「已停止」", async () => {
    h.status.mockResolvedValue(status({ running: false, error: null, lan_ip: null }));
    render(<MobileLite />);
    await screen.findByText("已停止");
    expect(screen.getByText("已停止 · 设备 2")).toBeTruthy();
  });
});