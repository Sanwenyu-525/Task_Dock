//! Wiki 页 SQL；所有用户值均通过绑定参数传入。

use rusqlite::{params, Connection, OptionalExtension};

use super::{WikiPage, WikiPageSummary};
use crate::capability::knowledge::kb_scope_predicate;
use crate::error::{AppError, AppResult};

const METADATA_COLUMNS: &str =
    "id,kb_id,page_type,slug,title,summary,status,revision,content_hash,created_at,updated_at";

fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<WikiPageSummary> {
    Ok(WikiPageSummary {
        id: row.get(0)?,
        kb_id: row.get(1)?,
        page_type: row.get(2)?,
        slug: row.get(3)?,
        title: row.get(4)?,
        summary: row.get(5)?,
        status: row.get(6)?,
        revision: row.get(7)?,
        content_hash: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

pub(super) fn not_found() -> AppError {
    AppError::NotFound("Wiki 页面不存在".into())
}

pub(super) fn conflict() -> AppError {
    AppError::Conflict("Wiki 页面版本已变化，请重新读取".into())
}

pub(super) fn parent_id(conn: &Connection, page_id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT kb_id FROM knowledge_pages WHERE id=?1",
        [page_id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(not_found)
}

pub(super) fn ensure_base_visible(
    conn: &Connection,
    kb_id: &str,
    scope: &str,
    project_id: Option<&str>,
) -> AppResult<()> {
    let mut sql = "SELECT EXISTS(SELECT 1 FROM knowledge_bases kb WHERE kb.id=?1".to_string();
    if let Some(predicate) = kb_scope_predicate("kb", scope, 2)? {
        sql.push_str(" AND ");
        sql.push_str(&predicate);
    }
    sql.push(')');
    let visible: bool = if scope == "project" {
        conn.query_row(&sql, params![kb_id, project_id], |row| row.get(0))?
    } else {
        conn.query_row(&sql, [kb_id], |row| row.get(0))?
    };
    if !visible {
        return Err(AppError::NotFound("知识库不存在".into()));
    }
    Ok(())
}

pub(super) fn get(conn: &Connection, page_id: &str) -> AppResult<WikiPage> {
    conn.query_row(
        &format!("SELECT {METADATA_COLUMNS},content FROM knowledge_pages WHERE id=?1"),
        [page_id],
        |row| {
            Ok(WikiPage {
                metadata: row_to_summary(row)?,
                content: row.get(11)?,
            })
        },
    )
    .optional()?
    .ok_or_else(not_found)
}

pub(super) fn list(
    conn: &Connection,
    kb_id: &str,
    offset: usize,
    limit: usize,
) -> AppResult<(Vec<WikiPageSummary>, i64)> {
    let total = conn.query_row(
        "SELECT COUNT(*) FROM knowledge_pages WHERE kb_id=?1",
        [kb_id],
        |row| row.get(0),
    )?;
    let mut statement = conn.prepare(&format!(
        "SELECT {METADATA_COLUMNS} FROM knowledge_pages WHERE kb_id=?1 \
         ORDER BY updated_at DESC,id LIMIT ?2 OFFSET ?3"
    ))?;
    let pages = statement
        .query_map(params![kb_id, limit as i64, offset as i64], row_to_summary)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok((pages, total))
}

pub(super) fn ensure_slug_available(
    conn: &Connection,
    kb_id: &str,
    slug: &str,
    except_id: &str,
) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM knowledge_pages WHERE kb_id=?1 AND slug=?2 AND id<>?3)",
        params![kb_id, slug, except_id],
        |row| row.get(0),
    )?;
    if exists {
        return Err(AppError::Conflict(
            "此知识库已存在相同 slug 的 Wiki 页面".into(),
        ));
    }
    Ok(())
}

pub(super) fn insert(conn: &Connection, page: &WikiPage) -> AppResult<()> {
    let m = &page.metadata;
    conn.execute(
        "INSERT INTO knowledge_pages(id,kb_id,page_type,slug,title,summary,content,status,revision,content_hash,created_at,updated_at) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?10,?10)",
        params![m.id,m.kb_id,m.page_type,m.slug,m.title,m.summary,page.content,m.status,m.content_hash,m.created_at],
    )?;
    Ok(())
}

pub(super) fn update(conn: &Connection, page: &WikiPage, expected_revision: i64) -> AppResult<()> {
    let m = &page.metadata;
    let changed = conn.execute(
        "UPDATE knowledge_pages SET page_type=?3,slug=?4,title=?5,summary=?6,content=?7,status=?8, \
         revision=revision+1,content_hash=?9,updated_at=?10 WHERE id=?1 AND revision=?2",
        params![m.id,expected_revision,m.page_type,m.slug,m.title,m.summary,page.content,m.status,m.content_hash,m.updated_at],
    )?;
    if changed != 1 {
        return Err(conflict());
    }
    Ok(())
}

pub(super) fn delete(conn: &Connection, page_id: &str, expected_revision: i64) -> AppResult<()> {
    let changed = conn.execute(
        "DELETE FROM knowledge_pages WHERE id=?1 AND revision=?2",
        params![page_id, expected_revision],
    )?;
    if changed != 1 {
        return Err(conflict());
    }
    Ok(())
}
