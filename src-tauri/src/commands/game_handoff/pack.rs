//! 交接包装配、列表、取消与上下文快照；只读对象/设计/任务现状，不执行外部动作。
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::model::{
    clean_list, clean_optional, clean_required, now_iso, request_hash, validation, DesignMeta,
    GameHandoff, GameHandoffAuthorizedRef, GameHandoffCancelInput, GameHandoffCreateInput,
    GameHandoffOverview, ObjectMeta, TaskMeta, MAX_LIST_ITEMS, MAX_REPORTS, MAX_SUMMARY, MAX_TEXT,
};
use super::store::{
    load_authorized_refs, load_design_meta, load_handoff, load_object_meta, load_report,
    load_task_meta, load_verification, require_writable_object,
};

pub fn game_content_handoff_overview_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameHandoffOverview> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(validation("项目 ID 和对象 ID 不能为空"));
    }
    let limit = limit.unwrap_or(50).clamp(1, 200);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        load_object_meta(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_handoffs WHERE project_id = ?1 AND object_id = ?2",
            params![project_id, object_id],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT id FROM game_handoffs
             WHERE project_id = ?1 AND object_id = ?2
             ORDER BY created_at DESC, id DESC LIMIT ?3 OFFSET ?4",
        )?;
        let ids = stmt
            .query_map(params![project_id, object_id, limit, offset], |r| {
                r.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut handoffs = Vec::with_capacity(ids.len());
        for id in ids {
            handoffs.push(load_handoff(conn, &project_id, &id)?);
        }

        let mut stmt = conn.prepare(
            "SELECT r.id FROM game_delivery_reports r
             WHERE r.project_id = ?1 AND r.object_id = ?2
             ORDER BY r.created_at DESC, r.id DESC LIMIT ?3",
        )?;
        let report_ids = stmt
            .query_map(params![project_id, object_id, MAX_REPORTS], |r| {
                r.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut reports = Vec::with_capacity(report_ids.len());
        for id in report_ids {
            reports.push(load_report(conn, &project_id, &id)?);
        }

        let mut stmt = conn.prepare(
            "SELECT v.id FROM game_delivery_verifications v
             JOIN game_delivery_reports r
               ON r.id = v.report_id AND r.project_id = v.project_id
             WHERE v.project_id = ?1 AND r.object_id = ?2
             ORDER BY v.created_at DESC, v.id DESC LIMIT ?3",
        )?;
        let verification_ids = stmt
            .query_map(params![project_id, object_id, MAX_REPORTS], |r| {
                r.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut verifications = Vec::with_capacity(verification_ids.len());
        for id in verification_ids {
            verifications.push(load_verification(conn, &project_id, &id)?);
        }

        Ok(GameHandoffOverview {
            handoffs,
            reports,
            verifications,
            total,
            offset,
            limit,
        })
    })
}

pub fn game_content_handoff_create_impl(
    db: &Db,
    input: GameHandoffCreateInput,
) -> AppResult<GameHandoff> {
    let project_id = input.project_id.trim().to_string();
    let object_id = input.object_id.trim().to_string();
    let task_item_id = input.task_item_id.trim().to_string();
    let summary = clean_required(&input.summary, "交接摘要", MAX_SUMMARY)?;
    let request_id = clean_required(&input.request_id, "requestId", 128)?;
    if project_id.is_empty() || object_id.is_empty() || task_item_id.is_empty() {
        return Err(validation("项目、对象与交接任务不能为空"));
    }
    if input.object_revision < 1 {
        return Err(validation("对象 revision 非法"));
    }
    let goals = clean_list(&input.goals, "目标", MAX_LIST_ITEMS)?;
    let non_goals = clean_list(&input.non_goals, "非目标", MAX_LIST_ITEMS)?;
    let allowed_scope = clean_list(&input.allowed_scope, "允许修改范围", MAX_LIST_ITEMS)?;
    let acceptance_criteria = clean_list(&input.acceptance_criteria, "验收标准", MAX_LIST_ITEMS)?;
    let forbidden_actions = clean_list(&input.forbidden_actions, "禁止操作", MAX_LIST_ITEMS)?;
    if acceptance_criteria.is_empty() {
        return Err(validation("交接必须至少包含 1 条验收标准"));
    }
    let target_agent_id = clean_optional(input.target_agent_id.as_deref(), "目标 Agent", 120)?;
    let created_by = clean_optional(input.created_by.as_deref(), "创建人", 120)?;
    let created_by = if created_by.is_empty() {
        "local".to_string()
    } else {
        created_by
    };
    let context_budget = input.context_budget.unwrap_or(8000);
    if !(1000..=30000).contains(&context_budget) {
        return Err(validation("上下文预算必须在 1000–30000 之间"));
    }
    let design_version_id = input
        .design_version_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let request_hash = {
        // 并发令牌不参与幂等指纹：重试时客户端可能已刷新 revision，同一 requestId 仍应重放原结果。
        let mut hash_input = input.clone();
        hash_input.object_revision = 0;
        request_hash("game.handoff.create", &hash_input)?
    };

    let handoff = db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let object = load_object_meta(conn, &project_id, &object_id)?;
        require_writable_object(&object)?;
        if object.revision != input.object_revision {
            return Err(AppError::Conflict(format!(
                "对象已更新（当前 revision={}，提交 {}），请刷新后重新装配交接",
                object.revision, input.object_revision
            )));
        }
        let task = load_task_meta(conn, &project_id, &task_item_id)?;
        if task.status == "archived" {
            return Err(validation("交接任务已归档，请选择未归档事项"));
        }
        let design = match design_version_id.as_deref() {
            Some(id) => {
                let design = load_design_meta(conn, &project_id, &object_id, id)?;
                if design.status != "approved" {
                    return Err(validation("交接只能绑定已批准设计版本"));
                }
                Some(design)
            }
            None => None,
        };
        let refs = load_authorized_refs(conn, &project_id, &object_id, &input.authorized_ref_ids)?;

        let existing: Option<(String, String)> = conn
            .query_row(
                "SELECT id, request_hash FROM game_handoffs
                 WHERE project_id = ?1 AND request_id = ?2",
                params![project_id, request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, hash)) = existing {
            if hash != request_hash {
                return Err(AppError::Conflict(
                    "同一 requestId 已用于不同的交接内容".into(),
                ));
            }
            return load_handoff(conn, &project_id, &id);
        }

        let context = build_context_snapshot(
            conn,
            &project_id,
            &object,
            &object_id,
            &task,
            &task_item_id,
            design.as_ref(),
            design_version_id.as_deref(),
            &refs,
            context_budget,
        )?;
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_handoffs
               (id, project_id, object_id, object_revision, design_version_id, task_item_id,
                target_agent_id, status, summary, goals_json, non_goals_json, allowed_scope_json,
                authorized_ref_ids_json, acceptance_criteria_json, forbidden_actions_json,
                context_budget, context_snapshot_json, request_id, request_hash, created_by,
                revision, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,'ready',?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,1,?20,?20)",
            params![
                id,
                project_id,
                object_id,
                object.revision,
                design_version_id,
                task_item_id,
                target_agent_id,
                summary,
                serde_json::to_string(&goals)?,
                serde_json::to_string(&non_goals)?,
                serde_json::to_string(&allowed_scope)?,
                serde_json::to_string(&input.authorized_ref_ids)?,
                serde_json::to_string(&acceptance_criteria)?,
                serde_json::to_string(&forbidden_actions)?,
                context_budget,
                serde_json::to_string(&context)?,
                request_id,
                request_hash,
                created_by,
                now,
            ],
        )?;
        load_handoff(conn, &project_id, &id)
    })?;
    Ok(handoff)
}

pub fn game_content_handoff_cancel_impl(
    db: &Db,
    input: GameHandoffCancelInput,
) -> AppResult<GameHandoff> {
    let project_id = input.project_id.trim().to_string();
    let handoff_id = input.handoff_id.trim().to_string();
    let reason = clean_required(&input.reason, "取消原因", MAX_TEXT)?;
    if project_id.is_empty() || handoff_id.is_empty() {
        return Err(validation("项目 ID 和交接 ID 不能为空"));
    }
    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let handoff = load_handoff(conn, &project_id, &handoff_id)?;
        if handoff.status == "verified" {
            return Err(validation("已核验的交接不能取消"));
        }
        if handoff.status == "cancelled" {
            return Err(validation("交接已取消"));
        }
        if handoff.revision != input.expected_revision {
            return Err(AppError::Conflict(format!(
                "交接版本已变化（当前 revision={}，提交 {}）",
                handoff.revision, input.expected_revision
            )));
        }
        let now = now_iso();
        let next_revision = handoff.revision + 1;
        conn.execute(
            "UPDATE game_handoffs
             SET status = 'cancelled', cancelled_at = ?1, cancel_reason = ?2,
                 revision = ?3, updated_at = ?1
             WHERE id = ?4 AND project_id = ?5 AND revision = ?6",
            params![
                now,
                reason,
                next_revision,
                handoff_id,
                project_id,
                handoff.revision
            ],
        )?;
        load_handoff(conn, &project_id, &handoff_id)
    })
}

fn context_edges(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    limit: i64,
) -> AppResult<(Vec<Value>, i64)> {
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM game_content_edges
         WHERE project_id = ?1 AND (source_object_id = ?2 OR target_object_id = ?2)",
        params![project_id, object_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT e.relation_type,
                CASE WHEN e.source_object_id = ?2 THEN 'outgoing' ELSE 'incoming' END,
                CASE WHEN e.source_object_id = ?2 THEN e.target_object_id ELSE e.source_object_id END,
                o.name, o.object_type, o.lifecycle_status
         FROM game_content_edges e
         JOIN game_content_objects o
           ON o.id = CASE WHEN e.source_object_id = ?2 THEN e.target_object_id ELSE e.source_object_id END
          AND o.project_id = e.project_id
         WHERE e.project_id = ?1 AND (e.source_object_id = ?2 OR e.target_object_id = ?2)
         ORDER BY e.relation_type, o.name LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![project_id, object_id, limit], |r| {
        Ok(json!({
            "relationType": r.get::<_, String>(0)?,
            "direction": r.get::<_, String>(1)?,
            "objectId": r.get::<_, String>(2)?,
            "name": r.get::<_, String>(3)?,
            "objectType": r.get::<_, String>(4)?,
            "lifecycleStatus": r.get::<_, String>(5)?,
        }))
    })?;
    Ok((rows.collect::<Result<Vec<_>, _>>()?, total))
}

fn build_context_snapshot(
    conn: &Connection,
    project_id: &str,
    object: &ObjectMeta,
    object_id: &str,
    task: &TaskMeta,
    task_item_id: &str,
    design: Option<&DesignMeta>,
    design_version_id: Option<&str>,
    refs: &[GameHandoffAuthorizedRef],
    budget: i64,
) -> AppResult<Value> {
    let parent = object
        .parent_object_id
        .as_deref()
        .map(|parent_id| {
            conn.query_row(
                "SELECT id, name, object_type FROM game_content_objects
                 WHERE id = ?1 AND project_id = ?2",
                params![parent_id, project_id],
                |r| {
                    Ok(json!({
                        "objectId": r.get::<_, String>(0)?,
                        "name": r.get::<_, String>(1)?,
                        "objectType": r.get::<_, String>(2)?,
                    }))
                },
            )
            .optional()
        })
        .transpose()?
        .flatten();
    let facts = conn
        .query_row(
            "SELECT engine, engine_version, detection_method
             FROM game_project_facts WHERE project_id = ?1",
            [project_id],
            |r| {
                Ok(json!({
                    "engine": r.get::<_, String>(0)?,
                    "engineVersion": r.get::<_, String>(1)?,
                    "detectionMethod": r.get::<_, String>(2)?,
                }))
            },
        )
        .optional()?
        .unwrap_or_else(
            || json!({"engine":"unknown","engineVersion":"","detectionMethod":"unknown"}),
        );

    // 预算只裁剪一跳关系；对象/任务/设计版本等必需字段不静默截断。
    let relation_limit = ((budget / 500).clamp(4, 40)) as i64;
    let (edges, edge_total) = context_edges(conn, project_id, object_id, relation_limit)?;
    let test_case_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM game_test_cases WHERE project_id = ?1 AND object_id = ?2 AND status = 'active'",
        params![project_id, object_id],
        |r| r.get(0),
    )?;
    let impl_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM game_content_asset_links
         WHERE project_id = ?1 AND object_id = ?2 AND role LIKE 'impl:%'",
        params![project_id, object_id],
        |r| r.get(0),
    )?;

    Ok(json!({
        "generatedAt": now_iso(),
        "generator": "task-dock/game-handoff/v1",
        "trust": {
            "handoff": "user-assembled",
            "agentReport": "reported",
            "verification": "independent-human"
        },
        "project": {"projectId": project_id, "facts": facts},
        "object": {
            "objectId": object_id,
            "objectType": object.object_type,
            "name": object.name,
            "revision": object.revision,
            "lifecycleStatus": object.lifecycle,
            "summary": object.summary,
            "parent": parent,
        },
        "task": {
            "itemId": task_item_id,
            "title": task.title,
            "status": task.status,
            "stage": task.stage,
        },
        "designVersion": design.map(|d| json!({
            "designVersionId": design_version_id,
            "versionNo": d.version_no,
            "status": d.status,
            "summary": d.summary,
            "contentHash": d.content_hash,
        })),
        "authorizedRefs": refs,
        "relations": edges,
        "counts": {
            "relations": edge_total,
            "returnedRelations": edges.len(),
            "activeTestCases": test_case_count,
            "implementationRefs": impl_count,
        },
        "truncated": {
            "relations": edge_total > relation_limit as i64,
            "notes": if edge_total > relation_limit as i64 {
                vec!["一跳关系按上下文预算截断；如需更多关系请重新装配或分页读取".to_string()]
            } else {
                Vec::<String>::new()
            },
        },
        "constraints": {
            "noShell": true,
            "noEngineExecution": true,
            "noFileOpen": true,
            "pathsOnlyThroughAuthorizedRefs": true,
        },
    }))
}
