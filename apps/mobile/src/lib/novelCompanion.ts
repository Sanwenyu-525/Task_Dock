// 电脑端小说设定快照 / 审校意见（第二批 E/G）的纯函数层。
//
// 数据来源：novel_companion 同步实体落库的 payload JSON（结构见
// .tmp/novel-eh-integration-contract.md §1、§2）。本文件不 import RN / expo / db，
// 坏 JSON、缺字段、非法枚举一律收敛为安全空结构或 null，可独立单测。
//
// 手机端只读：这里只做解析、分组、搜索、状态派生与本地 seen 比较，不产生任何写入。

import type { NovelDraftOutboxMap } from "./novelDraftOutbox";
import { validNovelDraftDestination } from "./sync/novelDraftDestination";

export type CompanionKind = "character" | "location" | "worldview" | "timeline";

export const COMPANION_KINDS: readonly CompanionKind[] = [
  "character",
  "location",
  "worldview",
  "timeline",
];

export const COMPANION_KIND_LABEL: Record<CompanionKind, string> = {
  character: "人物",
  location: "地点",
  worldview: "世界观",
  timeline: "时间线",
};

/** 快照里的关系（桌面端已双向归并）。 */
export interface CompanionRelation {
  targetId: string;
  targetName: string;
  type: string;
  description: string;
}

/** 四类设定归一化后的统一条目。 */
export interface CompanionEntry {
  id: string;
  kind: CompanionKind;
  name: string;
  aliases: string[];
  /** 一句话摘要：人物取简介/性格，地点/世界观取描述，时间线取摘要 */
  summary: string;
  /** 长说明（人物 intro，其余 description） */
  detail: string;
  /** 人物：身份/阵营 */
  faction: string;
  /** 人物：性格要点（已按换行/分号拆成数组） */
  personality: string[];
  relations: CompanionRelation[];
  chapterIds: string[];
  /** 时间线：时间标签 */
  timeLabel: string;
  /** 关联章节的展示标题（章节 id -> 标题，由章节列表补） */
  chapterTitles: Record<string, string>;
}

export interface CompanionChapterMeta {
  id: string;
  title: string;
  sortOrder: number;
}

export interface CompanionChapterCast {
  characterIds: string[];
  locationIds: string[];
  worldviewIds: string[];
}

/** 审校意见（桌面端已把 issue_type/severity/status 等归一）。 */
export interface CompanionReviewIssue {
  id: string;
  projectId: string;
  chapterId: string;
  chapterTitle: string;
  issueType: string;
  /** continuity=连续性发现，其余按审校问题处理 */
  type: string;
  severity: string;
  title: string;
  description: string;
  evidence: string;
  suggestedAction: string;
  /** fixed / wont_fix / false_positive / open / ... */
  status: string;
  /** 桌面端按空行分段+证据前 12 字预计算；无效为 null */
  paragraphIndex: number | null;
  updatedAt: number;
  source: string;
}

export interface CompanionData {
  version: number;
  projectId: string;
  generatedAt: number;
  changes: string[];
  chapters: CompanionChapterMeta[];
  entries: CompanionEntry[];
  chapterCast: Record<string, CompanionChapterCast>;
  reviewIssues: CompanionReviewIssue[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return value == null ? "" : String(value).trim();
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

function asNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/** 桌面端 updatedAt 可能是 ISO 字符串或 epoch ms；非法回落 0。 */
function asTime(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value > 1e12 ? Math.floor(value) : Math.floor(value * 1000);
  }
  if (typeof value === "string" && value.trim()) {
    const n = Date.parse(value);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0;
}

/** 性格字段可能是换行/分号/顿号分隔的文本，拆成要点。 */
function splitPersonality(value: string): string[] {
  return value
    .split(/[\n;；]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function normalizeRelations(value: unknown): CompanionRelation[] {
  if (!Array.isArray(value)) return [];
  const out: CompanionRelation[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const targetId = asString(raw.targetId ?? raw.target_id ?? raw.id);
    const targetName = asString(raw.targetName ?? raw.target_name ?? raw.name);
    if (!targetId && !targetName) continue;
    out.push({
      targetId,
      targetName: targetName || targetId,
      type: asString(raw.type ?? raw.relation),
      description: asString(raw.description ?? raw.desc),
    });
  }
  return out;
}

function normalizeEntry(
  raw: unknown,
  kind: CompanionKind,
  chapterTitles: Record<string, string>,
): CompanionEntry | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const name = asString(raw.name ?? raw.title);
  if (!id || !name) return null;

  const aliases = asStringArray(raw.aliases);
  const faction = asString(raw.faction ?? raw.identity ?? raw.camp);
  const intro = asString(raw.intro ?? raw.description ?? raw.summary ?? raw.background);
  const description = asString(raw.description ?? raw.intro ?? raw.summary);
  const summary =
    asString(raw.summary) ||
    (kind === "character"
      ? asString(raw.intro ?? raw.description ?? raw.personality ?? raw.motivation)
      : description || asString(raw.title));
  const personalityText = [asString(raw.personality), asString(raw.motivation)]
    .filter(Boolean)
    .join("\n");
  const chapterIds = asStringArray(raw.chapterIds ?? raw.chapter_ids);
  const timeLabel = asString(raw.timeLabel ?? raw.time_label);

  const titles: Record<string, string> = {};
  for (const cid of chapterIds) {
    if (chapterTitles[cid]) titles[cid] = chapterTitles[cid];
  }

  return {
    id,
    kind,
    name,
    aliases,
    summary: summary.slice(0, 160),
    detail: description || intro,
    faction,
    personality: splitPersonality(personalityText),
    relations: normalizeRelations(raw.relations),
    chapterIds,
    timeLabel,
    chapterTitles: titles,
  };
}

function normalizeChapter(raw: unknown): CompanionChapterMeta | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const title = asString(raw.title);
  if (!id) return null;
  return { id, title, sortOrder: asNumber(raw.sortOrder ?? raw.sort_order) };
}

function normalizeCast(raw: unknown): CompanionChapterCast {
  if (!isRecord(raw)) {
    return { characterIds: [], locationIds: [], worldviewIds: [] };
  }
  return {
    characterIds: asStringArray(raw.characterIds ?? raw.character_ids),
    locationIds: asStringArray(raw.locationIds ?? raw.location_ids),
    worldviewIds: asStringArray(raw.worldviewIds ?? raw.worldview_ids),
  };
}

function normalizeIssue(raw: unknown): CompanionReviewIssue | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  if (!id) return null;
  const paragraphRaw = raw.paragraphIndex ?? raw.paragraph_index;
  let paragraphIndex: number | null = null;
  if (paragraphRaw !== null && paragraphRaw !== undefined && paragraphRaw !== "") {
    const n = Number(paragraphRaw);
    if (Number.isInteger(n) && n >= 0) paragraphIndex = n;
  }
  return {
    id,
    projectId: asString(raw.projectId ?? raw.project_id),
    chapterId: asString(raw.chapterId ?? raw.chapter_id),
    chapterTitle: asString(raw.chapterTitle ?? raw.chapter_title),
    issueType: asString(raw.issueType ?? raw.issue_type),
    type: asString(raw.type),
    severity: asString(raw.severity).toLowerCase(),
    title: asString(raw.title),
    description: asString(raw.description),
    evidence: asString(raw.evidence),
    suggestedAction: asString(raw.suggestedAction ?? raw.suggested_action),
    status: asString(raw.status).toLowerCase(),
    paragraphIndex,
    updatedAt: asTime(raw.updatedAt ?? raw.updated_at),
    source: asString(raw.source),
  };
}

/**
 * 解析快照 payload。坏 JSON / 顶层不是对象 / 缺关键字段时：
 * - 完全不可用（null、非对象）返回 null；
 * - 结构可识别但数组缺失时补空数组（空快照仍可展示“已同步但无内容”）。
 */
export function parseNovelCompanionSnapshot(
  payload: string | null | undefined,
): CompanionData | null {
  if (typeof payload !== "string" || !payload.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  return normalizeCompanionData(parsed);
}

/** 直接归一化已 parse 的对象（测试 / 复用）。 */
export function normalizeCompanionData(raw: unknown): CompanionData | null {
  if (!isRecord(raw)) return null;

  const chapters: CompanionChapterMeta[] = [];
  if (Array.isArray(raw.chapters)) {
    for (const item of raw.chapters) {
      const chapter = normalizeChapter(item);
      if (chapter) chapters.push(chapter);
    }
  }
  const chapterTitles: Record<string, string> = {};
  for (const chapter of chapters) chapterTitles[chapter.id] = chapter.title;

  const settings = isRecord(raw.settings) ? raw.settings : {};
  const entries: CompanionEntry[] = [];
  const pushKind = (value: unknown, kind: CompanionKind) => {
    if (!Array.isArray(value)) return;
    for (const item of value) {
      const entry = normalizeEntry(item, kind, chapterTitles);
      if (entry) entries.push(entry);
    }
  };
  pushKind(settings.characters ?? raw.characters, "character");
  pushKind(settings.locations ?? raw.locations, "location");
  pushKind(settings.worldview ?? raw.worldview, "worldview");
  pushKind(settings.timeline ?? raw.timeline, "timeline");

  const chapterCast: Record<string, CompanionChapterCast> = {};
  const castRaw = isRecord(raw.chapterCast)
    ? raw.chapterCast
    : isRecord(raw.chapter_cast)
      ? raw.chapter_cast
      : null;
  if (castRaw) {
    for (const [chapterId, value] of Object.entries(castRaw)) {
      if (!chapterId) continue;
      chapterCast[chapterId] = normalizeCast(value);
    }
  }

  const reviewIssues: CompanionReviewIssue[] = [];
  const reviewIssuesRaw = raw.reviewIssues ?? raw.review_issues;
  if (Array.isArray(reviewIssuesRaw)) {
    for (const item of reviewIssuesRaw) {
      const issue = normalizeIssue(item);
      if (issue) reviewIssues.push(issue);
    }
  }

  return {
    version: asNumber(raw.version) || 1,
    projectId: asString(raw.projectId ?? raw.project_id),
    generatedAt: asTime(raw.generatedAt ?? raw.generated_at),
    changes: asStringArray(raw.changes),
    chapters,
    entries,
    chapterCast,
    reviewIssues,
  };
}

/** 某分类的条目数（状态卡用）。 */
export function countCompanionKind(data: CompanionData | null, kind: CompanionKind): number {
  if (!data) return 0;
  return data.entries.filter((entry) => entry.kind === kind).length;
}

/** 搜索：名称 / 别名 / 简介摘要 / 类型标签 / 阵营 / 时间标签。空 query 返回原数组。 */
export function searchCompanionEntries(
  entries: readonly CompanionEntry[],
  query: string,
  kind?: CompanionKind,
): CompanionEntry[] {
  const keyword = query.trim().toLowerCase();
  const kindFiltered = kind ? entries.filter((entry) => entry.kind === kind) : entries;
  if (!keyword) return [...kindFiltered];
  return kindFiltered.filter((entry) => {
    const haystack = [
      entry.name,
      entry.summary,
      entry.detail,
      entry.faction,
      entry.timeLabel,
      COMPANION_KIND_LABEL[entry.kind],
      ...entry.aliases,
      ...entry.personality,
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(keyword);
  });
}

/** 本章出场 id 集合：优先 chapterCast；没有该章 cast 数据时回退关联章节。 */
export function currentChapterEntryIds(
  data: CompanionData,
  chapterId: string,
): Set<string> | null {
  const cast = data.chapterCast[chapterId];
  if (!cast) return null;
  return new Set([...cast.characterIds, ...cast.locationIds, ...cast.worldviewIds]);
}

export interface GroupedCompanionEntries {
  current: CompanionEntry[];
  others: CompanionEntry[];
}

/**
 * 按「本章出场 / 全书其他」分组。
 * - 有 chapterCast[chapterId] 时，出场判定以 cast 为准（时间线无 cast 数组，仍按关联章节）；
 * - 没有该章 cast 时，回退 entry.chapterIds 是否包含本章。
 */
export function groupCompanionEntries(
  entries: readonly CompanionEntry[],
  chapterId: string,
  data?: CompanionData | null,
): GroupedCompanionEntries {
  const castIds = data ? currentChapterEntryIds(data, chapterId) : null;
  const current: CompanionEntry[] = [];
  const others: CompanionEntry[] = [];
  for (const entry of entries) {
    const isCurrent = castIds
      ? castIds.has(entry.id) ||
        (entry.kind === "timeline" && entry.chapterIds.includes(chapterId))
      : entry.chapterIds.includes(chapterId);
    (isCurrent ? current : others).push(entry);
  }
  return { current, others };
}

// ── 审校意见 ──────────────────────────────────────────────────────────────

export type ReviewSeverityLabel = "严重" | "中等" | "提示";

/** critical/high→严重，medium→中等，low/其它→提示。 */
export function mapReviewSeverity(severity: string | null | undefined): ReviewSeverityLabel {
  const value = String(severity ?? "").toLowerCase();
  if (value === "critical" || value === "high" || value === "严重" || value === "blocker") {
    return "严重";
  }
  if (value === "medium" || value === "middle" || value === "中等" || value === "normal") {
    return "中等";
  }
  return "提示";
}

export type ReviewTypeLabel = "连续性发现" | "审校问题";

/** issueType=continuity（或 type=continuity）→连续性发现，其它→审校问题。 */
export function mapReviewIssueType(issue: Pick<CompanionReviewIssue, "type" | "issueType">): ReviewTypeLabel {
  const type = `${issue.type ?? ""} ${issue.issueType ?? ""}`.toLowerCase();
  return type.includes("continuity") ? "连续性发现" : "审校问题";
}

export type ReviewPhoneStatus = "pending" | "returned" | "resolved";

export const REVIEW_STATUS_LABEL: Record<ReviewPhoneStatus, string> = {
  pending: "待修改",
  returned: "已提交待接收/复核",
  resolved: "已解决",
};

export const RESOLVED_ISSUE_STATUSES = new Set(["fixed", "wont_fix", "false_positive"]);

/** 本机发送记录只证明曾提交，不是电脑收件回执。旧授权/本机保留不可冒充已提交。 */
export function collectSubmittedReviewIssueIds(
  outbox: NovelDraftOutboxMap | null | undefined,
  projectId: string,
  destination: string | null | undefined,
  mirrorDestination: string | null | undefined,
): ReadonlySet<string> {
  const ids = new Set<string>();
  const verified = validNovelDraftDestination(destination);
  // 同一个本机小说 id 也可能来自旧电脑镜像；当前镜像与发送授权必须一致。
  if (!verified || mirrorDestination !== verified) return ids;
  for (const record of Object.values(outbox?.[projectId] ?? {})) {
    if (record.projectId !== projectId || record.held || record.destination !== verified || record.status !== "pending") continue;
    for (const id of record.reviewIssueIds ?? []) if (id) ids.add(id);
  }
  return ids;
}

/**
 * 派生手机端意见状态：
 * 1. 快照状态 fixed/wont_fix/false_positive → resolved（只读）；
 * 2. 未关闭且已确认当前授权的本机发送记录关联该 issue → returned（不表示电脑已收到）；
 * 3. 其余 pending。
 * returnedIssueIds 只能来自 collectSubmittedReviewIssueIds 的已核准本机记录。
 */
export function deriveReviewPhoneStatus(
  issue: Pick<CompanionReviewIssue, "id" | "status">,
  returnedIssueIds?: ReadonlySet<string> | readonly string[],
): ReviewPhoneStatus {
  if (RESOLVED_ISSUE_STATUSES.has(String(issue.status ?? "").toLowerCase())) {
    return "resolved";
  }
  const ids =
    returnedIssueIds instanceof Set ? returnedIssueIds : new Set(returnedIssueIds ?? []);
  return ids.has(issue.id) ? "returned" : "pending";
}

/** 过滤某章的意见；chapterId 为空时返回全部（用于全量 seen 比较）。 */
export function filterChapterReviewIssues(
  issues: readonly CompanionReviewIssue[],
  chapterId: string | null | undefined,
): CompanionReviewIssue[] {
  if (!chapterId) return [...issues];
  return issues.filter((issue) => issue.chapterId === chapterId);
}

const SEVERITY_RANK: Record<ReviewSeverityLabel, number> = { 严重: 0, 中等: 1, 提示: 2 };

/** 排序：严重程度 → 段落序号 → 更新时间。 */
export function sortReviewIssues(issues: readonly CompanionReviewIssue[]): CompanionReviewIssue[] {
  return [...issues].sort((a, b) => {
    const rank =
      SEVERITY_RANK[mapReviewSeverity(a.severity)] -
      SEVERITY_RANK[mapReviewSeverity(b.severity)];
    if (rank !== 0) return rank;
    const pa = a.paragraphIndex ?? Number.MAX_SAFE_INTEGER;
    const pb = b.paragraphIndex ?? Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    return b.updatedAt - a.updatedAt;
  });
}

/** 取证据首个非空行，并去掉该行首尾的引号/空白。 */
export function normalizeEvidenceKey(evidence: string): string {
  const firstLine = evidence
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return "";
  return firstLine.replace(/^[\s“”"‘’'「『]+|[\s“”"‘’'」』]+$/g, "");
}

function normalizeParagraphText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Locate the actual current text, not a guessed desktop paragraph number.
 * Desktop's paragraph estimate can differ from the mobile line splitter or
 * refer to an old draft. With evidence, require a unique complete first
 * evidence line; a repeated quote or a shared 12-character prefix cannot
 * prove the intended paragraph. Without evidence, the recorded paragraph is
 * useful only for an explicit approximate user navigation, not a marker.
 */
export function locateReviewParagraph(
  issue: Pick<CompanionReviewIssue, "paragraphIndex" | "evidence">,
  paragraphs: readonly string[],
): number {
  const full = normalizeParagraphText(normalizeEvidenceKey(issue.evidence));
  if (!full) {
    const recorded=issue.paragraphIndex;
    return recorded!==null && Number.isInteger(recorded) && recorded>=0 && recorded<paragraphs.length &&
      normalizeParagraphText(paragraphs[recorded]??"").length>0 ? recorded : -1;
  }
  let match=-1;
  for(let i=0;i<paragraphs.length;i++){
    if(normalizeParagraphText(paragraphs[i]??"").includes(full)){
      if(match>=0)return -1;
      match=i;
    }
  }
  return match;
}

// ── 本机 seen / ack 比较 ───────────────────────────────────────────────────

export interface ReviewSeenEntry {
  status?: string;
  updatedAt?: number;
  title?: string;
}

/** 简单 map：issueId -> 已见指纹。kv 结构为 { [projectId]: ReviewSeenMap }。 */
export type ReviewSeenMap = Record<string, ReviewSeenEntry>;

/** 首次同步时把当前全部意见记为已见（避免历史意见全部弹更新横幅）。 */
export function buildReviewSeen(issues: readonly CompanionReviewIssue[]): ReviewSeenMap {
  const seen: ReviewSeenMap = {};
  for (const issue of issues) {
    seen[issue.id] = {
      status: issue.status,
      updatedAt: issue.updatedAt,
      title: issue.title,
    };
  }
  return seen;
}

export interface ReviewSeenDiff {
  /** 新出现或状态/更新时间变化的意见 */
  updates: CompanionReviewIssue[];
  newCount: number;
  changedCount: number;
}

/**
 * 与本机 seen 比较。seen 为 null（从未初始化）时返回空 updates，
 * 由调用方静默建立基线，避免首次进入把所有历史意见当成更新。
 */
export function diffReviewSeen(
  issues: readonly CompanionReviewIssue[],
  seen: ReviewSeenMap | null | undefined,
): ReviewSeenDiff {
  if (!seen) return { updates: [], newCount: 0, changedCount: 0 };
  const updates: CompanionReviewIssue[] = [];
  let newCount = 0;
  let changedCount = 0;
  for (const issue of issues) {
    const prev = seen[issue.id];
    if (!prev) {
      updates.push(issue);
      newCount += 1;
      continue;
    }
    const changed =
      String(prev.status ?? "").toLowerCase() !== issue.status.toLowerCase() ||
      Number(prev.updatedAt ?? 0) !== issue.updatedAt;
    if (changed) {
      updates.push(issue);
      changedCount += 1;
    }
  }
  return { updates, newCount, changedCount };
}

/** 设定快照是否有未确认更新：ack 代次与 generatedAt 不一致。 */
export function isSettingSnapshotUpdated(
  data: CompanionData | null,
  ackGeneratedAt: number | null | undefined,
): boolean {
  if (!data || data.generatedAt <= 0) return false;
  return Number(ackGeneratedAt ?? 0) !== data.generatedAt;
}

/** 电脑端推送时写入的 changes 条数（文案级变更说明）；为空时返回 0。 */
export function settingChangeCount(data: CompanionData | null): number {
  return data?.changes?.length ?? 0;
}

/** 「今天 HH:mm」；非今天显示 MM-DD HH:mm；无效时间返回空串。 */
export function formatCompanionTime(timestamp: number): string {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return hm;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hm}`;
}

/** 关联章节展示：优先章节标题，否则「第 N 章」由调用方补序号；这里给标题/ id 兜底。 */
export function formatChapterRef(
  chapterId: string,
  chapters: readonly CompanionChapterMeta[],
): string {
  const chapter = chapters.find((item) => item.id === chapterId);
  return chapter?.title || chapterId;
}
