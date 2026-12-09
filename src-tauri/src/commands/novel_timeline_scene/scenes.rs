//! 场景规划、排序与关联。

use super::*;

// ── 场景规划 ────────────────────────────────────────────────────────

pub(crate) fn map_scene(r: &Row<'_>) -> rusqlite::Result<NovelScenePlan> {
    Ok(NovelScenePlan {
        id: r.get(0)?,
        project_id: r.get(1)?,
        chapter_id: r.get(2)?,
        title: r.get(3)?,
        summary: r.get(4)?,
        sort_order: r.get(5)?,
        scene_goal: r.get(6)?,
        preconditions: r.get("preconditions")?,
        conflict: r.get(7)?,
        outcome: r.get(8)?,
        pov_character_id: r.get(9)?,
        location_id: r.get(10)?,
        story_time_ref: r.get(11)?,
        target_word_count: r.get(12)?,
        emotional_start: r.get(13)?,
        emotional_end: r.get(14)?,
        status: r.get(15)?,
        created_at: r.get(16)?,
        updated_at: r.get(17)?,
    })
}

pub(crate) fn read_scene(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelScenePlan> {
    conn.query_row(
        "SELECT id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                conflict, outcome, pov_character_id, location_id, story_time_ref,
                target_word_count, emotional_start, emotional_end, status,
                created_at, updated_at, preconditions
         FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
        map_scene,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("场景不存在".into()))
}

pub fn scene_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelScenePlanDraft,
) -> AppResult<NovelScenePlan> {
    db.with_transaction(|conn| {
        scene_save_in_conn(
            conn,
            project_id,
            id,
            draft,
            None,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub fn scene_reorder_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<NovelScenePlan>> {
    db.with_transaction(|conn| {
        scene_reorder_in_conn(
            conn,
            project_id,
            chapter_id,
            ordered_ids,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub fn scene_links_set_impl(
    db: &Db,
    project_id: &str,
    scene_id: &str,
    links: Vec<NovelSceneLinkDraft>,
) -> AppResult<Vec<NovelSceneLink>> {
    db.with_transaction(|conn| {
        scene_links_set_in_conn(
            conn,
            project_id,
            scene_id,
            links,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

/// 章节删除前的场景影响统计：供正文删除确认展示级联范围。
///
/// 委托给 `novel_delete_impact` 的章节影响快照，只回传旧 IPC 契约需要的
/// `(scenes, presentations)`；命令签名与返回结构保持不变。
pub fn scene_chapter_impact_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<(i64, i64)> {
    let impact = crate::commands::novel_delete_impact::novel_chapter_delete_impact_impl(
        db, project_id, chapter_id,
    )?;
    Ok((impact.cascade.scenes, impact.cascade.presentations))
}

// ── Tauri 薄包装 ────────────────────────────────────────────────────
