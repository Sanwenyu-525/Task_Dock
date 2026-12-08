//! 正文与资料复用主库快照；external 只走已扫描文件的授权句柄读取。
use super::{ManuscriptFilter, SearchDocument, SearchScope, MAX_DOCUMENTS};
use crate::capability::knowledge::project_doc_visibility;
use crate::commands::novel_workspace::ensure_novel_project;
use crate::commands::project_workspace::{
    chapter_merge::ensure_active_chapter_in_conn, content_sha256, ensure_volume_belongs,
};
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
    pub source_path: Option<String>,
    pub source_root_name: Option<String>,
    pub source_root_id: Option<String>,
}

fn select(
    kind: &str,
    content: bool,
    manuscript_filter: Option<&ManuscriptFilter>,
) -> AppResult<String> {
    let body = if content { ",s.content" } else { "" };
    let chapter_predicate = match manuscript_filter {
        Some(ManuscriptFilter::Volume { .. }) => "s.volume_id=?2",
        Some(ManuscriptFilter::Unfiled) => "s.volume_id IS NULL AND ?2 IS NULL",
        Some(ManuscriptFilter::Chapter { .. }) => "s.id=?2",
        _ => "(?2 IS NULL OR s.id=?2)",
    };
    let sql = match kind {
        "chapter" => format!(
            "SELECT s.id,s.title,COALESCE(s.content_sha256,'')||':'||s.updated_at,
             length(CAST(s.content AS BLOB)),s.volume_id,v.title,NULL {body}
             FROM novel_active_chapters s LEFT JOIN novel_volumes v
               ON v.id=s.volume_id AND v.project_id=s.project_id
             WHERE s.project_id=?1 AND {chapter_predicate}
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

pub(super) fn list(
    conn: &Connection,
    project: &str,
    scope: SearchScope,
    manuscript_filter: Option<&ManuscriptFilter>,
) -> AppResult<Vec<Source>> {
    ensure_novel_project(conn, project, false)?;
    if scope == SearchScope::External {
        return Err(AppError::Validation("外部原件须使用独立检索流程".into()));
    }
    let target = match manuscript_filter {
        Some(_) if scope != SearchScope::Manuscript => {
            return Err(AppError::Validation("卷章限制仅可用于正文搜索".into()));
        }
        Some(ManuscriptFilter::Volume { volume_id }) => {
            super::validate_id(volume_id)?;
            ensure_volume_belongs(conn, project, Some(volume_id))?;
            Some(volume_id.as_str())
        }
        Some(ManuscriptFilter::Chapter { chapter_id }) => {
            super::validate_id(chapter_id)?;
            ensure_active_chapter_in_conn(conn, project, chapter_id)?;
            Some(chapter_id.as_str())
        }
        _ => None,
    };
    let mut sources = Vec::new();
    for kind in ["chapter", "note", "document"] {
        if (scope == SearchScope::Manuscript && kind != "chapter")
            || (scope == SearchScope::Materials && kind == "chapter")
        {
            continue;
        }
        let mut stmt = conn.prepare(&select(kind, false, manuscript_filter)?)?;
        let rows = stmt.query_map(params![project, target, MAX_DOCUMENTS + 1], |r| {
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
                source_path: None,
                source_root_name: None,
                source_root_id: None,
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
    if kind == "external" {
        let source =
            crate::commands::novel_sources::guarded_read::read_scanned_in_conn(conn, project, id)?;
        return Ok(SearchDocument {
            project_id: project.into(),
            kind: kind.into(),
            id: id.into(),
            title: std::path::Path::new(&source.relative_path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            content: source.content.text,
            content_hash: source.content.hash,
            volume_id: None,
            source_path: Some(source.relative_path),
            source_root_name: Some(source.root_name),
            source_root_id: Some(source.root_id),
        });
    }
    let (title, content, volume_id): (String, String, Option<String>) = conn
        .query_row(&select(kind, true, None)?, params![project, id, 1], |r| {
            Ok((r.get(1)?, r.get(7)?, r.get(4)?))
        })
        .optional()?
        .ok_or_else(|| {
            let detail = if kind == "chapter" {
                "目标已离开现行正文，请重新搜索"
            } else {
                "正文或资料不存在，或已解除本书关联"
            };
            AppError::NotFound(detail.into())
        })?;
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
        volume_id,
        source_path: None,
        source_root_name: None,
        source_root_id: None,
    })
}
