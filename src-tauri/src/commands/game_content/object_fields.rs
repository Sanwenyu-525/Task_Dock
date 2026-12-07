//! 按对象类型整理和持久化扩展字段。

use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};

use super::object_types::{GameContentFields, GameContentFieldsInput};
use super::policy::MAX_FIELD_CHARS;
use super::validation::clean_text;

fn assign_field(target: &mut String, value: Option<String>, field: &str) -> AppResult<()> {
    *target = clean_text(value, field, MAX_FIELD_CHARS, false)?;
    Ok(())
}

pub(super) fn fields_for_type(
    object_type: &str,
    input: &GameContentFieldsInput,
) -> AppResult<GameContentFields> {
    let mut fields = GameContentFields::default();

    // 先拒绝跨类型字段，避免前端错配后静默丢数据。
    let mismatch = match object_type {
        "system" => {
            input.purpose.is_some()
                || input.triggers.is_some()
                || input.preconditions.is_some()
                || input.state_rules.is_some()
                || input.parameters.is_some()
                || input.failure_cases.is_some()
                || input.objective.is_some()
                || input.flow.is_some()
                || input.entry_exit.is_some()
                || input.gates.is_some()
                || input.rewards.is_some()
        }
        "mechanic" => {
            input.goal.is_some()
                || input.experience.is_some()
                || input.rules.is_some()
                || input.dependencies.is_some()
                || input.objective.is_some()
                || input.flow.is_some()
                || input.entry_exit.is_some()
                || input.gates.is_some()
                || input.rewards.is_some()
        }
        "level" => {
            input.goal.is_some()
                || input.experience.is_some()
                || input.rules.is_some()
                || input.dependencies.is_some()
                || input.purpose.is_some()
                || input.triggers.is_some()
                || input.preconditions.is_some()
                || input.state_rules.is_some()
                || input.parameters.is_some()
                || input.failure_cases.is_some()
        }
        "character" => [
            &input.goal,
            &input.experience,
            &input.rules,
            &input.dependencies,
            &input.purpose,
            &input.triggers,
            &input.preconditions,
            &input.state_rules,
            &input.parameters,
            &input.failure_cases,
            &input.objective,
            &input.flow,
            &input.entry_exit,
            &input.gates,
            &input.rewards,
        ]
        .iter()
        .any(|field| field.is_some()),
        _ => false,
    };
    let has_character_fields = input.character_role.is_some()
        || input.character_motivation.is_some()
        || input.character_background.is_some();
    if mismatch || (object_type != "character" && has_character_fields) {
        return Err(AppError::Validation("提交的字段与对象类型不匹配".into()));
    }

    match object_type {
        "system" => {
            assign_field(&mut fields.goal, input.goal.clone(), "系统目标")?;
            assign_field(&mut fields.experience, input.experience.clone(), "玩家体验")?;
            assign_field(&mut fields.rules, input.rules.clone(), "规则集合")?;
            assign_field(
                &mut fields.dependencies,
                input.dependencies.clone(),
                "系统依赖",
            )?;
        }
        "mechanic" => {
            assign_field(&mut fields.purpose, input.purpose.clone(), "机制目的")?;
            assign_field(&mut fields.triggers, input.triggers.clone(), "触发条件")?;
            assign_field(
                &mut fields.preconditions,
                input.preconditions.clone(),
                "前置条件",
            )?;
            assign_field(
                &mut fields.state_rules,
                input.state_rules.clone(),
                "状态与规则",
            )?;
            assign_field(&mut fields.parameters, input.parameters.clone(), "数值参数")?;
            assign_field(
                &mut fields.failure_cases,
                input.failure_cases.clone(),
                "异常分支",
            )?;
        }
        "level" => {
            assign_field(&mut fields.objective, input.objective.clone(), "关卡目标")?;
            assign_field(&mut fields.flow, input.flow.clone(), "关卡流程")?;
            assign_field(
                &mut fields.entry_exit,
                input.entry_exit.clone(),
                "入口与出口",
            )?;
            assign_field(&mut fields.gates, input.gates.clone(), "门禁与阻塞")?;
            assign_field(&mut fields.rewards, input.rewards.clone(), "奖励")?;
        }
        "character" => {
            assign_field(
                &mut fields.character_role,
                input.character_role.clone(),
                "角色定位",
            )?;
            assign_field(
                &mut fields.character_motivation,
                input.character_motivation.clone(),
                "角色动机",
            )?;
            assign_field(
                &mut fields.character_background,
                input.character_background.clone(),
                "角色背景",
            )?;
        }
        _ => unreachable!("object_type 已由 clean_enum 校验"),
    }
    Ok(fields)
}

pub(super) fn upsert_fields(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    object_type: &str,
    fields: &GameContentFields,
    now: &str,
) -> AppResult<()> {
    match object_type {
        "system" => {
            conn.execute(
                "INSERT INTO game_systems
                 (object_id, project_id, goal, experience, rules, dependencies, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(object_id) DO UPDATE SET
                   project_id = excluded.project_id,
                   goal = excluded.goal,
                   experience = excluded.experience,
                   rules = excluded.rules,
                   dependencies = excluded.dependencies,
                   updated_at = excluded.updated_at",
                params![
                    object_id,
                    project_id,
                    fields.goal,
                    fields.experience,
                    fields.rules,
                    fields.dependencies,
                    now
                ],
            )?;
        }
        "mechanic" => {
            conn.execute(
                "INSERT INTO game_mechanics
                 (object_id, project_id, purpose, triggers, preconditions, state_rules,
                  parameters, failure_cases, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(object_id) DO UPDATE SET
                   project_id = excluded.project_id,
                   purpose = excluded.purpose,
                   triggers = excluded.triggers,
                   preconditions = excluded.preconditions,
                   state_rules = excluded.state_rules,
                   parameters = excluded.parameters,
                   failure_cases = excluded.failure_cases,
                   updated_at = excluded.updated_at",
                params![
                    object_id,
                    project_id,
                    fields.purpose,
                    fields.triggers,
                    fields.preconditions,
                    fields.state_rules,
                    fields.parameters,
                    fields.failure_cases,
                    now
                ],
            )?;
        }
        "level" => {
            conn.execute(
                "INSERT INTO game_levels
                 (object_id, project_id, objective, flow, entry_exit, gates, rewards, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(object_id) DO UPDATE SET
                   project_id = excluded.project_id,
                   objective = excluded.objective,
                   flow = excluded.flow,
                   entry_exit = excluded.entry_exit,
                   gates = excluded.gates,
                   rewards = excluded.rewards,
                   updated_at = excluded.updated_at",
                params![
                    object_id,
                    project_id,
                    fields.objective,
                    fields.flow,
                    fields.entry_exit,
                    fields.gates,
                    fields.rewards,
                    now
                ],
            )?;
        }
        "character" => {
            conn.execute(
                "INSERT INTO game_characters (object_id, project_id, role, motivation, background, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(object_id) DO UPDATE SET role = excluded.role,
                   motivation = excluded.motivation, background = excluded.background,
                   updated_at = excluded.updated_at",
                params![object_id, project_id, fields.character_role,
                    fields.character_motivation, fields.character_background, now],
            )?;
        }
        _ => {}
    }
    Ok(())
}
