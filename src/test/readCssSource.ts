//! 测试读取 CSS 源码：按生产入口的 `@import` 顺序递归展开，避免聚合入口变空壳后断言读不到规则。
//! 只用于测试与静态校验；生产构建仍由 Vite 处理 `@import`。

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const IMPORT_RE = /^\s*@import\s+(?:url\()?["']([^"']+)["']\)?;\s*$/gm;

function expand(absPath: string, seen: Set<string>): string {
  const real = resolve(absPath);
  if (seen.has(real)) return "";
  seen.add(real);
  const source = readFileSync(real, "utf8");
  const parts: string[] = [];
  let lastIndex = 0;
  for (const match of source.matchAll(IMPORT_RE)) {
    const index = match.index ?? 0;
    const [, target] = match;
    parts.push(source.slice(lastIndex, index));
    if (!/^https?:/.test(target)) {
      parts.push(expand(resolve(dirname(real), target), seen));
    }
    lastIndex = index + match[0].length;
  }
  parts.push(source.slice(lastIndex));
  return parts.filter(Boolean).join("\n");
}

/** 读取仓库内 CSS 文件（含其 `@import` 的全部规则），路径相对仓库根。 */
export function readCssSource(relPath: string): string {
  return expand(resolve(process.cwd(), relPath), new Set<string>());
}
