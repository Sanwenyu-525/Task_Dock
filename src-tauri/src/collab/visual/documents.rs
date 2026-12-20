//! 可视化文档创建与更新（自 visual.rs 1050–1213 行拆分）。

use super::*;

// ── CRUD ─────────────────────────────────────────────────────────────────

pub fn create_document(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    input: &VisualInput,
) -> AppResult<VisualDocument> {
    let scope = resolve_planning_scope(conn, project_id)?;
    create_document_at(conn, actor, &scope, Some(project_id), input)
}

/// 新工作空间入口：项目根 → 活跃计划；`planning_project_id` 仅作为旧参数兼容校验。
pub fn create_document_in_workspace(
    conn: &Connection,
    actor: &Actor,
    workspace_project_id: &str,
    planning_project_id: Option<&str>,
    input: &VisualInput,
) -> AppResult<VisualDocument> {
    actor.require(Capability::VisualWrite)?;
    super::super::actor::conceal_object_existence(
        actor,
        assert_workspace_scope(conn, actor, workspace_project_id),
    )?;
    let scope = resolve_workspace_scope(conn, workspace_project_id)?;
    create_document_at(conn, actor, &scope, planning_project_id, input)
}

fn create_document_at(
    conn: &Connection,
    actor: &Actor,
    scope: &VisualScope,
    expected_planning: Option<&str>,
    input: &VisualInput,
) -> AppResult<VisualDocument> {
    actor.require(Capability::VisualWrite)?;
    assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
    scope.ensure_writable()?;

    // 双 ID 同时出现时，旧计划必须属于同一项目根，避免前端把两个项目拼在一起。
    if let Some(planning) = expected_planning {
        let resolved = resolve_planning_scope(conn, planning)?;
        if resolved.workspace_project_id != scope.workspace_project_id {
            return Err(AppError::Conflict(
                "旧计划 ID 与项目根不属于同一项目".to_string(),
            ));
        }
    }

    let kind = validate_enum(&input.kind, "可视化类型", VISUAL_KINDS)?;
    let title = validate_text(&input.title, "标题", MAX_TITLE, true)?;
    let description = validate_text(&input.description, "描述", MAX_DESCRIPTION, false)?;
    let format = validate_enum(
        &input.source_format,
        "内容格式",
        &["json", "mermaid", "image", "svg"],
    )?;
    let content = if input.source_content.trim().is_empty() {
        "{}".to_string()
    } else {
        input.source_content.clone()
    };
    let normalized = normalize_content(&kind, &format, &content)?;
    let renderer = renderer_for(&kind)?.to_string();

    if let Some(plan_id) = &input.plan_id {
        let plan_project: Option<String> = conn
            .query_row(
                "SELECT project_id FROM collab_plans WHERE id=?1",
                rusqlite::params![plan_id],
                |r| r.get(0),
            )
            .optional()?;
        let plan_project = plan_project
            .ok_or_else(|| AppError::Forbidden("关联方案不存在或不属于该项目".to_string()))?;
        if let Some(expected) = expected_planning {
            if plan_project != expected {
                return Err(AppError::Forbidden(
                    "关联方案不存在或不属于该项目".to_string(),
                ));
            }
        }
        let plan_scope = resolve_planning_scope(conn, &plan_project)?;
        if plan_scope.workspace_project_id != scope.workspace_project_id {
            return Err(AppError::Forbidden("关联方案不属于该项目根".to_string()));
        }
    }
    let preview_asset = input
        .preview_asset
        .as_deref()
        .map(validate_asset_ref)
        .transpose()?;
    let project_id = expected_planning.unwrap_or(&scope.planning_project_id);
    validate_asset_references(
        conn,
        actor,
        project_id,
        &kind,
        &normalized,
        preview_asset.as_deref(),
        None,
        false,
    )?;

    let now = now_iso();
    let authoring_mode = resolve_authoring_mode(actor, input.authoring_mode.as_deref())?;
    let doc = VisualDocument {
        template_origin: None,
        id: new_id("vd"),
        project_id: expected_planning
            .unwrap_or(&scope.planning_project_id)
            .to_string(),
        workspace_project_id: scope.workspace_project_id.clone(),
        plan_id: input.plan_id.clone(),
        title,
        description,
        kind,
        authoring_mode: authoring_mode.clone(),
        schema_version: 1,
        source_format: format,
        source_content: normalized,
        renderer,
        preview_asset,
        status: "draft".to_string(),
        version: 1,
        revision: 1,
        created_by: actor.id.clone(),
        updated_by: actor.id.clone(),
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    conn.execute(
        &format!("INSERT INTO collab_visual_docs ({COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)"),
        rusqlite::params![
            doc.id, doc.project_id, doc.workspace_project_id, doc.plan_id, doc.title,
            doc.description, doc.kind, doc.authoring_mode, doc.schema_version,
            doc.source_format, doc.source_content, doc.renderer, doc.preview_asset,
            doc.status, doc.version, doc.revision, doc.created_by, doc.updated_by,
            doc.created_at, doc.updated_at
        ],
    )?;
    if let Some(plan_id) = &doc.plan_id {
        conn.execute(
            "INSERT OR IGNORE INTO collab_plan_links (id, plan_id, target_kind, target_id, created_at)
             VALUES (?1,?2,'visual',?3,?4)",
            rusqlite::params![new_id("pl"), plan_id, doc.id, now],
        )?;
    }
    write_version(conn, &doc, actor, &authoring_mode, None, "创建")?;
    write_audit(
        conn,
        &doc.project_id,
        "visual",
        &doc.id,
        "create",
        actor,
        None,
        Some(1),
        json!({"kind": doc.kind, "title": doc.title}),
    )?;
    Ok(doc)
}

