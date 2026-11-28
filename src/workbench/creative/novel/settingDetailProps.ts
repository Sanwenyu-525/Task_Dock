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
//! 2. 可核对的派生只允许：`characters[].faction` 与条目 name 精确匹配（势力成员）、
//!    `relations` 中两端都是已列成员的人物关系、`refs`（章节引用）。
//! 3. `charactersLoaded === false` / `relationsLoaded === false` 表示**读取失败或未加载**：
//!    必须显示「暂未提供」或省略该区块，**不允许**显示「0 人 / 0 条」。
//! 4. 派生区块必须自带说明（例如「按人物档案『所属组织』精确匹配」），让人能判断口径。

import type { CreativeNoticeKind } from "../types";
import type {
  NovelCharacter,
  NovelCharacterRelation,
  NovelEntityRef,
  NovelWorldviewEntry,
} from "./types";

/** 设定详情视图统一入参。禁用 `any`，不得在视图内二次 invoke 反查同一份数据。 */
export interface SettingDetailProps {
  /** 当前选中条目（不可为 null：WorldviewPanel 只在有选中条目时分派）。 */
  entry: NovelWorldviewEntry;
  /**
   * 同项目全部世界观条目（六类混合，未经类型/关键词筛选）。
   * 仅用于「同类条目」等可核对展示；不得据此推断条目之间的关联。
   */
  entries: NovelWorldviewEntry[];
  /** 人物档案全量快照；`charactersLoaded=false` 时内容不可信。 */
  characters: NovelCharacter[];
  charactersLoaded: boolean;
  /** 人物关系全量快照；`relationsLoaded=false` 时内容不可信。 */
  relations: NovelCharacterRelation[];
  relationsLoaded: boolean;
  /**
   * 当前条目的章节引用（由本视图或 WorldviewPanel 内的 `RefSection` 回灌）。
   * 视图自己渲染 `RefSection` 时必须把 `onRefsChange` 传回去，保证其它区块同步。
   */
  refs: NovelEntityRef[];
  onRefsChange: (refs: NovelEntityRef[]) => void;
  projectId: string;
  /** 归档项目 = 只读：`onEdit` 不得渲染为可用按钮，写操作全部置灰。 */
  archived: boolean;
  /** 壳层统一提示通道（保存/解绑成功失败都走它，便于验收观察）。 */
  onNotice: (kind: CreativeNoticeKind, text: string) => void;
  /** 只读详情 → 编辑表单（表单仍由 WorldviewPanel 提供，视图不自己写表单）。 */
  onEdit: () => void;
}

/**
 * 势力/组织成员派生：`characters[].faction` 与条目名称**精确相等**（trim 后比较）。
 * 返回 `derived: false` 表示无法核对（人物档案未加载/无命中），调用方必须据此降级。
 */
export function deriveFactionMembers(
  entryName: string,
  characters: NovelCharacter[],
  charactersLoaded: boolean,
): { members: NovelCharacter[]; derived: boolean } {
  if (!charactersLoaded) return { members: [], derived: false };
  const target = entryName.trim();
  if (!target) return { members: [], derived: false };
  const members = characters.filter((item) => item.faction.trim() === target);
  return { members, derived: true };
}

/** 章节引用按章节去重后的条数（同一章多次引用只算一章，口径与 RefSection 一致）。 */
export function countRefChapters(refs: NovelEntityRef[]): number {
  const ids = new Set<string>();
  for (const ref of refs) if (ref.chapterId) ids.add(ref.chapterId);
  return ids.size;
}
