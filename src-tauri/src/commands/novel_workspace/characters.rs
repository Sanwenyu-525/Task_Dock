//! 人物档案 CRUD 与列表搜索。

use super::*;

// ── 人物档案 ─────────────────────────────────────────────────────────

pub fn row_to_character(row: &rusqlite::Row) -> rusqlite::Result<NovelCharacter> {
    let tags: String = row.get("tags")?;
    Ok(NovelCharacter {
        revision: crate::agent_access::store::effective_revision(
            row.get("revision_counter")?,
            &row.get::<_, String>("revision_at")?,
            &row.get::<_, String>("updated_at")?,
        ),
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        name: row.get("name")?,
        aliases: row.get("aliases")?,
        intro: row.get("intro")?,
        appearance: row.get("appearance")?,
        background: row.get("background")?,
        motivation: row.get("motivation")?,
        faction: row.get("faction")?,
        status: row.get("status")?,
        notes: row.get("notes")?,
        tags: parse_tags(&tags),
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub const CHARACTER_SELECT: &str = "
    SELECT id, project_id, name, aliases, intro, appearance, background, motivation,
           faction, status, notes, tags, sort_order, created_at, updated_at
    , COALESCE((SELECT revision FROM agent_resource_revisions WHERE resource_kind='novel.character' AND resource_id=novel_characters.id),0) AS revision_counter
    , COALESCE((SELECT updated_at FROM agent_resource_revisions WHERE resource_kind='novel.character' AND resource_id=novel_characters.id),'') AS revision_at
    FROM novel_characters";

pub fn like_pattern(raw: &str) -> String {
    let escaped = raw
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

/// 人物列表「最近编辑」排序：`updated_at` 倒序；缺更新时间时由 `created_at DESC, id` 兜底稳定排序。
pub const CHARACTER_UPDATED_ORDER: &str = "ORDER BY updated_at DESC, created_at DESC, id";

/// 解析列表排序口径：`"updated"` 走最近编辑倒序，其余（含空串/未知值）回退手工顺序。
pub fn resolve_list_order(
    order: Option<&str>,
    manual: &'static str,
    updated: &'static str,
) -> &'static str {
    match order.map(str::trim).filter(|value| !value.is_empty()) {
        Some("updated") => updated,
        _ => manual,
    }
}

pub fn novel_character_list_impl(
    db: &Db,
    project_id: &str,
    query: Option<&str>,
    faction: Option<&str>,
    order: Option<&str>,
    window: (u32, u32),
) -> AppResult<NovelCharactersList> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let (limit, offset) = normalize_list_window(Some(window.0), Some(window.1));
        let window = (limit, offset);
        let (sql, values) = novel_character_query(project_id, query, faction);
        let order_sql = resolve_list_order(order, NOVEL_MASTER_LIST_ORDER, CHARACTER_UPDATED_ORDER);
        let (characters, total) =
            novel_list_page(conn, &sql, order_sql, &values, window, row_to_character)?;
        let truncated = (offset + characters.len() as u32) < total;
        Ok(NovelCharactersList {
            characters,
            total,
            limit,
            offset,
            truncated,
        })
    })
}

/// 旧签名兼容入口：默认窗口、不过滤 faction、manual 排序，仅返回条目向量。
/// 新代码请走 [`novel_character_list_impl`] 的分页口径。
pub fn novel_character_list_vec_impl(
    db: &Db,
    project_id: &str,
    query: Option<&str>,
) -> AppResult<Vec<NovelCharacter>> {
    Ok(
        novel_character_list_impl(db, project_id, query, None, None, (DEFAULT_LIST_LIMIT, 0))?
            .characters,
    )
}

pub const NOVEL_MASTER_LIST_ORDER: &str = "ORDER BY sort_order, created_at, id";

pub fn novel_list_rows<T>(
    conn: &Connection,
    sql: &str,
    values: &[String],
    map_row: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> AppResult<Vec<T>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params_from_iter(values), map_row)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn novel_list_page<T>(
    conn: &Connection,
    sql: &str,
    order: &str,
    values: &[String],
    window: (u32, u32),
    map_row: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> AppResult<(Vec<T>, u32)> {
    let (limit, offset) = window;
    let total = conn.query_row(
        &format!("SELECT COUNT(*) FROM ({sql})"),
        params_from_iter(values),
        |row| row.get(0),
    )?;
    let rows = novel_list_rows(
        conn,
        &format!("{sql} {order} LIMIT {limit} OFFSET {offset}"),
        values,
        map_row,
    )?;
    Ok((rows, total))
}

pub fn novel_character_query(
    project_id: &str,
    query: Option<&str>,
    faction: Option<&str>,
) -> (String, Vec<String>) {
    let mut sql = format!("{CHARACTER_SELECT} WHERE project_id = ?1");
    let mut values = vec![project_id.to_string()];
    // 阵营/组织精确相等匹配（`=`，非 LIKE）；trim 后为空串视为不过滤。
    if let Some(faction) = faction.map(str::trim).filter(|value| !value.is_empty()) {
        values.push(faction.to_string());
        let idx = values.len();
        sql.push_str(&format!(" AND faction = ?{idx}"));
    }
    if let Some(keyword) = query.map(str::trim).filter(|value| !value.is_empty()) {
        values.push(like_pattern(keyword));
        let idx = values.len();
        sql.push_str(&format!(
            " AND (name LIKE ?{idx} ESCAPE '\\' OR aliases LIKE ?{idx} ESCAPE '\\' OR tags LIKE ?{idx} ESCAPE '\\')"
        ));
    }
    (sql, values)
}

pub fn novel_character_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    query: Option<&str>,
    window: (u32, u32),
) -> AppResult<(Vec<NovelCharacter>, u32)> {
    let (sql, values) = novel_character_query(project_id, query, None);
    novel_list_page(
        conn,
        &sql,
        NOVEL_MASTER_LIST_ORDER,
        &values,
        window,
        row_to_character,
    )
}

pub fn novel_character_get_impl(db: &Db, id: &str) -> AppResult<NovelCharacter> {
    db.with_read(|conn| {
        let project_id = owner_of_character(conn, id)?;
        ensure_novel_project(conn, &project_id, false)?;
        conn.query_row(
            &format!("{CHARACTER_SELECT} WHERE id = ?1"),
            params![id],
            row_to_character,
        )
        .map_err(AppError::from)
    })
}

/// Agent 读取限定项目，跨项目 ID 与不存在的 ID 使用相同查询结果。
pub fn novel_character_get_in_project(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelCharacter> {
    conn.query_row(
        &format!("{CHARACTER_SELECT} WHERE project_id = ?1 AND id = ?2"),
        params![project_id, id],
        row_to_character,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("资源不存在".into()))
}

#[allow(clippy::too_many_arguments)]
pub fn novel_character_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    name: String,
    aliases: String,
    intro: String,
    appearance: String,
    background: String,
    motivation: String,
    faction: String,
    status: String,
    notes: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelCharacter> {
    novel_character_save_checked_impl(
        db, id, project_id, name, aliases, intro, appearance, background, motivation, faction,
        status, notes, tags, sort_order, None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn novel_character_save_checked_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    name: String,
    aliases: String,
    intro: String,
    appearance: String,
    background: String,
    motivation: String,
    faction: String,
    status: String,
    notes: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
    expected_revision: Option<i64>,
) -> AppResult<NovelCharacter> {
    db.with_transaction(|conn| {
        let before = id
            .as_deref()
            .filter(|id| !id.trim().is_empty())
            .map(|id| {
                conn.query_row(
                    "SELECT updated_at FROM novel_characters WHERE id = ?1",
                    params![id.trim()],
                    |row| row.get::<_, String>(0),
                )
                .optional()
            })
            .transpose()?
            .flatten()
            .unwrap_or_default();
        check_entity_save_expected(
            conn,
            "novel.character",
            id.as_deref(),
            &before,
            expected_revision,
        )?;
        let mut saved = novel_character_save_in_conn(
            conn, id, project_id, name, aliases, intro, appearance, background, motivation,
            faction, status, notes, tags, sort_order,
        )?;
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "novel.character",
            &saved.id,
            &before,
            &saved.updated_at,
        )?;
        saved.revision = crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.character",
            &saved.id,
            &saved.updated_at,
        )?
        .revision;
        Ok(saved)
    })
}

#[allow(clippy::too_many_arguments)]
pub fn novel_character_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    name: String,
    aliases: String,
    intro: String,
    appearance: String,
    background: String,
    motivation: String,
    faction: String,
    status: String,
    notes: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelCharacter> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let name = validate_text(&name, "人物姓名", MAX_NAME_CHARS, false)?;
    let aliases = validate_text(&aliases, "别名", MAX_ALIASES_CHARS, true)?;
    let intro = validate_text(&intro, "简介", MAX_LONG_TEXT_CHARS, true)?;
    let appearance = validate_text(&appearance, "外貌与性格", MAX_LONG_TEXT_CHARS, true)?;
    let background = validate_text(&background, "背景经历", MAX_LONG_TEXT_CHARS, true)?;
    let motivation = validate_text(&motivation, "目标与动机", MAX_LONG_TEXT_CHARS, true)?;
    let faction = validate_text(&faction, "阵营/身份/组织", MAX_LONG_TEXT_CHARS, true)?;
    let notes = validate_text(&notes, "备注", MAX_LONG_TEXT_CHARS, true)?;
    let status = validate_enum(&status, "人物状态", CHARACTER_STATUSES)?;
    let tags_json = normalize_tags(tags)?;
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let saved_id = (|| {
        ensure_novel_project(conn, &project_id, true)?;
        let now = now_iso();
        match id {
            None => {
                let order = match sort_order {
                    Some(value) => value,
                    None => next_sort_order(conn, "novel_characters", &project_id)?,
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_characters
                     (id, project_id, name, aliases, intro, appearance, background, motivation,
                      faction, status, notes, tags, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
                    params![
                        id, project_id, name, aliases, intro, appearance, background, motivation,
                        faction, status, notes, tags_json, order, now
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM novel_characters WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(owner) = existing else {
                    return Err(AppError::NotFound("人物不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("人物不属于当前项目".into()));
                }
                let order = match sort_order {
                    Some(value) => value,
                    None => conn.query_row(
                        "SELECT sort_order FROM novel_characters WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )?,
                };
                conn.execute(
                    "UPDATE novel_characters
                     SET name = ?2, aliases = ?3, intro = ?4, appearance = ?5, background = ?6,
                         motivation = ?7, faction = ?8, status = ?9, notes = ?10, tags = ?11,
                         sort_order = ?12, updated_at = ?13
                     WHERE id = ?1 AND project_id = ?14",
                    params![
                        id, name, aliases, intro, appearance, background, motivation, faction,
                        status, notes, tags_json, order, now, project_id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })()?;

    conn.query_row(
        &format!("{CHARACTER_SELECT} WHERE id = ?1"),
        params![saved_id],
        row_to_character,
    )
    .map_err(AppError::from)
}
pub fn novel_character_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project = owner_of_character(conn, id)?;
        entity_delete_in_conn(
            conn,
            &project,
            NovelEntityKind::Character,
            id,
            None,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
        .map(|_| ())
    })
}
