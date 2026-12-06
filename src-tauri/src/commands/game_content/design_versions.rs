//! 设计快照、草稿同步、版本创建及批准。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};

use super::design_types::{
    GameContentDesignSnapshot, GameContentDesignSnapshotParameter, GameContentDesignVersion,
    GameContentDesignVersionInput, GameContentDesignVersionList,
};
use super::object_queries::{ensure_object_exists, ensure_object_linkable, load_object};
use super::object_types::GameContentObject;
use super::parameter_storage::load_parameters;
use super::policy::{
    MAX_DESIGN_SNAPSHOT_BYTES, MAX_DESIGN_VERSION_AUTHOR_CHARS, MAX_DESIGN_VERSION_SUMMARY_CHARS,
    MAX_LIST_ROWS,
};
use super::validation::clean_text;

// ── W4a：设计版本快照与影响分析 ─────────────────────────────────────────
//
// 版本是设计内容的时间切片，不是对象 revision 的别名：
// - 快照只含设计字段与机制参数，实现/验证状态仍由对象三态表达；
// - 批准快照不可原地改写；对象后续编辑自动生成/更新未批准草案；
// - 恢复旧版先把快照写回对象（乐观并发），再以新草案记录这次回退，不覆盖旧快照。

fn design_snapshot_from_object(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<GameContentDesignSnapshot> {
    let object = load_object(conn, project_id, object_id)?
        .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {object_id}")))?;
    let parameters = load_parameters(conn, project_id, object_id)?;
    Ok(GameContentDesignSnapshot {
        schema_version: 1,
        object_type: object.object_type,
        name: object.name,
        summary: object.summary,
        fields: object.fields,
        parameters: parameters
            .into_iter()
            .map(|row| GameContentDesignSnapshotParameter {
                key: row.key,
                display_name: row.display_name,
                value_type: row.value_type,
                unit: row.unit,
                default_value: row.default_value,
                min_value: row.min_value,
                max_value: row.max_value,
                formula: row.formula,
                design_reason: row.design_reason,
                verification_criteria: row.verification_criteria,
                sort_order: row.sort_order,
            })
            .collect(),
    })
}

fn serialize_design_snapshot(snapshot: &GameContentDesignSnapshot) -> AppResult<(String, String)> {
    let json = serde_json::to_string(snapshot)?;
    if json.len() > MAX_DESIGN_SNAPSHOT_BYTES {
        return Err(AppError::Validation(format!(
            "设计快照超过 {MAX_DESIGN_SNAPSHOT_BYTES} 字节上限，请拆分对象或参数"
        )));
    }
    let mut hasher = Sha256::new();
    hasher.update(json.as_bytes());
    let hash = format!("{:x}", hasher.finalize());
    Ok((json, hash))
}

fn design_version_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentDesignVersion> {
    let content_json: String = row.get(7)?;
    let content: GameContentDesignSnapshot =
        serde_json::from_str(&content_json).map_err(|cause| {
            rusqlite::Error::FromSqlConversionFailure(
                7,
                rusqlite::types::Type::Text,
                Box::new(cause),
            )
        })?;
    Ok(GameContentDesignVersion {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        version_no: row.get(3)?,
        status: row.get(4)?,
        parent_version_id: row.get(5)?,
        schema_version: row.get(6)?,
        content_hash: row.get(8)?,
        summary: row.get(9)?,
        author: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
        approved_at: row.get(13)?,
        content,
    })
}

const DESIGN_VERSION_COLUMNS: &str = "id, project_id, object_id, version_no, status,
     parent_version_id, schema_version, content_json, content_hash, summary, author,
     created_at, updated_at, approved_at";

pub(super) fn design_version_by_id(
    conn: &Connection,
    id: &str,
) -> AppResult<Option<GameContentDesignVersion>> {
    conn.query_row(
        &format!("SELECT {DESIGN_VERSION_COLUMNS} FROM game_design_versions WHERE id = ?1"),
        params![id],
        design_version_from_row,
    )
    .optional()
    .map_err(AppError::from)
}

pub(super) fn insert_design_version(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    parent_version_id: Option<&str>,
    summary: &str,
    author: &str,
    status: &str,
) -> AppResult<GameContentDesignVersion> {
    let snapshot = design_snapshot_from_object(conn, project_id, object_id)?;
    let (content_json, content_hash) = serialize_design_snapshot(&snapshot)?;
    let next_no: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version_no), 0) + 1 FROM game_design_versions
         WHERE project_id = ?1 AND object_id = ?2",
        params![project_id, object_id],
        |r| r.get(0),
    )?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    conn.execute(
        "INSERT INTO game_design_versions
         (id, project_id, object_id, version_no, status, parent_version_id, schema_version,
          content_json, content_hash, summary, author, created_at, updated_at, approved_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, '')",
        params![
            id,
            project_id,
            object_id,
            next_no,
            status,
            parent_version_id,
            snapshot.schema_version,
            content_json,
            content_hash,
            summary,
            author,
            now
        ],
    )?;
    design_version_by_id(conn, &id)?
        .ok_or_else(|| AppError::NotFound("设计版本写入后读取失败".into()))
}

/// 对象保存后同步未批准草案：最新已批准快照内容一变，就生成新草案；
/// 最新已是草案时原地更新其内容。只有草案可被这样更新，已批准行永不改写。
pub(super) fn sync_design_draft_after_edit(
    conn: &Connection,
    object: &GameContentObject,
) -> AppResult<()> {
    let latest: Option<(String, String, String)> = conn
        .query_row(
            "SELECT id, status, content_hash
             FROM game_design_versions
             WHERE project_id = ?1 AND object_id = ?2
             ORDER BY version_no DESC, id DESC LIMIT 1",
            params![object.project_id, object.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((latest_id, latest_status, latest_hash)) = latest else {
        return Ok(());
    };
    let snapshot = design_snapshot_from_object(conn, &object.project_id, &object.id)?;
    let (content_json, content_hash) = serialize_design_snapshot(&snapshot)?;
    if content_hash == latest_hash {
        return Ok(());
    }
    let now = now_iso();
    if latest_status == "approved" {
        insert_design_version(
            conn,
            &object.project_id,
            &object.id,
            Some(&latest_id),
            "对象编辑后自动生成，待批准",
            "",
            "draft",
        )?;
    } else {
        conn.execute(
            "UPDATE game_design_versions
             SET content_json = ?1, content_hash = ?2, updated_at = ?3
             WHERE id = ?4 AND status = 'draft'",
            params![content_json, content_hash, now, latest_id],
        )?;
    }
    Ok(())
}

pub fn game_content_design_version_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentDesignVersionList> {
    db.with_read(|conn| {
        game_content_design_version_list_in_conn(conn, project_id, object_id, limit, offset)
    })
}

pub(crate) fn game_content_design_version_list_in_conn(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentDesignVersionList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(50).clamp(1, MAX_LIST_ROWS);
    let offset = offset.unwrap_or(0).max(0);
    ensure_game_project(conn, &project_id, false)?;
    ensure_object_exists(conn, &project_id, &object_id)?;
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM game_design_versions
             WHERE project_id = ?1 AND object_id = ?2",
        params![project_id, object_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {DESIGN_VERSION_COLUMNS} FROM game_design_versions
             WHERE project_id = ?1 AND object_id = ?2
             ORDER BY version_no DESC, id DESC LIMIT ?3 OFFSET ?4"
    ))?;
    let rows = stmt.query_map(params![project_id, object_id, limit, offset], |row| {
        design_version_from_row(row)
    })?;
    let versions = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(GameContentDesignVersionList { versions, total })
}

pub fn game_content_design_version_create_impl(
    db: &Db,
    input: GameContentDesignVersionInput,
) -> AppResult<GameContentDesignVersion> {
    db.with_transaction(|conn| game_content_design_version_create_in_conn(conn, input))
}

pub(crate) fn game_content_design_version_create_in_conn(
    conn: &Connection,
    input: GameContentDesignVersionInput,
) -> AppResult<GameContentDesignVersion> {
    let project_id = input.project_id.trim().to_string();
    let object_id = input.object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let summary = clean_text(
        input.summary,
        "版本说明",
        MAX_DESIGN_VERSION_SUMMARY_CHARS,
        false,
    )?;
    let author = clean_text(
        input.author,
        "版本作者",
        MAX_DESIGN_VERSION_AUTHOR_CHARS,
        false,
    )?;
    ensure_game_project(conn, &project_id, true)?;
    ensure_object_linkable(conn, &project_id, &object_id)?;
    let parent: Option<String> = conn
        .query_row(
            "SELECT id FROM game_design_versions
                 WHERE project_id = ?1 AND object_id = ?2
                 ORDER BY version_no DESC, id DESC LIMIT 1",
            params![project_id, object_id],
            |r| r.get(0),
        )
        .optional()?;
    insert_design_version(
        conn,
        &project_id,
        &object_id,
        parent.as_deref(),
        &summary,
        &author,
        "draft",
    )
}

pub fn game_content_design_version_approve_impl(
    db: &Db,
    id: &str,
) -> AppResult<GameContentDesignVersion> {
    db.with_transaction(|conn| game_content_design_version_approve_in_conn(conn, id, None))
}

pub(crate) fn game_content_design_version_approve_in_conn(
    conn: &Connection,
    id: &str,
    scoped_review: Option<(&str, &str)>,
) -> AppResult<GameContentDesignVersion> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("设计版本 ID 不能为空".into()));
    }
    let version = design_version_by_id(conn, &id)?
        .filter(|version| {
            scoped_review.is_none_or(|(project_id, _)| version.project_id == project_id)
        })
        .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {id}")))?;
    if scoped_review.is_some_and(|(_, hash)| version.content_hash != hash) {
        return Err(AppError::Conflict(
            "设计版本内容已变更，请重新读取并核对内容".into(),
        ));
    }
    ensure_game_project(conn, &version.project_id, true)?;
    ensure_object_linkable(conn, &version.project_id, &version.object_id)?;
    if version.status == "approved" {
        return Ok(version);
    }
    let now = now_iso();
    conn.execute(
        "UPDATE game_design_versions
             SET status = 'approved', approved_at = ?1, updated_at = ?1
             WHERE id = ?2 AND status = 'draft'",
        params![now, id],
    )?;
    design_version_by_id(conn, &id)?
        .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {id}")))
}
