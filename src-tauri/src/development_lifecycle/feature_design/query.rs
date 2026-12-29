use super::{DesignScope, FeatureDesignDocument, FeatureDesignPage, FeatureDesignQuery, ListMode};
use crate::collab::model::page_args;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension, Row};

const DOCUMENTS: &str = "FROM collab_visual_docs d
    JOIN planning_projects p ON p.id=d.project_id AND p.workspace_project_id=?1
    LEFT JOIN collab_visual_links l ON l.workspace_project_id=?1 AND l.document_id=d.id
        AND l.target_kind='planning_feature' AND l.target_id=?2 AND l.relation='illustrates'
    WHERE (d.workspace_project_id=?1 OR d.workspace_project_id='')";
const FIELDS: &str = "d.id,p.id,p.name,d.title,d.description,d.kind,d.status,d.version,d.revision,
    p.archived OR d.status='archived',l.id";

fn document(row: &Row<'_>, source_read_only: bool) -> rusqlite::Result<FeatureDesignDocument> {
    Ok(FeatureDesignDocument {
        id: row.get(0)?,
        planning_project_id: row.get(1)?,
        planning_project_name: row.get(2)?,
        title: row.get(3)?,
        description: row.get(4)?,
        kind: row.get(5)?,
        status: row.get(6)?,
        version: row.get(7)?,
        revision: row.get(8)?,
        read_only: source_read_only || row.get::<_, bool>(9)?,
        link_id: row.get(10)?,
    })
}

pub(super) fn get(
    conn: &Connection,
    scope: &DesignScope,
    id: &str,
    source_read_only: bool,
) -> AppResult<FeatureDesignDocument> {
    conn.query_row(
        &format!("SELECT {FIELDS} {DOCUMENTS} AND d.id=?3"),
        params![scope.workspace_project_id, scope.feature_id, id],
        |row| document(row, source_read_only),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("当前项目中没有此设计文档".into()))
}

pub(super) fn page(
    conn: &Connection,
    request: &FeatureDesignQuery,
    source_read_only: bool,
) -> AppResult<FeatureDesignPage> {
    let query = request.query.as_deref().unwrap_or_default().trim();
    if query.chars().count() > 256 {
        return Err(AppError::Validation("设计资料搜索最多 256 个字符".into()));
    }
    let (page, page_size, offset) = page_args(request.page, request.page_size);
    let mode_filter = match request.mode {
        ListMode::Linked => "l.id IS NOT NULL",
        ListMode::Candidates => {
            "d.kind IN ('prototype','flowchart','architecture','dataflow','static_image')"
        }
    };
    let id_filter = if request.document_id.is_some() {
        "d.id=?4"
    } else {
        "?4 IS NULL"
    };
    let source = format!(
        "{DOCUMENTS} AND {mode_filter} AND {id_filter} AND
        (?3='' OR instr(lower(d.title),lower(?3))>0 OR instr(lower(d.description),lower(?3))>0)"
    );
    let root = &request.scope.workspace_project_id;
    let feature = &request.scope.feature_id;
    let total = conn.query_row(
        &format!("SELECT COUNT(*) {source}"),
        params![root, feature, query, request.document_id],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {FIELDS} {source} ORDER BY d.updated_at DESC,d.id DESC LIMIT ?5 OFFSET ?6"
    ))?;
    let items = stmt
        .query_map(
            params![root, feature, query, request.document_id, page_size, offset],
            |row| document(row, source_read_only),
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(FeatureDesignPage {
        review_state: None,
        truncated: offset.saturating_add(items.len() as i64) < total,
        total,
        items,
        page,
        page_size,
    })
}
