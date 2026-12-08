use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use super::store::game_release_scope_get_in_conn;
use super::types::*;
use crate::commands::game_content::{
    acceptance_build_fingerprint_in_conn, acceptance_decision_check_in_conn,
    acceptance_snapshot_fingerprint,
};
use crate::error::{AppError, AppResult};

pub(crate) fn game_release_scope_check_in_conn(
    conn: &Connection,
    project_id: &str,
    scope_id: &str,
    revision: i64,
    at: &str,
) -> AppResult<GameReleaseScopeGateSnapshot> {
    if conn.is_autocommit() {
        let tx = conn.unchecked_transaction()?;
        let result = game_release_scope_check_in_conn(&tx, project_id, scope_id, revision, at)?;
        tx.commit()?;
        return Ok(result);
    }
    let scope = game_release_scope_get_in_conn(conn, project_id, scope_id, Some(revision))?;
    let latest = game_release_scope_get_in_conn(conn, project_id, scope_id, None)?;
    let mut reasons = Vec::new();
    if latest.revision != revision {
        reasons.push("发布范围已有新修订，请重新登记发布计划".into());
    }
    let iteration: i64 = conn.query_row(
        "SELECT iteration FROM game_lifecycle_activity WHERE project_id = ?1 ORDER BY revision DESC LIMIT 1",
        [project_id], |row| row.get(0),
    ).optional()?.unwrap_or(1);
    if scope.iteration != iteration {
        reasons.push("发布范围不属于当前研发迭代".into());
    }
    match acceptance_build_fingerprint_in_conn(conn, project_id, &scope.build_id) {
        Ok(current) if current == scope.build_fingerprint => {}
        Ok(_) => reasons.push("范围构建已变化，请修订范围并重新验收".into()),
        Err(AppError::NotFound(message) | AppError::Validation(message)) => reasons.push(message),
        Err(error) => return Err(error),
    }
    let mut items = Vec::with_capacity(scope.items.len());
    for item in &scope.items {
        let mut item_reasons = Vec::new();
        let blockers: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_acceptance_blockers b
             WHERE b.project_id = ?1 AND b.object_id = ?2 AND b.status = 'open'
               AND (b.severity = 'P0' OR (b.severity = 'P1' AND NOT EXISTS (
                 SELECT 1 FROM game_acceptance_waivers w WHERE w.project_id = b.project_id
                   AND w.object_id = b.object_id AND w.target_type = 'blocker' AND w.target_id = b.id
                   AND w.revoked_at IS NULL AND julianday(w.expires_at) > julianday(?3))))",
            params![project_id, item.object_id, at], |row| row.get(0),
        )?;
        if blockers > 0 {
            reasons.push(format!(
                "{} 存在未处理或未豁免的 P0/P1 阻断",
                item.object_name
            ));
        }
        let object: Option<(i64, String)> = conn.query_row(
            "SELECT revision, lifecycle_status FROM game_content_objects WHERE project_id = ?1 AND id = ?2",
            params![project_id, item.object_id], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        match object {
            None => item_reasons.push("范围对象已删除或不属于当前项目".into()),
            Some((current, lifecycle)) => {
                if current != item.object_revision {
                    item_reasons.push("对象已变化，请修订发布范围".into());
                }
                if matches!(lifecycle.as_str(), "deprecated" | "archived") {
                    item_reasons.push("对象已废弃或归档，请修订发行范围".into());
                }
            }
        }
        let gate = if let Some(decision_id) = &item.decision_id {
            let (gate, invalid) = acceptance_decision_check_in_conn(
                conn,
                project_id,
                &item.object_id,
                decision_id,
                &scope.build_id,
            )?;
            item_reasons.extend(invalid);
            if let Some(gate) = &gate {
                if Some(&gate.design_version_id) != item.design_version_id.as_ref()
                    || gate.design_content_hash != item.design_content_hash
                {
                    item_reasons.push("范围设计版本与验收基线不一致".into());
                }
                if gate.waivers.iter().any(|waiver| {
                    chrono::DateTime::parse_from_rfc3339(&waiver.expires_at)
                        .ok()
                        .zip(chrono::DateTime::parse_from_rfc3339(at).ok())
                        .is_none_or(|(expires, now)| expires <= now)
                }) {
                    item_reasons.push("范围使用的豁免已过期".into());
                }
            }
            gate
        } else {
            item_reasons.push("尚无同设计版本、同构建的批准验收决定".into());
            None
        };
        if item.required {
            let mut statement = conn.prepare(
                "SELECT target_object_id FROM game_content_edges WHERE project_id = ?1
                 AND source_object_id = ?2 AND relation_type IN ('depends_on', 'uses_mechanic') ORDER BY target_object_id",
            )?;
            let dependencies = statement
                .query_map(params![project_id, item.object_id], |row| {
                    row.get::<_, String>(0)
                })?
                .collect::<Result<Vec<_>, _>>()?;
            if dependencies != item.dependency_object_ids {
                item_reasons.push("对象硬依赖已变化，请修订发布范围".into());
            }
            for dependency in dependencies {
                if !scope
                    .items
                    .iter()
                    .any(|target| target.object_id == dependency && target.required)
                {
                    item_reasons.push(format!("必需依赖对象 {dependency} 尚未纳入必需发行范围"));
                }
            }
        }
        items.push(GameReleaseScopeGateItem {
            object_id: item.object_id.clone(),
            required: item.required,
            valid: item_reasons.is_empty(),
            reasons: item_reasons,
            gate,
        });
    }
    if !scope.items.iter().any(|row| row.required) {
        reasons.push("发布范围没有必需对象".into());
    }
    let ready = reasons.is_empty() && items.iter().filter(|row| row.required).all(|row| row.valid);
    // 计算时间不参与完整性指纹；完整历史快照仍保留每个门禁的 computedAt。
    let gate_fingerprints = items
        .iter()
        .map(|row| {
            row.gate
                .as_ref()
                .map(acceptance_snapshot_fingerprint)
                .transpose()
        })
        .collect::<AppResult<Vec<_>>>()?;
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(
            &scope,
            &reasons,
            items
                .iter()
                .map(|row| (&row.object_id, row.required, row.valid, &row.reasons))
                .collect::<Vec<_>>(),
            gate_fingerprints,
        ))?)
    );
    Ok(GameReleaseScopeGateSnapshot {
        scope_id: scope.id.clone(),
        scope_revision: revision,
        iteration: scope.iteration,
        build_id: scope.build_id.clone(),
        ready,
        reasons,
        items,
        scope,
        fingerprint,
    })
}
