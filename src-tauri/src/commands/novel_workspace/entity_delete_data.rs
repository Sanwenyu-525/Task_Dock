//! 删除连接内数据核心，调用方负责授权、确认、版本与外层事务。
use super::*;

pub fn character_delete_data_in_conn(conn: &Connection, id: &str) -> AppResult<()> {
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
             WHERE project_id = ?2 AND (from_character_id = ?1 OR to_character_id = ?1)",
        params![id, project_id],
    )?;
    conn.execute(
        "DELETE FROM novel_entity_refs
             WHERE project_id = ?2 AND entity_type = 'character' AND entity_id = ?1",
        params![id, project_id],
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
    conn.execute(
        "DELETE FROM novel_characters WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
    )?;
    Ok(())
}

pub fn worldview_delete_data_in_conn(conn: &Connection, id: &str) -> AppResult<()> {
    let project_id = owner_of_worldview(conn, id)?;
    ensure_novel_project(conn, &project_id, true)?;
    // 关联清理分三类：
    // - 显式清理：按项目解除章节引用、事件参与和场景设定关联。
    // - 外键置空：`novel_scene_plans.location_id` / `novel_timeline_events.location_id`
    //   经外键 ON DELETE SET NULL 自动置空，这里不重复处理。
    // - 故意保留：`novel_story_thread_links` 是弱引用，目标删除后保留行作为证据，
    //   由剧情线快照标记 invalid 并给出提醒，不静默丢证据。
    conn.execute(
        "DELETE FROM novel_entity_refs
             WHERE project_id = ?2 AND entity_type = 'worldview' AND entity_id = ?1",
        params![id, project_id],
    )?;
    conn.execute(
        "DELETE FROM novel_timeline_event_links
             WHERE project_id = ?2 AND entity_type = 'worldview' AND entity_id = ?1",
        params![id, project_id],
    )?;
    conn.execute(
        "DELETE FROM novel_scene_links WHERE project_id = ?2 AND entity_type = 'worldview' AND entity_id = ?1",
        params![id, project_id],
    )?;
    conn.execute(
        "DELETE FROM novel_worldview_entries WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
    )?;
    Ok(())
}
