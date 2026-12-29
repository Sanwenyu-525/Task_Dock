//! 枚举白名单、长度上限与小说 IPC DTO。

use super::*;

// ── 枚举白名单与长度上限 ─────────────────────────────────────────────

/// 人物状态（与前端下拉一致；未知值拒绝而非静默改写）。
pub const CHARACTER_STATUSES: &[&str] = &["unknown", "active", "missing", "dead"];
/// 人物在章节中的出现类型（固定白名单，世界观引用不使用）。
pub const APPEARANCE_TYPES: &[&str] = &["on_stage", "mentioned", "offscreen", "voice", "flashback"];
/// 默认出现类型：新建人物关联视为实际出场（与 v95 历史回填口径一致）。
pub const DEFAULT_APPEARANCE: &str = "on_stage";
/// 单条引用的排序上限：防止外部传入极端值破坏章节内顺序。
pub const MAX_REF_SORT_ORDER: i64 = 1_000_000;
/// 单次重排允许的成员上限：一组引用整体提交，超过这个量说明前端分组口径已失控。
pub const MAX_REF_GROUP: usize = 500;
/// 关系类型。
pub const RELATION_TYPES: &[&str] = &[
    "family",
    "friend",
    "enemy",
    "mentor",
    "lover",
    "colleague",
    "other",
];
/// 世界观设定类型。
pub const WORLDVIEW_KINDS: &[&str] = &["location", "faction", "event", "item", "ability", "custom"];
/// 引用实体类型。
pub const ENTITY_TYPES: &[&str] = &["character", "worldview"];

pub const MAX_NAME_CHARS: usize = 120;
pub const MAX_ALIASES_CHARS: usize = 500;
pub const MAX_LONG_TEXT_CHARS: usize = 4000;
pub const MAX_RELATION_DESC_CHARS: usize = 1000;
pub const MAX_REF_NOTE_CHARS: usize = 500;
pub const MAX_TAGS: usize = 20;
pub const MAX_TAG_CHARS: usize = 40;
/// 列表默认单页条数：前端未传 `limit` 时的口径。
pub const DEFAULT_LIST_LIMIT: u32 = 200;
/// 单页最大条数：超过则 clamp 到该值，避免一次把整本书读进内存。
pub const MAX_LIST_LIMIT: u32 = 500;

/// 归一化分页窗口：`None` → 默认 200；`0` → 只取统计、不取条目；
/// 其余值 clamp 到 1..=500；`offset` 缺省为 0。超界 offset 由 SQL 自然返回空行集，不报错。
pub fn normalize_list_window(limit: Option<u32>, offset: Option<u32>) -> (u32, u32) {
    let limit = match limit {
        Some(0) => 0,
        Some(value) => value.clamp(1, MAX_LIST_LIMIT),
        None => DEFAULT_LIST_LIMIT,
    };
    let offset = offset.unwrap_or(0);
    (limit, offset)
}

// ── 返回模型 ─────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharacter {
    pub revision: i64,
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub aliases: String,
    pub intro: String,
    pub appearance: String,
    pub background: String,
    pub motivation: String,
    pub faction: String,
    pub faction_entry_id: Option<String>,
    pub faction_entry_name: Option<String>,
    pub status: String,
    pub notes: String,
    pub tags: Vec<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharacterRelation {
    pub revision: i64,
    pub id: String,
    pub project_id: String,
    pub from_character_id: String,
    pub to_character_id: String,
    pub relation_type: String,
    pub description: String,
    pub from_name: String,
    pub to_name: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelWorldviewEntry {
    pub revision: i64,
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub name: String,
    pub description: String,
    pub tags: Vec<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelEntityRef {
    pub revision: i64,
    pub id: String,
    pub project_id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub entity_name: String,
    /// 世界观条目类型（location/faction/…）；人物引用为空串。
    /// 章节资料面板据此把世界观引用分到「地点」与「其他设定」。
    pub entity_kind: String,
    pub chapter_id: String,
    pub chapter_title: String,
    /// 章节所属卷名；未分卷为空串，由前端显示「未分卷」。
    pub volume_title: String,
    /// 人物出现类型；世界观引用为空串。
    pub appearance_type: String,
    /// 章节内资料顺序（章节 + entity_type 分组内）；语义见 `next_ref_sort_order`，
    /// 与下面的章节/卷顺序事实互不替代。
    pub sort_order: i64,
    pub note: String,
    pub created_at: String,
    /// 所属卷 ID；未分卷为 `None`。
    pub volume_id: Option<String>,
    /// 卷内顺序；未分卷为 `None`。
    pub volume_sort_order: Option<i64>,
    /// 卷创建时间；未分卷为 `None`。
    pub volume_created_at: Option<String>,
    /// 章节内顺序；章节被删/失效引用时为 `None`。
    pub chapter_sort_order: Option<i64>,
    /// 章节创建时间；章节被删/失效引用时为 `None`。
    pub chapter_created_at: Option<String>,
    /// 引用指向的章节是否仍然存在；章节被删/失效引用时为 `false`，不猜测补值。
    pub chapter_exists: bool,
    /// 当前目录是否可打开该章；合章保留的原稿仍存在但不是现行章节。
    pub chapter_available: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharactersList {
    pub characters: Vec<NovelCharacter>,
    /// 过滤后命中总数（分页前的条数）。
    pub total: u32,
    /// 本页实际采用的单页条数（已 clamp；`0` 表示只取统计）。
    pub limit: u32,
    pub offset: u32,
    /// 是否还有下一页：`offset + 本页条数 < total`。
    pub truncated: bool,
}

/// 最近编辑的一章（概览卡片的「继续写作」入口）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelLastChapter {
    pub chapter_id: String,
    pub title: String,
    /// 所属卷名；未分卷为空串。
    pub volume_title: String,
    pub word_count: i64,
    pub updated_at: String,
}

/// 小说项目概览统计（第三轮）：全部来自整表聚合，前端不再遍历章节正文。
///
/// `recent_chapters` / `recent_words` 的口径是「近 7 天内有保存的章节，及其当前字数」。
/// 本地没有按日字数增量历史，因此这两个字段**不等于**「近七天新写了多少字」，
/// 前端文案必须写「近 7 天更新」，不能把它当增量展示。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelOverviewStats {
    pub volumes: i64,
    pub chapters: i64,
    pub words: i64,
    pub characters: i64,
    pub locations: i64,
    pub worldviews: i64,
    pub recent_chapters: i64,
    pub recent_words: i64,
    pub last_chapter: Option<NovelLastChapter>,
    /// 全书目标字数；`None` 表示未设置（此时不展示完成率）。
    pub target_words: Option<i64>,
    pub target_updated_at: Option<String>,
    pub goal_revision: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharacterGot {
    pub character: NovelCharacter,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharacterSaved {
    pub character: NovelCharacter,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRelationsList {
    pub relations: Vec<NovelCharacterRelation>,
    /// Absent on the original, unpaged IPC response.
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub page: Option<NovelRelationPage>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NovelRelationPage {
    pub limit: u32,
    pub offset: u32,
    pub total: u32,
    pub has_more: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRelationSaved {
    pub relation: NovelCharacterRelation,
}

/// 世界观各类型条目计数（服务端 `GROUP BY kind` 聚合，整项目口径，不随关键词筛选变化）。
/// `includeKindCounts = false` 时返回零值结构，前端不需要判空。
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NovelWorldviewKindCounts {
    pub total: i64,
    pub location: i64,
    pub faction: i64,
    pub item: i64,
    pub ability: i64,
    pub event: i64,
    pub custom: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelWorldviewList {
    pub entries: Vec<NovelWorldviewEntry>,
    /// 该项目全部设定条目数（忽略类型/关键词筛选）—— 旧 `total` 语义，保持不变。
    pub total: i64,
    /// 经 kind/关键词过滤后的命中总数（分页前的条数）。
    pub filtered_total: i64,
    /// 本页实际采用的单页条数（已 clamp；`0` 表示只取统计）。
    pub limit: u32,
    pub offset: u32,
    /// 是否还有下一页：`offset + 本页条数 < filteredTotal`。
    pub truncated: bool,
    /// 各类型计数；`includeKindCounts = false` 时为零值结构。
    pub kind_counts: NovelWorldviewKindCounts,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelWorldviewGot {
    pub entry: NovelWorldviewEntry,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelWorldviewSaved {
    pub entry: NovelWorldviewEntry,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRefsList {
    pub refs: Vec<NovelEntityRef>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRefSaved {
    pub reference: NovelEntityRef,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelOk {
    pub ok: bool,
}
