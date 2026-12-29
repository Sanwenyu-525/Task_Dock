//! 小说连续性检查测试：规则命中、状态迁移、AI 导入与快照。

pub(crate) use super::*;
pub(crate) use crate::commands::project_workspace::{
    workspace_project_save_impl, WorkspaceProject,
};

fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

fn novel_project(db: &Db, name: &str) -> WorkspaceProject {
    workspace_project_save_impl(
        db,
        None,
        name.to_string(),
        "novel".to_string(),
        None,
        None,
        None,
    )
    .expect("创建小说项目")
}

fn insert_chapter(db: &Db, project_id: &str, title: &str, content: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let words = content.chars().filter(|ch| !ch.is_whitespace()).count() as i64;
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_chapters
                (id, project_id, volume_id, title, content, word_count, sort_order,
                 created_at, updated_at)
             VALUES (?1, ?2, NULL, ?3, ?4, ?5, 0, ?6, ?6)",
            params![id, project_id, title, content, words, now],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn insert_worldview(db: &Db, project_id: &str, name: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_worldview_entries
                (id, project_id, kind, name, description, tags, sort_order, created_at,
                 updated_at)
             VALUES (?1, ?2, 'location', ?3, '', '[]', 0, ?4, ?4)",
            params![id, project_id, name, now],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn insert_scene(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    title: &str,
    location_id: Option<&str>,
    status: &str,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_scene_plans
                (id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                 conflict, outcome, pov_character_id, location_id, story_time_ref,
                 target_word_count, emotional_start, emotional_end, status, created_at,
                 updated_at)
             VALUES (?1, ?2, ?3, ?4, '', 0, '', '', '', NULL, ?5, '', 0, '', '', ?6,
                     ?7, ?7)",
            params![id, project_id, chapter_id, title, location_id, status, now],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn insert_event(
    db: &Db,
    project_id: &str,
    title: &str,
    time_kind: &str,
    start_value: &str,
    end_value: &str,
    anchor: Option<&str>,
    location_id: Option<&str>,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_timeline_events
                (id, project_id, title, summary, time_kind, start_value, end_value,
                 time_precision, calendar_ref, relative_anchor_event_id, relative_offset,
                 location_id, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, '', ?4, ?5, ?6, 'unknown', '', ?7, '', ?8, 'planned',
                     ?9, ?9)",
            params![
                id,
                project_id,
                title,
                time_kind,
                start_value,
                end_value,
                anchor,
                location_id,
                now
            ],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn insert_thread(db: &Db, project_id: &str, title: &str, status: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_story_threads
                (id, project_id, thread_kind, title, description, status, importance,
                 expected_payoff, actual_payoff, created_at, updated_at)
             VALUES (?1, ?2, 'clue', ?3, '', ?4, 3, '', '', ?5, ?5)",
            params![id, project_id, title, status, now],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn insert_link(
    db: &Db,
    project_id: &str,
    thread_id: &str,
    role: &str,
    target_type: &str,
    target_id: &str,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_story_thread_links
                (id, project_id, thread_id, role, target_type, target_id, note,
                 created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7)",
            params![id, project_id, thread_id, role, target_type, target_id, now],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn insert_relation(
    db: &Db,
    project_id: &str,
    from: &str,
    to: &str,
    relation_type: &str,
    hard: bool,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_timeline_event_relations
                (id, project_id, from_event_id, to_event_id, relation_type,
                 hard_constraint, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, ?7)",
            params![
                id,
                project_id,
                from,
                to,
                relation_type,
                if hard { 1 } else { 0 },
                now
            ],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn insert_presentation(
    db: &Db,
    project_id: &str,
    event_id: &str,
    chapter_id: &str,
    scene_id: Option<&str>,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_event_presentations
                (id, project_id, event_id, chapter_id, scene_id, presentation_order,
                 presentation_mode, disclosure_level, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, 'present', 'full', '', ?6, ?6)",
            params![id, project_id, event_id, chapter_id, scene_id, now],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn insert_scene_link(
    db: &Db,
    project_id: &str,
    scene_id: &str,
    entity_type: &str,
    entity_id: &str,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_scene_links
                (id, project_id, scene_id, entity_type, entity_id, role, note,
                 created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'participant', '', ?6)",
            params![id, project_id, scene_id, entity_type, entity_id, now],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn find_by_rule<'a>(
    snapshot: &'a NovelContinuitySnapshot,
    rule_id: &str,
) -> &'a NovelContinuityFinding {
    snapshot
        .findings
        .iter()
        .find(|finding| finding.rule_id == rule_id)
        .unwrap_or_else(|| panic!("缺少规则 {rule_id} 的 Finding"))
}

mod part_01;
mod part_02;

mod scope_projection;
