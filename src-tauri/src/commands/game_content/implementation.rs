//! 工程实现引用登记、解析与项目隔离。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};

use super::link_types::{
    GameContentImplementationInput, GameContentImplementationList, GameContentImplementationRef,
};
use super::links::{asset_path_status, ensure_link_target, ASSET_LINK_SELECT};
use super::object_queries::{ensure_object_exists, ensure_object_linkable};
use super::policy::{
    IMPLEMENTATION_KINDS, IMPLEMENTATION_ROLE_PREFIX, MAX_IMPLEMENTATION_LABEL_CHARS, MAX_LIST_ROWS,
};
use super::validation::{clean_enum, clean_text};

// ── W3：工程实现引用（I0/I1）────────────────────────────────────────────
//
// 复用 W1 的 `game_content_asset_links` 与 `game_assets` 作为唯一文件事实源；
// 不新建实现引用表，不把任意路径塞进对象边表。`impl:<kind>` 是保留的机器角色，
// 用户可读角色保存在同一行的 `note`。这样 I0/I1 可以先落地，后续若需要设计版本/
// 观察值/提交引用，再按独立 ADR 建专用表。

fn implementation_role(kind: &str) -> String {
    format!("{IMPLEMENTATION_ROLE_PREFIX}{kind}")
}

fn implementation_kind_from_role(role: &str) -> Option<&str> {
    let kind = role.strip_prefix(IMPLEMENTATION_ROLE_PREFIX)?;
    IMPLEMENTATION_KINDS.contains(&kind).then_some(kind)
}

pub(super) fn map_implementation_row(
    row: &rusqlite::Row<'_>,
    observed_at: &str,
) -> rusqlite::Result<GameContentImplementationRef> {
    let stored_role: String = row.get(9)?;
    let kind = implementation_kind_from_role(&stored_role)
        .unwrap_or("asset")
        .to_string();
    let path: String = row.get(8)?;
    Ok(GameContentImplementationRef {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        kind,
        asset_id: row.get(4)?,
        target_title: row.get(5)?,
        asset_kind: row.get(6)?,
        target_status: asset_path_status(&path).to_string(),
        target_path: path,
        // `role` 列是机器前缀，用户可读角色在 `note`。
        role: row.get(10)?,
        provider: "game_asset".into(),
        source: "manual".into(),
        design_version_id: None,
        observed_at: observed_at.to_string(),
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

fn implementation_ref_by_id(
    conn: &Connection,
    id: &str,
) -> AppResult<Option<GameContentImplementationRef>> {
    let observed_at = now_iso();
    conn.query_row(
        &format!(
            "{ASSET_LINK_SELECT}
             WHERE l.id = ?1 AND l.role LIKE '{IMPLEMENTATION_ROLE_PREFIX}%'
             LIMIT 1"
        ),
        params![id],
        |row| map_implementation_row(row, &observed_at),
    )
    .optional()
    .map_err(AppError::from)
}

fn implementation_ref_by_target(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    asset_id: &str,
    role: &str,
) -> AppResult<Option<GameContentImplementationRef>> {
    let observed_at = now_iso();
    conn.query_row(
        &format!(
            "{ASSET_LINK_SELECT}
             WHERE l.project_id = ?1 AND l.object_id = ?2 AND l.asset_id = ?3
               AND l.role = ?4
             LIMIT 1"
        ),
        params![project_id, object_id, asset_id, role],
        |row| map_implementation_row(row, &observed_at),
    )
    .optional()
    .map_err(AppError::from)
}

pub fn game_content_implementation_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentImplementationList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(100).clamp(1, MAX_LIST_ROWS);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM game_content_asset_links
                 WHERE project_id = ?1 AND object_id = ?2
                   AND role LIKE '{IMPLEMENTATION_ROLE_PREFIX}%'"
            ),
            params![project_id, object_id],
            |r| r.get(0),
        )?;
        let observed_at = now_iso();
        let sql = format!(
            "{ASSET_LINK_SELECT}
             WHERE l.project_id = ?1 AND l.object_id = ?2
               AND l.role LIKE '{IMPLEMENTATION_ROLE_PREFIX}%'
             ORDER BY l.created_at DESC, l.id
             LIMIT ?3 OFFSET ?4"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![project_id, object_id, limit, offset], |row| {
            map_implementation_row(row, &observed_at)
        })?;
        let refs = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(GameContentImplementationList { refs, total })
    })
}

pub fn game_content_implementation_create_impl(
    db: &Db,
    input: GameContentImplementationInput,
) -> AppResult<GameContentImplementationRef> {
    db.with_transaction(|conn| {
        let project_id = input.project_id.trim().to_string();
        let object_id = input.object_id.trim().to_string();
        let asset_id = input.asset_id.trim().to_string();
        if project_id.is_empty() || object_id.is_empty() || asset_id.is_empty() {
            return Err(AppError::Validation("项目、对象与资源不能为空".into()));
        }
        let kind = clean_enum(&input.kind, "实现引用类型", IMPLEMENTATION_KINDS)?;
        let label = clean_text(
            input.role,
            "实现角色",
            MAX_IMPLEMENTATION_LABEL_CHARS,
            false,
        )?;
        let role = implementation_role(&kind);

        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        ensure_link_target(conn, &project_id, "asset", &asset_id)?;

        let existing: Option<(String, String)> = conn
            .query_row(
                "SELECT role, note FROM game_content_asset_links
                 WHERE project_id = ?1 AND object_id = ?2 AND asset_id = ?3",
                params![project_id, object_id, asset_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((existing_role, _)) = existing {
            if existing_role == role {
                // 同一对象、资源、类型重复提交：幂等返回已有引用，不覆盖用户角色。
                return implementation_ref_by_target(
                    conn,
                    &project_id,
                    &object_id,
                    &asset_id,
                    &role,
                )?
                .ok_or_else(|| AppError::NotFound("工程实现引用写入后读取失败".into()));
            }
            return Err(AppError::Validation(
                "该资源已被此对象的普通关联或其他实现类型占用，请先移除后重试".into(),
            ));
        }

        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_content_asset_links
             (id, project_id, object_id, asset_id, role, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![id, project_id, object_id, asset_id, role, label, now],
        )?;
        implementation_ref_by_target(conn, &project_id, &object_id, &asset_id, &role)?
            .ok_or_else(|| AppError::NotFound("工程实现引用写入后读取失败".into()))
    })
}

pub fn game_content_implementation_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("工程实现引用 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let reference = implementation_ref_by_id(conn, &id)?
            .ok_or_else(|| AppError::NotFound(format!("工程实现引用不存在: {id}")))?;
        ensure_game_project(conn, &reference.project_id, true)?;
        ensure_object_linkable(conn, &reference.project_id, &reference.object_id)?;
        let changed = conn.execute(
            "DELETE FROM game_content_asset_links
             WHERE id = ?1 AND role LIKE 'impl:%'",
            params![id],
        )?;
        if changed != 1 {
            return Err(AppError::NotFound(format!("工程实现引用不存在: {id}")));
        }
        Ok(())
    })
}

pub fn game_content_implementation_resolve_impl(
    db: &Db,
    id: &str,
) -> AppResult<GameContentImplementationRef> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("工程实现引用 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        let reference = implementation_ref_by_id(conn, &id)?
            .ok_or_else(|| AppError::NotFound(format!("工程实现引用不存在: {id}")))?;
        ensure_game_project(conn, &reference.project_id, false)?;
        ensure_object_exists(conn, &reference.project_id, &reference.object_id)?;
        Ok(reference)
    })
}
