//! 设定详情视图共享契约（2026-11-27，第 7–10 张原型校准）。
//!
//! ## 归属
//! 本文件由**集成负责人**独占维护：四个详情视图（势力/组织、物品/道具、规则/能力、
//! 历史事件）只 `import type` 本文件，不得修改。`WorldviewPanel` 负责按 kind 分派并
//! 提供全部入参。
//!
//! ## 为什么需要这一层
//! 四个详情页共用同一份数据来源（`NovelWorldviewEntry` + 章节引用 + 人物档案 + 人物关系），
//! 若不先定契约，四条并行开发线会各自发明入参，集成期必然互相覆盖 `WorldviewPanel.tsx`。
//!
//! ## 数据诚实口径（硬规则，视图不得放宽）
//! 1. `entry` 只保证 name / description / tags —— 原型里的成员、持有记录、状态变化、
//!    等级、参与者、影响、星级、图集、组织架构等**本地无字段**，不得编造，也不得写入
//!    本地 state 假装已保存。
//! 2. 势力成员优先使用 `characters[].factionEntryId`；仅旧适配器缺字段时按已加载文字降级。
//!    章节关联使用 `refs`。**人物关系（relations）本轮不加载**：面板固定传空数组与
//!    `relationsLoaded=false`，视图不得消费 `relations`，也不得据此显示「0 条关系」。
//! 3. `charactersLoaded === false` / `relationsLoaded === false` 表示**读取失败或未加载**：
//!    必须显示「暂未提供」或省略该区块，**不允许**显示「0 人 / 0 条」。
//! 4. 关联区块必须说明稳定关联与旧版文字降级的区别，让人能判断口径。
//! 5. `entries` 只是当前 `entry.kind` 的**已加载窗口**（服务端按该 kind 过滤、单页 200），
//!    既不是全项目六类混合，也不保证同类全量；是否截断见 `entriesTruncated`，全量分母见
//!    `entriesTotal`。缺失这两个字段时按「未提供」降级，不得把 `entries.length` 当全量。

import type { CreativeNoticeKind } from "../types";
import type {
  NovelCharacter,
  NovelCharacterRelation,
  NovelEntityRef,
  NovelWorldviewEntry,
} from "./types";
import { refChapterLabel } from "./chapterLabels";

/** 设定详情视图统一入参。禁用 `any`，不得在视图内二次 invoke 反查同一份数据。 */
export interface SettingDetailProps {
  /** 当前选中条目（不可为 null：WorldviewPanel 只在有选中条目时分派）。 */
  entry: NovelWorldviewEntry;
  /**
   * 当前条目同 kind 的已加载窗口（服务端按 `entry.kind` 过滤、单页 200，不含全量保证）。
   * 仅用于「同类条目」等可核对展示；不得据此推断条目之间的关联。
   * 全量分母见 `entriesTotal`，是否截断见 `entriesTruncated`。
   */
  entries: NovelWorldviewEntry[];
  /**
   * 同类条目服务端过滤后全量总数（`novel_worldview_list.filteredTotal`）。
   * 缺失 = 未提供：同类区块只能按「已加载」口径说明，禁止把 `entries.length` 当全部，也不显示 0。
   */
  entriesTotal?: number;
  /** 后端标明同类条目仍有未加载条目（>limit）。 */
  entriesTruncated?: boolean;
  /** 人物档案快照（仅 faction 详情按势力精确过滤后返回）；`charactersLoaded=false` 时内容不可信。 */
  characters: NovelCharacter[];
  charactersLoaded: boolean;
  /**
   * 后端给出的人物过滤后总数（`novel_character_list.total`，势力口径 = 该势力匹配后全量）。
   * 缺失 = 未提供：势力成员等区块只能按「已加载」口径说明，禁止把 `characters.length` 当全部。
   */
  charactersTotal?: number;
  /** 后端标明人物列表仍有未加载条目（>limit）。 */
  charactersTruncated?: boolean;
  charactersLoadingMore?: boolean;
  charactersMoreError?: string | null;
  onLoadMoreCharacters?: () => void;
  /**
   * 人物关系：**本轮不加载**，面板固定传 `[]` 与 `relationsLoaded=false`。
   * 视图不得消费本字段派生关系节点；`relationsLoaded=false` 时必须按「暂未提供」处理，
   * 不允许显示「0 条关系」。
   */
  relations: NovelCharacterRelation[];
  relationsLoaded: boolean;
  /**
   * 当前条目的章节引用（由本视图或 WorldviewPanel 内的 `RefSection` 回灌）。
   * 视图自己渲染 `RefSection` 时必须把 `onRefsChange` 传回去，保证其它区块同步。
   */
  refs: NovelEntityRef[];
  onRefsChange: (refs: NovelEntityRef[]) => void;
  onOpenChapter?: (chapterId: string) => void;
  projectId: string;
  /** 归档项目 = 只读：`onEdit` 不得渲染为可用按钮，写操作全部置灰。 */
  archived: boolean;
  /** 壳层统一提示通道（保存/解绑成功失败都走它，便于验收观察）。 */
  onNotice: (kind: CreativeNoticeKind, text: string) => void;
  /** 只读详情 → 编辑表单（表单仍由 WorldviewPanel 提供，视图不自己写表单）。 */
  onEdit: () => void;
}

/**
 * 势力成员使用稳定 ID。新契约 null 明确未关联，不能用文字猜测；
 * 旧版缺字段时只保留已加载范围内的文字匹配，并显式标记 legacy。
 */
export function deriveFactionMembers(
  entry: Pick<NovelWorldviewEntry, "id" | "name" | "projectId">,
  characters: NovelCharacter[],
  charactersLoaded: boolean,
): { members: NovelCharacter[]; derived: boolean; legacy: boolean } {
  if (!charactersLoaded) return { members: [], derived: false, legacy: false };
  const scoped = characters.filter((item) => item.projectId === entry.projectId);
  const legacy = scoped.some((item) => item.factionEntryId === undefined);
  const members = scoped.filter((item) => item.factionEntryId === undefined
    ? Boolean(entry.name.trim()) && item.faction.trim() === entry.name.trim()
    : item.factionEntryId === entry.id);
  return { members, derived: true, legacy };
}

/** 章节引用按章节去重后的条数（同一章多次引用只算一章，口径与 RefSection 一致）。 */
export function countRefChapters(refs: NovelEntityRef[]): number {
  const ids = new Set<string>();
  for (const ref of refs) if (ref.chapterId) ids.add(ref.chapterId);
  return ids.size;
}

// ── 全书顺序（2026-11-28，P1-A 根因修复）────────────────────────────────
//
// **为什么需要这一层**：`NovelEntityRef.sortOrder` 是「章节内资料顺序」——后端
// `next_ref_sort_order` 按「章节 + entity_type（worldview 再按 kind）」分组计数。
// 把它当全书章节先后用会得到完全错误的「首次出现 / 章节区间」：
// 第 1 章资料内部 8、第 2 章内部 2 时，视图会认为第 2 章更早。
//
// 因此顺序只能由后端投影的**真事实**推导：卷序（`volumeSortOrder`）→ 章序
// （`chapterSortOrder`）→ 创建时间 tie-break → id 稳定 tie-break。`sortOrder`
// 仅用于同一章内部的资料排序（例如同章多引用谁先谁后）。
//
// 数据诚实口径：`chapterExists === false`（章节已删/引用悬空）或章序缺失时，
// **顺序不可判定**，一律降级为「列章节标题、不渲染区间」，绝不猜。

const UNKNOWN_ORDER = Number.MAX_SAFE_INTEGER;

function numOrUnknown(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : UNKNOWN_ORDER;
}

function str(value: string | null | undefined): string {
  return typeof value === "string" ? value : "";
}

/** 该引用的「全书第几章」是否可判定。章节不存在或缺章序一律视为不可判定。 */
export function isRefOrderKnown(ref: NovelEntityRef): boolean {
  if (ref.chapterExists === false) return false;
  return typeof ref.chapterSortOrder === "number" && Number.isFinite(ref.chapterSortOrder);
}

/** 卷排序键：未分卷 / 缺卷序一律排在所有卷之后（与正文树口径一致）。 */
function volumeRank(ref: NovelEntityRef): number {
  if (!ref.volumeId) return UNKNOWN_ORDER;
  return numOrUnknown(ref.volumeSortOrder);
}

/** 全书顺序比较器。不做本地化比较（章序是数字，不是标题字面）。 */
function compareRefStoryOrder(a: NovelEntityRef, b: NovelEntityRef): number {
  const knownA = isRefOrderKnown(a);
  const knownB = isRefOrderKnown(b);
  if (knownA !== knownB) return knownA ? -1 : 1;

  const va = volumeRank(a);
  const vb = volumeRank(b);
  if (va !== vb) return va - vb;

  // 同卷序但不同卷：用卷创建时间 / 卷 id 稳定区分，避免两条不同卷被视作同序。
  if (str(a.volumeId) !== str(b.volumeId)) {
    const ca = str(a.volumeCreatedAt);
    const cb = str(b.volumeCreatedAt);
    if (ca !== cb) return ca < cb ? -1 : 1;
    return str(a.volumeId) < str(b.volumeId) ? -1 : 1;
  }

  const cha = numOrUnknown(a.chapterSortOrder);
  const chb = numOrUnknown(b.chapterSortOrder);
  if (cha !== chb) return cha - chb;

  const ta = str(a.chapterCreatedAt);
  const tb = str(b.chapterCreatedAt);
  if (ta !== tb) return ta < tb ? -1 : 1;

  if (str(a.chapterId) !== str(b.chapterId)) {
    return str(a.chapterId) < str(b.chapterId) ? -1 : 1;
  }

  // 到这里已可确认是同一章：才允许用引用内部资料序。
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (str(a.createdAt) !== str(b.createdAt)) return str(a.createdAt) < str(b.createdAt) ? -1 : 1;
  return str(a.id) < str(b.id) ? -1 : 1;
}

/** 按全书顺序返回副本（不修改入参）。不可判定顺序的引用排在最后。 */
export function sortRefsForStoryOrder(refs: readonly NovelEntityRef[]): NovelEntityRef[] {
  return [...refs].sort(compareRefStoryOrder);
}

/** 按章节去重后的一组引用（同一章多条引用只算一章）。 */
export interface ChapterRefGroup {
  key: string;
  chapterId: string;
  chapterTitle: string;
  volumeTitle: string;
  /** 组内按资料序最早的备注（第一条非空备注）。 */
  note: string;
  refs: NovelEntityRef[];
  /** 该章在全书中的位置是否可判定。 */
  orderKnown: boolean;
  /** 该章展示标签（`卷名 / 章名`）。 */
  label: string;
}

function refGroupKey(ref: NovelEntityRef): string {
  if (ref.chapterId) return ref.chapterId;
  // 章节 id 缺失（旧 mock / 悬空引用）：用卷名+章名做展示去重键，序仍不可判定。
  return `title:${str(ref.volumeTitle)}::${str(ref.chapterTitle)}`;
}

/**
 * 章节去重 + 全书顺序排序。
 *
 * 排序口径：先按组内最早一条引用的全书顺序给组排序；无法判定顺序的组排最后。
 * 组内 `refs` 按 `sortOrder`（同章资料序）升序。
 */
export function orderedChapterList(refs: readonly NovelEntityRef[]): ChapterRefGroup[] {
  const map = new Map<string, ChapterRefGroup>();
  for (const ref of refs) {
    const key = refGroupKey(ref);
    const existing = map.get(key);
    if (existing) {
      existing.refs.push(ref);
      if (!existing.note && ref.note) existing.note = ref.note;
      // 组顺序以组内最早（全书序）的一条为准；不可判定的组保持不可判定。
      existing.orderKnown = existing.orderKnown && isRefOrderKnown(ref);
      continue;
    }
    map.set(key, {
      key,
      chapterId: ref.chapterId,
      chapterTitle: ref.chapterTitle,
      volumeTitle: ref.volumeTitle,
      note: ref.note,
      refs: [ref],
      orderKnown: isRefOrderKnown(ref),
      label: refChapterLabel(ref),
    });
  }
  const groups = [...map.values()];
  for (const group of groups) {
    group.refs.sort(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        str(a.createdAt).localeCompare(str(b.createdAt)) ||
        str(a.id).localeCompare(str(b.id)),
    );
    // 组代表：组内全书序最早的一条（用于跨组比较）。
    group.orderKnown = group.refs.every(isRefOrderKnown) ? group.orderKnown : false;
  }
  // 用组内最早一条代表组，整体排序：可判定在前、按全书序，不可判定在后（按章名稳定）。
  const representatives = new Map<string, NovelEntityRef>();
  for (const group of groups) {
    representatives.set(group.key, sortRefsForStoryOrder(group.refs)[0]);
  }
  return groups.sort((a, b) =>
    compareRefStoryOrder(representatives.get(a.key)!, representatives.get(b.key)!),
  );
}

/** 首次出现：只有**全部**引用顺序都可判定时才给出，否则返回 null（"暂未提供"）。 */
export function firstRef(refs: readonly NovelEntityRef[]): NovelEntityRef | null {
  if (refs.length === 0) return null;
  if (!refs.every(isRefOrderKnown)) return null;
  return sortRefsForStoryOrder(refs)[0];
}

/** 章节呈现范围：可由 refs 真实派生；与「故事发生时间」无关。 */
export interface ChapterRange {
  /** none = 无引用；single = 单章；range = 可判定首尾区间；list = 顺序不可判定，仅列章节。 */
  kind: "none" | "single" | "range" | "list";
  label: string;
  groups: ChapterRefGroup[];
}

/**
 * 章节区间派生。
 *
 * - 无引用 → `none`（调用方写「暂未提供」，不写「0 章」）；
 * - 单章 → `single`；
 * - 所有章节顺序可判定 → `range`（`首 ~ 尾`）；
 * - 存在不可判定顺序（章节已删/缺章序）→ `list`（章节标题用「、」连接，**不渲染区间**）。
 */
export function deriveChapterRange(refs: readonly NovelEntityRef[]): ChapterRange {
  const groups = orderedChapterList(refs);
  if (groups.length === 0) return { kind: "none", label: "", groups };
  if (groups.length === 1) return { kind: "single", label: groups[0].label, groups };
  if (!groups.every((group) => group.orderKnown)) {
    return { kind: "list", label: groups.map((group) => group.label).join("、"), groups };
  }
  return { kind: "range", label: `${groups[0].label} ~ ${groups[groups.length - 1].label}`, groups };
}

