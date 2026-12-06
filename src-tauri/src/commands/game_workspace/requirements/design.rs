use rusqlite::{params, Connection, OptionalExtension};

use super::targets::{field, invalidate, target};
use super::types::{GameRequirementLinkKind, GameRequirementTarget};
use crate::commands::game_content::GameContentDesignSnapshot;
use crate::error::AppResult;

pub(super) fn resolve(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<GameRequirementTarget>> {
    let sql = "SELECT v.object_id, v.version_no, v.status, v.approved_at, v.summary,
        v.content_json, v.content_hash, v.author, o.name
        FROM game_design_versions v LEFT JOIN game_content_objects o ON o.project_id = v.project_id AND o.id = v.object_id
        WHERE v.project_id = ?1 AND v.id = ?2";
    let result = conn
        .query_row(sql, params![project_id, id], |row| {
            let json: String = row.get(5)?;
            let snapshot = serde_json::from_str::<GameContentDesignSnapshot>(&json);
            let object_name: Option<String> = row.get(8)?;
            let number: i64 = row.get(1)?;
            let name = snapshot
                .as_ref()
                .map(|value| value.name.as_str())
                .unwrap_or("设计版本");
            let mut result = target(
                GameRequirementLinkKind::DesignVersion,
                id,
                format!("{name} · v{number}"),
                row.get(2)?,
            );
            result.object_id = Some(row.get(0)?);
            result.details = vec![
                field(
                    "设计对象 ID",
                    result.object_id.as_deref().unwrap_or_default(),
                ),
                field("当前对象名称", object_name.as_deref().unwrap_or("已删除")),
                field("版本号", number),
                field("批准时间", row.get::<_, String>(3)?),
                field("版本说明", row.get::<_, String>(4)?),
                field("内容哈希", row.get::<_, String>(6)?),
                field("编写人", row.get::<_, String>(7)?),
            ];
            if let Ok(snapshot) = snapshot {
                append_snapshot(&mut result, snapshot);
            } else {
                invalidate(&mut result, "设计快照无法读取");
            }
            if result.status != "approved" || object_name.is_none() {
                invalidate(&mut result, "设计版本尚未批准，或设计对象已删除");
            }
            Ok(result)
        })
        .optional()?;
    Ok(result)
}

fn append_snapshot(result: &mut GameRequirementTarget, snapshot: GameContentDesignSnapshot) {
    result.details.push(field("设计摘要", snapshot.summary));
    let fields = snapshot.fields;
    for (label, value) in [
        ("系统目标", fields.goal),
        ("玩家体验", fields.experience),
        ("规则", fields.rules),
        ("依赖", fields.dependencies),
        ("机制目的", fields.purpose),
        ("触发条件", fields.triggers),
        ("前置条件", fields.preconditions),
        ("状态规则", fields.state_rules),
        ("参数", fields.parameters),
        ("失败情况", fields.failure_cases),
        ("关卡目标", fields.objective),
        ("流程", fields.flow),
        ("入口与出口", fields.entry_exit),
        ("门禁", fields.gates),
        ("奖励", fields.rewards),
    ] {
        if !value.is_empty() {
            result.details.push(field(label, value));
        }
    }
    for parameter in snapshot.parameters {
        result.details.push(field(
            &format!("参数：{}", parameter.display_name),
            format!(
                "标识：{}\n设计值：{} {}\n范围：{}–{}\n公式：{}\n设计原因：{}\n验证标准：{}",
                parameter.key,
                parameter.default_value,
                parameter.unit,
                parameter.min_value,
                parameter.max_value,
                parameter.formula,
                parameter.design_reason,
                parameter.verification_criteria
            ),
        ));
    }
}
