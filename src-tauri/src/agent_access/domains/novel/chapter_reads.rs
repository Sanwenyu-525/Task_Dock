//! 章节读取入口：授权、摘要、正文与资源版本来自同一数据快照。
use super::*;
/// Agent 章节摘要：在原 IPC 摘要上增加 `revision`，不修改 Tauri IPC 契约。
#[derive(Clone, Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentChapterSummary {
    #[serde(flatten)]
    pub chapter: NovelChapterSummary,
    pub revision: i64,
}

/// 章节正文读取响应：正文与版本一起返回，正文只来自目标章节。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentChapterContent {
    pub chapter_id: String,
    pub content: String,
    pub content_sha256: String,
    pub revision: i64,
    pub updated_at: String,
}

pub(super) fn chapter_dto(
    conn: &Connection,
    chapter: NovelChapterSummary,
) -> AppResult<AgentChapterSummary> {
    let snapshot = read_revision_snapshot(conn, "novel.chapter", &chapter.id, &chapter.updated_at)?;
    Ok(AgentChapterSummary {
        chapter,
        revision: snapshot.revision,
    })
}

/// 列表只返回摘要（不返回正文），符合文档 §9.1「禁止一次性读取整本小说正文」。
pub fn list_chapters(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentChapterSummary>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    // 多条语句（授权、总数、页内容、每条 revision）必须来自同一 SQLite 快照，
    // 否则会出现「旧正文 + 新 revision」，让旧版本的写请求通过乐观并发校验。
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        let (rows, total) = novel_chapter_list_page_in_conn(conn, &project, limit, offset)?;
        let items = rows
            .into_iter()
            .map(|row| chapter_dto(conn, row))
            .collect::<AppResult<Vec<_>>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

/// Current-chapter reads use the same active catalog as list/recent. A
/// retained merge source can only be read through the explicit history API.
/// Distinguish a known retired chapter inside the authorized project without
/// revealing whether an unknown/foreign ID belongs to any other project.
fn require_current_chapter(conn: &Connection, project: &str, id: &str) -> AppResult<()> {
    use rusqlite::{params, OptionalExtension};

    let active: Option<bool> = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_active_chapters a
                       WHERE a.project_id=c.project_id AND a.id=c.id)
         FROM novel_chapters c WHERE c.project_id=?1 AND c.id=?2",
        params![project, id],
        |row| row.get(0),
    ).optional()?;
    match active {
        Some(true) => Ok(()),
        Some(false) => Err(AppError::Conflict(
            "章节已合入其他章节，不是现行章节；请通过 novel revision list/get 读取历史稿件".into(),
        )),
        None => Err(super::super::policy::resource_access_error()),
    }
}

/// 单章元信息（**不含正文**）；正文由 `read_chapter_content` 独立读取。
pub fn get_chapter(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    chapter_id: &str,
) -> AppResult<AgentChapterSummary> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        require_current_chapter(conn, &project, chapter_id)?;
        // 项目作用域单条查询：不存在与跨项目都表现为「不可访问」，
        // 外部主体无法用错误差异探测其他项目的章节。
        let summary = read_chapter_summary_in_project(conn, &project, chapter_id)
            .map_err(hide_missing_resource)?;
        chapter_dto(conn, summary)
    })
}

/// 只读正文（不返回列表语境，只读取目标章节）。
pub fn read_chapter_content(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    chapter_id: &str,
) -> AppResult<AgentChapterContent> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        require_current_chapter(conn, &project, chapter_id)?;
        let chapter =
            read_chapter_in_project(conn, &project, chapter_id).map_err(hide_missing_resource)?;
        let snapshot = read_revision_snapshot(
            conn,
            "novel.chapter",
            chapter_id,
            &chapter.summary.updated_at,
        )?;
        Ok(AgentChapterContent {
            chapter_id: chapter_id.to_string(),
            content_sha256: crate::commands::project_workspace::content_sha256(&chapter.content),
            content: chapter.content,
            revision: snapshot.revision,
            updated_at: snapshot.updated_at,
        })
    })
}
