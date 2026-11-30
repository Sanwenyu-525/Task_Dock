//! UI 与 Agent 共用卷/章删除核心，调用方持有事务。
use super::*;

pub fn novel_volume_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| novel_volume_delete_in_conn(conn, id))
}

pub(crate) fn novel_volume_delete_in_conn(conn: &Connection, id: &str) -> AppResult<()> {
    (|| {
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_volumes WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(owner) = owner else {
            return Err(AppError::NotFound("卷不存在或已被删除".into()));
        };
        ensure_novel_project(conn, &owner, true)?;
        // 章节由 v58 外键 ON DELETE CASCADE 一并删除。
        conn.execute("DELETE FROM novel_volumes WHERE id = ?1", params![id])?;
        Ok(())
    })()
}

pub fn novel_chapter_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| novel_chapter_delete_in_conn(conn, id))
}

pub(crate) fn novel_chapter_delete_in_conn(conn: &Connection, id: &str) -> AppResult<()> {
    (|| {
        let project_id = chapter_project_id(conn, id)?;
        ensure_novel_project(conn, &project_id, true)?;
        conn.execute("DELETE FROM novel_chapters WHERE id = ?1", params![id])?;
        Ok(())
    })()
}
