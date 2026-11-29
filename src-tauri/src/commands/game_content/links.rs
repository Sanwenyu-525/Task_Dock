//! 对象与公共事项/登记资源的类型化关联。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};
use std::path::Path;

use super::link_types::{GameContentLink, GameContentLinkInput, GameContentLinkList};
use super::object_queries::{ensure_object_exists, ensure_object_linkable};
use super::policy::{
    IMPLEMENTATION_ROLE_PREFIX, LINK_TARGET_KINDS, MAX_LIST_ROWS, MAX_NOTE_CHARS, MAX_ROLE_CHARS,
};
use super::validation::{clean_enum, clean_text};

/// 关联目标必须与对象同项目。事项/资源各自已有稳定 ID，不复制其名称或路径。
pub(super) fn ensure_link_target(
    conn: &Connection,
    project_id: &str,
    target_kind: &str,
    target_id: &str,
) -> AppResult<()> {
    let (table, label) = match target_kind {
        "item" => ("workspace_items", "关联事项"),
        "asset" => ("game_assets", "关联资源"),
        _ => {
            return Err(AppError::Validation(format!(
                "关联目标类型非法: {target_kind}"
            )))
        }
    };
    let owner: Option<String> = conn
        .query_row(
            &format!("SELECT project_id FROM {table} WHERE id = ?1"),
            params![target_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation(format!("{label}不属于当前项目"))),
        None => Err(AppError::NotFound(format!("{label}不存在: {target_id}"))),
    }
}

pub(super) fn asset_path_status(path: &str) -> &'static str {
    let path = Path::new(path);
    if !path.is_absolute() {
        // 相对引用只在桌面读取时按项目根解析；这里不擅自按应用目录猜测。
        "unknown"
    } else if path.exists() {
        "available"
    } else {
        "missing"
    }
}

fn map_item_link(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentLink> {
    Ok(GameContentLink {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        target_kind: row.get(3)?,
        target_id: row.get(4)?,
        target_title: row.get(5)?,
        target_subtitle: row.get(6)?,
        target_status: row.get(7)?,
        target_path: row.get(8)?,
        role: row.get(9)?,
        note: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

fn map_asset_link(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentLink> {
    let path: String = row.get(8)?;
    Ok(GameContentLink {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        target_kind: row.get(3)?,
        target_id: row.get(4)?,
        target_title: row.get(5)?,
        target_subtitle: row.get(6)?,
        target_status: asset_path_status(&path).to_string(),
        target_path: path,
        role: row.get(9)?,
        note: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

const ITEM_LINK_SELECT: &str = "SELECT l.id, l.project_id, l.object_id, 'item', l.item_id,
        i.title, COALESCE(i.stage, ''), i.status, '',
        l.role, l.note, l.created_at, l.updated_at
 FROM game_content_item_links l
 JOIN workspace_items i ON i.id = l.item_id AND i.project_id = l.project_id";

pub(super) const ASSET_LINK_SELECT: &str =
    "SELECT l.id, l.project_id, l.object_id, 'asset', l.asset_id,
        a.name, a.kind, '', a.path,
        l.role, l.note, l.created_at, l.updated_at
 FROM game_content_asset_links l
 JOIN game_assets a ON a.id = l.asset_id AND a.project_id = l.project_id";

fn link_by_target(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    target_kind: &str,
    target_id: &str,
) -> AppResult<Option<GameContentLink>> {
    match target_kind {
        "item" => conn
            .query_row(
                &format!(
                    "{ITEM_LINK_SELECT}
                     WHERE l.project_id = ?1 AND l.object_id = ?2 AND l.item_id = ?3
                     LIMIT 1"
                ),
                params![project_id, object_id, target_id],
                map_item_link,
            )
            .optional()
            .map_err(AppError::from),
        "asset" => conn
            .query_row(
                &format!(
                    "{ASSET_LINK_SELECT}
                     WHERE l.project_id = ?1 AND l.object_id = ?2 AND l.asset_id = ?3
                     LIMIT 1"
                ),
                params![project_id, object_id, target_id],
                map_asset_link,
            )
            .optional()
            .map_err(AppError::from),
        _ => Err(AppError::Validation(format!(
            "关联目标类型非法: {target_kind}"
        ))),
    }
}

pub(super) fn query_links(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<GameContentLink>> {
    let sql = format!(
        "SELECT * FROM (
            {ITEM_LINK_SELECT}
            WHERE l.project_id = ?1 AND l.object_id = ?2
         UNION ALL
            {ASSET_LINK_SELECT}
            WHERE l.project_id = ?1 AND l.object_id = ?2
              AND l.role NOT LIKE 'impl:%'
         )
         ORDER BY created_at DESC, id
         LIMIT ?3 OFFSET ?4"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id, object_id, limit, offset], |row| {
        let kind: String = row.get(3)?;
        if kind == "asset" {
            map_asset_link(row)
        } else {
            map_item_link(row)
        }
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn game_content_link_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentLinkList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(50).clamp(1, MAX_LIST_ROWS);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT
               (SELECT COUNT(*) FROM game_content_item_links
                WHERE project_id = ?1 AND object_id = ?2)
             + (SELECT COUNT(*) FROM game_content_asset_links
                WHERE project_id = ?1 AND object_id = ?2
                  AND role NOT LIKE 'impl:%')",
            params![project_id, object_id],
            |r| r.get(0),
        )?;
        let links = query_links(conn, &project_id, &object_id, limit, offset)?;
        Ok(GameContentLinkList { links, total })
    })
}

pub fn game_content_link_create_impl(
    db: &Db,
    input: GameContentLinkInput,
) -> AppResult<GameContentLink> {
    db.with_transaction(|conn| {
        let project_id = input.project_id.trim().to_string();
        let object_id = input.object_id.trim().to_string();
        let target_id = input.target_id.trim().to_string();
        if project_id.is_empty() || object_id.is_empty() || target_id.is_empty() {
            return Err(AppError::Validation("项目、对象与关联目标不能为空".into()));
        }
        let target_kind = clean_enum(&input.target_kind, "关联目标类型", LINK_TARGET_KINDS)?;
        let role = clean_text(input.role, "关联角色", MAX_ROLE_CHARS, false)?;
        let note = clean_text(input.note, "关联备注", MAX_NOTE_CHARS, false)?;

        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        ensure_link_target(conn, &project_id, &target_kind, &target_id)?;

        // W3 的 `impl:` 前缀是保留角色；普通关联不能伪造工程实现引用。
        if role.starts_with(IMPLEMENTATION_ROLE_PREFIX) {
            return Err(AppError::Validation(
                "关联角色不能使用保留前缀 impl:；工程实现引用请从实现区添加".into(),
            ));
        }
        if target_kind == "asset" {
            let existing_role: Option<String> = conn
                .query_row(
                    "SELECT role FROM game_content_asset_links
                     WHERE project_id = ?1 AND object_id = ?2 AND asset_id = ?3",
                    params![project_id, object_id, target_id],
                    |r| r.get(0),
                )
                .optional()?;
            if existing_role
                .as_deref()
                .is_some_and(|r| r.starts_with(IMPLEMENTATION_ROLE_PREFIX))
            {
                return Err(AppError::Validation(
                    "该资源已作为工程实现引用，请到工程实现区修改".into(),
                ));
            }
        }

        let (table, key_column, unique_columns) = match target_kind.as_str() {
            "item" => (
                "game_content_item_links",
                "item_id",
                "project_id, object_id, item_id",
            ),
            "asset" => (
                "game_content_asset_links",
                "asset_id",
                "project_id, object_id, asset_id",
            ),
            _ => unreachable!("target_kind 已由 clean_enum 校验"),
        };
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        // 相同的对象+目标重复提交不产生第二条关联；已有行原样返回，不覆盖角色/备注。
        conn.execute(
            &format!(
                "INSERT INTO {table}
                 (id, project_id, object_id, {key_column}, role, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
                 ON CONFLICT({unique_columns}) DO NOTHING"
            ),
            params![id, project_id, object_id, target_id, role, note, now],
        )?;
        link_by_target(conn, &project_id, &object_id, &target_kind, &target_id)?
            .ok_or_else(|| AppError::NotFound("关联写入后读取失败".into()))
    })
}

pub fn game_content_link_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("关联 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let item_owner: Option<(String, String)> = conn
            .query_row(
                "SELECT project_id, object_id FROM game_content_item_links WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (project_id, object_id, table) = if let Some((project, object)) = item_owner {
            (project, object, "game_content_item_links")
        } else {
            let asset_owner: Option<(String, String)> = conn
                .query_row(
                    "SELECT project_id, object_id FROM game_content_asset_links WHERE id = ?1",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (project, object) =
                asset_owner.ok_or_else(|| AppError::NotFound(format!("关联不存在: {id}")))?;
            (project, object, "game_content_asset_links")
        };
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        // 只删关联行；事项、资源登记与外部文件都不受影响。
        conn.execute(&format!("DELETE FROM {table} WHERE id = ?1"), params![id])?;
        Ok(())
    })
}
