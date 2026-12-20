//! 文档作用域与读写权限（自 visual.rs 1214–1475 行拆分）。

use super::*;

pub(crate) fn document_scope(
    conn: &Connection,
    doc: &VisualDocument,
) -> AppResult<Option<VisualScope>> {
    if !doc.workspace_project_id.trim().is_empty() {
        return Ok(Some(resolve_workspace_scope(
            conn,
            &doc.workspace_project_id,
        )?));
    }
    // 旧库兜底：按计划容器现算项目根；无法映射时保留旧语义（不冒充其他项目）。
    match resolve_planning_scope(conn, &doc.project_id) {
        Ok(scope) => Ok(Some(scope)),
        Err(AppError::Validation(_)) => Ok(None),
        Err(err) => Err(err),
    }
}

fn assert_document_access(
    conn: &Connection,
    actor: &Actor,
    doc: &VisualDocument,
    write: bool,
) -> AppResult<()> {
    // Gate before resolving potentially malformed foreign project metadata.
    assert_project_scope(conn, actor, &doc.project_id)?;
    if !doc.workspace_project_id.trim().is_empty() {
        assert_workspace_scope(conn, actor, &doc.workspace_project_id)?;
        let expected: String = conn.query_row(
            "SELECT workspace_project_id FROM planning_projects WHERE id=?1",
            [&doc.project_id],
            |row| row.get(0),
        )?;
        if doc.workspace_project_id != expected {
            return Err(AppError::Forbidden("可视化文档的项目归属不一致".into()));
        }
    }
    match document_scope(conn, doc)? {
        Some(scope) => {
            assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
            if write {
                scope.ensure_writable()?;
            }
            Ok(())
        }
        None => {
            assert_project_scope(conn, actor, &doc.project_id)?;
            Ok(())
        }
    }
}

/// Object-level permission gate shared by all visual entry points. Agent-visible
/// errors do not distinguish existing out-of-scope IDs from unknown IDs.
pub(crate) fn load_accessible_document(
    conn: &Connection,
    actor: &Actor,
    id: &str,
    write: bool,
) -> AppResult<VisualDocument> {
    let result = (|| {
        let doc = load_document(conn, id)?;
        assert_document_access(conn, actor, &doc, write)?;
        Ok(doc)
    })();
    super::super::actor::conceal_object_existence(actor, result)
}

pub fn update_document(
    conn: &Connection,
    actor: &Actor,
    id: &str,
    expected_revision: i64,
    patch: &VisualPatch,
    change_summary: &str,
) -> AppResult<VisualDocument> {
    actor.require(Capability::VisualWrite)?;
    let current = load_accessible_document(conn, actor, id, true)?;
    ensure_document_writable(&current)?;
    // Reject stale writers before any asset probe or other draft validation.
    if expected_revision != current.revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：文档已被其他操作修改（当前 revision={}）",
            current.revision
        )));
    }

    let mut next = current.clone();
    if let Some(v) = &patch.title {
        next.title = validate_text(v, "标题", MAX_TITLE, true)?;
    }
    if let Some(v) = &patch.description {
        next.description = validate_text(v, "描述", MAX_DESCRIPTION, false)?;
    }
    if let Some(v) = &patch.status {
        next.status = validate_enum(v, "文档状态", &["draft", "published", "archived"])?;
    }
    if let Some(v) = &patch.preview_asset {
        if v.trim().is_empty() {
            next.preview_asset = None;
        } else {
            next.preview_asset = Some(validate_asset_ref(v)?);
        }
    }
    let format = patch
        .source_format
        .clone()
        .unwrap_or_else(|| current.source_format.clone());
    if patch.source_format.is_some() || patch.source_content.is_some() {
        let content = patch
            .source_content
            .clone()
            .unwrap_or_else(|| current.source_content.clone());
        next.source_content = normalize_content(&current.kind, &format, &content)?;
        next.source_format = format;
        next.renderer = renderer_for(&current.kind)?.to_string();
    }

    // 创作来源：显式值优先；否则按身份与当前来源推断。
    let version_mode = match patch.authoring_mode.as_deref() {
        Some(mode) => validate_enum(mode, "创作来源", AUTHORING_MODES)?,
        None => match actor.kind {
            ActorKind::Agent => "agent_authored".to_string(),
            _ => "manual".to_string(),
        },
    };
    next.authoring_mode = match patch.authoring_mode.as_deref() {
        Some(mode) => validate_enum(mode, "创作来源", AUTHORING_MODES)?,
        None => match actor.kind {
            ActorKind::Agent => "agent_authored".to_string(),
            // 人工修改 AI/Agent 内容 → 混合创作；其余保持原来源。
            _ if matches!(
                current.authoring_mode.as_str(),
                "ai_generated" | "agent_authored"
            ) =>
            {
                "ai_assisted".to_string()
            }
            _ => current.authoring_mode.clone(),
        },
    };

    if patch.source_format.is_some()
        || patch.source_content.is_some()
        || patch.preview_asset.is_some()
    {
        validate_asset_references(
            conn,
            actor,
            &current.project_id,
            &current.kind,
            &next.source_content,
            next.preview_asset.as_deref(),
            Some(&current),
            false,
        )?;
    }

    // AI 提案必须按生成时的 baseRevision 应用：提案记录与写入必须指向同一版本，
    // 否则会把「基于旧内容生成的候选」覆盖到别人刚改过的新内容上。
    if let Some(job_id) = patch.ai_job_id.as_deref() {
        let job = super::super::ai::load_job(conn, job_id)?;
        if job.document_id.as_deref() != Some(id) {
            return Err(AppError::Validation(
                "AI 提案不属于该可视化文档".to_string(),
            ));
        }
        if job.status != "succeeded" {
            return Err(AppError::Conflict(format!(
                "AI 提案状态为 {}，不能应用",
                job.status
            )));
        }
        let base = job
            .params_json
            .parse::<Value>()
            .ok()
            .and_then(|v| v.get("baseRevision").and_then(|b| b.as_i64()));
        if base != Some(expected_revision) {
            return Err(AppError::Conflict(format!(
                "AI 提案基于 revision {}，当前写入期望 revision {}；请重新生成或确认覆盖",
                base.map(|b| b.to_string()).unwrap_or_else(|| "未知".into()),
                expected_revision
            )));
        }
    }

    // 无实际变化的更新不产生版本：重复保存/仅切换视图不应污染版本历史。
    if next.title == current.title
        && next.description == current.description
        && next.status == current.status
        && next.preview_asset == current.preview_asset
        && next.source_format == current.source_format
        && next.source_content == current.source_content
        && next.renderer == current.renderer
    {
        return Ok(current);
    }

    let revision = current.revision + 1;
    let version = current.version + 1;
    let now = now_iso();
    let changed = conn.execute(
        "UPDATE collab_visual_docs SET title=?2, description=?3, source_format=?4,
         source_content=?5, renderer=?6, preview_asset=?7, status=?8, version=?9,
         revision=?10, updated_by=?11, updated_at=?12, authoring_mode=?13
         WHERE id=?1 AND revision=?14",
        rusqlite::params![
            id,
            next.title,
            next.description,
            next.source_format,
            next.source_content,
            next.renderer,
            next.preview_asset,
            next.status,
            version,
            revision,
            actor.id,
            now,
            next.authoring_mode,
            expected_revision,
        ],
    )?;
    if changed == 0 {
        return Err(AppError::Conflict(format!(
            "版本冲突：文档已被其他操作修改（当前 revision={}）",
            current.revision
        )));
    }
    next.revision = revision;
    next.version = version;
    next.updated_by = actor.id.clone();
    next.updated_at = now;

    let summary = if change_summary.trim().is_empty() {
        "更新可视化"
    } else {
        change_summary.trim()
    };
    write_version(
        conn,
        &next,
        actor,
        &version_mode,
        patch.ai_job_id.as_deref(),
        summary,
    )?;
    write_audit(
        conn,
        &current.project_id,
        "visual",
        id,
        "update",
        actor,
        Some(current.revision),
        Some(revision),
        json!({"version": version, "summary": summary}),
    )?;
    Ok(next)
}

