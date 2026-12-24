//! 工作台顶栏外观一致性契约（2026-12-20 用户反馈调整，docs/ui-themes/26 §14）。
//!
//! 沉浸态与普通态必须共享同一套顶栏基础外观，只有功能入口不同：
//! 1) header.wb-topbar 保持固定类名，不再按有效沉浸态追加外观修饰类；
//! 2) workbench.css 不再保留 `.wb-topbar--minimal` 的分叉覆写；
//! 3) 「退出沉浸 / 全局功能」入口仍由 effectiveImmersive 控制。

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import workbenchCss from "./workbench.css?raw";

const here = dirname(fileURLToPath(import.meta.url));
const shellSource = readFileSync(join(here, "WorkbenchShell.tsx"), "utf8");

describe("工作台顶栏两态外观一致契约", () => {
  it("header.wb-topbar 使用固定类名，不按沉浸态追加 wb-topbar--minimal", () => {
    expect(shellSource).toContain('className="wb-topbar ui-drag-surface ui-drag-session"');
    expect(shellSource).not.toContain("wb-topbar--minimal");
    const headerAt = shellSource.indexOf("<header");
    expect(headerAt).toBeGreaterThanOrEqual(0);
    const headerEnd = shellSource.indexOf(">", headerAt);
    expect(shellSource.slice(headerAt, headerEnd)).toContain("data-tauri-drag-region");
  });

  it("workbench.css 不再保留顶栏极简透明分叉覆写", () => {
    expect(workbenchCss).not.toContain("wb-topbar--minimal");
  });

  it("只保留模式入口差异：退出沉浸与全局功能仍由 effectiveImmersive 控制", () => {
    expect(shellSource).toContain('t("workbench.immersiveExit")');
    expect(shellSource).toContain('t("workbench.globalFeatures")');
    expect(shellSource).toContain("effectiveImmersive && (");
  });
});