//! 玩家需求与真实研发记录的显式关联；与生命周期阶段及制作事项分别维护。

mod design;
mod ipc;
mod release;
mod store;
mod targets;
mod types;

use super::{
    ensure_game_project, now_iso, project_kind_status, validate_text, AppError, AppResult, Db,
};
use rusqlite::{params, Connection};

pub use ipc::*;
pub use types::*;

#[cfg(test)]
mod tests;

fn page(limit: Option<i64>, offset: Option<i64>) -> (i64, i64) {
    (
        limit.unwrap_or(100).clamp(1, 500),
        offset.unwrap_or(0).max(0),
    )
}

fn writable(conn: &Connection, project_id: &str) -> AppResult<()> {
    if conn.is_autocommit() {
        return Err(AppError::Validation("玩家需求写入需要事务".into()));
    }
    ensure_game_project(conn, project_id, true)
}

fn read_only(conn: &Connection, project_id: &str) -> AppResult<bool> {
    ensure_game_project(conn, project_id, false)?;
    Ok(project_kind_status(conn, project_id)?.1 != "active")
}

fn notes(raw: &str, field: &str, max: usize) -> AppResult<String> {
    let value = raw.trim();
    if value.is_empty()
        || value.chars().count() > max
        || value
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
    {
        return Err(AppError::Validation(format!(
            "{field}须含 1–{max} 个字符且不含非法控制字符"
        )));
    }
    Ok(value.into())
}

fn clean(input: GameRequirementInput) -> AppResult<GameRequirementInput> {
    if input.acceptance_criteria.is_empty() || input.acceptance_criteria.len() > 50 {
        return Err(AppError::Validation("请填写 1–50 条可测验收标准".into()));
    }
    Ok(GameRequirementInput {
        project_id: validate_text(&input.project_id, "项目 ID", 64, false)?,
        title: validate_text(&input.title, "需求标题", 240, false)?,
        problem: notes(&input.problem, "玩家问题", 3000)?,
        goal: notes(&input.goal, "预期体验", 3000)?,
        acceptance_criteria: input
            .acceptance_criteria
            .iter()
            .map(|criterion| notes(criterion, "验收标准", 1000))
            .collect::<AppResult<Vec<_>>>()?,
    })
}

pub fn game_requirement_list_impl(
    db: &Db,
    project_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameRequirementList> {
    db.with_read(|conn| game_requirement_list_in_conn(conn, project_id, limit, offset))
}

pub(crate) fn game_requirement_list_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameRequirementList> {
    if conn.is_autocommit() {
        let tx = conn.unchecked_transaction()?;
        let result = game_requirement_list_in_conn(&tx, project_id, limit, offset)?;
        tx.commit()?;
        return Ok(result);
    }
    let read_only = read_only(conn, project_id)?;
    let (limit, offset) = page(limit, offset);
    let total = conn.query_row(
        "SELECT COUNT(*) FROM game_requirements WHERE project_id = ?1",
        [project_id],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(&format!("SELECT {} FROM game_requirements WHERE project_id = ?1 ORDER BY created_at DESC, id LIMIT ?2 OFFSET ?3", store::COLUMNS))?;
    let requirements = stmt
        .query_map(params![project_id, limit, offset], store::map_requirement)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(GameRequirementList {
        requirements,
        total,
        read_only,
    })
}

pub fn game_requirement_get_impl(
    db: &Db,
    project_id: &str,
    id: &str,
) -> AppResult<GameRequirementDetail> {
    db.with_read(|conn| game_requirement_get_in_conn(conn, project_id, id))
}

pub(crate) fn game_requirement_get_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<GameRequirementDetail> {
    if conn.is_autocommit() {
        let tx = conn.unchecked_transaction()?;
        let result = game_requirement_get_in_conn(&tx, project_id, id)?;
        tx.commit()?;
        return Ok(result);
    }
    let read_only = read_only(conn, project_id)?;
    let requirement = store::get(conn, project_id, id)?;
    let links = store::links(conn, project_id, id)?
        .into_iter()
        .map(|(kind, target_id, created_at)| {
            Ok(GameRequirementLink {
                target: targets::resolve(conn, project_id, kind, &target_id)?,
                kind,
                target_id,
                created_at,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    Ok(GameRequirementDetail {
        requirement,
        read_only,
        links,
    })
}

pub fn game_requirement_create_impl(
    db: &Db,
    input: GameRequirementInput,
) -> AppResult<GameRequirementDetail> {
    db.with_transaction(|conn| game_requirement_create_in_conn(conn, input))
}

pub(crate) fn game_requirement_create_in_conn(
    conn: &Connection,
    input: GameRequirementInput,
) -> AppResult<GameRequirementDetail> {
    let input = clean(input)?;
    writable(conn, &input.project_id)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    conn.execute("INSERT INTO game_requirements
        (id, project_id, title, problem, goal, acceptance_criteria_json, revision, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)",
        params![id, input.project_id, input.title, input.problem, input.goal, serde_json::to_string(&input.acceptance_criteria)?, now])?;
    game_requirement_get_in_conn(conn, &input.project_id, &id)
}

pub fn game_requirement_update_impl(
    db: &Db,
    input: GameRequirementUpdateInput,
) -> AppResult<GameRequirementDetail> {
    db.with_transaction(|conn| game_requirement_update_in_conn(conn, input))
}

pub(crate) fn game_requirement_update_in_conn(
    conn: &Connection,
    input: GameRequirementUpdateInput,
) -> AppResult<GameRequirementDetail> {
    let GameRequirementUpdateInput {
        project_id,
        id,
        expected_revision,
        title,
        problem,
        goal,
        acceptance_criteria,
    } = input;
    let input = clean(GameRequirementInput {
        project_id,
        title,
        problem,
        goal,
        acceptance_criteria,
    })?;
    writable(conn, &input.project_id)?;
    let current = store::get(conn, &input.project_id, &id)?;
    if current.revision != expected_revision {
        return Err(AppError::Conflict("玩家需求已变化，请刷新后再保存".into()));
    }
    conn.execute(
        "UPDATE game_requirements SET title = ?3, problem = ?4, goal = ?5,
        acceptance_criteria_json = ?6, revision = revision + 1, updated_at = ?7
        WHERE project_id = ?1 AND id = ?2 AND revision = ?8",
        params![
            input.project_id,
            id,
            input.title,
            input.problem,
            input.goal,
            serde_json::to_string(&input.acceptance_criteria)?,
            now_iso(),
            expected_revision
        ],
    )?;
    game_requirement_get_in_conn(conn, &input.project_id, &id)
}

pub fn game_requirement_link_impl(
    db: &Db,
    project_id: &str,
    id: &str,
    kind: GameRequirementLinkKind,
    target_id: &str,
) -> AppResult<GameRequirementDetail> {
    db.with_transaction(|conn| game_requirement_link_in_conn(conn, project_id, id, kind, target_id))
}

pub(crate) fn game_requirement_link_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
    kind: GameRequirementLinkKind,
    target_id: &str,
) -> AppResult<GameRequirementDetail> {
    writable(conn, project_id)?;
    store::get(conn, project_id, id)?;
    let target_id = validate_text(target_id, "关联记录 ID", 64, false)?;
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM game_requirement_links
         WHERE project_id = ?1 AND requirement_id = ?2 AND kind = ?3 AND target_id = ?4)",
        params![project_id, id, kind.as_str(), target_id],
        |row| row.get(0),
    )?;
    if !exists {
        let target = targets::resolve(conn, project_id, kind, &target_id)?;
        if !target.valid {
            return Err(AppError::Validation(
                target
                    .invalid_reason
                    .unwrap_or_else(|| "关联记录不可用".into()),
            ));
        }
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_requirement_links
             (project_id, requirement_id, kind, target_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![project_id, id, kind.as_str(), target_id, now],
        )?;
        store::touch(conn, project_id, id, &now)?;
    }
    game_requirement_get_in_conn(conn, project_id, id)
}

pub fn game_requirement_unlink_impl(
    db: &Db,
    project_id: &str,
    id: &str,
    kind: GameRequirementLinkKind,
    target_id: &str,
) -> AppResult<GameRequirementDetail> {
    db.with_transaction(|conn| {
        game_requirement_unlink_in_conn(conn, project_id, id, kind, target_id)
    })
}

pub(crate) fn game_requirement_unlink_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
    kind: GameRequirementLinkKind,
    target_id: &str,
) -> AppResult<GameRequirementDetail> {
    writable(conn, project_id)?;
    store::get(conn, project_id, id)?;
    let changed = conn.execute(
        "DELETE FROM game_requirement_links
         WHERE project_id = ?1 AND requirement_id = ?2 AND kind = ?3 AND target_id = ?4",
        params![project_id, id, kind.as_str(), target_id],
    )?;
    if changed > 0 {
        store::touch(conn, project_id, id, &now_iso())?;
    }
    game_requirement_get_in_conn(conn, project_id, id)
}

pub fn game_requirement_targets_impl(
    db: &Db,
    project_id: &str,
    kind: GameRequirementLinkKind,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameRequirementTargets> {
    db.with_read(|conn| game_requirement_targets_in_conn(conn, project_id, kind, limit, offset))
}

pub(crate) fn game_requirement_targets_in_conn(
    conn: &Connection,
    project_id: &str,
    kind: GameRequirementLinkKind,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameRequirementTargets> {
    if conn.is_autocommit() {
        let tx = conn.unchecked_transaction()?;
        let result = game_requirement_targets_in_conn(&tx, project_id, kind, limit, offset)?;
        tx.commit()?;
        return Ok(result);
    }
    ensure_game_project(conn, project_id, false)?;
    let (limit, offset) = page(limit, offset);
    targets::list(conn, project_id, kind, limit, offset)
}
