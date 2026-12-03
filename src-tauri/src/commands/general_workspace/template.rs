//! 模板应用。

use super::*;

// ── 模板应用（D1）───────────────────────────────────────────────────────

/// 一次性批量创建事项与里程碑；同一事务内完成，任一步失败整体回滚。
/// 幂等：项目已有任何事项或里程碑时不再重复写入，返回 `applied = false`。
pub fn general_apply_template_impl(
    db: &Db,
    project_id: String,
    template_id: String,
    stages: Vec<TemplateStageInput>,
) -> AppResult<GeneralApplyTemplateResult> {
    let project_id = project_id.trim().to_string();
    let template_id = template_id.trim().to_string();
    if template_id.is_empty() || template_id.chars().count() > MAX_REF_ID_CHARS {
        return Err(AppError::Validation("模板 ID 非法".into()));
    }
    if stages.len() > MAX_STAGES {
        return Err(AppError::Validation("模板阶段数量非法".into()));
    }
    // 空白模板：不预置事项与里程碑，直接返回不初始化。
    if stages.is_empty() {
        return Ok(GeneralApplyTemplateResult {
            applied: false,
            items_created: 0,
            milestones_created: 0,
            reason: Some("空白项目不预置事项与里程碑".into()),
        });
    }
    let mut total_items = 0usize;
    let mut total_milestones = 0usize;
    for stage in &stages {
        validate_text(&stage.title, "阶段名称", MAX_STAGE_CHARS, false)?;
        if stage.items.len() > MAX_TEMPLATE_ITEMS {
            return Err(AppError::Validation("模板事项数量超出上限".into()));
        }
        for item in &stage.items {
            validate_text(item, "事项标题", MAX_TITLE_CHARS, false)?;
        }
        if let Some(milestone) = &stage.milestone {
            validate_text(&milestone.title, "里程碑名称", MAX_TITLE_CHARS, false)?;
        }
        total_items += stage.items.len();
        total_milestones += usize::from(stage.milestone.is_some());
    }
    if total_items > MAX_TEMPLATE_ITEMS {
        return Err(AppError::Validation("模板事项总数超出上限".into()));
    }
    if total_milestones > MAX_TEMPLATE_MILESTONES {
        return Err(AppError::Validation("模板里程碑总数超出上限".into()));
    }

    // 幂等计数与批量写入放在同一写事务内：检查与插入都在写连接持锁期间完成，
    // 避免「读连接计数通过 → 另一写入者先落库 → 本事务再插入」的竞态导致重复初始化。
    enum ApplyOutcome {
        Skipped,
        Applied { items: i64, milestones: i64 },
    }

    let outcome = db.with_transaction(|conn| {
        ensure_general_project(conn, &project_id, true)?;
        let existing: i64 = {
            let items: i64 = conn.query_row(
                "SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1",
                params![project_id],
                |r| r.get(0),
            )?;
            let milestones: i64 = conn.query_row(
                "SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1",
                params![project_id],
                |r| r.get(0),
            )?;
            items + milestones
        };
        if existing > 0 {
            return Ok(ApplyOutcome::Skipped);
        }

        let mut items_created = 0i64;
        let mut milestones_created = 0i64;
        let now = now_iso();
        for (stage_index, stage) in stages.iter().enumerate() {
            let mut stage_item_ids: Vec<String> = Vec::new();
            for (item_index, item_title) in stage.items.iter().enumerate() {
                let item_id = uuid::Uuid::new_v4().to_string();
                let metadata = serde_json::json!({ "generalTemplate": template_id }).to_string();
                // sort_order 按阶段全局编号（阶段序号 × 100 + 阶段内序号），
                // 使共享事项列表「ORDER BY sort_order」按模板阶段顺序成段返回，
                // 避免同 created_at 下各阶段首事项交错打乱阶段顺序。
                let sort_order = stage_index as i64 * 100 + item_index as i64;
                conn.execute(
                    "INSERT INTO workspace_items
                     (id, project_id, parent_id, title, stage, status, sort_order,
                      metadata_json, created_at, updated_at)
                     VALUES (?1, ?2, NULL, ?3, ?4, 'todo', ?5, ?6, ?7, ?7)",
                    params![
                        item_id,
                        project_id,
                        item_title.trim(),
                        stage.title.trim(),
                        sort_order,
                        metadata,
                        now
                    ],
                )?;
                stage_item_ids.push(item_id);
                items_created += 1;
            }
            if let Some(milestone) = &stage.milestone {
                let milestone_id = uuid::Uuid::new_v4().to_string();
                let note = milestone.note.clone().unwrap_or_default();
                conn.execute(
                    "INSERT INTO general_milestones
                     (id, project_id, title, target_date, status, note, sort_order,
                      linked_item_id, linked_task_id, created_at, updated_at)
                     VALUES (?1, ?2, ?3, NULL, 'open', ?4, ?5, ?6, NULL, ?7, ?7)",
                    params![
                        milestone_id,
                        project_id,
                        milestone.title.trim(),
                        note.trim(),
                        stage_index as i64,
                        stage_item_ids.first().cloned(),
                        now
                    ],
                )?;
                milestones_created += 1;
            }
        }
        Ok(ApplyOutcome::Applied {
            items: items_created,
            milestones: milestones_created,
        })
    })?;

    match outcome {
        ApplyOutcome::Skipped => Ok(GeneralApplyTemplateResult {
            applied: false,
            items_created: 0,
            milestones_created: 0,
            reason: Some("项目已有事项或里程碑，模板未重复应用".into()),
        }),
        ApplyOutcome::Applied { items, milestones } => Ok(GeneralApplyTemplateResult {
            applied: true,
            items_created: items,
            milestones_created: milestones,
            reason: None,
        }),
    }
}
