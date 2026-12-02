//! 可视化文档与业务实体的显式关联（P0）。
//!
//! 只允许白名单目标类型；目标必须属于同一项目根。关联行不可修改（先删后建），
//! 避免出现“文档说 A、数据说 B”的漂移。

use rusqlite::{Connection, OptionalExtension};

use crate::error::{AppError, AppResult};

use super::actor::{
    assert_workspace_scope, resolve_planning_scope, resolve_workspace_scope, write_audit, Actor,
    Capability,
};
use super::model::VisualLink;
use super::util::{new_id, now_iso, validate_enum, validate_text};
use super::visual::{document_scope, load_document};

const TARGET_KINDS: &[&str] = &[
    "issue",
    "collab_plan",
    "task",
    "planning_feature",
    "workspace_item",
];
const RELATIONS: &[&str] = &["related", "evidence_for", "illustrates", "implements"];
const COLS: &str = "id, workspace_project_id, document_id, target_kind, target_id, relation, \
created_by, created_at";

fn map_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<VisualLink> {
    Ok(VisualLink {
        id: r.get(0)?,
        workspace_project_id: r.get(1)?,
        document_id: r.get(2)?,
        target_kind: r.get(3)?,
        target_id: r.get(4)?,
        relation: r.get(5)?,
        created_by: r.get(6)?,
        created_at: r.get(7)?,
    })
}

fn load_link(conn: &Connection, id: &str) -> AppResult<VisualLink> {
    conn.query_row(
        &format!("SELECT {COLS} FROM collab_visual_links WHERE id=?1"),
        rusqlite::params![id],
        map_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("可视化关联不存在".to_string()))
}

fn find_link(
    conn: &Connection,
    workspace_project_id: &str,
    document_id: &str,
    target_kind: &str,
    target_id: &str,
    relation: &str,
) -> AppResult<Option<VisualLink>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {COLS} FROM collab_visual_links \
                 WHERE workspace_project_id=?1 AND document_id=?2 AND target_kind=?3 \
                   AND target_id=?4 AND relation=?5"
            ),
            rusqlite::params![
                workspace_project_id,
                document_id,
                target_kind,
                target_id,
                relation
            ],
            map_row,
        )
        .optional()?)
}

/// 目标必须属于同一项目根；不存在与不在同一项目都拒绝，避免跨项目引用。
fn require_target_in_workspace(
    conn: &Connection,
    target_kind: &str,
    target_id: &str,
    workspace_project_id: &str,
) -> AppResult<()> {
    match target_kind {
        "task" => {
            let hit: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM workspace_task_links \
                     WHERE task_id=?1 AND project_id=?2 LIMIT 1",
                    rusqlite::params![target_id, workspace_project_id],
                    |r| r.get(0),
                )
                .optional()?;
            if hit.is_none() {
                return Err(AppError::Forbidden("任务不存在或不属于该项目".to_string()));
            }
            Ok(())
        }
        "issue" | "collab_plan" => {
            let table = if target_kind == "issue" {
                "collab_issues"
            } else {
                "collab_plans"
            };
            let owner: Option<(String, String)> = conn
                .query_row(
                    &format!(
                        "SELECT project_id, COALESCE(workspace_project_id,'') \
                         FROM {table} WHERE id=?1"
                    ),
                    rusqlite::params![target_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (planning, workspace) = owner
                .ok_or_else(|| AppError::Forbidden("关联目标不存在或不属于该项目".to_string()))?;
            if workspace == workspace_project_id {
                return Ok(());
            }
            if workspace.is_empty() {
                if let Ok(scope) = resolve_planning_scope(conn, &planning) {
                    if scope.workspace_project_id == workspace_project_id {
                        return Ok(());
                    }
                }
            }
            Err(AppError::Forbidden("关联目标不属于该项目".to_string()))
        }
        "planning_feature" => {
            let owner: Option<String> = conn
                .query_row(
                    "SELECT plan.workspace_project_id FROM planning_features feature \
                     JOIN planning_projects plan ON plan.id = feature.project_id \
                     WHERE feature.id=?1",
                    rusqlite::params![target_id],
                    |r| r.get(0),
                )
                .optional()?;
            match owner.as_deref() {
                Some(owner) if owner == workspace_project_id => Ok(()),
                _ => Err(AppError::Forbidden("功能不存在或不属于该项目".to_string())),
            }
        }
        "workspace_item" => {
            let owner: Option<String> = conn
                .query_row(
                    "SELECT project_id FROM workspace_items WHERE id=?1",
                    rusqlite::params![target_id],
                    |r| r.get(0),
                )
                .optional()?;
            match owner.as_deref() {
                Some(owner) if owner == workspace_project_id => Ok(()),
                _ => Err(AppError::Forbidden(
                    "工作项不存在或不属于该项目".to_string(),
                )),
            }
        }
        _ => Err(AppError::Validation(
            "不支持的可视化关联目标类型".to_string(),
        )),
    }
}

pub fn list_links(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
) -> AppResult<Vec<VisualLink>> {
    actor.require(Capability::VisualRead)?;
    let doc = load_document(conn, document_id)?;
    let scope = document_scope(conn, &doc)?
        .ok_or_else(|| AppError::NotFound("可视化文档尚未映射到项目".to_string()))?;
    assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM collab_visual_links WHERE document_id=?1 \
         ORDER BY created_at DESC LIMIT 200"
    ))?;
    let items = stmt
        .query_map(rusqlite::params![document_id], map_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(items)
}

/// 幂等新增：同一文档 + 目标 + 关系只保留一行；重复调用返回既有行。
pub fn add_link(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
    target_kind: &str,
    target_id: &str,
    relation: Option<&str>,
) -> AppResult<VisualLink> {
    actor.require(Capability::VisualWrite)?;
    let doc = load_document(conn, document_id)?;
    let scope = document_scope(conn, &doc)?
        .ok_or_else(|| AppError::NotFound("可视化文档尚未映射到项目".to_string()))?;
    assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
    scope.ensure_writable()?;

    let target_kind = validate_enum(target_kind, TARGET_KINDS, "关联目标类型")?;
    let target_id = validate_text(target_id, "关联目标 ID", 200, true)?;
    let relation = validate_enum(relation.unwrap_or("related"), RELATIONS, "关联关系")?;
    require_target_in_workspace(conn, &target_kind, &target_id, &scope.workspace_project_id)?;

    if let Some(existing) = find_link(
        conn,
        &scope.workspace_project_id,
        document_id,
        &target_kind,
        &target_id,
        &relation,
    )? {
        return Ok(existing);
    }

    let now = now_iso();
    let link = VisualLink {
        id: new_id("vl"),
        workspace_project_id: scope.workspace_project_id.clone(),
        document_id: document_id.to_string(),
        target_kind: target_kind.clone(),
        target_id: target_id.clone(),
        relation: relation.clone(),
        created_by: actor.id.clone(),
        created_at: now.clone(),
    };
    conn.execute(
        &format!("INSERT INTO collab_visual_links ({COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)"),
        rusqlite::params![
            link.id,
            link.workspace_project_id,
            link.document_id,
            link.target_kind,
            link.target_id,
            link.relation,
            link.created_by,
            link.created_at
        ],
    )?;
    write_audit(
        conn,
        &doc.project_id,
        "visual_link",
        &link.id,
        "create",
        actor,
        None,
        None,
        serde_json::json!({
            "documentId": link.document_id,
            "targetKind": link.target_kind,
            "targetId": link.target_id,
            "relation": link.relation,
        }),
    )?;
    Ok(link)
}

pub fn remove_link(conn: &Connection, actor: &Actor, link_id: &str) -> AppResult<VisualLink> {
    actor.require(Capability::VisualWrite)?;
    let link = load_link(conn, link_id)?;
    let scope = resolve_workspace_scope(conn, &link.workspace_project_id)?;
    assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
    scope.ensure_writable()?;
    let plan_project: String = conn.query_row(
        "SELECT project_id FROM collab_visual_docs WHERE id=?1",
        rusqlite::params![link.document_id],
        |r| r.get(0),
    )?;
    conn.execute(
        "DELETE FROM collab_visual_links WHERE id=?1",
        rusqlite::params![link_id],
    )?;
    write_audit(
        conn,
        &plan_project,
        "visual_link",
        link_id,
        "delete",
        actor,
        None,
        None,
        serde_json::json!({
            "documentId": link.document_id,
            "targetKind": link.target_kind,
            "targetId": link.target_id,
        }),
    )?;
    Ok(link)
}
