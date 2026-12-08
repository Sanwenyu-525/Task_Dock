//! 人物关系的连接内查询与保存，UI/CLI 共用事务核心。
use super::*;
use crate::agent_access::domains::revision::note_ui_write;
use crate::agent_access::store::effective_revision;

const KIND: &str = "novel.character_relation";
const SELECT_RELATIONS: &str = "SELECT r.id, r.project_id, r.from_character_id, r.to_character_id,
    r.relation_type, r.description, r.created_at, r.updated_at,
    COALESCE(f.name, '') AS from_name, COALESCE(t.name, '') AS to_name,
    COALESCE(v.revision, 0) AS revision_counter, COALESCE(v.updated_at, '') AS revision_at
    FROM novel_character_relations r
    LEFT JOIN novel_characters f ON f.id=r.from_character_id AND f.project_id=r.project_id
    LEFT JOIN novel_characters t ON t.id=r.to_character_id AND t.project_id=r.project_id
    LEFT JOIN agent_resource_revisions v ON v.resource_kind='novel.character_relation' AND v.resource_id=r.id";

fn row_to_relation(row: &rusqlite::Row) -> AppResult<NovelCharacterRelation> {
    let at: String = row.get("updated_at")?;
    Ok(NovelCharacterRelation {
        revision: effective_revision(
            row.get("revision_counter")?,
            &row.get::<_, String>("revision_at")?,
            &at,
        ),
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        from_character_id: row.get("from_character_id")?,
        to_character_id: row.get("to_character_id")?,
        from_name: row.get("from_name")?,
        to_name: row.get("to_name")?,
        relation_type: row.get("relation_type")?,
        description: row.get("description")?,
        created_at: row.get("created_at")?,
        updated_at: at,
    })
}

pub fn read_relation_in_project(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<NovelCharacterRelation> {
    let mut stmt = conn.prepare(&format!(
        "{SELECT_RELATIONS} WHERE r.id=?1 AND r.project_id=?2"
    ))?;
    let mut rows = stmt.query(params![id, project])?;
    match rows.next()? {
        Some(row) => row_to_relation(row),
        None => Err(AppError::NotFound("关系不存在或已被删除".into())),
    }
}

fn query_relations(
    conn: &Connection,
    project: &str,
    character: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<NovelCharacterRelation>> {
    ensure_novel_project(conn, project, false)?;
    let mut stmt = conn.prepare(&format!(
        "{SELECT_RELATIONS}
        WHERE r.project_id=?1 AND (?2 IS NULL OR r.from_character_id=?2 OR r.to_character_id=?2)
        ORDER BY r.created_at,r.id LIMIT ?3 OFFSET ?4"
    ))?;
    let mut rows = stmt.query(params![project, character, limit, offset])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(row_to_relation(row)?);
    }
    Ok(out)
}

pub fn novel_character_relation_list_impl(
    db: &Db,
    project: &str,
    character: Option<&str>,
) -> AppResult<Vec<NovelCharacterRelation>> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let rows = query_relations(&tx, project, character, -1, 0)?;
        tx.commit()?;
        Ok(rows)
    })
}

pub fn novel_character_relation_list_response(
    db: &Db,
    project: &str,
    character: Option<&str>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<NovelRelationsList> {
    if limit.is_none() && offset.is_none() {
        return Ok(NovelRelationsList {
            relations: novel_character_relation_list_impl(db, project, character)?,
            page: None,
        });
    }
    let (limit, offset) = normalize_list_window(limit, offset);
    db.with_read(|conn| {
        // Count and page use the same database snapshot, even when a concurrent writer commits.
        let tx = conn.unchecked_transaction()?;
        let (relations, total) = relation_list_page_in_conn(&tx, project, character, limit, offset)?;
        tx.commit()?;
        let has_more = limit != 0 && u64::from(offset) + (relations.len() as u64) < u64::from(total);
        Ok(NovelRelationsList {
            relations,
            page: Some(NovelRelationPage {
                limit,
                offset,
                total,
                has_more,
            }),
        })
    })
}

pub fn relation_list_page_in_conn(
    conn: &Connection,
    project: &str,
    character: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<NovelCharacterRelation>, u32)> {
    let rows = query_relations(conn, project, character, limit.into(), offset.into())?;
    let count = conn.query_row(
        "SELECT COUNT(*) FROM novel_character_relations WHERE project_id=?1
        AND (?2 IS NULL OR from_character_id=?2 OR to_character_id=?2)",
        params![project, character],
        |r| r.get(0),
    )?;
    Ok((rows, count))
}

pub fn novel_character_relation_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    from_character_id: String,
    to_character_id: String,
    relation_type: String,
    description: String,
) -> AppResult<NovelCharacterRelation> {
    novel_character_relation_save_checked_impl(
        db,
        id,
        project_id,
        from_character_id,
        to_character_id,
        relation_type,
        description,
        None,
    )
}

pub fn novel_character_relation_save_checked_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    from_character_id: String,
    to_character_id: String,
    relation_type: String,
    description: String,
    expected_revision: Option<i64>,
) -> AppResult<NovelCharacterRelation> {
    let project = project_id.trim().to_string();
    let id = id
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty());
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project, true)?;
        let before = id
            .as_deref()
            .map(|id| read_relation_in_project(conn, &project, id))
            .transpose()?;
        if let Some(expected) = expected_revision {
            let before = before
                .as_ref()
                .ok_or_else(|| AppError::Validation("创建关系不接受 expectedRevision".into()))?;
            if expected != before.revision {
                return Err(AppError::Conflict("关系已被修改，请重新读取后提交".into()));
            }
        }
        let saved = novel_character_relation_save_in_conn(
            conn,
            id,
            project.clone(),
            from_character_id,
            to_character_id,
            relation_type,
            description,
        )?;
        note_ui_write(
            conn,
            KIND,
            &saved.id,
            before.as_ref().map_or("", |r| r.updated_at.as_str()),
            &saved.updated_at,
        )?;
        read_relation_in_project(conn, &project, &saved.id)
    })
}

pub fn novel_character_relation_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    novel_character_relation_delete_checked_impl(db, id, None)
}

pub fn novel_character_relation_delete_checked_impl(
    db: &Db,
    id: &str,
    expected_revision: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_character_relations WHERE id=?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let project = project.ok_or_else(|| AppError::NotFound("关系不存在或已被删除".into()))?;
        ensure_novel_project(conn, &project, true)?;
        let before = read_relation_in_project(conn, &project, id)?;
        if expected_revision.is_some_and(|expected| expected != before.revision) {
            return Err(AppError::Conflict("关系已被修改，请重新读取后解除".into()));
        }
        note_ui_write(conn, KIND, id, &before.updated_at, "")?;
        delete_relation_in_project(conn, &project, id)
    })
}

/// 删除关系及其级联阶段，不删除任意人物；调用方持有事务和版本守卫。
pub fn delete_relation_in_project(conn: &Connection, project: &str, id: &str) -> AppResult<()> {
    ensure_novel_project(conn, project, true)?;
    read_relation_in_project(conn, project, id)?;
    conn.execute(
        "DELETE FROM novel_character_relations WHERE id=?1 AND project_id=?2",
        params![id, project],
    )?;
    Ok(())
}
pub fn novel_character_relation_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    from_character_id: String,
    to_character_id: String,
    relation_type: String,
    description: String,
) -> AppResult<NovelCharacterRelation> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let from_character_id = from_character_id.trim().to_string();
    let to_character_id = to_character_id.trim().to_string();
    if from_character_id.is_empty() || to_character_id.is_empty() {
        return Err(AppError::Validation("关系两端人物不能为空".into()));
    }
    if from_character_id == to_character_id {
        return Err(AppError::Validation("人物不能与自己建立关系".into()));
    }
    let relation_type = validate_enum(&relation_type, "关系类型", RELATION_TYPES)?;
    let description = validate_text(&description, "关系描述", MAX_RELATION_DESC_CHARS, true)?;
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    ensure_novel_project(conn, &project_id, true)?;
    let from_owner = owner_of_character(conn, &from_character_id)?;
    let to_owner = owner_of_character(conn, &to_character_id)?;
    if from_owner != project_id || to_owner != project_id {
        return Err(AppError::Validation("关系人物不属于当前项目".into()));
    }
    let now = now_iso();
    let saved_id = match id {
        None => {
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM novel_character_relations
                     WHERE project_id = ?1 AND from_character_id = ?2
                       AND to_character_id = ?3 AND relation_type = ?4",
                    params![
                        project_id,
                        from_character_id,
                        to_character_id,
                        relation_type
                    ],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_some() {
                return Err(AppError::Conflict("该人物关系已存在".into()));
            }
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO novel_character_relations
                 (id, project_id, from_character_id, to_character_id, relation_type,
                  description, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![
                    id,
                    project_id,
                    from_character_id,
                    to_character_id,
                    relation_type,
                    description,
                    now
                ],
            )?;
            Ok::<String, AppError>(id)
        }
        Some(id) => {
            let existing: Option<(String, String, String)> = conn
                .query_row(
                    "SELECT project_id, from_character_id, to_character_id
                     FROM novel_character_relations WHERE id = ?1",
                    params![id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?;
            let Some((owner, existing_from, existing_to)) = existing else {
                return Err(AppError::NotFound("关系不存在或已被删除".into()));
            };
            if owner != project_id {
                return Err(AppError::Validation("关系不属于当前项目".into()));
            }
            // 改挂人物时复核两端归属。
            let from_owner = owner_of_character(conn, &from_character_id)?;
            let to_owner = owner_of_character(conn, &to_character_id)?;
            if from_owner != project_id || to_owner != project_id {
                return Err(AppError::Validation("关系人物不属于当前项目".into()));
            }
            let (stages, current_type): (i64, Option<String>) = conn.query_row(
                "SELECT COUNT(*), MAX(CASE WHEN is_current=1 THEN relation_type END)
                 FROM novel_relation_stages WHERE project_id=?1 AND relation_id=?2",
                params![project_id, id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            if stages > 0 && (existing_from != from_character_id || existing_to != to_character_id)
            {
                return Err(AppError::Conflict(
                    "关系已有历史阶段，不能更换关系人物或方向；请新建人物关系".into(),
                ));
            }
            if current_type.is_some_and(|current| current != relation_type) {
                return Err(AppError::Conflict(
                    "关系类型由当前阶段确定，请到人物弧光修改当前阶段，或先取消当前阶段".into(),
                ));
            }
            conn.execute(
                "UPDATE novel_character_relations
                 SET from_character_id = ?2, to_character_id = ?3, relation_type = ?4,
                     description = ?5, updated_at = ?6
                 WHERE id = ?1 AND project_id = ?7",
                params![
                    id,
                    from_character_id,
                    to_character_id,
                    relation_type,
                    description,
                    now,
                    project_id
                ],
            )?;
            Ok::<String, AppError>(id)
        }
    }?;
    read_relation_in_project(conn, &project_id, &saved_id)
}
