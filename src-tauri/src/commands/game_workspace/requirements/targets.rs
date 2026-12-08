use rusqlite::{params, Connection, OptionalExtension};

use super::types::*;
use crate::commands::game_content::{
    game_test_fact_get_in_conn, game_test_fact_list_in_conn, passed_test_revision_in_conn,
};
use crate::error::AppResult;

pub(super) fn field(label: &str, value: impl ToString) -> GameRequirementTargetField {
    GameRequirementTargetField {
        label: label.into(),
        value: value.to_string(),
    }
}

pub(super) fn target(
    kind: GameRequirementLinkKind,
    id: &str,
    title: String,
    status: String,
) -> GameRequirementTarget {
    GameRequirementTarget {
        kind,
        id: id.into(),
        object_id: None,
        title,
        status,
        valid: true,
        invalid_reason: None,
        details: Vec::new(),
    }
}

pub(super) fn invalidate(target: &mut GameRequirementTarget, reason: &str) {
    target.valid = false;
    target.invalid_reason = Some(reason.into());
}

pub(super) fn resolve(
    conn: &Connection,
    project_id: &str,
    kind: GameRequirementLinkKind,
    id: &str,
) -> AppResult<GameRequirementTarget> {
    let found = match kind {
        GameRequirementLinkKind::DesignVersion => super::design::resolve(conn, project_id, id)?,
        GameRequirementLinkKind::WorkspaceItem => item(conn, project_id, id)?,
        GameRequirementLinkKind::Test => test(conn, project_id, id)?,
        GameRequirementLinkKind::ReleaseReceipt => super::release::resolve(conn, project_id, id)?,
    };
    Ok(found.unwrap_or_else(|| {
        let mut missing = target(kind, id, "关联记录已失效".into(), "missing".into());
        invalidate(&mut missing, "来源记录不存在、不属于当前项目或实际类型不符");
        missing
    }))
}

pub(super) fn list(
    conn: &Connection,
    project_id: &str,
    kind: GameRequirementLinkKind,
    limit: i64,
    offset: i64,
) -> AppResult<GameRequirementTargets> {
    if kind == GameRequirementLinkKind::Test {
        let page = game_test_fact_list_in_conn(conn, project_id, Some(limit), Some(offset))?;
        let targets = page
            .facts
            .iter()
            .map(|fact| {
                let id = if fact.record_kind == "project_test" {
                    &fact.record_id
                } else {
                    &fact.fact_id
                };
                resolve(conn, project_id, kind, id)
            })
            .collect::<AppResult<Vec<_>>>()?;
        return Ok(GameRequirementTargets {
            targets,
            total: page.total,
        });
    }
    let (table, condition, order) = match kind {
        GameRequirementLinkKind::DesignVersion => (
            "game_design_versions e",
            "e.status = 'approved'",
            "e.approved_at DESC, e.id",
        ),
        GameRequirementLinkKind::WorkspaceItem => ("workspace_items e", "1", "e.sort_order, e.id"),
        GameRequirementLinkKind::Test => unreachable!("test targets use the fact projection"),
        GameRequirementLinkKind::ReleaseReceipt => (
            "game_lifecycle_evidence e",
            super::release::VALID_SQL,
            "e.occurred_at DESC, e.id",
        ),
    };
    let predicate = format!("FROM {table} WHERE e.project_id = ?1 AND ({condition})");
    let total = conn.query_row(
        &format!("SELECT COUNT(*) {predicate}"),
        [project_id],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "SELECT e.id {predicate} ORDER BY {order} LIMIT ?2 OFFSET ?3"
    ))?;
    let ids = stmt
        .query_map(params![project_id, limit, offset], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let targets = ids
        .iter()
        .map(|id| resolve(conn, project_id, kind, id))
        .collect::<AppResult<Vec<_>>>()?;
    Ok(GameRequirementTargets { targets, total })
}

fn item(conn: &Connection, project_id: &str, id: &str) -> AppResult<Option<GameRequirementTarget>> {
    let sql = "SELECT title, status, COALESCE(stage, ''), COALESCE(metadata_json, '{}'),
        created_at, updated_at FROM workspace_items WHERE project_id = ?1 AND id = ?2";
    let row = conn
        .query_row(sql, params![project_id, id], |row| {
            let mut result = target(
                GameRequirementLinkKind::WorkspaceItem,
                id,
                row.get(0)?,
                row.get(1)?,
            );
            let metadata: String = row.get(3)?;
            result.details = vec![
                field("阶段", row.get::<_, String>(2)?),
                field("创建时间", row.get::<_, String>(4)?),
                field("更新时间", row.get::<_, String>(5)?),
            ];
            match serde_json::from_str::<serde_json::Value>(&metadata) {
                Ok(value) if value != serde_json::json!({}) => {
                    result.details.push(field("事项内容", readable(&value)))
                }
                Err(_) => invalidate(&mut result, "事项内容无法读取"),
                _ => {}
            }
            Ok(result)
        })
        .optional()?;
    Ok(row)
}

fn test(conn: &Connection, project_id: &str, id: &str) -> AppResult<Option<GameRequirementTarget>> {
    if id.starts_with("object_run:") {
        let Some(fact) = game_test_fact_get_in_conn(conn, project_id, id)? else {
            return Ok(None);
        };
        let mut row = target(GameRequirementLinkKind::Test, id, fact.title, fact.result);
        row.object_id = fact.object_id;
        row.details = vec![
            field("测试范围", fact.scope),
            field("执行时间", fact.executed_at),
            field("运行环境", fact.environment),
            field(
                "来源",
                match fact.trust.as_str() {
                    "controlled" => "受控执行",
                    "imported" => "外部导入",
                    "manual" => "人工登记",
                    _ => "历史来源未核实",
                },
            ),
            field("构建 ID", fact.build_id.unwrap_or_default()),
            field("设计版本 ID", fact.design_version_id.unwrap_or_default()),
        ];
        if let Some(executor) = fact.executor_id {
            row.details.push(field("执行器", executor));
        }
        if let Some(source) = fact.external_source {
            row.details.push(field(
                "外部记录",
                format!("{source} · {}", fact.external_record_id.unwrap_or_default()),
            ));
        }
        if fact.trust == "legacy_unverified" {
            invalidate(&mut row, "历史测试来源未核实，请查阅原记录或重新测试");
        } else if row.status == "passed"
            && passed_test_revision_in_conn(conn, project_id, id)?.is_none()
        {
            invalidate(&mut row, "用例、构建或通过证据已失效，请核对最新运行");
        }
        return Ok(Some(row));
    }
    let sql = "SELECT t.title, COALESCE(t.result, 'unknown'), COALESCE(t.scope, ''),
        COALESCE(t.summary, ''), COALESCE(t.tested_at, ''), COALESCE(t.defect_count, 0), COALESCE(t.note, ''),
        t.build_id, b.target, b.status, b.artifact_path,
        EXISTS(SELECT 1 FROM game_tests x WHERE x.project_id = t.project_id AND x.build_id IS t.build_id
          AND x.title = t.title AND x.scope = t.scope AND x.result IN ('passed','failed','blocked')
          AND (COALESCE(julianday(x.tested_at),0), x.rowid) > (COALESCE(julianday(t.tested_at),0),t.rowid))
        FROM game_tests t LEFT JOIN game_builds b ON b.project_id = t.project_id AND b.id = t.build_id
        WHERE t.project_id = ?1 AND t.id = ?2";
    let row = conn
        .query_row(sql, params![project_id, id], |row| {
            let mut result = target(GameRequirementLinkKind::Test, id, row.get(0)?, row.get(1)?);
            let build_id: Option<String> = row.get(7)?;
            let build_status: Option<String> = row.get(9)?;
            result.details = vec![
                field("测试结果", &result.status),
                field("测试范围", row.get::<_, String>(2)?),
                field("结果说明", row.get::<_, String>(3)?),
                field("测试时间", row.get::<_, String>(4)?),
                field("缺陷数量", row.get::<_, i64>(5)?),
                field("备注", row.get::<_, String>(6)?),
                field("构建 ID", build_id.as_deref().unwrap_or("未关联")),
                field(
                    "构建目标",
                    row.get::<_, Option<String>>(8)?.unwrap_or_default(),
                ),
                field("构建状态", build_status.as_deref().unwrap_or("未关联")),
                field(
                    "构建产物",
                    row.get::<_, Option<String>>(10)?.unwrap_or_default(),
                ),
            ];
            if build_id.is_some() && build_status.is_none() {
                invalidate(&mut result, "关联构建已删除或不属于当前项目");
            } else if row.get::<_, bool>(11)? {
                invalidate(
                    &mut result,
                    "同构建同范围已有更新的测试结果，请核对最新记录",
                );
            }
            Ok(result)
        })
        .optional()?;
    Ok(row)
}

/// Persisted descriptions become readable lines rather than a raw JSON editor.
pub(super) fn readable(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => String::new(),
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Array(rows) => rows
            .iter()
            .map(readable)
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        serde_json::Value::Object(fields) => fields
            .iter()
            .map(|(key, value)| {
                let label = match key.as_str() {
                    "description" => "说明",
                    "content" => "内容",
                    "note" => "备注",
                    "title" => "标题",
                    "rules" => "规则",
                    "goal" => "目标",
                    "acceptanceCriteria" => "验收标准",
                    "done" => "已完成",
                    "checked" => "已勾选",
                    "items" => "事项",
                    _ => key,
                };
                format!("{label}：{}", readable(value))
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => value.to_string(),
    }
}
