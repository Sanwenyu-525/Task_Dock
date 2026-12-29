//! 手机互传共享内核（纯函数）单测：状态分档、配对条件、指纹/平台标签、
//! 文件状态文案、接收进度、设备/分组名。完整页与胶囊都靠这些口径保持一致。

import { describe, expect, it } from "vitest";
import type { MobileFile, MobileSyncStatus } from "../../lib/contracts/models";
import {
  canPairOf,
  deviceNameOf,
  fileStatusLabel,
  fileTypeLabel,
  fingerprintLabel,
  formatLastSeen,
  groupNameOf,
  isImageName,
  platformLabel,
  statusLabelOf,
  statusToneOf,
  transferProgress,
} from "./mobileSyncCore";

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

describe("mobileSyncCore 状态分档", () => {
  it("未读取 / 报错 / 运行中 / 已停止 四档与完整页一致", () => {
    expect(statusToneOf(null)).toEqual({
      labelKey: "settings.mobileSync.statusStarting",
      tone: "pending",
    });
    expect(statusToneOf(status({ running: false, error: "端口被占用" })).tone).toBe("error");
    expect(statusToneOf(status()).tone).toBe("running");
    expect(statusToneOf(status({ running: false })).tone).toBe("stopped");
  });

  it("报错态把真实原因拼进标签，不吞掉", () => {
    expect(statusLabelOf(status({ error: "端口被占用" }), t)).toContain("端口被占用");
    expect(statusLabelOf(status(), t)).toBe("settings.mobileSync.statusRunning");
  });

  it("能否配对 = 总开关开 + 服务在监听 + 有局域网 IPv4", () => {
    expect(canPairOf(true, status())).toBe(true);
    expect(canPairOf(false, status())).toBe(false);
    expect(canPairOf(true, status({ running: false }))).toBe(false);
    expect(canPairOf(true, status({ lan_ip: null }))).toBe(false);
  });
});

describe("mobileSyncCore 文案与格式", () => {
  it("平台与指纹标签", () => {
    expect(platformLabel("android")).toBe("Android");
    expect(platformLabel("ios")).toBe("iOS");
    expect(platformLabel("")).toBe("—");
    expect(fingerprintLabel("1A2B3C4D")).toBe("1A2B-3C4D");
    expect(fingerprintLabel("long-fingerprint")).toBe("long-fingerprint");
  });

  it("文件状态文案按方向与状态区分，pending 带分片进度", () => {
    expect(fileStatusLabel(file(), t)).toBe("settings.mobileSync.files.statusReadyToDesktop");
    expect(fileStatusLabel(file({ direction: "to_phone" }), t)).toBe(
      "settings.mobileSync.files.statusReadyToPhone",
    );
    expect(fileStatusLabel(file({ status: "failed" }), t)).toBe(
      "settings.mobileSync.files.statusFailed",
    );
    expect(
      fileStatusLabel(file({ status: "pending", received_chunks: 1, chunks: 4 }), t),
    ).toContain('"received":1,"total":4');
  });

  it("接收进度只在 pending 时有值并夹在 0–100", () => {
    expect(transferProgress(file())).toBeNull();
    expect(transferProgress(file({ status: "pending", received_chunks: 1, chunks: 4 }))).toBe(25);
    expect(transferProgress(file({ status: "pending", received_chunks: 9, chunks: 4 }))).toBe(100);
    expect(transferProgress(file({ status: "pending", chunks: 0 }))).toBeNull();
  });

  it("图片判定与扩展名", () => {
    expect(isImageName("shot.PNG")).toBe(true);
    expect(isImageName("clip.mp4")).toBe(false);
    expect(fileTypeLabel("clip.mp4")).toBe("MP4");
    expect(fileTypeLabel("noext")).toBe("");
  });

  it("设备最近连接：24 小时内用相对时间，更早回落绝对时间", () => {
    const now = new Date("2026-12-26T16:00:00").getTime();
    expect(formatLastSeen("2026-12-26T15:40:00", now)).toBe("20 分钟前");
    expect(formatLastSeen("2026-12-25T10:00:00", now)).toBe("2026-12-25 10:00");
    expect(formatLastSeen(null, now)).toBeNull();
    expect(formatLastSeen("not-a-date", now)).toBeNull();
  });

  it("来源设备名与暂存分组名回落不伪造", () => {
    const devices = [{ id: "d1", name: "Pixel 8" }] as never;
    expect(deviceNameOf(file({ device_id: "d1" }), devices, t)).toBe("Pixel 8");
    expect(deviceNameOf(file({ device_id: "missing" }), devices, t)).toBe(
      "mobileCaptureShelf.deviceUnknown",
    );
    expect(groupNameOf(file(), [], t)).toBe("mobileCaptureShelf.shelfDefaultGroup");
    expect(groupNameOf(file({ shelf_group_id: "g1" }), [{ id: "g1", name: "项目截图" }] as never, t)).toBe(
      "项目截图",
    );
  });
});