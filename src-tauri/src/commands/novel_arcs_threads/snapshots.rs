//! 小说快照查询，IPC 与 CLI 共用连接内核心。
use super::*;

pub fn character_arc_snapshot_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelCharacterArcSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = character_arc_snapshot_in_conn(&tx, project_id)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn character_arc_snapshot_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelCharacterArcSnapshot> {
    ensure_novel_project(conn, project_id, false)?;
    Ok(NovelCharacterArcSnapshot {
        arcs: read_arcs(conn, project_id)?,
        nodes: read_arc_nodes(conn, project_id)?,
        relation_stages: read_relation_stages(conn, project_id)?,
    })
}

pub fn story_thread_snapshot_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelStoryThreadSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = story_thread_snapshot_in_conn(&tx, project_id)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn story_thread_read_impl(
    db: &Db,
    project: &str,
    delete_id: Option<&str>,
) -> AppResult<serde_json::Value> {
    story_thread_scoped_read_impl(db, project, delete_id, None, None)
}

pub fn story_thread_scoped_read_impl(
    db: &Db,
    project: &str,
    delete_id: Option<&str>,
    chapter_id: Option<&str>,
    link_id: Option<&str>,
) -> AppResult<serde_json::Value> {
    if [delete_id, chapter_id, link_id].iter().flatten().count() > 1 {
        return Err(AppError::Validation(
            "删除预览、章节范围和关联定位不能同时指定".into(),
        ));
    }
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = if let Some(id) = delete_id {
            story_thread_delete_impact_in_conn(&tx, project, id)?
        } else if chapter_id.is_some() || link_id.is_some() {
            serde_json::json!(story_thread_locations_in_conn(
                &tx, project, chapter_id, link_id
            )?)
        } else {
            serde_json::json!(story_thread_snapshot_in_conn(&tx, project)?)
        };
        tx.commit()?;
        Ok(result)
    })
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThreadLocation {
    pub thread_id: String,
    pub thread_title: String,
    pub thread_kind: String,
    pub status: String,
    pub link_id: String,
    pub role: String,
    pub target_type: String,
    pub target_id: String,
    pub target_name: String,
    pub chapter_id: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThreadLocations {
    pub locations: Vec<NovelStoryThreadLocation>,
}

pub fn story_thread_locations_in_conn(
    conn: &Connection,
    project: &str,
    chapter_id: Option<&str>,
    link_id: Option<&str>,
) -> AppResult<NovelStoryThreadLocations> {
    ensure_novel_project(conn, project, false)?;
    let (scope, id) = match (chapter_id, link_id) {
        (Some(chapter), None) => {
            crate::commands::project_workspace::chapter_merge::ensure_active_chapter_in_conn(
                conn, project, chapter,
            )?;
            ("c.id=?2", chapter)
        }
        (None, Some(link)) => ("l.id=?2", link),
        _ => {
            return Err(AppError::Validation(
                "请只指定章节范围或关联定位之一".into(),
            ))
        }
    };
    // 只投影位置；切章不读取整本条目正文、状态历史、目标映射或章节正文。
    let mut stmt = conn.prepare(&format!(
        "SELECT t.id,t.title,t.thread_kind,t.status,l.id,l.role,l.target_type,l.target_id,
           CASE l.target_type WHEN 'chapter' THEN c.title ELSE s.title END,c.id
         FROM novel_story_thread_links l
         JOIN novel_story_threads t ON t.id=l.thread_id AND t.project_id=l.project_id
         LEFT JOIN novel_scene_plans s ON l.target_type='scene'
           AND s.id=l.target_id AND s.project_id=l.project_id
         JOIN novel_active_chapters c ON c.project_id=l.project_id AND c.id=
           CASE l.target_type WHEN 'chapter' THEN l.target_id WHEN 'scene' THEN s.chapter_id END
         WHERE l.project_id=?1 AND {scope}
         ORDER BY CASE l.role WHEN 'setup' THEN 0 WHEN 'expected_payoff' THEN 1
           WHEN 'actual_payoff' THEN 2 WHEN 'related' THEN 3 ELSE 4 END,
           t.importance DESC,t.title,t.id,l.target_type,l.target_id,l.id"
    ))?;
    let locations = stmt
        .query_map(params![project, id], |row| {
            Ok(NovelStoryThreadLocation {
                thread_id: row.get(0)?,
                thread_title: row.get(1)?,
                thread_kind: row.get(2)?,
                status: row.get(3)?,
                link_id: row.get(4)?,
                role: row.get(5)?,
                target_type: row.get(6)?,
                target_id: row.get(7)?,
                target_name: row.get(8)?,
                chapter_id: row.get(9)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(NovelStoryThreadLocations { locations })
}

pub fn story_thread_snapshot_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelStoryThreadSnapshot> {
    ensure_novel_project(conn, project_id, false)?;
    let maps = load_target_maps(conn, project_id)?;
    let threads = read_threads(conn, project_id)?;
    let links = read_thread_links(conn, project_id, &maps, None)?;
    let warnings = build_thread_warnings(&threads, &links, &maps);
    Ok(NovelStoryThreadSnapshot {
        threads,
        links,
        status_history: read_status_history(conn, project_id)?,
        warnings,
    })
}

#[tauri::command]
pub fn novel_story_thread_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
    delete_id: Option<String>,
    chapter_id: Option<String>,
    link_id: Option<String>,
) -> AppResult<serde_json::Value> {
    story_thread_scoped_read_impl(
        &db,
        &project_id,
        delete_id.as_deref(),
        chapter_id.as_deref(),
        link_id.as_deref(),
    )
}

#[cfg(test)]
mod tests;
