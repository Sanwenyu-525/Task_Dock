//! bridge 域拆分契约（2026-12-13 · 全局复用清单 P0-5）。
//!
//! `src/lib/bridge.ts` 曾是 3837 行单文件：既过不了体积门禁，也没法按域审阅
//! IPC 出口。现在实现按域下沉到 `src/lib/bridge/*`，`bridge.ts` 只剩 `export *` 聚合。
//!
//! 这里钉住三件事，它们恰好是 `export *` 聚合最容易静默出错的地方：
//!   1. barrel 不许长回业务代码（只允许聚合语句），且目录下每个域文件都被聚合；
//!   2. 域之间导出名不允许重名 —— `export *` 遇到同名成员不会报错，只会静默丢弃，
//!      调用方拿到的就是 undefined；
//!   3. 域文件不直连 `@tauri-apps/api/core`，invoke 一律经 `../errors` 的
//!      invokeCommand（LAYER-002「IPC 出口唯一」的落地形态）。

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = fileURLToPath(new URL("../", import.meta.url));
const barrelPath = `${srcRoot}lib/bridge.ts`;
const domainDir = `${srcRoot}lib/bridge`;

const barrel = readFileSync(barrelPath, "utf8");
const domainFiles = readdirSync(domainDir)
  // 单元测试不是生产域模块，不应被 barrel 聚合；全部生产 .ts 仍参与三项守卫。
  .filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))
  .map((n) => n.slice(0, -3));

describe("bridge 域拆分", () => {
  it("barrel 只做聚合：不超 60 行，且聚合目录下每个域文件", () => {
    expect(barrel.split("\n").length).toBeLessThanOrEqual(60);
    expect(domainFiles.length).toBeGreaterThanOrEqual(10);
    for (const d of domainFiles) {
      expect(barrel).toContain(`export * from "./bridge/${d}";`);
    }
  });

  it("域之间导出名不重复（export * 遇同名会静默吞掉）", () => {
    const owner = new Map<string, string>();
    const dupes: string[] = [];
    for (const file of domainFiles) {
      const text = readFileSync(`${domainDir}/${file}.ts`, "utf8");
      for (const m of text.matchAll(
        /^export (?:async function|function|const|let|type|interface|enum|class) ([A-Za-z0-9_]+)/gm,
      )) {
        const name = m[1];
        if (owner.has(name)) dupes.push(`${name}：${owner.get(name)} / ${file}`);
        owner.set(name, file);
      }
    }
    expect(dupes).toEqual([]);
    expect(owner.size).toBeGreaterThanOrEqual(600);
  });

  it("域文件不直连 @tauri-apps/api/core，invoke 只经 ../errors", () => {
    const bad: string[] = [];
    for (const file of domainFiles) {
      const text = readFileSync(`${domainDir}/${file}.ts`, "utf8");
      if (/from\s+["']@tauri-apps\/api\/core["']/.test(text)) bad.push(`${file}：直连 core`);
      if (
        /invoke(?:<[^>\n]*?>)?\(/.test(text) &&
        !/import \{ invokeCommand as invoke \} from "\.\.\/errors";/.test(text)
      ) {
        bad.push(`${file}：invoke 未走 ../errors`);
      }
    }
    expect(bad).toEqual([]);
  });
});
