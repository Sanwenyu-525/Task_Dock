//! 原业务连接内核心，调用方负责同事务版本与响应。
use super::*;

pub fn event_presentation_save_data_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    draft: NovelEventPresentationDraft,
) -> AppResult<NovelEventPresentation> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let id = strict_timeline_id(id)?;

    ensure_novel_project(conn, &project_id, true)?;
    let event_id = draft.event_id.trim().to_string();
    let chapter_id = draft.chapter_id.trim().to_string();
    if event_id.is_empty() || chapter_id.is_empty() {
        return Err(AppError::Validation("叙事呈现必须指定事件与章节".into()));
    }
    ensure_timeline_event(conn, &project_id, &event_id)?;
    ensure_chapter(conn, &project_id, &chapter_id)?;
    if !(0..=MAX_SORT_ORDER).contains(&draft.presentation_order) {
        return Err(AppError::Validation(format!(
            "叙事顺序必须在 0 到 {MAX_SORT_ORDER} 之间"
        )));
    }
    let mode = validate_enum(&draft.presentation_mode, "呈现方式", PRESENTATION_MODES)?;
    let disclosure = validate_enum(&draft.disclosure_level, "披露程度", DISCLOSURE_LEVELS)?;
    let note = validate_text(&draft.note, "呈现备注", MAX_NOTE_CHARS, true)?;
    let scene_id = normalize_optional_id(draft.scene_id.clone());
    if let Some(scene) = scene_id.as_deref() {
        ensure_scene(conn, &project_id, scene)?;
        let scene_chapter: String = conn.query_row(
            "SELECT chapter_id FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2",
            params![scene, project_id],
            |r| r.get(0),
        )?;
        if scene_chapter != chapter_id {
            return Err(AppError::Validation(
                "叙事呈现的场景必须属于所选章节".into(),
            ));
        }
    }
    let duplicate: bool = conn.query_row(
        "SELECT EXISTS(
                SELECT 1 FROM novel_event_presentations
                WHERE project_id = ?1 AND event_id = ?2 AND chapter_id = ?3
                  AND COALESCE(scene_id, '') = ?4 AND id <> ?5
             )",
        params![
            project_id,
            event_id,
            chapter_id,
            scene_id.clone().unwrap_or_default(),
            id.clone().unwrap_or_default()
        ],
        |r| r.get(0),
    )?;
    if duplicate {
        return Err(AppError::Validation(
            "该事件在此章节/场景已有呈现记录".into(),
        ));
    }
    let now = now_iso();
    let saved_id = if let Some(existing) = id {
        let changed = conn.execute(
            "UPDATE novel_event_presentations
                 SET event_id = ?1, chapter_id = ?2, scene_id = ?3, presentation_order = ?4,
                     presentation_mode = ?5, disclosure_level = ?6, note = ?7, updated_at = ?8
                 WHERE id = ?9 AND project_id = ?10",
            params![
                event_id,
                chapter_id,
                scene_id,
                draft.presentation_order,
                mode,
                disclosure,
                note,
                now,
                existing,
                project_id
            ],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("叙事呈现记录不存在".into()));
        }
        existing
    } else {
        let new_id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO novel_event_presentations
                    (id, project_id, event_id, chapter_id, scene_id, presentation_order,
                     presentation_mode, disclosure_level, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![
                new_id,
                project_id,
                event_id,
                chapter_id,
                scene_id,
                draft.presentation_order,
                mode,
                disclosure,
                note,
                now
            ],
        )?;
        new_id
    };
    conn.query_row(
        "SELECT id, project_id, event_id, chapter_id, scene_id, presentation_order,
                    presentation_mode, disclosure_level, note, created_at, updated_at
             FROM novel_event_presentations WHERE id = ?1",
        params![saved_id],
        |r| {
            Ok(NovelEventPresentation {
                id: r.get(0)?,
                project_id: r.get(1)?,
                event_id: r.get(2)?,
                chapter_id: r.get(3)?,
                scene_id: r.get(4)?,
                presentation_order: r.get(5)?,
                presentation_mode: r.get(6)?,
                disclosure_level: r.get(7)?,
                note: r.get(8)?,
                created_at: r.get(9)?,
                updated_at: r.get(10)?,
            })
        },
    )
    .map_err(AppError::from)
}

pub fn event_presentation_delete_data_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<()> {
    let project_id = project_id.trim();
    let id = id.trim();

    ensure_novel_project(conn, project_id, true)?;
    let changed = conn.execute(
        "DELETE FROM novel_event_presentations WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("叙事呈现记录不存在".into()));
    }
    Ok(())
}
