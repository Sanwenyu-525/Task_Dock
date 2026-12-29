use super::projects::require_plan_content_writable;
use super::*;

pub fn add_step_impl(
    db: &Db,
    feature_id: String,
    title: String,
    expected_revision: Option<i64>,
) -> AppResult<PlanningFeature> {
    db.with_transaction(|conn| add_step_tx(conn, feature_id, title, expected_revision))
}

/// 更新步骤（改标题 / 勾选完成 / 重开）。
/// 勾选与重开在同一事务写入 step_done 历史并同步功能 updated_at。
pub fn update_step_tx(
    conn: &Connection,
    id: String,
    patch: StepPatch,
) -> AppResult<PlanningFeature> {
    let title = match &patch.title {
        Some(t) => Some(check_name(t, "步骤", 200)?),
        None => None,
    };
    let now = now_iso();
    let current: (String, String, i64, Option<String>) = conn
        .query_row(
            "SELECT s.feature_id, s.title, s.done, s.completed_at FROM planning_feature_steps s WHERE s.id = ?1",
            rusqlite::params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::Validation(format!("步骤不存在: {}", id)))?;
    let (feature_id, old_title, old_done, cur_completed_at) = current;
    let project_id: String = conn
        .query_row(
            "SELECT project_id FROM planning_features WHERE id = ?1",
            rusqlite::params![feature_id],
            |r| r.get(0),
        )
        .map_err(AppError::from)?;
    require_plan_content_writable(conn, &project_id, "功能和步骤")?;
    crate::project_hub::service::check_expected_revision_tx(
        conn,
        "planning_features",
        &feature_id,
        patch.expected_revision,
    )?;

    let new_title = title.clone().unwrap_or_else(|| old_title.clone());
    let new_done = patch.done.unwrap_or(old_done != 0);
    let done_changed = new_done != (old_done != 0);
    let completed_at = if done_changed {
        if new_done {
            Some(now.clone())
        } else {
            None
        }
    } else {
        cur_completed_at
    };

    conn.execute(
        "UPDATE planning_feature_steps SET title = COALESCE(?1, title), done = ?2, completed_at = ?3, updated_at = ?4
         WHERE id = ?5",
        rusqlite::params![title, new_done as i64, completed_at, now, id],
    )
    .map_err(AppError::from)?;

    // 勾选状态实际变化才记录事件，避免重复点击刷历史
    if done_changed {
        let message = if new_done {
            format!("完成步骤「{}」", new_title)
        } else {
            format!("重开步骤「{}」", new_title)
        };
        record_step_event_tx(conn, &project_id, &feature_id, &message)?;
    }
    // 步骤变化同步功能 revision 与 updated_at（卡片「最近更新」以此为准）
    conn.execute(
        "UPDATE planning_features SET revision = revision + 1, updated_at = ?1 WHERE id = ?2",
        rusqlite::params![now, feature_id],
    )
    .map_err(AppError::from)?;
    load_feature_tx(conn, &feature_id)
}

pub fn update_step_impl(db: &Db, id: String, patch: StepPatch) -> AppResult<PlanningFeature> {
    db.with_transaction(|conn| update_step_tx(conn, id, patch))
}

pub fn delete_step_impl(db: &Db, id: String) -> AppResult<PlanningFeature> {
    let now = now_iso();
    db.with_transaction(|conn| {
        let (feature_id, project_id): (String, String) = conn
            .query_row(
                "SELECT s.feature_id, f.project_id FROM planning_feature_steps s
                 JOIN planning_features f ON f.id = s.feature_id WHERE s.id = ?1",
                rusqlite::params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::Validation(format!("步骤不存在: {}", id)))?;
        require_plan_content_writable(conn, &project_id, "功能和步骤")?;
        conn.execute(
            "DELETE FROM planning_feature_steps WHERE id = ?1",
            rusqlite::params![id],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "UPDATE planning_features SET revision = revision + 1, updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, feature_id],
        )
        .map_err(AppError::from)?;
        load_feature_tx(conn, &feature_id)
    })
}

/// 步骤排序：同一事务内验证并保存该功能全部步骤的唯一排列。
pub fn reorder_steps_impl(
    db: &Db,
    feature_id: String,
    ids: Vec<String>,
) -> AppResult<PlanningFeature> {
    db.with_transaction(|conn| {
        let current = load_feature_tx(conn, &feature_id)?;
        require_plan_content_writable(conn, &current.project_id, "功能和步骤")?;
        let mut remaining: std::collections::HashSet<_> =
            current.steps.iter().map(|step| step.id.as_str()).collect();
        for id in &ids {
            if !remaining.remove(id.as_str()) {
                return Err(AppError::Validation(format!(
                    "步骤重复、不存在或不属于该功能: {id}"
                )));
            }
        }
        if !remaining.is_empty() {
            return Err(AppError::Conflict("步骤清单已变化或不完整，请刷新后重试".into()));
        }
        // A truly unchanged order is not a content write. Equal IDs alone are
        // insufficient when historical sort values need normalizing after deletes.
        if current.steps.iter().zip(&ids).enumerate().all(|(i, (step, id))| {
            step.id.as_str() == id.as_str() && step.sort_order == i as i64
        }) {
            return Ok(current);
        }
        let now = now_iso();
        for (i, id) in ids.iter().enumerate() {
            conn.execute(
                "UPDATE planning_feature_steps SET sort_order = ?1, updated_at = ?3
                 WHERE id = ?2 AND feature_id = ?4",
                rusqlite::params![i as i64, id, now, feature_id],
            )?;
        }
        conn.execute(
            "UPDATE planning_features SET revision = revision + 1, updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, feature_id],
        )?;
        load_feature_tx(conn, &feature_id)
    })
}

pub fn list_milestones_impl(db: &Db, project_id: String) -> AppResult<Vec<PlanningMilestone>> {
    db.with_read(|conn| {
        if !project_exists(conn, &project_id)? {
            return Err(AppError::Validation(format!("项目不存在: {}", project_id)));
        }
        let sql = format!(
            "{} WHERE ms.project_id = ?1 ORDER BY ms.sort_order, ms.created_at",
            MILESTONE_SELECT
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params![project_id], row_to_milestone)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(AppError::from)?);
        }
        Ok(out)
    })
}
