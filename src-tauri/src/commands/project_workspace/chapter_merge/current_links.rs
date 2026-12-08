//! 当前人物/设定出场与伏笔位置迁移；每条关联保留身份、备注和创建时间。
use super::*;
use crate::commands::{novel_arcs_threads as threads, novel_workspace as entities};
use serde_json::{json, Value};

fn reject_duplicate_links(
    conn: &Connection,
    project: &str,
    input: &NovelChapterMergeInput,
) -> AppResult<()> {
    let entity:Option<String> = conn.query_row("SELECT COALESCE(c.name,w.name,s.entity_id)
        FROM novel_entity_refs s JOIN novel_entity_refs t ON t.project_id=s.project_id
          AND t.entity_type=s.entity_type AND t.entity_id=s.entity_id AND t.chapter_id=?2
        LEFT JOIN novel_characters c ON c.id=s.entity_id AND c.project_id=s.project_id AND s.entity_type='character'
        LEFT JOIN novel_worldview_entries w ON w.id=s.entity_id AND w.project_id=s.project_id AND s.entity_type='worldview'
        WHERE s.project_id=?1 AND s.chapter_id=?3 ORDER BY s.id LIMIT 1",
        params![project,input.target_chapter_id,input.source_chapter_id],|r|r.get(0)).optional()?;
    if let Some(name) = entity {
        return Err(AppError::Validation(format!(
            "人物/设定《{name}》在两章都有引用，请先整理后合章"
        )));
    }
    let thread: Option<String> = conn
        .query_row(
            "SELECT h.title FROM novel_story_thread_links s
        JOIN novel_story_thread_links t ON t.project_id=s.project_id AND t.thread_id=s.thread_id
          AND t.role=s.role AND t.target_type='chapter' AND t.target_id=?2
        JOIN novel_story_threads h ON h.id=s.thread_id AND h.project_id=s.project_id
        WHERE s.project_id=?1 AND s.target_type='chapter' AND s.target_id=?3 ORDER BY s.id LIMIT 1",
            params![project, input.target_chapter_id, input.source_chapter_id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(title) = thread {
        return Err(AppError::Validation(format!(
            "伏笔/线索《{title}》在两章有同角色关联，请先整理后合章"
        )));
    }
    Ok(())
}

pub(super) fn read_current_links(
    conn: &Connection,
    project: &str,
    input: &NovelChapterMergeInput,
) -> AppResult<(usize, usize, Value)> {
    reject_duplicate_links(conn, project, input)?;
    let refs = snapshot::rows(
        conn,
        "SELECT * FROM novel_entity_refs
        WHERE project_id=?1 AND chapter_id IN(?2,?3) ORDER BY id",
        project,
        input,
    )?;
    let links = snapshot::rows(
        conn,
        "SELECT * FROM novel_story_thread_links
        WHERE project_id=?1 AND target_type='chapter' AND target_id IN(?2,?3) ORDER BY id",
        project,
        input,
    )?;
    let ref_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_entity_refs
        WHERE project_id=?1 AND chapter_id=?2",
        params![project, input.source_chapter_id],
        |r| r.get(0),
    )?;
    let link_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_story_thread_links
        WHERE project_id=?1 AND target_type='chapter' AND target_id=?2",
        params![project, input.source_chapter_id],
        |r| r.get(0),
    )?;
    let thread_rows = conn
        .prepare(
            "SELECT DISTINCT h.id,h.updated_at FROM novel_story_threads h
        JOIN novel_story_thread_links l ON l.thread_id=h.id AND l.project_id=h.project_id
        WHERE h.project_id=?1 AND l.target_type='chapter' AND l.target_id IN(?2,?3) ORDER BY h.id",
        )?
        .query_map(
            params![project, input.target_chapter_id, input.source_chapter_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let versions = thread_rows
        .iter()
        .map(|(id, time)| {
            revision::read_revision_snapshot(conn, "novel.story_thread", id, time)
                .map(|r| json!({"id":id,"revision":r.revision}))
        })
        .collect::<AppResult<Vec<_>>>()?;
    let refs_version = entities::entity_refs_revision_in_conn(conn, project)?;
    Ok((
        ref_count as usize,
        link_count as usize,
        json!({"refs":refs,"links":links,
        "refsVersion":refs_version,"threadVersions":versions}),
    ))
}

pub(super) fn move_current_links(
    conn: &Connection,
    project: &str,
    target: &str,
    source: &str,
    actor: &Principal,
) -> AppResult<()> {
    let moved = conn.execute(
        "UPDATE novel_entity_refs SET chapter_id=?1 WHERE project_id=?2 AND chapter_id=?3",
        params![target, project, source],
    )?;
    if moved > 0 {
        entities::touch_entity_refs(conn, project, actor)?;
    }
    let affected = conn
        .prepare(
            "SELECT DISTINCT h.id,h.updated_at FROM novel_story_threads h
        JOIN novel_story_thread_links l ON l.thread_id=h.id AND l.project_id=h.project_id
        WHERE h.project_id=?1 AND l.target_type='chapter' AND l.target_id=?2 ORDER BY h.id",
        )?
        .query_map(params![project, source], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    conn.execute("UPDATE novel_story_thread_links SET target_id=?1 WHERE project_id=?2 AND target_type='chapter' AND target_id=?3",
        params![target,project,source])?;
    let now = now_iso();
    for (id, before) in affected {
        conn.execute(
            "UPDATE novel_story_threads SET updated_at=?1 WHERE project_id=?2 AND id=?3",
            params![now, project, id],
        )?;
        threads::note_thread_write(conn, &id, &before, &now, None, actor)?;
    }
    Ok(())
}
