//! 目录语义检索的纯逻辑：中英文同义词归一 + 分层打分。
//!
//! 边界：
//! - 只把「查询词 + 目录名/路径」算成分数与命中理由，不读文件系统、不持有状态；
//! - 候选来源（常用位置、最近目录、项目根、磁盘卷、深度扫描结果）由调用方提供，
//!   本模块不决定扫描范围，也不触发 IPC；
//! - 同义词按**概念**组织：一个概念同时挂中英文词，因此输入 `桌面` 与 `desktop`
//!   会落到同一个概念，`桌面` 能找到 `Desktop`，`desktop` 也能找到 `桌面`；
//! - 深度扫描用 `buildFolderNameMatcher` 预筛，避免无关目录提前占满结果上限。

import type { FsKnownFolderKind } from "../contracts/models/file-workspace";

export type FolderConceptId =
  | "desktop"
  | "documents"
  | "downloads"
  | "pictures"
  | "music"
  | "videos"
  | "links"
  | "savedGames"
  | "project"
  | "workspace"
  | "development"
  | "novel"
  | "archive"
  | "temp"
  | "tools"
  | "drive";

export interface FolderConcept {
  id: FolderConceptId;
  /** 全部小写；同一概念的多个叫法（中英文混排）。 */
  terms: readonly string[];
}

/** 概念词表：只收目录名里真实会出现的叫法，不做无限扩张。 */
export const FOLDER_CONCEPTS: readonly FolderConcept[] = [
  { id: "desktop", terms: ["桌面", "desktop", "desk"] },
  { id: "documents", terms: ["文档", "我的文档", "documents", "docs", "document"] },
  { id: "downloads", terms: ["下载", "下载目录", "downloads", "download"] },
  { id: "pictures", terms: ["图片", "照片", "相册", "截图", "pictures", "photos", "images", "picture", "photo", "image"] },
  { id: "music", terms: ["音乐", "歌曲", "音频", "music", "songs", "audio"] },
  { id: "videos", terms: ["视频", "影片", "电影", "videos", "movies", "video", "movie"] },
  { id: "links", terms: ["链接", "links", "link"] },
  { id: "savedGames", terms: ["保存的游戏", "游戏存档", "saved games", "savedgames"] },
  { id: "project", terms: ["项目", "工程", "项目文件", "project", "projects", "repo", "repository"] },
  { id: "workspace", terms: ["工作空间", "工作区", "workspace", "workspaces"] },
  { id: "development", terms: ["开发", "开发工作空间", "代码", "development", "dev", "code", "src"] },
  { id: "novel", terms: ["小说", "正文", "章节", "novel", "fiction", "manuscript", "chapter"] },
  { id: "archive", terms: ["归档", "备份", "存档", "archive", "archives", "backup", "backups"] },
  { id: "temp", terms: ["临时", "缓存", "temp", "tmp", "cache"] },
  { id: "tools", terms: ["工具", "实用工具", "tools", "tool", "utils"] },
  { id: "drive", terms: ["磁盘", "硬盘", "卷", "盘符", "盘", "drive", "drives", "disk", "volume"] },
];

/** 已知文件夹（Windows Known Folder）与术语概念的对应关系。 */
export const KNOWN_FOLDER_CONCEPTS: Readonly<Record<FsKnownFolderKind, FolderConceptId>> = {
  desktop: "desktop",
  documents: "documents",
  downloads: "downloads",
  pictures: "pictures",
  music: "music",
  videos: "videos",
  links: "links",
  saved_games: "savedGames",
};

const CONCEPT_TERMS: ReadonlyMap<FolderConceptId, readonly string[]> = new Map(
  FOLDER_CONCEPTS.map((concept) => [concept.id, concept.terms]),
);

/**
 * 名称归一：全角转半角、小写、去掉空白与常见分隔符。
 * 中文用户常省略空格、英文目录常带连字符，归一后 `My Folder`、`my-folder`
 * 与 `my_folder` 视为同一个名字。
 */
export function normalizeFolderText(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().replace(/[\s_\-·~()[\]{}（）【】]+/g, "");
}

function normalizePathText(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().replace(/\//g, "\\");
}

/** 查询分词：空格、中英文逗号、分号都视为分隔；最多取 6 个词。 */
export function tokenizeFolderQuery(query: string): string[] {
  return query
    .normalize("NFKC")
    .toLowerCase()
    .split(/[\s,，、;；]+/)
    .map((part) => normalizeFolderText(part))
    .filter(Boolean)
    .slice(0, 6);
}

export type FolderMatchReason = "exact" | "prefix" | "contains" | "synonym" | "path" | "fuzzy";

export interface FolderScore {
  score: number;
  reason: FolderMatchReason;
}

export interface FolderCandidate {
  path: string;
  /** 展示名；已知文件夹可传当前语言的名称，概念由 `concept` 补齐。 */
  name: string;
  concept?: FolderConceptId | null;
}

export interface FolderMatch extends FolderCandidate {
  score: number;
  reason: FolderMatchReason;
}

/**
 * 同义词判定：完全相同，或双方都两字以上才允许互相包含（`下载` ⊂ `下载目录`）。
 * 单字术语（`盘`、`卷`）只认精确输入，否则 `第二卷` 会被当成盘卷、`硬盘盒` 会被当成工具盘。
 */
function termMatchesToken(term: string, token: string): boolean {
  const normalized = normalizeFolderText(term);
  if (!normalized || !token) return false;
  if (normalized === token) return true;
  if (normalized.length < 2 || token.length < 2) return false;
  return normalized.includes(token) || token.includes(normalized);
}

function conceptsMatchingToken(token: string): FolderConceptId[] {
  return FOLDER_CONCEPTS.filter((concept) => concept.terms.some((term) => termMatchesToken(term, token)))
    .map((concept) => concept.id);
}

function nameEqualsAnyTerm(name: string, conceptIds: readonly FolderConceptId[]): boolean {
  return conceptIds.some((id) => (CONCEPT_TERMS.get(id) ?? []).some((term) => normalizeFolderText(term) === name));
}

/** token 是否为 name 的顺序子序列（`gshj` → `genshin hub journal`）。 */
function isSubsequence(token: string, name: string): boolean {
  let cursor = 0;
  for (const char of name) {
    if (char === token[cursor]) cursor += 1;
    if (cursor === token.length) return true;
  }
  return false;
}

function scoreToken(
  token: string,
  name: string,
  path: string,
  concept: FolderConceptId | null,
): FolderScore | null {
  const normalizedName = normalizeFolderText(name);
  const normalizedPath = normalizePathText(path);
  // 直接粘贴路径片段时按路径前缀收口，避免被同义概念抢到更低的分数。
  if ((token.includes("\\") || token.includes("/")) && normalizedPath.startsWith(token.replace(/\//g, "\\"))) {
    return { score: 98, reason: "path" };
  }
  if (normalizedName && normalizedName === token) return { score: 100, reason: "exact" };
  // 盘符：`c盘` / `d drive` / `e:` 这类查询按首字母收口，避免 `desktop` 之类的长词误伤盘卷。
  const driveMatch = /^([a-z])(盘|盘符|drive|disk|volume)?$/.exec(token);
  if (driveMatch && concept === "drive") {
    return normalizedName.startsWith(`${driveMatch[1]}:`) ? { score: 94, reason: "prefix" } : null;
  }
  if (normalizedName && normalizedName.startsWith(token)) {
    // 名字比查询长多少就扣多少：`第` 命中 `第二卷` 是前缀，但不应压过精确命中。
    return { score: 92 - Math.min(10, normalizedName.length - token.length), reason: "prefix" };
  }
  if (normalizedName && token.length >= 2 && normalizedName.includes(token)) {
    return { score: 76, reason: "contains" };
  }
  const concepts = conceptsMatchingToken(token);
  if (concepts.length) {
    if (concept && concepts.includes(concept)) return { score: 86, reason: "synonym" };
    if (normalizedName && nameEqualsAnyTerm(normalizedName, concepts)) {
      return { score: 84, reason: "synonym" };
    }
  }
  // 父目录名往往就是用户想找的位置（`正文` 之于 `D:\…\正文\第二卷`）。
  const segments = normalizedPath.split("\\").filter(Boolean);
  if (segments.some((segment) => segment === token)) return { score: 66, reason: "path" };
  if (token.length >= 2 && segments.some((segment) => segment.startsWith(token))) {
    return { score: 60, reason: "path" };
  }
  if (token.length >= 2 && normalizedPath.includes(token)) return { score: 52, reason: "path" };
  if (token.length >= 2 && normalizedName && isSubsequence(token, normalizedName)) {
    return { score: 34, reason: "fuzzy" };
  }
  return null;
}

/**
 * 目录得分：多词查询要求每个词都命中，取最低分作为基线（避免一个热词拉高整体）。
 * 完全不相关时返回 `null`。
 */
export function scoreFolder(
  query: string,
  name: string,
  path: string,
  concept: FolderConceptId | null = null,
): FolderScore | null {
  const tokens = tokenizeFolderQuery(query);
  if (!tokens.length) return null;
  const scores: FolderScore[] = [];
  for (const token of tokens) {
    const scored = scoreToken(token, name, path, concept);
    if (!scored) return null;
    scores.push(scored);
  }
  const min = Math.min(...scores.map((item) => item.score));
  const reason = scores.find((item) => item.score === min)?.reason ?? scores[0].reason;
  return { score: Math.min(100, min + (scores.length - 1) * 3), reason };
}

/** 排序并去重（同一路径保留最高分）；`limit` 至少为 1。 */
export function rankFolderCandidates(
  candidates: readonly FolderCandidate[],
  query: string,
  limit = 8,
): FolderMatch[] {
  if (!tokenizeFolderQuery(query).length) return [];
  const best = new Map<string, FolderMatch>();
  for (const candidate of candidates) {
    if (!candidate.path) continue;
    const scored = scoreFolder(query, candidate.name, candidate.path, candidate.concept ?? null);
    if (!scored) continue;
    const key = normalizePathText(candidate.path).replace(/\\+$/, "");
    const previous = best.get(key);
    if (!previous || scored.score > previous.score) best.set(key, { ...candidate, ...scored });
  }
  return [...best.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.name.length - b.name.length ||
        a.path.localeCompare(b.path, "zh-CN"),
    )
    .slice(0, Math.max(1, limit));
}

/** 深度扫描预筛：名字本身要够像（近似匹配留给即时结果，不进扫描命中）。 */
export function buildFolderNameMatcher(query: string): (name: string) => boolean {
  const tokens = tokenizeFolderQuery(query);
  if (!tokens.length) return () => false;
  return (name) =>
    tokens.every((token) => {
      const scored = scoreToken(token, name, "", null);
      return scored !== null && scored.score >= 50;
    });
}