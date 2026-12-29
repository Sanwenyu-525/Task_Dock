//! 弧光节点的连接内业务，维护节点及新旧父弧光版本。
use super::*;
pub fn character_arc_node_save_impl(
    db: &Db,
    project_id: &str,
    arc_id: &str,
    id: Option<String>,
    draft: NovelCharacterArcNodeDraft,
) -> AppResult<NovelCharacterArcNode> {
    character_arc_node_save_checked_impl(db, project_id, arc_id, id, draft, None)
}
pub fn character_arc_node_save_checked_impl(
    db: &Db,
    project_id: &str,
    arc_id: &str,
    id: Option<String>,
    draft: NovelCharacterArcNodeDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelCharacterArcNode> {
    db.with_transaction(|conn| {
        character_arc_node_save_in_conn(
            conn,
            project_id,
            arc_id,
            id,
            draft,
            expected_revision,
            &ui_arc_actor(),
        )
    })
}
pub fn character_arc_node_save_in_conn(
    conn: &Connection,
    project_id: &str,
    arc_id: &str,
    id: Option<String>,
    draft: NovelCharacterArcNodeDraft,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelCharacterArcNode> {
    let title = validate_text(&draft.title, "节点标题", MAX_TITLE, false)?;
    let node_kind = validate_enum(&draft.node_kind, "节点类型", ARC_NODE_KINDS)?;
    let description = validate_text(&draft.description, "节点说明", MAX_TEXT, true)?;
    let chapter_id = normalize_optional_id(draft.chapter_id);
    let scene_id = normalize_optional_id(draft.scene_id);
    let timeline_event_id = normalize_optional_id(draft.timeline_event_id);
    let outline_node_id = normalize_optional_id(draft.outline_node_id);
    let sort_order = validate_sort_order(draft.sort_order, "节点顺序")?;
    let id = normalize_optional_id(id);
    ensure_novel_project(conn, project_id, true)?;
    let before = id
        .as_deref()
        .map(|id| read_arc_node(conn, project_id, id))
        .transpose()?;
    check_arc_expected(before.as_ref().map(|row| row.revision), expected_revision)?;
    if before.as_ref().is_some_and(|row| row.arc_id != arc_id) {
        read_arc(conn, project_id, arc_id)?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_character_arc_nodes WHERE project_id=?1 AND arc_id=?2",
            params![project_id, arc_id],
            |r| r.get(0),
        )?;
        if count >= MAX_NODES_PER_ARC {
            return Err(AppError::Conflict("目标弧光的节点数量已达上限".into()));
        }
    }

    let saved_id = {
        ensure_novel_project(conn, project_id, true)?;
        let arc_owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_character_arcs WHERE id = ?1",
                params![arc_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(arc_owner) = arc_owner else {
            return Err(AppError::NotFound("人物弧光不存在或已被删除".into()));
        };
        if arc_owner != project_id {
            return Err(AppError::Validation("人物弧光不属于当前项目".into()));
        }
        if let Some(chapter_id) = chapter_id.as_deref() {
            ensure_chapter(conn, project_id, chapter_id)?;
        }
        if let Some(scene_id) = scene_id.as_deref() {
            ensure_scene(conn, project_id, scene_id, chapter_id.as_deref())?;
        }
        if let Some(event_id) = timeline_event_id.as_deref() {
            ensure_timeline_event(conn, project_id, event_id)?;
        }
        if let Some(outline_id) = outline_node_id.as_deref() {
            ensure_outline_node(conn, project_id, outline_id)?;
        }
        let now = now_iso();
        match id {
            None => {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_character_arc_nodes
                     WHERE project_id = ?1 AND arc_id = ?2",
                    params![project_id, arc_id],
                    |r| r.get(0),
                )?;
                if count >= MAX_NODES_PER_ARC {
                    return Err(AppError::Conflict(format!(
                        "每条弧光最多登记 {MAX_NODES_PER_ARC} 个节点"
                    )));
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_character_arc_nodes
                     (id, project_id, arc_id, title, node_kind, description, chapter_id,
                      scene_id, timeline_event_id, outline_node_id, sort_order,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                    params![
                        new_id,
                        project_id,
                        arc_id,
                        title,
                        node_kind,
                        description,
                        chapter_id,
                        scene_id,
                        timeline_event_id,
                        outline_node_id,
                        sort_order,
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let owner: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM novel_character_arc_nodes WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(owner) = owner else {
                    return Err(AppError::NotFound("弧光节点不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("弧光节点不属于当前项目".into()));
                }
                let changed = conn.execute(
                    "UPDATE novel_character_arc_nodes
                     SET arc_id = ?2, title = ?3, node_kind = ?4, description = ?5,
                         chapter_id = ?6, scene_id = ?7, timeline_event_id = ?8,
                         outline_node_id = ?9, sort_order = ?10, updated_at = ?11
                     WHERE id = ?1 AND project_id = ?12",
                    params![
                        id,
                        arc_id,
                        title,
                        node_kind,
                        description,
                        chapter_id,
                        scene_id,
                        timeline_event_id,
                        outline_node_id,
                        sort_order,
                        now,
                        project_id
                    ],
                )?;
                if changed == 0 {
                    return Err(AppError::NotFound("弧光节点不存在或已被删除".into()));
                }
                Ok::<String, AppError>(id)
            }
        }
    }?;
    let saved = read_arc_node(conn, project_id, &saved_id)?;
    bump_arc_version(
        conn,
        "novel.character_arc_node",
        &saved.id,
        before.as_ref().map_or("", |row| row.updated_at.as_str()),
        &saved.updated_at,
        expected_revision,
        actor,
    )?;
    if let Some(old) = &before {
        if old.arc_id != arc_id {
            touch_arc_parent(conn, project_id, &old.arc_id, actor)?;
        }
    }
    touch_arc_parent(conn, project_id, arc_id, actor)?;
    read_arc_node(conn, project_id, &saved_id)
}

pub fn character_arc_node_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    character_arc_node_delete_checked_impl(db, project_id, id, None)
}
pub fn character_arc_node_delete_checked_impl(
    db: &Db,
    project_id: &str,
    id: &str,
    expected_revision: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        character_arc_node_delete_in_conn(conn, project_id, id, expected_revision, &ui_arc_actor())
    })
}
pub fn character_arc_node_delete_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project_id, true)?;
    let before = read_arc_node(conn, project_id, id)?;
    check_arc_expected(Some(before.revision), expected_revision)?;
    conn.execute(
        "DELETE FROM novel_character_arc_nodes WHERE id=?1 AND project_id=?2",
        params![id, project_id],
    )?;
    bump_arc_version(
        conn,
        "novel.character_arc_node",
        id,
        &before.updated_at,
        "",
        expected_revision,
        actor,
    )?;
    touch_arc_parent(conn, project_id, &before.arc_id, actor)?;
    Ok(())
}
