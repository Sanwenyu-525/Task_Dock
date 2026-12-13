//! Fixed-version template creation shared by desktop and MCP.
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::collab::actor::{self, Actor, Capability};
use crate::collab::model::{VisualDocument, VisualInput, VisualScope, VisualTemplateOrigin};
use crate::collab::visual;
use crate::error::{AppError, AppResult};

use super::VisualResourceSummary;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateCanvasInput {
    pub template_id: String,
    pub version: String,
    pub title: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateCanvasResult {
    pub document: VisualDocument,
    pub template: VisualResourceSummary,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TemplateCreationAudit {
    template_id: String,
    template_version: String,
    content_sha256: String,
}

/// The original version is recorded atomically at creation. Read that exact
/// reference, without depending on the current state of the resource catalog.
pub(crate) fn load_template_origin(
    conn: &Connection,
    doc: &VisualDocument,
) -> AppResult<Option<VisualTemplateOrigin>> {
    let detail: Option<String> = conn
        .query_row(
            "SELECT detail_json FROM collab_audit
             WHERE project_id=?1 AND entity_kind='visual' AND entity_id=?2
               AND action='create_from_template' AND revision_before IS NULL AND revision_after=1
             ORDER BY created_at, id LIMIT 1",
            rusqlite::params![doc.project_id, doc.id],
            |row| row.get(0),
        )
        .optional()?;
    // A missing or invalid historical record cannot prevent opening a canvas.
    Ok(detail
        .and_then(|raw| serde_json::from_str::<TemplateCreationAudit>(&raw).ok())
        .filter(|audit| {
            !audit.template_id.trim().is_empty()
                && !audit.template_version.trim().is_empty()
                && audit.content_sha256.len() == 64
                && audit
                    .content_sha256
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit())
        })
        .map(|audit| VisualTemplateOrigin {
            id: audit.template_id,
            version: audit.template_version,
            sha256: audit.content_sha256,
        }))
}

pub(crate) fn authorize_scope(
    conn: &Connection,
    actor: &Actor,
    root: &str,
) -> AppResult<VisualScope> {
    actor.require(Capability::VisualWrite)?;
    actor::assert_workspace_scope(conn, actor, root).map_err(|error| match error {
        AppError::NotFound(_) | AppError::Forbidden(_) => {
            AppError::Forbidden("无权访问该工作空间".into())
        }
        other => other,
    })?;
    let scope = actor::resolve_workspace_scope(conn, root)?;
    scope.ensure_writable()?;
    Ok(scope)
}

/// Requires the caller's write transaction so document, version and provenance commit together.
pub fn create_from_template(
    conn: &Connection,
    actor: &Actor,
    root: &str,
    input: &TemplateCanvasInput,
) -> AppResult<TemplateCanvasResult> {
    let scope = authorize_scope(conn, actor, root)?;
    create_in_plan(conn, actor, root, &scope.planning_project_id, input, "")
}

/// The calling workspace validates its explicit planning context in the same transaction.
pub(crate) fn create_in_plan(
    conn: &Connection,
    actor: &Actor,
    root: &str,
    plan: &str,
    input: &TemplateCanvasInput,
    description: &str,
) -> AppResult<TemplateCanvasResult> {
    let id = input.template_id.trim();
    let version = input.version.trim();
    if id.is_empty() || version.is_empty() {
        return Err(AppError::Validation("需要模板 ID 和明确的版本".into()));
    }
    let resource = super::get(id, Some(version))?;
    let template = resource.summary;
    if template.kind != "template" || template.status != "active" {
        return Err(AppError::Validation("该资源不是可用的画布模板".into()));
    }
    let [kind] = template.compatible_kinds.as_slice() else {
        return Err(AppError::Validation("模板必须明确对应一种画布类型".into()));
    };
    let visual_input = VisualInput {
        title: input
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&template.name)
            .to_owned(),
        description: description.to_owned(),
        kind: kind.clone(),
        source_format: "json".into(),
        source_content: serde_json::to_string(&resource.content)?,
        plan_id: None,
        preview_asset: None,
        authoring_mode: None,
    };
    let mut document =
        visual::create_document_in_workspace(conn, actor, root, Some(plan), &visual_input)?;
    actor::write_audit(
        conn,
        &document.project_id,
        "visual",
        &document.id,
        "create_from_template",
        actor,
        None,
        Some(document.revision),
        json!({
            "templateId": template.id,
            "templateVersion": template.version,
            "contentSha256": template.content_sha256,
        }),
    )?;
    document.template_origin = Some(VisualTemplateOrigin {
        id: template.id.clone(),
        version: template.version.clone(),
        sha256: template.content_sha256.clone(),
    });
    Ok(TemplateCanvasResult { document, template })
}
