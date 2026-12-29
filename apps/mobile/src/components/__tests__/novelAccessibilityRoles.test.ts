import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// React Native Android 的 accessibilityRole 只接受原生枚举（无 region/status/dialog）；
// 误用会在视图挂载时抛 IllegalArgumentException 并闪退。语义角色请使用 role。
const INVALID = /accessibilityRole\s*=\s*["'](region|status|dialog)["']/g;

function walk(dir: string, files: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      walk(full, files);
    } else if (/\.(ts|tsx)$/.test(name)) {
      files.push(full);
    }
  }
  return files;
}

describe("novel accessibility roles on Android", () => {
  it("does not use web-only accessibilityRole values on native views", () => {
    const root = path.resolve(process.cwd(), "src");
    const offenders: string[] = [];
    for (const file of walk(root)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(INVALID)) {
        offenders.push(`${path.relative(root, file)}: ${match[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});