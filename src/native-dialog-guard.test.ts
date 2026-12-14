//! 原生对话框守卫（2026-12-13 · 全局复用清单 P0-7）。
//!
//! 原生 `confirm` / `alert` / `prompt` 在 Tauri 的 WebView 里会**同步阻塞渲染线程**：
//! 弹窗期间 React 不再提交帧，主题、焦点管理与键盘快捷键全部失效；关闭后
//! 事件顺序还与异步业务流错位（删除确认返回 true 时组件可能已被卸载）。
//! 本项目统一走 `components/ui` 的 `ConfirmDialog` / `Toast`，它们是异步、可主题化、
//! 可键盘操作的。
//!
//! 只查带 `window.` / `globalThis.` 前缀的调用：裸 `confirm(` 会与本项目里大量
//! 自定义的 `confirm()` 回调撞词（那 13 处是按钮回调命名，不是原生调用，误报过一次）。
//!
//! 不在此守卫范围：`apps/mobile` 的 RN `Alert.alert` —— 移动端没有浏览器对话框，
//! Alert 是该平台唯一的系统确认，且不阻塞 WebView。
//!
//! 例外一律登记在 `ALLOWED` 并写清理由；新增原生对话框要先过这里。

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = fileURLToPath(new URL("./", import.meta.url));

/** 例外登记（相对 `src/` 的路径）：当前为空。 */
const ALLOWED: readonly string[] = [];

const FORBIDDEN = [
  { id: "window.confirm(", hint: "改用 ui/ConfirmDialog" },
  { id: "globalThis.confirm(", hint: "改用 ui/ConfirmDialog" },
  { id: "window.prompt(", hint: "改用 ui/Dialog + 受控输入" },
  { id: "window.alert(", hint: "改用 onNotice / Toast" },
] as const;

/** 收集 `src/` 下的实现代码：跳过测试与 `__tests__`（测试自己要 mock 原生对话框）。 */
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

describe("原生对话框守卫", () => {
  it("src 内不出现阻塞式原生对话框", () => {
    const violations: string[] = [];
    for (const file of collect(srcRoot)) {
      const rel = file.slice(srcRoot.length).replace(/\\/g, "/");
      if (ALLOWED.includes(rel)) continue;
      const text = readFileSync(file, "utf8");
      for (const rule of FORBIDDEN) {
        const at = text.indexOf(rule.id);
        if (at < 0) continue;
        const line = text.slice(0, at).split("\n").length;
        violations.push(`${rel}:${line} → ${rule.id} 应${rule.hint}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
