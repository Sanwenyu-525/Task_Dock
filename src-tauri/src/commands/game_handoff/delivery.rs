//! 成果回执追加与独立核验；只接受 reported 数据，核验只追加一次。
use rusqlite::{params, Connection, OptionalExtension};

use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::model::{
    clean_list, clean_optional, clean_required, now_iso, request_hash, validation,
    GameDeliveryCreateInput, GameDeliveryReport, GameDeliveryVerification, GameDeliveryVerifyInput,
    MAX_LIST_ITEMS, MAX_SUMMARY, MAX_TEXT,
};
use super::store::{load_design_meta, load_handoff, load_report, load_verification};

pub fn game_content_delivery_create_impl(
    db: &Db,
    input: GameDeliveryCreateInput,
) -> AppResult<GameDeliveryReport> {
    db.with_transaction(|conn| create_delivery_in_conn(conn, input))
}

pub fn create_delivery_in_conn(
    conn: &Connection,
    input: GameDeliveryCreateInput,
) -> AppResult<GameDeliveryReport> {
    let input = normalize_delivery_input(input)?;
    let report_hash = {
        let mut hash_input = input.clone();
        hash_input.expected_handoff_revision = 0;
        request_hash("game.delivery.create", &hash_input)?
    };
    let report_hash = report_hash.as_str();
    ensure_game_project(conn, &input.project_id, true)?;
    let handoff = load_handoff(conn, &input.project_id, &input.handoff_id)?;
    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT id, request_hash FROM game_delivery_reports
             WHERE project_id = ?1 AND request_id = ?2",
            params![input.project_id, input.request_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((id, hash)) = existing {
        if hash.as_str() != report_hash {
            return Err(AppError::Conflict(
                "同一 requestId 已用于不同的回执内容".into(),
            ));
        }
        return load_report(conn, &input.project_id, &id);
    }
    if !matches!(handoff.status.as_str(), "ready" | "rejected") {
        return Err(AppError::Conflict(match handoff.status.as_str() {
            "delivered" => "该交接已有待核验回执；请先完成核验或等待核验结果".into(),
            "verified" => "该交接已核验通过，不能追加回执".into(),
            "cancelled" => "该交接已取消".into(),
            _ => "交接状态不允许提交回执".into(),
        }));
    }
    if handoff.revision != input.expected_handoff_revision {
        return Err(AppError::Conflict(format!(
            "交接版本已变化（当前 revision={}，提交 {}）",
            handoff.revision, input.expected_handoff_revision
        )));
    }
    if handoff.object_archived {
        return Err(validation("对象已归档，不能提交回执"));
    }
    if handoff.object_current_revision != handoff.object_revision || handoff.object_revision_stale {
        return Err(AppError::Conflict(
            "对象在交接装配后已变化；旧交接不得继续回执，请重新装配".into(),
        ));
    }
    if let Some(design_id) = handoff.design_version_id.as_deref() {
        let design = load_design_meta(conn, &input.project_id, &handoff.object_id, design_id)?;
        if design.status != "approved" {
            return Err(AppError::Conflict("交接绑定的设计版本不再批准".into()));
        }
    }
    let now = now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO game_delivery_reports
           (id, project_id, handoff_id, object_id, base_object_revision, design_version_id,
            result, summary, completed_items_json, changed_files_json, commit_refs_json,
            test_commands_json, test_results_json, evidence_json, unverified_scope,
            deviations, risks, rollback_plan, submitted_by, source, request_id, request_hash,
            created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,'reported',?20,?21,?22)",
        params![
            id,
            input.project_id,
            handoff.id,
            handoff.object_id,
            handoff.object_revision,
            handoff.design_version_id,
            input.result,
            input.summary,
            serde_json::to_string(&input.completed_items)?,
            serde_json::to_string(&input.changed_files)?,
            serde_json::to_string(&input.commit_refs)?,
            serde_json::to_string(&input.test_commands)?,
            serde_json::to_string(&input.test_results)?,
            serde_json::to_string(&input.evidence)?,
            input.unverified_scope,
            input.deviations,
            input.risks,
            input.rollback_plan,
            input.submitted_by,
            input.request_id,
            report_hash,
            now,
        ],
    )?;
    let next_revision = handoff.revision + 1;
    conn.execute(
        "UPDATE game_handoffs
         SET status = 'delivered', revision = ?1, updated_at = ?2
         WHERE id = ?3 AND project_id = ?4 AND revision = ?5",
        params![
            next_revision,
            now,
            handoff.id,
            handoff.project_id,
            handoff.revision
        ],
    )?;
    load_report(conn, &handoff.project_id, &id)
}

fn normalize_delivery_input(
    mut input: GameDeliveryCreateInput,
) -> AppResult<GameDeliveryCreateInput> {
    input.project_id = input.project_id.trim().to_string();
    input.handoff_id = input.handoff_id.trim().to_string();
    input.request_id = clean_required(&input.request_id, "requestId", 128)?;
    input.summary = clean_required(&input.summary, "回执摘要", MAX_SUMMARY)?;
    input.submitted_by = clean_required(&input.submitted_by, "提交人", 120)?;
    input.result = input.result.trim().to_string();
    if !matches!(
        input.result.as_str(),
        "completed" | "partial" | "blocked" | "failed"
    ) {
        return Err(validation(
            "回执结果必须是 completed/partial/blocked/failed",
        ));
    }
    input.completed_items = clean_list(&input.completed_items, "完成项", MAX_LIST_ITEMS)?;
    input.changed_files = clean_list(&input.changed_files, "变更文件", MAX_LIST_ITEMS)?;
    input.commit_refs = clean_list(&input.commit_refs, "提交引用", MAX_LIST_ITEMS)?;
    input.test_commands = clean_list(&input.test_commands, "测试命令", MAX_LIST_ITEMS)?;
    input.test_results = clean_list(&input.test_results, "测试结果", MAX_LIST_ITEMS)?;
    input.evidence = clean_list(&input.evidence, "证据引用", MAX_LIST_ITEMS)?;
    input.unverified_scope = clean_optional(Some(&input.unverified_scope), "未验证范围", MAX_TEXT)?;
    input.deviations = clean_optional(Some(&input.deviations), "偏差", MAX_TEXT)?;
    input.risks = clean_optional(Some(&input.risks), "剩余风险", MAX_TEXT)?;
    input.rollback_plan = clean_optional(Some(&input.rollback_plan), "回滚说明", MAX_TEXT)?;
    if input.test_commands.len() != input.test_results.len() && !input.test_results.is_empty() {
        return Err(validation(
            "测试命令与测试结果条数不一致；请按命令逐条记录结果",
        ));
    }
    if input.result == "completed" && input.unverified_scope.is_empty() {
        // 未验证范围必须明确写「无」或具体范围，不能用空字符串伪装全部已验证。
        return Err(validation(
            "completed 回执必须填写未验证范围（没有则填“无”）",
        ));
    }
    Ok(input)
}

pub fn game_content_delivery_verify_impl(
    db: &Db,
    input: GameDeliveryVerifyInput,
) -> AppResult<GameDeliveryVerification> {
    let project_id = input.project_id.trim().to_string();
    let report_id = input.report_id.trim().to_string();
    let request_id = clean_required(&input.request_id, "requestId", 128)?;
    let note = clean_required(&input.note, "核验说明", MAX_TEXT)?;
    let verified_by = clean_required(&input.verified_by, "核验人", 120)?;
    let outcome = input.outcome.trim().to_string();
    if !matches!(outcome.as_str(), "verified" | "rejected") {
        return Err(validation("核验结论必须是 verified/rejected"));
    }
    let mut normalized = input.clone();
    normalized.project_id = project_id.clone();
    normalized.report_id = report_id.clone();
    normalized.request_id = request_id.clone();
    normalized.note = note.clone();
    normalized.verified_by = verified_by.clone();
    normalized.outcome = outcome.clone();
    normalized.expected_handoff_revision = 0;
    let verify_hash = request_hash("game.delivery.verify", &normalized)?;

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let existing: Option<(String, String)> = conn
            .query_row(
                "SELECT id, request_hash FROM game_delivery_verifications
                 WHERE project_id = ?1 AND request_id = ?2",
                params![project_id, request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, hash)) = existing {
            if hash != verify_hash {
                return Err(AppError::Conflict(
                    "同一 requestId 已用于不同的核验内容".into(),
                ));
            }
            return load_verification(conn, &project_id, &id);
        }

        let report = load_report(conn, &project_id, &report_id)?;
        if report.verification_id.is_some() {
            return Err(AppError::Conflict("该回执已完成核验，不能重复核验".into()));
        }
        let handoff = load_handoff(conn, &project_id, &report.handoff_id)?;
        if handoff.status != "delivered" {
            return Err(AppError::Conflict(format!(
                "交接状态为 {}，当前没有待核验回执",
                handoff.status
            )));
        }
        if handoff.revision != input.expected_handoff_revision {
            return Err(AppError::Conflict(format!(
                "交接版本已变化（当前 revision={}，提交 {}）",
                handoff.revision, input.expected_handoff_revision
            )));
        }
        if handoff.object_current_revision != handoff.object_revision
            || handoff.object_revision_stale
        {
            return Err(AppError::Conflict(
                "对象在回执提交后已变化；请重新装配交接后再核验".into(),
            ));
        }
        if report.submitted_by.eq_ignore_ascii_case(&verified_by) {
            return Err(validation("独立核验人不能与回执提交人相同"));
        }
        let now = now_iso();
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO game_delivery_verifications
               (id, project_id, report_id, handoff_id, outcome, note, verified_by,
                request_id, request_hash, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                id,
                project_id,
                report_id,
                handoff.id,
                outcome,
                note,
                verified_by,
                request_id,
                verify_hash,
                now,
            ],
        )?;
        let next_revision = handoff.revision + 1;
        conn.execute(
            "UPDATE game_handoffs
             SET status = ?1, revision = ?2, updated_at = ?3
             WHERE id = ?4 AND project_id = ?5 AND revision = ?6",
            params![
                outcome,
                next_revision,
                now,
                handoff.id,
                handoff.project_id,
                handoff.revision
            ],
        )?;
        load_verification(conn, &project_id, &id)
    })
}
