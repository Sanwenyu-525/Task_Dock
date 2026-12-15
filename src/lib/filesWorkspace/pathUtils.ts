//! 路径工具（Windows 优先；不访问文件系统，纯字符串操作）。

/** 目录分隔符规范化：反斜杠统一、去尾部分隔符（盘符根除外）。 */
export function normalizePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let p = trimmed.replace(/\//g, "\\");
  const isRoot = /^[a-zA-Z]:\\?$/.test(p) || p === "\\\\";
  if (!isRoot) p = p.replace(/\\+$/, "");
  return p;
}

/** 取末段目录/文件名；根目录返回盘符形式。 */
export function basename(raw: string): string {
  const p = normalizePath(raw);
  if (!p) return "";
  if (/^[a-zA-Z]:\\?$/.test(p)) return `${p[0].toUpperCase()}:盘`;
  const parts = p.split("\\").filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

/** 父目录；根目录返回 null（不能向上）。 */
export function parentOf(raw: string): string | null {
  const p = normalizePath(raw);
  if (!p) return null;
  if (/^[a-zA-Z]:\\?$/.test(p)) return null;
  // A network share is the filesystem root; the bare server is not a directory.
  const unc = p.replace(/^\\\\\?\\UNC\\/i, "\\\\");
  if (/^\\\\[^\\]+\\[^\\]+$/.test(unc)) return null;
  const idx = p.lastIndexOf("\\");
  if (idx <= 0) return null;
  const parent = p.slice(0, idx);
  // "C:" → "C:\"
  if (/^[a-zA-Z]:$/.test(parent)) return `${parent}\\`;
  return parent || null;
}

/** 拼接子路径（不访问文件系统；name 必须是单分量）。 */
export function joinPath(parent: string, name: string): string {
  const p = normalizePath(parent);
  if (!p) return name;
  if (/\\$/.test(p)) return `${p}${name}`;
  return `${p}\\${name}`;
}

/**
 * 路径比较键：Windows 大小写不敏感，选区/可见集等 O(1) 命中一律走这个键，
 * 避免同一路径不同大小写造成「已选但不亮」或被误裁。
 */
export function pathKey(raw: string): string {
  return normalizePath(raw).toLowerCase();
}

/** Windows 路径相等（大小写不敏感、分隔符规范化）。 */
export function samePath(a: string, b: string): boolean {
  return normalizePath(a).toLowerCase() === normalizePath(b).toLowerCase();
}

/** inner 是否位于 outer 之内（严格子路径）。 */
export function isSubPath(outer: string, inner: string): boolean {
  return !samePath(outer, inner) && isSameOrChildPath(outer, inner);
}

/**
 * inner 是否等于 outer 或位于其内（按**路径分量**比较，不是字符串前缀）。
 * `D:\Projects\A` 不包含 `D:\Projects\AB`；盘符根 `D:\` 与 UNC 根同样适用。
 */
export function isSameOrChildPath(outer: string, inner: string): boolean {
  const o = normalizePath(outer).toLowerCase();
  const i = normalizePath(inner).toLowerCase();
  if (!o || !i) return false;
  if (o === i) return true;
  const base = o.endsWith("\\") ? o : `${o}\\`;
  return i.startsWith(base);
}

/**
 * 面包屑分段：[{ name, path }]；根目录至少一段。
 *
 * `path` 是**可直接展示**的目录路径：只有根段（`D:\`）保留尾部分隔符，
 * 其后每一段都不带尾部 `\`。历史实现给每段都补了尾部分隔符，导致段的
 * `data-tip`（全局提示条统一展示 `path`）出现 `D:\a\b\` 这种多余斜杠，
 * 而同一行面包屑的可读文本是 `b`——悬停看到的路径与当前目录不一致。
 */
export function breadcrumbSegments(raw: string): Array<{ name: string; path: string }> {
  const p = normalizePath(raw);
  if (!p) return [];
  const out: Array<{ name: string; path: string }> = [];
  if (p.startsWith("\\\\")) {
    // UNC：\\server\share\...（share 之下才是目录，同样不带尾部分隔符）
    const parts = p.split("\\").filter(Boolean);
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}\\${part}` : `\\\\${part}`;
      out.push({ name: part, path: acc });
    }
    return out;
  }
  const driveMatch = /^([a-zA-Z]):(.*)$/.exec(p);
  if (!driveMatch) return [{ name: p, path: p }];
  out.push({ name: `${driveMatch[1].toUpperCase()}:盘`, path: `${driveMatch[1]}:\\` });
  const rest = driveMatch[2];
  if (rest) {
    let acc = `${driveMatch[1]}:\\`;
    for (const part of rest.split("\\").filter(Boolean)) {
      out.push({ name: part, path: `${acc}${part}` });
      acc = `${acc}${part}\\`;
    }
  }
  return out;
}

// ── 面包屑自适应视图（2026-11-29 验收补充：宽窗格显示完整路径）──────────

export type CrumbView =
  | { mode: "full" }
  | { mode: "collapsed"; segments: Array<{ name: string; path: string }> };

/**
 * 粗略估算面包屑渲染宽度（px）：CJK 字符≈字号，ASCII≈0.62×字号；
 * 分隔符（ChevronRight 11px + 间隙）、段内边距与容器内边距按常量计入。
 * 只用于「放不放得下」的二元判断，不追求像素级精度。
 */
export function estimateCrumbsWidth(names: readonly string[], fontSize = 12): number {
  let text = 0;
  for (const name of names) {
    for (const ch of name) {
      text += ch.charCodeAt(0) > 0x2e7f ? fontSize : fontSize * 0.62;
    }
  }
  const separator = 15; // ChevronRight 11 + wrap gap 2 + inner gap 2
  const segPadding = names.length * 8; // .fw-crumb 左右 padding
  const innerPadding = 16; // .fw-crumbs-inner 左右 8+8
  return innerPadding + segPadding + Math.max(0, names.length - 1) * separator + text;
}

/**
 * 按容器可用宽度选择面包屑视图：容器装得下全部段落 → 完整路径；
 * 装不下才折叠中段（保留首段 + 末两段，窄窗格行为不变）。
 * availableWidth <= 0（未测量/jsdom）时沿用旧的按段数规则（≤3 段全显）。
 */
export function pickCrumbView(
  crumbs: ReadonlyArray<{ name: string; path: string }>,
  availableWidth: number,
): CrumbView {
  if (crumbs.length <= 3) return { mode: "full" };
  if (availableWidth <= 0) {
    return { mode: "collapsed", segments: [crumbs[0], ...crumbs.slice(-2)] };
  }
  if (estimateCrumbsWidth(crumbs.map((c) => c.name)) <= availableWidth) {
    return { mode: "full" };
  }
  return { mode: "collapsed", segments: [crumbs[0], ...crumbs.slice(-2)] };
}
