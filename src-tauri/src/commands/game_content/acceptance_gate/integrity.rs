//! 当前设计/构建指纹以及历史验收决定的有效性。
use super::super::acceptance_types::GameAcceptanceGateSnapshot;
use super::super::design_types::{GameContentDesignSnapshot, GameContentDesignSnapshotParameter};
use super::super::object_queries::game_content_object_and_parameters;
use super::acceptance_gate_for_conn;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

pub(crate) fn current_design_binding_in_conn(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<(i64, String, String)> {
    let (object, parameters) = game_content_object_and_parameters(conn, project_id, object_id)?;
    let live_design = GameContentDesignSnapshot {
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
    };
    let live_hash = format!("{:x}", Sha256::digest(serde_json::to_vec(&live_design)?));
    Ok((object.revision, object.lifecycle_status, live_hash))
}

/// 决定必须绑定审批时的构建内容；仅保持 success 状态不足以证明载体未改变。
pub(crate) fn acceptance_build_fingerprint_in_conn(
    conn: &Connection,
    project_id: &str,
    build_id: &str,
) -> AppResult<String> {
    let value: Option<String> = conn.query_row(
        "SELECT json_array(id, target, engine, config, status, built_at, log_path,
                           log_summary, artifact_path, source, item_id, note, created_at, updated_at)
         FROM game_builds WHERE project_id = ?1 AND id = ?2 AND status = 'success'",
        params![project_id, build_id], |row| row.get(0),
    ).optional()?;
    value
        .map(|json| format!("{:x}", Sha256::digest(json.as_bytes())))
        .ok_or_else(|| AppError::Validation("验收构建不存在、已变化或不再成功".into()))
}

pub(crate) fn acceptance_snapshot_fingerprint(
    gate: &GameAcceptanceGateSnapshot,
) -> AppResult<String> {
    let mut value = serde_json::to_value(gate)?;
    value
        .as_object_mut()
        .expect("门禁序列化为对象")
        .remove("computedAt");
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(&value)?)))
}

/// 返回当前门禁与失效原因；旧快照只读保留，绝不回填无法证明的历史指纹。
pub(crate) fn acceptance_decision_check_in_conn(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    decision_id: &str,
    build_id: &str,
) -> AppResult<(Option<GameAcceptanceGateSnapshot>, Vec<String>)> {
    let record: Option<(String, String, String, String, String)> = conn
        .query_row(
            "SELECT object_id, design_version_id, build_id, conclusion, gate_snapshot_json
         FROM game_acceptance_decisions WHERE project_id = ?1 AND id = ?2",
            params![project_id, decision_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()?;
    let Some((owner, design_id, decision_build, conclusion, snapshot_json)) = record else {
        return Ok((None, vec!["验收决定不存在或不属于当前项目".into()]));
    };
    if owner != object_id || decision_build != build_id || conclusion != "approved" {
        return Ok((None, vec!["验收决定须批准同一对象与同一发布构建".into()]));
    }
    let old: GameAcceptanceGateSnapshot = match serde_json::from_str(&snapshot_json) {
        Ok(snapshot) => snapshot,
        Err(_) => return Ok((None, vec!["历史验收快照无法解析，请重新验收".into()])),
    };
    let mut reasons = Vec::new();
    if old.schema_version < 2
        || old.design_content_hash.is_none()
        || old.build_fingerprint.is_none()
        || old.object_revision.is_none()
    {
        reasons.push("历史决定没有审批时的完整版本指纹，请重新验收".into());
    }
    let current = match acceptance_gate_for_conn(conn, project_id, object_id, &design_id, build_id)
    {
        Ok(gate) => gate,
        Err(AppError::NotFound(message) | AppError::Validation(message)) => {
            reasons.push(message);
            return Ok((None, reasons));
        }
        Err(error) => return Err(error),
    };
    if !current.approvable {
        reasons.extend(current.reasons.iter().cloned());
        reasons.extend(
            current
                .cases
                .iter()
                .filter(|case| case.mandatory && !matches!(case.status.as_str(), "pass" | "waived"))
                .map(|case| format!("{}：{}", case.title, case.reason)),
        );
    }
    if acceptance_snapshot_fingerprint(&old)? != acceptance_snapshot_fingerprint(&current)? {
        reasons.push("对象、设计、构建或测试证据已变化，请重新验收".into());
    }
    Ok((Some(current), reasons))
}
