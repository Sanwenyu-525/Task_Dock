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
    let Some(id) = delete_id else {
        return Ok(serde_json::json!(story_thread_snapshot_impl(db, project)?));
    };
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = story_thread_delete_impact_in_conn(&tx, project, id)?;
        tx.commit()?;
        Ok(result)
    })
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
