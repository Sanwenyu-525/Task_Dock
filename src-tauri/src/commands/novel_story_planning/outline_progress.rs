//! 大纲计划与实际正文的只读事实；不读取正文，不推改作者的大纲状态。
use super::*;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelOutlineProgressSnapshot {
    pub project_id: String,
    pub outline_revision: i64,
    pub volumes: Vec<NovelOutlineProgressVolume>,
    pub chapters: Vec<NovelOutlineProgressChapter>,
    /// 保留结构节点和 dropped，客户端据此显示层级与搁置事实。
    /// 当前计划只计非 dropped 的 chapter_ref 或有章节关联的节点。
    pub nodes: Vec<NovelOutlineProgressNode>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelOutlineProgressVolume {
    pub id: String,
    pub title: String,
    pub sort_order: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelOutlineProgressChapter {
    pub id: String,
    pub volume_id: Option<String>,
    pub volume_title: Option<String>,
    pub title: String,
    /// 与正文保存相同口径的非空白字符数；0 表示空稿。
    pub word_count: i64,
    pub sort_order: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelOutlineProgressNode {
    pub id: String,
    pub parent_id: Option<String>,
    pub node_kind: String,
    pub title: String,
    pub status: String,
    pub target_chapter_id: Option<String>,
    pub sort_order: i64,
}

pub fn outline_progress_read_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelOutlineProgressSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let snapshot = outline_progress_read_in_conn(&tx, project_id)?;
        tx.commit()?;
        Ok(snapshot)
    })
}

/// 调用方持有只读事务，保证项目、版本、大纲与章稿取自同一 SQLite 快照。
pub fn outline_progress_read_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelOutlineProgressSnapshot> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    ensure_novel_project(conn, project_id, false)?;
    Ok(NovelOutlineProgressSnapshot {
        project_id: project_id.to_string(),
        outline_revision: outline_revision_in_conn(conn, project_id)?,
        volumes: read_volumes(conn, project_id)?,
        chapters: read_chapters(conn, project_id)?,
        nodes: read_nodes(conn, project_id)?,
    })
}

fn read_volumes(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelOutlineProgressVolume>> {
    let mut stmt = conn.prepare(
        "SELECT id,title,sort_order FROM novel_volumes WHERE project_id=?1
         ORDER BY sort_order,created_at,id",
    )?;
    let rows = stmt.query_map([project_id], |row| {
        Ok(NovelOutlineProgressVolume {
            id: row.get(0)?,
            title: row.get(1)?,
            sort_order: row.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn read_chapters(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelOutlineProgressChapter>> {
    // 与 novel_exports::scope 的作品顺序一致：卷序、卷内章序，最后未分卷。
    // 不连接大纲表：多个节点关联一章时，实际章节与字数仍只出现一次。
    let mut stmt = conn.prepare(
        "SELECT c.id,c.volume_id,v.title,c.title,c.word_count,c.sort_order
         FROM novel_active_chapters c LEFT JOIN novel_volumes v
           ON v.id=c.volume_id AND v.project_id=c.project_id
         WHERE c.project_id=?1
         ORDER BY c.volume_id IS NULL,v.sort_order,v.created_at,v.id,
                  c.sort_order,c.created_at,c.id",
    )?;
    let rows = stmt.query_map([project_id], |row| {
        Ok(NovelOutlineProgressChapter {
            id: row.get(0)?,
            volume_id: row.get(1)?,
            volume_title: row.get(2)?,
            title: row.get(3)?,
            word_count: row.get(4)?,
            sort_order: row.get(5)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn read_nodes(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelOutlineProgressNode>> {
    let mut stmt = conn.prepare(
        "SELECT id,parent_id,node_kind,title,status,target_chapter_id,sort_order
         FROM novel_outline_nodes WHERE project_id=?1 ORDER BY sort_order,created_at,id",
    )?;
    let rows = stmt.query_map([project_id], |row| {
        Ok(NovelOutlineProgressNode {
            id: row.get(0)?,
            parent_id: row.get(1)?,
            node_kind: row.get(2)?,
            title: row.get(3)?,
            status: row.get(4)?,
            target_chapter_id: row.get(5)?,
            sort_order: row.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

#[tauri::command]
pub fn novel_outline_progress_read(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelOutlineProgressSnapshot> {
    outline_progress_read_impl(&db, &project_id)
}

#[cfg(test)]
mod tests;
