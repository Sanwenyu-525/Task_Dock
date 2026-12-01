//! 人物弧光的连接内业务与 UI 兼容入口。
use super::*;
pub fn character_arc_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelCharacterArcDraft,
) -> AppResult<NovelCharacterArc> {
    character_arc_save_checked_impl(db, project_id, id, draft, None)
}
pub fn character_arc_save_checked_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelCharacterArcDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelCharacterArc> {
    db.with_transaction(|conn| {
        character_arc_save_in_conn(
            conn,
            project_id,
            id,
            draft,
            expected_revision,
            &ui_arc_actor(),
        )
    })
}
pub fn character_arc_save_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    draft: NovelCharacterArcDraft,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelCharacterArc> {
    let character_id = validate_text(&draft.character_id, "人物", MAX_TITLE, false)?;
    let title = validate_text(&draft.title, "弧光名称", MAX_TITLE, false)?;
    let premise = validate_text(&draft.premise, "弧光概述", MAX_TEXT, true)?;
    let initial_belief = validate_text(&draft.initial_belief, "初始信念", MAX_SHORT, true)?;
    let initial_goal = validate_text(&draft.initial_goal, "初始目标", MAX_SHORT, true)?;
    let inner_flaw = validate_text(&draft.inner_flaw, "内在缺陷", MAX_SHORT, true)?;
    let key_challenge = validate_text(&draft.key_challenge, "关键挑战", MAX_SHORT, true)?;
    let final_state = validate_text(&draft.final_state, "终局状态", MAX_SHORT, true)?;
    let status = validate_enum(&draft.status, "弧光状态", ARC_STATUSES)?;
    let sort_order = validate_sort_order(draft.sort_order, "弧光顺序")?;
    let id = normalize_optional_id(id);
    ensure_novel_project(conn, project_id, true)?;
    let before = id
        .as_deref()
        .map(|id| read_arc(conn, project_id, id))
        .transpose()?;
    check_arc_expected(before.as_ref().map(|row| row.revision), expected_revision)?;
    if before
        .as_ref()
        .is_some_and(|row| row.character_id != character_id)
    {
        ensure_character(conn, project_id, &character_id)?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_character_arcs WHERE project_id=?1 AND character_id=?2",
            params![project_id, character_id],
            |r| r.get(0),
        )?;
        if count >= MAX_ARCS_PER_CHARACTER {
            return Err(AppError::Conflict("目标人物的弧光数量已达上限".into()));
        }
    }

    let saved_id = {
        ensure_novel_project(conn, project_id, true)?;
        ensure_character(conn, project_id, &character_id)?;
        let now = now_iso();
        match id {
            None => {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_character_arcs
                     WHERE project_id = ?1 AND character_id = ?2",
                    params![project_id, character_id],
                    |r| r.get(0),
                )?;
                if count >= MAX_ARCS_PER_CHARACTER {
                    return Err(AppError::Conflict(format!(
                        "每个人物最多登记 {MAX_ARCS_PER_CHARACTER} 条弧光"
                    )));
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_character_arcs
                     (id, project_id, character_id, title, premise, initial_belief,
                      initial_goal, inner_flaw, key_challenge, final_state, status,
                      sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
                    params![
                        new_id,
                        project_id,
                        character_id,
                        title,
                        premise,
                        initial_belief,
                        initial_goal,
                        inner_flaw,
                        key_challenge,
                        final_state,
                        status,
                        sort_order,
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let owner: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM novel_character_arcs WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(owner) = owner else {
                    return Err(AppError::NotFound("人物弧光不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("人物弧光不属于当前项目".into()));
                }
                let changed = conn.execute(
                    "UPDATE novel_character_arcs
                     SET character_id = ?2, title = ?3, premise = ?4, initial_belief = ?5,
                         initial_goal = ?6, inner_flaw = ?7, key_challenge = ?8,
                         final_state = ?9, status = ?10, sort_order = ?11, updated_at = ?12
                     WHERE id = ?1 AND project_id = ?13",
                    params![
                        id,
                        character_id,
                        title,
                        premise,
                        initial_belief,
                        initial_goal,
                        inner_flaw,
                        key_challenge,
                        final_state,
                        status,
                        sort_order,
                        now,
                        project_id
                    ],
                )?;
                if changed == 0 {
                    return Err(AppError::NotFound("人物弧光不存在或已被删除".into()));
                }
                Ok::<String, AppError>(id)
            }
        }
    }?;
    let saved = read_arc(conn, project_id, &saved_id)?;
    bump_arc_version(
        conn,
        "novel.character_arc",
        &saved.id,
        before.as_ref().map_or("", |row| row.updated_at.as_str()),
        &saved.updated_at,
        expected_revision,
        actor,
    )?;
    read_arc(conn, project_id, &saved_id)
}

pub fn character_arc_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    character_arc_delete_checked_impl(db, project_id, id, None)
}
pub fn character_arc_delete_checked_impl(
    db: &Db,
    project_id: &str,
    id: &str,
    expected_revision: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        character_arc_delete_in_conn(conn, project_id, id, expected_revision, &ui_arc_actor())
    })
}
pub fn character_arc_delete_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project_id, true)?;
    let before = read_arc(conn, project_id, id)?;
    check_arc_expected(Some(before.revision), expected_revision)?;
    let children = read_arc_nodes(conn, project_id)?
        .into_iter()
        .filter(|row| row.arc_id == id)
        .collect::<Vec<_>>();
    conn.execute(
        "DELETE FROM novel_character_arcs WHERE id=?1 AND project_id=?2",
        params![id, project_id],
    )?;
    bump_arc_version(
        conn,
        "novel.character_arc",
        id,
        &before.updated_at,
        "",
        expected_revision,
        actor,
    )?;
    for row in children {
        bump_arc_version(
            conn,
            "novel.character_arc_node",
            &row.id,
            &row.updated_at,
            "",
            None,
            actor,
        )?;
    }
    Ok(())
}
