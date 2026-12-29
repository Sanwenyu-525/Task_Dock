//! 项目门禁、校验与数据库加载。

use super::*;

/// 只校验长度、不查控制字符（允许换行）的长文本校验：原与
/// `novel_timeline_scene::validation` 各一份字符级相同的副本，已收敛到 `util::validation`。
pub(crate) use crate::util::validation::validate_text_len as validate_text;

/// 枚举校验：10 个模块原各一份、文案与参数顺序都不同，已统一到 `util::validation`。
pub(crate) use crate::util::validation::validate_enum;

pub(crate) fn ensure_project(conn: &Connection, project_id: &str, write: bool) -> AppResult<()> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT kind, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((kind, status)) = row else {
        return Err(AppError::NotFound("小说项目不存在".into()));
    };
    if kind != "novel" {
        return Err(AppError::Validation("该操作只适用于小说项目".into()));
    }
    if write && status != "active" {
        return Err(AppError::Validation(
            "项目已归档，连续性检查写入被拒绝；恢复为进行中后才能修改".into(),
        ));
    }
    Ok(())
}

pub(crate) fn normalize_optional_id(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

pub(crate) fn short_excerpt(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= 160 {
        trimmed.to_string()
    } else {
        let mut out: String = trimmed.chars().take(157).collect();
        out.push('…');
        out
    }
}

pub(crate) fn fingerprint(rule_id: &str, target_type: &str, target_id: &str, key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(rule_id.as_bytes());
    hasher.update(b"|");
    hasher.update(target_type.as_bytes());
    hasher.update(b"|");
    hasher.update(target_id.as_bytes());
    hasher.update(b"|");
    hasher.update(key.trim().as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(crate) fn rule_source_label(selected: &[&RuleDef]) -> &'static str {
    if selected.iter().all(|rule| rule.source == "deterministic") {
        "deterministic"
    } else if selected.iter().all(|rule| rule.source == "heuristic") {
        "heuristic"
    } else {
        "mixed"
    }
}

pub(crate) fn scope_name(
    data: &ContinuityData,
    scope_kind: &str,
    scope_id: Option<&str>,
) -> AppResult<String> {
    match scope_kind {
        "book" => Ok("全书".into()),
        "chapter" => {
            let id = scope_id.ok_or_else(|| AppError::Validation("章节范围必须选择章节".into()))?;
            data.chapters
                .get(id)
                .map(|chapter| chapter.title.clone())
                .ok_or_else(|| AppError::Validation("章节不属于当前项目".into()))
        }
        "scene" => {
            let id = scope_id.ok_or_else(|| AppError::Validation("场景范围必须选择场景".into()))?;
            data.scenes
                .get(id)
                .map(|scene| scene.title.clone())
                .ok_or_else(|| AppError::Validation("场景不属于当前项目".into()))
        }
        _ => Err(AppError::Validation(
            "检查范围必须是 book/chapter/scene 之一".into(),
        )),
    }
}

pub(crate) fn scope_matches(
    scope_kind: &str,
    scope_id: Option<&str>,
    chapter_id: Option<&str>,
    scene_id: Option<&str>,
) -> bool {
    match scope_kind {
        "book" => true,
        "chapter" => scope_id.is_some() && chapter_id == scope_id,
        "scene" => scope_id.is_some() && scene_id == scope_id,
        _ => false,
    }
}

/// 事件级规则的主定位只是展示位置，不是唯一的实际检查覆盖。
/// 仅已登记的当期呈现及场景关联可将事件纳入定向检查；不猜测旧定位。
pub(crate) fn event_scope_rule(rule_id: &str) -> bool {
    matches!(rule_id, interval_time::RULE | interval_time::ORDER_RULE | "event.relative_anchor_missing")
}

pub(crate) fn rule_scope_matches<'a>(
    data: &ContinuityData,
    scope_kind: &str,
    scope_id: Option<&str>,
    rule_id: &str,
    target_id: &'a str,
    chapter_id: Option<&str>,
    scene_id: Option<&str>,
    event_evidence_ids: impl Iterator<Item=&'a str>,
) -> bool {
    if scope_kind == "book" {
        return true;
    }
    if event_scope_rule(rule_id) {
        return std::iter::once(target_id).chain(event_evidence_ids).any(|event_id| {
            data.event_positions.get(event_id).is_some_and(|positions| positions.iter().any(|(chapter,scene)| {
                scope_matches(scope_kind, scope_id, Some(chapter.as_str()), scene.as_deref())
            }))
        });
    }
    scope_matches(scope_kind, scope_id, chapter_id, scene_id)
}

pub(crate) fn load_data(conn: &Connection, project_id: &str) -> AppResult<ContinuityData> {
    let mut chapters = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title, word_count FROM novel_active_chapters WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            ChapterInfo {
                title: row.get(1)?,
                words: row.get(2)?,
            },
        ))
    })?;
    for row in rows {
        let (id, chapter) = row?;
        chapters.insert(id, chapter);
    }

    let mut scenes = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT s.id,s.title,s.chapter_id,s.location_id,s.status
         FROM novel_scene_plans s JOIN novel_active_chapters c
           ON c.id=s.chapter_id AND c.project_id=s.project_id
         WHERE s.project_id=?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            SceneInfo {
                title: row.get(1)?,
                chapter_id: row.get(2)?,
                location_id: row.get(3)?,
                status: row.get(4)?,
            },
        ))
    })?;
    for row in rows {
        let (id, scene) = row?;
        scenes.insert(id, scene);
    }

    let mut events = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT id, title, time_kind, start_value, end_value, relative_anchor_event_id,
                location_id, time_precision, calendar_ref
         FROM novel_timeline_events WHERE project_id = ?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            EventInfo {
                title: row.get(1)?,
                time_kind: row.get(2)?,
                start_value: row.get(3)?,
                end_value: row.get(4)?,
                relative_anchor_event_id: row.get(5)?,
                location_id: row.get(6)?,
                time_precision: row.get(7)?,
                calendar_ref: row.get(8)?,
            },
        ))
    })?;
    for row in rows {
        let (id, event) = row?;
        events.insert(id, event);
    }

    let mut threads = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title, status FROM novel_story_threads WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            ThreadInfo {
                title: row.get(1)?,
                status: row.get(2)?,
            },
        ))
    })?;
    for row in rows {
        let (id, thread) = row?;
        threads.insert(id, thread);
    }

    let mut links = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT id, thread_id, role, target_type, target_id
         FROM novel_story_thread_links WHERE project_id = ?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(LinkInfo {
            id: row.get(0)?,
            thread_id: row.get(1)?,
            role: row.get(2)?,
            target_type: row.get(3)?,
            target_id: row.get(4)?,
        })
    })?;
    for row in rows {
        links.push(row?);
    }

    let mut relations = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT id, from_event_id, to_event_id, relation_type, hard_constraint
         FROM novel_timeline_event_relations WHERE project_id = ?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(RelationInfo {
            id: row.get(0)?,
            from_event_id: row.get(1)?,
            to_event_id: row.get(2)?,
            relation_type: row.get(3)?,
            hard_constraint: row.get::<_, i64>(4)? == 1,
        })
    })?;
    for row in rows {
        relations.push(row?);
    }

    let mut presentations = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT p.id,p.event_id,p.chapter_id,p.scene_id
         FROM novel_event_presentations p JOIN novel_active_chapters c
           ON c.id=p.chapter_id AND c.project_id=p.project_id
         WHERE p.project_id=?1 AND (p.scene_id IS NULL OR EXISTS(
             SELECT 1 FROM novel_scene_plans s WHERE s.id=p.scene_id
               AND s.project_id=p.project_id AND s.chapter_id=p.chapter_id
         ))",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(PresentationInfo {
            id: row.get(0)?,
            event_id: row.get(1)?,
            chapter_id: row.get(2)?,
            scene_id: row.get(3)?,
        })
    })?;
    for row in rows {
        presentations.push(row?);
    }

    let mut scene_event_links = HashSet::new();
    let mut stmt = conn.prepare(
        "SELECT scene_id, entity_id FROM novel_scene_links
         WHERE project_id = ?1 AND entity_type = 'timeline_event'",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for row in rows {
        scene_event_links.insert(row?);
    }

    let mut locations = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, name FROM novel_worldview_entries WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (id, name) = row?;
        locations.insert(id, name);
    }

    let mut characters = HashSet::new();
    let mut stmt = conn.prepare("SELECT id FROM novel_characters WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| row.get::<_, String>(0))?;
    for row in rows {
        characters.insert(row?);
    }

    let mut plotlines = HashSet::new();
    let mut stmt = conn.prepare("SELECT id FROM novel_plotlines WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| row.get::<_, String>(0))?;
    for row in rows {
        plotlines.insert(row?);
    }

    // 建索引一次即可匹配多个章/场景，避免长篇逐条规则重新遍历所有呈现。
    let mut event_positions: HashMap<String, Vec<(String,Option<String>)>> = HashMap::new();
    for presentation in &presentations {
        if events.contains_key(&presentation.event_id) {
            event_positions.entry(presentation.event_id.clone()).or_default()
                .push((presentation.chapter_id.clone(),presentation.scene_id.clone()));
        }
    }
    for (scene_id,event_id) in &scene_event_links {
        if let Some(scene) = scenes.get(scene_id).filter(|_| events.contains_key(event_id)) {
            event_positions.entry(event_id.clone()).or_default()
                .push((scene.chapter_id.clone(),Some(scene_id.clone())));
        }
    }
    for positions in event_positions.values_mut() {
        positions.sort();
        positions.dedup();
    }
    Ok(ContinuityData {
        chapters,
        scenes,
        events,
        threads,
        links,
        relations,
        presentations,
        scene_event_links,
        event_positions,
        locations,
        characters,
        plotlines,
    })
}
