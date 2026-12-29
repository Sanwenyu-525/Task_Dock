use super::*;
use crate::commands::novel_arcs_threads::scene_reference_versions as planning_versions;
use crate::commands::novel_timeline_scene as scenes;
use snapshot::PreparedMerge;

fn matching_revision(
    conn: &Connection,
    project: &str,
    chapter: &str,
    content: &str,
    actor: &Principal,
    note: &str,
) -> AppResult<String> {
    let existing = conn
        .query_row(
            "SELECT id FROM novel_manuscript_revisions
        WHERE project_id=?1 AND chapter_id=?2 AND content_sha256=?3 AND content=?4
        ORDER BY revision_no DESC LIMIT 1",
            params![project, chapter, content_sha256(content), content],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    if let Some(id) = existing {
        return Ok(id);
    }
    Ok(manuscript::insert_revision_record(
        conn,
        project,
        chapter,
        content,
        "milestone",
        note,
        true,
        actor,
    )?
    .id)
}

fn move_current_planning(
    conn: &Connection,
    project: &str,
    prepared: &PreparedMerge,
    actor: &Principal,
) -> AppResult<()> {
    let target = &prepared.target.summary.id;
    let source = &prepared.source.summary.id;
    for (index, id) in prepared.source_scenes.iter().enumerate() {
        let scene = scenes::read_scene(conn, project, id)?;
        scenes::scene_save_in_conn(
            conn,
            project,
            Some(id.clone()),
            scenes::NovelScenePlanDraft {
                chapter_id: target.clone(),
                append_to_chapter: None,
                title: scene.title,
                summary: scene.summary,
                sort_order: prepared.next_scene_order + index as i64,
                scene_goal: scene.scene_goal,
                preconditions: None,
                conflict: scene.conflict,
                outcome: scene.outcome,
                pov_character_id: scene.pov_character_id,
                location_id: scene.location_id,
                story_time_ref: scene.story_time_ref,
                target_word_count: scene.target_word_count,
                emotional_start: scene.emotional_start,
                emotional_end: scene.emotional_end,
                status: scene.status,
            },
            None,
            None,
            actor,
        )?;
    }
    let now = now_iso();
    // 章级呈现没有场景换章回调，单独迁移；重复关系已在预览中拒绝，保留每条记录。
    let moved = conn.execute(
        "UPDATE novel_event_presentations SET chapter_id=?1,updated_at=?2
        WHERE project_id=?3 AND chapter_id=?4",
        params![target, now, project, source],
    )?;
    if moved > 0 {
        scenes::touch_timeline(conn, project, actor)?;
    }
    let moved = conn.execute(
        "UPDATE novel_outline_nodes SET target_chapter_id=?1,updated_at=?2
        WHERE project_id=?3 AND target_chapter_id=?4",
        params![target, now, project, source],
    )?;
    if moved > 0 {
        revision::bump_revision_from(conn, "novel.outline", project, None, actor, "", "", "")?;
    }
    // 没有场景的当前规划也不能继续落在退役章；状态历史与旧证据仍保留原定位。
    let versions = planning_versions::capture_location_reference_versions(
        conn,
        project,
        planning_versions::LocationReferenceTarget::Chapter(source),
    )?;
    let mut moved = 0;
    for table in ["novel_character_arc_nodes", "novel_relation_stages"] {
        moved += conn.execute(
            &format!(
                "UPDATE {table} SET chapter_id=?1,updated_at=?2
            WHERE project_id=?3 AND chapter_id=?4"
            ),
            params![target, now, project, source],
        )?;
    }
    if moved > 0 {
        planning_versions::finish_scene_reference_versions(conn, versions, actor)?;
    }
    Ok(())
}

pub(super) fn apply_merge(
    conn: &Connection,
    project: &str,
    prepared: PreparedMerge,
) -> AppResult<NovelChapterMergeResult> {
    let actor = Principal::local(Source::Ui);
    let target = &prepared.target.summary.id;
    let source = &prepared.source.summary.id;
    let target_before = matching_revision(
        conn,
        project,
        target,
        &prepared.target.content,
        &actor,
        "合章前目标原稿",
    )?;
    let source_before = matching_revision(
        conn,
        project,
        source,
        &prepared.source.content,
        &actor,
        "合章前来源原稿",
    )?;
    let (_, saved_at) = novel_chapter_save_content_in_conn(conn, target, prepared.content.clone())?;
    revision::note_ui_write(
        conn,
        "novel.chapter",
        target,
        &prepared.target.summary.updated_at,
        &saved_at,
    )?;
    let target_after = matching_revision(
        conn,
        project,
        target,
        &prepared.content,
        &actor,
        "合章后目标稿",
    )?;
    move_current_planning(conn, project, &prepared, &actor)?;
    current_links::move_current_links(conn, project, target, source, &actor)?;
    // 首次合章后这些溯源行不可写。后续向同一目标合章不必再改已阻断的历史行。
    let now = now_iso();
    conn.execute(
        "UPDATE novel_chapter_source_provenance
        SET sync_enabled=0,sync_block_reason='chapter_merge',updated_at=?1
        WHERE project_id=?2 AND chapter_id IN(?3,?4) AND sync_block_reason<>'chapter_merge'",
        params![now, project, target, source],
    )?;
    let id = uuid::Uuid::new_v4().to_string();
    let prefix = format!("{}{}", prepared.target.content, prepared.preview.separator);
    conn.execute("INSERT INTO novel_chapter_merges
        (id,project_id,source_chapter_id,target_chapter_id,target_title,source_title,
         target_volume_title,source_volume_title,target_before_revision_id,source_before_revision_id,
         target_after_revision_id,separator,join_offset_scalar,join_offset_utf16,created_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
        params![id,project,source,target,prepared.preview.target.title,prepared.preview.source.title,
            prepared.preview.target.volume_title,prepared.preview.source.volume_title,target_before,
            source_before,target_after,prepared.preview.separator,prefix.chars().count() as i64,
            prefix.encode_utf16().count() as i64,now])?;
    // 来源章保留历史正文，不会触发 DELETE。把退出目录的事件与合章一并提交。
    conn.execute(
        "INSERT INTO sync_changes (entity, id, deleted, changed_at)
         VALUES ('novel_chapter', ?1, 1, ?2)",
        params![source, now],
    )?;
    Ok(NovelChapterMergeResult {
        target_chapter_id: target.clone(),
        source_chapter_id: source.clone(),
        merge_id: id,
    })
}
