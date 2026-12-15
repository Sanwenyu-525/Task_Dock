//! 人物写入核心与兼容入口；调用方在事务中保存稳定势力归属。
use super::*;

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
    novel_character_save_with_faction_checked_impl(
        db,
        id,
        project_id,
        name,
        aliases,
        intro,
        appearance,
        background,
        motivation,
        faction,
        status,
        notes,
        tags,
        sort_order,
        expected_revision,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn novel_character_save_with_faction_checked_impl(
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
    faction_binding: Option<FactionBinding>,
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
        let mut saved = novel_character_save_with_faction_in_conn(
            conn,
            id,
            project_id,
            name,
            aliases,
            intro,
            appearance,
            background,
            motivation,
            faction,
            status,
            notes,
            tags,
            sort_order,
            faction_binding,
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
    novel_character_save_with_faction_in_conn(
        conn, id, project_id, name, aliases, intro, appearance, background, motivation, faction,
        status, notes, tags, sort_order, None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn novel_character_save_with_faction_in_conn(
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
    faction_binding: Option<FactionBinding>,
) -> AppResult<NovelCharacter> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let name = validate_text(&name, "人物姓名", MAX_NAME_CHARS, false)?;
    let aliases = validate_text(&aliases, "别名", MAX_ALIASES_CHARS, true)?;
    let intro = character_text::validate_character_text(&intro, "简介")?;
    let appearance = character_text::validate_character_text(&appearance, "外貌与性格")?;
    let background = character_text::validate_character_text(&background, "背景经历")?;
    let motivation = character_text::validate_character_text(&motivation, "目标与动机")?;
    let faction = character_text::validate_character_text(&faction, "阵营/身份/组织")?;
    let notes = character_text::validate_character_text(&notes, "备注")?;
    let status = validate_enum(&status, "人物状态", CHARACTER_STATUSES)?;
    let tags_json = normalize_tags(tags)?;
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let saved_id = (|| {
        ensure_novel_project(conn, &project_id, true)?;
        let previous = id
            .as_deref()
            .map(|id| novel_character_get_in_project(conn, &project_id, id))
            .transpose()?;
        let faction_entry_id = faction_membership::resolve_faction_membership(
            conn,
            &project_id,
            previous.as_ref(),
            &faction,
            faction_binding,
        )?;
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
                      faction, status, notes, tags, sort_order, created_at, updated_at, faction_entry_id)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?15)",
                    params![
                        id, project_id, name, aliases, intro, appearance, background, motivation,
                        faction, status, notes, tags_json, order, now, faction_entry_id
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
                         sort_order = ?12, updated_at = ?13, faction_entry_id = ?15
                     WHERE id = ?1 AND project_id = ?14",
                    params![
                        id,
                        name,
                        aliases,
                        intro,
                        appearance,
                        background,
                        motivation,
                        faction,
                        status,
                        notes,
                        tags_json,
                        order,
                        now,
                        project_id,
                        faction_entry_id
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
