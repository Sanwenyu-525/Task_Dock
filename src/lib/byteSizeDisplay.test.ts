//! 体积格式化跨模块口径契约：`lib/format.formatBytes` 是唯一换算实现，
//! 各调用点只保留自己的「边界文案」（0 / 负数 / 无效值显示什么）与单位顶格。
//!
//! 契约来源：本文件逐条比对**改造前**各实现（HEAD 版本）的公式，值只增不减；
//! 若这里的期望值变了，说明用户看到的体积文案变了，必须是有意决策而不是重构副作用。

import { describe, expect, it } from "vitest";

import { formatBytes } from "./format";
import { formatBytes as captureFormatBytes } from "../capture/captureImages";
import { formatBytes as clipboardFormatBytes } from "./clipboardUi";
import { formatBytes as progressFormatBytes } from "./filesWorkspace/operationProgress";
import { formatSize as fileMetaFormatSize } from "./filesWorkspace/fileMeta";

describe("体积换算核心 formatBytes", () => {
  it("十进制单位：不足 1 KB 按 B、≥100 取整、其余 1 位小数", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-1)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(1)).toBe("1 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(150_000)).toBe("146 KB");
    expect(formatBytes(1024 ** 3)).toBe("1.0 GB");
    expect(formatBytes(5 * 1024 ** 4)).toBe("5.0 TB");
  });

  it("二进制单位（KiB/MiB/GiB）", () => {
    expect(formatBytes(1536, { binary: true })).toBe("1.5 KiB");
    expect(formatBytes(1024 ** 3, { binary: true })).toBe("1.0 GiB");
  });

  it("minUnitIndex 不足 1 个单位时显示 1，绝不出现 0 KB", () => {
    expect(formatBytes(900, { digits: [0], minUnitIndex: 1 })).toBe("1 KB");
    expect(formatBytes(1, { digits: [0], minUnitIndex: 1 })).toBe("1 KB");
  });

  it("maxUnitIndex 保留调用点原有的顶格单位", () => {
    // 顶格 MB：超过 1 GiB 继续按 MB 计数
    expect(formatBytes(1024 ** 3, { digits: [0, 0, 1], maxUnitIndex: 2 })).toBe("1024.0 MB");
    // 顶格 GB：超过 1 TiB 继续按 GB 计数
    expect(formatBytes(1024 ** 4, { digits: [0, 1, 1, 1, 1], maxUnitIndex: 3 })).toBe("1024.0 GB");
  });
});

describe("拍屏图片体积（capture）", () => {
  it("边界显示 0 KB；不足 1 KB 抬到 1 KB；顶格 MB", () => {
    expect(captureFormatBytes(0)).toBe("0 KB");
    expect(captureFormatBytes(-1)).toBe("0 KB");
    expect(captureFormatBytes(Number.NaN)).toBe("0 KB");
    expect(captureFormatBytes(900)).toBe("1 KB");
    expect(captureFormatBytes(1536)).toBe("2 KB");
    expect(captureFormatBytes(100_000)).toBe("98 KB");
    expect(captureFormatBytes(1024 ** 2)).toBe("1.0 MB");
    expect(captureFormatBytes(1_500_000)).toBe("1.4 MB");
  });
});

describe("剪贴板条目体积（KB/MB 一位、GB 两位）", () => {
  it("B 整数；KB/MB 1 位；GB 2 位；顶格 GB", () => {
    expect(clipboardFormatBytes(0)).toBe("0 B");
    expect(clipboardFormatBytes(-1)).toBe("0 B");
    expect(clipboardFormatBytes(1023)).toBe("1023 B");
    expect(clipboardFormatBytes(1024)).toBe("1.0 KB");
    expect(clipboardFormatBytes(1_500_000)).toBe("1.4 MB");
    expect(clipboardFormatBytes(1024 ** 3)).toBe("1.00 GB");
    expect(clipboardFormatBytes(2 * 1024 ** 4)).toBe("2048.00 GB");
  });
});

describe("文件操作进度体积（≥100 取整）", () => {
  it("B 不补小数；其余 ≥100 取整、否则 1 位", () => {
    expect(progressFormatBytes(0)).toBe("0 B");
    expect(progressFormatBytes(512)).toBe("512 B");
    expect(progressFormatBytes(1536)).toBe("1.5 KB");
    expect(progressFormatBytes(150_000)).toBe("146 KB");
    expect(progressFormatBytes(1024 ** 3)).toBe("1.0 GB");
    expect(progressFormatBytes(5 * 1024 ** 4)).toBe("5.0 TB");
  });
});

describe("文件列表体积（未知值显示破折号）", () => {
  it("null / 负数 / 非有限值显示 —，其余同十进制口径", () => {
    expect(fileMetaFormatSize(null)).toBe("—");
    expect(fileMetaFormatSize(-1)).toBe("—");
    expect(fileMetaFormatSize(Number.NaN)).toBe("—");
    expect(fileMetaFormatSize(0)).toBe("0 B");
    expect(fileMetaFormatSize(999)).toBe("999 B");
    expect(fileMetaFormatSize(1536)).toBe("1.5 KB");
    expect(fileMetaFormatSize(150_000)).toBe("146 KB");
    expect(fileMetaFormatSize(1024 ** 3)).toBe("1.0 GB");
  });
});

describe("小说资料与知识库体积（KiB/MiB 顶格）", () => {
  it("小说资料来源：B 整数、KiB 1 位、MiB 2 位、顶格 MiB", () => {
    const novel = (bytes: number) =>
      formatBytes(bytes, { binary: true, digits: [0, 1, 2, 2], maxUnitIndex: 2 });
    expect(novel(1023)).toBe("1023 B");
    expect(novel(1536)).toBe("1.5 KiB");
    expect(novel(1024 ** 2)).toBe("1.00 MiB");
    expect(novel(1024 ** 3)).toBe("1024.00 MiB");
  });

  it("知识库文档：B 整数、KiB/MiB 各 1 位、顶格 MiB", () => {
    const knowledge = (bytes: number) =>
      formatBytes(bytes, { binary: true, digits: [0, 1, 1, 1], maxUnitIndex: 2 });
    expect(knowledge(0)).toBe("0 B");
    expect(knowledge(1536)).toBe("1.5 KiB");
    expect(knowledge(1024 ** 3)).toBe("1024.0 MiB");
  });
});

describe("游戏资产体积（B 整数、其余 1 位、顶格 GB）", () => {
  it("沿用原口径", () => {
    const game = (bytes: number) =>
      formatBytes(bytes, { digits: [0, 1, 1, 1, 1], maxUnitIndex: 3 });
    expect(game(1023)).toBe("1023 B");
    expect(game(1536)).toBe("1.5 KB");
    expect(game(1024 ** 4)).toBe("1024.0 GB");
  });
});
