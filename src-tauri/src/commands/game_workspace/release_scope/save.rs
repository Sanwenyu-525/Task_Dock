use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};

use super::store::game_release_scope_get_in_conn;
use super::types::*;
use crate::agents::now_iso;
use crate::commands::game_content::{
    acceptance_build_fingerprint_in_conn, acceptance_gate_for_conn,
};
use crate::commands::game_workspace::{ensure_game_project, validation::validate_text};
use crate::error::{AppError, AppResult};

pub(crate) fn game_release_scope_save_in_conn(
    conn: &Connection,
    input: GameReleaseScopeSaveInput,
    actor: &str,
) -> AppResult<GameReleaseScope> {
    if conn.is_autocommit() {
        return Err(AppError::Validation("发布范围写入需要事务".into()));
    }
    let project_id = validate_text(&input.project_id, "项目 ID", 64, false)?;
    let release_version = validate_text(&input.release_version, "发布版本", 100, false)?;
    let build_id = validate_text(&input.build_id, "构建 ID", 64, false)?;
    let actor = validate_text(actor, "操作人", 200, false)?;
    ensure_game_project(conn, &project_id, true)?;
    let (iteration, stage): (i64, String) = conn
        .query_row(
            "SELECT iteration, to_stage FROM game_lifecycle_activity WHERE project_id = ?1
         ORDER BY revision DESC LIMIT 1",
            [&project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .unwrap_or((1, "concept".into()));
    if stage == "retired" {
        return Err(AppError::Validation("已停止运营的项目发布范围只读".into()));
    }
    if iteration != input.expected_iteration {
        return Err(AppError::Conflict(
            "项目已进入其他迭代，请刷新发布范围".into(),
        ));
    }
    if input.items.is_empty()
        || input.items.len() > 500
        || !input.items.iter().any(|row| row.required)
    {
        return Err(AppError::Validation(
            "发布范围须包含至少一个必需对象，且不超过500项".into(),
        ));
    }
    let (id, revision) = match input.scope_id {
        Some(id) => {
            let id = validate_text(&id, "范围 ID", 64, false)?;
            let previous = game_release_scope_get_in_conn(conn, &project_id, &id, None)?;
            if previous.iteration != iteration || input.expected_revision != Some(previous.revision)
            {
                return Err(AppError::Conflict(
                    "发布范围版本或迭代已变化，请刷新后修订".into(),
                ));
            }
            (id, previous.revision + 1)
        }
        None => {
            if input.expected_revision.is_some() {
                return Err(AppError::Validation("新建范围不接受预期 revision".into()));
            }
            (uuid::Uuid::new_v4().to_string(), 1)
        }
    };
    let duplicate: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM game_release_scopes s
         WHERE project_id = ?1 AND iteration = ?2 AND release_version = ?3 AND id <> ?4
           AND revision = (SELECT MAX(x.revision) FROM game_release_scopes x
                           WHERE x.project_id = s.project_id AND x.id = s.id))",
        params![project_id, iteration, release_version, id],
        |row| row.get(0),
    )?;
    if duplicate {
        return Err(AppError::Conflict(
            "本轮同一发布版本已有范围，请修订已有范围".into(),
        ));
    }
    let build_fingerprint = acceptance_build_fingerprint_in_conn(conn, &project_id, &build_id)?;
    let mut seen = HashSet::new();
    let mut items = Vec::with_capacity(input.items.len());
    for item in input.items {
        let object_id = validate_text(&item.object_id, "对象 ID", 64, false)?;
        if !seen.insert(object_id.clone()) {
            return Err(AppError::Validation("发布范围不能重复选择同一对象".into()));
        }
        let (object_name, object_revision): (String, i64) = conn
            .query_row(
                "SELECT name, revision FROM game_content_objects WHERE project_id = ?1 AND id = ?2",
                params![project_id, object_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("范围对象不存在或不属于当前项目".into()))?;
        let design: Option<(String, String)> = conn.query_row(
            "SELECT id, content_hash FROM game_design_versions WHERE project_id = ?1
             AND object_id = ?2 AND status = 'approved' ORDER BY version_no DESC, created_at DESC LIMIT 1",
            params![project_id, object_id], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        let design_version_id = design.as_ref().map(|row| row.0.clone());
        let design_content_hash = design.as_ref().map(|row| row.1.clone());
        let decision_id = match item.decision_id {
            Some(id) => {
                let id = validate_text(&id, "验收决定 ID", 64, false)?;
                let matches: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM game_acceptance_decisions WHERE project_id = ?1
                     AND object_id = ?2 AND build_id = ?3 AND id = ?4 AND design_version_id = ?5
                     AND conclusion = 'approved')",
                    params![project_id, object_id, build_id, id, design_version_id], |row| row.get(0),
                )?;
                if !matches { return Err(AppError::Validation("决定须批准本对象当前设计和范围构建".into())); }
                Some(id)
            }
            None => conn.query_row(
                "SELECT id FROM game_acceptance_decisions WHERE project_id = ?1 AND object_id = ?2
                 AND build_id = ?3 AND design_version_id = ?4 AND conclusion = 'approved'
                 ORDER BY created_at DESC, rowid DESC LIMIT 1",
                params![project_id, object_id, build_id, design_version_id], |row| row.get(0),
            ).optional()?,
        };
        let run_ids = if let Some(design_id) = &design_version_id {
            acceptance_gate_for_conn(conn, &project_id, &object_id, design_id, &build_id)?
                .cases
                .into_iter()
                .filter_map(|row| row.run_id)
                .collect()
        } else {
            Vec::new()
        };
        let mut dependency_statement = conn.prepare(
            "SELECT target_object_id FROM game_content_edges WHERE project_id = ?1
             AND source_object_id = ?2 AND relation_type IN ('depends_on', 'uses_mechanic')
             ORDER BY target_object_id",
        )?;
        let dependency_object_ids = dependency_statement
            .query_map(params![project_id, object_id], |row| row.get(0))?
            .collect::<Result<Vec<String>, _>>()?;
        items.push(GameReleaseScopeItem {
            object_id,
            object_name,
            required: item.required,
            object_revision,
            design_version_id,
            design_content_hash,
            decision_id,
            run_ids,
            dependency_object_ids,
        });
    }
    items.sort_by(|left, right| left.object_id.cmp(&right.object_id));
    let items_json = serde_json::to_string(&items)?;
    if items_json.len() > 2 * 1024 * 1024 {
        return Err(AppError::Validation("发布范围快照超过大小上限".into()));
    }
    let now = now_iso();
    conn.execute(
        "INSERT INTO game_release_scopes
        (project_id, id, revision, iteration, release_version, build_id, build_fingerprint,
         items_json, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            project_id,
            id,
            revision,
            iteration,
            release_version,
            build_id,
            build_fingerprint,
            items_json,
            now,
            actor
        ],
    )?;
    game_release_scope_get_in_conn(conn, &project_id, &id, Some(revision))
}
