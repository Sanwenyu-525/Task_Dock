//! 游戏内容对象（G1-M0，2026-11-26）：对象注册表 / 语义关系 / 三类扩展表。
//!
//! ## 边界（与 docs/game-workspace/13、17、19 对齐）
//! - 内容对象不是制作事项：`workspace_items` 仍是事项唯一事实来源，本模块**不回填**
//!   任何事项为对象，也不复制事项数据；两者通过稳定 ID 关联（M1 再做对象↔事项显式关联）。
//! - 首批类型只有 `system` / `mechanic` / `level`；扩展字段结构化落列，不做万能 JSON。
//! - 关系只开放 `uses_mechanic` / `depends_on`；`uses_scene` / `appears_in` 已在
//!   CHECK 白名单中预留，但 service 层尚未开放（scene 对象类型未落地，开放会产生无效关系）。
//! - 写入一律校验 `kind = game` 且项目为进行中；归档项目只读。归档对象不可再编辑。
//! - 乐观并发使用表内 `revision`：更新必须携带 `expected_revision`，冲突返回 `Conflict`。
//! - 本阶段不注册 Agent 领域 operation（ADR-0014 §12 未决问题 4 默认只读先行）。

use std::collections::HashSet;
use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

/// v101：内容对象注册表 + 语义关系 + 三类扩展表。纯新增，不改既有列。
pub const MIGRATION_101: (i64, &'static str) = (
    101,
    r#"
-- v101（游戏 G1-M0）：内容对象注册表 / 语义关系 / system-mechanic-level 扩展表。
-- 与 workspace_items 分表：内容对象有独立类型、生命周期与 revision，不回填既有事项。
-- 扩展表与关系表使用 (id, project_id) 复合外键，数据库层阻止挂错项目。
CREATE TABLE game_content_objects (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_type TEXT NOT NULL CHECK (object_type IN ('system','mechanic','level')),
  name TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  parent_object_id TEXT,
  lifecycle_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (lifecycle_status IN ('draft','active','review','approved','deprecated','archived')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id, project_id)
);
CREATE INDEX idx_game_objects_project
  ON game_content_objects(project_id, object_type, lifecycle_status);
CREATE INDEX idx_game_objects_parent ON game_content_objects(parent_object_id);
CREATE INDEX idx_game_objects_slug ON game_content_objects(project_id, object_type, slug);

CREATE TABLE game_content_edges (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  source_object_id TEXT NOT NULL,
  target_object_id TEXT NOT NULL,
  relation_type TEXT NOT NULL
    CHECK (relation_type IN ('uses_mechanic','depends_on','uses_scene','appears_in')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (source_object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (target_object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE(project_id, source_object_id, target_object_id, relation_type)
);
CREATE INDEX idx_game_edges_source
  ON game_content_edges(project_id, source_object_id, relation_type);
CREATE INDEX idx_game_edges_target
  ON game_content_edges(project_id, target_object_id, relation_type);

CREATE TABLE game_systems (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  experience TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  dependencies TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);

CREATE TABLE game_mechanics (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  triggers TEXT NOT NULL DEFAULT '',
  preconditions TEXT NOT NULL DEFAULT '',
  state_rules TEXT NOT NULL DEFAULT '',
  parameters TEXT NOT NULL DEFAULT '',
  failure_cases TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);

CREATE TABLE game_levels (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  flow TEXT NOT NULL DEFAULT '',
  entry_exit TEXT NOT NULL DEFAULT '',
  gates TEXT NOT NULL DEFAULT '',
  rewards TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);
"#,
);

// ── 枚举与上限 ─────────────────────────────────────────────────────────

const OBJECT_TYPES: &[&str] = &["system", "mechanic", "level"];
const LIFECYCLES: &[&str] = &[
    "draft",
    "active",
    "review",
    "approved",
    "deprecated",
    "archived",
];
/// 表 CHECK 允许的关系（为将来 scene 类型预留，避免再次重建表）。
const EDGE_RELATIONS: &[&str] = &["uses_mechanic", "depends_on", "uses_scene", "appears_in"];
/// M0 实际开放的关系；其余在 service 层拒绝。
const OPEN_RELATIONS: &[&str] = &["uses_mechanic", "depends_on"];

const MAX_NAME_CHARS: usize = 240;
const MAX_SLUG_CHARS: usize = 120;
const MAX_SUMMARY_CHARS: usize = 1000;
const MAX_FIELD_CHARS: usize = 4000;
const MAX_NOTE_CHARS: usize = 2000;
const MAX_LIST_ROWS: i64 = 200;
const MAX_PARENT_DEPTH: usize = 64;

// ── 返回模型 ────────────────────────────────────────────────────────────

/// 三类对象的专属字段合并为一层：按 `objectType` 只有对应字段有值。
/// 前端按类型分组展示，空串不渲染；M1 再按类型拆分 DTO。
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentFields {
    pub goal: String,
    pub experience: String,
    pub rules: String,
    pub dependencies: String,
    pub purpose: String,
    pub triggers: String,
    pub preconditions: String,
    pub state_rules: String,
    pub parameters: String,
    pub failure_cases: String,
    pub objective: String,
    pub flow: String,
    pub entry_exit: String,
    pub gates: String,
    pub rewards: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentObject {
    pub id: String,
    pub project_id: String,
    pub object_type: String,
    pub name: String,
    pub slug: String,
    pub summary: String,
    pub parent_object_id: Option<String>,
    pub lifecycle_status: String,
    pub sort_order: i64,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
    pub fields: GameContentFields,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentEdge {
    pub id: String,
    pub project_id: String,
    pub source_object_id: String,
    pub target_object_id: String,
    pub relation_type: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentList {
    pub objects: Vec<GameContentObject>,
    pub total: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDetail {
    pub object: GameContentObject,
    pub relations: Vec<GameContentEdge>,
    pub children: Vec<GameContentObject>,
}

// ── 输入模型 ────────────────────────────────────────────────────────────

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentFieldsInput {
    pub goal: Option<String>,
    pub experience: Option<String>,
    pub rules: Option<String>,
    pub dependencies: Option<String>,
    pub purpose: Option<String>,
    pub triggers: Option<String>,
    pub preconditions: Option<String>,
    pub state_rules: Option<String>,
    pub parameters: Option<String>,
    pub failure_cases: Option<String>,
    pub objective: Option<String>,
    pub flow: Option<String>,
    pub entry_exit: Option<String>,
    pub gates: Option<String>,
    pub rewards: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentSaveInput {
    pub project_id: String,
    pub id: Option<String>,
    pub object_type: String,
    pub name: String,
    pub slug: Option<String>,
    pub summary: Option<String>,
    pub parent_object_id: Option<String>,
    pub lifecycle_status: Option<String>,
    pub sort_order: Option<i64>,
    /// 更新时必填；新建时忽略。
    pub expected_revision: Option<i64>,
    #[serde(default)]
    pub fields: GameContentFieldsInput,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentRelationInput {
    pub project_id: String,
    pub source_object_id: String,
    pub target_object_id: String,
    pub relation_type: String,
    pub note: Option<String>,
}

// ── 校验工具 ────────────────────────────────────────────────────────────

fn clean_text(
    value: Option<String>,
    field: &str,
    max: usize,
    required: bool,
) -> AppResult<String> {
    let value = value.unwrap_or_default().trim().to_string();
    if required && value.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max {
        return Err(AppError::Validation(format!(
            "{field}超过 {max} 字符上限"
        )));
    }
    Ok(value)
}

fn clean_enum(value: &str, field: &str, allowed: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if !allowed.contains(&value) {
        return Err(AppError::Validation(format!("{field}取值非法: {value}")));
    }
    Ok(value.to_string())
}

fn clean_slug(value: Option<String>) -> AppResult<String> {
    let value = value.unwrap_or_default().trim().to_string();
    if value.is_empty() {
        return Ok(value);
    }
    if value.chars().count() > MAX_SLUG_CHARS {
        return Err(AppError::Validation(format!(
            "定位名超过 {MAX_SLUG_CHARS} 字符上限"
        )));
    }
    if !value
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err(AppError::Validation(
            "定位名只允许小写字母、数字、连字符和下划线".into(),
        ));
    }
    Ok(value)
}

fn optional_id(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn object_type_of(conn: &Connection, project_id: &str, object_id: &str) -> AppResult<String> {
    let row: Option<String> = conn
        .query_row(
            "SELECT object_type FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
            params![object_id, project_id],
            |r| r.get(0),
        )
        .optional()?;
    row.ok_or_else(|| AppError::NotFound(format!("内容对象不存在或不属于当前项目: {object_id}")))
}

fn parent_allowed(parent_type: &str, child_type: &str) -> bool {
    // M0 只允许「系统包含机制」；level 无父级（世界区域未落地）。
    matches!((parent_type, child_type), ("system", "mechanic"))
}

fn ensure_parent(
    conn: &Connection,
    project_id: &str,
    child_id: Option<&str>,
    child_type: &str,
    parent_id: Option<&str>,
) -> AppResult<()> {
    let Some(parent_id) = parent_id else {
        return Ok(());
    };
    if Some(parent_id) == child_id {
        return Err(AppError::Validation("内容对象不能以自身作为父级".into()));
    }
    let parent_type = object_type_of(conn, project_id, parent_id)?;
    if !parent_allowed(&parent_type, child_type) {
        return Err(AppError::Validation(format!(
            "不允许把 {child_type} 挂到 {parent_type} 下"
        )));
    }
    // 沿父链向上检查循环，深度设上限避免脏数据造成长时间扫描。
    let mut depth = 0usize;
    let mut cursor: Option<String> = Some(parent_id.to_string());
    while let Some(current) = cursor {
        if child_id == Some(current.as_str()) {
            return Err(AppError::Validation("包含关系会形成循环".into()));
        }
        depth += 1;
        if depth > MAX_PARENT_DEPTH {
            return Err(AppError::Validation(format!(
                "父级层级超过 {MAX_PARENT_DEPTH} 层"
            )));
        }
        cursor = conn
            .query_row(
                "SELECT parent_object_id FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
                params![current, project_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
    }
    Ok(())
}

fn relation_pair_allowed(source_type: &str, target_type: &str, relation: &str) -> bool {
    match relation {
        // 机制可被系统或关卡使用；机制不能反过来「使用机制」自己和别的机制。
        "uses_mechanic" => source_type != "mechanic" && target_type == "mechanic",
        // 依赖不限类型组合；自指与环路由调用方单独拒绝。
        "depends_on" => true,
        _ => false,
    }
}

fn path_exists(
    conn: &Connection,
    project_id: &str,
    from: &str,
    target: &str,
    relation: &str,
) -> AppResult<bool> {
    let mut stack = vec![from.to_string()];
    let mut visited: HashSet<String> = HashSet::new();
    while let Some(current) = stack.pop() {
        if !visited.insert(current.clone()) {
            continue;
        }
        if current == target {
            return Ok(true);
        }
        if visited.len() > MAX_LIST_ROWS as usize * 4 {
            // 防御性上限：关系图异常时不做无限扫描。
            break;
        }
        let mut stmt = conn.prepare(
            "SELECT target_object_id FROM game_content_edges
             WHERE project_id = ?1 AND relation_type = ?2 AND source_object_id = ?3",
        )?;
        let rows = stmt.query_map(params![project_id, relation, current], |r| {
            r.get::<_, String>(0)
        })?;
        for row in rows {
            stack.push(row?);
        }
    }
    Ok(visited.contains(target))
}

fn assign_field(target: &mut String, value: Option<String>, field: &str) -> AppResult<()> {
    *target = clean_text(value, field, MAX_FIELD_CHARS, false)?;
    Ok(())
}

fn fields_for_type(
    object_type: &str,
    input: &GameContentFieldsInput,
) -> AppResult<GameContentFields> {
    let mut fields = GameContentFields::default();

    // 先拒绝跨类型字段，避免前端错配后静默丢数据。
    let mismatch = match object_type {
        "system" => {
            input.purpose.is_some()
                || input.triggers.is_some()
                || input.preconditions.is_some()
                || input.state_rules.is_some()
                || input.parameters.is_some()
                || input.failure_cases.is_some()
                || input.objective.is_some()
                || input.flow.is_some()
                || input.entry_exit.is_some()
                || input.gates.is_some()
                || input.rewards.is_some()
        }
        "mechanic" => {
            input.goal.is_some()
                || input.experience.is_some()
                || input.rules.is_some()
                || input.dependencies.is_some()
                || input.objective.is_some()
                || input.flow.is_some()
                || input.entry_exit.is_some()
                || input.gates.is_some()
                || input.rewards.is_some()
        }
        "level" => {
            input.goal.is_some()
                || input.experience.is_some()
                || input.rules.is_some()
                || input.dependencies.is_some()
                || input.purpose.is_some()
                || input.triggers.is_some()
                || input.preconditions.is_some()
                || input.state_rules.is_some()
                || input.parameters.is_some()
                || input.failure_cases.is_some()
        }
        _ => false,
    };
    if mismatch {
        return Err(AppError::Validation(
            "提交的字段与对象类型不匹配".into(),
        ));
    }

    match object_type {
        "system" => {
            assign_field(&mut fields.goal, input.goal.clone(), "系统目标")?;
            assign_field(
                &mut fields.experience,
                input.experience.clone(),
                "玩家体验",
            )?;
            assign_field(&mut fields.rules, input.rules.clone(), "规则集合")?;
            assign_field(
                &mut fields.dependencies,
                input.dependencies.clone(),
                "系统依赖",
            )?;
        }
        "mechanic" => {
            assign_field(&mut fields.purpose, input.purpose.clone(), "机制目的")?;
            assign_field(&mut fields.triggers, input.triggers.clone(), "触发条件")?;
            assign_field(
                &mut fields.preconditions,
                input.preconditions.clone(),
                "前置条件",
            )?;
            assign_field(
                &mut fields.state_rules,
                input.state_rules.clone(),
                "状态与规则",
            )?;
            assign_field(
                &mut fields.parameters,
                input.parameters.clone(),
                "数值参数",
            )?;
            assign_field(
                &mut fields.failure_cases,
                input.failure_cases.clone(),
                "异常分支",
            )?;
        }
        "level" => {
            assign_field(&mut fields.objective, input.objective.clone(), "关卡目标")?;
            assign_field(&mut fields.flow, input.flow.clone(), "关卡流程")?;
            assign_field(
                &mut fields.entry_exit,
                input.entry_exit.clone(),
                "入口与出口",
            )?;
            assign_field(&mut fields.gates, input.gates.clone(), "门禁与阻塞")?;
            assign_field(&mut fields.rewards, input.rewards.clone(), "奖励")?;
        }
        _ => unreachable!("object_type 已由 clean_enum 校验"),
    }
    Ok(fields)
}

// ── 读模型 ──────────────────────────────────────────────────────────────

const OBJECT_SELECT: &str = "SELECT o.id, o.project_id, o.object_type, o.name, o.slug, o.summary,
        o.parent_object_id, o.lifecycle_status, o.sort_order, o.revision,
        o.created_at, o.updated_at,
        COALESCE(s.goal, ''), COALESCE(s.experience, ''), COALESCE(s.rules, ''),
        COALESCE(s.dependencies, ''),
        COALESCE(m.purpose, ''), COALESCE(m.triggers, ''), COALESCE(m.preconditions, ''),
        COALESCE(m.state_rules, ''), COALESCE(m.parameters, ''), COALESCE(m.failure_cases, ''),
        COALESCE(l.objective, ''), COALESCE(l.flow, ''), COALESCE(l.entry_exit, ''),
        COALESCE(l.gates, ''), COALESCE(l.rewards, '')
 FROM game_content_objects o
 LEFT JOIN game_systems s ON s.object_id = o.id AND s.project_id = o.project_id
 LEFT JOIN game_mechanics m ON m.object_id = o.id AND m.project_id = o.project_id
 LEFT JOIN game_levels l ON l.object_id = o.id AND l.project_id = o.project_id";

fn map_object(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentObject> {
    Ok(GameContentObject {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_type: row.get(2)?,
        name: row.get(3)?,
        slug: row.get(4)?,
        summary: row.get(5)?,
        parent_object_id: row.get(6)?,
        lifecycle_status: row.get(7)?,
        sort_order: row.get(8)?,
        revision: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        fields: GameContentFields {
            goal: row.get(12)?,
            experience: row.get(13)?,
            rules: row.get(14)?,
            dependencies: row.get(15)?,
            purpose: row.get(16)?,
            triggers: row.get(17)?,
            preconditions: row.get(18)?,
            state_rules: row.get(19)?,
            parameters: row.get(20)?,
            failure_cases: row.get(21)?,
            objective: row.get(22)?,
            flow: row.get(23)?,
            entry_exit: row.get(24)?,
            gates: row.get(25)?,
            rewards: row.get(26)?,
        },
    })
}

fn load_object(conn: &Connection, project_id: &str, id: &str) -> AppResult<Option<GameContentObject>> {
    let sql = format!("{OBJECT_SELECT} WHERE o.project_id = ?1 AND o.id = ?2");
    conn.query_row(&sql, params![project_id, id], map_object)
        .optional()
        .map_err(AppError::from)
}

fn query_objects(
    conn: &Connection,
    project_id: &str,
    object_type: Option<&str>,
    keyword: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<GameContentObject>> {
    let sql = format!(
        "{OBJECT_SELECT}
         WHERE o.project_id = ?1
           AND (?2 IS NULL OR o.object_type = ?2)
           AND (?3 IS NULL OR o.name LIKE '%' || ?3 || '%'
                OR o.slug LIKE '%' || ?3 || '%'
                OR o.summary LIKE '%' || ?3 || '%')
         ORDER BY o.sort_order, o.name, o.id
         LIMIT ?4 OFFSET ?5"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        params![project_id, object_type, keyword, limit, offset],
        map_object,
    )?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

// ── 领域实现 ────────────────────────────────────────────────────────────

pub fn game_content_list_impl(
    db: &Db,
    project_id: &str,
    object_type: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentList> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let object_type = object_type
        .map(|v| clean_enum(&v, "对象类型", OBJECT_TYPES))
        .transpose()?;
    let keyword = keyword
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    let limit = limit.unwrap_or(50).clamp(1, MAX_LIST_ROWS);
    let offset = offset.unwrap_or(0).max(0);

    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_content_objects o
             WHERE o.project_id = ?1
               AND (?2 IS NULL OR o.object_type = ?2)
               AND (?3 IS NULL OR o.name LIKE '%' || ?3 || '%'
                    OR o.slug LIKE '%' || ?3 || '%'
                    OR o.summary LIKE '%' || ?3 || '%')",
            params![project_id, object_type, keyword],
            |r| r.get(0),
        )?;
        let objects = query_objects(
            conn,
            &project_id,
            object_type.as_deref(),
            keyword.as_deref(),
            limit,
            offset,
        )?;
        Ok(GameContentList { objects, total })
    })
}

pub fn game_content_get_impl(db: &Db, id: &str) -> AppResult<GameContentDetail> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("对象 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        let row: Option<(String,)> = conn
            .query_row(
                "SELECT project_id FROM game_content_objects WHERE id = ?1",
                params![id],
                |r| Ok((r.get::<_, String>(0)?,)),
            )
            .optional()?;
        let (project_id,) =
            row.ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
        ensure_game_project(conn, &project_id, false)?;
        let object = load_object(conn, &project_id, &id)?
            .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;

        let mut stmt = conn.prepare(
            "SELECT id, project_id, source_object_id, target_object_id, relation_type,
                    note, created_at, updated_at
             FROM game_content_edges
             WHERE project_id = ?1 AND (source_object_id = ?2 OR target_object_id = ?2)
             ORDER BY relation_type, created_at, id",
        )?;
        let relations = stmt
            .query_map(params![project_id, id], |r| {
                Ok(GameContentEdge {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    source_object_id: r.get(2)?,
                    target_object_id: r.get(3)?,
                    relation_type: r.get(4)?,
                    note: r.get(5)?,
                    created_at: r.get(6)?,
                    updated_at: r.get(7)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let children = query_objects(conn, &project_id, None, None, 50, 0)?
            .into_iter()
            .filter(|row| row.parent_object_id.as_deref() == Some(id.as_str()))
            .collect();

        Ok(GameContentDetail {
            object,
            relations,
            children,
        })
    })
}

pub fn game_content_save_impl(db: &Db, input: GameContentSaveInput) -> AppResult<GameContentObject> {
    db.with_transaction(|conn| save_in_conn(conn, input))
}

fn save_in_conn(conn: &Connection, input: GameContentSaveInput) -> AppResult<GameContentObject> {
    let project_id = input.project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let object_type = clean_enum(&input.object_type, "对象类型", OBJECT_TYPES)?;
    let name = clean_text(Some(input.name), "对象名称", MAX_NAME_CHARS, true)?;
    let slug = clean_slug(input.slug)?;
    let summary = clean_text(input.summary, "摘要", MAX_SUMMARY_CHARS, false)?;
    let parent_object_id = optional_id(input.parent_object_id);
    let lifecycle_status = match input.lifecycle_status {
        Some(value) if !value.trim().is_empty() => {
            let status = clean_enum(&value, "生命周期状态", LIFECYCLES)?;
            if status == "archived" {
                return Err(AppError::Validation(
                    "归档请使用归档入口，不能在保存时直接设置".into(),
                ));
            }
            status
        }
        _ => "draft".to_string(),
    };
    let sort_order = input.sort_order.unwrap_or(0);
    let fields = fields_for_type(&object_type, &input.fields)?;
    let now = now_iso();
    let existing_id = optional_id(input.id);

    ensure_game_project(conn, &project_id, true)?;
    ensure_parent(
        conn,
        &project_id,
        existing_id.as_deref(),
        &object_type,
        parent_object_id.as_deref(),
    )?;

    if !slug.is_empty() {
        let clash: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_content_objects
             WHERE project_id = ?1 AND object_type = ?2 AND slug = ?3 AND id <> ?4)",
            params![project_id, object_type, slug, existing_id.clone().unwrap_or_default()],
            |r| r.get(0),
        )?;
        if clash {
            return Err(AppError::Conflict("同一项目同一类型下定位名已存在".into()));
        }
    }

    let saved_id = match existing_id {
        Some(id) => {
            let current = load_object(conn, &project_id, &id)?
                .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
            if current.object_type != object_type {
                return Err(AppError::Validation("不能修改内容对象的类型".into()));
            }
            if current.lifecycle_status == "archived" {
                return Err(AppError::Validation(
                    "对象已归档，只读；恢复为草稿后才能修改".into(),
                ));
            }
            let expected = input
                .expected_revision
                .ok_or_else(|| AppError::Validation("更新必须携带 expectedRevision".into()))?;
            if expected != current.revision {
                return Err(AppError::Conflict(format!(
                    "对象已被修改（当前 revision {}，提交 {}），请刷新后重试",
                    current.revision, expected
                )));
            }
            let changed = conn.execute(
                "UPDATE game_content_objects
                 SET name = ?1, slug = ?2, summary = ?3, parent_object_id = ?4,
                     lifecycle_status = ?5, sort_order = ?6,
                     revision = revision + 1, updated_at = ?7
                 WHERE id = ?8 AND project_id = ?9 AND revision = ?10",
                params![
                    name,
                    slug,
                    summary,
                    parent_object_id,
                    lifecycle_status,
                    sort_order,
                    now,
                    id,
                    project_id,
                    expected
                ],
            )?;
            if changed != 1 {
                return Err(AppError::Conflict("对象 revision 已变化，请刷新后重试".into()));
            }
            id
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO game_content_objects
                 (id, project_id, object_type, name, slug, summary, parent_object_id,
                  lifecycle_status, sort_order, revision, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?10)",
                params![
                    id,
                    project_id,
                    object_type,
                    name,
                    slug,
                    summary,
                    parent_object_id,
                    lifecycle_status,
                    sort_order,
                    now
                ],
            )?;
            id
        }
    };

    upsert_fields(conn, &project_id, &saved_id, &object_type, &fields, &now)?;
    load_object(conn, &project_id, &saved_id)?
        .ok_or_else(|| AppError::NotFound("内容对象保存后读取失败".into()))
}

fn upsert_fields(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    object_type: &str,
    fields: &GameContentFields,
    now: &str,
) -> AppResult<()> {
    match object_type {
        "system" => {
            conn.execute(
                "INSERT INTO game_systems
                 (object_id, project_id, goal, experience, rules, dependencies, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(object_id) DO UPDATE SET
                   project_id = excluded.project_id,
                   goal = excluded.goal,
                   experience = excluded.experience,
                   rules = excluded.rules,
                   dependencies = excluded.dependencies,
                   updated_at = excluded.updated_at",
                params![
                    object_id,
                    project_id,
                    fields.goal,
                    fields.experience,
                    fields.rules,
                    fields.dependencies,
                    now
                ],
            )?;
        }
        "mechanic" => {
            conn.execute(
                "INSERT INTO game_mechanics
                 (object_id, project_id, purpose, triggers, preconditions, state_rules,
                  parameters, failure_cases, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(object_id) DO UPDATE SET
                   project_id = excluded.project_id,
                   purpose = excluded.purpose,
                   triggers = excluded.triggers,
                   preconditions = excluded.preconditions,
                   state_rules = excluded.state_rules,
                   parameters = excluded.parameters,
                   failure_cases = excluded.failure_cases,
                   updated_at = excluded.updated_at",
                params![
                    object_id,
                    project_id,
                    fields.purpose,
                    fields.triggers,
                    fields.preconditions,
                    fields.state_rules,
                    fields.parameters,
                    fields.failure_cases,
                    now
                ],
            )?;
        }
        "level" => {
            conn.execute(
                "INSERT INTO game_levels
                 (object_id, project_id, objective, flow, entry_exit, gates, rewards, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(object_id) DO UPDATE SET
                   project_id = excluded.project_id,
                   objective = excluded.objective,
                   flow = excluded.flow,
                   entry_exit = excluded.entry_exit,
                   gates = excluded.gates,
                   rewards = excluded.rewards,
                   updated_at = excluded.updated_at",
                params![
                    object_id,
                    project_id,
                    fields.objective,
                    fields.flow,
                    fields.entry_exit,
                    fields.gates,
                    fields.rewards,
                    now
                ],
            )?;
        }
        _ => {}
    }
    Ok(())
}

pub fn game_content_set_lifecycle_impl(
    db: &Db,
    id: &str,
    archived: bool,
    expected_revision: i64,
) -> AppResult<GameContentObject> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("对象 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let project_id: String = conn
            .query_row(
                "SELECT project_id FROM game_content_objects WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
        ensure_game_project(conn, &project_id, true)?;
        let current = load_object(conn, &project_id, &id)?
            .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
        if current.revision != expected_revision {
            return Err(AppError::Conflict(format!(
                "对象已被修改（当前 revision {}，提交 {}），请刷新后重试",
                current.revision, expected_revision
            )));
        }
        if archived {
            if current.lifecycle_status == "archived" {
                return Ok(current);
            }
        } else if current.lifecycle_status != "archived" {
            return Err(AppError::Validation("对象未归档，无需恢复".into()));
        }
        let target = if archived { "archived" } else { "draft" };
        let now = now_iso();
        let changed = conn.execute(
            "UPDATE game_content_objects
             SET lifecycle_status = ?1, revision = revision + 1, updated_at = ?2
             WHERE id = ?3 AND project_id = ?4 AND revision = ?5",
            params![target, now, id, project_id, expected_revision],
        )?;
        if changed != 1 {
            return Err(AppError::Conflict("对象 revision 已变化，请刷新后重试".into()));
        }
        load_object(conn, &project_id, &id)?
            .ok_or_else(|| AppError::NotFound("对象归档后读取失败".into()))
    })
}

pub fn game_content_relation_list_impl(
    db: &Db,
    project_id: &str,
    object_id: Option<String>,
) -> AppResult<Vec<GameContentEdge>> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let object_id = optional_id(object_id);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, source_object_id, target_object_id, relation_type,
                    note, created_at, updated_at
             FROM game_content_edges
             WHERE project_id = ?1
               AND (?2 IS NULL OR source_object_id = ?2 OR target_object_id = ?2)
             ORDER BY relation_type, created_at, id",
        )?;
        let rows = stmt.query_map(params![project_id, object_id], |r| {
            Ok(GameContentEdge {
                id: r.get(0)?,
                project_id: r.get(1)?,
                source_object_id: r.get(2)?,
                target_object_id: r.get(3)?,
                relation_type: r.get(4)?,
                note: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

pub fn game_content_relation_create_impl(
    db: &Db,
    input: GameContentRelationInput,
) -> AppResult<GameContentEdge> {
    db.with_transaction(|conn| {
        let project_id = input.project_id.trim().to_string();
        if project_id.is_empty() {
            return Err(AppError::Validation("项目 ID 不能为空".into()));
        }
        let source_id = input.source_object_id.trim().to_string();
        let target_id = input.target_object_id.trim().to_string();
        if source_id.is_empty() || target_id.is_empty() {
            return Err(AppError::Validation("源对象和目标对象不能为空".into()));
        }
        if source_id == target_id {
            return Err(AppError::Validation("内容对象不能与自己建立关系".into()));
        }
        let relation_type = clean_enum(&input.relation_type, "关系类型", EDGE_RELATIONS)?;
        if !OPEN_RELATIONS.contains(&relation_type.as_str()) {
            return Err(AppError::Validation(format!(
                "关系类型 {relation_type} 尚未开放"
            )));
        }
        let note = clean_text(input.note, "关系备注", MAX_NOTE_CHARS, false)?;

        ensure_game_project(conn, &project_id, true)?;
        let source_type = object_type_of(conn, &project_id, &source_id)?;
        let target_type = object_type_of(conn, &project_id, &target_id)?;
        if !relation_pair_allowed(&source_type, &target_type, &relation_type) {
            return Err(AppError::Validation(format!(
                "{source_type} 不能以 {relation_type} 指向 {target_type}"
            )));
        }
        if path_exists(conn, &project_id, &target_id, &source_id, &relation_type)? {
            return Err(AppError::Validation(
                "该关系会形成循环，已拒绝".into(),
            ));
        }

        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        let inserted = conn.execute(
            "INSERT INTO game_content_edges
             (id, project_id, source_object_id, target_object_id, relation_type, note,
              created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![
                id,
                project_id,
                source_id,
                target_id,
                relation_type,
                note,
                now
            ],
        );
        match inserted {
            Ok(_) => {}
            Err(rusqlite::Error::SqliteFailure(err, _))
                if err.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                return Err(AppError::Conflict("相同关系已存在".into()));
            }
            Err(err) => return Err(err.into()),
        }
        Ok(GameContentEdge {
            id,
            project_id,
            source_object_id: source_id,
            target_object_id: target_id,
            relation_type,
            note,
            created_at: now.clone(),
            updated_at: now,
        })
    })
}

pub fn game_content_relation_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("关系 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let project_id: String = conn
            .query_row(
                "SELECT project_id FROM game_content_edges WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("关系不存在: {id}")))?;
        ensure_game_project(conn, &project_id, true)?;
        conn.execute("DELETE FROM game_content_edges WHERE id = ?1", params![id])?;
        Ok(())
    })
}

// ── 薄命令 ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn game_content_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_type: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentList> {
    game_content_list_impl(&db, &project_id, object_type, keyword, limit, offset)
}

#[tauri::command]
pub fn game_content_get(db: State<'_, Arc<Db>>, id: String) -> AppResult<GameContentDetail> {
    game_content_get_impl(&db, &id)
}

#[tauri::command]
pub fn game_content_save(
    db: State<'_, Arc<Db>>,
    input: GameContentSaveInput,
) -> AppResult<GameContentObject> {
    game_content_save_impl(&db, input)
}

#[tauri::command]
pub fn game_content_set_lifecycle(
    db: State<'_, Arc<Db>>,
    id: String,
    archived: bool,
    expected_revision: i64,
) -> AppResult<GameContentObject> {
    game_content_set_lifecycle_impl(&db, &id, archived, expected_revision)
}

#[tauri::command]
pub fn game_content_relation_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: Option<String>,
) -> AppResult<Vec<GameContentEdge>> {
    game_content_relation_list_impl(&db, &project_id, object_id)
}

#[tauri::command]
pub fn game_content_relation_create(
    db: State<'_, Arc<Db>>,
    input: GameContentRelationInput,
) -> AppResult<GameContentEdge> {
    game_content_relation_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_relation_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<()> {
    game_content_relation_delete_impl(&db, &id)
}

// ── 测试 ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::BACKUP_TABLES;
    use crate::commands::project_workspace::{
        workspace_project_save_impl, workspace_project_set_status_impl, WorkspaceProject,
    };

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn make_project(db: &Db, name: &str, kind: &str) -> WorkspaceProject {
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

    fn save_input(project_id: &str, object_type: &str, name: &str) -> GameContentSaveInput {
        GameContentSaveInput {
            project_id: project_id.to_string(),
            object_type: object_type.to_string(),
            name: name.to_string(),
            ..Default::default()
        }
    }

    fn relation_input(
        project_id: &str,
        source: &str,
        target: &str,
        relation: &str,
    ) -> GameContentRelationInput {
        GameContentRelationInput {
            project_id: project_id.to_string(),
            source_object_id: source.to_string(),
            target_object_id: target.to_string(),
            relation_type: relation.to_string(),
            note: None,
        }
    }

    #[test]
    fn content_objects_crud_fields_and_project_isolation() {
        let db = memdb();
        let project_a = make_project(&db, "游戏 A", "game");
        let project_b = make_project(&db, "游戏 B", "game");

        let system = game_content_save_impl(
            &db,
            GameContentSaveInput {
                summary: Some("战斗与成长".into()),
                fields: GameContentFieldsInput {
                    goal: Some("提供有节奏的近战体验".into()),
                    rules: Some("命中/受击/硬直".into()),
                    ..Default::default()
                },
                ..save_input(&project_a.id, "system", "战斗系统")
            },
        )
        .unwrap();
        assert_eq!(system.revision, 1);
        assert_eq!(system.fields.goal, "提供有节奏的近战体验");

        let mechanic = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parent_object_id: Some(system.id.clone()),
                fields: GameContentFieldsInput {
                    purpose: Some("提供位移规避".into()),
                    parameters: Some("冷却 0.4 s".into()),
                    ..Default::default()
                },
                ..save_input(&project_a.id, "mechanic", "闪避机制")
            },
        )
        .unwrap();

        let list_a = game_content_list_impl(&db, &project_a.id, None, None, None, None).unwrap();
        assert_eq!(list_a.total, 2);
        let list_b = game_content_list_impl(&db, &project_b.id, None, None, None, None).unwrap();
        assert_eq!(list_b.total, 0);

        let detail = game_content_get_impl(&db, &system.id).unwrap();
        assert_eq!(detail.children.len(), 1);
        assert_eq!(detail.children[0].name, "闪避机制");
        assert!(detail.relations.is_empty());

        let mech_detail = game_content_get_impl(&db, &mechanic.id).unwrap();
        assert_eq!(mech_detail.object.fields.purpose, "提供位移规避");

        // 搜索与类型过滤只在 project 作用域内生效。
        let filtered = game_content_list_impl(
            &db,
            &project_a.id,
            Some("mechanic".into()),
            Some("闪避".into()),
            None,
            None,
        )
        .unwrap();
        assert_eq!(filtered.total, 1);
    }

    #[test]
    fn content_save_requires_revision_and_rejects_stale_write() {
        let db = memdb();
        let project = make_project(&db, "版本项目", "game");
        let object =
            game_content_save_impl(&db, save_input(&project.id, "level", "冰封遗迹")).unwrap();

        let updated = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(object.id.clone()),
                expected_revision: Some(1),
                summary: Some("第一版".into()),
                ..save_input(&project.id, "level", "冰封遗迹")
            },
        )
        .unwrap();
        assert_eq!(updated.revision, 2);

        let stale = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(object.id.clone()),
                expected_revision: Some(1),
                summary: Some("过期写入".into()),
                ..save_input(&project.id, "level", "冰封遗迹")
            },
        );
        assert!(matches!(stale, Err(AppError::Conflict(_))));

        let missing_expected = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(object.id.clone()),
                expected_revision: None,
                ..save_input(&project.id, "level", "冰封遗迹")
            },
        );
        assert!(matches!(missing_expected, Err(AppError::Validation(_))));

        // 类型不可原地修改。
        let type_switch = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(object.id),
                expected_revision: Some(2),
                ..save_input(&project.id, "mechanic", "冰封遗迹")
            },
        );
        assert!(matches!(type_switch, Err(AppError::Validation(_))));
    }

    #[test]
    fn parent_combo_self_reference_and_archived_readonly() {
        let db = memdb();
        let project = make_project(&db, "父子项目", "game");
        let system = game_content_save_impl(
            &db,
            save_input(&project.id, "system", "成长系统"),
        )
        .unwrap();
        let mechanic = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parent_object_id: Some(system.id.clone()),
                ..save_input(&project.id, "mechanic", "经验值机制")
            },
        )
        .unwrap();

        // 机制不能反过来包含系统。
        let bad_parent = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parent_object_id: Some(mechanic.id.clone()),
                ..save_input(&project.id, "system", "反向系统")
            },
        );
        assert!(matches!(bad_parent, Err(AppError::Validation(_))));

        // 不能以自身为父级。
        let self_parent = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(mechanic.id.clone()),
                expected_revision: Some(1),
                parent_object_id: Some(mechanic.id.clone()),
                ..save_input(&project.id, "mechanic", "经验值机制")
            },
        );
        assert!(matches!(self_parent, Err(AppError::Validation(_))));

        // 归档对象不可编辑。
        game_content_set_lifecycle_impl(&db, &mechanic.id, true, 1).unwrap();
        let archived_edit = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(mechanic.id.clone()),
                expected_revision: Some(2),
                ..save_input(&project.id, "mechanic", "经验值机制")
            },
        );
        assert!(matches!(archived_edit, Err(AppError::Validation(_))));

        // 恢复后再写入成功。
        let restored = game_content_set_lifecycle_impl(&db, &mechanic.id, false, 2).unwrap();
        assert_eq!(restored.lifecycle_status, "draft");
        assert_eq!(restored.revision, 3);
        let editable = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(mechanic.id),
                expected_revision: Some(3),
                summary: Some("恢复后可编辑".into()),
                ..save_input(&project.id, "mechanic", "经验值机制")
            },
        )
        .unwrap();
        assert_eq!(editable.revision, 4);
    }

    #[test]
    fn relations_whitelist_cycle_duplicate_and_cross_project() {
        let db = memdb();
        let project_a = make_project(&db, "关系 A", "game");
        let project_b = make_project(&db, "关系 B", "game");
        let system = game_content_save_impl(
            &db,
            save_input(&project_a.id, "system", "战斗系统"),
        )
        .unwrap();
        let mechanic = game_content_save_impl(
            &db,
            save_input(&project_a.id, "mechanic", "闪避机制"),
        )
        .unwrap();
        let level = game_content_save_impl(
            &db,
            save_input(&project_a.id, "level", "地下遗迹"),
        )
        .unwrap();

        let used = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &system.id, &mechanic.id, "uses_mechanic"),
        )
        .unwrap();
        assert_eq!(used.relation_type, "uses_mechanic");

        let duplicate = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &system.id, &mechanic.id, "uses_mechanic"),
        );
        assert!(matches!(duplicate, Err(AppError::Conflict(_))));

        // 机制不能「使用机制」指向自己之外的对象。
        let wrong_pair = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &mechanic.id, &system.id, "uses_mechanic"),
        );
        assert!(matches!(wrong_pair, Err(AppError::Validation(_))));

        // depends_on 允许跨类型，但不允许成环。
        game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &level.id, &system.id, "depends_on"),
        )
        .unwrap();
        let cycle = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &system.id, &level.id, "depends_on"),
        );
        assert!(matches!(cycle, Err(AppError::Validation(_))));

        // 跨项目对象不能建立关系。
        let foreign = game_content_save_impl(
            &db,
            save_input(&project_b.id, "mechanic", "别人的机制"),
        )
        .unwrap();
        let cross = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &system.id, &foreign.id, "uses_mechanic"),
        );
        assert!(matches!(cross, Err(AppError::NotFound(_))));

        // 解除关系不删除对象。
        let relations =
            game_content_relation_list_impl(&db, &project_a.id, None).unwrap();
        assert_eq!(relations.len(), 2);
        for edge in &relations {
            game_content_relation_delete_impl(&db, &edge.id).unwrap();
        }
        let remaining = game_content_get_impl(&db, &system.id).unwrap();
        assert!(remaining.relations.is_empty());
        assert!(game_content_get_impl(&db, &mechanic.id).is_ok());
    }

    #[test]
    fn non_game_and_archived_projects_reject_writes_but_allow_reads() {
        let db = memdb();
        let dev = make_project(&db, "开发项目", "development");
        let dev_write =
            game_content_save_impl(&db, save_input(&dev.id, "system", "不该存在"));
        assert!(matches!(dev_write, Err(AppError::Validation(_))));

        let game = make_project(&db, "归档项目", "game");
        let object =
            game_content_save_impl(&db, save_input(&game.id, "system", "已有系统")).unwrap();
        workspace_project_set_status_impl(&db, &game.id, "archived".into()).unwrap();

        let archived_write =
            game_content_save_impl(&db, save_input(&game.id, "system", "归档后新增"));
        assert!(matches!(archived_write, Err(AppError::Validation(_))));

        let archived_relation = game_content_relation_create_impl(
            &db,
            relation_input(&game.id, &object.id, &object.id, "depends_on"),
        );
        assert!(matches!(archived_relation, Err(AppError::Validation(_))));

        // 读取仍可用，且能读到自己已有对象。
        let list = game_content_list_impl(&db, &game.id, None, None, None, None).unwrap();
        assert_eq!(list.total, 1);
        assert!(game_content_get_impl(&db, &object.id).is_ok());
    }

    #[test]
    fn migration_v101_creates_tables_and_registers_backup() {
        let db = memdb();
        let version: i64 = db
            .with_read(|conn| {
                Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?)
            })
            .unwrap();
        assert_eq!(version, 101);

        for table in [
            "game_content_objects",
            "game_content_edges",
            "game_systems",
            "game_mechanics",
            "game_levels",
        ] {
            let exists: bool = db
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?1)",
                        params![table],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert!(exists, "表 {table} 未创建");
            let registered = BACKUP_TABLES.iter().any(|rule| rule.table == table);
            assert!(registered, "表 {table} 未登记 BACKUP_TABLES");
        }
    }
}
