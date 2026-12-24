//! 胶囊手机互传面板的纯计算单测（状态卡四档、指纹缩略、截断与排序）。

import { describe, expect, it } from "vitest";
import type { MobileDevice, MobileFile, MobileSyncStatus } from "../../lib/contracts/models";
import {
  castFrameTone,
  castMeta,
  deviceMeta,
  serviceView,
  shortFingerprint,
  sliceDevices,
  sliceTransfers,
  sortTransfers,
  transferMeta,
} from "./MobileLite.compute";

const t = ((key: string, params?: Record<string, unknown>) =>
  params ? `${key}|${JSON.stringify(params)}` : key) as never;

function status(overrides: Partial<MobileSyncStatus> = {}): MobileSyncStatus {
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
    devices: [],
    ...overrides,
  };
}

function file(overrides: Partial<MobileFile> = {}): MobileFile {
  return {
    id: "f1",
    direction: "to_desktop",
    name: "photo.png",
    size: 2048,
    sha256: "x",
    status: "ready",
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

describe("serviceView：状态卡四档", () => {
  it("总开关关闭时如实说「已关闭」并给开启提示", () => {
    const view = serviceView({ enabled: false, status: status(), readError: null, t });
    expect(view.tone).toBe("stopped");
    expect(view.label).toBe("capsule.mobile.disabled");
    expect(view.meta).toBe("capsule.mobile.enableHint");
    expect(view.address).toBeNull();
  });

  it("读取失败优先于后端状态，带真实原因", () => {
    const view = serviceView({ enabled: true, status: null, readError: "boom", t });
    expect(view.tone).toBe("error");
    expect(view.label).toBe("capsule.mobile.subError");
    expect(view.meta).toBe("boom");
  });

  it("未读取时是 pending，不冒充运行中", () => {
    const view = serviceView({ enabled: true, status: null, readError: null, t });
    expect(view.tone).toBe("pending");
    expect(view.label).toBe("capsule.mobile.loading");
  });

  it("启动失败带后端 error；运行中给可复制地址；已开启未监听是「已停止」", () => {
    const failed = serviceView({
      enabled: true,
      status: status({ running: false, error: "端口被占用" }),
      readError: null,
      t,
    });
    expect(failed.tone).toBe("error");
    expect(failed.meta).toBe("端口被占用");

    const running = serviceView({ enabled: true, status: status(), readError: null, t });
    expect(running.tone).toBe("running");
    expect(running.address).toBe("192.168.1.5:47822");
    expect(running.meta).toBe("192.168.1.5:47822");

    const stopped = serviceView({
      enabled: true,
      status: status({ running: false, lan_ip: null }),
      readError: null,
      t,
    });
    expect(stopped.tone).toBe("stopped");
    expect(stopped.label).toBe("capsule.mobile.stopped");
    expect(stopped.address).toBeNull();
  });

  it("运行中但没有 IPv4 时给出地址未知文案，不伪造地址", () => {
    const view = serviceView({
      enabled: true,
      status: status({ lan_ip: null }),
      readError: null,
      t,
    });
    expect(view.address).toBeNull();
    expect(view.meta).toBe("settings.mobileSync.addressUnknown");
  });
});

describe("shortFingerprint：胶囊宽度下的指纹", () => {
  it("64 位 SPKI 指纹只显示前 8 位并加省略号", () => {
    const full = "1A2B3C4D5E6F7A8B9C0D1E2F3A4B5C6D7E8F9A0B1C2D3E4F5A6B7C8D9E0F1A2B";
    expect(shortFingerprint(full)).toBe("1A2B-3C4D…");
  });

  it("8 位短指纹沿用共享分组（1A2B-3C4D）", () => {
    expect(shortFingerprint("1A2B3C4D")).toBe("1A2B-3C4D");
  });
});

describe("行文案", () => {
  it("传输行：方向 · 体积 · 状态；已入暂存架不再拼长文案", () => {
    const meta = transferMeta(
      file({ shelf_item_id: "shelf-1", shelf_imported_at: "2026-12-14T08:02:00Z" }),
      t,
    );
    expect(meta).toContain("settings.mobileSync.files.toDesktop");
    expect(meta).toContain("settings.mobileSync.files.statusReadyToDesktop");
    expect(meta).not.toContain("shelfBadgeImported");
  });

  it("设备行：在线用共享 2 分钟窗口，否则给最近连接/尚未连接", () => {
    const now = Date.now();
    const online: MobileDevice = {
      id: "d1",
      name: "Pixel 8",
      platform: "android",
      created_at: "2026-12-01T00:00:00Z",
      last_seen_at: new Date(now - 30_000).toISOString(),
      last_ip: null,
      revoked_at: null,
    };
    expect(deviceMeta(online, now, t)).toBe("Android · settings.mobileSync.online");
    const stale = { ...online, last_seen_at: new Date(now - 10 * 60_000).toISOString() };
    expect(deviceMeta(stale, now, t)).toContain("Android · settings.mobileSync.lastSeen");
    const never = { ...online, last_seen_at: null };
    expect(deviceMeta(never, now, t)).toBe("Android · settings.mobileSync.neverSeen");
  });
});

describe("投屏缩略图/沉浸预览：画面状态与行文案", () => {
  it("没有帧或没有会话时是 waiting，不冒充实时", () => {
    expect(castFrameTone({ live: true, hasFrame: false, staleSeconds: 0 })).toBe("waiting");
    expect(castFrameTone({ live: false, hasFrame: false, staleSeconds: 0 })).toBe("waiting");
    expect(castFrameTone({ live: false, hasFrame: true, staleSeconds: 0 })).toBe("waiting");
  });

  it("有画面且未超过 5s 阈值是 live，超过阈值是 frozen（与完整页同一阈值）", () => {
    expect(castFrameTone({ live: true, hasFrame: true, staleSeconds: 0 })).toBe("live");
    expect(castFrameTone({ live: true, hasFrame: true, staleSeconds: 4 })).toBe("live");
    expect(castFrameTone({ live: true, hasFrame: true, staleSeconds: 5 })).toBe("frozen");
    expect(castFrameTone({ live: true, hasFrame: true, staleSeconds: 12 })).toBe("frozen");
  });

  it("行文案：实时给分辨率·帧率，冻结/等待首帧给状态文案而不是继续报帧率", () => {
    const base = { width: 1080, height: 2400, fps: 24.4 };
    expect(castMeta({ ...base, tone: "live" }, t)).toBe("1080×2400 · 24 fps");
    expect(castMeta({ ...base, tone: "frozen" }, t)).toBe("1080×2400 · capsule.mobile.castFrozen");
    expect(castMeta({ ...base, tone: "waiting" }, t)).toBe("1080×2400 · capsule.mobile.castWaiting");
  });
});

describe("截断与排序", () => {
  it("设备超过 6 台给出隐藏数量", () => {
    const devices = Array.from({ length: 8 }, (_, index) => ({ id: `d${index}` })) as never;
    const sliced = sliceDevices(devices);
    expect(sliced.devices).toHaveLength(6);
    expect(sliced.hidden).toBe(2);
  });

  it("传输按最近更新倒序，超过 12 条给出真实总数与隐藏数量，缺失时间戳不冒充最新", () => {
    const files = [
      file({ id: "old", updated_at: "2026-12-14T01:00:00Z", completed_at: "2026-12-14T01:00:00Z" }),
      file({
        id: "new",
        updated_at: "2026-12-15T01:00:00Z",
        completed_at: "2026-12-15T01:00:00Z",
      }),
      file({
        id: "unknown",
        updated_at: undefined as never,
        created_at: undefined as never,
        completed_at: null,
      }),
    ];
    expect(sortTransfers(files).map((item) => item.id)).toEqual(["new", "old", "unknown"]);
    const many = Array.from({ length: 13 }, (_, index) =>
      file({
        id: `f${index}`,
        updated_at: `2026-12-14T${String(index).padStart(2, "0")}:00:00Z`,
        completed_at: null,
      }),
    );
    const sliced = sliceTransfers(many);
    expect(sliced.transfers).toHaveLength(12);
    expect(sliced.total).toBe(13);
    expect(sliced.hidden).toBe(1);
    expect(sliced.transfers[0].id).toBe("f12");
  });
});