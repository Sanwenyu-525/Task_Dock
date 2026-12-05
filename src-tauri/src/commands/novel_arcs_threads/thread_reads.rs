//! 伏笔/线索按项目读取，条目、关联和状态历史共用一致快照。
use super::*;
const THREAD_SELECT: &str =
    "SELECT t.id,t.project_id,t.thread_kind,t.title,t.description,t.status,t.importance,
    t.expected_payoff,t.actual_payoff,t.created_at,t.updated_at,
    COALESCE(v.revision,0) AS revision_counter,COALESCE(v.updated_at,'') AS revision_at
    FROM novel_story_threads t LEFT JOIN agent_resource_revisions v
    ON v.resource_kind='novel.story_thread' AND v.resource_id=t.id";
pub fn map_thread(row: &Row<'_>) -> rusqlite::Result<NovelStoryThread> {
    Ok(NovelStoryThread {
        revision: crate::agent_access::store::effective_revision(
            row.get("revision_counter")?,
            &row.get::<_, String>("revision_at")?,
            &row.get::<_, String>("updated_at")?,
        ),
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        thread_kind: row.get("thread_kind")?,
        title: row.get("title")?,
        description: row.get("description")?,
        status: row.get("status")?,
        importance: row.get("importance")?,
        expected_payoff: row.get("expected_payoff")?,
        actual_payoff: row.get("actual_payoff")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn read_threads(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelStoryThread>> {
    let mut stmt = conn.prepare(&format!("{THREAD_SELECT} WHERE t.project_id=?1 ORDER BY t.status,t.importance DESC,t.updated_at DESC,t.id"))?;
    let rows = stmt.query_map(params![project_id], map_thread)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

pub fn read_thread(conn: &Connection, project_id: &str, id: &str) -> AppResult<NovelStoryThread> {
    conn.query_row(
        &format!("{THREAD_SELECT} WHERE t.project_id=?1 AND t.id=?2"),
        params![project_id, id],
        map_thread,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("伏笔/线索条目不存在或已被删除".into()))
}

pub struct ThreadTargetMaps {
    chapters: HashMap<String, (String, i64)>,
    scenes: HashMap<String, (String, String)>,
    characters: HashMap<String, String>,
    plotlines: HashMap<String, String>,
    events: HashMap<String, String>,
}

pub fn load_target_maps(conn: &Connection, project_id: &str) -> AppResult<ThreadTargetMaps> {
    let mut chapters = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title, word_count FROM novel_chapters WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?)))
    })? {
        let (id, value) = row.map_err(AppError::from)?;
        chapters.insert(id, value);
    }
    let mut scenes = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title, status FROM novel_scene_plans WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?)))
    })? {
        let (id, value) = row.map_err(AppError::from)?;
        scenes.insert(id, value);
    }
    let mut characters = HashMap::new();
    let mut stmt = conn.prepare("SELECT id, name FROM novel_characters WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, name) = row.map_err(AppError::from)?;
        characters.insert(id, name);
    }
    let mut plotlines = HashMap::new();
    let mut stmt = conn.prepare("SELECT id, name FROM novel_plotlines WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, name) = row.map_err(AppError::from)?;
        plotlines.insert(id, name);
    }
    let mut events = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title FROM novel_timeline_events WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, title) = row.map_err(AppError::from)?;
        events.insert(id, title);
    }
    Ok(ThreadTargetMaps {
        chapters,
        scenes,
        characters,
        plotlines,
        events,
    })
}

pub fn resolve_thread_link_target(
    maps: &ThreadTargetMaps,
    target_type: &str,
    target_id: &str,
) -> (bool, String) {
    match target_type {
        "chapter" => maps
            .chapters
            .get(target_id)
            .map(|(title, _)| (true, title.clone()))
            .unwrap_or((false, String::new())),
        "scene" => maps
            .scenes
            .get(target_id)
            .map(|(title, _)| (true, title.clone()))
            .unwrap_or((false, String::new())),
        "character" => maps
            .characters
            .get(target_id)
            .map(|name| (true, name.clone()))
            .unwrap_or((false, String::new())),
        "plotline" => maps
            .plotlines
            .get(target_id)
            .map(|name| (true, name.clone()))
            .unwrap_or((false, String::new())),
        "timeline_event" => maps
            .events
            .get(target_id)
            .map(|title| (true, title.clone()))
            .unwrap_or((false, String::new())),
        _ => (false, String::new()),
    }
}

pub fn read_thread_links(
    conn: &Connection,
    project_id: &str,
    maps: &ThreadTargetMaps,
    thread_filter: Option<&str>,
) -> AppResult<Vec<NovelStoryThreadLink>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, thread_id, role, target_type, target_id, note, created_at
         FROM novel_story_thread_links WHERE project_id = ?1 AND (?2 IS NULL OR thread_id=?2)
         ORDER BY thread_id, role, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id, thread_filter], |row| {
        Ok(NovelStoryThreadLink {
            id: row.get("id")?,
            project_id: row.get("project_id")?,
            thread_id: row.get("thread_id")?,
            role: row.get("role")?,
            target_type: row.get("target_type")?,
            target_id: row.get("target_id")?,
            target_name: String::new(),
            invalid: false,
            note: row.get("note")?,
            created_at: row.get("created_at")?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let mut link = row.map_err(AppError::from)?;
        let (valid, name) = resolve_thread_link_target(maps, &link.target_type, &link.target_id);
        link.invalid = !valid;
        link.target_name = name;
        out.push(link);
    }
    Ok(out)
}

pub fn map_status_history(row: &Row<'_>) -> rusqlite::Result<NovelStoryThreadStatusEntry> {
    Ok(NovelStoryThreadStatusEntry {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        thread_id: row.get("thread_id")?,
        from_status: row.get("from_status")?,
        to_status: row.get("to_status")?,
        reason: row.get("reason")?,
        chapter_id: row.get("chapter_id")?,
        scene_id: row.get("scene_id")?,
        timeline_event_id: row.get("timeline_event_id")?,
        chapter_title: row.get("chapter_title")?,
        scene_title: row.get("scene_title")?,
        timeline_event_title: row.get("timeline_event_title")?,
        changed_at: row.get("changed_at")?,
    })
}

pub fn read_status_history(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelStoryThreadStatusEntry>> {
    read_thread_history(conn, project_id, None)
}
pub fn read_thread_history(
    conn: &Connection,
    project_id: &str,
    thread_filter: Option<&str>,
) -> AppResult<Vec<NovelStoryThreadStatusEntry>> {
    let mut stmt = conn.prepare(
        "SELECT h.id, h.project_id, h.thread_id, h.from_status, h.to_status, h.reason,
                h.chapter_id, h.scene_id, h.timeline_event_id,
                COALESCE(ch.title, '') AS chapter_title,
                COALESCE(sc.title, '') AS scene_title,
                COALESCE(ev.title, '') AS timeline_event_title,
                h.changed_at
         FROM novel_story_thread_status_history h
         LEFT JOIN novel_chapters ch
           ON ch.id = h.chapter_id AND ch.project_id = h.project_id
         LEFT JOIN novel_scene_plans sc
           ON sc.id = h.scene_id AND sc.project_id = h.project_id
         LEFT JOIN novel_timeline_events ev
           ON ev.id = h.timeline_event_id AND ev.project_id = h.project_id
         WHERE h.project_id = ?1 AND (?2 IS NULL OR h.thread_id=?2)
         ORDER BY h.thread_id, h.changed_at, h.id",
    )?;
    let rows = stmt.query_map(params![project_id, thread_filter], map_status_history)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

pub fn build_thread_warnings(
    threads: &[NovelStoryThread],
    links: &[NovelStoryThreadLink],
    maps: &ThreadTargetMaps,
) -> Vec<NovelStoryThreadWarning> {
    let mut warnings = Vec::new();
    for link in links.iter().filter(|link| link.invalid) {
        warnings.push(NovelStoryThreadWarning {
            thread_id: link.thread_id.clone(),
            kind: "invalid_link".into(),
            message: format!(
                "关联目标已不存在：{}（{}）；证据保留，请重新定位或解除关联",
                link.target_id,
                match link.role.as_str() {
                    "setup" => "设置位置",
                    "expected_payoff" => "预期回收",
                    "actual_payoff" => "实际回收",
                    "related" => "相关对象",
                    _ => "证据",
                }
            ),
            link_id: Some(link.id.clone()),
        });
    }

    for thread in threads {
        let has_valid_actual = links.iter().any(|link| {
            link.thread_id == thread.id && link.role == "actual_payoff" && !link.invalid
        });
        if thread.status == "resolved" && !has_valid_actual {
            warnings.push(NovelStoryThreadWarning {
                thread_id: thread.id.clone(),
                kind: "resolved_without_actual".into(),
                message: "已标记为已回收，但没有实际回收位置；请补证据或确认无需定位".into(),
                link_id: None,
            });
        }

        if matches!(thread.status.as_str(), "resolved" | "abandoned") {
            continue;
        }
        let mut seen_targets = HashSet::new();
        for link in links.iter().filter(|link| {
            link.thread_id == thread.id && link.role == "expected_payoff" && !link.invalid
        }) {
            let reached = match link.target_type.as_str() {
                "chapter" => maps
                    .chapters
                    .get(&link.target_id)
                    .is_some_and(|(_, words)| *words > 0),
                "scene" => maps
                    .scenes
                    .get(&link.target_id)
                    .is_some_and(|(_, status)| matches!(status.as_str(), "written" | "revised")),
                _ => false,
            };
            if !reached {
                continue;
            }
            let key = format!("{}:{}", link.target_type, link.target_id);
            if !seen_targets.insert(key) {
                continue;
            }
            warnings.push(NovelStoryThreadWarning {
                thread_id: thread.id.clone(),
                kind: "expected_position_reached".into(),
                message: format!(
                    "预期回收位置「{}」已有正文/已写出，但条目仍为 {}；请检查是否需要更新状态",
                    if link.target_name.is_empty() {
                        &link.target_id
                    } else {
                        &link.target_name
                    },
                    thread.status
                ),
                link_id: Some(link.id.clone()),
            });
        }
    }
    warnings
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThreadDetail {
    #[serde(flatten)]
    pub thread: NovelStoryThread,
    pub links: Vec<NovelStoryThreadLink>,
    pub status_history: Vec<NovelStoryThreadStatusEntry>,
    pub warnings: Vec<NovelStoryThreadWarning>,
}
pub fn read_thread_detail_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<NovelStoryThreadDetail> {
    let thread = read_thread(conn, project, id)?;
    let maps = load_target_maps(conn, project)?;
    let links = read_thread_links(conn, project, &maps, Some(id))?;
    let warnings = build_thread_warnings(std::slice::from_ref(&thread), &links, &maps);
    Ok(NovelStoryThreadDetail {
        thread,
        links,
        status_history: read_thread_history(conn, project, Some(id))?,
        warnings,
    })
}

pub fn story_thread_delete_impact_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<serde_json::Value> {
    use crate::agent_access::domains::idempotency::fingerprint;
    use serde_json::json;

    ensure_novel_project(conn, project, false)?;
    let detail = read_thread_detail_in_conn(conn, project, id)?;
    let links = detail.links.len();
    let status_history = detail.status_history.len();
    let target = json!(detail);
    let hash = fingerprint(
        "novel.story_thread.delete",
        &json!({"projectId":project, "target":target}),
    );
    Ok(json!({"projectId":project,"target":target,"previewHash":hash,
        "impact":{"links":links,"statusHistory":status_history,"referencedTargetsDeleted":0}}))
}

pub fn require_story_thread_delete_preview(
    conn: &Connection,
    project: &str,
    id: &str,
    revision: i64,
    hash: &str,
) -> AppResult<serde_json::Value> {
    let current = story_thread_delete_impact_in_conn(conn, project, id)?;
    if current["target"]["revision"].as_i64() != Some(revision)
        || current["previewHash"].as_str() != Some(hash)
    {
        return Err(AppError::Conflict(
            "条目、关联或状态历史已变化，请重新预览并确认".into(),
        ));
    }
    Ok(current)
}
