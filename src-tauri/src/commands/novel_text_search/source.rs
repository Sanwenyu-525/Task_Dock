//! Source reads share one main-database snapshot; no paths or files are opened.
use super::{SearchDocument, SearchScope, MAX_DOCUMENTS};
use crate::capability::knowledge::project_doc_visibility;
use crate::commands::novel_workspace::ensure_novel_project;
use crate::commands::project_workspace::content_sha256;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};

#[derive(Debug)]
pub(super) struct Source {
    pub key: String,
    pub kind: String,
    pub id: String,
    pub title: String,
    pub stamp: String,
    pub bytes: usize,
    pub volume_id: Option<String>,
    pub volume_title: Option<String>,
    pub link_id: Option<String>,
}

fn select(kind: &str, content: bool) -> AppResult<String> {
    let body = if content { ",s.content" } else { "" };
    let sql = match kind {
        "chapter" => format!(
            "SELECT s.id,s.title,COALESCE(s.content_sha256,'')||':'||s.updated_at,
             length(CAST(s.content AS BLOB)),s.volume_id,v.title,NULL {body}
             FROM novel_active_chapters s LEFT JOIN novel_volumes v
               ON v.id=s.volume_id AND v.project_id=s.project_id
             WHERE s.project_id=?1 AND (?2 IS NULL OR s.id=?2)
             ORDER BY s.volume_id IS NULL,v.sort_order,v.created_at,v.id,
                      s.sort_order,s.created_at,s.id LIMIT ?3"
        ),
        "note" => format!(
            "SELECT s.id,s.title,CAST(s.revision AS TEXT)||':'||s.updated_at,
             length(CAST(s.content AS BLOB)),NULL,NULL,l.id {body}
             FROM notes s JOIN workspace_resource_links l ON l.target=s.id
             WHERE l.project_id=?1 AND l.kind='note' AND (?2 IS NULL OR s.id=?2)
             ORDER BY s.id LIMIT ?3"
        ),
        "document" => format!(
            "SELECT s.id,s.title,s.content_hash||':'||s.updated_at,
             length(CAST(s.content AS BLOB)),NULL,NULL,NULL {body}
             FROM knowledge_documents s JOIN knowledge_bases kb ON kb.id=s.kb_id
             WHERE s.status='indexed' AND {} AND (?2 IS NULL OR s.id=?2)
             ORDER BY s.id LIMIT ?3",
            project_doc_visibility("s", "kb", 1)
        ),
        _ => return Err(AppError::Validation("不支持的全文资料类型".into())),
    };
    Ok(sql)
}

pub(super) fn list(conn: &Connection, project: &str, scope: SearchScope) -> AppResult<Vec<Source>> {
    ensure_novel_project(conn, project, false)?;
    let mut sources = Vec::new();
    for kind in ["chapter", "note", "document"] {
        if (scope == SearchScope::Manuscript && kind != "chapter")
            || (scope == SearchScope::Materials && kind == "chapter")
        {
            continue;
        }
        let mut stmt = conn.prepare(&select(kind, false)?)?;
        let rows = stmt.query_map(params![project, None::<String>, MAX_DOCUMENTS + 1], |r| {
            let id: String = r.get(0)?;
            Ok(Source {
                key: format!("{kind}:{id}"),
                kind: kind.into(),
                id,
                title: r.get(1)?,
                stamp: format!("{}:{}", r.get::<_, String>(2)?, r.get::<_, usize>(3)?),
                bytes: r.get(3)?,
                volume_id: r.get(4)?,
                volume_title: r.get(5)?,
                link_id: r.get(6)?,
            })
        })?;
        for row in rows {
            sources.push(row?);
            if sources.len() > MAX_DOCUMENTS {
                return Err(AppError::Unavailable(
                    "全文搜索范围超过 20000 份正文或资料，请缩小范围".into(),
                ));
            }
        }
    }
    Ok(sources)
}

pub(super) fn read(
    conn: &Connection,
    project: &str,
    kind: &str,
    id: &str,
) -> AppResult<SearchDocument> {
    ensure_novel_project(conn, project, false)?;
    let (title, content): (String, String) = conn
        .query_row(&select(kind, true)?, params![project, id, 1], |r| {
            Ok((r.get(1)?, r.get(7)?))
        })
        .optional()?
        .ok_or_else(|| AppError::NotFound("正文或资料不存在，或已解除本书关联".into()))?;
    if content.len() > super::MAX_SOURCE_BYTES {
        return Err(AppError::Unavailable("全文资料超过单份 8 MiB 上限".into()));
    }
    Ok(SearchDocument {
        project_id: project.into(),
        kind: kind.into(),
        id: id.into(),
        title,
        content_hash: content_sha256(&content),
        content,
    })
}
