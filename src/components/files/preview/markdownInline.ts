//! 行内解析：强调/删除线/代码/链接/转义，以及链接协议的降级判定。
//!
//! 只产出文本与语义，不做 HTML：`javascript:`/`data:` 一律降级为纯文本。

import type { Budget, MdInline } from "./markdownTypes";

// ── 链接安全 ────────────────────────────────────────────────────────────

export type LinkDecision =
  | { ok: true; href: string }
  | { ok: false; reason: "empty" | "too-long" | "relative" | "protocol" };

const ALLOWED_PROTOCOLS = new Set(["http", "https", "mailto"]);

/**
 * 链接协议白名单：只放行 http/https/mailto。
 * 相对链接在本地文件预览里没有可靠基准，直接拒绝（渲染为纯文本）。
 */
export function sanitizeLinkHref(raw: string): LinkDecision {
  let value = raw.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
  if (!value) return { ok: false, reason: "empty" };
  if (value.length > 2048) return { ok: false, reason: "too-long" };
  // 控制字符与空白（除 mailto 的 subject 空格）一律视为不可信。
  if (/[\u0000-\u001f\u007f]/.test(value)) return { ok: false, reason: "protocol" };
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value);
  if (!match) return { ok: false, reason: "relative" };
  const protocol = match[1].toLowerCase();
  if (!ALLOWED_PROTOCOLS.has(protocol)) return { ok: false, reason: "protocol" };
  if ((protocol === "http" || protocol === "https") && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s]+$/.test(value)) {
    return { ok: false, reason: "protocol" };
  }
  return { ok: true, href: value };
}

// ── 行内解析 ────────────────────────────────────────────────────────────

export const ESCAPABLE = new Set(["\\", "`", "*", "_", "~", "[", "]", "(", ")", "#", "-", "+", ".", "!", "<", ">", "|", "{", "}"]);

export function textNode(value: string, start: number): MdInline {
  return { type: "text", value, start };
}

/** 行内解析：`base` 是该段文本在原文中的起始偏移（用于搜索定位）。 */
export function parseInline(source: string, base: number, budget?: Budget): MdInline[] {
  const nodes: MdInline[] = [];
  let buffer = "";
  let bufferStart = -1;
  let i = 0;

  const flush = () => {
    if (buffer) {
      nodes.push(textNode(buffer, bufferStart < 0 ? base : bufferStart));
      buffer = "";
      bufferStart = -1;
      if (budget) budget.nodes += 1;
    }
  };
  const push = (node: MdInline) => {
    flush();
    nodes.push(node);
    if (budget) budget.nodes += 1;
  };

  while (i < source.length) {
    const ch = source[i];

    if (ch === "\\" && ESCAPABLE.has(source[i + 1] ?? "")) {
      if (!buffer) bufferStart = base + i;
      buffer += source[i + 1];
      i += 2;
      continue;
    }

    if (ch === "\n" || (ch === "\r" && source[i + 1] === "\n")) {
      // 软换行保留为换行：本地文件阅读里「按行写」比 CommonMark 的空格更符合预期。
      push({ type: "break" });
      i += ch === "\r" ? 2 : 1;
      continue;
    }

    if (ch === "`") {
      let afterOpen = i + 1;
      while (source[afterOpen] === "`") afterOpen += 1;
      const width = afterOpen - i;
      let end = source.indexOf("`", afterOpen);
      while (end !== -1) {
        let afterClose = end + 1;
        while (source[afterClose] === "`") afterClose += 1;
        if (afterClose - end === width) break;
        end = source.indexOf("`", afterClose);
      }
      if (end !== -1) {
        let value = source.slice(afterOpen, end);
        if (value.startsWith(" ") && value.endsWith(" ") && value.trim()) value = value.slice(1, -1);
        push({ type: "code", value, start: base + i });
        i = end + width;
      } else {
        // 不把未闭合的整串反引号拆成多个起始标记。
        if (!buffer) bufferStart = base + i;
        buffer += source.slice(i, afterOpen);
        i = afterOpen;
      }
      continue;
    }

    if (ch === "*" || ch === "_" || ch === "~") {
      const double = source.startsWith(`${ch}${ch}`, i);
      const marker = double ? `${ch}${ch}` : ch;
      if (ch === "~" && !double) {
        // 单个 `~` 不是 Markdown 语法，按普通字符处理。
      } else {
        const end = findInlineClose(source, marker, i + marker.length);
        if (end > i) {
          const inner = source.slice(i + marker.length, end);
          if (inner.trim()) {
            const children = parseInline(inner, base + i + marker.length, budget);
            if (ch === "~") push({ type: "del", children, start: base + i });
            else if (double) push({ type: "strong", children, start: base + i });
            else push({ type: "em", children, start: base + i });
            i = end + marker.length;
            continue;
          }
        }
      }
    }

    if (ch === "!" && source[i + 1] === "[") {
      const parsed = parseLinkAt(source, i + 1, base, budget, true);
      if (parsed) {
        push(parsed.node);
        i = parsed.next;
        continue;
      }
    }

    if (ch === "[") {
      const parsed = parseLinkAt(source, i, base, budget, false);
      if (parsed) {
        push(parsed.node);
        i = parsed.next;
        continue;
      }
    }

    if (ch === "<") {
      const end = source.indexOf(">", i + 1);
      if (end > i) {
        const candidate = source.slice(i + 1, end);
        if (/^(https?:\/\/|mailto:)/i.test(candidate)) {
          const decision = sanitizeLinkHref(candidate);
          if (decision.ok) {
            push({
              type: "link",
              href: decision.href,
              children: [textNode(candidate, base + i + 1)],
              start: base + i,
            });
            i = end + 1;
            continue;
          }
        }
      }
    }

    if (!buffer) bufferStart = base + i;
    buffer += ch;
    i += 1;
  }

  flush();
  return nodes;
}

/** 找到与 `marker` 配对的结束位置（跳过转义字符）。找不到返回 -1。 */
export function findInlineClose(source: string, marker: string, from: number): number {
  let i = from;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source.startsWith(marker, i)) return i;
    // 行内强调不跨行：换行后不再寻找闭合标记，避免整段被吞。
    if (source[i] === "\n") return -1;
    i += 1;
  }
  return -1;
}

export function parseLinkAt(
  source: string,
  open: number,
  base: number,
  budget: Budget | undefined,
  image: boolean,
): { node: MdInline; next: number } | null {
  const closeBracket = findCloseBracket(source, open);
  if (closeBracket < 0) return null;
  if (source[closeBracket + 1] !== "(") return null;
  const closeParen = findCloseParen(source, closeBracket + 2);
  if (closeParen < 0) return null;

  const label = source.slice(open + 1, closeBracket);
  const target = source.slice(closeBracket + 2, closeParen).trim();
  const next = closeParen + 1;

  if (image) {
    return { node: { type: "image", alt: label, start: base + open - 1 }, next };
  }

  if (!label) return null;
  const children = parseInline(label, base + open + 1, budget);
  const href = splitLinkTarget(target);
  const decision = href ? sanitizeLinkHref(href) : ({ ok: false, reason: "empty" } as const);
  if (!decision.ok) {
    return {
      node: { type: "link-blocked", rawHref: href ?? "", children, start: base + open },
      next,
    };
  }
  return { node: { type: "link", href: decision.href, children, start: base + open }, next };
}

/** `[text](href "title")` → 只取 href（title 不参与）。 */
export function splitLinkTarget(target: string): string | null {
  if (!target) return null;
  if (target.startsWith("<")) {
    const end = target.indexOf(">");
    if (end > 0) return target.slice(1, end);
  }
  const space = target.search(/\s/);
  return space < 0 ? target : target.slice(0, space);
}

export function findCloseBracket(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "\n") return -1;
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function findCloseParen(source: string, from: number): number {
  let depth = 1;
  for (let i = from; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "\n") return -1;
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}
