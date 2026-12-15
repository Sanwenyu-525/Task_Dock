//! 原生 select 守卫（2026-12-14 · 回应「收集与暂存 / 笔记」用回原生下拉的回归）。
//!
//! 原生 select 在两套预设与深色主题下无法着色，展开时由系统绘制弹层：
//! 主题 Token 失效，↑↓ / Home / End / typeahead 等键盘契约也不受本项目控制，
//! 与 `Select` / `Combobox` 的焦点管理完全脱节
//! （规范见 docs/ui-themes/21-style-component-governance.md §7）。
//!
//! 存量按文件登记在 `LEGACY`，**只减不增**：新代码一律走 `components/ui` 的
//! `Select`；把某个文件清理干净后，必须从 `LEGACY` 里删掉它，否则第二个用例会失败。

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = fileURLToPath(new URL("./", import.meta.url));

/** 存量登记（相对 `src/` 的路径）：只减不增。清理后同步删除本行。
 *
 *  2026-12-14：最后 8 个文件的 9 处存量已全部迁移到 `ui/Select`，清单清零。 */
const LEGACY: readonly string[] = [];

/** 收集 `src/` 下的实现代码：跳过测试文件（测试可自带原生控件做夹具）。 */
function collect(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collect(full, out);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) continue;
    out.push(full);
  }
  return out;
}

function relOf(file: string): string {
  // Windows 下 `fileURLToPath` 带盘符与反斜杠，统一成 POSIX 风格相对路径。
  return file.slice(srcRoot.length).replace(/\\/g, "/");
}

const files = collect(srcRoot).map((file) => ({
  rel: relOf(file),
  text: readFileSync(file, "utf8"),
}));

describe("原生 select 守卫", () => {
  it("未登记的文件里不出现原生 select 标签", () => {
    const violations: string[] = [];
    for (const { rel, text } of files) {
      const at = text.indexOf("<select");
      if (at < 0) continue;
      if (LEGACY.includes(rel)) continue;
      const line = text.slice(0, at).split("\n").length;
      violations.push(`${rel}:${line} → 改用 ui/Select 或 ui/Combobox`);
    }
    expect(violations).toEqual([]);
  });

  it("存量清单只减不增：已清理的文件要同步出清库存", () => {
    const stale = LEGACY.filter((rel) => {
      const hit = files.find((file) => file.rel === rel);
      return !hit || !hit.text.includes("<select");
    });
    expect(stale).toEqual([]);
  });
});