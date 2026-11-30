//! 小说工作空间专业后端（B2，2026-11-16）：人物档案 / 人物关系 / 世界观设定 / 章节引用。
//!
//! ## 归属
//! 本文件由**小说线**独占编写；`commands/mod.rs` 的声明、`db/mod.rs` 的迁移登记、
//! `lib.rs` 的命令注册、`backup.rs` 的备份登记全部由集成负责人完成，本文件不得修改它们。
//!
//! ## 约定
//! - 迁移 DDL 写在本文件的 `MIGRATION_59` 常量里，已由集成负责人在 MIGRATIONS 末尾引用；
//!   修改 SQL 等于修改 v59 迁移，**只能在集成完成前**进行。
//! - 命令命名前缀 `novel_`，形参见 `project_workspace.rs`（`*_impl(db, ...)` + 薄 `#[tauri::command]`）。
//! - 所有写入必须经 `ensure_novel_project` 等价门禁：`kind = novel` 且 `status = active`；
//!   读取允许归档项目（归档 = 只读）。
//! - 本文件不得删除或改写既有卷/章表结构（v58 已发布，不可改）。

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

/// v59（小说 B2）：人物档案 / 人物关系 / 世界观设定 / 章节引用。
///
/// 四张表均带 `project_id` 级联外键；`novel_entity_refs.entity_id` 为多态引用
/// （character / worldview），由命令层校验归属，删除主实体时在事务内显式清理引用行。
pub const MIGRATION_59: (i64, &'static str) = (
    59,
    r#"
-- 人物档案：姓名 / 别名 / 简介 / 外貌性格 / 背景经历 / 目标动机 / 阵营身份组织 /
-- 人物状态 / 备注 / 自定义标签；标签以 JSON 数组文本存储，类型与名称列可查询筛选。
CREATE TABLE novel_characters (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '',
  intro TEXT NOT NULL DEFAULT '',
  appearance TEXT NOT NULL DEFAULT '',
  background TEXT NOT NULL DEFAULT '',
  motivation TEXT NOT NULL DEFAULT '',
  faction TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unknown',
  notes TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_novel_characters_project
  ON novel_characters(project_id, sort_order, created_at);
CREATE INDEX idx_novel_characters_name
  ON novel_characters(project_id, name);

-- 人物关系：有向记录（A → B），双向可查由读侧同时匹配 from/to；
-- 同一项目内同一对人物 + 同一关系类型只保留一条。
CREATE TABLE novel_character_relations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  from_character_id TEXT NOT NULL REFERENCES novel_characters(id) ON DELETE CASCADE,
  to_character_id TEXT NOT NULL REFERENCES novel_characters(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (from_character_id <> to_character_id)
);
CREATE INDEX idx_novel_rel_from
  ON novel_character_relations(project_id, from_character_id);
CREATE INDEX idx_novel_rel_to
  ON novel_character_relations(project_id, to_character_id);
CREATE UNIQUE INDEX uq_novel_rel_pair
  ON novel_character_relations(project_id, from_character_id, to_character_id, relation_type);

-- 世界观设定：地点 / 国家组织势力 / 历史事件 / 物品道具 / 能力规则体系 / 自定义；
-- 类型、名称、标签列独立建列，禁止把全部设定塞进一个不可检索的大 JSON。
CREATE TABLE novel_worldview_entries (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_novel_worldview_project
  ON novel_worldview_entries(project_id, kind, sort_order, created_at);
CREATE INDEX idx_novel_worldview_name
  ON novel_worldview_entries(project_id, name);

-- 章节引用：人物 / 设定 关联到真实 novel_chapters；解绑只删引用行，
-- 不删除人物、设定或章节。entity_id 多态，归属由命令层校验。
CREATE TABLE novel_entity_refs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('character', 'worldview')),
  entity_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL REFERENCES novel_chapters(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, entity_type, entity_id, chapter_id)
);
CREATE INDEX idx_novel_refs_entity
  ON novel_entity_refs(project_id, entity_type, entity_id);
CREATE INDEX idx_novel_refs_chapter
  ON novel_entity_refs(chapter_id);
"#,
);

/// v95（小说章节资料，2026-11-23）：`novel_entity_refs` 追加出现类型与章节内排序。
///
/// 为什么仍用同一张表：人物/设定 → 章节的关联只有一份事实（多态引用），
/// 出现类型与排序是「这条关联」的属性，不是人物档案属性；再建一张
/// `novel_chapter_characters` 会与唯一约束重复，且删除/备份要维护两套级联。
///
/// 兼容性：
/// - 纯追加列，不重建表、不改已发布迁移 v59；
/// - 历史人物引用由列默认值回填为 `on_stage`（实际出场），世界观引用显式回填为空串
///   （世界观不参与人物出现类型，CHECK 白名单显式接受空串）；
/// - 唯一约束 `(project_id, entity_type, entity_id, chapter_id)` 保持不变。
pub const MIGRATION_95: (i64, &'static str) = (
    95,
    r#"
-- 人物在章节中的出现类型：实际出场 / 仅提及 / 画外 / 声音通讯 / 回忆闪回。
-- 世界观引用不使用该列，保留空串，因此白名单包含 ''。
ALTER TABLE novel_entity_refs ADD COLUMN appearance_type TEXT NOT NULL DEFAULT 'on_stage'
  CHECK (appearance_type IN ('', 'on_stage', 'mentioned', 'offscreen', 'voice', 'flashback'));
-- 章节内排序：同一章节内按资料组（人物 / 地点 / 其他设定）升序展示。
ALTER TABLE novel_entity_refs ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

UPDATE novel_entity_refs SET appearance_type = '' WHERE entity_type = 'worldview';

CREATE INDEX idx_novel_refs_chapter_order
  ON novel_entity_refs(chapter_id, entity_type, sort_order, created_at);
"#,
);

/// v97：小说项目级设置（第三轮概览升级）。
///
/// 目前只有「全书目标字数」一个字段，但语义上它属于**整本书**：既不属于某一卷、
/// 也不属于某一章，更不能寄生在章节引用或世界观条目上。放进独立表而不是塞进
/// `workspace_projects`，是为了不把小说专属字段扩散到所有项目类型。
///
/// 空表（或 `target_words = 0` 被清除）表示「未设置目标」，此时概览只显示总字数，
/// 不显示完成率——避免用 0 目标算出一个虚假的 100%。
pub const MIGRATION_97: (i64, &'static str) = (
    97,
    r#"
CREATE TABLE IF NOT EXISTS novel_project_settings (
    project_id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    target_words INTEGER NOT NULL DEFAULT 0 CHECK (target_words >= 0 AND target_words <= 50000000),
    updated_at TEXT NOT NULL
);
"#,
);

// ── 枚举白名单与长度上限 ─────────────────────────────────────────────

/// 人物状态（与前端下拉一致；未知值拒绝而非静默改写）。
pub const CHARACTER_STATUSES: &[&str] = &["unknown", "active", "missing", "dead"];
/// 人物在章节中的出现类型（固定白名单，世界观引用不使用）。
pub const APPEARANCE_TYPES: &[&str] = &[
    "on_stage",
    "mentioned",
    "offscreen",
    "voice",
    "flashback",
];
/// 默认出现类型：新建人物关联视为实际出场（与 v95 历史回填口径一致）。
const DEFAULT_APPEARANCE: &str = "on_stage";
/// 单条引用的排序上限：防止外部传入极端值破坏章节内顺序。
const MAX_REF_SORT_ORDER: i64 = 1_000_000;
/// 单次重排允许的成员上限：一组引用整体提交，超过这个量说明前端分组口径已失控。
const MAX_REF_GROUP: usize = 500;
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
pub const WORLDVIEW_KINDS: &[&str] = &[
    "location",
    "faction",
    "event",
    "item",
    "ability",
    "custom",
];
/// 引用实体类型。
pub const ENTITY_TYPES: &[&str] = &["character", "worldview"];

const MAX_NAME_CHARS: usize = 120;
const MAX_ALIASES_CHARS: usize = 500;
const MAX_LONG_TEXT_CHARS: usize = 4000;
const MAX_RELATION_DESC_CHARS: usize = 1000;
const MAX_REF_NOTE_CHARS: usize = 500;
const MAX_TAGS: usize = 20;
const MAX_TAG_CHARS: usize = 40;
/// 列表默认单页条数：前端未传 `limit` 时的口径。
const DEFAULT_LIST_LIMIT: u32 = 200;
/// 单页最大条数：超过则 clamp 到该值，避免一次把整本书读进内存。
const MAX_LIST_LIMIT: u32 = 500;

/// 归一化分页窗口：`None` → 默认 200；`0` → 只取统计、不取条目；
/// 其余值 clamp 到 1..=500；`offset` 缺省为 0。超界 offset 由 SQL 自然返回空行集，不报错。
fn normalize_list_window(limit: Option<u32>, offset: Option<u32>) -> (u32, u32) {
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
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub aliases: String,
    pub intro: String,
    pub appearance: String,
    pub background: String,
    pub motivation: String,
    pub faction: String,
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

// ── 门禁与校验 ──────────────────────────────────────────────────────

/// 小说专业命令统一类型/状态门禁（与 `project_workspace.rs::ensure_novel_project` 同语义，
/// 按契约在本文件内本地复制，不依赖他模块私有函数）：
/// - 只有 `kind = novel` 的项目可读写人物/世界观/引用；
/// - `require_active` 为 true 时（所有写入）还要求 `status = active`；
///   读取允许归档项目，保证归档后数据仍可查看。
fn ensure_novel_project(conn: &Connection, project_id: &str, require_active: bool) -> AppResult<()> {
    let (kind, status): (String, String) = conn
        .query_row(
            "SELECT kind, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("工作空间项目不存在".to_string()))?;
    if kind != "novel" {
        return Err(AppError::Validation(
            "该操作仅对小说项目开放".to_string(),
        ));
    }
    if require_active && status != "active" {
        return Err(AppError::Validation(
            "项目已归档，人物与世界观只读；恢复为进行中后才能修改".to_string(),
        ));
    }
    Ok(())
}

fn validate_text(
    value: &str,
    field: &str,
    max_chars: usize,
    allow_empty: bool,
) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() && !allow_empty {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{field}超过 {max_chars} 字符"
        )));
    }
    if value.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{field}含非法控制字符")));
    }
    Ok(value.to_string())
}

fn validate_enum(value: &str, field: &str, whitelist: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if !whitelist.contains(&value) {
        return Err(AppError::Validation(format!("{field}取值非法")));
    }
    Ok(value.to_string())
}

/// 校验并归一化标签：去空白、去重、限数量与长度；存储为 JSON 数组文本。
fn normalize_tags(tags: Vec<String>) -> AppResult<String> {
    let mut seen: Vec<String> = Vec::new();
    for raw in tags {
        let tag = raw.trim().to_string();
        if tag.is_empty() {
            continue;
        }
        if tag.chars().count() > MAX_TAG_CHARS {
            return Err(AppError::Validation(format!(
                "单个标签超过 {MAX_TAG_CHARS} 字符"
            )));
        }
        if tag.chars().any(|c| c.is_control()) {
            return Err(AppError::Validation("标签含非法控制字符".into()));
        }
        if !seen.contains(&tag) {
            seen.push(tag);
        }
    }
    if seen.len() > MAX_TAGS {
        return Err(AppError::Validation(format!(
            "标签最多 {MAX_TAGS} 个"
        )));
    }
    Ok(serde_json::to_string(&seen)?)
}

fn parse_tags(stored: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(stored)
        .unwrap_or_default()
        .into_iter()
        .filter(|t| !t.is_empty())
        .collect()
}

fn owner_of_character(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM novel_characters WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("人物不存在或已被删除".into()))
}

fn owner_of_worldview(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM novel_worldview_entries WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("设定不存在或已被删除".into()))
}

fn owner_of_chapter(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM novel_chapters WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

fn next_sort_order(conn: &Connection, table: &str, project_id: &str) -> AppResult<i64> {
    // 表名由本文件内部固定传入，不接受外部拼接。
    let max: i64 = conn.query_row(
        &format!("SELECT COALESCE(MAX(sort_order), -1) FROM {table} WHERE project_id = ?1"),
        params![project_id],
        |row| row.get(0),
    )?;
    Ok(max.saturating_add(1))
}

// ── 人物档案 ─────────────────────────────────────────────────────────

fn row_to_character(row: &rusqlite::Row) -> rusqlite::Result<NovelCharacter> {
    let tags: String = row.get("tags")?;
    Ok(NovelCharacter {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        name: row.get("name")?,
        aliases: row.get("aliases")?,
        intro: row.get("intro")?,
        appearance: row.get("appearance")?,
        background: row.get("background")?,
        motivation: row.get("motivation")?,
        faction: row.get("faction")?,
        status: row.get("status")?,
        notes: row.get("notes")?,
        tags: parse_tags(&tags),
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

const CHARACTER_SELECT: &str = "
    SELECT id, project_id, name, aliases, intro, appearance, background, motivation,
           faction, status, notes, tags, sort_order, created_at, updated_at
    FROM novel_characters";

fn like_pattern(raw: &str) -> String {
    let escaped = raw
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}


/// 人物列表「最近编辑」排序：`updated_at` 倒序；缺更新时间时由 `created_at DESC, id` 兜底稳定排序。
const CHARACTER_UPDATED_ORDER: &str = "ORDER BY updated_at DESC, created_at DESC, id";

/// 解析列表排序口径：`"updated"` 走最近编辑倒序，其余（含空串/未知值）回退手工顺序。
fn resolve_list_order(order: Option<&str>, manual: &'static str, updated: &'static str) -> &'static str {
    match order.map(str::trim).filter(|value| !value.is_empty()) {
        Some("updated") => updated,
        _ => manual,
    }
}

pub fn novel_character_list_impl(
    db: &Db,
    project_id: &str,
    query: Option<&str>,
    faction: Option<&str>,
    order: Option<&str>,
    window: (u32, u32),
) -> AppResult<NovelCharactersList> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let (limit, offset) = normalize_list_window(Some(window.0), Some(window.1));
        let window = (limit, offset);
        let (sql, values) = novel_character_query(project_id, query, faction);
        let order_sql = resolve_list_order(order, NOVEL_MASTER_LIST_ORDER, CHARACTER_UPDATED_ORDER);
        let (characters, total) =
            novel_list_page(conn, &sql, order_sql, &values, window, row_to_character)?;
        let truncated = (offset + characters.len() as u32) < total;
        Ok(NovelCharactersList {
            characters,
            total,
            limit,
            offset,
            truncated,
        })
    })
}

/// 旧签名兼容入口：默认窗口、不过滤 faction、manual 排序，仅返回条目向量。
/// 新代码请走 [`novel_character_list_impl`] 的分页口径。
pub fn novel_character_list_vec_impl(
    db: &Db,
    project_id: &str,
    query: Option<&str>,
) -> AppResult<Vec<NovelCharacter>> {
    Ok(novel_character_list_impl(
        db,
        project_id,
        query,
        None,
        None,
        (DEFAULT_LIST_LIMIT, 0),
    )?
    .characters)
}

const NOVEL_MASTER_LIST_ORDER: &str = "ORDER BY sort_order, created_at, id";

fn novel_list_rows<T>(
    conn: &Connection,
    sql: &str,
    values: &[String],
    map_row: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> AppResult<Vec<T>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params_from_iter(values), map_row)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn novel_list_page<T>(
    conn: &Connection,
    sql: &str,
    order: &str,
    values: &[String],
    window: (u32, u32),
    map_row: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> AppResult<(Vec<T>, u32)> {
    let (limit, offset) = window;
    let total = conn.query_row(
        &format!("SELECT COUNT(*) FROM ({sql})"),
        params_from_iter(values),
        |row| row.get(0),
    )?;
    let rows = novel_list_rows(
        conn,
        &format!("{sql} {order} LIMIT {limit} OFFSET {offset}"),
        values,
        map_row,
    )?;
    Ok((rows, total))
}

fn novel_character_query(
    project_id: &str,
    query: Option<&str>,
    faction: Option<&str>,
) -> (String, Vec<String>) {
    let mut sql = format!("{CHARACTER_SELECT} WHERE project_id = ?1");
    let mut values = vec![project_id.to_string()];
    // 阵营/组织精确相等匹配（`=`，非 LIKE）；trim 后为空串视为不过滤。
    if let Some(faction) = faction.map(str::trim).filter(|value| !value.is_empty()) {
        values.push(faction.to_string());
        let idx = values.len();
        sql.push_str(&format!(" AND faction = ?{idx}"));
    }
    if let Some(keyword) = query.map(str::trim).filter(|value| !value.is_empty()) {
        values.push(like_pattern(keyword));
        let idx = values.len();
        sql.push_str(&format!(
            " AND (name LIKE ?{idx} ESCAPE '\\' OR aliases LIKE ?{idx} ESCAPE '\\' OR tags LIKE ?{idx} ESCAPE '\\')"
        ));
    }
    (sql, values)
}

pub(crate) fn novel_character_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    query: Option<&str>,
    window: (u32, u32),
) -> AppResult<(Vec<NovelCharacter>, u32)> {
    let (sql, values) = novel_character_query(project_id, query, None);
    novel_list_page(conn, &sql, NOVEL_MASTER_LIST_ORDER, &values, window, row_to_character)
}

pub fn novel_character_get_impl(db: &Db, id: &str) -> AppResult<NovelCharacter> {
    db.with_read(|conn| {
        let project_id = owner_of_character(conn, id)?;
        ensure_novel_project(conn, &project_id, false)?;
        conn.query_row(
            &format!("{CHARACTER_SELECT} WHERE id = ?1"),
            params![id],
            row_to_character,
        )
        .map_err(AppError::from)
    })
}

/// Agent 读取限定项目，跨项目 ID 与不存在的 ID 使用相同查询结果。
pub(crate) fn novel_character_get_in_project(
    conn: &Connection, project_id: &str, id: &str,
) -> AppResult<NovelCharacter> {
    conn.query_row(
        &format!("{CHARACTER_SELECT} WHERE project_id = ?1 AND id = ?2"),
        params![project_id, id], row_to_character,
    ).optional()?.ok_or_else(|| AppError::NotFound("资源不存在".into()))
}

#[allow(clippy::too_many_arguments)]
pub fn novel_character_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    name: String,
    aliases: String,
    intro: String,
    appearance: String,
    background: String,
    motivation: String,
    faction: String,
    status: String,
    notes: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelCharacter> {
    db.with_transaction(|conn| {
        let before = id.as_deref().filter(|id| !id.trim().is_empty()).map(|id| {
            conn.query_row(
                "SELECT updated_at FROM novel_characters WHERE id = ?1",
                params![id.trim()], |row| row.get::<_, String>(0),
            ).optional()
        }).transpose()?.flatten().unwrap_or_default();
        let saved = novel_character_save_in_conn(
            conn, id, project_id, name, aliases, intro, appearance, background,
            motivation, faction, status, notes, tags, sort_order,
        )?;
        crate::agent_access::domains::revision::note_ui_write(
            conn, "novel.character", &saved.id, &before, &saved.updated_at,
        )?;
        Ok(saved)
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn novel_character_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    name: String,
    aliases: String,
    intro: String,
    appearance: String,
    background: String,
    motivation: String,
    faction: String,
    status: String,
    notes: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelCharacter> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let name = validate_text(&name, "人物姓名", MAX_NAME_CHARS, false)?;
    let aliases = validate_text(&aliases, "别名", MAX_ALIASES_CHARS, true)?;
    let intro = validate_text(&intro, "简介", MAX_LONG_TEXT_CHARS, true)?;
    let appearance = validate_text(&appearance, "外貌与性格", MAX_LONG_TEXT_CHARS, true)?;
    let background = validate_text(&background, "背景经历", MAX_LONG_TEXT_CHARS, true)?;
    let motivation = validate_text(&motivation, "目标与动机", MAX_LONG_TEXT_CHARS, true)?;
    let faction = validate_text(&faction, "阵营/身份/组织", MAX_LONG_TEXT_CHARS, true)?;
    let notes = validate_text(&notes, "备注", MAX_LONG_TEXT_CHARS, true)?;
    let status = validate_enum(&status, "人物状态", CHARACTER_STATUSES)?;
    let tags_json = normalize_tags(tags)?;
    let id = id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let saved_id = (|| {
        ensure_novel_project(conn, &project_id, true)?;
        let now = now_iso();
        match id {
            None => {
                let order = match sort_order {
                    Some(value) => value,
                    None => next_sort_order(conn, "novel_characters", &project_id)?,
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_characters
                     (id, project_id, name, aliases, intro, appearance, background, motivation,
                      faction, status, notes, tags, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
                    params![
                        id, project_id, name, aliases, intro, appearance, background, motivation,
                        faction, status, notes, tags_json, order, now
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM novel_characters WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(owner) = existing else {
                    return Err(AppError::NotFound("人物不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("人物不属于当前项目".into()));
                }
                let order = match sort_order {
                    Some(value) => value,
                    None => conn.query_row(
                        "SELECT sort_order FROM novel_characters WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )?,
                };
                conn.execute(
                    "UPDATE novel_characters
                     SET name = ?2, aliases = ?3, intro = ?4, appearance = ?5, background = ?6,
                         motivation = ?7, faction = ?8, status = ?9, notes = ?10, tags = ?11,
                         sort_order = ?12, updated_at = ?13
                     WHERE id = ?1 AND project_id = ?14",
                    params![
                        id, name, aliases, intro, appearance, background, motivation, faction,
                        status, notes, tags_json, order, now, project_id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })()?;

    conn.query_row(
        &format!("{CHARACTER_SELECT} WHERE id = ?1"),
        params![saved_id],
        row_to_character,
    )
    .map_err(AppError::from)
}
pub fn novel_character_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project_id = owner_of_character(conn, id)?;
        ensure_novel_project(conn, &project_id, true)?;
        // 关联清理分三类，避免误删证据或遗漏残留：
        // - 显式清理（多态 entity_id 无外键，不会级联）：人物关系、章节出场引用、
        //   时间线事件参与、场景出场；均按 project_id 限定，先于主行删除。
        // - 外键级联：`novel_character_arcs` 经复合外键 ON DELETE CASCADE 自动清理，
        //   这里不重复删除。
        // - 故意保留：`novel_story_thread_links` 是弱引用，目标删除后保留行作为证据，
        //   由剧情线快照标记 invalid 并给出提醒，不静默丢证据。
        conn.execute(
            "DELETE FROM novel_character_relations
             WHERE from_character_id = ?1 OR to_character_id = ?1",
            params![id],
        )?;
        conn.execute(
            "DELETE FROM novel_entity_refs
             WHERE entity_type = 'character' AND entity_id = ?1",
            params![id],
        )?;
        conn.execute(
            "DELETE FROM novel_timeline_event_links
             WHERE project_id = ?2 AND entity_type = 'character' AND entity_id = ?1",
            params![id, project_id],
        )?;
        conn.execute(
            "DELETE FROM novel_scene_links
             WHERE project_id = ?2 AND entity_type = 'character' AND entity_id = ?1",
            params![id, project_id],
        )?;
        conn.execute("DELETE FROM novel_characters WHERE id = ?1", params![id])?;
        Ok(())
    })
}

// ── 人物关系 ─────────────────────────────────────────────────────────

fn row_to_relation(
    conn: &Connection,
    row: &rusqlite::Row,
) -> rusqlite::Result<NovelCharacterRelation> {
    let from_id: String = row.get("from_character_id")?;
    let to_id: String = row.get("to_character_id")?;
    let from_name: String = conn
        .query_row(
            "SELECT name FROM novel_characters WHERE id = ?1",
            params![from_id],
            |r| r.get(0),
        )
        .unwrap_or_default();
    let to_name: String = conn
        .query_row(
            "SELECT name FROM novel_characters WHERE id = ?1",
            params![to_id],
            |r| r.get(0),
        )
        .unwrap_or_default();
    Ok(NovelCharacterRelation {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        from_character_id: from_id,
        to_character_id: to_id,
        relation_type: row.get("relation_type")?,
        description: row.get("description")?,
        from_name,
        to_name,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn novel_character_relation_list_impl(
    db: &Db,
    project_id: &str,
    character_id: Option<&str>,
) -> AppResult<Vec<NovelCharacterRelation>> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let mut sql = String::from(
            "SELECT id, project_id, from_character_id, to_character_id, relation_type, description,
                    created_at, updated_at
             FROM novel_character_relations WHERE project_id = ?1",
        );
        if character_id.is_some() {
            sql.push_str(" AND (from_character_id = ?2 OR to_character_id = ?2)");
        }
        sql.push_str(" ORDER BY created_at, id");
        let mut stmt = conn.prepare(&sql)?;
        let map_row = |row: &rusqlite::Row| row_to_relation(conn, row);
        let rows = match character_id {
            Some(cid) => stmt.query_map(params![project_id, cid], map_row)?,
            None => stmt.query_map(params![project_id], map_row)?,
        };
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

pub fn novel_character_relation_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    from_character_id: String,
    to_character_id: String,
    relation_type: String,
    description: String,
) -> AppResult<NovelCharacterRelation> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let from_character_id = from_character_id.trim().to_string();
    let to_character_id = to_character_id.trim().to_string();
    if from_character_id.is_empty() || to_character_id.is_empty() {
        return Err(AppError::Validation("关系两端人物不能为空".into()));
    }
    if from_character_id == to_character_id {
        return Err(AppError::Validation("人物不能与自己建立关系".into()));
    }
    let relation_type = validate_enum(&relation_type, "关系类型", RELATION_TYPES)?;
    let description = validate_text(&description, "关系描述", MAX_RELATION_DESC_CHARS, true)?;
    let id = id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        let from_owner = owner_of_character(conn, &from_character_id)?;
        let to_owner = owner_of_character(conn, &to_character_id)?;
        if from_owner != project_id || to_owner != project_id {
            return Err(AppError::Validation("关系人物不属于当前项目".into()));
        }
        let now = now_iso();
        match id {
            None => {
                let exists: Option<i64> = conn
                    .query_row(
                        "SELECT 1 FROM novel_character_relations
                         WHERE project_id = ?1 AND from_character_id = ?2
                           AND to_character_id = ?3 AND relation_type = ?4",
                        params![project_id, from_character_id, to_character_id, relation_type],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_some() {
                    return Err(AppError::Conflict("该人物关系已存在".into()));
                }
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_character_relations
                     (id, project_id, from_character_id, to_character_id, relation_type,
                      description, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                    params![
                        id, project_id, from_character_id, to_character_id, relation_type,
                        description, now
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM novel_character_relations WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(owner) = existing else {
                    return Err(AppError::NotFound("关系不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("关系不属于当前项目".into()));
                }
                // 改挂人物时复核两端归属。
                let from_owner = owner_of_character(conn, &from_character_id)?;
                let to_owner = owner_of_character(conn, &to_character_id)?;
                if from_owner != project_id || to_owner != project_id {
                    return Err(AppError::Validation("关系人物不属于当前项目".into()));
                }
                conn.execute(
                    "UPDATE novel_character_relations
                     SET from_character_id = ?2, to_character_id = ?3, relation_type = ?4,
                         description = ?5, updated_at = ?6
                     WHERE id = ?1 AND project_id = ?7",
                    params![
                        id, from_character_id, to_character_id, relation_type, description,
                        now, project_id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })?;

    db.with_read(|conn| {
        conn.query_row(
            "SELECT id, project_id, from_character_id, to_character_id, relation_type, description,
                    created_at, updated_at
             FROM novel_character_relations WHERE id = ?1",
            params![saved_id],
            |row| row_to_relation(conn, row),
        )
        .map_err(AppError::from)
    })
}

pub fn novel_character_relation_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project_id: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_character_relations WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(project_id) = project_id else {
            return Err(AppError::NotFound("关系不存在或已被删除".into()));
        };
        ensure_novel_project(conn, &project_id, true)?;
        // 解绑关系：不删除任何人物。
        conn.execute(
            "DELETE FROM novel_character_relations WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    })
}

// ── 世界观设定 ───────────────────────────────────────────────────────

fn row_to_worldview(row: &rusqlite::Row) -> rusqlite::Result<NovelWorldviewEntry> {
    let tags: String = row.get("tags")?;
    Ok(NovelWorldviewEntry {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        kind: row.get("kind")?,
        name: row.get("name")?,
        description: row.get("description")?,
        tags: parse_tags(&tags),
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

const WORLDVIEW_SELECT: &str = "
    SELECT id, project_id, kind, name, description, tags, sort_order, created_at, updated_at
    FROM novel_worldview_entries";


/// 世界观列表「最近编辑」排序：`updated_at` 倒序；缺更新时间时由 `created_at DESC, id` 兜底稳定排序。
const WORLDVIEW_UPDATED_ORDER: &str = "ORDER BY updated_at DESC, created_at DESC, id";

/// 服务端 `GROUP BY kind` 聚合各类型计数（整项目口径，不随 kind/query 筛选变化）。
fn load_worldview_kind_counts(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelWorldviewKindCounts> {
    let mut counts = NovelWorldviewKindCounts::default();
    let mut stmt = conn.prepare(
        "SELECT kind, COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1 GROUP BY kind",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        let kind: String = row.get(0)?;
        let count: i64 = row.get(1)?;
        Ok((kind, count))
    })?;
    for row in rows {
        let (kind, count) = row?;
        match kind.as_str() {
            "location" => counts.location = count,
            "faction" => counts.faction = count,
            "item" => counts.item = count,
            "ability" => counts.ability = count,
            "event" => counts.event = count,
            "custom" => counts.custom = count,
            _ => {}
        }
    }
    // 全量以独立 COUNT 为准，避免历史脏类型被漏算。
    counts.total = conn.query_row(
        "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    Ok(counts)
}

pub fn novel_worldview_list_impl(
    db: &Db,
    project_id: &str,
    kind: Option<&str>,
    query: Option<&str>,
    order: Option<&str>,
    include_kind_counts: bool,
    window: (u32, u32),
) -> AppResult<NovelWorldviewList> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let (limit, offset) = normalize_list_window(Some(window.0), Some(window.1));
        let window = (limit, offset);
        let (sql, values) = novel_worldview_query(project_id, kind, query)?;
        let order_sql = resolve_list_order(order, NOVEL_MASTER_LIST_ORDER, WORLDVIEW_UPDATED_ORDER);
        let (entries, filtered_total) =
            novel_list_page(conn, &sql, order_sql, &values, window, row_to_worldview)?;
        // 旧 `total` 语义：全项目设定总量，忽略 kind/query 筛选，保持不变；
        // 过滤后的命中数放在 `filtered_total`。
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        let kind_counts = if include_kind_counts {
            load_worldview_kind_counts(conn, project_id)?
        } else {
            NovelWorldviewKindCounts::default()
        };
        let truncated = (offset + entries.len() as u32) < filtered_total;
        Ok(NovelWorldviewList {
            entries,
            total,
            filtered_total: filtered_total as i64,
            limit,
            offset,
            truncated,
            kind_counts,
        })
    })
}

/// 旧签名兼容入口：默认窗口、manual 排序、不返回 kindCounts，仅返回条目向量。
/// 新代码请走 [`novel_worldview_list_impl`] 的分页口径。
pub fn novel_worldview_list_vec_impl(
    db: &Db,
    project_id: &str,
    kind: Option<&str>,
    query: Option<&str>,
) -> AppResult<Vec<NovelWorldviewEntry>> {
    Ok(novel_worldview_list_impl(
        db,
        project_id,
        kind,
        query,
        None,
        false,
        (DEFAULT_LIST_LIMIT, 0),
    )?
    .entries)
}

fn novel_worldview_query(
    project_id: &str,
    kind: Option<&str>,
    query: Option<&str>,
) -> AppResult<(String, Vec<String>)> {
    let mut sql = format!("{WORLDVIEW_SELECT} WHERE project_id = ?1");
    let mut values = vec![project_id.to_string()];
    if let Some(kind) = kind {
        values.push(validate_enum(kind, "设定类型", WORLDVIEW_KINDS)?);
        sql.push_str(" AND kind = ?2");
    }
    if let Some(keyword) = query.map(str::trim).filter(|value| !value.is_empty()) {
        values.push(like_pattern(keyword));
        let idx = values.len();
        sql.push_str(&format!(
            " AND (name LIKE ?{idx} ESCAPE '\\' OR description LIKE ?{idx} ESCAPE '\\' OR tags LIKE ?{idx} ESCAPE '\\')"
        ));
    }
    Ok((sql, values))
}

pub(crate) fn novel_worldview_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    kind: Option<&str>,
    query: Option<&str>,
    window: (u32, u32),
) -> AppResult<(Vec<NovelWorldviewEntry>, u32)> {
    let (sql, values) = novel_worldview_query(project_id, kind, query)?;
    novel_list_page(conn, &sql, NOVEL_MASTER_LIST_ORDER, &values, window, row_to_worldview)
}

/// 项目内设定总数（忽略类型/关键词），与筛选结果数并列展示。
pub fn novel_worldview_count_impl(db: &Db, project_id: &str) -> AppResult<i64> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let total = conn.query_row(
            "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        Ok(total)
    })
}

pub fn novel_worldview_get_impl(db: &Db, id: &str) -> AppResult<NovelWorldviewEntry> {
    db.with_read(|conn| {
        let project_id = owner_of_worldview(conn, id)?;
        ensure_novel_project(conn, &project_id, false)?;
        conn.query_row(
            &format!("{WORLDVIEW_SELECT} WHERE id = ?1"),
            params![id],
            row_to_worldview,
        )
        .map_err(AppError::from)
    })
}

pub(crate) fn novel_worldview_get_in_project(
    conn: &Connection, project_id: &str, id: &str,
) -> AppResult<NovelWorldviewEntry> {
    conn.query_row(
        &format!("{WORLDVIEW_SELECT} WHERE project_id = ?1 AND id = ?2"),
        params![project_id, id], row_to_worldview,
    ).optional()?.ok_or_else(|| AppError::NotFound("资源不存在".into()))
}

pub fn novel_worldview_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    description: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelWorldviewEntry> {
    db.with_transaction(|conn| {
        let before = id.as_deref().filter(|id| !id.trim().is_empty()).map(|id| {
            conn.query_row(
                "SELECT updated_at FROM novel_worldview_entries WHERE id = ?1",
                params![id.trim()], |row| row.get::<_, String>(0),
            ).optional()
        }).transpose()?.flatten().unwrap_or_default();
        let saved = novel_worldview_save_in_conn(
            conn, id, project_id, kind, name, description, tags, sort_order,
        )?;
        crate::agent_access::domains::revision::note_ui_write(
            conn, "novel.worldview", &saved.id, &before, &saved.updated_at,
        )?;
        Ok(saved)
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn novel_worldview_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    description: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelWorldviewEntry> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let kind = validate_enum(&kind, "设定类型", WORLDVIEW_KINDS)?;
    let name = validate_text(&name, "设定名称", MAX_NAME_CHARS, false)?;
    let description = validate_text(&description, "设定描述", MAX_LONG_TEXT_CHARS, true)?;
    let tags_json = normalize_tags(tags)?;
    let id = id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let saved_id = (|| {
        ensure_novel_project(conn, &project_id, true)?;
        let now = now_iso();
        match id {
            None => {
                let order = match sort_order {
                    Some(value) => value,
                    None => next_sort_order(conn, "novel_worldview_entries", &project_id)?,
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_worldview_entries
                     (id, project_id, kind, name, description, tags, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                    params![id, project_id, kind, name, description, tags_json, order, now],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM novel_worldview_entries WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(owner) = existing else {
                    return Err(AppError::NotFound("设定不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("设定不属于当前项目".into()));
                }
                let order = match sort_order {
                    Some(value) => value,
                    None => conn.query_row(
                        "SELECT sort_order FROM novel_worldview_entries WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )?,
                };
                conn.execute(
                    "UPDATE novel_worldview_entries
                     SET kind = ?2, name = ?3, description = ?4, tags = ?5, sort_order = ?6,
                         updated_at = ?7
                     WHERE id = ?1 AND project_id = ?8",
                    params![id, kind, name, description, tags_json, order, now, project_id],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })()?;

    conn.query_row(
        &format!("{WORLDVIEW_SELECT} WHERE id = ?1"),
        params![saved_id],
        row_to_worldview,
    )
    .map_err(AppError::from)
}
pub fn novel_worldview_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project_id = owner_of_worldview(conn, id)?;
        ensure_novel_project(conn, &project_id, true)?;
        // 关联清理分三类：
        // - 显式清理（多态 entity_id 无外键，不会级联）：章节出场引用、时间线事件参与；
        //   按 project_id 限定，先于主行删除。`novel_scene_links` 的 entity_type 不含
        //   worldview，无需清理。
        // - 外键置空：`novel_scene_plans.location_id` / `novel_timeline_events.location_id`
        //   经外键 ON DELETE SET NULL 自动置空，这里不重复处理。
        // - 故意保留：`novel_story_thread_links` 是弱引用，目标删除后保留行作为证据，
        //   由剧情线快照标记 invalid 并给出提醒，不静默丢证据。
        conn.execute(
            "DELETE FROM novel_entity_refs
             WHERE entity_type = 'worldview' AND entity_id = ?1",
            params![id],
        )?;
        conn.execute(
            "DELETE FROM novel_timeline_event_links
             WHERE project_id = ?2 AND entity_type = 'worldview' AND entity_id = ?1",
            params![id, project_id],
        )?;
        conn.execute(
            "DELETE FROM novel_worldview_entries WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    })
}

// ── 章节引用 ─────────────────────────────────────────────────────────

fn row_to_ref(row: &rusqlite::Row) -> rusqlite::Result<NovelEntityRef> {
    Ok(NovelEntityRef {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        entity_type: row.get("entity_type")?,
        entity_id: row.get("entity_id")?,
        entity_name: row.get::<_, Option<String>>("entity_name")?.unwrap_or_default(),
        entity_kind: row.get::<_, Option<String>>("entity_kind")?.unwrap_or_default(),
        chapter_id: row.get("chapter_id")?,
        chapter_title: row
            .get::<_, Option<String>>("chapter_title")?
            .unwrap_or_default(),
        volume_title: row
            .get::<_, Option<String>>("volume_title")?
            .unwrap_or_default(),
        appearance_type: row.get("appearance_type")?,
        sort_order: row.get("sort_order")?,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        volume_id: row.get("volume_id")?,
        volume_sort_order: row.get("volume_sort_order")?,
        chapter_sort_order: row.get("chapter_sort_order")?,
        chapter_created_at: row.get("chapter_created_at")?,
        volume_created_at: row.get("volume_created_at")?,
        chapter_exists: row.get::<_, i64>("chapter_exists")? != 0,
    })
}

const REF_SELECT: &str = "
    SELECT r.id, r.project_id, r.entity_type, r.entity_id, r.chapter_id, r.note, r.created_at,
           r.appearance_type, r.sort_order,
           c.title AS chapter_title,
           v.title AS volume_title,
           v.id AS volume_id,
           v.sort_order AS volume_sort_order,
           v.created_at AS volume_created_at,
           c.sort_order AS chapter_sort_order,
           c.created_at AS chapter_created_at,
           CASE WHEN c.id IS NOT NULL THEN 1 ELSE 0 END AS chapter_exists,
           COALESCE(
             (SELECT name FROM novel_characters WHERE id = r.entity_id AND project_id = r.project_id AND r.entity_type = 'character'),
             (SELECT name FROM novel_worldview_entries WHERE id = r.entity_id AND project_id = r.project_id AND r.entity_type = 'worldview')
           ) AS entity_name,
           (SELECT kind FROM novel_worldview_entries WHERE id = r.entity_id AND project_id = r.project_id AND r.entity_type = 'worldview') AS entity_kind
    FROM novel_entity_refs r
    LEFT JOIN novel_chapters c ON c.id = r.chapter_id AND c.project_id = r.project_id
    LEFT JOIN novel_volumes v ON v.id = c.volume_id AND v.project_id = r.project_id";

/// 人物出现类型归一化：世界观引用只能为空串；人物引用缺省为实际出场。
fn normalize_appearance_type(entity_type: &str, value: Option<&str>) -> AppResult<String> {
    let raw = value.map(|v| v.trim()).unwrap_or("");
    if entity_type == "worldview" {
        if raw.is_empty() {
            return Ok(String::new());
        }
        return Err(AppError::Validation(
            "世界观引用不使用人物出现类型".into(),
        ));
    }
    if raw.is_empty() {
        return Ok(DEFAULT_APPEARANCE.to_string());
    }
    validate_enum(raw, "人物出现类型", APPEARANCE_TYPES)
}

fn validate_ref_sort_order(value: i64) -> AppResult<i64> {
    if !(0..=MAX_REF_SORT_ORDER).contains(&value) {
        return Err(AppError::Validation(format!(
            "关联排序必须在 0 到 {MAX_REF_SORT_ORDER} 之间"
        )));
    }
    Ok(value)
}

/// 章节引用的排序分组（**前后端唯一口径**，第三轮统一）：
///
/// - `character`：按「章节 + entity_type」分组；
/// - `worldview`：再按世界观条目的 `kind` 细分（location / faction / event / item / ability / custom）。
///
/// 为什么必须带 kind：右侧检查器把地点、势力、事件…分成互相独立的小组，
/// 每组各自「上移 / 下移」。若后端仍按 `entity_type` 一个计数器追加，
/// 地点组的 sort_order 会被势力组占位（0、1、3…），前端出现的“顺序跳跃”
/// 会让重排请求的连续性校验和用户看到的顺序对不上。
fn next_ref_sort_order(
    conn: &Connection,
    chapter_id: &str,
    entity_type: &str,
    entity_kind: Option<&str>,
) -> AppResult<i64> {
    let max: i64 = match entity_kind {
        // 世界观引用：kind 存在 novel_worldview_entries，不在引用行上冗余存储。
        Some(kind) => conn.query_row(
            "SELECT COALESCE(MAX(r.sort_order), -1) FROM novel_entity_refs r
             JOIN novel_worldview_entries w ON w.id = r.entity_id
             WHERE r.chapter_id = ?1 AND r.entity_type = ?2 AND w.kind = ?3",
            params![chapter_id, entity_type, kind],
            |row| row.get(0),
        )?,
        None => conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) FROM novel_entity_refs
             WHERE chapter_id = ?1 AND entity_type = ?2",
            params![chapter_id, entity_type],
            |row| row.get(0),
        )?,
    };
    Ok(max.saturating_add(1))
}

/// 读取世界观条目的 kind（排序分组与重排校验都要用）。
fn kind_of_worldview(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT kind FROM novel_worldview_entries WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("设定不存在或已被删除".into()))
}

/// 读取引用行并校验它确实属于 `project_id`（跨项目操作一律拒绝）。
fn ref_scope(conn: &Connection, id: &str) -> AppResult<(String, String, String, String)> {
    conn.query_row(
        "SELECT project_id, entity_type, entity_id, chapter_id
         FROM novel_entity_refs WHERE id = ?1",
        params![id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("引用不存在或已被删除".into()))
}

pub fn novel_entity_ref_list_impl(
    db: &Db,
    project_id: &str,
    entity_type: Option<&str>,
    entity_id: Option<&str>,
    chapter_id: Option<&str>,
) -> AppResult<Vec<NovelEntityRef>> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        // 只按章节筛选时也要校验章节归属：不能借他人章节 ID 读出本项目的「空列表」
        // 或（更糟）把他项目章节的引用当成自己的。
        let chapter_id = chapter_id
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if let Some(chapter_id) = &chapter_id {
            let owner = owner_of_chapter(conn, chapter_id)?;
            if owner != project_id {
                return Err(AppError::Validation("章节不属于当前项目".into()));
            }
        }
        let (mut sql, mut values) = novel_ref_query(project_id, entity_type, entity_id)?;
        if let Some(cid) = &chapter_id {
            values.push(cid.clone());
            let idx = values.len();
            sql.push_str(&format!(" AND r.chapter_id = ?{idx}"));
        }
        // 章节内按「资料组 → 章节内顺序」排列；跨章节查询保持时间顺序。
        if chapter_id.is_some() {
            sql.push_str(" ORDER BY r.entity_type, r.sort_order, r.created_at, r.id");
        } else {
            sql.push_str(" ORDER BY r.created_at, r.id");
        }
        novel_list_rows(conn, &sql, &values, row_to_ref)
    })
}

fn novel_ref_query(
    project_id: &str,
    entity_type: Option<&str>,
    entity_id: Option<&str>,
) -> AppResult<(String, Vec<String>)> {
    let entity_type = match entity_type {
        Some(value) => Some(validate_enum(value, "实体类型", ENTITY_TYPES)?),
        None => None,
    };
    let mut sql = format!("{REF_SELECT} WHERE r.project_id = ?1");
    let mut values: Vec<String> = vec![project_id.to_string()];
    if let Some(et) = &entity_type {
        values.push(et.clone());
        let idx = values.len();
        sql.push_str(&format!(" AND r.entity_type = ?{idx}"));
    }
    if let Some(eid) = entity_id {
        let eid = eid.trim();
        if !eid.is_empty() {
            values.push(eid.to_string());
            let idx = values.len();
            sql.push_str(&format!(" AND r.entity_id = ?{idx}"));
        }
    }
    Ok((sql, values))
}

pub(crate) fn novel_entity_ref_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    entity_type: Option<&str>,
    entity_id: Option<&str>,
    window: (u32, u32),
) -> AppResult<(Vec<NovelEntityRef>, u32)> {
    let (sql, values) = novel_ref_query(project_id, entity_type, entity_id)?;
    novel_list_page(conn, &sql, "ORDER BY r.created_at, r.id", &values, window, row_to_ref)
}

pub fn novel_entity_ref_add_impl(
    db: &Db,
    project_id: String,
    entity_type: String,
    entity_id: String,
    chapter_id: String,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelEntityRef> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let entity_type = validate_enum(&entity_type, "实体类型", ENTITY_TYPES)?;
    let entity_id = entity_id.trim().to_string();
    let chapter_id = chapter_id.trim().to_string();
    if entity_id.is_empty() {
        return Err(AppError::Validation("引用实体不能为空".into()));
    }
    if chapter_id.is_empty() {
        return Err(AppError::Validation("章节不能为空".into()));
    }
    let note = validate_text(note.as_deref().unwrap_or(""), "引用备注", MAX_REF_NOTE_CHARS, true)?;
    let appearance_type = normalize_appearance_type(&entity_type, appearance_type.as_deref())?;
    let requested_order = sort_order.map(validate_ref_sort_order).transpose()?;

    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        let chapter_owner = owner_of_chapter(conn, &chapter_id)?;
        if chapter_owner != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        match entity_type.as_str() {
            "character" => {
                let owner = owner_of_character(conn, &entity_id)?;
                if owner != project_id {
                    return Err(AppError::Validation("人物不属于当前项目".into()));
                }
            }
            "worldview" => {
                let owner = owner_of_worldview(conn, &entity_id)?;
                if owner != project_id {
                    return Err(AppError::Validation("设定不属于当前项目".into()));
                }
            }
            _ => unreachable!("实体类型已由白名单校验"),
        }
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM novel_entity_refs
                 WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?3 AND chapter_id = ?4",
                params![project_id, entity_type, entity_id, chapter_id],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_some() {
            return Err(AppError::Conflict("该章节引用已存在".into()));
        }
        // 排序分组必须在写入时就确定：世界观条目按 kind 分组，人物按 entity_type 分组。
        let sort_kind = match entity_type.as_str() {
            "worldview" => Some(kind_of_worldview(conn, &entity_id)?),
            _ => None,
        };
        let order = match requested_order {
            Some(value) => value,
            None => next_ref_sort_order(conn, &chapter_id, &entity_type, sort_kind.as_deref())?,
        };
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO novel_entity_refs
             (id, project_id, entity_type, entity_id, chapter_id, note,
              appearance_type, sort_order, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                project_id,
                entity_type,
                entity_id,
                chapter_id,
                note,
                appearance_type,
                order,
                now
            ],
        )?;
        Ok::<String, AppError>(id)
    })?;

    db.with_read(|conn| {
        conn.query_row(
            &format!("{REF_SELECT} WHERE r.id = ?1"),
            params![saved_id],
            row_to_ref,
        )
        .map_err(AppError::from)
    })
}

/// 修改引用行：章节专属备注 / 人物出现类型 / 章节内排序。
///
/// 三个参数都是 `Option`：`None` = 保持原值，避免前端为了改备注而回传全部字段。
/// 每次写入都重新校验项目、章节、实体归属与归档状态（不信任前端传入的 projectId）。
#[allow(clippy::too_many_arguments)]
pub fn novel_entity_ref_update_impl(
    db: &Db,
    id: &str,
    project_id: &str,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelEntityRef> {
    let id = id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("引用 ID 不能为空".into()));
    }
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    if note.is_none() && appearance_type.is_none() && sort_order.is_none() {
        return Err(AppError::Validation("没有需要更新的字段".into()));
    }

    db.with_transaction(|conn| {
        let (owner, entity_type, entity_id, chapter_id) = ref_scope(conn, id)?;
        if owner != project_id {
            return Err(AppError::Validation("引用不属于当前项目".into()));
        }
        ensure_novel_project(conn, &project_id, true)?;
        // 归属复检：章节/实体被移动到别的项目（理论不可达）时不允许继续写入。
        if owner_of_chapter(conn, &chapter_id)? != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        match entity_type.as_str() {
            "character" => {
                if owner_of_character(conn, &entity_id)? != project_id {
                    return Err(AppError::Validation("人物不属于当前项目".into()));
                }
            }
            "worldview" => {
                if owner_of_worldview(conn, &entity_id)? != project_id {
                    return Err(AppError::Validation("设定不属于当前项目".into()));
                }
            }
            _ => {
                return Err(AppError::Validation("引用实体类型非法".into()));
            }
        }

        let current: (String, String, i64) = conn.query_row(
            "SELECT note, appearance_type, sort_order FROM novel_entity_refs WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let (current_note, current_appearance, current_order) = current;
        let next_note = match note {
            Some(value) => validate_text(&value, "引用备注", MAX_REF_NOTE_CHARS, true)?,
            None => current_note,
        };
        let next_appearance = match appearance_type {
            Some(value) => normalize_appearance_type(&entity_type, Some(&value))?,
            None => current_appearance,
        };
        let next_order = match sort_order {
            Some(value) => validate_ref_sort_order(value)?,
            None => current_order,
        };
        conn.execute(
            "UPDATE novel_entity_refs
             SET note = ?2, appearance_type = ?3, sort_order = ?4
             WHERE id = ?1 AND project_id = ?5",
            params![id, next_note, next_appearance, next_order, project_id],
        )?;
        Ok::<(), AppError>(())
    })?;

    db.with_read(|conn| {
        conn.query_row(
            &format!("{REF_SELECT} WHERE r.id = ?1"),
            params![id],
            row_to_ref,
        )
        .map_err(AppError::from)
    })
}

pub fn novel_entity_ref_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project_id: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_entity_refs WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(project_id) = project_id else {
            return Err(AppError::NotFound("引用不存在或已被删除".into()));
        };
        ensure_novel_project(conn, &project_id, true)?;
        // 解绑：只删除引用行，人物/设定/章节全部保留。
        conn.execute("DELETE FROM novel_entity_refs WHERE id = ?1", params![id])?;
        Ok(())
    })
}

/// 读取某个排序分组内的全部引用（按 sort_order 升序）。
///
/// 「分组」定义与 [`next_ref_sort_order`] 完全一致：人物按 entity_type，
/// 世界观条目再按 kind 细分。查询、追加、重排三处共用同一口径，避免前端看到的
/// 顺序与后端校验的分组不一致。
fn read_ref_group(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    entity_type: &str,
    entity_kind: Option<&str>,
) -> AppResult<Vec<NovelEntityRef>> {
    let mut sql = format!(
        "{REF_SELECT} WHERE r.project_id = ?1 AND r.chapter_id = ?2 AND r.entity_type = ?3"
    );
    let mut values: Vec<String> = vec![
        project_id.to_string(),
        chapter_id.to_string(),
        entity_type.to_string(),
    ];
    if let Some(kind) = entity_kind {
        values.push(kind.to_string());
        let idx = values.len();
        sql.push_str(&format!(
            " AND EXISTS (SELECT 1 FROM novel_worldview_entries w
                 WHERE w.id = r.entity_id AND w.kind = ?{idx})"
        ));
    }
    sql.push_str(" ORDER BY r.sort_order, r.created_at, r.id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), row_to_ref)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

/// 排序分组的类型描述，用于错误文案（校验失败时必须说明是哪一个分组）。
fn ref_group_label(entity_type: &str, entity_kind: Option<&str>) -> String {
    match (entity_type, entity_kind) {
        ("character", _) => "本章人物".to_string(),
        ("worldview", Some(kind)) => {
            let label = match kind {
                "location" => "本章地点",
                "faction" => "本章势力",
                "event" => "本章事件",
                "item" => "本章道具",
                "ability" => "本章规则体系",
                _ => "本章其他设定",
            };
            label.to_string()
        }
        _ => "本章资料".to_string(),
    }
}

/// 章节资料重排（第三轮）：**单个事务**一次性写入整个分组的连续 `sort_order`。
///
/// 为什么不再用两次 `update` 交换：前端交换 A/B 需要两个独立事务，第二个失败时
/// 只写了一半，`sort_order` 出现重复值；界面重读后顺序与用户操作不一致，且无法
/// 判断是哪一步失败。整组提交把「排序」变成一个原子事实。
///
/// 校验（任何一项失败都整体回滚，不写入任何行）：
/// 1. 项目必须是 `kind = novel` 且 `status = active`（归档只读）；
/// 2. 章节必须属于该项目；
/// 3. 每个 ID 都必须存在，且属于同一项目、同一章节、同一实体类型；
/// 4. 世界观引用还要求 `kind` 一致（地点组不能提交势力 ID）；
/// 5. 拒绝重复 ID，拒绝缺少或多出分组成员的请求（顺序必须覆盖整组）。
#[allow(clippy::too_many_arguments)]
pub fn novel_entity_ref_reorder_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    entity_type: &str,
    entity_kind: Option<&str>,
    ordered_ref_ids: &[String],
) -> AppResult<Vec<NovelEntityRef>> {
    let project_id = project_id.trim().to_string();
    let chapter_id = chapter_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    if chapter_id.is_empty() {
        return Err(AppError::Validation("章节不能为空".into()));
    }
    let entity_type = validate_enum(entity_type, "实体类型", ENTITY_TYPES)?;
    let entity_kind = match entity_type.as_str() {
        "worldview" => {
            let raw = entity_kind.map(|v| v.trim()).unwrap_or("");
            if raw.is_empty() {
                return Err(AppError::Validation(
                    "世界观引用重排必须指定设定类型".into(),
                ));
            }
            Some(validate_enum(raw, "世界观设定类型", WORLDVIEW_KINDS)?)
        }
        _ => {
            // 人物组不接受 kind：传了就说明调用方把分组口径理解错了，宁可直接拒绝。
            if entity_kind.map(|v| !v.trim().is_empty()).unwrap_or(false) {
                return Err(AppError::Validation("人物引用重排不使用设定类型".into()));
            }
            None
        }
    };

    let mut ids: Vec<String> = Vec::with_capacity(ordered_ref_ids.len());
    for raw in ordered_ref_ids {
        let id = raw.trim().to_string();
        if id.is_empty() {
            return Err(AppError::Validation("排序列表包含空引用 ID".into()));
        }
        if ids.contains(&id) {
            return Err(AppError::Validation("排序列表包含重复引用 ID".into()));
        }
        ids.push(id);
    }
    if ids.is_empty() {
        return Err(AppError::Validation("排序列表不能为空".into()));
    }
    if ids.len() > MAX_REF_GROUP {
        return Err(AppError::Validation(format!(
            "单个排序分组最多 {MAX_REF_GROUP} 条引用"
        )));
    }

    let group_label = ref_group_label(&entity_type, entity_kind.as_deref());

    let saved = db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        if owner_of_chapter(conn, &chapter_id)? != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }

        // 以数据库为唯一事实：先读出该分组现有成员，再与请求逐项比对。
        let existing = read_ref_group(
            conn,
            &project_id,
            &chapter_id,
            &entity_type,
            entity_kind.as_deref(),
        )?;
        if existing.len() != ids.len() {
            return Err(AppError::Validation(format!(
                "{group_label}排序请求缺少或多出成员（当前 {} 条，请求 {} 条）",
                existing.len(),
                ids.len()
            )));
        }
        for id in &ids {
            if !existing.iter().any(|row| &row.id == id) {
                return Err(AppError::Validation(format!(
                    "引用不属于{group_label}，排序请求被拒绝"
                )));
            }
        }

        // 逐行复核归属：防止历史脏数据/伪造 ID 绕过上面的集合比对。
        for (index, id) in ids.iter().enumerate() {
            let scope: Option<(String, String, String, String)> = conn
                .query_row(
                    "SELECT project_id, chapter_id, entity_type, entity_id
                     FROM novel_entity_refs WHERE id = ?1",
                    params![id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .optional()?;
            let Some((ref_project, ref_chapter, ref_type, ref_entity)) = scope else {
                return Err(AppError::NotFound("引用不存在或已被删除".into()));
            };
            if ref_project != project_id {
                return Err(AppError::Validation("引用不属于当前项目".into()));
            }
            if ref_chapter != chapter_id {
                return Err(AppError::Validation("引用不属于当前章节".into()));
            }
            if ref_type != entity_type {
                return Err(AppError::Validation("引用实体类型不一致".into()));
            }
            if let Some(kind) = entity_kind.as_deref() {
                let actual = kind_of_worldview(conn, &ref_entity)?;
                if actual != kind {
                    return Err(AppError::Validation(format!(
                        "引用设定类型与{group_label}不一致"
                    )));
                }
            }
            // 引用行与实体归属必须完全一致：项目 A 的引用不能指向项目 B 的人物/设定，
            // 否则重排会成功写入一批“悬空且跨项目”的引用，破坏项目数据边界。
            // 这里逐行复核实体存在性与 owner，和上面的 kind 校验互补。
            match ref_type.as_str() {
                "character" => {
                    let owner = owner_of_character(conn, &ref_entity)?;
                    if owner != project_id {
                        return Err(AppError::Validation(format!(
                            "引用指向的人物属于其他项目，{group_label}排序请求被拒绝"
                        )));
                    }
                }
                "worldview" => {
                    let owner = owner_of_worldview(conn, &ref_entity)?;
                    if owner != project_id {
                        return Err(AppError::Validation(format!(
                            "引用指向的设定属于其他项目，{group_label}排序请求被拒绝"
                        )));
                    }
                }
                _ => {
                    return Err(AppError::Validation("引用实体类型不一致".into()));
                }
            }
            // 连续排序值：0..n-1，不留空洞，供前端按组直接展示。
            conn.execute(
                "UPDATE novel_entity_refs SET sort_order = ?2 WHERE id = ?1 AND project_id = ?3",
                params![id, index as i64, project_id],
            )?;
        }
        // 事务内读回：返回值就是提交后的真实顺序，前端不需要再发一次读取请求。
        read_ref_group(
            conn,
            &project_id,
            &chapter_id,
            &entity_type,
            entity_kind.as_deref(),
        )
    })?;
    Ok(saved)
}

// ── 小说概览统计与写作目标（第三轮） ────────────────────────────────

/// 全书目标字数的上限：5000 万字，超过这个值几乎一定是误输入。
const MAX_TARGET_WORDS: i64 = 50_000_000;

/// 小说项目概览统计。
///
/// 只做整表聚合（`COUNT` / `SUM(word_count)` / 最近一行），**不读取正文**：
/// 章节正文可能有几百万字，前端遍历正文汇总会把整个概览拖到秒级。
/// `word_count` 由正文保存路径维护，是最可靠的现成口径。
pub fn novel_overview_stats_impl(db: &Db, project_id: &str) -> AppResult<NovelOverviewStats> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        // 归档项目仍然可读概览（只读不等于不可见）。
        ensure_novel_project(conn, &project_id, false)?;
        let count = |sql: &str| -> AppResult<i64> {
            Ok(conn.query_row(sql, params![project_id], |row| row.get::<_, i64>(0))?)
        };
        let volumes = count("SELECT COUNT(*) FROM novel_volumes WHERE project_id = ?1")?;
        let chapters = count("SELECT COUNT(*) FROM novel_chapters WHERE project_id = ?1")?;
        let words = count(
            "SELECT COALESCE(SUM(word_count), 0) FROM novel_chapters WHERE project_id = ?1",
        )?;
        let characters = count("SELECT COUNT(*) FROM novel_characters WHERE project_id = ?1")?;
        let worldviews = count(
            "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1",
        )?;
        let locations = conn.query_row(
            "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1 AND kind = 'location'",
            params![project_id],
            |row| row.get::<_, i64>(0),
        )?;
        let last_chapter: Option<NovelLastChapter> = conn
            .query_row(
                "SELECT c.id, c.title, COALESCE(v.title, ''), c.word_count, c.updated_at
                 FROM novel_chapters c
                 LEFT JOIN novel_volumes v ON v.id = c.volume_id AND v.project_id = c.project_id
                 WHERE c.project_id = ?1
                 ORDER BY c.updated_at DESC, c.id DESC
                 LIMIT 1",
                params![project_id],
                |row| {
                    Ok(NovelLastChapter {
                        chapter_id: row.get(0)?,
                        title: row.get(1)?,
                        volume_title: row.get(2)?,
                        word_count: row.get(3)?,
                        updated_at: row.get(4)?,
                    })
                },
            )
            .optional()?;
        // julianday 支持带时区偏移的 ISO8601，和 updated_at 的存储格式一致。
        let (recent_chapters, recent_words): (i64, i64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(word_count), 0) FROM novel_chapters
             WHERE project_id = ?1 AND julianday(updated_at) >= julianday('now', '-7 days')",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let target: Option<(i64, String)> = conn
            .query_row(
                "SELECT target_words, updated_at FROM novel_project_settings WHERE project_id = ?1",
                params![project_id],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        // 0 表示「未设置」：不能拿 0 当分母算完成率。
        let (target_words, target_updated_at) = match target {
            Some((value, stamp)) if value > 0 => (Some(value), Some(stamp)),
            _ => (None, None),
        };
        Ok(NovelOverviewStats {
            volumes,
            chapters,
            words,
            characters,
            locations,
            worldviews,
            recent_chapters,
            recent_words,
            last_chapter,
            target_words,
            target_updated_at,
        })
    })
}

/// 保存/清除全书目标字数（`target_words = 0` 表示清除目标）。
pub fn novel_project_goal_save_impl(
    db: &Db,
    project_id: &str,
    target_words: i64,
) -> AppResult<()> {
    if !(0..=MAX_TARGET_WORDS).contains(&target_words) {
        return Err(AppError::Validation(format!(
            "全书目标字数需在 0 ~ {MAX_TARGET_WORDS} 之间（0 表示清除目标）"
        )));
    }
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        if target_words == 0 {
            conn.execute(
                "DELETE FROM novel_project_settings WHERE project_id = ?1",
                params![project_id],
            )?;
        } else {
            let now = now_iso();
            conn.execute(
                "INSERT INTO novel_project_settings (project_id, target_words, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(project_id) DO UPDATE SET
                   target_words = excluded.target_words,
                   updated_at = excluded.updated_at",
                params![project_id, target_words, now],
            )?;
        }
        Ok(())
    })
}

// ── Tauri 薄包装（注册进 lib.rs 由集成负责人完成） ──────────────────────

#[tauri::command]
pub fn novel_character_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    query: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    faction: Option<String>,
    order: Option<String>,
) -> AppResult<NovelCharactersList> {
    let window = normalize_list_window(limit, offset);
    novel_character_list_impl(
        &db,
        &project_id,
        query.as_deref(),
        faction.as_deref(),
        order.as_deref(),
        window,
    )
}

#[tauri::command]
pub fn novel_character_get(db: State<'_, Arc<Db>>, id: String) -> AppResult<NovelCharacterGot> {
    Ok(NovelCharacterGot {
        character: novel_character_get_impl(&db, &id)?,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn novel_character_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    name: String,
    aliases: String,
    intro: String,
    appearance: String,
    background: String,
    motivation: String,
    faction: String,
    status: String,
    notes: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelCharacterSaved> {
    Ok(NovelCharacterSaved {
        character: novel_character_save_impl(
            &db,
            id,
            project_id,
            name,
            aliases,
            intro,
            appearance,
            background,
            motivation,
            faction,
            status,
            notes,
            tags,
            sort_order,
        )?,
    })
}

#[tauri::command]
pub fn novel_character_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<NovelOk> {
    novel_character_delete_impl(&db, &id)?;
    Ok(NovelOk { ok: true })
}

#[tauri::command]
pub fn novel_character_relation_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    character_id: Option<String>,
) -> AppResult<NovelRelationsList> {
    Ok(NovelRelationsList {
        relations: novel_character_relation_list_impl(&db, &project_id, character_id.as_deref())?,
    })
}

#[tauri::command]
pub fn novel_character_relation_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    from_character_id: String,
    to_character_id: String,
    relation_type: String,
    description: String,
) -> AppResult<NovelRelationSaved> {
    Ok(NovelRelationSaved {
        relation: novel_character_relation_save_impl(
            &db,
            id,
            project_id,
            from_character_id,
            to_character_id,
            relation_type,
            description,
        )?,
    })
}

#[tauri::command]
pub fn novel_character_relation_delete(
    db: State<'_, Arc<Db>>,
    id: String,
) -> AppResult<NovelOk> {
    novel_character_relation_delete_impl(&db, &id)?;
    Ok(NovelOk { ok: true })
}

#[tauri::command]
pub fn novel_worldview_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    kind: Option<String>,
    query: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    order: Option<String>,
    include_kind_counts: Option<bool>,
) -> AppResult<NovelWorldviewList> {
    let window = normalize_list_window(limit, offset);
    novel_worldview_list_impl(
        &db,
        &project_id,
        kind.as_deref(),
        query.as_deref(),
        order.as_deref(),
        include_kind_counts.unwrap_or(false),
        window,
    )
}

#[tauri::command]
pub fn novel_worldview_get(db: State<'_, Arc<Db>>, id: String) -> AppResult<NovelWorldviewGot> {
    Ok(NovelWorldviewGot {
        entry: novel_worldview_get_impl(&db, &id)?,
    })
}

#[tauri::command]
pub fn novel_worldview_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    description: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelWorldviewSaved> {
    Ok(NovelWorldviewSaved {
        entry: novel_worldview_save_impl(
            &db,
            id,
            project_id,
            kind,
            name,
            description,
            tags,
            sort_order,
        )?,
    })
}

#[tauri::command]
pub fn novel_worldview_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<NovelOk> {
    novel_worldview_delete_impl(&db, &id)?;
    Ok(NovelOk { ok: true })
}

#[tauri::command]
pub fn novel_entity_ref_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    entity_type: Option<String>,
    entity_id: Option<String>,
    chapter_id: Option<String>,
) -> AppResult<NovelRefsList> {
    Ok(NovelRefsList {
        refs: novel_entity_ref_list_impl(
            &db,
            &project_id,
            entity_type.as_deref(),
            entity_id.as_deref(),
            chapter_id.as_deref(),
        )?,
    })
}

#[tauri::command]
pub fn novel_entity_ref_add(
    db: State<'_, Arc<Db>>,
    project_id: String,
    entity_type: String,
    entity_id: String,
    chapter_id: String,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelRefSaved> {
    Ok(NovelRefSaved {
        reference: novel_entity_ref_add_impl(
            &db,
            project_id,
            entity_type,
            entity_id,
            chapter_id,
            note,
            appearance_type,
            sort_order,
        )?,
    })
}

#[tauri::command]
pub fn novel_entity_ref_update(
    db: State<'_, Arc<Db>>,
    id: String,
    project_id: String,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelRefSaved> {
    Ok(NovelRefSaved {
        reference: novel_entity_ref_update_impl(
            &db,
            &id,
            &project_id,
            note,
            appearance_type,
            sort_order,
        )?,
    })
}

#[tauri::command]
pub fn novel_entity_ref_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<NovelOk> {
    novel_entity_ref_delete_impl(&db, &id)?;
    Ok(NovelOk { ok: true })
}

/// 章节资料整组重排：单事务提交，返回提交后的真实顺序。
#[tauri::command]
pub fn novel_entity_ref_reorder(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    entity_type: String,
    entity_kind: Option<String>,
    ordered_ref_ids: Vec<String>,
) -> AppResult<NovelRefsList> {
    Ok(NovelRefsList {
        refs: novel_entity_ref_reorder_impl(
            &db,
            &project_id,
            &chapter_id,
            &entity_type,
            entity_kind.as_deref(),
            &ordered_ref_ids,
        )?,
    })
}

/// 小说项目概览统计（分卷 / 章节 / 总字数 / 人物 / 地点 / 世界观 / 最近编辑 / 目标）。
#[tauri::command]
pub fn novel_overview_stats(db: State<'_, Arc<Db>>, project_id: String) -> AppResult<NovelOverviewStats> {
    novel_overview_stats_impl(&db, &project_id)
}

/// 保存全书目标字数（0 = 清除目标，概览随即不再显示完成率）。
#[tauri::command]
pub fn novel_project_goal_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    target_words: i64,
) -> AppResult<NovelOk> {
    novel_project_goal_save_impl(&db, &project_id, target_words)?;
    Ok(NovelOk { ok: true })
}

// ── 自测 ─────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::novel_arcs_threads::{
        story_thread_links_set_impl, story_thread_save_impl, story_thread_snapshot_impl,
        NovelStoryThreadDraft, NovelStoryThreadLinkDraft,
    };
    use crate::commands::project_workspace::{
        novel_chapter_save_impl, novel_volume_save_impl, workspace_project_list_impl,
        workspace_project_save_impl, workspace_project_set_status_impl, WorkspaceProject,
    };

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn novel_project(db: &Db, name: &str) -> WorkspaceProject {
        workspace_project_save_impl(
            db,
            None,
            name.to_string(),
            "novel".to_string(),
            None,
            None,
            None,
        )
        .expect("创建小说项目")
    }

    fn other_project(db: &Db, name: &str, kind: &str) -> WorkspaceProject {
        workspace_project_save_impl(
            db,
            None,
            name.to_string(),
            kind.to_string(),
            None,
            None,
            None,
        )
        .expect("创建项目")
    }

    fn save_character(db: &Db, project_id: &str, name: &str, tags: &[&str]) -> NovelCharacter {
        novel_character_save_impl(
            db,
            None,
            project_id.to_string(),
            name.to_string(),
            "别名".into(),
            "简介".into(),
            "外貌".into(),
            "背景".into(),
            "动机".into(),
            "阵营".into(),
            "active".into(),
            "备注".into(),
            tags.iter().map(|t| t.to_string()).collect(),
            None,
        )
        .expect("保存人物")
    }

    fn chapter_exists(db: &Db, id: &str) -> AppResult<bool> {
        db.with_read(|conn| {
            let found: Option<()> = conn
                .query_row(
                    "SELECT 1 FROM novel_chapters WHERE id = ?1",
                    params![id],
                    |_| Ok(()),
                )
                .optional()?;
            Ok(found.is_some())
        })
    }

    #[test]
    fn character_save_read_update_and_project_isolation() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");

        let hero = save_character(&db, &a.id, "林雷", &["主角", "少年"]);
        assert_eq!(hero.name, "林雷");
        assert_eq!(hero.tags, vec!["主角", "少年"]);
        assert_eq!(hero.status, "active");

        // 读出一致。
        let got = novel_character_get_impl(&db, &hero.id).unwrap();
        assert_eq!(got.intro, "简介");
        assert_eq!(got.faction, "阵营");

        // 更新：改名与标签。
        let updated = novel_character_save_impl(
            &db,
            Some(hero.id.clone()),
            a.id.clone(),
            "林雷·巴鲁克".into(),
            "".into(),
            "简介更新".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "missing".into(),
            "".into(),
            vec!["主角".to_string()],
            None,
        )
        .unwrap();
        assert_eq!(updated.name, "林雷·巴鲁克");
        assert_eq!(updated.status, "missing");
        assert_eq!(updated.tags, vec!["主角"]);

        // 项目隔离：B 项目列表看不到 A 的人物。
        let list_b = novel_character_list_vec_impl(&db, &b.id, None).unwrap();
        assert!(list_b.is_empty());
        let list_a = novel_character_list_vec_impl(&db, &a.id, None).unwrap();
        assert_eq!(list_a.len(), 1);

        // 跨项目写入被拒绝。
        let cross = novel_character_save_impl(
            &db,
            Some(hero.id.clone()),
            b.id.clone(),
            "串项目".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "active".into(),
            "".into(),
            vec![],
            None,
        );
        assert!(cross.is_err());
    }

    #[test]
    fn list_is_limited_and_server_search_filters() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");

        for i in 0..505 {
            save_character(&db, &a.id, &format!("角色{i}"), &[]);
        }
        save_character(&db, &a.id, "林雷·主角", &["主角"]);

        // 列表限量 200，避免把整本书读进内存。
        let all = novel_character_list_vec_impl(&db, &a.id, None).unwrap();
        assert_eq!(all.len(), DEFAULT_LIST_LIMIT as usize);

        // 服务端按姓名检索：500+ 条量级下仍能命中目标条目。
        let found = novel_character_list_vec_impl(&db, &a.id, Some("林雷")).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "林雷·主角");

        // 标签关键词同样可检索。
        let by_tag = novel_character_list_vec_impl(&db, &a.id, Some("主角")).unwrap();
        assert_eq!(by_tag.len(), 1);
    }

    #[test]
    fn relations_bidirectional_and_unbind_keeps_characters() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let x = save_character(&db, &a.id, "甲", &[]);
        let y = save_character(&db, &a.id, "乙", &[]);

        let rel = novel_character_relation_save_impl(
            &db,
            None,
            a.id.clone(),
            x.id.clone(),
            y.id.clone(),
            "friend".into(),
            "挚友".into(),
        )
        .unwrap();
        assert_eq!(rel.from_name, "甲");
        assert_eq!(rel.to_name, "乙");

        // 双向可查：从乙的角度也能看到这条关系。
        let rels_of_x = novel_character_relation_list_impl(&db, &a.id, Some(&x.id)).unwrap();
        let rels_of_y = novel_character_relation_list_impl(&db, &a.id, Some(&y.id)).unwrap();
        assert_eq!(rels_of_x.len(), 1);
        assert_eq!(rels_of_y.len(), 1);

        // 解绑关系：两个人物都还在。
        novel_character_relation_delete_impl(&db, &rel.id).unwrap();
        assert!(novel_character_get_impl(&db, &x.id).is_ok());
        assert!(novel_character_get_impl(&db, &y.id).is_ok());
        assert!(novel_character_relation_list_impl(&db, &a.id, None).unwrap().is_empty());

        // 自己关联自己被拒绝；非法关系类型被拒绝。
        assert!(novel_character_relation_save_impl(
            &db,
            None,
            a.id.clone(),
            x.id.clone(),
            x.id.clone(),
            "friend".into(),
            "".into(),
        )
        .is_err());
        assert!(novel_character_relation_save_impl(
            &db,
            None,
            a.id.clone(),
            x.id.clone(),
            y.id.clone(),
            "rivals".into(),
            "".into(),
        )
        .is_err());
    }

    #[test]
    fn relation_update_retains_ownership_and_rejects_cross_project() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let x = save_character(&db, &a.id, "甲", &[]);
        let y = save_character(&db, &a.id, "乙", &[]);
        let z = save_character(&db, &a.id, "丙", &[]);

        let rel = novel_character_relation_save_impl(
            &db,
            None,
            a.id.clone(),
            x.id.clone(),
            y.id.clone(),
            "friend".into(),
            "挚友".into(),
        )
        .unwrap();

        // 修改关系：换另一端人物、换类型与描述，应在同项目内生效。
        let updated = novel_character_relation_save_impl(
            &db,
            Some(rel.id.clone()),
            a.id.clone(),
            x.id.clone(),
            z.id.clone(),
            "enemy".into(),
            "宿敌".into(),
        )
        .unwrap();
        assert_eq!(updated.to_character_id, z.id);
        assert_eq!(updated.relation_type, "enemy");
        assert_eq!(updated.description, "宿敌");

        // 旧的乙侧关系已解除，甲→丙可双向查到。
        assert!(novel_character_relation_list_impl(&db, &a.id, Some(&y.id)).unwrap().is_empty());
        let rels_of_z = novel_character_relation_list_impl(&db, &a.id, Some(&z.id)).unwrap();
        assert_eq!(rels_of_z.len(), 1);

        // 跨项目改挂：关系归属与人物归属复核拒绝，原关系保持不变。
        let b = novel_project(&db, "小说 B");
        let w = save_character(&db, &b.id, "丁", &[]);
        assert!(novel_character_relation_save_impl(
            &db,
            Some(rel.id.clone()),
            b.id.clone(),
            x.id.clone(),
            w.id.clone(),
            "enemy".into(),
            "".into(),
        )
        .is_err());
        let unchanged = novel_character_relation_list_impl(&db, &a.id, None).unwrap();
        assert_eq!(unchanged.len(), 1);
        assert_eq!(unchanged[0].to_character_id, z.id);

        // 不存在的关系 ID 返回错误。
        assert!(novel_character_relation_save_impl(
            &db,
            Some("no-such-relation".into()),
            a.id.clone(),
            x.id.clone(),
            z.id.clone(),
            "enemy".into(),
            "".into(),
        )
        .is_err());
    }

    #[test]
    fn worldview_crud_kind_filter_and_tags() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");

        let kingdom = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "faction".into(),
            "艾尔王国".into(),
            "大陆北部强权".into(),
            vec!["人类".into()],
            None,
        )
        .unwrap();
        let sword = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "item".into(),
            "灰烬之剑".into(),
            "传世利器".into(),
            vec!["武器".into(), "传说".into()],
            None,
        )
        .unwrap();

        let all = novel_worldview_list_vec_impl(&db, &a.id, None, None).unwrap();
        assert_eq!(all.len(), 2);
        let factions = novel_worldview_list_vec_impl(&db, &a.id, Some("faction"), None).unwrap();
        assert_eq!(factions.len(), 1);
        assert_eq!(factions[0].id, kingdom.id);
        let items = novel_worldview_list_vec_impl(&db, &a.id, Some("item"), None).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].tags, vec!["武器", "传说"]);

        // 非法类型拒绝。
        assert!(novel_worldview_list_vec_impl(&db, &a.id, Some("planet"), None).is_err());

        // 更新描述。
        let updated = novel_worldview_save_impl(
            &db,
            Some(sword.id.clone()),
            a.id.clone(),
            "item".into(),
            "灰烬之剑·改".into(),
            "重铸后".into(),
            vec!["武器".into()],
            None,
        )
        .unwrap();
        assert_eq!(updated.name, "灰烬之剑·改");
        assert_eq!(updated.tags, vec!["武器"]);
    }

    #[test]
    fn refs_link_chapter_unbind_keeps_entity_and_chapter() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
        let chapter = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let hero = save_character(&db, &a.id, "林雷", &[]);
        let kingdom = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "faction".into(),
            "艾尔王国".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();

        let char_ref = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            chapter.id.clone(),
            Some("首次登场".into()),
            Some("on_stage".into()),
            None,
        )
        .unwrap();
        let world_ref = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "worldview".into(),
            kingdom.id.clone(),
            chapter.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();

        // 按实体查询：人物的章节引用。
        let hero_refs =
            novel_entity_ref_list_impl(&db, &a.id, Some("character"), Some(&hero.id), None)
                .unwrap();
        assert_eq!(hero_refs.len(), 1);
        assert_eq!(hero_refs[0].chapter_title, "第一章");
        assert_eq!(hero_refs[0].volume_title, "第一卷");
        assert_eq!(hero_refs[0].entity_name, "林雷");
        assert_eq!(hero_refs[0].appearance_type, "on_stage");

        let all_refs = novel_entity_ref_list_impl(&db, &a.id, None, None, None).unwrap();
        assert_eq!(all_refs.len(), 2);
        // 世界观引用不参与人物出现类型。
        let world_row = all_refs
            .iter()
            .find(|r| r.entity_type == "worldview")
            .expect("世界观引用");
        assert_eq!(world_row.appearance_type, "");
        assert_eq!(world_row.entity_kind, "faction");

        // 解绑引用：人物、设定、章节全部保留。
        novel_entity_ref_delete_impl(&db, &char_ref.id).unwrap();
        assert!(novel_character_get_impl(&db, &hero.id).is_ok());
        assert!(chapter_exists(&db, &chapter.id).unwrap());
        assert!(
            novel_entity_ref_list_impl(&db, &a.id, Some("character"), Some(&hero.id), None)
                .unwrap()
                .is_empty()
        );

        // 解绑后同一实体同一章节可重新关联（不残留唯一约束幽灵）。
        let readd = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            chapter.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(readd.chapter_id, chapter.id);
        assert_eq!(readd.appearance_type, "on_stage");

        // 删除设定会清理其引用，但章节保留。
        novel_worldview_delete_impl(&db, &kingdom.id).unwrap();
        assert!(
            novel_entity_ref_list_impl(&db, &a.id, Some("worldview"), Some(&kingdom.id), None)
                .unwrap()
                .is_empty()
        );
        assert!(chapter_exists(&db, &chapter.id).unwrap());
        let _ = world_ref;
    }

    #[test]
    fn archived_project_is_readonly_and_wrong_kind_rejected() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let other = other_project(&db, "游戏项目", "game");

        let hero = save_character(&db, &a.id, "林雷", &[]);
        let kingdom = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "faction".into(),
            "艾尔王国".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();

        // 非小说类型项目写入被门禁拒绝。
        assert!(novel_character_save_impl(
            &db,
            None,
            other.id.clone(),
            "串类型".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "active".into(),
            "".into(),
            vec![],
            None,
        )
        .is_err());

        workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();

        // 归档后读取仍允许。
        assert!(novel_character_list_vec_impl(&db, &a.id, None).is_ok());
        assert!(novel_worldview_list_vec_impl(&db, &a.id, None, None).is_ok());
        assert!(novel_entity_ref_list_impl(&db, &a.id, None, None, None).is_ok());

        // 归档后所有写入拒绝。
        assert!(novel_character_save_impl(
            &db,
            Some(hero.id.clone()),
            a.id.clone(),
            "改名".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "active".into(),
            "".into(),
            vec![],
            None,
        )
        .is_err());
        assert!(novel_character_delete_impl(&db, &hero.id).is_err());
        assert!(novel_worldview_save_impl(
            &db,
            Some(kingdom.id.clone()),
            a.id.clone(),
            "faction".into(),
            "改名".into(),
            "".into(),
            vec![],
            None,
        )
        .is_err());
        assert!(novel_worldview_delete_impl(&db, &kingdom.id).is_err());
        assert!(novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            "missing-chapter".into(),
            None,
            None,
            None,
        )
        .is_err());
    }

    #[test]
    fn novel_b2_tables_roundtrip_in_full_and_quick_backup() {
        use crate::commands::backup::{read_bundle, write_bundle, BackupKind, BackupSources};
        use crate::commands::data::{import_parsed_with, validate_bundle, ImportOptions};

        let db = memdb();
        let a = novel_project(&db, "小说备份");
        let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
        let chapter = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let hero = save_character(&db, &a.id, "林雷", &["主角"]);
        let ally = save_character(&db, &a.id, "艾米", &[]);
        let rel = novel_character_relation_save_impl(
            &db,
            None,
            a.id.clone(),
            hero.id.clone(),
            ally.id.clone(),
            "friend".into(),
            "挚友".into(),
        )
        .unwrap();
        let kingdom = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "faction".into(),
            "艾尔王国".into(),
            "北部强权".into(),
            vec!["人类".into()],
            None,
        )
        .unwrap();
        let _ref = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            chapter.id.clone(),
            Some("登场".into()),
            Some("mentioned".into()),
            Some(4),
        )
        .unwrap();
        // v97 新增：全书目标字数必须随 Full / Quick 备份完整往返。
        novel_project_goal_save_impl(&db, &a.id, 1_200_000).unwrap();

        let dir = std::env::temp_dir().join(format!(
            "td-novel-b2-backup-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let target = dir.join(format!("{}.json", kind.as_str()));
            write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
            let staging = dir.join(format!("staging-{}", kind.as_str()));
            std::fs::create_dir_all(&staging).unwrap();
            let read = read_bundle(&target, &staging).unwrap();

            let dst = memdb();
            let parsed = validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
            import_parsed_with(
                &dst,
                parsed,
                &ImportOptions {
                    allow_extended: true,
                    commit_marker: None,
                },
            )
            .unwrap();

            let restored_project = workspace_project_list_impl(&dst, None).unwrap();
            assert_eq!(restored_project.len(), 1);
            let pid = restored_project[0].id.clone();

            let characters = novel_character_list_vec_impl(&dst, &pid, None).unwrap();
            assert_eq!(characters.len(), 2, "{:?} 恢复后人物丢失", kind);
            let restored_hero = characters.iter().find(|c| c.name == "林雷").unwrap();
            assert_eq!(restored_hero.tags, vec!["主角"]);
            assert_eq!(restored_hero.background, "背景");

            let relations = novel_character_relation_list_impl(&dst, &pid, None).unwrap();
            assert_eq!(relations.len(), 1, "{:?} 恢复后关系丢失", kind);
            assert_eq!(relations[0].description, "挚友");
            let _ = rel.id;

            let entries = novel_worldview_list_vec_impl(&dst, &pid, None, None).unwrap();
            assert_eq!(entries.len(), 1, "{:?} 恢复后设定丢失", kind);
            assert_eq!(entries[0].name, "艾尔王国");
            assert_eq!(entries[0].description, "北部强权");
            let _ = kingdom.id;

            let refs = novel_entity_ref_list_impl(&dst, &pid, None, None, None).unwrap();
            assert_eq!(refs.len(), 1, "{:?} 恢复后章节引用丢失", kind);
            assert_eq!(refs[0].chapter_title, "第一章");
            assert_eq!(refs[0].volume_title, "第一卷", "{:?} 卷名未还原", kind);
            // v95 新列必须随 Full / Quick 备份完整往返（SELECT * 导出，列名恢复）。
            assert_eq!(
                refs[0].appearance_type, "mentioned",
                "{:?} 恢复后出现类型丢失",
                kind
            );
            assert_eq!(refs[0].sort_order, 4, "{:?} 恢复后章节内排序丢失", kind);
            assert_eq!(refs[0].note, "登场", "{:?} 恢复后章节备注丢失", kind);

            let stats = novel_overview_stats_impl(&dst, &pid).unwrap();
            assert_eq!(
                stats.target_words,
                Some(1_200_000),
                "{:?} 恢复后全书目标字数丢失",
                kind
            );
        }

        std::fs::remove_dir_all(&dir).ok();
    }

    /// v95：章节资料的出现类型、章节内排序与章节专属备注。
    ///
    /// 覆盖：白名单、世界观引用拒绝出现类型、重复关联、跨项目实体/章节、
    /// 备注/排序/类型更新、人物档案修改不影响章节备注、解绑不删实体、删章级联、归档只读。
    #[test]
    fn novel_chapter_refs_track_appearance_note_and_order() {
        use crate::commands::project_workspace::novel_chapter_delete_impl;

        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");
        let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
        let ch1 = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let ch2 = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第二章".into(),
            None,
        )
        .unwrap();
        let other_volume =
            novel_volume_save_impl(&db, None, b.id.clone(), "B 卷".into(), None).unwrap();
        let other_chapter = novel_chapter_save_impl(
            &db,
            None,
            b.id.clone(),
            Some(other_volume.id.clone()),
            "B 第一章".into(),
            None,
        )
        .unwrap();
        let hero = save_character(&db, &a.id, "林雷", &[]);
        let ally = save_character(&db, &a.id, "艾米", &[]);
        let outsider = save_character(&db, &b.id, "外项目人物", &[]);
        let gate = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "location".into(),
            "青云宗山门".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();
        let faction = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "faction".into(),
            "青云宗".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();

        let hero_ch1 = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            ch1.id.clone(),
            Some("本章初登场".into()),
            Some("on_stage".into()),
            None,
        )
        .unwrap();
        assert_eq!(hero_ch1.volume_title, "第一卷");
        assert_eq!(hero_ch1.appearance_type, "on_stage");
        assert_eq!(hero_ch1.sort_order, 0);

        // 同章节同类资料默认追加到末尾；跨章节重新从 0 开始。
        let ally_ch1 = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            ally.id.clone(),
            ch1.id.clone(),
            None,
            Some("mentioned".into()),
            None,
        )
        .unwrap();
        assert_eq!(ally_ch1.sort_order, 1);
        let hero_ch2 = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            ch2.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(hero_ch2.sort_order, 0, "章节内排序必须按章独立");
        assert_eq!(hero_ch2.appearance_type, "on_stage", "缺省为实际出场");

        let gate_ch1 = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "worldview".into(),
            gate.id.clone(),
            ch1.id.clone(),
            Some("山门初现".into()),
            None,
            None,
        )
        .unwrap();
        assert_eq!(gate_ch1.appearance_type, "", "世界观引用不使用人物出现类型");
        assert_eq!(gate_ch1.entity_kind, "location");
        let faction_ch1 = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "worldview".into(),
            faction.id.clone(),
            ch1.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(faction_ch1.entity_kind, "faction");

        // 非法出现类型拒绝（白名单）。
        assert!(novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            other_chapter.id.clone(),
            None,
            Some("ghost".into()),
            None,
        )
        .is_err());
        // 世界观引用不接受人物出现类型。
        assert!(novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "worldview".into(),
            faction.id.clone(),
            other_chapter.id.clone(),
            None,
            Some("on_stage".into()),
            None,
        )
        .is_err());
        // 重复关联 → Conflict（唯一约束 + 明确错误）。
        assert!(matches!(
            novel_entity_ref_add_impl(
                &db,
                a.id.clone(),
                "character".into(),
                hero.id.clone(),
                ch1.id.clone(),
                None,
                None,
                None,
            ),
            Err(AppError::Conflict(_))
        ));
        // 跨项目实体与跨项目章节一律拒绝。
        assert!(novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            outsider.id.clone(),
            ch1.id.clone(),
            None,
            None,
            None,
        )
        .is_err());
        assert!(novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            other_chapter.id.clone(),
            None,
            None,
            None,
        )
        .is_err());

        // 章节筛选：只返回本章引用；组合筛选只返回命中的那一行。
        let ch1_refs = novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch1.id)).unwrap();
        assert_eq!(ch1_refs.len(), 4);
        assert!(ch1_refs.iter().all(|r| r.chapter_id == ch1.id));
        let combo = novel_entity_ref_list_impl(
            &db,
            &a.id,
            Some("character"),
            Some(&hero.id),
            Some(&ch1.id),
        )
        .unwrap();
        assert_eq!(combo.len(), 1);
        assert_eq!(combo[0].id, hero_ch1.id);
        // 他项目章节 ID 不是「空列表」，而是明确拒绝。
        assert!(
            novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&other_chapter.id)).is_err()
        );

        // 更新：备注 / 出现类型 / 排序；未提供的字段保持原值。
        let updated = novel_entity_ref_update_impl(
            &db,
            &hero_ch1.id,
            &a.id,
            Some("改为回忆".into()),
            Some("flashback".into()),
            Some(9),
        )
        .unwrap();
        assert_eq!(updated.note, "改为回忆");
        assert_eq!(updated.appearance_type, "flashback");
        assert_eq!(updated.sort_order, 9);
        let note_only = novel_entity_ref_update_impl(
            &db,
            &hero_ch1.id,
            &a.id,
            Some("再改一次".into()),
            None,
            None,
        )
        .unwrap();
        assert_eq!(note_only.appearance_type, "flashback");
        assert_eq!(note_only.sort_order, 9);
        assert!(novel_entity_ref_update_impl(
            &db,
            &hero_ch1.id,
            &a.id,
            None,
            Some("ghost".into()),
            None,
        )
        .is_err());
        assert!(
            novel_entity_ref_update_impl(&db, &hero_ch1.id, &b.id, None, None, Some(1)).is_err(),
            "跨项目更新必须拒绝"
        );
        assert!(novel_entity_ref_update_impl(
            &db,
            &gate_ch1.id,
            &a.id,
            None,
            Some("on_stage".into()),
            None,
        )
        .is_err());
        assert!(
            novel_entity_ref_update_impl(&db, &hero_ch1.id, &a.id, None, None, None).is_err(),
            "没有字段的更新应直接拒绝"
        );

        // 修改全局人物档案：章节备注与出现类型属于引用行，不受影响。
        novel_character_save_impl(
            &db,
            Some(hero.id.clone()),
            a.id.clone(),
            "林雷改名".into(),
            "新别名".into(),
            "新简介".into(),
            "新外貌".into(),
            "新背景".into(),
            "新动机".into(),
            "新阵营".into(),
            "dead".into(),
            "新备注".into(),
            vec!["主角".into()],
            None,
        )
        .unwrap();
        let after_profile =
            novel_entity_ref_list_impl(&db, &a.id, Some("character"), Some(&hero.id), None).unwrap();
        assert_eq!(after_profile.len(), 2);
        let ch1_row = after_profile
            .iter()
            .find(|r| r.chapter_id == ch1.id)
            .expect("第一章引用");
        assert_eq!(ch1_row.appearance_type, "flashback");
        assert_eq!(ch1_row.note, "再改一次");
        assert_eq!(ch1_row.entity_name, "林雷改名");

        // 解绑只删引用：人物与章节保留。
        novel_entity_ref_delete_impl(&db, &ally_ch1.id).unwrap();
        assert!(novel_character_get_impl(&db, &ally.id).is_ok());
        assert!(chapter_exists(&db, &ch1.id).unwrap());

        // 删除章节级联删除其引用，人物与设定保留。
        novel_chapter_delete_impl(&db, &ch2.id).unwrap();
        assert!(novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch2.id)).is_err());
        assert!(novel_character_get_impl(&db, &hero.id).is_ok());
        assert!(novel_worldview_get_impl(&db, &gate.id).is_ok());

        // 归档后引用写入一律拒绝，读取仍允许。
        workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();
        assert!(novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            ally.id.clone(),
            ch1.id.clone(),
            None,
            None,
            None,
        )
        .is_err());
        assert!(novel_entity_ref_update_impl(
            &db,
            &hero_ch1.id,
            &a.id,
            Some("归档改备注".into()),
            None,
            None,
        )
        .is_err());
        assert!(novel_entity_ref_delete_impl(&db, &hero_ch1.id).is_err());
        assert!(novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch1.id)).is_ok());
    }

    /// 章节资料重排（第三轮）：整组单事务提交，任何非法请求都必须完整回滚。
    #[test]
    fn entity_ref_reorder_is_atomic_and_group_scoped() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");
        let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
        let ch1 = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let ch2 = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第二章".into(),
            None,
        )
        .unwrap();
        let b_volume = novel_volume_save_impl(&db, None, b.id.clone(), "B 卷".into(), None).unwrap();
        let b_chapter = novel_chapter_save_impl(
            &db,
            None,
            b.id.clone(),
            Some(b_volume.id.clone()),
            "B 第一章".into(),
            None,
        )
        .unwrap();

        let hero = save_character(&db, &a.id, "林雷", &[]);
        let ally = save_character(&db, &a.id, "艾米", &[]);
        let third = save_character(&db, &a.id, "贝贝", &[]);
        let outsider = save_character(&db, &b.id, "外项目人物", &[]);
        let gate = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "location".into(),
            "青云宗山门".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();
        let backhill = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "location".into(),
            "后山禁地".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();
        let faction = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "faction".into(),
            "青云宗".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();

        let add = |entity_type: &str, entity_id: &str, chapter_id: &str| {
            novel_entity_ref_add_impl(
                &db,
                a.id.clone(),
                entity_type.to_string(),
                entity_id.to_string(),
                chapter_id.to_string(),
                None,
                None,
                None,
            )
            .unwrap()
        };

        let hero_ref = add("character", &hero.id, &ch1.id);
        let ally_ref = add("character", &ally.id, &ch1.id);
        let third_ref = add("character", &third.id, &ch1.id);
        let hero_ch2 = add("character", &hero.id, &ch2.id);
        let gate_ref = add("worldview", &gate.id, &ch1.id);
        let backhill_ref = add("worldview", &backhill.id, &ch1.id);
        let faction_ref = add("worldview", &faction.id, &ch1.id);
        assert_eq!(
            (hero_ref.sort_order, ally_ref.sort_order, third_ref.sort_order),
            (0, 1, 2),
            "人物按章节 + 类型分组追加"
        );
        // 统一口径：世界观按 kind 分别从 0 开始，地点组不被势力组占位。
        assert_eq!(gate_ref.sort_order, 0, "地点组独立计数");
        assert_eq!(backhill_ref.sort_order, 1, "第二个地点追加到地点组末尾");
        assert_eq!(faction_ref.sort_order, 0, "势力组独立计数，不与地点混排");

        // 正常重排：整组提交后 sort_order 变成连续 0..n-1。
        let reordered = novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[
                third_ref.id.clone(),
                hero_ref.id.clone(),
                ally_ref.id.clone(),
            ],
        )
        .unwrap();
        assert_eq!(
            reordered.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            vec![third_ref.id.as_str(), hero_ref.id.as_str(), ally_ref.id.as_str()]
        );
        assert_eq!(
            reordered.iter().map(|r| r.sort_order).collect::<Vec<_>>(),
            vec![0, 1, 2]
        );
        // 其他章节与其他分组不受影响。
        let ch2_refs = novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch2.id)).unwrap();
        assert_eq!(ch2_refs.len(), 1);
        assert_eq!(ch2_refs[0].sort_order, 0);
        let locations = novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch1.id))
            .unwrap()
            .into_iter()
            .filter(|r| r.entity_kind == "location")
            .collect::<Vec<_>>();
        assert_eq!(locations.len(), 2);
        assert_eq!(locations[0].sort_order, 0, "地点组顺序未受人物重排影响");

        // 世界观按 kind 重排：只提交地点组，势力组不受影响。
        let locations_after = novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "worldview",
            Some("location"),
            &[backhill_ref.id.clone(), gate_ref.id.clone()],
        )
        .unwrap();
        assert_eq!(locations_after[0].id, backhill_ref.id);
        let faction_after = novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch1.id))
            .unwrap()
            .into_iter()
            .find(|r| r.entity_id == faction.id)
            .expect("势力引用仍在");
        assert_eq!(faction_after.sort_order, 0, "势力组顺序不变");

        // 记录当前顺序，后面每个非法请求都必须保持它不变（完整回滚）。
        let snapshot = || -> Vec<(String, i64)> {
            db.with_read(|conn| read_ref_group(conn, &a.id, &ch1.id, "character", None))
                .unwrap()
                .into_iter()
                .map(|r| (r.id, r.sort_order))
                .collect()
        };
        let before_order = snapshot();

        // 重复 ID。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[
                hero_ref.id.clone(),
                hero_ref.id.clone(),
                ally_ref.id.clone(),
            ],
        )
        .is_err());
        // 缺少成员（只提交 2/3）。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[hero_ref.id.clone(), ally_ref.id.clone()],
        )
        .is_err());
        // 多出成员：混入第二章的引用。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[
                hero_ref.id.clone(),
                ally_ref.id.clone(),
                third_ref.id.clone(),
                hero_ch2.id.clone(),
            ],
        )
        .is_err());
        // 跨项目引用：B 项目人物引用（先建一条合法引用）。
        let outsider_ref = novel_entity_ref_add_impl(
            &db,
            b.id.clone(),
            "character".into(),
            outsider.id.clone(),
            b_chapter.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[
                hero_ref.id.clone(),
                ally_ref.id.clone(),
                outsider_ref.id.clone(),
            ],
        )
        .is_err());
        // 空列表。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[],
        )
        .is_err());
        // 世界观：把势力 ID 塞进地点组。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "worldview",
            Some("location"),
            &[gate_ref.id.clone(), faction_ref.id.clone()],
        )
        .is_err());
        // 世界观重排不指定 kind（分组口径不明确）。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "worldview",
            None,
            &[gate_ref.id.clone(), backhill_ref.id.clone()],
        )
        .is_err());
        // 人物组传 kind。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            Some("location"),
            &[
                hero_ref.id.clone(),
                ally_ref.id.clone(),
                third_ref.id.clone(),
            ],
        )
        .is_err());
        // 章节不属于该项目。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &b_chapter.id,
            "character",
            None,
            &[outsider_ref.id.clone()],
        )
        .is_err());
        // 非法实体类型。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "prophecy",
            None,
            &[hero_ref.id.clone(), ally_ref.id.clone(), third_ref.id.clone()],
        )
        .is_err());

        // 全部非法请求都没有改动顺序。
        assert_eq!(
            snapshot(),
            before_order,
            "任一步失败必须完整回滚，顺序不能出现半成功"
        );

        // 归档项目：只读，重排同样拒绝。
        workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[ally_ref.id.clone(), hero_ref.id.clone(), third_ref.id.clone()],
        )
        .is_err());
        workspace_project_set_status_impl(&db, &a.id, "active".into()).unwrap();

        // 跨项目重排（拿 B 项目身份改 A 的章节）被拒绝。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &b.id,
            &ch1.id,
            "character",
            None,
            &[hero_ref.id.clone(), ally_ref.id.clone(), third_ref.id.clone()],
        )
        .is_err());
    }

    /// 排序的实体归属校验（第四轮）：引用行所属项目必须与实体所属项目完全一致。
    ///
    /// 历史脏数据/跨项目伪造可能留下「项目 A 的引用行指向项目 B 的人物」，
    /// 这种行在前面的项目/章节/类型/kind 校验里全部合法，只有对照实体 owner 才能发现。
    #[test]
    fn entity_ref_reorder_rejects_foreign_or_missing_entity_owner() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");
        let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
        let ch1 = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let b_volume = novel_volume_save_impl(&db, None, b.id.clone(), "B 卷".into(), None).unwrap();
        let b_chapter = novel_chapter_save_impl(
            &db,
            None,
            b.id.clone(),
            Some(b_volume.id.clone()),
            "B 第一章".into(),
            None,
        )
        .unwrap();

        let hero = save_character(&db, &a.id, "林雷", &[]);
        let b_hero = save_character(&db, &b.id, "外项目人物", &[]);
        let gate = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "location".into(),
            "青云宗山门".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();
        let b_gate = novel_worldview_save_impl(
            &db,
            None,
            b.id.clone(),
            "location".into(),
            "B 地点".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();

        let hero_ref = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            ch1.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();
        let gate_ref = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "worldview".into(),
            gate.id.clone(),
            ch1.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();

        // 直接用 SQL 写入异常引用行：只有这样才能绕过 add 的归属校验，复现历史脏数据。
        let now = now_iso();
        let insert_raw = |id: &str, entity_type: &str, entity_id: &str, order: i64| {
            db.with_transaction(|conn| {
                conn.execute(
                    "INSERT INTO novel_entity_refs
                     (id, project_id, entity_type, entity_id, chapter_id, note,
                      appearance_type, sort_order, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8)",
                    params![
                        id,
                        a.id,
                        entity_type,
                        entity_id,
                        ch1.id,
                        if entity_type == "character" { "on_stage" } else { "" },
                        order,
                        now
                    ],
                )?;
                Ok(())
            })
            .unwrap();
        };
        insert_raw("ref-foreign-character", "character", &b_hero.id, 9);
        insert_raw("ref-foreign-worldview", "worldview", &b_gate.id, 9);
        insert_raw("ref-ghost-character", "character", "missing-character", 8);
        insert_raw("ref-ghost-worldview", "worldview", "missing-worldview", 8);

        let order_of = |entity_type: &str| -> Vec<(String, i64)> {
            db.with_read(|conn| read_ref_group(conn, &a.id, &ch1.id, entity_type, None))
                .unwrap()
                .into_iter()
                .map(|row| (row.id, row.sort_order))
                .collect()
        };
        let char_order = order_of("character");
        let world_order = order_of("worldview");

        // 1) 项目 A 引用行指向项目 B 人物：拒绝，顺序不变。
        assert!(
            novel_entity_ref_reorder_impl(
                &db,
                &a.id,
                &ch1.id,
                "character",
                None,
                &[hero_ref.id.clone(), "ref-foreign-character".into()],
            )
            .is_err(),
            "跨项目人物必须被拒绝"
        );
        // 2) 项目 A 引用行指向项目 B 世界观条目（kind=location 完全正确，只有 owner 错）：拒绝。
        assert!(
            novel_entity_ref_reorder_impl(
                &db,
                &a.id,
                &ch1.id,
                "worldview",
                Some("location"),
                &[gate_ref.id.clone(), "ref-foreign-worldview".into()],
            )
            .is_err(),
            "kind 正确但实体归属错误必须被拒绝"
        );
        // 3) 人物实体不存在。
        assert!(
            novel_entity_ref_reorder_impl(
                &db,
                &a.id,
                &ch1.id,
                "character",
                None,
                &[hero_ref.id.clone(), "ref-ghost-character".into()],
            )
            .is_err(),
            "人物实体不存在必须被拒绝"
        );
        // 4) 世界观实体不存在。
        assert!(
            novel_entity_ref_reorder_impl(
                &db,
                &a.id,
                &ch1.id,
                "worldview",
                Some("location"),
                &[gate_ref.id.clone(), "ref-ghost-worldview".into()],
            )
            .is_err(),
            "世界观实体不存在必须被拒绝"
        );
        // 5) 合法归属仍然可以重排（证明新增校验没有误伤正常数据）。
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[
                hero_ref.id.clone(),
                "ref-foreign-character".into(),
                "ref-ghost-character".into(),
            ],
        )
        .is_err());

        // 所有拒绝都发生在事务内，排序必须保持原样。
        assert_eq!(order_of("character"), char_order, "人物组顺序必须不变");
        assert_eq!(order_of("worldview"), world_order, "世界观组顺序必须不变");

        // 清理异常行后，合法组仍可正常重排。
        db.with_transaction(|conn| {
            conn.execute(
                "DELETE FROM novel_entity_refs
                 WHERE id IN ('ref-foreign-character','ref-foreign-worldview',
                              'ref-ghost-character','ref-ghost-worldview')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        let single = novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[hero_ref.id.clone()],
        )
        .unwrap();
        assert_eq!(single[0].sort_order, 0);
        let single_gate = novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "worldview",
            Some("location"),
            &[gate_ref.id.clone()],
        )
        .unwrap();
        assert_eq!(single_gate[0].sort_order, 0);

        // 项目 B 自身引用仍然合法（校验按 owner 而不是按“跨项目即拒绝”）。
        let b_ref = novel_entity_ref_add_impl(
            &db,
            b.id.clone(),
            "worldview".into(),
            b_gate.id.clone(),
            b_chapter.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();
        assert!(novel_entity_ref_reorder_impl(
            &db,
            &b.id,
            &b_chapter.id,
            "worldview",
            Some("location"),
            &[b_ref.id.clone()],
        )
        .is_ok());
    }

    /// 小说概览统计（第三轮）：整表聚合口径、近 7 天窗口、目标有无时的展示前提。
    #[test]
    fn overview_stats_aggregate_and_hide_rate_without_goal() {
        use crate::commands::project_workspace::{novel_chapter_list_impl, novel_chapter_save_content_impl};

        let db = memdb();
        let a = novel_project(&db, "小说统计");
        // 概览只服务小说项目：用项目类型把「别的领域」挡在外面。
        let other = other_project(&db, "非小说项目", "game");
        let v1 = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
        let v2 = novel_volume_save_impl(&db, None, a.id.clone(), "第二卷".into(), None).unwrap();
        let ch1 = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(v1.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let ch2 = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(v2.id.clone()),
            "第二章".into(),
            None,
        )
        .unwrap();
        novel_chapter_save_content_impl(&db, &ch1.id, "林雷走进了山门。".into()).unwrap();
        novel_chapter_save_content_impl(&db, &ch2.id, "后山的风很冷，他把斗篷拉紧。".into())
            .unwrap();
        let hero = save_character(&db, &a.id, "林雷", &[]);
        save_character(&db, &a.id, "艾米", &[]);
        novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "location".into(),
            "青云宗山门".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();
        novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "location".into(),
            "后山禁地".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();
        novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "faction".into(),
            "青云宗".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();

        let words_of = |chapter_id: &str| -> i64 {
            novel_chapter_list_impl(&db, &a.id)
                .unwrap()
                .into_iter()
                .find(|row| row.id == chapter_id)
                .map(|row| row.word_count)
                .unwrap_or(0)
        };
        let ch1_words = words_of(&ch1.id);
        let ch2_words = words_of(&ch2.id);
        assert!(ch1_words > 0 && ch2_words > 0, "正文保存必须维护 word_count");

        let stats = novel_overview_stats_impl(&db, &a.id).unwrap();
        assert_eq!(stats.volumes, 2);
        assert_eq!(stats.chapters, 2);
        assert_eq!(stats.words, ch1_words + ch2_words, "总字数只做 word_count 汇总");
        assert_eq!(stats.characters, 2);
        assert_eq!(stats.locations, 2);
        assert_eq!(stats.worldviews, 3);
        let last = stats.last_chapter.as_ref().expect("应能取到最近编辑章节");
        assert_eq!(last.title, "第二章");
        assert_eq!(last.volume_title, "第二卷");
        assert_eq!(stats.recent_chapters, 2);
        assert_eq!(stats.recent_words, ch1_words + ch2_words);
        // 未设置目标：不给完成率（`None` 会被前端渲染成「未设置目标」）。
        assert!(stats.target_words.is_none());
        assert!(stats.target_updated_at.is_none());

        // 目标设置 / 更新 / 清除；设置后概览给出目标值，清除后回到未设置。
        novel_project_goal_save_impl(&db, &a.id, 100_000).unwrap();
        let with_goal = novel_overview_stats_impl(&db, &a.id).unwrap();
        assert_eq!(with_goal.target_words, Some(100_000));
        assert!(with_goal.target_updated_at.is_some());
        novel_project_goal_save_impl(&db, &a.id, 0).unwrap();
        assert!(novel_overview_stats_impl(&db, &a.id).unwrap().target_words.is_none());
        // 越界目标被拒绝，不写入任何行。
        assert!(novel_project_goal_save_impl(&db, &a.id, -1).is_err());
        assert!(novel_project_goal_save_impl(&db, &a.id, 50_000_001).is_err());

        // 近 7 天窗口：把第二章的 updated_at 推到 30 天前，它就不该再计入。
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET updated_at = '2026-01-01T08:00:00+08:00' WHERE id = ?1",
                params![ch2.id],
            )?;
            Ok(())
        })
        .unwrap();
        let windowed = novel_overview_stats_impl(&db, &a.id).unwrap();
        assert_eq!(windowed.recent_chapters, 1);
        assert_eq!(windowed.recent_words, ch1_words);
        assert_eq!(windowed.words, ch1_words + ch2_words, "总字数不受时间窗口影响");

        // 归档项目仍然可读概览，但不能再改目标。
        workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();
        assert!(novel_overview_stats_impl(&db, &a.id).is_ok());
        assert!(novel_project_goal_save_impl(&db, &a.id, 200_000).is_err());
        workspace_project_set_status_impl(&db, &a.id, "active".into()).unwrap();

        // 非小说项目、空 ID 一律拒绝：概览不能读到别的领域数据。
        assert!(novel_overview_stats_impl(&db, &other.id).is_err());
        assert!(novel_overview_stats_impl(&db, "  ").is_err());

        // 空项目：所有计数为 0、没有最近章节，但不报错（前端据此显示空状态）。
        let empty = novel_project(&db, "空小说");
        let empty_stats = novel_overview_stats_impl(&db, &empty.id).unwrap();
        assert_eq!(empty_stats.chapters, 0);
        assert_eq!(empty_stats.words, 0);
        assert!(empty_stats.last_chapter.is_none());
        assert!(empty_stats.target_words.is_none());
        let _ = hero.id;
    }

    /// v95 迁移：v94 库升级后历史引用完整保留，人物回填 on_stage、世界观回填空串，
    /// 唯一约束、CHECK 白名单与外键完整性不变。
    #[test]
    fn v95_migration_preserves_entity_refs_and_backfills_appearance() {
        use crate::db::{apply_migrations, MIGRATIONS};

        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let idx95 = MIGRATIONS
            .iter()
            .position(|(v, _)| *v == 95)
            .expect("v95 必须登记进 MIGRATIONS");
        apply_migrations(&conn, 0, &MIGRATIONS[..idx95]).unwrap();
        let before: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert!(before < 95, "升级前版本应低于 95，实际 {before}");

        let now = "2026-11-23T00:00:00+08:00";
        conn.execute(
            "INSERT INTO workspace_projects (id, name, kind, created_at, updated_at)
             VALUES ('p1','小说 A','novel',?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO novel_volumes (id, project_id, title, sort_order, created_at, updated_at)
             VALUES ('v1','p1','第一卷',0,?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO novel_chapters
             (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
             VALUES ('c1','p1','v1','第一章','',0,0,?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO novel_characters (id, project_id, name, created_at, updated_at)
             VALUES ('ch1','p1','林雷',?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO novel_worldview_entries (id, project_id, kind, name, created_at, updated_at)
             VALUES ('w1','p1','location','山门',?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO novel_entity_refs
             (id, project_id, entity_type, entity_id, chapter_id, note, created_at)
             VALUES ('r1','p1','character','ch1','c1','旧备注',?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO novel_entity_refs
             (id, project_id, entity_type, entity_id, chapter_id, note, created_at)
             VALUES ('r2','p1','worldview','w1','c1','山门',?1)",
            params![now],
        )
        .unwrap();

        apply_migrations(&conn, before, MIGRATIONS).unwrap();
        let after: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        // 其他领域会继续追加迁移号（如 v96），这里只要求本迁移已生效且不被回退。
        assert!(after >= 95, "v95 必须已应用，实际 user_version = {after}");

        let (appearance, order, note): (String, i64, String) = conn
            .query_row(
                "SELECT appearance_type, sort_order, note FROM novel_entity_refs WHERE id = 'r1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(appearance, "on_stage", "历史人物引用回填为实际出场");
        assert_eq!(order, 0);
        assert_eq!(note, "旧备注", "历史备注不得被迁移改写");
        let world_appearance: String = conn
            .query_row(
                "SELECT appearance_type FROM novel_entity_refs WHERE id = 'r2'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(world_appearance, "", "世界观引用不使用人物出现类型");

        // 唯一约束仍然生效。
        assert!(conn
            .execute(
                "INSERT INTO novel_entity_refs
                 (id, project_id, entity_type, entity_id, chapter_id, note, created_at,
                  appearance_type, sort_order)
                 VALUES ('r3','p1','character','ch1','c1','',?1,'on_stage',1)",
                params![now],
            )
            .is_err());
        // CHECK 白名单生效。
        assert!(conn
            .execute(
                "INSERT INTO novel_entity_refs
                 (id, project_id, entity_type, entity_id, chapter_id, note, created_at,
                  appearance_type, sort_order)
                 VALUES ('r4','p1','character','ch1','c1','',?1,'ghost',1)",
                params![now],
            )
            .is_err());
        // 外键完整性。
        let violations: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(violations, 0, "迁移后不得产生外键违例");
        // 新索引已建立。
        let index_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name = 'idx_novel_refs_chapter_order'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(index_count, 1);
    }

    fn save_worldview(
        db: &Db,
        project_id: &str,
        kind: &str,
        name: &str,
    ) -> NovelWorldviewEntry {
        novel_worldview_save_impl(
            db,
            None,
            project_id.to_string(),
            kind.to_string(),
            name.to_string(),
            "".into(),
            vec![],
            None,
        )
        .expect("保存世界观条目")
    }

    /// 人物列表分页：超过默认 200 条时按窗口返回，`total/truncated` 口径正确。
    #[test]
    fn character_pagination_exposes_total_offset_truncated() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        for i in 0..205 {
            save_character(&db, &a.id, &format!("角色{i}"), &[]);
        }

        let page1 = novel_character_list_impl(&db, &a.id, None, None, None, (200, 0)).unwrap();
        assert_eq!(page1.characters.len(), 200);
        assert_eq!(page1.total, 205);
        assert_eq!(page1.limit, 200);
        assert_eq!(page1.offset, 0);
        assert!(page1.truncated);

        let page2 = novel_character_list_impl(&db, &a.id, None, None, None, (200, 200)).unwrap();
        assert_eq!(page2.characters.len(), 5);
        assert_eq!(page2.total, 205);
        assert!(!page2.truncated);
    }

    /// 阵营过滤是精确相等匹配（非前缀/LIKE），且 trim 后生效；空白视为不过滤。
    #[test]
    fn character_faction_filter_is_exact_and_trims() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let make = |faction: &str, name: &str| {
            novel_character_save_impl(
                &db,
                None,
                a.id.clone(),
                name.into(),
                "".into(),
                "".into(),
                "".into(),
                "".into(),
                "".into(),
                faction.into(),
                "active".into(),
                "".into(),
                vec![],
                None,
            )
            .unwrap()
        };
        make("江城篮球队", "林雷");
        make("江城篮球队二队", "贝贝");

        let exact =
            novel_character_list_impl(&db, &a.id, None, Some("江城篮球队"), None, (200, 0)).unwrap();
        assert_eq!(exact.characters.len(), 1);
        assert_eq!(exact.characters[0].name, "林雷");

        let trimmed =
            novel_character_list_impl(&db, &a.id, None, Some(" 江城篮球队 "), None, (200, 0)).unwrap();
        assert_eq!(trimmed.characters.len(), 1);

        let blank =
            novel_character_list_impl(&db, &a.id, None, Some("   "), None, (200, 0)).unwrap();
        assert_eq!(blank.characters.len(), 2, "空白阵营视为不过滤");
    }

    /// 世界观 kindCounts 由服务端 GROUP BY 聚合；六类 + 全量口径正确，过滤不影响全量计数。
    #[test]
    fn worldview_kind_counts_aggregated_server_side() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let kinds = ["location", "faction", "item", "ability", "event", "custom"];
        for kind in kinds {
            for j in 0..36 {
                save_worldview(&db, &a.id, kind, &format!("{kind}-{j}"));
            }
        }

        let all = novel_worldview_list_impl(&db, &a.id, None, None, None, true, (200, 0)).unwrap();
        assert_eq!(all.total, 216);
        assert_eq!(all.filtered_total, 216);
        let counts = &all.kind_counts;
        assert_eq!(counts.total, 216);
        assert_eq!(counts.location, 36);
        assert_eq!(counts.faction, 36);
        assert_eq!(counts.item, 36);
        assert_eq!(counts.ability, 36);
        assert_eq!(counts.event, 36);
        assert_eq!(counts.custom, 36);

        let filtered =
            novel_worldview_list_impl(&db, &a.id, Some("faction"), None, None, true, (200, 0)).unwrap();
        assert_eq!(filtered.filtered_total, 36);
        assert_eq!(filtered.total, 216, "total 保持全项目口径");
        assert_eq!(filtered.kind_counts.faction, 36);

        let no_counts =
            novel_worldview_list_impl(&db, &a.id, None, None, None, false, (200, 0)).unwrap();
        assert_eq!(no_counts.kind_counts, NovelWorldviewKindCounts::default());
    }

    /// `order = "updated"`：较早创建但较晚更新的人物排在首位。
    #[test]
    fn character_order_updated_pins_latest_edited_first() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let old = save_character(&db, &a.id, "老人物", &[]);
        let recent = save_character(&db, &a.id, "新人物", &[]);
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_characters SET created_at = ?2, updated_at = ?3 WHERE id = ?1",
                params![
                    old.id,
                    "2026-01-01T00:00:00+08:00",
                    "2026-11-01T00:00:00+08:00"
                ],
            )?;
            conn.execute(
                "UPDATE novel_characters SET created_at = ?2, updated_at = ?3 WHERE id = ?1",
                params![
                    recent.id,
                    "2026-06-01T00:00:00+08:00",
                    "2026-06-01T00:00:00+08:00"
                ],
            )?;
            Ok(())
        })
        .unwrap();

        let updated =
            novel_character_list_impl(&db, &a.id, None, None, Some("updated"), (200, 0)).unwrap();
        assert_eq!(updated.characters[0].id, old.id, "较早创建但较晚更新的排首位");

        let manual = novel_character_list_impl(&db, &a.id, None, None, None, (200, 0)).unwrap();
        assert_eq!(manual.characters[0].id, old.id, "manual 按 created_at 升序");
    }

    /// `limit = 0`：条目为空，但 total/filteredTotal/kindCounts 照常返回。
    #[test]
    fn limit_zero_returns_stats_only() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        for i in 0..5 {
            save_character(&db, &a.id, &format!("角色{i}"), &[]);
        }
        for j in 0..3 {
            save_worldview(&db, &a.id, "location", &format!("地点{j}"));
        }

        let chars = novel_character_list_impl(&db, &a.id, None, None, None, (0, 0)).unwrap();
        assert!(chars.characters.is_empty());
        assert_eq!(chars.total, 5);
        // limit=0 不取条目，但仍有未取条目，truncated 按口径为 true。
        assert!(chars.truncated);

        let worlds =
            novel_worldview_list_impl(&db, &a.id, None, None, None, true, (0, 0)).unwrap();
        assert!(worlds.entries.is_empty());
        assert_eq!(worlds.total, 3);
        assert_eq!(worlds.filtered_total, 3);
        assert_eq!(worlds.kind_counts.location, 3);
    }

    /// 项目隔离：另一项目的人物/设定不出现在条目与计数里。
    #[test]
    fn list_counts_and_entries_are_project_scoped() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");
        for i in 0..3 {
            save_character(&db, &a.id, &format!("A人物{i}"), &[]);
        }
        for i in 0..2 {
            save_character(&db, &b.id, &format!("B人物{i}"), &[]);
        }
        save_worldview(&db, &a.id, "location", "A地点");
        save_worldview(&db, &b.id, "faction", "B势力");

        let ca = novel_character_list_impl(&db, &a.id, None, None, None, (200, 0)).unwrap();
        assert_eq!(ca.total, 3);
        assert_eq!(ca.characters.len(), 3);
        let cb = novel_character_list_impl(&db, &b.id, None, None, None, (200, 0)).unwrap();
        assert_eq!(cb.total, 2);

        let wa = novel_worldview_list_impl(&db, &a.id, None, None, None, true, (200, 0)).unwrap();
        assert_eq!(wa.total, 1);
        assert_eq!(wa.filtered_total, 1);
        assert_eq!(wa.kind_counts.location, 1);
        let wb = novel_worldview_list_impl(&db, &b.id, None, None, None, true, (200, 0)).unwrap();
        assert_eq!(wb.total, 1);
        assert_eq!(wb.kind_counts.faction, 1);
    }

    /// 归档项目：分页列表可读，写操作仍被拒绝。
    #[test]
    fn archived_project_list_readable_writes_still_rejected() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let hero = save_character(&db, &a.id, "林雷", &[]);
        let kingdom = save_worldview(&db, &a.id, "faction", "艾尔王国");

        workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();

        let chars = novel_character_list_impl(&db, &a.id, None, None, None, (200, 0)).unwrap();
        assert_eq!(chars.total, 1);
        let worlds = novel_worldview_list_impl(&db, &a.id, None, None, None, true, (200, 0)).unwrap();
        assert_eq!(worlds.total, 1);

        assert!(novel_character_save_impl(
            &db,
            Some(hero.id.clone()),
            a.id.clone(),
            "改名".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "active".into(),
            "".into(),
            vec![],
            None,
        )
        .is_err());
        assert!(novel_character_delete_impl(&db, &hero.id).is_err());
        assert!(novel_worldview_save_impl(
            &db,
            Some(kingdom.id.clone()),
            a.id.clone(),
            "faction".into(),
            "改名".into(),
            "".into(),
            vec![],
            None,
        )
        .is_err());
        assert!(novel_worldview_delete_impl(&db, &kingdom.id).is_err());
    }

    /// limit clamp：1000 压到 500；offset 超界返回空行集且不报错。
    #[test]
    fn limit_is_clamped_and_offset_beyond_range_returns_empty() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        for i in 0..10 {
            save_character(&db, &a.id, &format!("角色{i}"), &[]);
        }

        let clamped = novel_character_list_impl(&db, &a.id, None, None, None, (1000, 0)).unwrap();
        assert_eq!(clamped.limit, 500);
        assert_eq!(clamped.characters.len(), 10);
        assert_eq!(clamped.total, 10);

        let beyond = novel_character_list_impl(&db, &a.id, None, None, None, (200, 500)).unwrap();
        assert!(beyond.characters.is_empty());
        assert_eq!(beyond.total, 10);
        assert!(!beyond.truncated);
    }

    /// 引用带出章节/卷顺序事实；指向失效章节时 `chapterExists=false`，字段为空且不 panic。
    #[test]
    fn ref_exposes_chapter_volume_order_facts_and_missing_chapter_flag() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");
        let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
        let ch1 = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let ch2 = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第二章".into(),
            None,
        )
        .unwrap();
        let hero = save_character(&db, &a.id, "林雷", &[]);
        let b_volume = novel_volume_save_impl(&db, None, b.id.clone(), "B卷".into(), None).unwrap();
        let b_chapter = novel_chapter_save_impl(
            &db,
            None,
            b.id.clone(),
            Some(b_volume.id.clone()),
            "B章".into(),
            None,
        )
        .unwrap();

        let r1 = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            ch1.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();
        let r2 = novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            ch2.id.clone(),
            None,
            None,
            None,
        )
        .unwrap();

        assert_eq!(r1.volume_id, Some(volume.id.clone()));
        assert_eq!(r1.volume_sort_order, Some(0));
        assert!(r1.volume_created_at.is_some());
        assert_eq!(r1.chapter_sort_order, Some(0));
        assert!(r1.chapter_created_at.is_some());
        assert!(r1.chapter_exists);
        assert_ne!(r1.chapter_sort_order, r2.chapter_sort_order);

        // 脏数据：引用指向他项目章节（外键满足，但 join 按项目落空）→ 章节事实为空、不 panic。
        let now = now_iso();
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO novel_entity_refs
                 (id, project_id, entity_type, entity_id, chapter_id, note,
                  appearance_type, sort_order, created_at)
                 VALUES ('ref-dangling', ?1, 'character', ?2, ?3, '', 'on_stage', 0, ?4)",
                params![a.id, hero.id, b_chapter.id, now],
            )?;
            Ok(())
        })
        .unwrap();
        let dangling = novel_entity_ref_list_impl(
            &db,
            &a.id,
            Some("character"),
            Some(&hero.id),
            None,
        )
        .unwrap()
        .into_iter()
        .find(|r| r.id == "ref-dangling")
        .expect("悬空引用");
        assert!(!dangling.chapter_exists);
        assert!(dangling.volume_id.is_none());
        assert!(dangling.volume_sort_order.is_none());
        assert!(dangling.volume_created_at.is_none());
        assert!(dangling.chapter_sort_order.is_none());
        assert!(dangling.chapter_created_at.is_none());
    }

    // ── 删除实体后关联残留回归：测试夹具 ─────────────────────────────────

    fn insert_test_event(db: &Db, project_id: &str, title: &str) -> String {
        let now = now_iso();
        let id = uuid::Uuid::new_v4().to_string();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_timeline_events
                 (id, project_id, title, time_kind, time_precision, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 'unknown', 'unknown', 'planned', ?4, ?4)",
                params![id, project_id, title, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        id
    }

    fn insert_test_scene(
        db: &Db,
        project_id: &str,
        chapter_id: &str,
        title: &str,
    ) -> String {
        let now = now_iso();
        let id = uuid::Uuid::new_v4().to_string();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_scene_plans
                 (id, project_id, chapter_id, title, sort_order, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 0, 'planned', ?5, ?5)",
                params![id, project_id, chapter_id, title, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        id
    }

    fn insert_test_event_link(
        db: &Db,
        project_id: &str,
        event_id: &str,
        entity_type: &str,
        entity_id: &str,
    ) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_timeline_event_links
                 (id, project_id, event_id, entity_type, entity_id, role, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, '', '', ?6)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    event_id,
                    entity_type,
                    entity_id,
                    now
                ],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    fn insert_test_scene_link(
        db: &Db,
        project_id: &str,
        scene_id: &str,
        entity_type: &str,
        entity_id: &str,
    ) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_scene_links
                 (id, project_id, scene_id, entity_type, entity_id, role, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, '', '', ?6)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    scene_id,
                    entity_type,
                    entity_id,
                    now
                ],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    fn count_event_links(
        db: &Db,
        project_id: &str,
        entity_type: &str,
        entity_id: &str,
    ) -> i64 {
        db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM novel_timeline_event_links
                 WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?3",
                params![project_id, entity_type, entity_id],
                |r| r.get(0),
            )?)
        })
        .unwrap()
    }

    fn count_scene_links(
        db: &Db,
        project_id: &str,
        entity_type: &str,
        entity_id: &str,
    ) -> i64 {
        db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM novel_scene_links
                 WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?3",
                params![project_id, entity_type, entity_id],
                |r| r.get(0),
            )?)
        })
        .unwrap()
    }

    /// 删人物清空本项目事件/场景关联；同事件/场景下其他人物关联保留；
    /// 跨项目同 entity_id 字面值的行不受影响；主行消失、其他人物保留。
    #[test]
    fn character_delete_clears_event_and_scene_links_with_project_isolation() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");

        let hero = save_character(&db, &a.id, "林雷", &[]);
        let ally = save_character(&db, &a.id, "同伴", &[]);
        let b_hero = save_character(&db, &b.id, "外项目人物", &[]);

        let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
        let chapter = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let event_a = insert_test_event(&db, &a.id, "城门开战");
        let scene_a = insert_test_scene(&db, &a.id, &chapter.id, "北门");
        let event_b = insert_test_event(&db, &b.id, "B 事件");

        // A 项目：hero 与 ally 挂到同一事件/场景。
        insert_test_event_link(&db, &a.id, &event_a, "character", &hero.id);
        insert_test_event_link(&db, &a.id, &event_a, "character", &ally.id);
        insert_test_scene_link(&db, &a.id, &scene_a, "character", &hero.id);
        insert_test_scene_link(&db, &a.id, &scene_a, "character", &ally.id);
        // 跨项目：B 项目用同一 entity_id 字面值构造一行。
        insert_test_event_link(&db, &b.id, &event_b, "character", &hero.id);

        novel_character_delete_impl(&db, &hero.id).unwrap();

        // 主行消失；其他人物与外项目人物保留。
        assert!(novel_character_get_impl(&db, &hero.id).is_err());
        assert!(novel_character_get_impl(&db, &ally.id).is_ok());
        assert!(novel_character_get_impl(&db, &b_hero.id).is_ok());

        // hero 在 A 项目的事件/场景关联清空；ally 关联仍在。
        assert_eq!(count_event_links(&db, &a.id, "character", &hero.id), 0);
        assert_eq!(count_scene_links(&db, &a.id, "character", &hero.id), 0);
        assert_eq!(count_event_links(&db, &a.id, "character", &ally.id), 1);
        assert_eq!(count_scene_links(&db, &a.id, "character", &ally.id), 1);

        // 跨项目隔离：B 项目同 entity_id 字面值的行仍在。
        assert_eq!(count_event_links(&db, &b.id, "character", &hero.id), 1);
        assert_eq!(count_scene_links(&db, &b.id, "character", &hero.id), 0);
    }

    /// 删世界观条目清空本项目事件关联；其他条目关联保留；跨项目同 id 字面值不受影响。
    #[test]
    fn worldview_delete_clears_event_links_with_project_isolation() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");

        let gate = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "location".into(),
            "青云宗".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();
        let faction = novel_worldview_save_impl(
            &db,
            None,
            a.id.clone(),
            "faction".into(),
            "门派".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();
        let b_gate = novel_worldview_save_impl(
            &db,
            None,
            b.id.clone(),
            "location".into(),
            "B 地点".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap();

        let event_a = insert_test_event(&db, &a.id, "事件 A");
        let event_b = insert_test_event(&db, &b.id, "事件 B");
        insert_test_event_link(&db, &a.id, &event_a, "worldview", &gate.id);
        insert_test_event_link(&db, &a.id, &event_a, "worldview", &faction.id);
        // 跨项目：B 项目用同一 entity_id 字面值构造一行。
        insert_test_event_link(&db, &b.id, &event_b, "worldview", &gate.id);

        novel_worldview_delete_impl(&db, &gate.id).unwrap();

        // 主行消失；其他条目与外项目条目保留。
        assert!(novel_worldview_get_impl(&db, &gate.id).is_err());
        assert!(novel_worldview_get_impl(&db, &faction.id).is_ok());
        assert!(novel_worldview_get_impl(&db, &b_gate.id).is_ok());

        // gate 在 A 项目的事件关联清空；faction 关联仍在；B 项目行仍在。
        assert_eq!(count_event_links(&db, &a.id, "worldview", &gate.id), 0);
        assert_eq!(count_event_links(&db, &a.id, "worldview", &faction.id), 1);
        assert_eq!(count_event_links(&db, &b.id, "worldview", &gate.id), 1);
    }

    /// 主行删除失败时，事务整体回滚：已执行的关联清理不残留，人物与关联都仍在。
    #[test]
    fn character_delete_failure_rolls_back_link_cleanup() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let hero = save_character(&db, &a.id, "林雷", &[]);

        let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
        let chapter = novel_chapter_save_impl(
            &db,
            None,
            a.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let event_a = insert_test_event(&db, &a.id, "城门开战");
        let scene_a = insert_test_scene(&db, &a.id, &chapter.id, "北门");
        insert_test_event_link(&db, &a.id, &event_a, "character", &hero.id);
        insert_test_scene_link(&db, &a.id, &scene_a, "character", &hero.id);

        // 临时 trigger：主行删除时强制报错，模拟删除失败。
        db.with_conn(|conn| {
            conn.execute(
                "CREATE TRIGGER rollback_boom BEFORE DELETE ON novel_characters
                 BEGIN SELECT RAISE(ABORT, 'boom'); END",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let result = novel_character_delete_impl(&db, &hero.id);
        assert!(result.is_err());

        // 回滚后：人物主行、事件/场景关联全部仍然存在。
        assert!(novel_character_get_impl(&db, &hero.id).is_ok());
        assert_eq!(count_event_links(&db, &a.id, "character", &hero.id), 1);
        assert_eq!(count_scene_links(&db, &a.id, "character", &hero.id), 1);

        // 清理临时 trigger。
        db.with_conn(|conn| {
            conn.execute("DROP TRIGGER rollback_boom", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    /// StoryThread 弱引用：删人物后链接行保留（target_id 不变），快照把该 link 标为 invalid。
    #[test]
    fn character_delete_keeps_story_thread_link_as_weak_reference_marked_invalid() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let hero = save_character(&db, &a.id, "林雷", &[]);

        let thread = story_thread_save_impl(
            &db,
            &a.id,
            None,
            NovelStoryThreadDraft {
                thread_kind: "foreshadow".into(),
                title: "断箭伏笔".into(),
                description: String::new(),
                status: "planned".into(),
                importance: 4,
                expected_payoff: String::new(),
                actual_payoff: String::new(),
                status_reason: String::new(),
            },
        )
        .unwrap();

        story_thread_links_set_impl(
            &db,
            &a.id,
            &thread.id,
            vec![NovelStoryThreadLinkDraft {
                role: "related".into(),
                target_type: "character".into(),
                target_id: hero.id.clone(),
                note: String::new(),
            }],
        )
        .unwrap();

        novel_character_delete_impl(&db, &hero.id).unwrap();

        // 弱引用行保留，target_id 不变。
        let kept: Option<String> = db
            .with_read(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT target_id FROM novel_story_thread_links
                         WHERE thread_id = ?1 AND target_type = 'character'",
                        params![thread.id],
                        |r| r.get(0),
                    )
                    .optional()?)
            })
            .unwrap();
        assert_eq!(kept.as_deref(), Some(hero.id.as_str()));

        // 快照把该 link 标为 invalid，并给出 invalid_link 提醒。
        let snapshot = story_thread_snapshot_impl(&db, &a.id).unwrap();
        let link_snap = snapshot
            .links
            .iter()
            .find(|l| l.thread_id == thread.id)
            .expect("伏笔关联应保留在快照中");
        assert!(link_snap.invalid);
        assert!(snapshot.warnings.iter().any(|w| w.kind == "invalid_link"));
    }
}
