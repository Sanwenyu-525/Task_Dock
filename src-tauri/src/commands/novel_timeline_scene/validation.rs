//! 文本、引用与时间线环校验。

use super::*;

/// 只校验长度、不查控制字符（允许换行）的长文本校验：原与
/// `novel_continuity::data` 各一份字符级相同的副本，已收敛到 `util::validation`。
pub(crate) use crate::util::validation::validate_text_len as validate_text;

/// 枚举校验：10 个模块原各一份、文案与参数顺序都不同，已统一到 `util::validation`。
pub(crate) use crate::util::validation::validate_enum;

// ── 通用校验 ────────────────────────────────────────────────────────

pub(crate) fn normalize_optional_id(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub(crate) fn ensure_novel_project(
    conn: &Connection,
    project_id: &str,
    write: bool,
) -> AppResult<()> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT kind, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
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
            "项目已归档，时间线与场景规划只读；恢复为进行中后才能修改".into(),
        ));
    }
    Ok(())
}

pub(crate) fn ensure_chapter(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_chapters WHERE id = ?1 AND project_id = ?2)",
        params![chapter_id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        crate::commands::project_workspace::chapter_merge::ensure_active_chapter_in_conn(
            conn, project_id, chapter_id,
        )
    } else {
        Err(AppError::Validation("章节不属于当前小说项目".into()))
    }
}

pub(crate) fn ensure_character(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_characters WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("人物不属于当前小说项目".into()))
    }
}

pub(crate) fn ensure_worldview(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_worldview_entries WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("世界观条目不属于当前小说项目".into()))
    }
}

/// role='worldview_history' 的语义校验：目标必须是 kind='event' 的世界观历史事件。
/// 调用前已由 `ensure_worldview` 确认条目存在且同项目；此处只区分 kind 不匹配，
/// 错误文案与「条目不存在 / 跨项目」分开。
pub(crate) fn ensure_worldview_history_event(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<()> {
    let kind: Option<String> = conn
        .query_row(
            "SELECT kind FROM novel_worldview_entries WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
            |r| r.get(0),
        )
        .optional()?;
    match kind {
        Some(kind) if kind == "event" => Ok(()),
        _ => Err(AppError::Validation(
            "role='worldview_history' 只能关联世界观历史事件（kind=event）".into(),
        )),
    }
}

pub(crate) fn ensure_location(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_worldview_entries
                       WHERE id = ?1 AND project_id = ?2 AND kind = 'location')",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation(
            "地点必须是当前项目中的 location 条目".into(),
        ))
    }
}

pub(crate) fn ensure_plotline(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_plotlines WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("剧情线不属于当前小说项目".into()))
    }
}

pub(crate) fn ensure_outline_node(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_outline_nodes WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("大纲节点不属于当前小说项目".into()))
    }
}

pub(crate) fn ensure_timeline_event(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_timeline_events WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("时间线事件不属于当前小说项目".into()))
    }
}

pub(crate) fn ensure_scene(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("场景不属于当前小说项目".into()))
    }
}

pub(crate) fn validate_event_draft(
    conn: &Connection,
    project_id: &str,
    id: Option<&str>,
    draft: &NovelTimelineEventDraft,
) -> AppResult<(
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    Option<String>,
    String,
)> {
    let title = validate_text(&draft.title, "事件标题", MAX_TITLE_CHARS, false)?;
    let summary = validate_text(&draft.summary, "事件摘要", MAX_SUMMARY_CHARS, true)?;
    let time_kind = validate_enum(&draft.time_kind, "时间类型", TIME_KINDS)?;
    let time_precision = validate_enum(&draft.time_precision, "时间精度", TIME_PRECISIONS)?;
    let start_value = validate_text(&draft.start_value, "起始时间", MAX_SHORT_CHARS, true)?;
    let end_value = validate_text(&draft.end_value, "结束时间", MAX_SHORT_CHARS, true)?;
    let calendar_ref = validate_text(&draft.calendar_ref, "历法", MAX_CALENDAR_CHARS, true)?;
    let relative_offset = validate_text(&draft.relative_offset, "相对偏移", MAX_SHORT_CHARS, true)?;
    let status = validate_enum(&draft.status, "事件状态", EVENT_STATUSES)?;
    let anchor = normalize_optional_id(draft.relative_anchor_event_id.clone());
    let location = normalize_optional_id(draft.location_id.clone());

    match time_kind.as_str() {
        "absolute" => {
            if !end_value.is_empty() || anchor.is_some() || !relative_offset.is_empty() {
                return Err(AppError::Validation(
                    "绝对时间不能同时携带结束时间、相对锚点或偏移".into(),
                ));
            }
            if start_value.is_empty() {
                return Err(AppError::Validation("绝对时间必须填写起始时间".into()));
            }
            if time_precision == "unknown" {
                return Err(AppError::Validation(
                    "绝对时间必须选择有效的时间精度".into(),
                ));
            }
        }
        "interval" => {
            if anchor.is_some() || !relative_offset.is_empty() {
                return Err(AppError::Validation(
                    "区间时间不能同时携带相对锚点或偏移".into(),
                ));
            }
            if start_value.is_empty() || end_value.is_empty() {
                return Err(AppError::Validation(
                    "区间时间必须同时填写开始与结束".into(),
                ));
            }
        }
        "relative" => {
            if !start_value.is_empty() || !end_value.is_empty() {
                return Err(AppError::Validation(
                    "相对时间不能同时携带绝对或区间时间值".into(),
                ));
            }
            if anchor.is_none() {
                return Err(AppError::Validation("相对时间必须选择锚点事件".into()));
            }
            if relative_offset.is_empty() {
                return Err(AppError::Validation("相对时间必须填写相对偏移".into()));
            }
            if time_precision == "unknown" {
                return Err(AppError::Validation(
                    "相对时间必须选择有效的时间精度".into(),
                ));
            }
        }
        "unknown" => {
            if !start_value.is_empty()
                || !end_value.is_empty()
                || anchor.is_some()
                || !relative_offset.is_empty()
            {
                return Err(AppError::Validation(
                    "未知时间不应填写时间值、锚点或偏移".into(),
                ));
            }
        }
        _ => {}
    }

    if let Some(anchor_id) = anchor.as_deref() {
        if Some(anchor_id) == id {
            return Err(AppError::Validation("事件不能以自己为相对锚点".into()));
        }
        ensure_timeline_event(conn, project_id, anchor_id)?;
        ensure_anchor_chain_acyclic(conn, project_id, id, anchor_id)?;
    }
    if let Some(location_id) = location.as_deref() {
        ensure_location(conn, project_id, location_id)?;
    }

    Ok((
        title,
        summary,
        time_kind,
        start_value,
        end_value,
        time_precision,
        calendar_ref,
        anchor,
        relative_offset,
        location,
        status,
    ))
}

pub(crate) fn ensure_anchor_chain_acyclic(
    conn: &Connection,
    project_id: &str,
    current_id: Option<&str>,
    first_anchor: &str,
) -> AppResult<()> {
    let Some(current_id) = current_id else {
        return Ok(());
    };
    let mut cursor = Some(first_anchor.to_string());
    let mut steps = 0usize;
    while let Some(event_id) = cursor {
        if event_id == current_id {
            return Err(AppError::Validation(
                "相对时间锚点形成循环，请调整锚点链".into(),
            ));
        }
        steps += 1;
        if steps > 500 {
            return Err(AppError::Validation("相对时间锚点链超过 500 层".into()));
        }
        cursor = conn
            .query_row(
                "SELECT relative_anchor_event_id FROM novel_timeline_events
                 WHERE id = ?1 AND project_id = ?2",
                params![event_id, project_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    }
    Ok(())
}

/// 顺序型硬关系归一为「较早 → 较晚」的有向边；因果/重叠关系不参与顺序环。
pub(crate) fn temporal_edge(
    from_event: &str,
    to_event: &str,
    relation_type: &str,
) -> Option<(String, String)> {
    match relation_type {
        "before" | "starts_with" | "ends_with" | "depends_on" => {
            Some((from_event.to_string(), to_event.to_string()))
        }
        "after" => Some((to_event.to_string(), from_event.to_string())),
        _ => None,
    }
}

pub(crate) fn has_cycle(edges: &[(String, String)]) -> bool {
    let mut graph: HashMap<&str, Vec<&str>> = HashMap::new();
    for (from, to) in edges {
        graph.entry(from.as_str()).or_default().push(to.as_str());
    }
    pub(crate) fn dfs<'a>(
        node: &'a str,
        graph: &HashMap<&'a str, Vec<&'a str>>,
        visiting: &mut Vec<&'a str>,
        done: &mut Vec<&'a str>,
    ) -> bool {
        if visiting.contains(&node) {
            return true;
        }
        if done.contains(&node) {
            return false;
        }
        visiting.push(node);
        if let Some(next) = graph.get(node) {
            for item in next {
                if dfs(item, graph, visiting, done) {
                    return true;
                }
            }
        }
        visiting.pop();
        done.push(node);
        false
    }
    let mut done = Vec::new();
    for node in graph.keys().copied() {
        let mut visiting = Vec::new();
        if dfs(node, &graph, &mut visiting, &mut done) {
            return true;
        }
    }
    false
}
