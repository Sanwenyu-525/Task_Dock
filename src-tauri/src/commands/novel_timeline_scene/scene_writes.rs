//! 旧IPC实现、版本化IPC与CLI共用同一连接内事务核心。
use super::*;
use crate::agent_access::Principal;

pub fn scene_save_in_conn(
    conn: &Connection,
    project: &str,
    id: Option<String>,
    mut draft: NovelScenePlanDraft,
    expected: Option<i64>,
    links: Option<Vec<NovelSceneLinkDraft>>,
    actor: &Principal,
) -> AppResult<NovelScenePlan> {
    ensure_novel_project(conn, project, true)?;
    check_scene_expected(conn, project, expected)?;
    if draft.append_to_chapter == Some(true) && expected.is_none() {
        return Err(AppError::Validation("请重新读取场景版本后再移章".into()));
    }
    let id = strict_timeline_id(id)?;
    let before = id
        .as_deref()
        .map(|id| read_scene(conn, project, id))
        .transpose()?;
    draft.pov_character_id = strict_timeline_id(draft.pov_character_id)?;
    draft.location_id = strict_timeline_id(draft.location_id)?;
    let saved = scene_save_data_in_conn(conn, project, id, draft)?;
    if before
        .as_ref()
        .is_some_and(|s| s.chapter_id != saved.chapter_id)
    {
        scene_parent_change::scene_parent_changed(
            conn,
            project,
            &saved.id,
            &saved.chapter_id,
            actor,
        )?;
    }
    if let Some(links) = links {
        scene_links_set_data_in_conn(conn, project, &saved.id, links)?;
    }
    touch_scene(conn, project, actor)?;
    Ok(saved)
}
pub fn scene_reorder_in_conn(
    conn: &Connection,
    project: &str,
    chapter: &str,
    ids: Vec<String>,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<Vec<NovelScenePlan>> {
    ensure_novel_project(conn, project, true)?;
    check_scene_expected(conn, project, expected)?;
    let saved = scene_reorder_data_in_conn(conn, project, chapter, ids)?;
    touch_scene(conn, project, actor)?;
    Ok(saved)
}
pub fn scene_links_set_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    links: Vec<NovelSceneLinkDraft>,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<Vec<NovelSceneLink>> {
    ensure_novel_project(conn, project, true)?;
    check_scene_expected(conn, project, expected)?;
    let saved = scene_links_set_data_in_conn(conn, project, id, links)?;
    touch_scene(conn, project, actor)?;
    Ok(saved)
}
