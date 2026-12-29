//! 第二批 E–H：小说设定/审校意见的桌面端只读同步快照。
//!
//! 契约：`.tmp/novel-eh-integration-contract.md` §1–2。
//! - `novel_mobile_companion_get`：读取最近一次推送快照（无则实时预览）；
//! - `novel_mobile_companion_push`：构建整包 payload 落 `novel_mobile_snapshots`，
//!   并写 `sync_changes('novel_companion')` 供手机 pull；
//! - `novel_mobile_review_resolve`：旧客户端兼容入口，缺少修订证据时明确拒绝；
//!   不修改小说状态、历史或快照；
//! - `novel_review_issue_mobile_drafts`：查询关联某条审校意见的手机草稿。
//!
//! 本模块不修改任何小说业务表；手机端对
//! `novel_companion` 只有 pull 权限。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::commands::novel_handoff::{daily_goal_snapshot, handoff_snapshot};
use crate::mobile_sync::sync::iso_to_ms;
use crate::util::time::now_ms;

mod review_publication;
pub(crate) use review_publication::{review_snapshot_publication, try_refresh_published_review_snapshot};

/// 与手机端 `COMPANION_KINDS` 对齐的地点判定关键词（小写包含匹配）。
const LOCATION_KEYWORDS: &[&str] = &["地点", "位置", "场所", "location", "place"];
/// 审校意见视为“已解决”的状态（变化说明生成用）。
const RESOLVED_STATUSES: &[&str] = &["fixed", "wont_fix", "false_positive"];

#[derive(Debug, Default)]
struct CompanionData {
    chapters: Vec<Value>,
    characters: Vec<Value>,
    locations: Vec<Value>,
    worldview: Vec<Value>,
    timeline: Vec<Value>,
    chapter_cast: Value,
    review_issues: Vec<Value>,
    counts: Value,
    handoff: Value,
    daily_goal: Value,
}

pub(crate) fn ensure_novel_project(conn: &Connection, project_id: &str) -> AppResult<()> {
    let kind = conn
        .query_row(
            "SELECT kind FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    match kind {
        Some(kind) if kind == "novel" => Ok(()),
        Some(_) => Err(AppError::Validation(
            "该操作仅对小说项目开放".into(),
        )),
        None => Err(AppError::NotFound("工作空间项目不存在".into())),
    }
}

fn project_name(conn: &Connection, project_id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT name FROM workspace_projects WHERE id = ?1",
        params![project_id],
        |row| row.get::<_, String>(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("工作空间项目不存在".into()))
}

fn is_location_kind(kind: &str) -> bool {
    let lower = kind.to_lowercase();
    LOCATION_KEYWORDS.iter().any(|keyword| lower.contains(keyword))
}

/// 别名自由文本（逗号/顿号/分号/换行分隔）拆为数组并去重保序。
fn split_aliases(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    raw.split([',', '，', '、', ';', '；', '\n', '\r'])
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .filter_map(|item| {
            if seen.insert(item.to_string()) {
                Some(item.to_string())
            } else {
                None
            }
        })
        .collect()
}

fn sorted_chapter_ids(ids: &mut Vec<String>, order: &HashMap<String, i64>) {
    ids.retain(|id| order.contains_key(id));
    ids.sort_by_key(|id| order.get(id).copied().unwrap_or(i64::MAX));
    ids.dedup();
}

/// 时间标签：起止值都在且不同时用 `~` 拼接；只有一个值时直接取该值。
fn build_time_label(start_value: &str, end_value: &str) -> String {
    let start = start_value.trim();
    let end = end_value.trim();
    match (start, end) {
        ("", end) => end.to_string(),
        (start, "") => start.to_string(),
        (start, end) if start == end => start.to_string(),
        (start, end) => format!("{start} ~ {end}"),
    }
}

fn normalize_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 去掉证据首尾成对的中英文引号。
fn strip_surrounding_quotes(text: &str) -> &str {
    let trimmed = text.trim();
    if trimmed.len() < 2 {
        return trimmed;
    }
    let first = trimmed.chars().next().unwrap();
    let last = trimmed.chars().next_back().unwrap();
    let paired = matches!(
        (first, last),
        ('"', '"') | ('“', '”') | ('‘', '’') | ('\'', '\'')
    );
    if !paired {
        return trimmed;
    }
    let start = first.len_utf8();
    let end = trimmed.len() - last.len_utf8();
    &trimmed[start..end]
}

/// 按空行分段，取 evidence 首个非空行（去引号后前 12 个字符）首次出现的段落
/// 下标（0 起）；找不到返回 `None`。
fn paragraph_index_of(content: &str, evidence: &str) -> Option<i64> {
    let needle_raw = evidence
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    let needle = strip_surrounding_quotes(needle_raw);
    let needle: String = needle.chars().take(12).collect();
    let needle_norm = normalize_whitespace(&needle);
    if needle_norm.is_empty() {
        return None;
    }

    let mut paragraphs: Vec<String> = Vec::new();
    let mut buffer = String::new();
    for line in content.lines() {
        if line.trim().is_empty() {
            if !buffer.trim().is_empty() {
                paragraphs.push(std::mem::take(&mut buffer));
            }
        } else {
            if !buffer.is_empty() {
                buffer.push('\n');
            }
            buffer.push_str(line);
        }
    }
    if !buffer.trim().is_empty() {
        paragraphs.push(buffer);
    }

    paragraphs
        .iter()
        .position(|paragraph| normalize_whitespace(paragraph).contains(&needle_norm))
        .map(|index| index as i64)
}

/// 收集项目当前全部设定/章节/审校数据。
///
/// `aliases_as_array`：手机同步 payload 用数组（手机解析器只接受数组）；
/// 桌面 GET 实时状态沿用 TS 契约的字符串形态。
fn collect_data(
    conn: &Connection,
    project_id: &str,
    aliases_as_array: bool,
) -> AppResult<CompanionData> {
    // 活动目录只含可进入的章节；历史正文单独保留供旧审校定位。
    let mut chapters: Vec<Value> = Vec::new();
    let mut chapter_order: HashMap<String, i64> = HashMap::new();
    let mut chapter_content: HashMap<String, String> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT c.id, c.title, c.sort_order, c.content,
                    EXISTS(SELECT 1 FROM novel_active_chapters a
                            WHERE a.id=c.id AND a.project_id=c.project_id)
               FROM novel_chapters c
              WHERE c.project_id = ?1
              ORDER BY c.sort_order ASC, c.created_at ASC, c.id ASC",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, bool>(4)?,
            ))
        })?;
        for item in rows {
            let (id, title, sort_order, content, active) = item?;
            chapter_content.insert(id.clone(), content);
            if !active {
                continue;
            }
            chapter_order.insert(id.clone(), sort_order);
            chapters.push(json!({
                "id": id,
                "title": title,
                "sortOrder": sort_order,
            }));
        }
    }

    // 世界观条目：kind 命中地点关键词的归入 locations，其余归入 worldview。
    struct WorldviewRow {
        id: String,
        name: String,
        kind: String,
        description: String,
        is_location: bool,
    }
    let mut worldview_rows: Vec<WorldviewRow> = Vec::new();
    let mut location_ids: HashSet<String> = HashSet::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, name, kind, description
               FROM novel_worldview_entries
              WHERE project_id = ?1
              ORDER BY sort_order ASC, created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?;
        for item in rows {
            let (id, name, kind, description) = item?;
            let is_location = is_location_kind(&kind);
            if is_location {
                location_ids.insert(id.clone());
            }
            worldview_rows.push(WorldviewRow {
                id,
                name,
                kind,
                description,
                is_location,
            });
        }
    }

    // 实体-章节引用：章节出场分组 + 每个实体的 chapterIds。
    // key = entity_type + '\u{1f}' + entity_id
    let mut entity_chapters: HashMap<String, Vec<String>> = HashMap::new();
    let mut chapter_cast: BTreeMap<String, Value> = BTreeMap::new();
    for chapter in &chapters {
        let id = chapter["id"].as_str().unwrap_or_default();
        chapter_cast.insert(
            id.to_string(),
            json!({
                "characterIds": [],
                "locationIds": [],
                "worldviewIds": [],
            }),
        );
    }
    {
        let mut stmt = conn.prepare(
            "SELECT chapter_id, entity_type, entity_id
               FROM novel_entity_refs
              WHERE project_id = ?1
              ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        for item in rows {
            let (chapter_id, entity_type, entity_id) = item?;
            let key = format!("{entity_type}\u{1f}{entity_id}");
            let ids = entity_chapters.entry(key).or_default();
            if !ids.contains(&chapter_id) {
                ids.push(chapter_id.clone());
            }

            if let Some(cast) = chapter_cast.get_mut(&chapter_id) {
                let field = match entity_type.as_str() {
                    "character" => "characterIds",
                    "worldview" => {
                        if location_ids.contains(&entity_id) {
                            "locationIds"
                        } else {
                            "worldviewIds"
                        }
                    }
                    _ => continue,
                };
                if let Some(array) = cast[field].as_array_mut() {
                    if !array
                        .iter()
                        .any(|value| value.as_str() == Some(entity_id.as_str()))
                    {
                        array.push(Value::String(entity_id.clone()));
                    }
                }
            }
        }
    }

    // 人物：先取基础行与名字映射，再双向归并关系。
    struct CharacterRow {
        id: String,
        name: String,
        aliases: String,
        faction: String,
        intro: String,
        appearance: String,
        background: String,
        motivation: String,
        status: String,
        notes: String,
    }
    let mut character_rows: Vec<CharacterRow> = Vec::new();
    let mut character_names: HashMap<String, String> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, name, aliases, faction, intro, appearance,
                    background, motivation, status, notes
               FROM novel_characters
              WHERE project_id = ?1
              ORDER BY sort_order ASC, created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok(CharacterRow {
                id: row.get(0)?,
                name: row.get(1)?,
                aliases: row.get(2)?,
                faction: row.get(3)?,
                intro: row.get(4)?,
                appearance: row.get(5)?,
                background: row.get(6)?,
                motivation: row.get(7)?,
                status: row.get(8)?,
                notes: row.get(9)?,
            })
        })?;
        for item in rows {
            let row = item?;
            character_names.insert(row.id.clone(), row.name.clone());
            character_rows.push(row);
        }
    }

    let mut relations: HashMap<String, Vec<Value>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, from_character_id, to_character_id, relation_type, description
               FROM novel_character_relations
              WHERE project_id = ?1
              ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?;
        for item in rows {
            let (id, from, to, relation_type, description) = item?;
            let target_name = |target: &str| {
                character_names
                    .get(target)
                    .cloned()
                    .unwrap_or_default()
            };
            relations
                .entry(from.clone())
                .or_default()
                .push(json!({
                    "id": id,
                    "targetId": to,
                    "targetName": target_name(&to),
                    "type": relation_type,
                    "description": description,
                }));
            relations
                .entry(to.clone())
                .or_default()
                .push(json!({
                    "id": id,
                    "targetId": from,
                    "targetName": target_name(&from),
                    "type": relation_type,
                    "description": description,
                }));
        }
    }

    let mut characters: Vec<Value> = Vec::new();
    for row in &character_rows {
        let mut chapter_ids = entity_chapters
            .remove(&format!("character\u{1f}{}", row.id))
            .unwrap_or_default();
        sorted_chapter_ids(&mut chapter_ids, &chapter_order);
        let aliases = if aliases_as_array {
            Value::Array(
                split_aliases(&row.aliases)
                    .into_iter()
                    .map(Value::String)
                    .collect(),
            )
        } else {
            Value::String(row.aliases.trim().to_string())
        };
        characters.push(json!({
            "id": row.id,
            "name": row.name,
            "aliases": aliases,
            "faction": row.faction,
            "intro": row.intro,
            // 契约：personality 取 appearance（无则空）；motivation 单独下发，
            // 手机端解析时会把 personality 与 motivation 合并展示。
            "personality": row.appearance.trim(),
            "background": row.background,
            "motivation": row.motivation,
            "status": row.status,
            "notes": row.notes,
            "chapterIds": chapter_ids,
            "relations": relations.get(&row.id).cloned().unwrap_or_default(),
        }));
    }

    // 地点 / 世界观。
    let mut locations: Vec<Value> = Vec::new();
    let mut worldview: Vec<Value> = Vec::new();
    for row in &worldview_rows {
        let mut chapter_ids = entity_chapters
            .remove(&format!("worldview\u{1f}{}", row.id))
            .unwrap_or_default();
        sorted_chapter_ids(&mut chapter_ids, &chapter_order);
        let value = json!({
            "id": row.id,
            "name": row.name,
            "description": row.description,
            "kind": row.kind,
            "chapterIds": chapter_ids,
        });
        if row.is_location {
            locations.push(value);
        } else {
            worldview.push(value);
        }
    }

    // 时间线。
    let mut timeline_chapter_ids: HashMap<String, Vec<String>> = HashMap::new();
    {
        // 契约：novel_timeline_event_links(entity_type='chapter')；
        // 当前表 CHECK 仅允许 character/worldview/plotline/outline_node，
        // 查不到时自然为空数组，不影响同步。
        let mut stmt = conn.prepare(
            "SELECT event_id, entity_id
               FROM novel_timeline_event_links
              WHERE project_id = ?1 AND entity_type = 'chapter'",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for item in rows {
            let (event_id, chapter_id) = item?;
            timeline_chapter_ids
                .entry(event_id)
                .or_default()
                .push(chapter_id);
        }
    }

    let mut timeline: Vec<Value> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, title, summary, start_value, end_value, time_kind
               FROM novel_timeline_events
              WHERE project_id = ?1
              ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?;
        for item in rows {
            let (id, title, summary, start_value, end_value, time_kind) = item?;
            let mut chapter_ids =
                timeline_chapter_ids.remove(&id).unwrap_or_default();
            sorted_chapter_ids(&mut chapter_ids, &chapter_order);
            timeline.push(json!({
                "id": id,
                "title": title,
                "summary": summary,
                "startValue": start_value,
                "endValue": end_value,
                "timeKind": time_kind,
                "timeLabel": build_time_label(&start_value, &end_value),
                "chapterIds": chapter_ids,
            }));
        }
    }

    // 审校意见：JOIN 轮次限定同项目，LEFT JOIN 章节取标题，
    // paragraphIndex 由章节正文 + evidence 首行前 12 字实时计算。
    let mut review_issues: Vec<Value> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT i.id, i.chapter_id, c.title, i.issue_type, i.severity,
                    i.title, i.description, i.evidence, i.suggested_action,
                    i.status, i.updated_at, i.source
               FROM novel_review_issues i
               JOIN novel_review_rounds r
                 ON r.id = i.round_id AND r.project_id = i.project_id
               LEFT JOIN novel_chapters c
                 ON c.id = i.chapter_id AND c.project_id = i.project_id
              WHERE i.project_id = ?1
              ORDER BY i.updated_at DESC, i.id ASC",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, String>(10)?,
                row.get::<_, String>(11)?,
            ))
        })?;
        for item in rows {
            let (
                id,
                chapter_id,
                chapter_title,
                issue_type,
                severity,
                title,
                description,
                evidence,
                suggested_action,
                status,
                updated_at,
                source,
            ) = item?;
            let chapter_title = chapter_title.unwrap_or_default();
            let paragraph_index = chapter_id
                .as_deref()
                .and_then(|cid| chapter_content.get(cid))
                .and_then(|content| paragraph_index_of(content, &evidence));
            let updated_at_ms = iso_to_ms(&updated_at).unwrap_or(0);
            let issue_kind = if issue_type == "continuity" {
                "continuity"
            } else {
                "issue"
            };
            review_issues.push(json!({
                "id": id,
                "projectId": project_id,
                "chapterId": chapter_id,
                "chapterTitle": chapter_title,
                "issueType": issue_type,
                "type": issue_kind,
                "severity": severity,
                "title": title,
                "description": description,
                "evidence": evidence,
                "suggestedAction": suggested_action,
                "status": status,
                "paragraphIndex": paragraph_index,
                "updatedAt": updated_at_ms,
                "source": source,
            }));
        }
    }

    let counts = json!({
        "characters": characters.len(),
        "locations": locations.len(),
        "worldview": worldview.len(),
        "timeline": timeline.len(),
        "reviewIssues": review_issues.len(),
    });
    let handoff = handoff_snapshot(conn, project_id)?;
    let daily_goal = daily_goal_snapshot(conn, project_id)?;

    Ok(CompanionData {
        chapters,
        characters,
        locations,
        worldview,
        timeline,
        chapter_cast: Value::Object(
            chapter_cast
                .into_iter()
                .map(|(key, value)| (key, value))
                .collect(),
        ),
        review_issues,
        counts,
        handoff,
        daily_goal,
    })
}

fn settings_object(data: &CompanionData) -> Value {
    json!({
        "characters": data.characters,
        "locations": data.locations,
        "worldview": data.worldview,
        "timeline": data.timeline,
        "chapterCast": data.chapter_cast,
        "handoff": data.handoff,
        "dailyGoal": data.daily_goal,
    })
}

fn old_array<'a>(old: Option<&'a Value>, path: &[&str]) -> Option<&'a Value> {
    let mut current = old?;
    for key in path {
        current = current.get(*key)?;
    }
    Some(current)
}

fn old_character_map(old: Option<&Value>) -> HashMap<String, Value> {
    old_array(old, &["settings", "characters"])
        .or_else(|| old.and_then(|value| value.get("characters")))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    item.get("id")
                        .and_then(Value::as_str)
                        .map(|id| (id.to_string(), item.clone()))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn old_string_map(old: Option<&Value>, path: &[&str], id_key: &str) -> HashMap<String, Value> {
    old_array(old, path)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    item.get(id_key)
                        .and_then(Value::as_str)
                        .map(|id| (id.to_string(), item.clone()))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 相对上次推送快照的人类可读变化说明（仅覆盖契约列出的主要类别；
/// 章节/出场等结构变化由调用方用整包比对兜底）。
fn diff_changes(old: Option<&Value>, data: &CompanionData) -> Vec<String> {
    let mut changes = Vec::new();

    let old_characters = old_character_map(old);
    for character in &data.characters {
        let id = character["id"].as_str().unwrap_or_default();
        let name = character["name"].as_str().unwrap_or_default();
        let intro = character["intro"].as_str().unwrap_or_default();
        match old_characters.get(id) {
            None => changes.push(format!("新增人物：{name}")),
            Some(old_row) => {
                let old_intro = old_row["intro"].as_str().unwrap_or_default();
                if old_intro != intro {
                    changes.push(format!("人物：{name} 已更新简介"));
                }
            }
        }
    }

    let old_locations = old_string_map(old, &["settings", "locations"], "id");
    for location in &data.locations {
        let id = location["id"].as_str().unwrap_or_default();
        let name = location["name"].as_str().unwrap_or_default();
        let description = location["description"].as_str().unwrap_or_default();
        match old_locations.get(id) {
            None => changes.push(format!("新增地点：{name}")),
            Some(old_row) => {
                if old_row["description"].as_str().unwrap_or_default() != description {
                    changes.push(format!("地点：{name} 已更新摘要"));
                }
            }
        }
    }

    let old_worldview = old_string_map(old, &["settings", "worldview"], "id");
    for entry in &data.worldview {
        let id = entry["id"].as_str().unwrap_or_default();
        let name = entry["name"].as_str().unwrap_or_default();
        let description = entry["description"].as_str().unwrap_or_default();
        match old_worldview.get(id) {
            None => changes.push(format!("新增世界观：{name}")),
            Some(old_row) => {
                if old_row["description"].as_str().unwrap_or_default() != description {
                    changes.push(format!("世界观：{name} 已更新摘要"));
                }
            }
        }
    }

    let old_timeline = old_string_map(old, &["settings", "timeline"], "id");
    for event in &data.timeline {
        let id = event["id"].as_str().unwrap_or_default();
        let title = event["title"].as_str().unwrap_or_default();
        let summary = event["summary"].as_str().unwrap_or_default();
        match old_timeline.get(id) {
            None => changes.push(format!("新增时间线：{title}")),
            Some(old_row) => {
                if old_row["summary"].as_str().unwrap_or_default() != summary {
                    changes.push(format!("时间线：{title} 已更新"));
                }
            }
        }
    }

    let old_issues = old_string_map(old, &["reviewIssues"], "id");
    for issue in &data.review_issues {
        let id = issue["id"].as_str().unwrap_or_default();
        let title = issue["title"].as_str().unwrap_or_default();
        let status = issue["status"].as_str().unwrap_or_default();
        match old_issues.get(id) {
            None => changes.push(format!("新增审校意见：{title}")),
            Some(old_row) => {
                let old_status = old_row["status"].as_str().unwrap_or_default();
                let was_resolved = RESOLVED_STATUSES.contains(&old_status);
                let is_resolved = RESOLVED_STATUSES.contains(&status);
                if !was_resolved && is_resolved {
                    changes.push(format!("审校意见已解决：{title}"));
                }
            }
        }
    }

    changes
}

/// 推送时的变化说明：字段级差异为空时，再用整包核心区段比对区分
/// “有结构变化但未归类”和“确实无内容变化”。
fn build_push_changes(old: Option<&Value>, data: &CompanionData) -> Vec<String> {
    let mut changes = diff_changes(old, data);
    if !changes.is_empty() {
        return changes;
    }

    let settings = settings_object(data);
    let sections_equal = match old {
        Some(old_payload) => {
            let old_chapters = old_payload.get("chapters");
            let old_settings = old_payload.get("settings");
            let old_issues = old_payload.get("reviewIssues");
            old_chapters == Some(&json!(data.chapters))
                && old_settings == Some(&settings)
                && old_issues == Some(&json!(data.review_issues))
        }
        None => {
            data.chapters.is_empty()
                && data.characters.is_empty()
                && data.locations.is_empty()
                && data.worldview.is_empty()
                && data.timeline.is_empty()
                && data.review_issues.is_empty()
        }
    };

    if sections_equal {
        changes.push("已更新手机快照（无内容变化）".to_string());
    } else {
        changes.push("已更新手机快照".to_string());
    }
    changes
}

fn load_snapshot(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Option<(String, i64, String)>> {
    conn.query_row(
        "SELECT payload, generated_at, updated_at
           FROM novel_mobile_snapshots WHERE project_id = ?1",
        params![project_id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        },
    )
    .optional()
    .map_err(AppError::from)
}

/// 组装并写入一次快照 + sync_changes 日志。调用方须已处于事务中，
/// 且 `data` 使用数组别名形态（手机 payload）。
fn write_snapshot(
    conn: &Connection,
    project_id: &str,
    data: &CompanionData,
) -> AppResult<(i64, Vec<String>)> {
    let old = load_snapshot(conn, project_id)?;
    let old_payload = old
        .as_ref()
        .and_then(|(payload, _, _)| serde_json::from_str::<Value>(payload).ok());
    let changes = build_push_changes(old_payload.as_ref(), data);
    let generated_at = now_ms();
    let updated_at = crate::agents::now_iso();
    let settings = settings_object(data);

    // chapterCast 同时放在 settings 内（桌面 TS 契约）和顶层
    // （手机 parseNovelCompanionSnapshot 读顶层），两边各放一份。
    let payload = json!({
        "version": 1,
        "projectId": project_id,
        "generatedAt": generated_at,
        "changes": changes,
        "chapters": data.chapters,
        "settings": settings,
        "chapterCast": data.chapter_cast,
        "reviewIssues": data.review_issues,
        "handoff": data.handoff,
        "dailyGoal": data.daily_goal,
    });
    persist_snapshot_payload(conn, project_id, &payload, generated_at, &updated_at)?;
    Ok((generated_at, changes))
}

/// The single local publication sink for both explicit full snapshots and
/// restricted refreshes of an already published review row.
fn persist_snapshot_payload(
    conn: &Connection,
    project_id: &str,
    payload: &Value,
    generated_at: i64,
    updated_at: &str,
) -> AppResult<()> {
    let payload_text = serde_json::to_string(payload)?;
    conn.execute(
        "INSERT INTO novel_mobile_snapshots
           (project_id, payload, generated_at, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(project_id) DO UPDATE SET
           payload = excluded.payload,
           generated_at = excluded.generated_at,
           updated_at = excluded.updated_at",
        params![project_id, payload_text, generated_at, updated_at],
    )?;
    conn.execute(
        "INSERT INTO sync_changes (entity, id, deleted, changed_at)
         VALUES ('novel_companion', ?1, 0, ?2)",
        params![project_id, updated_at],
    )?;
    Ok(())
}

pub fn get_impl(db: &Db, project_id: &str) -> AppResult<Value> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id)?;
        let name = project_name(conn, project_id)?;

        let stored = load_snapshot(conn, project_id)?;
        // 桌面 GET 实时 settings：别名沿用 TS 契约的字符串形态。
        let data = collect_data(conn, project_id, false)?;

        let mut pushed_at: Option<i64> = None;
        let generated_at: Option<i64>;
        let mut stored_changes: Vec<String> = Vec::new();
        let mut changed_since_pushed: Vec<String> = Vec::new();

        if let Some((payload, generated, updated)) = stored {
            pushed_at = iso_to_ms(&updated);
            generated_at = Some(generated);
            if let Ok(old_payload) = serde_json::from_str::<Value>(&payload) {
                stored_changes = old_payload
                    .get("changes")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                changed_since_pushed = diff_changes(Some(&old_payload), &data);
            }
        } else {
            // 从未推送：实时预览，generatedAt 取当前时间，pushedAt=null。
            generated_at = Some(now_ms());
        }

        let synced_devices: i64 = conn.query_row(
            "SELECT COUNT(*) FROM mobile_devices WHERE revoked_at IS NULL",
            [],
            |row| row.get(0),
        )?;

        Ok(json!({
            "projectId": project_id,
            "projectName": name,
            "pushedAt": pushed_at,
            "generatedAt": generated_at,
            "counts": data.counts,
            "changes": stored_changes,
            "chapters": data.chapters,
            "settings": settings_object(&data),
            "reviewIssues": data.review_issues,
            "handoff": data.handoff,
            "dailyGoal": data.daily_goal,
            "changedSincePushed": changed_since_pushed,
            "syncedDevices": synced_devices,
        }))
    })
}

pub fn push_impl(db: &Db, project_id: &str) -> AppResult<Value> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    db.with_transaction(|conn| push_snapshot_in_conn(conn, project_id))
}

/// Publish through the caller's transaction, without a second connection or commit.
pub(crate) fn push_snapshot_in_conn(conn: &Connection, project_id: &str) -> AppResult<Value> {
    ensure_novel_project(conn, project_id)?;
    let data = collect_data(conn, project_id, true)?;
    let (generated_at, changes) = write_snapshot(conn, project_id, &data)?;
    Ok(json!({
        "generatedAt": generated_at,
        "pushedAt": generated_at,
        "counts": data.counts,
        "changes": changes,
    }))
}

/// Compatibility entry for older desktop clients. A v1 draft links issue IDs
/// but does not prove the current issue revision, adoption, before/after text,
/// or an author's review of that exact evidence. It must never mark an issue
/// fixed; use the shared revision/manual-review workflow (or an explicitly
/// labelled ordinary manual status decision) instead.
pub fn review_resolve_impl(
    db: &Db,
    project_id: &str,
    issue_id: &str,
    _note: Option<&str>,
) -> AppResult<Value> {
    let project_id = project_id.trim();
    let issue_id = issue_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    if issue_id.is_empty() {
        return Err(AppError::Validation("issueId 不能为空".into()));
    }
    db.with_read(|conn| {
        // Preserve the established project-scoped lookup and meaningful error
        // for an absent issue, while making the legacy operation read-only.
        ensure_novel_project(conn, project_id)?;
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_review_issues WHERE id=?1 AND project_id=?2)",
            params![issue_id, project_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound("审校意见不存在".into()));
        }
        Err(AppError::Conflict(
            "旧手机草稿复核入口缺少修订与版本证据。请在审校问题中使用「修订与人工复核」；仅手工标记不等于人工复核。".into(),
        ))
    })
}

/// 查询关联某条审校意见的手机草稿（未被新快照取代），按发送时间倒序。
pub fn mobile_drafts_impl(
    db: &Db,
    project_id: &str,
    issue_id: &str,
) -> AppResult<Vec<Value>> {
    let project_id = project_id.trim();
    let issue_id = issue_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    if issue_id.is_empty() {
        return Err(AppError::Validation("issueId 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id)?;
        let mut stmt = conn.prepare(
            "SELECT id, chapter_id, title, word_count, sent_at, status,
                    merged, resolved_at, review_issue_ids
               FROM novel_draft_inbox
              WHERE project_id = ?1
                AND status <> 'superseded'
                AND EXISTS (
                    SELECT 1 FROM json_each(review_issue_ids)
                     WHERE value = ?2
                )
              ORDER BY sent_at DESC, id ASC",
        )?;
        let rows = stmt.query_map(params![project_id, issue_id], |row| {
            let review_issue_ids = row.get::<_, String>(8)?;
            let ids =
                crate::mobile_sync::sync::parse_review_issue_ids(&review_issue_ids);
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "chapterId": row.get::<_, String>(1)?,
                "proposedTitle": row.get::<_, String>(2)?,
                "wordCount": row.get::<_, i64>(3)?,
                "sentAt": row.get::<_, i64>(4)?,
                "status": row.get::<_, String>(5)?,
                "merged": row.get::<_, i64>(6)? != 0,
                "resolvedAt": row.get::<_, Option<i64>>(7)?,
                "reviewIssueIds": ids,
            }))
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })
}

#[tauri::command]
pub fn novel_mobile_companion_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<Value> {
    get_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_mobile_companion_push(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<Value> {
    push_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_mobile_review_resolve(
    db: State<'_, Arc<Db>>,
    project_id: String,
    issue_id: String,
    note: Option<String>,
) -> AppResult<Value> {
    review_resolve_impl(&db, &project_id, &issue_id, note.as_deref())
}

#[tauri::command]
pub fn novel_review_issue_mobile_drafts(
    db: State<'_, Arc<Db>>,
    project_id: String,
    issue_id: String,
) -> AppResult<Vec<Value>> {
    mobile_drafts_impl(&db, &project_id, &issue_id)
}
