//! 批准版本恢复与版本快照比较。

use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::design_types::{
    GameContentDesignCompare, GameContentDesignRestoreInput, GameContentDesignRestoreResult,
};
use super::design_versions::{design_version_by_id, insert_design_version};
use super::object_queries::{ensure_object_linkable, load_object};
use super::object_save::save_in_conn;
use super::object_types::{
    GameContentFields, GameContentFieldsInput, GameContentParameterInput, GameContentSaveInput,
};

fn fields_to_input_for_type(
    fields: &GameContentFields,
    object_type: &str,
) -> GameContentFieldsInput {
    let mut input = GameContentFieldsInput::default();
    match object_type {
        "system" => {
            input.goal = Some(fields.goal.clone());
            input.experience = Some(fields.experience.clone());
            input.rules = Some(fields.rules.clone());
            input.dependencies = Some(fields.dependencies.clone());
        }
        "mechanic" => {
            input.purpose = Some(fields.purpose.clone());
            input.triggers = Some(fields.triggers.clone());
            input.preconditions = Some(fields.preconditions.clone());
            input.state_rules = Some(fields.state_rules.clone());
            input.parameters = Some(fields.parameters.clone());
            input.failure_cases = Some(fields.failure_cases.clone());
        }
        "level" => {
            input.objective = Some(fields.objective.clone());
            input.flow = Some(fields.flow.clone());
            input.entry_exit = Some(fields.entry_exit.clone());
            input.gates = Some(fields.gates.clone());
            input.rewards = Some(fields.rewards.clone());
        }
        "character" => {
            input.character_role = Some(fields.character_role.clone());
            input.character_motivation = Some(fields.character_motivation.clone());
            input.character_background = Some(fields.character_background.clone());
        }
        _ => {}
    }
    input
}

pub fn game_content_design_version_restore_impl(
    db: &Db,
    input: GameContentDesignRestoreInput,
) -> AppResult<GameContentDesignRestoreResult> {
    db.with_transaction(|conn| {
        let id = input.id.trim().to_string();
        if id.is_empty() {
            return Err(AppError::Validation("设计版本 ID 不能为空".into()));
        }
        let source = design_version_by_id(conn, &id)?
            .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {id}")))?;
        ensure_game_project(conn, &source.project_id, true)?;
        ensure_object_linkable(conn, &source.project_id, &source.object_id)?;
        let current = load_object(conn, &source.project_id, &source.object_id)?
            .ok_or_else(|| AppError::NotFound("内容对象不存在".into()))?;
        if let Some(expected) = input.expected_revision {
            if expected != current.revision {
                return Err(AppError::Conflict(format!(
                    "对象已被修改（当前 revision {}，提交 revision {expected}），请刷新后再恢复",
                    current.revision
                )));
            }
        }
        if source.content.object_type != current.object_type {
            return Err(AppError::Validation(
                "快照对象类型与当前对象不一致，拒绝恢复".into(),
            ));
        }
        let parameter_rows = if current.object_type == "mechanic" {
            source
                .content
                .parameters
                .iter()
                .map(|row| GameContentParameterInput {
                    key: row.key.clone(),
                    display_name: row.display_name.clone(),
                    value_type: row.value_type.clone(),
                    unit: Some(row.unit.clone()),
                    default_value: row.default_value.clone(),
                    min_value: Some(row.min_value.clone()),
                    max_value: Some(row.max_value.clone()),
                    formula: Some(row.formula.clone()),
                    design_reason: Some(row.design_reason.clone()),
                    verification_criteria: Some(row.verification_criteria.clone()),
                    sort_order: Some(row.sort_order),
                })
                .collect()
        } else {
            Vec::new()
        };
        let saved = save_in_conn(
            conn,
            GameContentSaveInput {
                project_id: source.project_id.clone(),
                id: Some(current.id.clone()),
                object_type: current.object_type.clone(),
                name: current.name.clone(),
                slug: Some(current.slug.clone()),
                summary: Some(source.content.summary.clone()),
                parent_object_id: current.parent_object_id.clone(),
                lifecycle_status: Some(current.lifecycle_status.clone()),
                design_status: Some("draft".into()),
                implementation_status: None,
                verification_status: None,
                sort_order: Some(current.sort_order),
                expected_revision: Some(current.revision),
                fields: fields_to_input_for_type(&source.content.fields, &current.object_type),
                parameter_rows: Some(parameter_rows),
            },
        )?;
        let version = insert_design_version(
            conn,
            &source.project_id,
            &source.object_id,
            Some(&source.id),
            &format!("从 v{} 恢复生成的新草案", source.version_no),
            "",
            "draft",
        )?;
        Ok(GameContentDesignRestoreResult {
            version,
            object: saved,
        })
    })
}

pub fn game_content_design_version_compare_impl(
    db: &Db,
    left_id: &str,
    right_id: &str,
) -> AppResult<GameContentDesignCompare> {
    let left_id = left_id.trim().to_string();
    let right_id = right_id.trim().to_string();
    if left_id.is_empty() || right_id.is_empty() {
        return Err(AppError::Validation("对比版本 ID 不能为空".into()));
    }
    if left_id == right_id {
        return Err(AppError::Validation(
            "请选择两个不同的设计版本进行对比".into(),
        ));
    }
    db.with_read(|conn| {
        let left = design_version_by_id(conn, &left_id)?
            .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {left_id}")))?;
        let right = design_version_by_id(conn, &right_id)?
            .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {right_id}")))?;
        if left.project_id != right.project_id || left.object_id != right.object_id {
            return Err(AppError::Validation(
                "只能对比同一项目、同一对象的设计版本".into(),
            ));
        }
        Ok(GameContentDesignCompare { left, right })
    })
}
