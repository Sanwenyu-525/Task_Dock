use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use super::types::GameLifecycleEvidenceKind::{self, *};
use super::types::GameLifecycleQualityBlocker;
use crate::error::{AppError, AppResult};

pub(in crate::commands::game_workspace) fn reference_revision(
    conn: &Connection,
    project_id: &str,
    kind: GameLifecycleEvidenceKind,
    id: &str,
) -> AppResult<Option<String>> {
    if kind == Test {
        return crate::commands::game_content::passed_test_revision_in_conn(conn, project_id, id);
    }
    let sql = match kind {
        Brief => "SELECT json_array(title, problem, goal, acceptance_criteria_json)
                  FROM game_requirements WHERE project_id = ?1 AND id = ?2",
        Design => "SELECT json_array(content_hash, version_no, approved_at)
                   FROM game_design_versions
                   WHERE project_id = ?1 AND id = ?2 AND status = 'approved'",
        Build | ReleasePlan => {
            "SELECT json_array(updated_at, target, engine, config, built_at, artifact_path)
             FROM game_builds WHERE project_id = ?1 AND id = ?2 AND status = 'success'"
        }
        Test => {
            "SELECT json_array(t.updated_at, t.build_id, t.title, t.scope, t.tested_at, t.summary,
                               t.defect_count, b.updated_at, b.artifact_path, b.built_at)
             FROM game_tests t JOIN game_builds b ON b.project_id = t.project_id AND b.id = t.build_id
             WHERE t.project_id = ?1 AND t.id = ?2 AND t.result = 'passed' AND b.status = 'success'
               AND NOT EXISTS (
                 SELECT 1 FROM game_tests x WHERE x.project_id = t.project_id AND x.build_id = t.build_id
                   AND x.title = t.title AND x.scope = t.scope AND x.result IN ('passed', 'failed', 'blocked')
                   AND (COALESCE(julianday(x.tested_at), 0), x.rowid) >
                       (COALESCE(julianday(t.tested_at), 0), t.rowid)
               )"
        }
        Feedback => "SELECT updated_at FROM game_playtest_observations WHERE project_id = ?1 AND id = ?2",
        Operations | ReleaseReceipt => return Ok(None),
    };
    let snapshot = conn
        .query_row(sql, params![project_id, id], |row| row.get::<_, String>(0))
        .optional()?;
    Ok(snapshot.map(|snapshot| format!("{:x}", Sha256::digest(snapshot.as_bytes()))))
}

pub(super) fn validate_reference(
    conn: &Connection,
    project_id: &str,
    kind: GameLifecycleEvidenceKind,
    id: Option<&str>,
) -> AppResult<Option<String>> {
    match (kind, id) {
        (Build | Test | ReleasePlan, None) => Err(AppError::Validation(
            "请选择当前项目对应的构建或测试记录".into(),
        )),
        (Operations, Some(_)) => Err(AppError::Validation("此类证据不接受记录 ID".into())),
        (_, None) => Ok(None),
        (_, Some(id)) => reference_revision(conn, project_id, kind, id)?
            .map(Some)
            .ok_or_else(|| {
                AppError::Validation(
                    match kind {
                        Brief => "请选择当前游戏项目的玩家需求",
                        Design => "请选择当前项目已批准的设计版本",
                        Test => "请选择当前项目已通过且绑定成功构建的测试记录",
                        Feedback => "请选择当前项目的试玩观察",
                        _ => "请选择当前项目登记为成功的构建",
                    }
                    .into(),
                )
            }),
    }
}

/// 同一构建的同标题、同范围测试只以最新记录为准，补录的旧测试不能覆盖较新的失败。
pub(super) fn has_failed_test(
    conn: &Connection,
    project_id: &str,
    build_id: &str,
) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (
           SELECT 1 FROM game_tests t WHERE t.project_id = ?1 AND t.build_id = ?2
             AND t.result IN ('failed', 'blocked')
             AND NOT EXISTS (
               SELECT 1 FROM game_tests x WHERE x.project_id = t.project_id AND x.build_id = t.build_id
                 AND x.title = t.title AND x.scope = t.scope
                 AND x.result IN ('passed', 'failed', 'blocked')
                 AND (COALESCE(julianday(x.tested_at), 0), x.rowid) >
                     (COALESCE(julianday(t.tested_at), 0), t.rowid)
             )
        )", params![project_id, build_id], |row| row.get(0),
    )?)
}

pub(super) fn quality_blockers(
    conn: &Connection,
    project_id: &str,
    at: &str,
) -> AppResult<Vec<GameLifecycleQualityBlocker>> {
    let mut statement = conn.prepare(
        "SELECT b.id, b.object_id, o.name, b.title, b.severity
         FROM game_acceptance_blockers b
         JOIN game_content_objects o ON o.id = b.object_id AND o.project_id = b.project_id
         WHERE b.project_id = ?1 AND b.status = 'open' AND b.severity IN ('P0', 'P1')
           AND o.lifecycle_status NOT IN ('deprecated', 'archived')
           AND (b.severity = 'P0' OR NOT EXISTS (
             SELECT 1 FROM game_acceptance_waivers w
             WHERE w.project_id = b.project_id AND w.object_id = b.object_id
               AND w.target_type = 'blocker' AND w.target_id = b.id AND w.revoked_at IS NULL
               AND julianday(w.expires_at) > julianday(?2)
           ))
         ORDER BY b.severity, b.created_at DESC, b.id",
    )?;
    let rows = statement.query_map(params![project_id, at], |row| {
        Ok(GameLifecycleQualityBlocker {
            id: row.get(0)?,
            object_id: row.get(1)?,
            object_title: row.get(2)?,
            title: row.get(3)?,
            severity: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}
