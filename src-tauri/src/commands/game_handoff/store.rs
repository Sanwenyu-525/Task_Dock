//! 交接/回执/核验的 SQLite 读取与派生字段；只读，不负责状态迁移。
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::json;

use crate::error::{AppError, AppResult};

use super::model::{
    parse_list, parse_ref_ids, validation, DesignMeta, GameDeliveryReport,
    GameDeliveryVerification, GameHandoff, GameHandoffAuthorizedRef, ObjectMeta, TaskMeta,
    MAX_REF_IDS,
};

pub(super) fn load_object_meta(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<ObjectMeta> {
    conn.query_row(
        "SELECT name, object_type, summary, lifecycle_status, revision, parent_object_id
         FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
        params![object_id, project_id],
        |r| {
            Ok(ObjectMeta {
                name: r.get(0)?,
                object_type: r.get(1)?,
                summary: r.get(2)?,
                lifecycle: r.get(3)?,
                revision: r.get(4)?,
                parent_object_id: r.get(5)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("内容对象不存在或不属于当前项目: {object_id}")))
}

pub(super) fn require_writable_object(meta: &ObjectMeta) -> AppResult<()> {
    if meta.lifecycle == "archived" {
        return Err(validation("对象已归档，只读；恢复为草稿后才能重新装配交接"));
    }
    Ok(())
}

pub(super) fn load_task_meta(
    conn: &Connection,
    project_id: &str,
    task_id: &str,
) -> AppResult<TaskMeta> {
    conn.query_row(
        "SELECT title, status, stage FROM workspace_items
         WHERE id = ?1 AND project_id = ?2",
        params![task_id, project_id],
        |r| {
            Ok(TaskMeta {
                title: r.get(0)?,
                status: r.get(1)?,
                stage: r.get(2)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("交接任务不存在或不属于当前项目: {task_id}")))
}

pub(super) fn load_design_meta(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    design_version_id: &str,
) -> AppResult<DesignMeta> {
    conn.query_row(
        "SELECT version_no, status, summary, content_hash FROM game_design_versions
         WHERE id = ?1 AND project_id = ?2 AND object_id = ?3",
        params![design_version_id, project_id, object_id],
        |r| {
            Ok(DesignMeta {
                version_no: r.get(0)?,
                status: r.get(1)?,
                summary: r.get(2)?,
                content_hash: r.get(3)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("设计版本不存在或不属于当前对象".into()))
}

/// 只允许现存的实现/资产关联 ID；返回结构化引用，不复制绝对路径。
pub(super) fn load_authorized_refs(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    ref_ids: &[String],
) -> AppResult<Vec<GameHandoffAuthorizedRef>> {
    if ref_ids.len() > MAX_REF_IDS {
        return Err(validation(format!("授权工程引用最多 {MAX_REF_IDS} 条")));
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for raw in ref_ids {
        let id = raw.trim();
        if id.is_empty() {
            return Err(validation("授权工程引用 ID 不能为空"));
        }
        if !seen.insert(id.to_string()) {
            return Err(validation("授权工程引用 ID 不能重复"));
        }
        let row = conn
            .query_row(
                "SELECT l.id, l.asset_id, a.kind, a.name, a.relative_path, l.role, l.note
                 FROM game_content_asset_links l
                 JOIN game_assets a ON a.id = l.asset_id AND a.project_id = l.project_id
                 WHERE l.id = ?1 AND l.project_id = ?2 AND l.object_id = ?3",
                params![id, project_id, object_id],
                |r| {
                    Ok(GameHandoffAuthorizedRef {
                        link_id: r.get(0)?,
                        asset_id: r.get(1)?,
                        kind: r.get(2)?,
                        name: r.get(3)?,
                        role: r.get(4)?,
                        relative_path: r.get(5)?,
                        note: r.get(6)?,
                    })
                },
            )
            .optional()?;
        let Some(row) = row else {
            return Err(AppError::NotFound(format!(
                "授权工程引用不存在或不属于当前对象: {id}"
            )));
        };
        out.push(row);
    }
    Ok(out)
}

pub(super) fn load_handoff(
    conn: &Connection,
    project_id: &str,
    handoff_id: &str,
) -> AppResult<GameHandoff> {
    let row = conn
        .query_row(
            "SELECT h.id, h.project_id, h.object_id, h.object_revision,
                    h.design_version_id, h.task_item_id, h.target_agent_id, h.status,
                    h.summary, h.goals_json, h.non_goals_json, h.allowed_scope_json,
                    h.authorized_ref_ids_json, h.acceptance_criteria_json,
                    h.forbidden_actions_json, h.context_budget, h.context_snapshot_json,
                    h.request_id, h.created_by, h.revision, h.cancelled_at, h.cancel_reason,
                    h.created_at, h.updated_at,
                    o.name, o.object_type, o.revision, o.lifecycle_status
             FROM game_handoffs h
             JOIN game_content_objects o
               ON o.id = h.object_id AND o.project_id = h.project_id
             WHERE h.id = ?1 AND h.project_id = ?2",
            params![handoff_id, project_id],
            |r| {
                let design_version_id: Option<String> = r.get(4)?;
                let task_item_id: Option<String> = r.get(5)?;
                Ok((
                    GameHandoff {
                        id: r.get(0)?,
                        project_id: r.get(1)?,
                        object_id: r.get(2)?,
                        object_revision: r.get(3)?,
                        design_version_id,
                        task_item_id,
                        target_agent_id: r.get(6)?,
                        status: r.get(7)?,
                        summary: r.get(8)?,
                        goals: parse_list(&r.get::<_, String>(9)?),
                        non_goals: parse_list(&r.get::<_, String>(10)?),
                        allowed_scope: parse_list(&r.get::<_, String>(11)?),
                        authorized_refs: Vec::new(),
                        acceptance_criteria: parse_list(&r.get::<_, String>(13)?),
                        forbidden_actions: parse_list(&r.get::<_, String>(14)?),
                        context_budget: r.get(15)?,
                        context_snapshot: serde_json::from_str(&r.get::<_, String>(16)?)
                            .unwrap_or_else(|_| json!({})),
                        request_id: r.get(17)?,
                        created_by: r.get(18)?,
                        revision: r.get(19)?,
                        cancelled_at: r.get(20)?,
                        cancel_reason: r.get(21)?,
                        created_at: r.get(22)?,
                        updated_at: r.get(23)?,
                        object_name: r.get(24)?,
                        object_type: r.get(25)?,
                        object_current_revision: r.get(26)?,
                        object_archived: r.get::<_, String>(27)? == "archived",
                        object_revision_stale: false,
                        design_version_no: None,
                        task_title: None,
                        task_item_exists: false,
                        report_count: 0,
                        latest_report_id: None,
                        latest_report_result: None,
                        latest_verification_outcome: None,
                    },
                    r.get::<_, String>(12)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("交接不存在或不属于当前项目: {handoff_id}")))?;
    let (mut handoff, raw_ref_ids) = (row.0, row.1);
    handoff.object_revision_stale = handoff.object_current_revision != handoff.object_revision;
    handoff.authorized_refs = load_authorized_refs(
        conn,
        project_id,
        &handoff.object_id,
        &parse_ref_ids(&raw_ref_ids),
    )?;

    if let Some(task_id) = handoff.task_item_id.as_deref() {
        handoff.task_title = conn
            .query_row(
                "SELECT title FROM workspace_items WHERE id = ?1 AND project_id = ?2",
                params![task_id, project_id],
                |r| r.get(0),
            )
            .optional()?;
        handoff.task_item_exists = handoff.task_title.is_some();
    }
    if let Some(design_id) = handoff.design_version_id.as_deref() {
        handoff.design_version_no = conn
            .query_row(
                "SELECT version_no FROM game_design_versions
                 WHERE id = ?1 AND project_id = ?2 AND object_id = ?3",
                params![design_id, project_id, handoff.object_id],
                |r| r.get(0),
            )
            .optional()?;
    }

    let (report_count, latest_report_id, latest_result): (i64, Option<String>, Option<String>) =
        conn.query_row(
            "SELECT COUNT(*),
                    (SELECT id FROM game_delivery_reports
                     WHERE project_id = ?1 AND handoff_id = ?2
                     ORDER BY created_at DESC, id DESC LIMIT 1),
                    (SELECT result FROM game_delivery_reports
                     WHERE project_id = ?1 AND handoff_id = ?2
                     ORDER BY created_at DESC, id DESC LIMIT 1)
             FROM game_delivery_reports WHERE project_id = ?1 AND handoff_id = ?2",
            params![project_id, handoff_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
    handoff.report_count = report_count;
    handoff.latest_report_result = latest_result;
    if let Some(report_id) = latest_report_id.as_deref() {
        handoff.latest_verification_outcome = conn
            .query_row(
                "SELECT outcome FROM game_delivery_verifications
                 WHERE project_id = ?1 AND report_id = ?2",
                params![project_id, report_id],
                |r| r.get(0),
            )
            .optional()?;
        handoff.latest_report_id = Some(report_id.to_string());
    }
    Ok(handoff)
}

pub(super) fn load_report(
    conn: &Connection,
    project_id: &str,
    report_id: &str,
) -> AppResult<GameDeliveryReport> {
    conn.query_row(
        "SELECT r.id, r.project_id, r.handoff_id, r.object_id, r.base_object_revision,
                r.design_version_id, r.result, r.summary, r.completed_items_json,
                r.changed_files_json, r.commit_refs_json, r.test_commands_json,
                r.test_results_json, r.evidence_json, r.unverified_scope, r.deviations,
                r.risks, r.rollback_plan, r.submitted_by, r.source, r.request_id, r.created_at,
                v.id, v.outcome, v.note, v.verified_by, v.created_at
         FROM game_delivery_reports r
         LEFT JOIN game_delivery_verifications v
           ON v.report_id = r.id AND v.project_id = r.project_id
         WHERE r.id = ?1 AND r.project_id = ?2",
        params![report_id, project_id],
        |r| {
            Ok(GameDeliveryReport {
                id: r.get(0)?,
                project_id: r.get(1)?,
                handoff_id: r.get(2)?,
                object_id: r.get(3)?,
                base_object_revision: r.get(4)?,
                design_version_id: r.get(5)?,
                result: r.get(6)?,
                summary: r.get(7)?,
                completed_items: parse_list(&r.get::<_, String>(8)?),
                changed_files: parse_list(&r.get::<_, String>(9)?),
                commit_refs: parse_list(&r.get::<_, String>(10)?),
                test_commands: parse_list(&r.get::<_, String>(11)?),
                test_results: parse_list(&r.get::<_, String>(12)?),
                evidence: parse_list(&r.get::<_, String>(13)?),
                unverified_scope: r.get(14)?,
                deviations: r.get(15)?,
                risks: r.get(16)?,
                rollback_plan: r.get(17)?,
                submitted_by: r.get(18)?,
                source: r.get(19)?,
                request_id: r.get(20)?,
                created_at: r.get(21)?,
                verification_id: r.get(22)?,
                verification_outcome: r.get(23)?,
                verification_note: r.get(24)?,
                verified_by: r.get(25)?,
                verified_at: r.get(26)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("成果回执不存在: {report_id}")))
}

pub(super) fn load_verification(
    conn: &Connection,
    project_id: &str,
    verification_id: &str,
) -> AppResult<GameDeliveryVerification> {
    conn.query_row(
        "SELECT id, project_id, report_id, handoff_id, outcome, note, verified_by, request_id, created_at
         FROM game_delivery_verifications
         WHERE id = ?1 AND project_id = ?2",
        params![verification_id, project_id],
        |r| {
            Ok(GameDeliveryVerification {
                id: r.get(0)?,
                project_id: r.get(1)?,
                report_id: r.get(2)?,
                handoff_id: r.get(3)?,
                outcome: r.get(4)?,
                note: r.get(5)?,
                verified_by: r.get(6)?,
                request_id: r.get(7)?,
                created_at: r.get(8)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("核验记录不存在: {verification_id}")))
}

pub fn get_handoff_context_in_conn(
    conn: &Connection,
    project_id: &str,
    handoff_id: &str,
) -> AppResult<GameHandoff> {
    load_handoff(conn, project_id, handoff_id)
}

pub fn get_delivery_report_in_conn(
    conn: &Connection,
    project_id: &str,
    report_id: &str,
) -> AppResult<GameDeliveryReport> {
    load_report(conn, project_id, report_id)
}
