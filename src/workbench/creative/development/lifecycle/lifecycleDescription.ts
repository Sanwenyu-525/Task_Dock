type DescriptionEntry = { label?: string; text: string };
type DescriptionSection = { title: string; entries: DescriptionEntry[] };

export interface LifecycleDescription {
  overview: string;
  sections: DescriptionSection[];
}

const KNOWN_SECTION_TITLES = new Set([
  "三种状态", "交互与验收", "需求背景", "目标与范围", "功能范围", "功能要求",
  "交互流程", "交互规则", "状态说明", "验收标准", "验收条件", "边界情况",
  "复现步骤", "预期结果", "实际结果",
  "acceptance criteria", "interaction and acceptance", "interaction flow", "workflow",
  "three states", "states", "scope", "steps to reproduce", "expected result", "actual result",
]);

const LIST_PREFIX = /^[ \t]*(?:(?:[-*+•])[ \t]+|(?:[0-9]{1,3}[.)][ \t]+)|(?:[0-9]{1,3}[、）][ \t]*))/u;
const HEADING_NUMBER = /^(?:[一二三四五六七八九十]+、|[0-9]{1,3}[、）.)][ \t]*)/u;

function unbold(value: string): string {
  return value.startsWith("**") && value.endsWith("**") && value.length > 4
    ? value.slice(2, -2).trim()
    : value;
}

function sectionTitle(line: string): string | null {
  const markdown = /^ {0,3}#{1,6}[ \t]+(.+?)\s*$/u.exec(line)?.[1];
  if (markdown) return markdown.replace(/[ \t]+#+$/u, "").trim();
  const title = unbold(line.trim().replace(HEADING_NUMBER, "").replace(/[:：]\s*$/u, "").trim());
  return KNOWN_SECTION_TITLES.has(title.toLowerCase()) ? title : null;
}

function entryFor(text: string, allowLabel: boolean): DescriptionEntry {
  if (allowLabel) {
    const match = /^([^:：\n]{1,24})[:：][ \t]*(\S.*)$/u.exec(text);
    if (match && /^[\p{L}]/u.test(unbold(match[1].trim())) && !match[2].startsWith("//")) {
      const label = unbold(match[1].trim());
      // A short label is a noun or key, not an entire sentence before punctuation.
      if (!/[.!?。！？；;]/u.test(label)) return { label, text: match[2] };
    }
  }
  return { text };
}

/**
 * Interpret only explicit section/list syntax. The original description remains
 * the source of truth and can be displayed unchanged by the caller.
 */
export function parseLifecycleDescription(raw: string): LifecycleDescription {
  const overview: string[] = [];
  const sections: DescriptionSection[] = [];
  let current: DescriptionSection | undefined;
  let paragraph: string[] = [];
  let fence: string | null = null;

  function flushParagraph() {
    const text = paragraph.join("\n").trim();
    if (text && current) {
      const [first, ...rest] = text.split("\n");
      const entry = entryFor(first, !/^(?:\x60{3,}|~{3,})/u.test(first));
      current.entries.push({ ...entry, text: [entry.text, ...rest].join("\n") });
    }
    paragraph = [];
  }

  for (const line of raw.split(/\r\n?|\n/u)) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      (current ? paragraph : overview).push(line);
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = null;
      }
      continue;
    }
    if (marker) {
      fence = marker[1];
      (current ? paragraph : overview).push(line);
      continue;
    }
    const title = sectionTitle(line);
    if (title) {
      flushParagraph();
      current = { title, entries: [] };
      sections.push(current);
      continue;
    }
    const prefix = LIST_PREFIX.exec(line)?.[0];
    if (prefix && line.slice(prefix.length).trim()) {
      flushParagraph();
      if (!current) {
        current = { title: "要点", entries: [] };
        sections.push(current);
      }
      current.entries.push(entryFor(line.slice(prefix.length).trim(), true));
      continue;
    }
    if (!current) {
      overview.push(line);
    } else if (!line.trim()) {
      flushParagraph();
    } else if (/^[ \t]/u.test(line) && paragraph.length === 0 && current.entries.length > 0) {
      const last = current.entries[current.entries.length - 1];
      last.text += "\n" + line;
    } else {
      const entry = entryFor(line.trim(), true);
      if (entry.label) {
        flushParagraph();
        current.entries.push(entry);
      } else {
        paragraph.push(line);
      }
    }
  }

  flushParagraph();
  return { overview: overview.join("\n").trim(), sections };
}
