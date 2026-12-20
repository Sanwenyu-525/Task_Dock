//! 下载进度展示纯函数单测：字节格式化、百分比、状态判断与失败原因映射。

import { describe, expect, it } from "vitest";
import {
  downloadPercent,
  formatBytes,
  interruptReasonKey,
  isActiveDownload,
} from "./downloadProgress";

describe("downloadProgress", () => {
  it("formatBytes：处理非法值并按 B/KB/MB/GB 进位", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(3 * 1024 ** 3)).toBe("3.0 GB");
  });

  it("downloadPercent：未知总量返回 null，其余取整并夹取 0–100", () => {
    expect(downloadPercent({ receivedBytes: 50, totalBytes: 0 })).toBeNull();
    expect(downloadPercent({})).toBeNull();
    expect(downloadPercent({ receivedBytes: 0, totalBytes: 1000 })).toBe(0);
    expect(downloadPercent({ receivedBytes: 250, totalBytes: 1000 })).toBe(25);
    expect(downloadPercent({ receivedBytes: 2000, totalBytes: 1000 })).toBe(100);
    expect(downloadPercent({ receivedBytes: -10, totalBytes: 1000 })).toBe(0);
    expect(downloadPercent({ receivedBytes: 1, totalBytes: 3 })).toBe(33);
  });

  it("isActiveDownload：只有 requested 属于进行中", () => {
    expect(isActiveDownload("requested")).toBe(true);
    expect(isActiveDownload("finished")).toBe(false);
    expect(isActiveDownload("failed")).toBe(false);
    expect(isActiveDownload("canceled")).toBe(false);
  });

  it("interruptReasonKey：常见失败类别映射到文案键；userCanceled 与未知原因返回 null", () => {
    expect(interruptReasonKey("network")).toBe("browser.downloadFailedNetwork");
    expect(interruptReasonKey("file")).toBe("browser.downloadFailedFile");
    expect(interruptReasonKey("server")).toBe("browser.downloadFailedServer");
    expect(interruptReasonKey("policy")).toBe("browser.downloadFailedPolicy");
    expect(interruptReasonKey("appRestarted")).toBe("browser.downloadFailedAppRestart");
    expect(interruptReasonKey("other")).toBe("browser.downloadFailedOther");
    expect(interruptReasonKey("userCanceled")).toBeNull();
    expect(interruptReasonKey("weird")).toBeNull();
    expect(interruptReasonKey(null)).toBeNull();
    expect(interruptReasonKey(undefined)).toBeNull();
  });
});