//! 显式按章纲新建空白正文并绑定，避免两个独立 IPC 留下未绑定章节。
use super::*;
use crate::agent_access::{Principal, Source};
use crate::commands::project_workspace::{
    novel_chapter_save_in_conn, read_chapter_summary_in_project, NovelChapterSummary,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelOutlineChapterCreated {
    pub chapter: NovelChapterSummary,
    pub node: serde_json::Value,
    pub created: bool,
}

pub fn outline_chapter_create_impl(
    db: &Db,
    project_id: &str,
    node_id: &str,
    expected_revision: i64,
    volume_id: Option<String>,
) -> AppResult<NovelOutlineChapterCreated> {
    let project_id = project_id.trim();
    let node_id = node_id.trim();
    if project_id.is_empty() || node_id.is_empty() || expected_revision < 0 {
        return Err(AppError::Validation(
            "项目、章纲 ID 与有效大纲版本不能为空".into(),
        ));
    }
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let node = read_node(conn, project_id, node_id)?;
        if node.node_kind != "chapter_ref" {
            return Err(AppError::Validation(
                "请先将大纲节点保存为章节引用，再创建正文".into(),
            ));
        }
        // 绑定是本用例的幂等键。重复请求不改名、不移卷，也不触碰已有正文。
        if let Some(id) = node.target_chapter_id.as_deref() {
            // An old, retained manuscript ID must not masquerade as an editable chapter.
            ensure_target_chapter(conn, project_id, Some(id))?;
            return Ok(NovelOutlineChapterCreated {
                chapter: read_chapter_summary_in_project(conn, project_id, id)?,
                node: outline_node_detail_in_conn(conn, project_id, node_id)?,
                created: false,
            });
        }
        check_outline_expected(conn, project_id, Some(expected_revision))?;
        let chapter = novel_chapter_save_in_conn(
            conn,
            None,
            project_id.to_string(),
            volume_id,
            node.title,
            None,
        )?;
        conn.execute(
            "UPDATE novel_outline_nodes SET target_chapter_id = ?1, updated_at = ?2
             WHERE id = ?3 AND project_id = ?4",
            params![chapter.id, now_iso(), node_id, project_id],
        )?;
        touch_outline(conn, project_id, &Principal::local(Source::Ui))?;
        Ok(NovelOutlineChapterCreated {
            chapter,
            node: outline_node_detail_in_conn(conn, project_id, node_id)?,
            created: true,
        })
    })
}

#[tauri::command]
pub fn novel_outline_chapter_create(
    db: State<'_, Arc<Db>>,
    project_id: String,
    node_id: String,
    expected_revision: i64,
    volume_id: Option<String>,
) -> AppResult<NovelOutlineChapterCreated> {
    outline_chapter_create_impl(&db, &project_id, &node_id, expected_revision, volume_id)
}

#[cfg(test)]
mod tests;
