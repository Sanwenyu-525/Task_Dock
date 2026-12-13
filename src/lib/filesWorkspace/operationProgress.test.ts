import { describe, expect, it } from "vitest";
import {
  deriveByteProgress,
  formatBytes,
  formatEtaDuration,
} from "./operationProgress";

const job = (bytesDone: number, bytesTotal: number) => ({
  bytesDone,
  bytesTotal,
  startedMs: 1_000,
  status: "running" as const,
});

describe("deriveByteProgress", () => {
  it("无字节总量时返回 null，不伪造进度", () => {
    expect(
      deriveByteProgress(
        { bytesDone: 0, bytesTotal: 0, startedMs: 1_000, status: "running" },
        2_000,
      ),
    ).toBeNull();
  });

  it("按已完成字节计算百分比与平均速度", () => {
    const progress = deriveByteProgress(job(1_048_576, 4_194_304), 3_000);
    expect(progress).toEqual({
      doneBytes: 1_048_576,
      totalBytes: 4_194_304,
      percent: 25,
      speedBytesPerSecond: 524_288,
      estimatedRemainingMs: 6_000,
    });
  });

  it("启动不足 1s 不显示速度与剩余时间", () => {
    const progress = deriveByteProgress(job(1024, 4096), 1_500);
    expect(progress?.percent).toBe(25);
    expect(progress?.speedBytesPerSecond).toBeNull();
    expect(progress?.estimatedRemainingMs).toBeNull();
  });

  it("完成后百分比封顶 100 且剩余时间为 0", () => {
    const progress = deriveByteProgress(job(4096, 4096), 9_000);
    expect(progress?.percent).toBe(100);
    expect(progress?.estimatedRemainingMs).toBe(0);
  });

  it("仍有字节未完成时，即使四舍五入也不显示 100%", () => {
    const progress = deriveByteProgress(job(19_999, 20_000), 3_000);
    expect(progress?.percent).toBe(99.9);
  });

  it("超出总量的脏数据按总量截断", () => {
    const progress = deriveByteProgress(job(8192, 4096), 5_000);
    expect(progress?.doneBytes).toBe(4096);
    expect(progress?.percent).toBe(100);
  });
});

describe("格式化", () => {
  it("字节单位与小数位", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(10 * 1024 * 1024)).toBe("10.0 MB");
    expect(formatBytes(300 * 1024 * 1024)).toBe("300 MB");
  });

  it("剩余时间格式", () => {
    expect(formatEtaDuration(0)).toBe("0:00");
    expect(formatEtaDuration(65_000)).toBe("1:05");
    expect(formatEtaDuration(3_661_000)).toBe("1:01:01");
  });
});
