//! 场景连接内业务核心；调用方负责事务、版本和关联联动。
use super::*;

pub fn scene_save_data_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    draft: NovelScenePlanDraft,
) -> AppResult<NovelScenePlan> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let id = strict_timeline_id(id)?;
    let saved_id = (|| -> AppResult<String> {
        ensure_novel_project(conn, &project_id, true)?;
        let chapter_id = validate_text(&draft.chapter_id, "章节", 120, false)?;
        ensure_chapter(conn, &project_id, &chapter_id)?;
        let title = validate_text(&draft.title, "场景标题", MAX_TITLE_CHARS, false)?;
        let summary = validate_text(&draft.summary, "场景摘要", MAX_SUMMARY_CHARS, true)?;
        let scene_goal = validate_text(&draft.scene_goal, "场景目的", MAX_LONG_TEXT_CHARS, true)?;
        let preconditions = draft
            .preconditions
            .as_deref()
            .map(|value| validate_text(value, "前置条件", MAX_LONG_TEXT_CHARS, true))
            .transpose()?;
        let conflict = validate_text(&draft.conflict, "冲突", MAX_LONG_TEXT_CHARS, true)?;
        let outcome = validate_text(&draft.outcome, "结果", MAX_LONG_TEXT_CHARS, true)?;
        let story_time_ref =
            validate_text(&draft.story_time_ref, "故事时间说明", MAX_SHORT_CHARS, true)?;
        let emotional_start =
            validate_text(&draft.emotional_start, "起始情绪", MAX_EMOTION_CHARS, true)?;
        let emotional_end =
            validate_text(&draft.emotional_end, "结束情绪", MAX_EMOTION_CHARS, true)?;
        let status = validate_enum(&draft.status, "场景状态", SCENE_STATUSES)?;
        if !(0..=MAX_SORT_ORDER).contains(&draft.sort_order) {
            return Err(AppError::Validation(format!(
                "场景排序必须在 0 到 {MAX_SORT_ORDER} 之间"
            )));
        }
        if !(0..=100_000).contains(&draft.target_word_count) {
            return Err(AppError::Validation(
                "预计字数必须在 0 到 100000 之间".into(),
            ));
        }
        let pov = normalize_optional_id(draft.pov_character_id.clone());
        if let Some(character) = pov.as_deref() {
            ensure_character(conn, &project_id, character)?;
        }
        let location = normalize_optional_id(draft.location_id.clone());
        if let Some(place) = location.as_deref() {
            ensure_location(conn, &project_id, place)?;
        }
        let previous_chapter = id
            .as_deref()
            .map(|existing| read_scene(conn, &project_id, existing).map(|s| s.chapter_id))
            .transpose()?;
        let append = draft.append_to_chapter == Some(true);
        if append
            && (previous_chapter.is_none() || previous_chapter.as_deref() == Some(&chapter_id))
        {
            return Err(AppError::Validation(
                "请选择其他章节来移动已保存的场景".into(),
            ));
        }
        let mut sort_order = draft.sort_order;
        if previous_chapter.as_deref() != Some(&chapter_id) {
            let (count, last): (i64, i64) = conn.query_row(
                "SELECT COUNT(*), COALESCE(MAX(sort_order), -1) FROM novel_scene_plans
                 WHERE project_id = ?1 AND chapter_id = ?2",
                params![project_id, chapter_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            if count >= MAX_SCENES_PER_CHAPTER as i64 {
                return Err(AppError::Validation(format!(
                    "单章场景规划最多 {MAX_SCENES_PER_CHAPTER} 个"
                )));
            }
            if append {
                sort_order = if last < MAX_SORT_ORDER {
                    last + 1
                } else {
                    compact_chapter_scene_order(conn, &project_id, &chapter_id)?;
                    count
                };
            }
        }
        let now = now_iso();
        if let Some(existing) = id {
            let changed = conn.execute(
                "UPDATE novel_scene_plans SET chapter_id = ?1, title = ?2, summary = ?3,
                    sort_order = ?4, scene_goal = ?5, conflict = ?6, outcome = ?7,
                    pov_character_id = ?8, location_id = ?9, story_time_ref = ?10,
                    target_word_count = ?11, emotional_start = ?12, emotional_end = ?13,
                    status = ?14, updated_at = ?15, preconditions = COALESCE(?18, preconditions)
                 WHERE id = ?16 AND project_id = ?17",
                params![
                    chapter_id,
                    title,
                    summary,
                    sort_order,
                    scene_goal,
                    conflict,
                    outcome,
                    pov,
                    location,
                    story_time_ref,
                    draft.target_word_count,
                    emotional_start,
                    emotional_end,
                    status,
                    now,
                    existing,
                    project_id,
                    preconditions
                ],
            )?;
            if changed == 0 {
                return Err(AppError::NotFound("场景不存在".into()));
            }
            Ok(existing)
        } else {
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO novel_scene_plans
                    (id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                     conflict, outcome, pov_character_id, location_id, story_time_ref,
                     target_word_count, emotional_start, emotional_end, status,
                     created_at, updated_at, preconditions)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?17, ?18)",
                params![
                    new_id,
                    project_id,
                    chapter_id,
                    title,
                    summary,
                    sort_order,
                    scene_goal,
                    conflict,
                    outcome,
                    pov,
                    location,
                    story_time_ref,
                    draft.target_word_count,
                    emotional_start,
                    emotional_end,
                    status,
                    now,
                    preconditions.unwrap_or_default()
                ],
            )?;
            Ok(new_id)
        }
    })();
    let saved_id = saved_id?;
    read_scene(conn, &project_id, &saved_id)
}

/// 历史手工排序可能已用到上限。按目录的完整顺序压紧目标章，再追加移入的场景。
fn compact_chapter_scene_order(conn: &Connection, project: &str, chapter: &str) -> AppResult<()> {
    conn.execute(
        "WITH ranked AS MATERIALIZED (
            SELECT id, row_number() OVER (ORDER BY sort_order, created_at, id) - 1 AS position
            FROM novel_scene_plans WHERE project_id=?1 AND chapter_id=?2
         )
         UPDATE novel_scene_plans AS s SET sort_order=ranked.position, updated_at=?3
         FROM ranked WHERE s.id=ranked.id AND s.sort_order<>ranked.position",
        params![project, chapter, now_iso()],
    )?;
    Ok(())
}

pub fn scene_reorder_data_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<NovelScenePlan>> {
    let project_id = project_id.trim().to_string();
    let chapter_id = chapter_id.trim().to_string();

    ensure_novel_project(conn, &project_id, true)?;
    ensure_chapter(conn, &project_id, &chapter_id)?;
    let mut current: Vec<String> = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT id FROM novel_scene_plans WHERE project_id = ?1 AND chapter_id = ?2
             ORDER BY sort_order, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id, chapter_id], |r| r.get(0))?;
    for row in rows {
        current.push(row?);
    }
    let unique = ordered_ids.iter().collect::<std::collections::HashSet<_>>();
    if ordered_ids.len() > MAX_SCENES_PER_CHAPTER
        || unique.len() != ordered_ids.len()
        || ordered_ids.len() != current.len()
        || ordered_ids.iter().any(|id| !current.contains(id))
    {
        return Err(AppError::Validation(
            "场景排序必须覆盖本章全部场景且不能跨章节".into(),
        ));
    }
    let now = now_iso();
    for (index, id) in ordered_ids.iter().enumerate() {
        conn.execute(
            "UPDATE novel_scene_plans SET sort_order = ?1, updated_at = ?2
                 WHERE id = ?3 AND project_id = ?4 AND chapter_id = ?5",
            params![index as i64, now, id, project_id, chapter_id],
        )?;
    }
    let mut stmt = conn.prepare(
        "SELECT id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                    conflict, outcome, pov_character_id, location_id, story_time_ref,
                    target_word_count, emotional_start, emotional_end, status,
                    created_at, updated_at, preconditions
             FROM novel_scene_plans WHERE project_id = ?1 AND chapter_id = ?2
             ORDER BY sort_order, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id, chapter_id], map_scene)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn scene_links_set_data_in_conn(
    conn: &Connection,
    project_id: &str,
    scene_id: &str,
    links: Vec<NovelSceneLinkDraft>,
) -> AppResult<Vec<NovelSceneLink>> {
    let project_id = project_id.trim().to_string();
    let scene_id = scene_id.trim().to_string();
    if links.len() > MAX_LINKS {
        return Err(AppError::Validation(format!(
            "单个场景最多关联 {MAX_LINKS} 个对象"
        )));
    }

    ensure_novel_project(conn, &project_id, true)?;
    ensure_scene(conn, &project_id, &scene_id)?;
    let mut normalized = HashMap::new();
    for draft in links {
        let entity_type =
            validate_enum(&draft.entity_type, "关联对象类型", SCENE_LINK_ENTITY_TYPES)?;
        let entity_id = validate_text(&draft.entity_id, "关联对象", 120, false)?;
        match entity_type.as_str() {
            "character" => ensure_character(conn, &project_id, &entity_id)?,
            "worldview" => ensure_worldview(conn, &project_id, &entity_id)?,
            "plotline" => ensure_plotline(conn, &project_id, &entity_id)?,
            "outline_node" => ensure_outline_node(conn, &project_id, &entity_id)?,
            "timeline_event" => ensure_timeline_event(conn, &project_id, &entity_id)?,
            _ => unreachable!(),
        }
        let role = validate_text(&draft.role, "关联角色", MAX_SHORT_CHARS, true)?;
        let note = validate_text(&draft.note, "关联备注", MAX_NOTE_CHARS, true)?;
        let fields = (role, note);
        match normalized.entry((entity_type, entity_id)) {
            std::collections::hash_map::Entry::Vacant(entry) => {
                entry.insert(fields);
            }
            std::collections::hash_map::Entry::Occupied(entry) => {
                if entry.get() != &fields {
                    return Err(AppError::Validation(
                        "同一关联对象存在不同角色或备注，请合并后再保存".into(),
                    ));
                }
            }
        }
    }
    let existing = conn.prepare(
        "SELECT entity_type, entity_id FROM novel_scene_links WHERE project_id=?1 AND scene_id=?2",
    )?.query_map(params![project_id, scene_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    for key in existing {
        if !normalized.contains_key(&key) {
            conn.execute(
                "DELETE FROM novel_scene_links WHERE project_id=?1 AND scene_id=?2 AND entity_type=?3 AND entity_id=?4",
                params![project_id, scene_id, key.0, key.1],
            )?;
        }
    }
    let now = now_iso();
    for ((entity_type, entity_id), (role, note)) in normalized {
        conn.execute(
            "INSERT INTO novel_scene_links
                    (id, project_id, scene_id, entity_type, entity_id, role, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(project_id,scene_id,entity_type,entity_id) DO UPDATE
                    SET role=excluded.role, note=excluded.note
                    WHERE role<>excluded.role OR note<>excluded.note",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                scene_id,
                entity_type,
                entity_id,
                role,
                note,
                now
            ],
        )?;
    }
    let mut stmt = conn.prepare(
        "SELECT id, project_id, scene_id, entity_type, entity_id, role, note, created_at
             FROM novel_scene_links WHERE project_id = ?1 AND scene_id = ?2
             ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id, scene_id], |r| {
        Ok(NovelSceneLink {
            id: r.get(0)?,
            project_id: r.get(1)?,
            scene_id: r.get(2)?,
            entity_type: r.get(3)?,
            entity_id: r.get(4)?,
            role: r.get(5)?,
            note: r.get(6)?,
            created_at: r.get(7)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}
