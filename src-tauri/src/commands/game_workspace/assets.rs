//! 游戏资源的登记与读取。

use super::*;

// ── 游戏资源 ───────────────────────────────────────────────────────────

/// 外部入口只登记相对引用；验证完全词法化，不检查文件、链接或目录是否存在。
pub(crate) fn validate_game_asset_relative_path(raw: &str) -> AppResult<String> {
    let value = raw.replace('\\', "/");
    if raw.trim() != raw
        || value.is_empty()
        || value.chars().count() > MAX_PATH_CHARS
        || value.starts_with('/')
        || value
            .chars()
            .any(|c| c.is_control() || ":<>\"|?*".contains(c))
    {
        return Err(AppError::Validation(
            "资源引用必须是项目内安全相对路径".into(),
        ));
    }
    for component in value.split('/') {
        let base = component
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end_matches(' ')
            .to_ascii_uppercase();
        let device = matches!(
            base.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || ["COM", "LPT"].iter().any(|&prefix| {
            base.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        });
        if component.is_empty()
            || matches!(component, "." | "..")
            || component.ends_with('.')
            || component.ends_with(' ')
            || device
        {
            return Err(AppError::Validation(
                "资源引用必须是项目内安全相对路径".into(),
            ));
        }
    }
    Ok(value)
}

pub(crate) enum GameAssetPathPolicy {
    LocalFile,
    PreserveExistingReference,
    ProjectRelativeReference,
}

pub(crate) fn row_to_asset_metadata(
    row: &rusqlite::Row<'_>,
    conn: &Connection,
) -> rusqlite::Result<GameAsset> {
    let item_id: Option<String> = row.get("item_id")?;
    let item_exists = weak_ref_exists(conn, "workspace_items", item_id.as_deref());
    Ok(GameAsset {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        kind: row.get("kind")?,
        name: row.get("name")?,
        path: row.get("path")?,
        relative_path: row.get("relative_path")?,
        location: row.get("location")?,
        size_bytes: row.get("size_bytes")?,
        modified_at: row.get("modified_at")?,
        item_id,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        path_exists: false,
        path_status: None,
        path_status_message: None,
        item_exists,
    })
}

/// Agent 分页只读登记元数据，不探测登记路径或访问项目外文件。
pub(crate) fn game_asset_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<GameAsset>, u32)> {
    ensure_game_project(conn, project_id, false)?;
    let total = conn.query_row(
        "SELECT COUNT(*) FROM game_assets WHERE project_id = ?1",
        [project_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, kind, name, path, relative_path, location, size_bytes,
                modified_at, item_id, note, created_at, updated_at
         FROM game_assets WHERE project_id = ?1 ORDER BY created_at, id LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt.query_map(params![project_id, limit, offset], |r| {
        row_to_asset_metadata(r, conn)
    })?;
    Ok((rows.collect::<Result<Vec<_>, _>>()?, total))
}

pub fn game_asset_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<GameAsset>> {
    let (root, assets) = db.with_read(|conn| {
        ensure_game_project(conn, project_id, false)?;
        let root = project_root(conn, project_id)?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, kind, name, path, relative_path, location, size_bytes,
                    modified_at, item_id, note, created_at, updated_at
             FROM game_assets
             WHERE project_id = ?1
             ORDER BY created_at, id
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![project_id, MAX_LIST_ROWS], |r| {
            row_to_asset_metadata(r, conn)
        })?;
        let assets = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((root, assets))
    })?;
    let canonical_root = asset_paths::canonical_project_root(root.as_deref());
    Ok(assets
        .into_iter()
        .map(|asset| resolve_asset_path(asset, root.as_deref(), canonical_root.as_deref()))
        .collect())
}

#[allow(clippy::too_many_arguments)]
pub fn game_asset_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    path: String,
    item_id: Option<String>,
    note: Option<String>,
) -> AppResult<GameAsset> {
    game_asset_save_with_token_impl(db, id, project_id, kind, name, Some(path), item_id, note, None)
}

/// Desktop edits pass the optimistic timestamp from the displayed asset.
#[allow(clippy::too_many_arguments)]
pub(super) fn game_asset_save_with_token_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    path: Option<String>,
    item_id: Option<String>,
    note: Option<String>,
    expected_updated_at: Option<String>,
) -> AppResult<GameAsset> {
    let (saved, root) = db.with_transaction(|conn| {
        let before = match id.as_deref().map(str::trim).filter(|id| !id.is_empty()) {
            Some(id) => game_asset_get_in_conn(conn, project_id.trim(), id)?,
            None => None,
        };
        if let Some(expected) = expected_updated_at.as_deref() {
            ensure_game_project(conn, project_id.trim(), true)?;
            let current = before.as_ref()
                .ok_or_else(|| AppError::NotFound("当前项目中不存在该资源".into()))?;
            if current.updated_at != expected {
                return Err(AppError::Conflict("资源已被修改，请刷新后重新编辑".into()));
            }
        }
        let (path, policy) = match path {
            Some(path) => (path, GameAssetPathPolicy::LocalFile),
            // The previously rendered absolute path may have been resolved against an older project root.
            None => (String::new(), GameAssetPathPolicy::PreserveExistingReference),
        };
        let saved = game_asset_save_in_conn(
            conn,
            id,
            project_id.clone(),
            kind,
            name,
            path,
            item_id,
            note,
            policy,
        )?;
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "game.asset",
            &saved.id,
            before.as_ref().map_or("", |row| row.updated_at.as_str()),
            &saved.updated_at,
        )?;
        let root = project_root(conn, &saved.project_id)?;
        Ok((saved, root))
    })?;
    let canonical_root = asset_paths::canonical_project_root(root.as_deref());
    Ok(resolve_asset_path(
        saved,
        root.as_deref(),
        canonical_root.as_deref(),
    ))
}

/// 共用业务校验与 SQL；外部模式无任何文件系统访问，事务由入口持有。
#[allow(clippy::too_many_arguments)]
pub(crate) fn game_asset_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    path: String,
    item_id: Option<String>,
    note: Option<String>,
    path_policy: GameAssetPathPolicy,
) -> AppResult<GameAsset> {
    let project_id = project_id.trim().to_string();
    let kind = validate_enum(&kind, "资源类型", ASSET_KINDS)?;
    let name = validate_text(&name, "资源名称", MAX_NAME_CHARS, false)?;
    let item_id = normalize_optional_id(item_id, "关联事项")?;
    let note = validate_text(&note.unwrap_or_default(), "备注", MAX_NOTE_CHARS, true)?;

    let saved_id = {
        ensure_game_project(conn, &project_id, true)?;
        ensure_item_belongs(conn, &project_id, item_id.as_deref())?;
        let (path, relative_path, location, size_bytes, modified_at) = match path_policy {
            GameAssetPathPolicy::LocalFile => {
                let path = validate_optional_path(Some(path), "资源路径")?;
                if path.is_empty() {
                    return Err(AppError::Validation("资源路径不能为空".into()));
                }
                let root = project_root(conn, &project_id)?;
                let abs = normalize_lexical(Path::new(&path));
                let existing = id
                    .as_deref()
                    .map(str::trim)
                    .map(|id| game_asset_get_in_conn(conn, &project_id, id))
                    .transpose()?
                    .flatten();
                let retained_reference = existing.as_ref().and_then(|row| {
                    let reference = validate_game_asset_relative_path(&row.path).ok()?;
                    let candidate = normalize_lexical(&root.as_ref()?.join(&reference));
                    (candidate == abs).then_some(reference)
                });
                if let Some(reference) = retained_reference {
                    // UI 只改名称/类型/关联时保留相对登记，Agent 后续仍可更新。
                    (
                        reference.clone(),
                        reference,
                        "inside".into(),
                        0,
                        String::new(),
                    )
                } else {
                    let (relative_path, location) = rel_and_location(root.as_deref(), &abs);
                    let (size_bytes, modified_at) = metadata_of(&abs);
                    (
                        abs.to_string_lossy().into_owned(),
                        relative_path,
                        location,
                        size_bytes,
                        modified_at,
                    )
                }
            }
            GameAssetPathPolicy::PreserveExistingReference => {
                let asset_id = id.as_deref().map(str::trim).filter(|id| !id.is_empty())
                    .ok_or_else(|| AppError::Validation("新建资源必须提供资源路径".into()))?;
                let row = game_asset_get_in_conn(conn, &project_id, asset_id)?
                    .ok_or_else(|| AppError::NotFound("当前项目中不存在该资源".into()))?;
                (row.path, row.relative_path, row.location, row.size_bytes, row.modified_at)
            }
            GameAssetPathPolicy::ProjectRelativeReference => {
                let reference = validate_game_asset_relative_path(&path)?;
                if let Some(id) = id.as_deref() {
                    let existing = game_asset_get_in_conn(conn, &project_id, id.trim())?
                        .ok_or_else(|| AppError::NotFound("资源不存在".into()))?;
                    // 旧绝对路径和无法验证的历史链接只允许桌面 UI 管理。
                    validate_game_asset_relative_path(&existing.path)?;
                }
                (
                    reference.clone(),
                    reference,
                    "inside".into(),
                    0,
                    String::new(),
                )
            }
        };
        let now = now_iso();

        let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        match id {
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO game_assets
                     (id, project_id, kind, name, path, relative_path, location, size_bytes,
                      modified_at, item_id, note, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                    params![
                        id,
                        project_id,
                        kind,
                        name,
                        path,
                        relative_path,
                        location,
                        size_bytes,
                        modified_at,
                        item_id,
                        note,
                        now
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<(String, String)> = conn
                    .query_row(
                        "SELECT project_id, updated_at FROM game_assets WHERE id = ?1",
                        params![id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((existing_project, previous_updated_at)) = existing else {
                    return Err(AppError::NotFound(format!("资源不存在: {id}")));
                };
                if existing_project != project_id {
                    return Err(AppError::Validation("资源所属项目不可变更".into()));
                }
                let updated_at = asset_paths::next_asset_update_token(&previous_updated_at)?;
                conn.execute(
                    "UPDATE game_assets
                     SET kind = ?1, name = ?2, path = ?3, relative_path = ?4, location = ?5,
                         size_bytes = ?6, modified_at = ?7, item_id = ?8, note = ?9,
                         updated_at = ?10
                     WHERE id = ?11",
                    params![
                        kind,
                        name,
                        path,
                        relative_path,
                        location,
                        size_bytes,
                        modified_at,
                        item_id,
                        note,
                        updated_at,
                        id
                    ],
                )?;
                Ok(id)
            }
        }
    }?;

    game_asset_get_in_conn(conn, &project_id, &saved_id)?
        .ok_or_else(|| AppError::NotFound(format!("资源不存在: {saved_id}")))
}

pub(crate) fn game_asset_get_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<GameAsset>> {
    conn.query_row(
        "SELECT id, project_id, kind, name, path, relative_path, location, size_bytes,
                    modified_at, item_id, note, created_at, updated_at
             FROM game_assets WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
        |r| row_to_asset_metadata(r, conn),
    )
    .optional()
    .map_err(AppError::from)
}

pub(crate) fn game_asset_updated_at_in_conn(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT updated_at FROM game_assets WHERE id = ?1",
        [id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("资源不存在".into()))
}

pub fn game_asset_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let project_id: Option<String> = conn
            .query_row(
                "SELECT project_id FROM game_assets WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(project_id) = project_id else {
            return Err(AppError::NotFound(format!("资源不存在: {id}")));
        };
        ensure_game_project(conn, &project_id, true)?;
        // 只删除登记关联，绝不删除/移动/重命名外部原文件。
        conn.execute("DELETE FROM game_assets WHERE id = ?1", params![id])?;
        Ok(())
    })
}
