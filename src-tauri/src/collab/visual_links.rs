//! 可视化文档与业务实体的显式关联（P0）。
//!
//! 只允许白名单目标类型；目标必须属于同一项目根。关联行不可修改（先删后建），
//! 避免出现“文档说 A、数据说 B”的漂移。

use rusqlite::{Connection, OptionalExtension};

use crate::error::{AppError, AppResult};

use super::actor::{
    assert_workspace_scope, conceal_object_existence, write_audit, Actor, Capability,
};
use super::model::{VisualDocument, VisualLink, VisualLinkTarget, VisualScope};
use super::util::{new_id, now_iso, validate_enum, validate_text};
use super::visual::{document_scope, get_document_in_workspace, load_accessible_document};

mod receipt;
pub use receipt::{read_receipt, ScreenshotReceiptRequest, ScreenshotReceiptRead};
pub(crate) use receipt::{read_receipt_metadata, ReceiptStatus, ScreenshotReceipt};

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
        target: None,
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

/// Each static query is both search and resolution, with the project predicate
/// inside SQL so names and states never come from another workspace.
fn target_rows(
    conn: &Connection,
    target_kind: &str,
    workspace_project_id: &str,
    target_id: Option<&str>,
    query: &str,
    limit: i64,
) -> AppResult<Vec<VisualLinkTarget>> {
    let source = match target_kind {
        "task" => {
            "tasks t WHERE (
            EXISTS(SELECT 1 FROM workspace_task_links w WHERE w.task_id=t.id AND w.project_id=?1)
            OR EXISTS(SELECT 1 FROM task_plan_links p WHERE p.task_id=t.id AND p.project_id=?1))"
        }
        "issue" => {
            "collab_issues t JOIN planning_projects p ON p.id=t.project_id
            WHERE COALESCE(NULLIF(t.workspace_project_id,''), p.workspace_project_id)=?1"
        }
        "collab_plan" => {
            "collab_plans t JOIN planning_projects p ON p.id=t.project_id
            WHERE COALESCE(NULLIF(t.workspace_project_id,''), p.workspace_project_id)=?1"
        }
        "planning_feature" => {
            "planning_features t JOIN planning_projects p ON p.id=t.project_id
            WHERE p.workspace_project_id=?1"
        }
        "workspace_item" => "workspace_items t WHERE t.project_id=?1",
        _ => {
            return Err(AppError::Validation(
                "不支持的可视化关联目标类型".to_string(),
            ))
        }
    };
    let description = match target_kind {
        "workspace_item" => "NULL",
        "collab_plan" => "t.summary",
        _ => "t.description",
    };
    let planning_project_id = if target_kind == "planning_feature" {
        "t.project_id"
    } else {
        "NULL"
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT t.id,t.title,t.status,{description},{planning_project_id} FROM {source}
         AND (?2 IS NULL OR t.id=?2)
         AND (?3='' OR instr(lower(t.title),lower(?3))>0 OR instr(lower(t.id),lower(?3))>0)
         ORDER BY t.title COLLATE NOCASE, t.id LIMIT ?4"
    ))?;
    let items = stmt
        .query_map(
            rusqlite::params![workspace_project_id, target_id, query, limit],
            |r| {
                Ok(VisualLinkTarget {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    status: r.get(2)?,
                    description: r.get(3)?,
                    planning_project_id: r.get(4)?,
                    kind: target_kind.to_string(),
                })
            },
        )?
        .collect::<Result<_, _>>()?;
    Ok(items)
}

fn find_target(
    conn: &Connection,
    target_kind: &str,
    target_id: &str,
    workspace_project_id: &str,
) -> AppResult<Option<VisualLinkTarget>> {
    Ok(target_rows(
        conn,
        target_kind,
        workspace_project_id,
        Some(target_id),
        "",
        1,
    )?
    .into_iter()
    .next())
}

pub fn search_targets(
    conn: &Connection,
    actor: &Actor,
    workspace_project_id: &str,
    target_kind: &str,
    query: Option<&str>,
) -> AppResult<Vec<VisualLinkTarget>> {
    actor.require(Capability::VisualRead)?;
    assert_workspace_scope(conn, actor, workspace_project_id)?;
    let kind = validate_enum(target_kind, "关联目标类型", TARGET_KINDS)?;
    let query = validate_text(query.unwrap_or(""), "搜索词", 200, false)?;
    target_rows(conn, &kind, workspace_project_id, None, &query, 40)
}

fn link_document(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
    write: bool,
) -> AppResult<(VisualDocument, VisualScope)> {
    let doc = load_accessible_document(conn, actor, document_id, write)?;
    let scope = conceal_object_existence(
        actor,
        document_scope(conn, &doc)?
            .ok_or_else(|| AppError::NotFound("可视化文档尚未映射到项目".to_string())),
    )?;
    if write && doc.status == "archived" {
        return Err(AppError::Forbidden("归档文档只读".to_string()));
    }
    Ok((doc, scope))
}

fn checked_document(
    conn: &Connection,
    actor: &Actor,
    workspace_project_id: &str,
    document_id: &str,
    expected_revision: i64,
) -> AppResult<()> {
    actor.require(Capability::VisualWrite)?;
    let doc = get_document_in_workspace(conn, actor, workspace_project_id, document_id)?;
    let (_, scope) = link_document(conn, actor, document_id, true)?;
    scope.ensure_writable()?;
    if doc.revision != expected_revision {
        return Err(AppError::Conflict(
            "可视化文档已变更，请刷新后重试".to_string(),
        ));
    }
    Ok(())
}

pub fn list_links(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
) -> AppResult<Vec<VisualLink>> {
    actor.require(Capability::VisualRead)?;
    let (_, scope) = link_document(conn, actor, document_id, false)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM collab_visual_links WHERE document_id=?1 \
         AND workspace_project_id=?2 ORDER BY created_at DESC, id"
    ))?;
    let candidates = stmt
        .query_map(
            rusqlite::params![document_id, scope.workspace_project_id],
            map_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    let mut items = Vec::new();
    for mut link in candidates {
        link.target = find_target(
            conn,
            &link.target_kind,
            &link.target_id,
            &scope.workspace_project_id,
        )?;
        if link.target.is_some() {
            items.push(link);
            if items.len() == 200 {
                break;
            }
        }
    }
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
    add_link_inner(conn, actor, document_id, target_kind, target_id, relation, false)
}

fn add_link_inner(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
    target_kind: &str,
    target_id: &str,
    relation: Option<&str>,
    revision_checked: bool,
) -> AppResult<VisualLink> {
    actor.require(Capability::VisualWrite)?;
    let (doc, scope) = link_document(conn, actor, document_id, true)?;
    scope.ensure_writable()?;

    let target_kind = validate_enum(target_kind, "关联目标类型", TARGET_KINDS)?;
    let target_id = validate_text(target_id, "关联目标 ID", 200, true)?;
    let relation = validate_enum(relation.unwrap_or("related"), "关联关系", RELATIONS)?;
    let target = find_target(conn, &target_kind, &target_id, &scope.workspace_project_id)?
        .ok_or_else(|| AppError::Forbidden("关联目标不存在或不属于该项目".to_string()))?;

    if let Some(mut existing) = find_link(
        conn,
        &scope.workspace_project_id,
        document_id,
        &target_kind,
        &target_id,
        &relation,
    )? {
        existing.target = Some(target);
        return Ok(existing);
    }

    let now = now_iso();
    let link = VisualLink {
        id: new_id("vl"),
        workspace_project_id: scope.workspace_project_id.clone(),
        document_id: document_id.to_string(),
        target_kind: target_kind.clone(),
        target_id: target_id.clone(),
        target: Some(target),
        relation: relation.clone(),
        created_by: actor.id.clone(),
        created_at: now.clone(),
    };
    let frozen = if revision_checked && doc.kind == "bug_annotation" && link.relation == "evidence_for" {
        Some(receipt::freeze(conn, &doc, &link)?)
    } else {
        None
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
    let mut detail = serde_json::json!({
        "documentId": link.document_id,
        "targetKind": link.target_kind,
        "targetId": link.target_id,
        "relation": link.relation,
    });
    if let Some(frozen) = frozen {
        detail["screenshotReceipt"] = serde_json::to_value(frozen)?;
    }
    write_audit(
        conn,
        &doc.project_id,
        "visual_link",
        &link.id,
        "create",
        actor,
        None,
        None,
        detail,
    )?;
    Ok(link)
}

pub fn remove_link(conn: &Connection, actor: &Actor, link_id: &str) -> AppResult<VisualLink> {
    actor.require(Capability::VisualWrite)?;
    let link = conceal_object_existence(actor, load_link(conn, link_id))?;
    let (doc, scope) = link_document(conn, actor, &link.document_id, true)?;
    if link.workspace_project_id != scope.workspace_project_id {
        return conceal_object_existence(
            actor,
            Err(AppError::NotFound("可视化关联不存在".to_string())),
        );
    }
    scope.ensure_writable()?;
    let plan_project = doc.project_id;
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

#[allow(clippy::too_many_arguments)]
pub fn add_link_checked(
    conn: &Connection,
    actor: &Actor,
    workspace_project_id: &str,
    document_id: &str,
    expected_revision: i64,
    target_kind: &str,
    target_id: &str,
    relation: Option<&str>,
) -> AppResult<VisualLink> {
    checked_document(
        conn,
        actor,
        workspace_project_id,
        document_id,
        expected_revision,
    )?;
    add_link_inner(conn, actor, document_id, target_kind, target_id, relation, true)
}

pub fn remove_link_checked(
    conn: &Connection,
    actor: &Actor,
    workspace_project_id: &str,
    document_id: &str,
    expected_revision: i64,
    link_id: &str,
) -> AppResult<VisualLink> {
    checked_document(
        conn,
        actor,
        workspace_project_id,
        document_id,
        expected_revision,
    )?;
    let link = conceal_object_existence(actor, load_link(conn, link_id))?;
    if link.document_id != document_id || link.workspace_project_id != workspace_project_id {
        return conceal_object_existence(
            actor,
            Err(AppError::NotFound("可视化关联不存在".to_string())),
        );
    }
    remove_link(conn, actor, link_id)
}
