//! 出场引用连接内核心；调用方统一持有事务和集合版本。
use super::*;

#[allow(clippy::too_many_arguments)]
pub fn entity_ref_add_data_in_conn(
    conn: &Connection,
    project_id: String,
    entity_type: String,
    entity_id: String,
    chapter_id: String,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelEntityRef> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let entity_type = validate_enum(&entity_type, "实体类型", ENTITY_TYPES)?;
    let entity_id = entity_id.trim().to_string();
    let chapter_id = chapter_id.trim().to_string();
    if entity_id.is_empty() {
        return Err(AppError::Validation("引用实体不能为空".into()));
    }
    if chapter_id.is_empty() {
        return Err(AppError::Validation("章节不能为空".into()));
    }
    let note = validate_text(
        note.as_deref().unwrap_or(""),
        "引用备注",
        MAX_REF_NOTE_CHARS,
        true,
    )?;
    let appearance_type = normalize_appearance_type(&entity_type, appearance_type.as_deref())?;
    let requested_order = sort_order.map(validate_ref_sort_order).transpose()?;

    let saved_id = (|| -> AppResult<String> {
        ensure_novel_project(conn, &project_id, true)?;
        let chapter_owner = owner_of_chapter(conn, &chapter_id)?;
        if chapter_owner != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        match entity_type.as_str() {
            "character" => {
                let owner = owner_of_character(conn, &entity_id)?;
                if owner != project_id {
                    return Err(AppError::Validation("人物不属于当前项目".into()));
                }
            }
            "worldview" => {
                let owner = owner_of_worldview(conn, &entity_id)?;
                if owner != project_id {
                    return Err(AppError::Validation("设定不属于当前项目".into()));
                }
            }
            _ => unreachable!("实体类型已由白名单校验"),
        }
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM novel_entity_refs
                 WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?3 AND chapter_id = ?4",
                params![project_id, entity_type, entity_id, chapter_id],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_some() {
            return Err(AppError::Conflict("该章节引用已存在".into()));
        }
        // 排序分组必须在写入时就确定：世界观条目按 kind 分组，人物按 entity_type 分组。
        let sort_kind = match entity_type.as_str() {
            "worldview" => Some(kind_of_worldview(conn, &entity_id)?),
            _ => None,
        };
        let order = match requested_order {
            Some(value) => value,
            None => {
                let next =
                    next_ref_sort_order(conn, &chapter_id, &entity_type, sort_kind.as_deref())?;
                if next <= MAX_REF_SORT_ORDER {
                    next
                } else {
                    // 显式最大序号之后仍应能追加；按原相对顺序压实本组，再追加新行。
                    let group = read_ref_group(
                        conn,
                        &project_id,
                        &chapter_id,
                        &entity_type,
                        sort_kind.as_deref(),
                    )?;
                    let order = validate_ref_sort_order(group.len() as i64)?;
                    for (index, row) in group.iter().enumerate() {
                        conn.execute("UPDATE novel_entity_refs SET sort_order=?1 WHERE project_id=?2 AND id=?3",params![index as i64,project_id,row.id])?;
                    }
                    order
                }
            }
        };
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO novel_entity_refs
             (id, project_id, entity_type, entity_id, chapter_id, note,
              appearance_type, sort_order, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                project_id,
                entity_type,
                entity_id,
                chapter_id,
                note,
                appearance_type,
                order,
                now
            ],
        )?;
        Ok::<String, AppError>(id)
    })();
    let saved_id = saved_id?;

    conn.query_row(
        &format!("{REF_SELECT} WHERE r.id = ?1"),
        params![saved_id],
        row_to_ref,
    )
    .map_err(AppError::from)
}

#[allow(clippy::too_many_arguments)]
pub fn entity_ref_update_data_in_conn(
    conn: &Connection,
    id: &str,
    project_id: &str,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelEntityRef> {
    let id = id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("引用 ID 不能为空".into()));
    }
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    if note.is_none() && appearance_type.is_none() && sort_order.is_none() {
        return Err(AppError::Validation("没有需要更新的字段".into()));
    }

    (|| -> AppResult<()> {
        let (owner, entity_type, entity_id, chapter_id) = ref_scope(conn, id)?;
        if owner != project_id {
            return Err(AppError::Validation("引用不属于当前项目".into()));
        }
        ensure_novel_project(conn, &project_id, true)?;
        // 归属复检：章节/实体被移动到别的项目（理论不可达）时不允许继续写入。
        if owner_of_chapter(conn, &chapter_id)? != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        match entity_type.as_str() {
            "character" => {
                if owner_of_character(conn, &entity_id)? != project_id {
                    return Err(AppError::Validation("人物不属于当前项目".into()));
                }
            }
            "worldview" => {
                if owner_of_worldview(conn, &entity_id)? != project_id {
                    return Err(AppError::Validation("设定不属于当前项目".into()));
                }
            }
            _ => {
                return Err(AppError::Validation("引用实体类型非法".into()));
            }
        }

        let current: (String, String, i64) = conn.query_row(
            "SELECT note, appearance_type, sort_order FROM novel_entity_refs WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let (current_note, current_appearance, current_order) = current;
        let next_note = match note {
            Some(value) => validate_text(&value, "引用备注", MAX_REF_NOTE_CHARS, true)?,
            None => current_note,
        };
        let next_appearance = match appearance_type {
            Some(value) => normalize_appearance_type(&entity_type, Some(&value))?,
            None => current_appearance,
        };
        let next_order = match sort_order {
            Some(value) => validate_ref_sort_order(value)?,
            None => current_order,
        };
        conn.execute(
            "UPDATE novel_entity_refs
             SET note = ?2, appearance_type = ?3, sort_order = ?4
             WHERE id = ?1 AND project_id = ?5",
            params![id, next_note, next_appearance, next_order, project_id],
        )?;
        Ok::<(), AppError>(())
    })()?;

    conn.query_row(
        &format!("{REF_SELECT} WHERE r.id = ?1"),
        params![id],
        row_to_ref,
    )
    .map_err(AppError::from)
}

#[allow(clippy::too_many_arguments)]
pub fn entity_ref_delete_data_in_conn(conn: &Connection, id: &str) -> AppResult<()> {
    let project_id: Option<String> = conn
        .query_row(
            "SELECT project_id FROM novel_entity_refs WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(project_id) = project_id else {
        return Err(AppError::NotFound("引用不存在或已被删除".into()));
    };
    ensure_novel_project(conn, &project_id, true)?;
    // 解绑：只删除引用行，人物/设定/章节全部保留。
    conn.execute("DELETE FROM novel_entity_refs WHERE id = ?1", params![id])?;
    Ok(())
}
