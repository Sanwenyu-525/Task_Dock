//! Feature design materials are Visual Workbench documents with an explicit illustrates link.
mod query;
pub mod review;

use super::links::{guard, operation_replay, record_operation, request_digest};
use crate::collab::{
    actor::{Actor, Capability},
    model::MAX_TITLE,
    util::validate_text,
    visual_links,
    visual_resources::create::{create_in_plan, TemplateCanvasInput},
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

const ACTION: &str = "feature_design";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignScope {
    pub workspace_project_id: String,
    pub planning_project_id: String,
    pub feature_id: String,
}

impl DesignScope {
    fn feature_state(&self, conn: &Connection, actor: &Actor) -> AppResult<(i64, bool)> {
        guard::root(conn, actor, &self.workspace_project_id, false)?;
        actor.require(Capability::VisualRead)?;
        conn.query_row(
            "SELECT f.revision, w.status<>'active' OR p.archived
             FROM planning_features f JOIN planning_projects p ON p.id=f.project_id
             JOIN workspace_projects w ON w.id=p.workspace_project_id
             WHERE w.id=?1 AND p.id=?2 AND f.id=?3",
            params![
                self.workspace_project_id,
                self.planning_project_id,
                self.feature_id
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("当前计划没有此功能".into()))
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ListMode {
    Linked,
    Candidates,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeatureDesignQuery {
    #[serde(flatten)]
    pub scope: DesignScope,
    pub mode: ListMode,
    pub document_id: Option<String>,
    pub query: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureDesignDocument {
    pub id: String,
    pub planning_project_id: String,
    pub planning_project_name: String,
    pub title: String,
    pub description: String,
    pub kind: String,
    pub status: String,
    pub version: i64,
    pub revision: i64,
    pub read_only: bool,
    pub link_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureDesignPage {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub review_state: Option<String>,
    pub items: Vec<FeatureDesignDocument>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DesignAction {
    Create {
        document_kind: String,
        title: String,
        #[serde(default)]
        description: String,
    },
    Link {
        document_id: String,
        document_planning_project_id: String,
        expected_document_revision: i64,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeatureDesignWrite {
    #[serde(flatten)]
    pub scope: DesignScope,
    pub expected_feature_revision: i64,
    pub operation_id: String,
    pub action: DesignAction,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureDesignReceipt {
    #[serde(flatten)]
    pub scope: DesignScope,
    pub relation: &'static str,
    pub link_id: String,
    pub document: FeatureDesignDocument,
    pub replayed: bool,
}

/// Store only identities. A replay must still resolve the original document and relationship.
#[derive(Serialize, Deserialize)]
struct SavedDesign {
    document_id: String,
    document_plan_id: String,
    link_id: String,
}

pub fn list(db: &Db, request: &FeatureDesignQuery) -> AppResult<FeatureDesignPage> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let (_, read_only) = request.scope.feature_state(&tx, &Actor::ui())?;
        let mut page = query::page(&tx, request, read_only)?;
        if matches!(request.mode, ListMode::Linked)
            && request.document_id.is_none()
            && request.query.is_none()
            && page.total <= 100
        {
            page.review_state = Some(review::page(&tx, &request.scope, 1)?.state);
        }
        tx.commit()?;
        Ok(page)
    })
}

fn document_for_write(
    conn: &Connection,
    actor: &Actor,
    scope: &DesignScope,
    action: &DesignAction,
) -> AppResult<String> {
    match action {
        DesignAction::Create {
            document_kind,
            title,
            description,
        } => {
            let template = match document_kind.as_str() {
                "prototype" => "product-dashboard-wireframe",
                "flowchart" => "feature-delivery-flow",
                "architecture" => "system-architecture",
                "dataflow" => "data-flow-basic",
                _ => return Err(AppError::Validation("不支持新建此设计类型".into())),
            };
            let input = TemplateCanvasInput {
                template_id: template.into(),
                version: "1.0.0".into(),
                title: Some(validate_text(title, "标题", MAX_TITLE, true)?),
            };
            let result = create_in_plan(
                conn,
                actor,
                &scope.workspace_project_id,
                &scope.planning_project_id,
                &input,
                description,
            )?;
            Ok(result.document.id)
        }
        DesignAction::Link {
            document_id,
            document_planning_project_id,
            expected_document_revision,
        } => {
            let doc = query::get(conn, scope, document_id, false)?;
            if doc.planning_project_id != *document_planning_project_id {
                return Err(AppError::NotFound("指定计划中没有此设计文档".into()));
            }
            if doc.read_only {
                return Err(AppError::Forbidden(
                    "设计文档或其计划已归档，只能查看".into(),
                ));
            }
            if doc.revision != *expected_document_revision {
                return Err(AppError::Conflict("设计文档已变更，请刷新后重试".into()));
            }
            if !matches!(
                doc.kind.as_str(),
                "prototype" | "flowchart" | "architecture" | "dataflow" | "static_image"
            ) {
                return Err(AppError::Validation("此文档类型不支持作为设计候选".into()));
            }
            Ok(doc.id)
        }
    }
}

fn write_in_transaction(
    conn: &Connection,
    request: &FeatureDesignWrite,
) -> AppResult<FeatureDesignReceipt> {
    let actor = Actor::ui();
    actor.require(Capability::VisualWrite)?;
    let scope = &request.scope;
    let root = &scope.workspace_project_id;
    let (revision, read_only) = scope.feature_state(conn, &actor)?;
    let digest = request_digest(request)?;
    let previous = operation_replay::<SavedDesign>(
        conn,
        &actor,
        root,
        &request.operation_id,
        ACTION,
        &digest,
    )?;
    let (document, link_id, replayed) = if let Some(saved) = previous {
        let doc = query::get(conn, scope, &saved.document_id, read_only)?;
        if doc.planning_project_id != saved.document_plan_id
            || doc.link_id.as_ref() != Some(&saved.link_id)
        {
            return Err(AppError::Conflict(
                "已保存的设计关联已变更，请刷新后核对".into(),
            ));
        }
        (doc, saved.link_id, true)
    } else {
        if read_only {
            return Err(AppError::Forbidden("归档项目或功能所属计划只能查看".into()));
        }
        if revision != request.expected_feature_revision {
            return Err(AppError::Conflict("功能已改变，请刷新后重试".into()));
        }
        let id = document_for_write(conn, &actor, scope, &request.action)?;
        let link = visual_links::add_link(
            conn,
            &actor,
            &id,
            "planning_feature",
            &scope.feature_id,
            Some("illustrates"),
        )?;
        let doc = query::get(conn, scope, &id, false)?;
        let saved = SavedDesign {
            document_id: id,
            document_plan_id: doc.planning_project_id.clone(),
            link_id: link.id,
        };
        record_operation(
            conn,
            &actor,
            root,
            &request.operation_id,
            ACTION,
            &digest,
            &saved,
        )?;
        (doc, saved.link_id, false)
    };
    Ok(FeatureDesignReceipt {
        scope: scope.clone(),
        relation: "illustrates",
        link_id,
        document,
        replayed,
    })
}

pub fn write(db: &Db, request: &FeatureDesignWrite) -> AppResult<FeatureDesignReceipt> {
    db.with_transaction(|conn| write_in_transaction(conn, request))
}

#[tauri::command]
pub fn development_lifecycle_feature_designs(
    db: State<'_, Arc<Db>>,
    request: FeatureDesignQuery,
) -> AppResult<FeatureDesignPage> {
    list(&db, &request)
}

#[tauri::command]
pub fn development_lifecycle_feature_design_write(
    db: State<'_, Arc<Db>>,
    request: FeatureDesignWrite,
) -> AppResult<FeatureDesignReceipt> {
    write(&db, &request)
}
