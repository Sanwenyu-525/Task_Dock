//! 版本快照、恢复与比较（自 visual.rs 1640–1959 行拆分）。

use super::*;

pub(super) fn snapshot(doc: &VisualDocument, ai_job_id: Option<&str>) -> String {
    let mut value = json!({
        "title": doc.title,
        "description": doc.description,
        "kind": doc.kind,
        "authoringMode": doc.authoring_mode,
        "schemaVersion": doc.schema_version,
        "sourceFormat": doc.source_format,
        "sourceContent": doc.source_content,
        // 入库内容是 normalize_content 之后的 JSON；恢复时不能再按原格式（如
        // Mermaid 文本）解析，否则会把已结构化的快照当成非法 Mermaid。
        "normalized": true,
        "renderer": doc.renderer,
        "previewAsset": doc.preview_asset,
        "status": doc.status
    });
    if let Some(job_id) = ai_job_id {
        value["aiJobId"] = Value::String(job_id.to_string());
    }
    value.to_string()
}

pub(super) fn write_version(
    conn: &Connection,
    doc: &VisualDocument,
    actor: &Actor,
    authoring_mode: &str,
    ai_job_id: Option<&str>,
    summary: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO collab_visual_versions
         (id, document_id, version, snapshot_json, change_summary, authoring_mode, created_by,
          source, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        rusqlite::params![
            new_id("vv"),
            doc.id,
            doc.version,
            snapshot(doc, ai_job_id),
            summary,
            authoring_mode,
            actor.id,
            actor.source,
            now_iso()
        ],
    )?;
    Ok(())
}

pub fn list_versions(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
    page: Option<i64>,
    page_size: Option<i64>,
) -> AppResult<Page<VisualVersion>> {
    actor.require(Capability::VisualRead)?;
    let doc = load_accessible_document(conn, actor, document_id, false)?;
    let (page, size, offset) = page_args(page, page_size);
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collab_visual_versions WHERE document_id=?1",
        rusqlite::params![document_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, document_id, version, snapshot_json, change_summary, authoring_mode,
                created_by, source, created_at
         FROM collab_visual_versions WHERE document_id=?1 ORDER BY version DESC LIMIT ?2 OFFSET ?3",
    )?;
    let items = stmt
        .query_map(rusqlite::params![document_id, size, offset], |r| {
            Ok(VisualVersion {
                id: r.get(0)?,
                document_id: r.get(1)?,
                version: r.get(2)?,
                snapshot: r.get(3)?,
                change_summary: r.get(4)?,
                authoring_mode: r.get(5)?,
                created_by: r.get(6)?,
                source: r.get(7)?,
                created_at: r.get(8)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Page::new(items, total, page, size))
}

pub fn get_version(conn: &Connection, document_id: &str, version: i64) -> AppResult<VisualVersion> {
    conn.query_row(
        "SELECT id, document_id, version, snapshot_json, change_summary, authoring_mode,
                created_by, source, created_at
         FROM collab_visual_versions WHERE document_id=?1 AND version=?2",
        rusqlite::params![document_id, version],
        |r| {
            Ok(VisualVersion {
                id: r.get(0)?,
                document_id: r.get(1)?,
                version: r.get(2)?,
                snapshot: r.get(3)?,
                change_summary: r.get(4)?,
                authoring_mode: r.get(5)?,
                created_by: r.get(6)?,
                source: r.get(7)?,
                created_at: r.get(8)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("版本不存在".to_string()))
}

pub fn restore_version(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
    version: i64,
    expected_revision: i64,
) -> AppResult<VisualDocument> {
    actor.require(Capability::VisualWrite)?;
    let current = load_accessible_document(conn, actor, document_id, true)?;
    ensure_document_writable(&current)?;
    if current.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：当前 revision={}",
            current.revision
        )));
    }
    let snapshot_version = get_version(conn, document_id, version)?;
    let snap: Value = serde_json::from_str(&snapshot_version.snapshot)
        .map_err(|_| AppError::Validation("版本快照损坏".to_string()))?;
    let source_content = snap
        .get("sourceContent")
        .and_then(|v| v.as_str())
        .unwrap_or("{}");
    let title = snap
        .get("title")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| current.title.clone());
    let description = snap
        .get("description")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| current.description.clone());
    let preview_asset = snap
        .get("previewAsset")
        .and_then(|v| v.as_str())
        .map(validate_asset_ref)
        .transpose()?;
    let source_format = snap
        .get("sourceFormat")
        .and_then(|v| v.as_str())
        .unwrap_or("json");
    let normalized_flag = snap
        .get("normalized")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let normalized = if normalized_flag {
        normalize_content(&current.kind, "json", source_content)?
    } else {
        normalize_content(&current.kind, source_format, source_content)?
    };

    validate_asset_references(
        conn,
        actor,
        &current.project_id,
        &current.kind,
        &normalized,
        preview_asset.as_deref(),
        Some(&current),
        // The selected version was loaded by (this document, version) above.
        true,
    )?;

    let now = now_iso();
    let revision = current.revision + 1;
    let next_version = current.version + 1;
    let restore_mode = match actor.kind {
        ActorKind::Agent => "agent_authored".to_string(),
        _ => "manual".to_string(),
    };
    let doc_mode = match current.authoring_mode.as_str() {
        "ai_generated" | "agent_authored" if actor.kind != ActorKind::Agent => {
            "ai_assisted".to_string()
        }
        _ => current.authoring_mode.clone(),
    };
    let changed = conn.execute(
        "UPDATE collab_visual_docs SET title=?2, description=?3, source_format=?4, source_content=?5,
         preview_asset=?6, version=?7, revision=?8, updated_by=?9, updated_at=?10, authoring_mode=?11
         WHERE id=?1 AND revision=?12",
        rusqlite::params![
            document_id,
            title,
            description,
            source_format,
            normalized,
            preview_asset,
            next_version,
            revision,
            actor.id,
            now,
            doc_mode,
            expected_revision
        ],
    )?;
    if changed == 0 {
        return Err(AppError::Conflict("版本冲突".to_string()));
    }
    let mut restored = current;
    restored.title = title;
    restored.description = description;
    restored.source_format = source_format.to_string();
    restored.source_content = normalized;
    restored.preview_asset = preview_asset;
    restored.version = next_version;
    restored.revision = revision;
    restored.authoring_mode = doc_mode;
    restored.updated_by = actor.id.clone();
    restored.updated_at = now;
    write_version(
        conn,
        &restored,
        actor,
        &restore_mode,
        None,
        &format!("恢复到版本 {version}"),
    )?;
    write_audit(
        conn,
        &restored.project_id,
        "visual",
        document_id,
        "restore",
        actor,
        Some(restored.revision - 1),
        Some(restored.revision),
        json!({"restoredFrom": version, "newVersion": next_version}),
    )?;
    Ok(restored)
}

// ── 差异 ─────────────────────────────────────────────────────────────────

pub fn compare_versions(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
    source_version: i64,
    target_version: i64,
) -> AppResult<VisualDiff> {
    actor.require(Capability::VisualRead)?;
    let doc = load_accessible_document(conn, actor, document_id, false)?;
    let left = get_version(conn, document_id, source_version)?;
    let right = get_version(conn, document_id, target_version)?;
    Ok(diff_snapshots(&doc.kind, &left.snapshot, &right.snapshot))
}

pub fn diff_snapshots(kind: &str, left: &str, right: &str) -> VisualDiff {
    let l: Value = serde_json::from_str(left).unwrap_or_else(|_| json!({}));
    let r: Value = serde_json::from_str(right).unwrap_or_else(|_| json!({}));
    let mut items = Vec::new();

    for field in ["title", "description", "status"] {
        let lv = l.get(field).cloned().unwrap_or(Value::Null);
        let rv = r.get(field).cloned().unwrap_or(Value::Null);
        if lv != rv {
            items.push(DiffItem {
                path: field.to_string(),
                change: "changed".to_string(),
                before: value_text(&lv),
                after: value_text(&rv),
            });
        }
    }

    match kind {
        "flowchart" | "architecture" | "dataflow" => {
            diff_graph(&l, &r, &mut items);
        }
        "prototype" => diff_prototype(&l, &r, &mut items),
        _ => {
            let lc = l
                .get("sourceContent")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let rc = r
                .get("sourceContent")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if lc != rc {
                items.push(DiffItem {
                    path: "sourceContent".to_string(),
                    change: "changed".to_string(),
                    before: Some(summarize_content(lc)),
                    after: Some(summarize_content(rc)),
                });
            }
        }
    }

    let added = items.iter().filter(|i| i.change == "added").count() as i64;
    let removed = items.iter().filter(|i| i.change == "removed").count() as i64;
    let changed = items.iter().filter(|i| i.change == "changed").count() as i64;
    let summary = if items.is_empty() {
        "两个版本内容一致".to_string()
    } else {
        format!("新增 {added}、删除 {removed}、修改 {changed}")
    };
    VisualDiff {
        added,
        removed,
        changed,
        summary,
        items,
    }
}

