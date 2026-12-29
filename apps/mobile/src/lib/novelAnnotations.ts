// 小说摘录与想法（v1 本机摘录层）纯函数：规范化、校验、增删查、列表与定位匹配。
//
// 边界：摘录与想法只保存在本机 SQLite kv（键 novel.annotations.v1），不写业务表、
// 不入 outbox、不进同步、不进搜索与书架字数统计。本文件不 import React Native / expo / db，可独立单测。
// 结构：{ [projectId]: { [chapterId]: { [paraIndex]: NovelAnnotation } } }
// 摘录定位按「作品 + 章节 + 段落序号 + 规范化摘录快照」匹配：正文被草稿改动后对不上的条目
// 仍保留，但不再高亮、点定位只提示不误跳。

import { sha256Hex } from "./sync/sha256";
import { decodeUTF8 } from "tweetnacl-util";

export const ANNOTATION_EXCERPT_MAX = 120;
export const ANNOTATION_NOTE_MAX = 500;
export type NovelAnnotationKind = "excerpt" | "annotation";
export function isNovelAnnotationKind(value:unknown):value is NovelAnnotationKind {
  return value==="excerpt" || value==="annotation";
}

export interface AnnotationConflictView {
  token: string; localDeleted: boolean; remote: {excerpt:string;note:string;kind?:NovelAnnotationKind;deleted:boolean;revision:number} | null;
}
export interface NovelAnnotation {
  id?: string;
  /** Derived only from the original local KV leaf; never persisted or sent. */
  localRecordVersion?: string;
  sourceBinding?: string;
  /** Exact scoped row/revision observed on read; never written to DB or sent. */
  scopedRecordVersion?: string;
  syncState?: "pending" | "conflict" | "synced" | "unverified";
  /** Omitted is legacy unknown, not a kind inferred from note content. */
  kind?: NovelAnnotationKind;
  /** An explicitly unknown stored value is retained read-only, never relabeled. */
  kindUnverified?: true;
  /** Saved locally but waiting for the same paired desktop's kind capability. */
  kindDelivery?: "waiting-capability";
  conflict?: AnnotationConflictView;
  /** 原文快照：空白折叠为单空格并 trim，最多 120 字 */
  excerpt: string;
  /** 想法：换行统一 \n 并 trim，可为空串（只摘录不写想法），最多 500 字 */
  note: string;
  /** 本机保存时间戳（epoch ms）；非法值回落 0 */
  savedAt: number;
}

export type NovelAnnotationChapterMap = Record<string, NovelAnnotation>;
export type NovelAnnotationBookMap = Record<string, NovelAnnotationChapterMap>;
export type NovelAnnotationMap = Record<string, NovelAnnotationBookMap>;

/** 读取时允许出现的作品 / 章节白名单；不传则只做结构与类型校验，不校验归属。 */
export interface AnnotationScope {
  projectIds?: ReadonlySet<string>;
  chapters?: Record<string, ReadonlySet<string>>;
}

function finiteNonNegative(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

// The wire limits count UTF-16 units, but a prefix must not split a scalar:
// a lone high surrogate cannot be encoded for the stored excerpt hash.
function boundedTextPrefix(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const end = Math.trunc(limit);
  const last = text.charCodeAt(end - 1), next = text.charCodeAt(end);
  const splitPair = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return text.slice(0, splitPair ? end - 1 : end);
}

/** 摘录快照规范化：空白（含换行）折叠为单个空格、trim，并按 120 字截断；空串返回空串。 */
export function normalizeAnnotationExcerpt(value: unknown): string {
  const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return boundedTextPrefix(text, ANNOTATION_EXCERPT_MAX);
}

/** 想法规范化：null / undefined 当空串，换行统一 \n 并 trim；长度上限由写入校验拦截。 */
export function normalizeAnnotationNote(value: unknown): string {
  return String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .trim();
}

/** 段落定位用规范化：空白折叠为单空格并 trim（不截断）。 */
export function normalizeParagraphText(value: unknown): string {
  return String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim();
}

const SENTENCE_TERMINATORS = "。！？!?";
const SENTENCE_CLOSERS = "”’」』）】》";

/**
 * 按句拆分当前段落（v1.8）：
 * - 句末 `。！？!?` 及紧随的连续句末标点、右引号 / 右括号归入前一句；
 * - 无句末标点的剩余文字作为最后一句；
 * - 返回的每句已压缩空白并 trim，空段返回 []。
 */
export function splitParagraphSentences(value: unknown): string[] {
  const src = normalizeParagraphText(value);
  if (!src) return [];
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < src.length; i += 1) {
    if (!SENTENCE_TERMINATORS.includes(src.charAt(i))) continue;
    while (
      i + 1 < src.length &&
      (SENTENCE_TERMINATORS.includes(src.charAt(i + 1)) ||
        SENTENCE_CLOSERS.includes(src.charAt(i + 1)))
    ) {
      i += 1;
    }
    const chunk = src.slice(start, i + 1).trim();
    if (chunk) out.push(chunk);
    let next = i + 1;
    while (next < src.length && src.charAt(next) === " ") next += 1;
    start = next;
    i = next - 1;
  }
  const tail = src.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * 按原顺序拼接已选句子为摘录快照（v1.8）；maxLen > 0 时按字符截断。
 * 英文句号后紧跟字母 / 数字时保留一个空格，与段落规范化口径一致。
 */
export function joinSentenceTexts(
  sentences: readonly string[] | null | undefined,
  selected?: readonly boolean[] | null,
  maxLen = 0,
): string {
  if (!Array.isArray(sentences)) return "";
  let out = "";
  for (let i = 0; i < sentences.length; i += 1) {
    if (selected && !selected[i]) continue;
    const sentence = normalizeParagraphText(sentences[i]);
    if (!sentence) continue;
    if (out && /[.!?]$/.test(out) && /^[A-Za-z0-9]/.test(sentence)) out += " ";
    out += sentence;
  }
  if (maxLen > 0 && out.length > maxLen) out = boundedTextPrefix(out, maxLen);
  return out.trim();
}

/**
 * 由已保存摘录还原句子勾选态（v1.8）：整段全选、连续句、不连续句、末句按 120 字截断均能还原；
 * 对不上（包括旧版自由划词子串）返回 null，由调用方回退到自由划词展示。
 */
export function deriveSentenceSelection(
  sentences: readonly string[] | null | undefined,
  excerpt: unknown,
): boolean[] | null {
  if (!Array.isArray(sentences) || sentences.length === 0) return null;
  const target = normalizeAnnotationExcerpt(excerpt);
  if (!target) return null;
  const all = sentences.map(() => true);
  if (normalizeAnnotationExcerpt(joinSentenceTexts(sentences, all, 0)) === target) return all;

  let states: Array<{ pos: number; selected: boolean[] }> = [{ pos: 0, selected: [] }];
  for (let i = 0; i < sentences.length; i += 1) {
    const nextStates: Array<{ pos: number; selected: boolean[] }> = [];
    const seen = new Set<number>();
    const pushState = (pos: number, selected: boolean[]) => {
      if (seen.has(pos)) return;
      seen.add(pos);
      nextStates.push({ pos, selected });
    };
    const sentence = normalizeParagraphText(sentences[i]);
    for (const state of states) {
      if (state.pos < target.length) {
        const sep =
          state.pos > 0 &&
          /[.!?]$/.test(target.slice(0, state.pos)) &&
          /^[A-Za-z0-9]/.test(sentence)
            ? " "
            : "";
        const piece = sep + sentence;
        const remaining = target.length - state.pos;
        if (piece.length <= remaining) {
          if (target.slice(state.pos, state.pos + piece.length) === piece) {
            pushState(state.pos + piece.length, [...state.selected, true]);
          }
        } else if (target.slice(state.pos) === piece.slice(0, remaining)) {
          pushState(target.length, [...state.selected, true]);
        }
      }
      pushState(state.pos, [...state.selected, false]);
    }
    states = nextStates;
  }
  for (const state of states) {
    if (state.pos === target.length && state.selected.some(Boolean)) return state.selected;
  }
  return null;
}

/** 段落规范化并记录每个规范化字符在原文中的下标（v1.9 自由划词高亮范围用）。 */
export interface NormalizedParagraphMap {
  text: string;
  /** map[i] = 规范化文本第 i 个字符在原文里的下标 */
  map: number[];
}

export function normalizeParagraphWithMap(raw: unknown): NormalizedParagraphMap {
  const src = String(raw == null ? "" : raw);
  let text = "";
  const map: number[] = [];
  let pendingSpaceAt = -1;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src.charAt(i);
    if (/\s/.test(ch)) {
      if (text.length > 0 && pendingSpaceAt < 0) pendingSpaceAt = i;
      continue;
    }
    if (pendingSpaceAt >= 0) {
      text += " ";
      map.push(pendingSpaceAt);
      pendingSpaceAt = -1;
    }
    text += ch;
    map.push(i);
  }
  return { text, map };
}

export interface RawTextRange {
  start: number;
  end: number;
}

/**
 * 段落中旧摘录的高亮范围（原文下标，左闭右开）：优先按连续子串，旧版不连续按句摘录拆成多段。
 * 对不上时返回空数组。
 */
export function findAnnotationRanges(
  annotation: NovelAnnotation | undefined | null,
  paraText: unknown,
): RawTextRange[] {
  if (!annotation || !annotation.excerpt) return [];
  const target = normalizeAnnotationExcerpt(annotation.excerpt);
  if (!target) return [];
  const nm = normalizeParagraphWithMap(paraText);
  const normalized = nm.text;
  if (!normalized) return [];
  const index = normalized.indexOf(target);
  if (index !== -1) {
    return [
      {
        start: nm.map[index],
        end: nm.map[index + target.length - 1] + 1,
      },
    ];
  }
  const sentences = splitParagraphSentences(paraText);
  const flags = deriveSentenceSelection(sentences, target);
  if (!flags) return [];
  const ranges: RawTextRange[] = [];
  let cursor = 0;
  for (let i = 0; i < sentences.length; i += 1) {
    const sentence = normalizeParagraphText(sentences[i]);
    if (!sentence) continue;
    const at = normalized.indexOf(sentence, cursor);
    if (at === -1) continue;
    if (flags[i]) {
      ranges.push({ start: nm.map[at], end: nm.map[at + sentence.length - 1] + 1 });
    }
    cursor = at + sentence.length;
  }
  return ranges;
}

/** 段内按句范围（原文下标）：用于长按选中所在句与句子复选框映射。 */
export interface SentenceRange extends RawTextRange {
  text: string;
}

export function listParagraphSentenceRanges(raw: unknown): SentenceRange[] {
  const sentences = splitParagraphSentences(raw);
  if (sentences.length === 0) return [];
  const nm = normalizeParagraphWithMap(raw);
  const ranges: SentenceRange[] = [];
  let cursor = 0;
  for (const sentence of sentences) {
    const normalized = normalizeParagraphText(sentence);
    if (!normalized) continue;
    const at = nm.text.indexOf(normalized, cursor);
    if (at === -1) continue;
    const start = nm.map[at];
    const end = nm.map[at + normalized.length - 1] + 1;
    ranges.push({ text: sentence, start, end });
    cursor = at + normalized.length;
  }
  return ranges;
}

/** 按原文偏移找所在句范围；越界夹到首句 / 末句。 */
export function findSentenceRangeAtOffset(raw: unknown, offset: number): SentenceRange | null {
  const ranges = listParagraphSentenceRanges(raw);
  if (ranges.length === 0) return null;
  const at = Math.max(0, Math.floor(Number(offset) || 0));
  for (const range of ranges) {
    if (at < range.end) return range;
  }
  return ranges[ranges.length - 1];
}

export const PARA_KEY_RE = /^(0|[1-9]\d*)$/;

const LOCAL_RECORD_VERSION_RE = /^[0-9a-f]{64}$/;
/** Fingerprint the exact parsed JSON leaf, including unknown fields.
 * ECMAScript JSON.stringify property ordering is stable across reading and
 * CAS, and the raw serialized record is never logged or passed to the UI. */
export function localAnnotationRecordVersion(record: unknown): string {
  const serialized = JSON.stringify(record);
  if (typeof serialized !== "string") throw new Error("本机摘录版本无法核验");
  return sha256Hex(decodeUTF8(serialized));
}

function cleanChapter(
  store: unknown,
  projectId: string,
  chapterId: string,
  scope?: AnnotationScope,
  acceptScoped = false,
  includeLocalRecordVersion = false,
): NovelAnnotationChapterMap | null {
  if (!store || typeof store !== "object" || Array.isArray(store)) return null;
  if (scope?.projectIds && !scope.projectIds.has(projectId)) return null;
  const allowedChapters = scope?.chapters?.[projectId];
  if (allowedChapters && !allowedChapters.has(chapterId)) return null;

  const clean: NovelAnnotationChapterMap = {};
  for (const key of Object.keys(store as Record<string, unknown>)) {
    const [paragraphKey, id] = key.split("|");
    if (!PARA_KEY_RE.test(paragraphKey) || (id !== undefined && (!acceptScoped || !/^[0-9a-f-]{36}$/.test(id)))) continue;
    const item = (store as Record<string, unknown>)[key];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.excerpt !== "string" || typeof record.note !== "string") continue;
    const excerpt = normalizeAnnotationExcerpt(record.excerpt);
    if (!excerpt) continue;
    const kind=isNovelAnnotationKind(record.kind)?record.kind:undefined;
    const kindUnverified=(Object.prototype.hasOwnProperty.call(record,"kind")&&kind===undefined)||
      (acceptScoped&&record.kindUnverified===true);
    const version = kindUnverified?undefined:!id && includeLocalRecordVersion
      ? localAnnotationRecordVersion(record)
      : !id && acceptScoped && typeof record.localRecordVersion === "string" &&
        LOCAL_RECORD_VERSION_RE.test(record.localRecordVersion) ? record.localRecordVersion : undefined;
    clean[key] = {
      ...(kind?{kind}:{}),...(kindUnverified?{kindUnverified:true as const}:{}),
      ...(version ? { localRecordVersion: version } : {}),
      ...(id && typeof record.sourceBinding==="string" ? { id,sourceBinding:record.sourceBinding } : {}),
      ...(id && !kindUnverified && record.syncState !== "unverified" && typeof record.scopedRecordVersion==="string" && LOCAL_RECORD_VERSION_RE.test(record.scopedRecordVersion)
        ? {scopedRecordVersion:record.scopedRecordVersion} : {}),
      ...(id && kindUnverified?{syncState:"unverified" as const}:
        id && (record.syncState === "pending" || record.syncState === "conflict" || record.syncState === "synced" || record.syncState === "unverified") ? { syncState:record.syncState } : {}),
      ...(id && !kindUnverified && record.kindDelivery==="waiting-capability"?{kindDelivery:"waiting-capability" as const}:{}),
      ...(id && !kindUnverified && record.syncState==="conflict" && record.conflict && typeof record.conflict==="object" ? {conflict:record.conflict as AnnotationConflictView} : {}),
      excerpt,
      note: boundedTextPrefix(normalizeAnnotationNote(record.note), ANNOTATION_NOTE_MAX),
      savedAt: finiteNonNegative(record.savedAt),
    };
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

/**
 * 读取路径规范化：损坏结构 / 未知作品 / 失效章节 / 非法段落序号 / 字段类型错误 / 空摘录
 * 直接丢弃；摘录超 120 字截断、想法超 500 字截断（读取宽容，写入严格拦截）；savedAt 非法回落 0。
 */
export function normalizeNovelAnnotations(
  raw: unknown,
  scope?: AnnotationScope,
  acceptScoped = false,
  includeLocalRecordVersion = false,
): NovelAnnotationMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const out: NovelAnnotationMap = {};
  for (const projectId of Object.keys(source)) {
    if (scope?.projectIds && !scope.projectIds.has(projectId)) continue;
    const book = source[projectId];
    if (!book || typeof book !== "object" || Array.isArray(book)) continue;
    const cleanBook: NovelAnnotationBookMap = {};
    for (const chapterId of Object.keys(book as Record<string, unknown>)) {
      const clean = cleanChapter((book as Record<string, unknown>)[chapterId], projectId, chapterId, scope,acceptScoped,includeLocalRecordVersion);
      if (clean) cleanBook[chapterId] = clean;
    }
    if (Object.keys(cleanBook).length > 0) out[projectId] = cleanBook;
  }
  return out;
}

/** 取单条摘录 / 想法；不存在或参数非法返回 undefined。 */
export function getNovelAnnotation(
  map: NovelAnnotationMap,
  projectId: string,
  chapterId: string,
  paraIndex: number,
): NovelAnnotation | undefined {
  if (!map || !projectId || !chapterId) return undefined;
  if (!Number.isInteger(paraIndex) || paraIndex < 0) return undefined;
  const chapter=map[projectId]?.[chapterId];
  return chapter?.[String(paraIndex)] ?? Object.entries(chapter ?? {}).find(([key,value]) => key.startsWith(paraIndex+"|") && !value.conflict?.localDeleted)?.[1];
}

/** 按顺序选取段落句子子序列（末句允许截断）是否等于摘录快照（v1.8）。 */
function targetMatchesSentenceSubsequence(
  sentences: readonly string[],
  target: string,
): boolean {
  let positions = new Set<number>([0]);
  for (const rawSentence of sentences) {
    const sentence = normalizeParagraphText(rawSentence);
    const next = new Set<number>();
    for (const pos of positions) {
      next.add(pos);
      if (pos >= target.length) continue;
      const sep =
        pos > 0 && /[.!?]$/.test(target.slice(0, pos)) && /^[A-Za-z0-9]/.test(sentence)
          ? " "
          : "";
      const piece = sep + sentence;
      const remaining = target.length - pos;
      if (piece.length <= remaining) {
        if (target.slice(pos, pos + piece.length) === piece) next.add(pos + piece.length);
      } else if (target.slice(pos) === piece.slice(0, remaining)) {
        next.add(target.length);
      }
    }
    positions = next;
  }
  return positions.has(target.length);
}

/**
 * 摘录快照是否与当前段落原文一致（草稿存在时由调用方传入草稿拆分出的有效段落）。
 * v1.9 起兼容自由划词连续子串；v1.8 旧版非连续按句摘录按句子子序列匹配（末句允许截断）。
 */
export function annotationMatchesParagraph(
  annotation: NovelAnnotation | undefined | null,
  paraText: unknown,
): boolean {
  if (!annotation) return false;
  const target = normalizeAnnotationExcerpt(annotation.excerpt);
  if (!target) return false;
  const normalized = normalizeParagraphText(paraText);
  if (!normalized) return false;
  if (normalized.includes(target)) return true;
  const sentences = splitParagraphSentences(paraText);
  return sentences.length > 0 && targetMatchesSentenceSubsequence(sentences, target);
}

/**
 * 写入一条摘录 / 想法，返回新的不可变 map。
 * 摘录为空、段落序号非法、想法超过 500 字返回 null（由调用方拦截并提示，不写假成功）。
 * 摘录超 120 字按快照截断后保存。
 */
export function upsertNovelAnnotation(
  map: NovelAnnotationMap,
  projectId: string,
  chapterId: string,
  paraIndex: number,
  input: { excerpt: unknown; note?: unknown; savedAt?: unknown; kind?:unknown },
): NovelAnnotationMap | null {
  if (!projectId || !chapterId) return null;
  if (!Number.isInteger(paraIndex) || paraIndex < 0) return null;
  const excerpt = normalizeAnnotationExcerpt(input.excerpt);
  if (!excerpt) return null;
  const note = normalizeAnnotationNote(input.note);
  if (note.length > ANNOTATION_NOTE_MAX) return null;

  if(input.kind!==undefined&&!isNovelAnnotationKind(input.kind))return null;
  const prior=map[projectId]?.[chapterId]?.[String(paraIndex)];
  if(prior?.kindUnverified||(prior?.kind&&input.kind&&prior.kind!==input.kind))return null;
  const kind=isNovelAnnotationKind(input.kind)?input.kind:prior?.kind;
  // New explicit annotations need an idea; an excerpt can have one or not.
  // Existing legacy/history reads remain unaffected by this write rule.
  if(kind==="annotation"&&!note)return null;
  const next: NovelAnnotationMap = { ...map };
  const book = { ...(next[projectId] ?? {}) };
  const chapter = { ...(book[chapterId] ?? {}) };
  chapter[String(paraIndex)] = { excerpt, note, savedAt: finiteNonNegative(input.savedAt),...(kind?{kind}:{}) };
  book[chapterId] = chapter;
  next[projectId] = book;
  return next;
}

/** 移除一条摘录 / 想法；不存在时原样返回（同一引用）。返回新的不可变 map。 */
export function removeNovelAnnotation(
  map: NovelAnnotationMap,
  projectId: string,
  chapterId: string,
  paraIndex: number,
): NovelAnnotationMap {
  const book = map[projectId];
  const chapter = book?.[chapterId];
  const key = String(paraIndex);
  if (!book || !chapter || !(key in chapter)) return map;
  const nextChapter = { ...chapter };
  delete nextChapter[key];
  const nextBook = { ...book };
  if (Object.keys(nextChapter).length > 0) nextBook[chapterId] = nextChapter;
  else delete nextBook[chapterId];
  const next: NovelAnnotationMap = { ...map };
  if (Object.keys(nextBook).length > 0) next[projectId] = nextBook;
  else delete next[projectId];
  return next;
}

/** 某本书本机摘录与想法总条数（页签徽标用）。 */
export function countNovelAnnotationsForBook(map: NovelAnnotationMap, projectId: string): number {
  const book = map[projectId];
  if (!book) return 0;
  let total = 0;
  for (const chapterId of Object.keys(book)) {
    total += Object.keys(book[chapterId]).length;
  }
  return total;
}

/** 某章当前有效正文（草稿存在时为草稿标题与草稿拆分段落）。 */
export interface NovelAnnotationChapterText {
  title: string;
  paragraphs: readonly string[];
}

/** 目录抽屉「摘录与想法」页签的列表条目。 */
export interface NovelAnnotationListEntry {
  id?: string;
  /** Local KV version captured for conditional edits/deletes. */
  localRecordVersion?: string;
  sourceBinding?: string;
  /** Exact scoped row/revision observed on read; never written to DB or sent. */
  scopedRecordVersion?: string;
  syncState?: "pending" | "conflict" | "synced" | "unverified";
  /** Omitted is legacy unknown, not a kind inferred from note content. */
  kind?: NovelAnnotationKind;
  /** An explicitly unknown stored value is retained read-only, never relabeled. */
  kindUnverified?: true;
  /** Saved locally but waiting for the same paired desktop's kind capability. */
  kindDelivery?: "waiting-capability";
  conflict?: AnnotationConflictView;
  chapterId: string;
  /** 章节在目录中的序号（从 1 开始） */
  chapterNo: number;
  /** 有效章节标题（草稿存在时为草稿标题） */
  chapterTitle: string;
  paraIndex: number;
  excerpt: string;
  note: string;
  savedAt: number;
  /** 原段落已被草稿改动或章节正文不可用：列表保留并标「原段落已变化」，正文不再高亮 */
  stale: boolean;
  /** 原稿或本机草稿暂时无法读取；保留摘录，但不能断言原文变化。仅列表派生状态。 */
  unverified?: boolean;
}

/**
 * 摘录与想法列表：按目录章节顺序、章内按段落序号升序展开。
 * 只有目录里仍存在的章节会列出；章节按默认标题占位，正文与标题优先取 effectiveByChapter。
 * 段落对不上（越界或摘录快照与有效段落不一致）时 stale=true，仍保留条目。
 */
export function listNovelBookAnnotations(
  map: NovelAnnotationMap,
  projectId: string,
  chapters: ReadonlyArray<{ id: string; title: string }>,
  effectiveByChapter: Readonly<Record<string, NovelAnnotationChapterText | undefined>>,
): NovelAnnotationListEntry[] {
  const book = map[projectId];
  if (!book) return [];
  const entries: NovelAnnotationListEntry[] = [];
  for (let index = 0; index < chapters.length; index += 1) {
    const chapter = chapters[index];
    const chapterMap = book[chapter.id];
    if (!chapterMap) continue;
    const effective = effectiveByChapter[chapter.id];
    const keys = Object.keys(chapterMap).sort((a, b) => Number(a.split("|")[0]) - Number(b.split("|")[0]));
    for (const key of keys) {
      const item = chapterMap[key];
      const paraIndex = Number(key.split("|")[0]);
      const paraText = effective ? effective.paragraphs[paraIndex] : undefined;
      entries.push({
        ...(item.id ? { id:item.id, sourceBinding:item.sourceBinding,scopedRecordVersion:item.scopedRecordVersion,syncState:item.syncState, conflict:item.conflict } : {}),
        ...(item.kind?{kind:item.kind}:{}),...(item.kindUnverified?{kindUnverified:true as const}:{}),
        ...(item.kindDelivery?{kindDelivery:item.kindDelivery}:{}),
        ...(!item.id && item.localRecordVersion ? { localRecordVersion:item.localRecordVersion } : {}),
        chapterId: chapter.id,
        chapterNo: index + 1,
        chapterTitle: effective?.title ?? chapter.title,
        paraIndex,
        excerpt: item.excerpt,
        note: item.note,
        savedAt: item.savedAt,
        stale: !annotationMatchesParagraph(item, paraText),
      });
    }
  }
  return entries;
}