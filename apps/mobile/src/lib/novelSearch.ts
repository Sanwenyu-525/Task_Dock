// 小说搜索纯函数：查询归一化、大小写不敏感匹配、片段、高亮分段与章节命中索引。
// 不依赖 React Native / SQLite：查询层、搜索页与阅读页共用同一套计数 / 定位规则，
// 与搜索原型保持一致：命中不重叠计数，正文按段落以单空格拼接后匹配。
import { formatChapterNo, formatNovelWords, splitNovelParagraphs } from "./novelFormat";

/** 单次最多展示的结果行数（作品 / 卷名 / 章节各占一行），超出提示缩小关键词。 */
export const NOVEL_SEARCH_MAX_ROWS = 50;
/** 最近搜索最多保存条数（仅本机 kv，不上传、不同步）。 */
export const NOVEL_SEARCH_HISTORY_LIMIT = 5;
/** 空查询页的建议词（与原型一致）。 */
export const NOVEL_SEARCH_SUGGESTIONS = ["灯塔", "潮汐表", "邮筒", "站台"] as const;

const SNIPPET_BEFORE = 20;
const SNIPPET_AFTER = 42;

export interface NovelMatchRange {
  start: number;
  end: number;
}

export interface NovelHighlightSegment {
  text: string;
  hit: boolean;
  /** 全局命中序号（从 startIndex 起递增）；非命中为 null */
  hitIndex: number | null;
}

export interface NovelFindBlock {
  startIndex: number;
  count: number;
}

export interface NovelFindInfo {
  query: string;
  total: number;
  /** 按阅读顺序，每个命中属于哪个块：-1 = 章节标题，0..n = 段落序号 */
  hitBlocks: number[];
  title: NovelFindBlock;
  paragraphs: NovelFindBlock[];
}

export type NovelSearchRowKind = "book" | "volume" | "chapter";
export type NovelSearchTag = "作品" | "卷名" | "章节" | "正文";

export interface NovelSearchRow {
  kind: NovelSearchRowKind;
  tags: NovelSearchTag[];
  title: string;
  loc: string;
  count: number;
  projectId: string;
  chapterId: string | null;
  snippet: string;
  titleHit: boolean;
}

export interface NovelSearchProjectInput {
  id: string;
  name: string;
  status: string;
}

export interface NovelSearchVolumeInput {
  id: string;
  projectId: string;
  title: string;
}

export interface NovelSearchChapterInput {
  id: string;
  projectId: string;
  volumeId: string | null;
  title: string;
  wordCount: number;
}

export interface NovelSearchGroup {
  project: NovelSearchProjectInput;
  total: number;
  /** 命中的章节数（标题或正文至少命中一处；作品 / 卷名命中不计入） */
  chapterCount: number;
  rows: NovelSearchRow[];
}

export interface NovelSearchResult {
  query: string;
  /** 全部命中次数（含超过展示上限的结果） */
  total: number;
  chapterCount: number;
  /** 命中的作品数（含因行数上限未展示出分组头的作品） */
  bookCount: number;
  groups: NovelSearchGroup[];
  totalRows: number;
  shownRows: number;
  truncated: boolean;
}

/** 查询归一化：合并连续空白并去首尾空白；空值返回空串。 */
export function normalizeNovelQuery(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function queryRegex(query: string): RegExp | null {
  if (!query) return null;
  // 用户输入按字面量处理，避免 . * ? 等被当成正则元字符
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, "gi");
}

/** 找出文本里全部不重叠命中区间（大小写不敏感，按原始文本下标返回）。 */
export function findNovelRanges(text: unknown, rawQuery: unknown): NovelMatchRange[] {
  const source = String(text ?? "");
  const query = normalizeNovelQuery(rawQuery);
  if (!source || !query) return [];
  const regex = queryRegex(query);
  if (!regex) return [];
  const ranges: NovelMatchRange[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

/** 统计不重叠命中次数；空查询返回 0。 */
export function countNovelMatches(text: unknown, rawQuery: unknown): number {
  return findNovelRanges(text, rawQuery).length;
}

/** 把文本切成命中 / 非命中片段，命中序号从 startIndex 起递增，供高亮组件直接渲染。 */
export function splitNovelText(
  text: unknown,
  rawQuery: unknown,
  startIndex = 0,
): NovelHighlightSegment[] {
  const source = String(text ?? "");
  const ranges = findNovelRanges(source, rawQuery);
  if (ranges.length === 0) {
    return source ? [{ text: source, hit: false, hitIndex: null }] : [];
  }
  const segments: NovelHighlightSegment[] = [];
  let cursor = 0;
  let hitIndex = Math.max(0, Math.trunc(Number.isFinite(startIndex) ? startIndex : 0));
  for (const range of ranges) {
    if (range.start > cursor) {
      segments.push({ text: source.slice(cursor, range.start), hit: false, hitIndex: null });
    }
    segments.push({ text: source.slice(range.start, range.end), hit: true, hitIndex: hitIndex++ });
    cursor = range.end;
  }
  if (cursor < source.length) {
    segments.push({ text: source.slice(cursor), hit: false, hitIndex: null });
  }
  return segments;
}

/** 结果摘要：取第一处命中前 20 字、后 42 字，被截断时补「…」；无命中返回空串。 */
export function makeNovelSnippet(text: unknown, rawQuery: unknown): string {
  const source = String(text ?? "");
  const ranges = findNovelRanges(source, rawQuery);
  if (ranges.length === 0) return "";
  const first = ranges[0];
  const start = Math.max(0, first.start - SNIPPET_BEFORE);
  const end = Math.min(source.length, first.end + SNIPPET_AFTER);
  return `${start > 0 ? "…" : ""}${source.slice(start, end)}${end < source.length ? "…" : ""}`;
}

/** 单章命中索引：标题在前、段落按阅读顺序在后；用于计数、↑↓ 跳转目标块与高亮起止序号。 */
export function buildNovelFindInfo(
  title: string,
  paragraphs: string[],
  rawQuery: string,
): NovelFindInfo {
  const query = normalizeNovelQuery(rawQuery);
  if (!query) {
    return {
      query: "",
      total: 0,
      hitBlocks: [],
      title: { startIndex: 0, count: 0 },
      paragraphs: paragraphs.map(() => ({ startIndex: 0, count: 0 })),
    };
  }
  let total = 0;
  const hitBlocks: number[] = [];
  const titleCount = countNovelMatches(title, query);
  const titleBlock: NovelFindBlock = { startIndex: 0, count: titleCount };
  for (let index = 0; index < titleCount; index += 1) hitBlocks.push(-1);
  total += titleCount;
  const paragraphBlocks = paragraphs.map((paragraph, paragraphIndex) => {
    const count = countNovelMatches(paragraph, query);
    const block: NovelFindBlock = { startIndex: total, count };
    for (let index = 0; index < count; index += 1) hitBlocks.push(paragraphIndex);
    total += count;
    return block;
  });
  return { query, total, hitBlocks, title: titleBlock, paragraphs: paragraphBlocks };
}

/** 命中序号环绕到 [0, total)；无命中返回 -1。 */
export function wrapNovelHitIndex(index: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return -1;
  const safe = Number.isFinite(index) ? Math.trunc(index) : 0;
  return ((safe % total) + total) % total;
}

/**
 * 组装搜索结果（纯函数，DB 查询层按目录顺序传入项目 / 卷 / 章节元数据与命中候选正文）。
 * - 作品顺序沿用传入顺序（书架同序，已归档作品也参与）；
 * - 单本内顺序：作品行 → 各卷名行 → 目录顺序的章节行（标题与正文命中合并为一行）；
 * - 总命中数 / 章节数 / 作品数始终完整统计，展示行按 maxRows 截断并标记 truncated。
 */
export function buildNovelSearchResult(input: {
  query: string;
  projects: NovelSearchProjectInput[];
  volumes: NovelSearchVolumeInput[];
  chapters: NovelSearchChapterInput[];
  contentById: Map<string, string>;
  maxRows?: number;
}): NovelSearchResult {
  const query = normalizeNovelQuery(input.query);
  const empty: NovelSearchResult = {
    query,
    total: 0,
    chapterCount: 0,
    bookCount: 0,
    groups: [],
    totalRows: 0,
    shownRows: 0,
    truncated: false,
  };
  if (!query) return empty;

  const limit = Number.isFinite(input.maxRows)
    ? Math.max(1, Math.trunc(input.maxRows as number))
    : NOVEL_SEARCH_MAX_ROWS;

  const volumesByProject = new Map<string, NovelSearchVolumeInput[]>();
  for (const volume of input.volumes) {
    const list = volumesByProject.get(volume.projectId);
    if (list) list.push(volume);
    else volumesByProject.set(volume.projectId, [volume]);
  }
  const chaptersByProject = new Map<string, NovelSearchChapterInput[]>();
  for (const chapter of input.chapters) {
    const list = chaptersByProject.get(chapter.projectId);
    if (list) list.push(chapter);
    else chaptersByProject.set(chapter.projectId, [chapter]);
  }

  const allGroups: NovelSearchGroup[] = [];
  let total = 0;
  let chapterCount = 0;

  for (const project of input.projects) {
    const volumes = volumesByProject.get(project.id) ?? [];
    const chapters = chaptersByProject.get(project.id) ?? [];
    const volumeTitleById = new Map(volumes.map((volume) => [volume.id, volume.title]));
    const volumeChapterCount = new Map<string, number>();
    for (const chapter of chapters) {
      if (chapter.volumeId && volumeTitleById.has(chapter.volumeId)) {
        volumeChapterCount.set(
          chapter.volumeId,
          (volumeChapterCount.get(chapter.volumeId) ?? 0) + 1,
        );
      }
    }

    const rows: NovelSearchRow[] = [];
    let groupTotal = 0;
    let groupChapterCount = 0;

    const bookHits = countNovelMatches(project.name, query);
    if (bookHits > 0) {
      const words = chapters.reduce(
        (sum, chapter) => sum + (Number.isFinite(chapter.wordCount) ? chapter.wordCount : 0),
        0,
      );
      rows.push({
        kind: "book",
        tags: ["作品"],
        title: project.name,
        loc: `${volumes.length} 卷 · ${chapters.length} 章 · ${formatNovelWords(words)}`,
        count: bookHits,
        projectId: project.id,
        chapterId: null,
        snippet: "",
        titleHit: true,
      });
      groupTotal += bookHits;
    }

    for (const volume of volumes) {
      const volumeHits = countNovelMatches(volume.title, query);
      if (volumeHits > 0) {
        rows.push({
          kind: "volume",
          tags: ["卷名"],
          title: volume.title,
          loc: `${project.name} · ${volumeChapterCount.get(volume.id) ?? 0} 章`,
          count: volumeHits,
          projectId: project.id,
          chapterId: null,
          snippet: "",
          titleHit: true,
        });
        groupTotal += volumeHits;
      }
    }

    for (let index = 0; index < chapters.length; index += 1) {
      const chapter = chapters[index];
      const titleHits = countNovelMatches(chapter.title, query);
      const content = input.contentById.get(chapter.id) ?? "";
      const bodyText = content ? splitNovelParagraphs(content).join(" ") : "";
      const bodyHits = bodyText ? countNovelMatches(bodyText, query) : 0;
      if (titleHits === 0 && bodyHits === 0) continue;
      groupChapterCount += 1;
      const tags: NovelSearchTag[] = [];
      if (titleHits > 0) tags.push("章节");
      if (bodyHits > 0) tags.push("正文");
      const mappedVolumeTitle =
        chapter.volumeId ? volumeTitleById.get(chapter.volumeId) : undefined;
      const volumeTitle = mappedVolumeTitle ?? "未分卷";
      rows.push({
        kind: "chapter",
        tags,
        title: chapter.title,
        loc: `${volumeTitle} · ${formatChapterNo(index + 1)}`,
        count: titleHits + bodyHits,
        projectId: project.id,
        chapterId: chapter.id,
        snippet: bodyHits > 0 ? makeNovelSnippet(bodyText, query) : "",
        titleHit: titleHits > 0,
      });
      groupTotal += titleHits + bodyHits;
    }

    if (groupTotal > 0) {
      allGroups.push({
        project: { id: project.id, name: project.name, status: project.status },
        total: groupTotal,
        chapterCount: groupChapterCount,
        rows,
      });
      total += groupTotal;
      chapterCount += groupChapterCount;
    }
  }

  const totalRows = allGroups.reduce((sum, group) => sum + group.rows.length, 0);
  let remaining = limit;
  let shownRows = 0;
  const groups: NovelSearchGroup[] = [];
  for (const group of allGroups) {
    if (remaining <= 0) break;
    const rows = group.rows.slice(0, remaining);
    if (rows.length === 0) continue;
    groups.push({ ...group, rows });
    shownRows += rows.length;
    remaining -= rows.length;
  }

  return {
    query,
    total,
    chapterCount,
    bookCount: allGroups.length,
    groups,
    totalRows,
    shownRows,
    truncated: totalRows > shownRows,
  };
}